import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import {
  asApplicationId,
  asPrincipalId,
  asTenantId,
  type VerifiedPrincipal,
} from "@vibress/platform-kernel";
import {
  Queue,
  QueueEvents,
  QUEUE_NAMES,
  getBullMqRedisConnection,
  platformActionJobId,
  type Job,
  type PlatformActionQueueJob,
} from "@vibress/queue";
import {
  TenantUnitOfWork,
  createWorkerEnvelope,
  verifyTenantScope,
  type MembershipRecord,
  type PlatformActionHandler,
  type ScopedTransaction,
  type VerifiedScope,
  type WorkerEnvelope,
} from "@vibress/tenancy";
import { PlatformActionWorker } from "../../apps/worker/src/processors/platform-action-worker";

/**
 * Real BullMQ + Redis 7 + PostgreSQL 16 proof for the M02 platform action
 * Worker path. Two independent consumer instances process duplicate
 * deliveries of the same signed operation; the durable receipt must collapse
 * them to one committed SQL effect.
 *
 * This is not a claim of exactly-once message delivery. It is at-most-one
 * committed SQL effect for one immutable operation identity.
 */

const SECRET = "m02-platform-action-disposable-signing-key";
const RUNTIME_ROLE = "vibress_m02a_runtime";
const RUNTIME_PASSWORD = "m02a_runtime_password";
const QUEUE_NAME = QUEUE_NAMES.PLATFORM_ACTIONS;

const fixture = {
  applicationId: `app-m02w-${randomUUID()}`,
  installationId: `install-m02w-${randomUUID()}`,
  tenantId: `tenant-m02w-${randomUUID()}`,
  principalId: `principal-m02w-${randomUUID()}`,
};

let ownerPool: Pool;
let runtimePool: Pool;
let unitOfWork: TenantUnitOfWork;
let queue: Queue<PlatformActionQueueJob>;
let events: QueueEvents;
let workers: PlatformActionWorker[] = [];
let flakyAttempts = 0;

function scopeFor(): VerifiedScope {
  const applicationId = asApplicationId(fixture.applicationId);
  const tenantId = asTenantId(fixture.tenantId);
  const principalId = asPrincipalId(fixture.principalId);
  const permissions = ["jobs.apply"];
  const principal: VerifiedPrincipal = {
    id: principalId,
    kind: "staff",
    applicationId,
    tenantIds: [tenantId],
    roles: ["worker"],
    permissions,
  };
  return verifyTenantScope({
    applicationId,
    tenantId,
    principal,
    membership: {
      applicationId,
      tenantId,
      principalId,
      active: true,
      roles: ["worker"],
      permissions,
    },
    authorization: { allowed: true, permissions, policyVersion: "p1" },
  });
}

function principal(): VerifiedPrincipal {
  return scopeFor().principal;
}

function membership(): MembershipRecord {
  return {
    applicationId: asApplicationId(fixture.applicationId),
    tenantId: asTenantId(fixture.tenantId),
    principalId: asPrincipalId(fixture.principalId),
    active: true,
    roles: ["worker"],
    permissions: ["jobs.apply"],
  };
}

function envelopeFor(
  jobType = "crm.deal.approve",
  nonce = `operation-${randomUUID()}`,
  payload: unknown = { dealId: "deal-1", amount: 5 },
): WorkerEnvelope {
  return createWorkerEnvelope(
    {
      installationId: fixture.installationId,
      applicationId: fixture.applicationId,
      tenantId: fixture.tenantId,
      principalId: fixture.principalId,
      jobType,
      schemaRevision: "rev-1",
      nonce,
      issuedAt: Date.now(),
      payload,
    },
    SECRET,
  );
}

async function effectCount(nonce: string): Promise<number> {
  const result = await ownerPool.query<{ n: number }>(
    "SELECT COUNT(*)::int AS n FROM m02a_protected_effects WHERE nonce = $1",
    [nonce],
  );
  return result.rows[0]?.n ?? 0;
}

async function receiptCount(nonce: string): Promise<number> {
  const result = await ownerPool.query<{ n: number }>(
    "SELECT COUNT(*)::int AS n FROM platform_worker_effect_receipts WHERE nonce = $1",
    [nonce],
  );
  return result.rows[0]?.n ?? 0;
}

async function enqueue(
  envelope: WorkerEnvelope,
  options: { jobId?: string; attempts?: number } = {},
): Promise<Job<PlatformActionQueueJob>> {
  return queue.add(
    "execute",
    { envelope },
    {
      jobId: options.jobId ?? platformActionJobId(envelope),
      attempts: options.attempts ?? 1,
      backoff: { type: "fixed", delay: 10 },
      removeOnComplete: 100,
      removeOnFail: 100,
    },
  );
}

async function waitFor(job: Job<PlatformActionQueueJob>): Promise<void> {
  await job.waitUntilFinished(events, 30000);
}

beforeAll(async () => {
  const databaseUrl = process.env.DATABASE_URL;
  const redisUrl = process.env.REDIS_URL;
  if (!databaseUrl || !redisUrl) {
    throw new Error("DATABASE_URL and REDIS_URL are required for the Worker proof");
  }
  const parsed = new URL(databaseUrl);
  if (!["localhost", "127.0.0.1", "::1"].includes(parsed.hostname)) {
    throw new Error("Worker proof refuses a non-loopback database host");
  }
  const redisHost = new URL(redisUrl).hostname;
  if (!["localhost", "127.0.0.1", "::1"].includes(redisHost)) {
    throw new Error("Worker proof refuses a non-loopback Redis host");
  }

  ownerPool = new Pool({ connectionString: databaseUrl, max: 4 });
  await ownerPool.query("SELECT 1");

  await ownerPool.query(`
    CREATE TABLE IF NOT EXISTS m02a_protected_effects (
      id bigserial PRIMARY KEY,
      application_id text NOT NULL,
      tenant_id text NOT NULL,
      nonce text NOT NULL,
      principal_id text NOT NULL
    )
  `);
  await ownerPool.query(`
    CREATE TABLE IF NOT EXISTS m02a_authority (
      application_id text NOT NULL,
      tenant_id text NOT NULL,
      principal_id text NOT NULL,
      active boolean NOT NULL,
      PRIMARY KEY (application_id, tenant_id, principal_id)
    )
  `);

  await ownerPool.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${RUNTIME_ROLE}') THEN
        CREATE ROLE ${RUNTIME_ROLE} LOGIN PASSWORD '${RUNTIME_PASSWORD}'
          NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
      ELSE
        ALTER ROLE ${RUNTIME_ROLE} WITH LOGIN PASSWORD '${RUNTIME_PASSWORD}'
          NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
      END IF;
    END
    $$;
  `);
  await ownerPool.query(`GRANT CONNECT ON DATABASE ${parsed.pathname.slice(1)} TO ${RUNTIME_ROLE}`);
  await ownerPool.query(`GRANT USAGE ON SCHEMA public TO ${RUNTIME_ROLE}`);
  await ownerPool.query(
    `GRANT SELECT, INSERT ON platform_worker_effect_receipts TO ${RUNTIME_ROLE}`,
  );
  await ownerPool.query(
    `GRANT INSERT, SELECT ON m02a_protected_effects TO ${RUNTIME_ROLE}`,
  );
  await ownerPool.query(
    `GRANT USAGE, SELECT ON SEQUENCE m02a_protected_effects_id_seq TO ${RUNTIME_ROLE}`,
  );
  await ownerPool.query(
    `GRANT SELECT, UPDATE ON m02a_authority TO ${RUNTIME_ROLE}`,
  );
  await ownerPool.query(`REVOKE UPDATE, DELETE, TRUNCATE ON platform_worker_effect_receipts FROM ${RUNTIME_ROLE}`);

  await ownerPool.query(
    `INSERT INTO platform_applications (id, name) VALUES ($1, $1)
     ON CONFLICT (id) DO NOTHING`,
    [fixture.applicationId],
  );
  await ownerPool.query(
    `INSERT INTO platform_installations (id, application_id, environment)
     VALUES ($1, $2, 'test') ON CONFLICT (id) DO NOTHING`,
    [fixture.installationId, fixture.applicationId],
  );
  await ownerPool.query(
    `INSERT INTO platform_tenants (id, application_id, name)
     VALUES ($1, $2, $1) ON CONFLICT (id) DO NOTHING`,
    [fixture.tenantId, fixture.applicationId],
  );
  await ownerPool.query(
    `INSERT INTO platform_memberships
       (application_id, tenant_id, principal_id, active, roles, permissions)
     VALUES ($1, $2, $3, true, ARRAY['worker'], ARRAY['jobs.apply'])
     ON CONFLICT (application_id, tenant_id, principal_id) DO NOTHING`,
    [fixture.applicationId, fixture.tenantId, fixture.principalId],
  );
  await ownerPool.query(
    `INSERT INTO m02a_authority
       (application_id, tenant_id, principal_id, active)
     VALUES ($1, $2, $3, true)
     ON CONFLICT (application_id, tenant_id, principal_id)
     DO UPDATE SET active = true`,
    [fixture.applicationId, fixture.tenantId, fixture.principalId],
  );

  const runtimeUrl = new URL(databaseUrl);
  runtimeUrl.username = RUNTIME_ROLE;
  runtimeUrl.password = RUNTIME_PASSWORD;
  runtimePool = new Pool({ connectionString: runtimeUrl.toString(), max: 8 });
  await runtimePool.query("SELECT 1");
  unitOfWork = new TenantUnitOfWork(runtimePool);

  const handlers: Record<string, PlatformActionHandler> = {
    "crm.deal.approve": async ({ transaction, envelope }) => {
      await transaction.query(
        `INSERT INTO m02a_protected_effects
           (application_id, tenant_id, nonce, principal_id)
         VALUES ($1, $2, $3, $4)`,
        [
          envelope.applicationId,
          envelope.tenantId,
          envelope.nonce,
          envelope.principalId,
        ],
      );
    },
    "flaky.action": async ({ transaction, envelope }) => {
      flakyAttempts += 1;
      if (flakyAttempts === 1) {
        throw new Error("disposable first-attempt failure");
      }
      await transaction.query(
        `INSERT INTO m02a_protected_effects
           (application_id, tenant_id, nonce, principal_id)
         VALUES ($1, $2, $3, $4)`,
        [
          envelope.applicationId,
          envelope.tenantId,
          envelope.nonce,
          envelope.principalId,
        ],
      );
    },
  };

  const options = {
    verification: {
      secret: SECRET,
      expectedInstallationId: fixture.installationId,
      expectedApplicationId: fixture.applicationId,
      now: Date.now(),
      maxAgeSeconds: 3600,
    },
    principals: {
      resolve: async (input: { applicationId: string; principalId: string }) =>
        input.applicationId === fixture.applicationId &&
        input.principalId === fixture.principalId
          ? principal()
          : null,
    },
    memberships: {
      resolve: async (
        principalId: string,
        applicationId: string,
        tenantId: string,
      ) =>
        principalId === fixture.principalId &&
        applicationId === fixture.applicationId &&
        tenantId === fixture.tenantId
          ? membership()
          : null,
    },
    unitOfWork,
    handlers,
    policyVersion: "p1",
    assertCurrentAuthority: async (
      transaction: ScopedTransaction,
      envelope: WorkerEnvelope,
    ) => {
      const row = await transaction.query<{ active: boolean }>(
        `SELECT active FROM m02a_authority
         WHERE application_id = $1 AND tenant_id = $2 AND principal_id = $3
         FOR SHARE`,
        [envelope.applicationId, envelope.tenantId, envelope.principalId],
      );
      if (!row.rows[0]?.active) {
        throw new Error("membership is not active");
      }
    },
  };

  queue = new Queue<PlatformActionQueueJob>(QUEUE_NAME, {
    connection: getBullMqRedisConnection(),
  });
  await queue.obliterate({ force: true }).catch(() => undefined);
  events = new QueueEvents(QUEUE_NAME, {
    connection: getBullMqRedisConnection(),
  });

  workers = [
    new PlatformActionWorker({ ...options, concurrency: 2 }),
    new PlatformActionWorker({ ...options, concurrency: 2 }),
  ];
  await Promise.all(workers.map((worker) => worker.start()));
  await new Promise((resolve) => setTimeout(resolve, 500));
}, 60000);

afterAll(async () => {
  await Promise.all(workers.map((worker) => worker.stop().catch(() => undefined)));
  await events?.close().catch(() => undefined);
  await queue?.close().catch(() => undefined);
  await runtimePool?.end().catch(() => undefined);
  await ownerPool?.end().catch(() => undefined);
});

describe("M02 platform action Worker on real BullMQ + PostgreSQL 16", () => {
  it("collapses duplicate deliveries across two consumers to one SQL effect", async () => {
    const envelope = envelopeFor();
    const jobs = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        enqueue(envelope, { jobId: `dup-${index}-${randomUUID()}` }),
      ),
    );
    await Promise.all(jobs.map(waitFor));

    expect(await effectCount(envelope.nonce)).toBe(1);
    expect(await receiptCount(envelope.nonce)).toBe(1);
  });

  it("retries a failed handler and commits the effect exactly once", async () => {
    flakyAttempts = 0;
    const envelope = envelopeFor("flaky.action");
    const job = await enqueue(envelope, { attempts: 2 });
    await waitFor(job);

    expect(flakyAttempts).toBe(2);
    expect(await effectCount(envelope.nonce)).toBe(1);
    expect(await receiptCount(envelope.nonce)).toBe(1);
  });

  it("fails a forged envelope without writing a receipt or effect", async () => {
    const envelope = envelopeFor();
    const forged = { ...envelope, payload: { dealId: "tampered" } };
    const job = await enqueue(forged as WorkerEnvelope);
    await expect(waitFor(job)).rejects.toThrow();

    expect(await effectCount(envelope.nonce)).toBe(0);
    expect(await receiptCount(envelope.nonce)).toBe(0);
  });

  it("fails an unregistered action without writing a receipt", async () => {
    const envelope = envelopeFor("unknown.action");
    const job = await enqueue(envelope);
    await expect(waitFor(job)).rejects.toThrow();

    expect(await receiptCount(envelope.nonce)).toBe(0);
  });

  it("fails closed after membership revocation inside the transaction fence", async () => {
    await ownerPool.query(
      `UPDATE m02a_authority SET active = false
       WHERE application_id = $1 AND tenant_id = $2 AND principal_id = $3`,
      [fixture.applicationId, fixture.tenantId, fixture.principalId],
    );
    try {
      const envelope = envelopeFor();
      const job = await enqueue(envelope);
      await expect(waitFor(job)).rejects.toThrow();
      expect(await receiptCount(envelope.nonce)).toBe(0);
      expect(await effectCount(envelope.nonce)).toBe(0);
    } finally {
      await ownerPool.query(
        `UPDATE m02a_authority SET active = true
         WHERE application_id = $1 AND tenant_id = $2 AND principal_id = $3`,
        [fixture.applicationId, fixture.tenantId, fixture.principalId],
      );
    }
  });
});
