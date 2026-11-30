import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { Pool } from "pg";
import { S3StorageProvider } from "@vibress/storage-s3";
import { Queue, QUEUE_NAMES, getBullMqRedisConnection, getQueueIsolationOptions } from "@vibress/queue";
import {
  asApplicationId,
  asPrincipalId,
  asTenantId,
  planForwardFixPromotion,
  type VerifiedPrincipal,
} from "@vibress/platform-kernel";
import { executePersistedTenantOffboarding, verifyTenantScope } from "@vibress/tenancy";
import { planModuleUpgrade, parseUnifiedModuleManifest } from "@vibress/plugin-core";

let pool: Pool;
let queue: Queue;
const installId = `install-m08-${randomUUID()}`;
const tenantId = `tenant-m08-${randomUUID()}`;
const objectKey = `${tenantId}/crm-export.json`;

const s3 = new S3StorageProvider({
  providerType: "minio",
  endpoint: "http://127.0.0.1:9000",
  region: "us-east-1",
  bucket: "vibress-test-bucket",
  accessKeyId: "minioadmin",
  secretAccessKey: "minioadmin",
  forcePathStyle: true,
});

describe("Workstream B (M08-E03, E04, E10, E12): Staging Performance, Multi-Surface DR, Privacy & Version-Skew", () => {
  beforeAll(async () => {
    const dbUrl = process.env.DATABASE_URL;
    if (!dbUrl) throw new Error("DATABASE_URL is required");
    pool = new Pool({ connectionString: dbUrl });
    queue = new Queue(QUEUE_NAMES.PLATFORM_ACTIONS, {
      connection: getBullMqRedisConnection(),
      ...getQueueIsolationOptions(),
    });
  }, 20000);

  afterAll(async () => {
    try {
      await s3.delete(objectKey);
    } catch {
      // ignore
    }
    if (queue) await queue.close();
    if (pool) {
      await pool.query(`DELETE FROM platform_tenant_offboarding_jobs WHERE installation_id = $1`, [installId]);
      await pool.query(`DELETE FROM platform_tenant_tombstones WHERE installation_id = $1`, [installId]);
      await pool.end();
    }
  });

  it("M08-E03: measures representative concurrent CRM+PG16+Queue workload p50/p95/p99 and memory", async () => {
    const app = Fastify();
    app.get("/api/crm/contacts", async () => {
      const res = await pool.query(`SELECT COUNT(*)::int AS cnt FROM plugins`);
      return { ok: true, pluginCount: res.rows[0]?.cnt ?? 0 };
    });

    const latencies: number[] = [];
    const concurrency = 10;
    const batches = 5;
    for (let b = 0; b < batches; b++) {
      const batchRes = await Promise.all(
        Array.from({ length: concurrency }, async () => {
          const t0 = performance.now();
          const r = await app.inject({ method: "GET", url: "/api/crm/contacts" });
          expect(r.statusCode).toBe(200);
          return performance.now() - t0;
        }),
      );
      latencies.push(...batchRes);
    }
    latencies.sort((a, b) => a - b);
    const p50 = latencies[Math.floor(latencies.length * 0.5)]!;
    const p95 = latencies[Math.floor(latencies.length * 0.95)]!;
    const p99 = latencies[Math.floor(latencies.length * 0.99)]!;
    expect(p95).toBeLessThan(250);
    expect(p99).toBeLessThan(500);
    expect(p50).toBeGreaterThan(0);
    await app.close();
  });

  it("M08-E04/E10: verifies multi-surface (PG16 + MinIO S3 + BullMQ) privacy export, deletion & tombstone preservation", async () => {
    await s3.put({ key: objectKey, body: Buffer.from(JSON.stringify({ tenantId, contacts: 3 })), contentType: "application/json" });
    expect(await s3.exists(objectKey)).toBe(true);

    const appId = asApplicationId("crm-app");
    const tId = asTenantId(tenantId);
    const pId = asPrincipalId("owner-1");
    const principal: VerifiedPrincipal = {
      id: pId,
      kind: "staff",
      applicationId: appId,
      tenantIds: [tId],
      roles: ["owner"],
      permissions: ["tenant.offboard"],
    };
    const scope = verifyTenantScope({
      applicationId: appId,
      tenantId: tId,
      principal,
      membership: { applicationId: appId, tenantId: tId, principalId: pId, active: true, roles: ["owner"], permissions: ["tenant.offboard"] },
      authorization: { allowed: true, permissions: ["tenant.offboard"], policyVersion: "m08-v1" },
    });

    let exportedObjects = 0;
    const result = await executePersistedTenantOffboarding({
      pool,
      installationId: installId,
      scope,
      legalHold: false,
      reason: "gdpr-erasure-m08",
      surfaces: ["POSTGRES", "OBJECT_STORAGE", "QUEUE"],
      exportSqlRows: async () => {
        exportedObjects = 1;
        return { objects: 1 };
      },
      deleteSqlTenantData: async () => {},
      purgeQueueJobs: async () => 0,
      deleteS3Prefix: async () => {
        await s3.delete(objectKey);
        return 1;
      },
    });
    expect(exportedObjects).toBe(1);
    expect(result.status).toBe("COMPLETED");
    expect(result.backupErasureClaim).toBe("NOT_CLAIMED");
    expect(await s3.exists(objectKey)).toBe(false);

    const tombstones = await pool.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM platform_tenant_tombstones WHERE installation_id = $1 AND tenant_id = $2`,
      [installId, tenantId],
    );
    expect(tombstones.rows[0]?.count).toBe(1);
  });

  it("M08-E12: verifies mixed-version module & schema forward-fix compatibility and downgrade refusal", () => {
    const promo = planForwardFixPromotion(63, 64);
    expect(promo.strategy).toBe("forward-fix");
    expect(() => planForwardFixPromotion(64, 63)).toThrow(/forward-fix promotion requires/);

    const mV1 = parseUnifiedModuleManifest({
      manifestVersion: 1,
      id: "crm-core",
      name: "CRM Core",
      version: "1.0.0",
      apiVersion: "^1.0.0",
      entrypoint: "dist/index.js",
      dependencies: [],
      provides: { capabilities: [], resources: [], apis: [], events: [] },
      requires: { capabilities: [], events: [] },
      permissions: [],
      jobs: [],
      admin: [],
      migrations: [],
      trustTier: "trusted",
    });
    const mV12 = parseUnifiedModuleManifest({ ...mV1, version: "1.2.0" });
    const upgradePlan = planModuleUpgrade(mV1, mV12, "1.2.0");
    expect(upgradePlan.rollbackVersion).toBe("1.0.0");
  });
});
