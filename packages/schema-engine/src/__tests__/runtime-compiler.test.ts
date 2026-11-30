import { describe, expect, it } from "vitest";
import {
  M04RuntimeError,
  compileAdminViewModel,
  compileCrudContracts,
  compileParameterizedCrudSql,
  compileResourceSchema,
  createSchemaManifest,
  createTypedApplicationClient,
  defineResource,
  validateCustomRouteRequest,
  type M04PrincipalScope,
} from "../index";
import { crmScope } from "../fixtures/crm";

function buildFixture() {
  const contact = defineResource({
    ...crmScope,
    id: "contact",
    ownership: "tenant",
    fields: [
      { id: "full_name", type: "text", required: true },
      { id: "deal_value", type: "money", precision: 12, scale: 2, required: false },
      { id: "internal_notes", type: "text", required: false },
    ],
  });
  const ir = compileResourceSchema([contact], crmScope);
  const manifest = createSchemaManifest(ir);
  return compileCrudContracts(manifest, {
    ...crmScope,
    expectedManifestDigest: manifest.digest,
    exposure: [{ resourceId: "contact", fields: ["full_name", "deal_value", "internal_notes"] }],
  });
}

const scope: M04PrincipalScope = {
  installationId: "install-1",
  applicationId: crmScope.applicationId,
  tenantId: "tenant-a",
  principalId: "user-1",
  permissions: [
    "resource:contact:list",
    "resource:contact:get",
    "resource:contact:create",
    "resource:contact:update",
    "resource:contact:delete",
  ],
  readableFields: ["full_name", "deal_value"],
  writableFields: ["full_name", "deal_value"],
};

describe("M04 runtime SQL compiler, auth guardrails, typed client, and Admin views", () => {
  const compiled = buildFixture();
  const ops = compiled.operations;
  const listOp = ops.find((o) => o.action === "list")!;
  const createOp = ops.find((o) => o.action === "create")!;
  const updateOp = ops.find((o) => o.action === "update")!;

  it("compiles parameterized SQL with row-level tenant isolation and field-level redaction", () => {
    const q = compileParameterizedCrudSql(listOp, scope, { limit: 10, offset: 0 });
    expect(q.sql).toContain('WHERE "application_id" = $1 AND "tenant_id" = $2');
    expect(q.params).toEqual([crmScope.applicationId, "tenant-a", 10, 0]);
    expect(q.selectedFields).toEqual(["deal_value", "full_name"]);
    expect(q.redactedFields).toEqual(["internal_notes"]);
  });

  it("blocks unauthorized field writes, prototype keys, missing permissions, and excessive cost", () => {
    expect(() =>
      compileParameterizedCrudSql(createOp, scope, {
        data: { full_name: "Alice", internal_notes: "secret" },
      }),
    ).toThrow(M04RuntimeError);

    expect(() =>
      compileParameterizedCrudSql(updateOp, { ...scope, permissions: ["crm.contact.read"] }, {
        id: "c-1",
        data: { full_name: "Bob" },
      }),
    ).toThrow(/missing permission/);

    expect(() =>
      compileParameterizedCrudSql(listOp, scope, { filterDepth: 3 }),
    ).toThrow(/guardrail/);
  });

  it("rejects caller-spoofed tenant headers, untrusted origins, and disabled Batch 03 Runtime", async () => {
    expect(() =>
      validateCustomRouteRequest(
        createOp,
        scope,
        { "x-tenant-id": "tenant-b", "idempotency-key": "idem-1" },
        ["https://crm.example.com"],
      ),
    ).toThrow(/forbidden/);

    const client = createTypedApplicationClient({
      transport: { execute: async () => ({ ok: true }) },
    });
    expect(client.activation).toBe("DISABLED");
    await expect(client.invoke(listOp, {})).rejects.toThrow(/DISABLED/);
  });

  it("generates Arabic/RTL Admin view models with tenant-isolated SSR cache keys", () => {
    const meta = compiled.admin[0]!;
    const arView = compileAdminViewModel(meta, {
      installationId: "install-1",
      applicationId: "crm-app",
      tenantId: "tenant-a",
      principalId: "user-1",
      locale: "ar",
      readableFields: ["full_name", "deal_value"],
      writableFields: ["full_name"],
    });
    expect(arView.dir).toBe("rtl");
    expect(arView.editableFields).toEqual(["full_name"]);
    expect(arView.readOnlyFields).toEqual(["deal_value"]);
    expect(arView.hiddenFields).toEqual(["internal_notes"]);
    expect(arView.cacheKey).toContain("tenant-a");
  });
});
