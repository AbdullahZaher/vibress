import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { Pool } from "pg";
import { recordCloudUsageEventPg, runInIsolatedOsProcess, runInLinuxContainerSandbox } from "@vibress/platform-kernel";
import type { VisualAppIr } from "@vibress/studio-core";
import { registerPlatformVisualBuilderRoutes } from "../../apps/api/src/routes/platform-visual-builder";

let pool: Pool;
const installId = `install-durable-${randomUUID()}`;

const sampleIr: VisualAppIr = {
  irVersion: 1,
  studioDocumentVersion: 1,
  appId: "crm-durable-app",
  forms: [{ id: "f1", fields: [{ id: "name", label: "الاسم", kind: "text", required: true }] }],
  pages: [
    { id: "p1", route: "/ar/crm", locale: "ar", dir: "rtl", developerOwned: false, bindings: ["contacts.list"], layout: "two-column" },
    { id: "p-code", route: "/custom-deal", locale: "en", dir: "ltr", developerOwned: true, bindings: ["deals.approve"] },
  ],
};

describe("AI-Native Closure: PG16 Visual Builder Persistence, OS Process Sandbox & Durable Cloud Metering", () => {
  beforeAll(async () => {
    const dbUrl = process.env.DATABASE_URL;
    if (!dbUrl) throw new Error("DATABASE_URL is required");
    pool = new Pool({ connectionString: dbUrl });
  });

  afterAll(async () => {
    if (pool) {
      const client = await pool.connect();
      try {
        await client.query("SELECT set_config('vibress.application_id', 'crm-app', false)");
        await client.query("SELECT set_config('vibress.tenant_id', 'tenant-a', false)");
        await client.query(`DELETE FROM platform_visual_app_irs WHERE installation_id = $1`, [installId]);
        await client.query(`DELETE FROM platform_cloud_usage_events WHERE installation_id = $1`, [installId]);
      } finally {
        client.release();
      }
      await pool.end();
    }
  });

  it("M09: persists VisualAppIr to PG16 with RLS, optimistic concurrency 409, and developerOwned preservation", async () => {
    const app = Fastify();
    registerPlatformVisualBuilderRoutes(app, {
      pool,
      resolveContext: async (headers) => {
        if (!headers["x-principal"]) return null;
        return {
          installationId: installId,
          applicationId: "crm-app",
          tenantId: String(headers["x-tenant"] ?? "tenant-a"),
          principalId: String(headers["x-principal"]),
          permissions: String(headers["x-perms"] ?? "visual_builder.read,visual_builder.write").split(","),
        };
      },
    });

    const unauth = await app.inject({ method: "GET", url: "/api/platform/v1/visual-builder/apps/crm-durable-app" });
    expect(unauth.statusCode).toBe(401);

    const create = await app.inject({
      method: "PUT",
      url: "/api/platform/v1/visual-builder/apps/crm-durable-app",
      headers: { "x-principal": "u1", "x-tenant": "tenant-a" },
      payload: { ir: sampleIr },
    });
    expect(create.statusCode).toBe(201);
    expect(create.json().epoch).toBe(1);

    // Cross-tenant read returns 404 due to tenant RLS isolation
    const crossTenant = await app.inject({
      method: "GET",
      url: "/api/platform/v1/visual-builder/apps/crm-durable-app",
      headers: { "x-principal": "u2", "x-tenant": "tenant-b" },
    });
    expect(crossTenant.statusCode).toBe(404);

    // Stale epoch returns 409 CONFLICT_RECOVERABLE
    const stale = await app.inject({
      method: "PUT",
      url: "/api/platform/v1/visual-builder/apps/crm-durable-app",
      headers: { "x-principal": "u1", "x-tenant": "tenant-a" },
      payload: { expectedEpoch: 0, ir: sampleIr },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().status).toBe("CONFLICT_RECOVERABLE");

    // Valid update preserves developerOwned route
    const hijackedIr: VisualAppIr = {
      ...sampleIr,
      pages: sampleIr.pages.map((p) => (p.id === "p-code" ? { ...p, route: "/hijack", developerOwned: false } : p)),
    };
    const updated = await app.inject({
      method: "PUT",
      url: "/api/platform/v1/visual-builder/apps/crm-durable-app",
      headers: { "x-principal": "u1", "x-tenant": "tenant-a" },
      payload: { expectedEpoch: 1, ir: hijackedIr },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().epoch).toBe(2);
    expect(updated.json().ir.pages.find((p: { id: string }) => p.id === "p-code").route).toBe("/custom-deal");
    // Invalid RTL direction returns 400 VISUAL_VALIDATION_ERROR
    const badRtl = await app.inject({
      method: "PUT",
      url: "/api/platform/v1/visual-builder/apps/crm-durable-app",
      headers: { "x-principal": "u1", "x-tenant": "tenant-a" },
      payload: {
        expectedEpoch: 2,
        ir: {
          ...sampleIr,
          pages: [{ id: "p-bad", route: "/ar/bad", locale: "ar", dir: "ltr", developerOwned: false, bindings: [] }],
        },
      },
    });
    expect(badRtl.statusCode).toBe(400);
    expect(badRtl.json().error).toBe("VISUAL_VALIDATION_ERROR");

    // Non-owner role is still bound by FORCE ROW LEVEL SECURITY on 0065 tables
    const nonOwnerRole = `vb_nonowner_${randomUUID().slice(0, 8)}`;
    const client = await pool.connect();
    try {
      await client.query(`CREATE ROLE ${nonOwnerRole} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE`);
      await client.query(`GRANT SELECT ON platform_visual_app_irs, platform_cloud_usage_events TO ${nonOwnerRole}`);
      await client.query("BEGIN");
      await client.query(`SET LOCAL ROLE ${nonOwnerRole}`);
      await client.query("SELECT set_config('vibress.application_id', 'crm-app', true)");
      await client.query("SELECT set_config('vibress.tenant_id', 'tenant-b', true)");
      const deniedRead = await client.query(`SELECT COUNT(*)::int AS cnt FROM platform_visual_app_irs WHERE installation_id = $1`, [installId]);
      expect(deniedRead.rows[0]?.cnt).toBe(0);
      await client.query("COMMIT");
    } finally {
      await client.query("RESET ROLE").catch(() => {});
      await client.query(`REVOKE ALL ON platform_visual_app_irs, platform_cloud_usage_events FROM ${nonOwnerRole}`).catch(() => {});
      await client.query(`DROP ROLE IF EXISTS ${nonOwnerRole}`).catch(() => {});
      client.release();
    }
    await app.close();
  });

  it("M05/M10: enforces Node --permission and Linux container sandbox against fs/net/child_process escape", async () => {
    const clean = await runInIsolatedOsProcess({
      code: "console.log(JSON.stringify({ hasDb: Boolean(process.env.DATABASE_URL), hasRedis: Boolean(process.env.REDIS_URL), hasSecret: Boolean(process.env.VIBRESS_ENCRYPTION_KEY), keys: Object.keys(process.env).length }))",
    });
    expect(clean.ok).toBe(true);
    const parsed = JSON.parse(clean.stdout) as { hasDb: boolean; hasRedis: boolean; hasSecret: boolean; keys: number };
    expect(parsed.hasDb).toBe(false);
    expect(parsed.hasRedis).toBe(false);
    expect(parsed.hasSecret).toBe(false);
    expect(parsed.keys).toBeLessThanOrEqual(1);

    // Adversarial fs write blocked by --permission
    const fsWriteEscape = await runInIsolatedOsProcess({
      code: "require('node:fs').writeFileSync('/tmp/vibress-escape.txt', 'pwn')",
    });
    expect(fsWriteEscape.ok).toBe(false);
    expect(fsWriteEscape.stderr).toContain("ERR_ACCESS_DENIED");

    // Adversarial fs read blocked by --permission
    const fsReadEscape = await runInIsolatedOsProcess({
      code: "require('node:fs').readFileSync('/etc/passwd', 'utf8')",
    });
    expect(fsReadEscape.ok).toBe(false);
    expect(fsReadEscape.stderr).toContain("ERR_ACCESS_DENIED");

    // Adversarial child_process spawn blocked by --permission
    const childEscape = await runInIsolatedOsProcess({
      code: "require('node:child_process').execSync('id')",
    });
    expect(childEscape.ok).toBe(false);
    expect(childEscape.stderr).toContain("ERR_ACCESS_DENIED");

    // Infinite loop killed by SIGKILL timeout
    const hung = await runInIsolatedOsProcess({
      code: "while(true){}",
      timeoutMs: 100,
    });
    expect(hung.ok).toBe(false);
    expect(hung.timedOut).toBe(true);

    // Real Linux container sandbox (--network=none --read-only --cap-drop=ALL --user=nobody)
    const containerOk = await runInLinuxContainerSandbox({
      code: "let writeErr=''; try{require('node:fs').writeFileSync('/tmp/x','1')}catch(e){writeErr=e.code}; console.log(JSON.stringify({uid:process.getuid?.(), writeErr}))",
    });
    expect(containerOk.ok).toBe(true);
    const cParsed = JSON.parse(containerOk.stdout) as { uid: number; writeErr: string };
    expect(cParsed.uid).toBe(65534);
    expect(cParsed.writeErr).toBe("ERR_ACCESS_DENIED");
  }, 20000);

  it("M11-E06: persists idempotent cloud usage metering in PG16 with advisory-lock concurrency safety", async () => {
    const r1 = await recordCloudUsageEventPg({
      pool,
      installationId: installId,
      applicationId: "crm-app",
      tenantId: "tenant-a",
      eventId: "pg-evt-1",
      units: 30,
      quotaUnits: 50,
      providerMode: "disposable-test",
    });
    expect(r1).toEqual({ status: "RECORDED", usedUnits: 30 });

    const dup = await recordCloudUsageEventPg({
      pool,
      installationId: installId,
      applicationId: "crm-app",
      tenantId: "tenant-a",
      eventId: "pg-evt-1",
      units: 30,
      quotaUnits: 50,
      providerMode: "disposable-test",
    });
    expect(dup).toEqual({ status: "DUPLICATE_IGNORED", usedUnits: 30 });

    // Concurrent race test: two simultaneous 15-unit charges against remaining 20 units (30+15+15=60 > 50)
    const [c1, c2] = await Promise.allSettled([
      recordCloudUsageEventPg({
        pool,
        installationId: installId,
        applicationId: "crm-app",
        tenantId: "tenant-a",
        eventId: "pg-evt-race-1",
        units: 15,
        quotaUnits: 50,
        providerMode: "disposable-test",
      }),
      recordCloudUsageEventPg({
        pool,
        installationId: installId,
        applicationId: "crm-app",
        tenantId: "tenant-a",
        eventId: "pg-evt-race-2",
        units: 15,
        quotaUnits: 50,
        providerMode: "disposable-test",
      }),
    ]);
    const fulfilled = [c1, c2].filter((r) => r.status === "fulfilled");
    const rejected = [c1, c2].filter((r) => r.status === "rejected");
    expect(fulfilled.length).toBe(1);
    expect(rejected.length).toBe(1);
  });
});
