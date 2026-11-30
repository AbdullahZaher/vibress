import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { Pool } from "pg";
import {
  compileCrudContracts,
  compileResourceSchema,
  createSchemaManifest,
  defineResource,
} from "@vibress/schema-engine";
import { crmScope } from "../../packages/schema-engine/src/fixtures/crm";
import { parseUnifiedModuleManifest, signModuleArtifact } from "@vibress/plugin-core";
import { PgInboxStore, processInboxEvent, runPersistedWorkflow } from "@vibress/events";
import { registerPlatformCrudRoutes } from "../../apps/api/src/routes/platform-crud";
import { UnifiedModuleHost } from "../../apps/api/src/plugins/unified-module-host";

let pool: Pool;
const runId = `wf-${randomUUID()}`;
const installId = `install-w2-${randomUUID()}`;

describe("Wave 2 end-to-end runtime integration (M04 + M05 + M06)", () => {
  beforeAll(async () => {
    const dbUrl = process.env.DATABASE_URL;
    if (!dbUrl) throw new Error("DATABASE_URL is required");
    pool = new Pool({ connectionString: dbUrl });
  });

  afterAll(async () => {
    if (pool) {
      await pool.query(`DELETE FROM platform_crm_records WHERE application_id = $1`, [crmScope.applicationId]);
      await pool.query(`DELETE FROM platform_inbox_events WHERE installation_id = $1`, [installId]);
      await pool.query(`DELETE FROM platform_workflow_runs WHERE installation_id = $1`, [installId]);
      await pool.end();
    }
  });

  it("M04: gates Batch 03 when DISABLED and executes real Fastify + PG16 RLS CRM CRUD when AUTHORIZED", async () => {
    const contact = defineResource({
      ...crmScope,
      id: "contact",
      ownership: "tenant",
      fields: [
        { id: "full_name", type: "text", required: true },
        { id: "internal_notes", type: "text", required: false },
      ],
    });
    const ir = compileResourceSchema([contact], crmScope);
    const manifest = createSchemaManifest(ir);
    const compiled = compileCrudContracts(manifest, {
      ...crmScope,
      expectedManifestDigest: manifest.digest,
      exposure: [{ resourceId: "contact", fields: ["full_name", "internal_notes"] }],
    });

    const disabledApp = Fastify();
    registerPlatformCrudRoutes(disabledApp, {
      pool,
      runtimeActivation: "DISABLED",
      operations: compiled.operations,
      allowedOrigins: ["https://crm.local"],
      resolveScope: async () => null,
    });
    const disabledRes = await disabledApp.inject({ method: "GET", url: "/api/platform/v1/contact" });
    expect(disabledRes.statusCode).toBe(503);
    await disabledApp.close();

    const authApp = Fastify();
    registerPlatformCrudRoutes(authApp, {
      pool,
      runtimeActivation: "AUTHORIZED",
      operations: compiled.operations,
      allowedOrigins: ["https://crm.local"],
      resolveScope: async (req) => ({
        installationId: installId,
        applicationId: crmScope.applicationId,
        tenantId: (req.headers["x-test-tenant"] as string) ?? "tenant-a",
        principalId: "user-1",
        permissions: [
          "resource:contact:list",
          "resource:contact:create",
          "resource:contact:update",
          "resource:contact:delete",
        ],
        readableFields: ["full_name"],
        writableFields: ["full_name"],
      }),
    });

    const spoofRes = await authApp.inject({
      method: "GET",
      url: "/api/platform/v1/contact",
      headers: { "x-tenant-id": "tenant-evil" },
    });
    expect(spoofRes.statusCode).toBe(400);

    const forbiddenWrite = await authApp.inject({
      method: "POST",
      url: "/api/platform/v1/contact",
      headers: { "idempotency-key": "k-1" },
      payload: { full_name: "Alice", internal_notes: "blocked" },
    });
    expect(forbiddenWrite.statusCode).toBe(403);

    const created = await authApp.inject({
      method: "POST",
      url: "/api/platform/v1/contact",
      headers: { "idempotency-key": "k-2" },
      payload: { full_name: "Alice" },
    });
    expect(created.statusCode).toBe(201);
    const createdBody = created.json();
    expect(createdBody.data).toEqual({ full_name: "Alice" });

    // Tenant B cannot see Tenant A's record (RLS + scoped query).
    const tenantBList = await authApp.inject({
      method: "GET",
      url: "/api/platform/v1/contact",
      headers: { "x-test-tenant": "tenant-b" },
    });
    expect(tenantBList.statusCode).toBe(200);
    expect(tenantBList.json().items).toHaveLength(0);

    await authApp.close();
  });

  it("M05: installs, activates, upgrades, and dispatches capability-checked events via UnifiedModuleHost", async () => {
    const host = new UnifiedModuleHost("1.2.0", ["events.publish"]);
    const sha = "d".repeat(64);
    const m1 = parseUnifiedModuleManifest({
      manifestVersion: 1,
      id: "crm-ext",
      name: "CRM Ext",
      version: "1.0.0",
      apiVersion: "^1.0.0",
      entrypoint: "dist/index.js",
      dependencies: [],
      provides: { capabilities: ["crm.sync"], resources: [], apis: [], events: ["crm.synced"] },
      requires: { capabilities: ["events.publish"], events: [] },
      permissions: ["crm.read"],
      jobs: [],
      admin: [],
      migrations: [],
      trustTier: "sandboxed",
    });
    const signed1 = signModuleArtifact(m1, sha, "k1", "secret-1");
    const delivered: unknown[] = [];

    host.installSigned(signed1, {
      trustedKeys: { k1: "secret-1" },
      actualArtifactSha256: sha,
      executionMode: "isolated_sandbox",
      requestedDbGrants: ["SELECT"],
      onEvent: async (_name, p) => { delivered.push(p); },
    });
    expect(host.activateAllInOrder()).toEqual(["crm-ext"]);
    await host.dispatchEvent("crm-ext", "crm.read", "crm.synced", { ok: true });
    expect(delivered).toEqual([{ ok: true }]);

    const m2 = parseUnifiedModuleManifest({ ...m1, version: "1.1.0" });
    const signed2 = signModuleArtifact(m2, sha, "k1", "secret-1");
    const plan = host.upgrade(signed2, { trustedKeys: { k1: "secret-1" }, actualArtifactSha256: sha });
    expect(plan.toVersion).toBe("1.1.0");
    expect(host.getState("crm-ext")).toBe("ACTIVE");
  });

  it("M06: deduplicates inbox events and resumes persisted workflow checkpoints across restarts", async () => {
    const inbox = new PgInboxStore(pool);
    const evt = {
      installationId: installId,
      applicationId: "crm",
      tenantId: "tenant-a",
      eventId: `evt-${randomUUID()}`,
      schemaVersion: 1,
    };
    const first = await processInboxEvent(inbox, installId, evt, [1], async () => "processed-once");
    expect(first).toEqual({ status: "processed", result: "processed-once" });
    const dup = await processInboxEvent(inbox, installId, evt, [1], async () => "never");
    expect(dup).toEqual({ status: "duplicate" });

    // Simulate process crash after step-1, then resume on restart.
    let step1Calls = 0;
    const crashed = await runPersistedWorkflow(
      pool,
      { runId, installationId: installId, applicationId: "crm", tenantId: "tenant-a", workflowName: "onboard" },
      { count: 0 },
      [
        { id: "step-1", run: async (s) => { step1Calls += 1; return { count: s.count + 5 }; } },
        { id: "step-2", run: async () => { throw new Error("transient outage"); } },
      ],
    );
    expect(crashed.status).toBe("dead_letter");
    expect(step1Calls).toBe(1);

    const resumed = await runPersistedWorkflow(
      pool,
      { runId, installationId: installId, applicationId: "crm", tenantId: "tenant-a", workflowName: "onboard" },
      { count: 0 },
      [
        { id: "step-1", run: async (s) => { step1Calls += 1; return { count: s.count + 5 }; } },
        { id: "step-2", run: async (s) => ({ count: s.count + 10 }) },
      ],
    );
    expect(resumed).toEqual({
      status: "completed",
      state: { count: 15 },
      completedSteps: ["step-1", "step-2"],
    });
    // step-1 was NOT re-executed on restart because it was persisted in platform_workflow_runs!
    expect(step1Calls).toBe(1);
  });
});
