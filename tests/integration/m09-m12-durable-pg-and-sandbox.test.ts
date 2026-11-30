import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { Pool } from "pg";
import { recordCloudUsageEventPg, runInIsolatedOsProcess } from "@vibress/platform-kernel";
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
    await app.close();
  });

  it("M05/M10: isolates untrusted code in a separate OS child process with stripped env and SIGKILL timeout", async () => {
    const clean = await runInIsolatedOsProcess({
      code: "console.log(JSON.stringify({ hasDb: Boolean(process.env.DATABASE_URL), hasRedis: Boolean(process.env.REDIS_URL), hasSecret: Boolean(process.env.VIBRESS_ENCRYPTION_KEY), keys: Object.keys(process.env).length }))",
    });
    expect(clean.ok).toBe(true);
    const parsed = JSON.parse(clean.stdout) as { hasDb: boolean; hasRedis: boolean; hasSecret: boolean; keys: number };
    expect(parsed.hasDb).toBe(false);
    expect(parsed.hasRedis).toBe(false);
    expect(parsed.hasSecret).toBe(false);
    expect(parsed.keys).toBeLessThanOrEqual(1);

    const hung = await runInIsolatedOsProcess({
      code: "while(true){}",
      timeoutMs: 100,
    });
    expect(hung.ok).toBe(false);
    expect(hung.timedOut).toBe(true);
  });

  it("M11-E06: persists idempotent cloud usage metering in PG16 with quota enforcement", async () => {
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

    await expect(
      recordCloudUsageEventPg({
        pool,
        installationId: installId,
        applicationId: "crm-app",
        tenantId: "tenant-a",
        eventId: "pg-evt-2",
        units: 25,
        quotaUnits: 50,
        providerMode: "disposable-test",
      }),
    ).rejects.toThrow(/CLOUD_QUOTA_EXCEEDED/);
  });
});
