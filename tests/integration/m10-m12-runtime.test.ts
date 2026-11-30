import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { Pool } from "pg";
import { signMarketplaceListing } from "@vibress/plugin-core";
import { registerPlatformMcpRoutes } from "../../apps/api/src/routes/platform-mcp";
import { registerPlatformMarketplaceRoutes } from "../../apps/api/src/routes/platform-marketplace";

let pool: Pool;
const installId = `install-m10-${randomUUID()}`;
const extId = `acme-crm-${randomUUID().slice(0, 8)}`;

describe("Wave 4 & 5 runtime integration: M10 MCP Server + M12 Marketplace Registry", () => {
  beforeAll(async () => {
    const dbUrl = process.env.DATABASE_URL;
    if (!dbUrl) throw new Error("DATABASE_URL is required");
    pool = new Pool({ connectionString: dbUrl });
    await pool.query(
      `INSERT INTO plugins (id, manifest_id, name, version, vibress_api_version, entrypoint)
       VALUES ($1, $1, $1, '1.0.0', '^1.0.0', 'dist/index.js')
       ON CONFLICT (id) DO NOTHING`,
      [extId],
    );
  });

  afterAll(async () => {
    if (pool) {
      await pool.query(`DELETE FROM platform_agent_audit_logs WHERE installation_id = $1`, [installId]);
      await pool.query(`DELETE FROM plugin_marketplace_admissions WHERE plugin_id = $1`, [extId]);
      await pool.query(`DELETE FROM plugins WHERE id = $1`, [extId]);
      await pool.end();
    }
  });

  it("M10: enforces MCP tool authorization, human approval, prompt-injection tenant-escape blocking, and PG audit trail", async () => {
    const app = Fastify();
    registerPlatformMcpRoutes(app, {
      pool,
      tools: [
        { name: "crm.read", requiredPermission: "crm.read", requiresHumanApproval: false },
        { name: "crm.delete", requiredPermission: "crm.delete", requiresHumanApproval: true },
      ],
      handlers: {
        "crm.read": (args) => ({ contactId: args.contactId, ok: true }),
        "crm.delete": () => ({ deleted: true }),
      },
      resolveContext: async (headers) => ({
        installationId: installId,
        applicationId: "crm-app",
        tenantId: "tenant-a",
        principalId: "agent-1",
        permissions: ["crm.read", "crm.delete"],
        approvedToolCalls: headers["x-approved"] === "1" ? new Set(["crm.delete"]) : new Set(),
        quotaUsed: 0,
        quotaLimit: 10,
      }),
    });

    const ok = await app.inject({
      method: "POST",
      url: "/api/platform/v1/mcp/tools/call",
      payload: { tool: "crm.read", arguments: { contactId: "c-1" } },
    });
    expect(ok.statusCode).toBe(200);

    const unapproved = await app.inject({
      method: "POST",
      url: "/api/platform/v1/mcp/tools/call",
      payload: { tool: "crm.delete", arguments: { contactId: "c-1" } },
    });
    expect(unapproved.statusCode).toBe(403);
    expect(unapproved.json().error).toBe("HUMAN_APPROVAL_REQUIRED");

    const tenantEscape = await app.inject({
      method: "POST",
      url: "/api/platform/v1/mcp/tools/call",
      payload: { tool: "crm.read", arguments: { filter: { tenantId: "tenant-b" } } },
    });
    expect(tenantEscape.statusCode).toBe(403);
    expect(tenantEscape.json().error).toBe("TENANT_ESCAPE_BLOCKED");

    const auditCount = await pool.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM platform_agent_audit_logs WHERE installation_id = $1`,
      [installId],
    );
    expect(auditCount.rows[0]?.count).toBe(3);
    await app.close();
  });

  it("M12: admits signed marketplace extensions to PostgreSQL, requires operator auth for revoke, and blocks revoked listings", async () => {
    const app = Fastify();
    registerPlatformMarketplaceRoutes(app, {
      pool,
      publisherSecret: "mkt-secret",
      resolveOperator: async (headers) =>
        headers["x-operator-id"] === "op-1"
          ? { operatorUserId: "op-1", permissions: ["marketplace.revoke"] }
          : null,
    });

    const listing = signMarketplaceListing(
      { extensionId: extId, version: "1.0.0", publisherId: "pub-acme", sbomSha256: "e".repeat(64) },
      "mkt-secret",
    );

    const admit = await app.inject({
      method: "POST",
      url: "/api/platform/v1/marketplace/listings",
      payload: listing,
    });
    expect(admit.statusCode).toBe(201);

    const unauthRevoke = await app.inject({
      method: "POST",
      url: "/api/platform/v1/marketplace/revoke",
      payload: { extensionId: extId },
    });
    expect(unauthRevoke.statusCode).toBe(401);

    const revoke = await app.inject({
      method: "POST",
      url: "/api/platform/v1/marketplace/revoke",
      headers: { "x-operator-id": "op-1" },
      payload: { extensionId: extId },
    });
    expect(revoke.statusCode).toBe(200);

    const listingV2 = signMarketplaceListing(
      { extensionId: extId, version: "1.0.1", publisherId: "pub-acme", sbomSha256: "f".repeat(64) },
      "mkt-secret",
    );
    const readmitV2 = await app.inject({
      method: "POST",
      url: "/api/platform/v1/marketplace/listings",
      payload: listingV2,
    });
    expect(readmitV2.statusCode).toBe(403);
    expect(readmitV2.json().error).toBe("EXTENSION_REVOKED");

    await app.close();
  });
});
