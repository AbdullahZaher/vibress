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
  TenantUnitOfWork,
  createWorkerEnvelope,
  runAtomicWorkerSqlEffect,
  verifyTenantScope,
  WorkerEnvelopeError,
  type MembershipRecord,
  type ScopedTransaction,
  type TenantUnitOfWorkRunner,
  type VerifiedScope,
  type WorkerEnvelope,
  type WorkerEnvelopeInput,
} from "@vibress/tenancy";

/**
 * Real PostgreSQL 16 proof for the M02 atomic Worker SQL receipt contract.
 *
 * This suite deliberately uses a NONOWNER, NOBYPASSRLS login role with only
 * SELECT/INSERT on the receipt ledger and INSERT on the protected effect table.
 * It is the execution evidence the draft candidate lacked: the mock suite in
 * packages/tenancy proves control flow only.
 *
 * Requires DATABASE_URL to point at a disposable PostgreSQL 16 database whose
 * login can create roles and the test fixture tables. It must never run
 * against production.
 */

const SECRET = "m02-atomic-worker-receipts-disposable-signing-key";
const RUNTIME_ROLE = "vibress_m02a_runtime";
const RUNTIME_PASSWORD = "m02a_runtime_password";

interface Fixture {
  readonly applicationId: string;
  readonly installationId: string;
  readonly tenantId: string;
  readonly principalId: string;
}

const appA: Fixture = {
  applicationId: `app-m02a-${randomUUID()}`,
  installationId: `install-m02a-a-${randomUUID()}`,
  tenantId: `tenant-m02a-a-${randomUUID()}`,
  principalId: `principal-m02a-${randomUUID()}`,
};
const appB: Fixture = {
  applicationId: `app-m02b-${randomUUID()}`,
  installationId: `install-m02b-${randomUUID()}`,
  tenantId: `tenant-m02b-${randomUUID()}`,
  principalId: `principal-m02b-${randomUUID()}`,
};
const tenantA2 = `tenant-m02a2-${randomUUID()}`;
const installationA2 = `install-m02a-a2-${randomUUID()}`;

let ownerPool: Pool;
let runtimePool: Pool;
let unitOfWork: TenantUnitOfWork;
let runtimeConnectionString: string;

function runtimeUrlFrom(databaseUrl: string): string {
  const url = new URL(databaseUrl);
  url.username = RUNTIME_ROLE;
  url.password = RUNTIME_PASSWORD;
  return url.toString();
}

function scopeFor(
  fixture: Fixture,
  tenantId = fixture.tenantId,
  principalId = fixture.principalId,
): VerifiedScope {
  const applicationId = asApplicationId(fixture.applicationId);
  const tenant = asTenantId(tenantId);
  const principal = asPrincipalId(principalId);
  const permissions = ["jobs.apply"];
  const verifiedPrincipal: VerifiedPrincipal = {
    id: principal,
    kind: "staff",
    applicationId,
    tenantIds: [tenant],
    roles: ["worker"],
    permissions,
  };
  const membership: MembershipRecord = {
    applicationId,
    tenantId: tenant,
    principalId: principal,
    active: true,
    roles: ["worker"],
    permissions,
  };
  return verifyTenantScope({
    applicationId,
    tenantId: tenant,
    principal: verifiedPrincipal,
    membership,
    authorization: { allowed: true, permissions, policyVersion: "p1" },
  });
}

function envelopeFor(
  fixture: Fixture,
  changes: Partial<WorkerEnvelopeInput> = {},
  secret = SECRET,
): WorkerEnvelope {
  return createWorkerEnvelope(
    {
      installationId: fixture.installationId,
      applicationId: fixture.applicationId,
      tenantId: fixture.tenantId,
      principalId: fixture.principalId,
      jobType: "deal.approve",
      schemaRevision: "rev-1",
      nonce: `operation-${randomUUID()}`,
      issuedAt: Date.now(),
      payload: { dealId: "deal-1", amount: 5 },
      ...changes,
    },
    secret,
  );
}

async function execute(
  fixture: Fixture,
  envelope: WorkerEnvelope,
  options: {
    scope?: VerifiedScope;
    runner?: TenantUnitOfWorkRunner;
    effect?: (transaction: ScopedTransaction) => Promise<void>;
    authority?: (transaction: ScopedTransaction) => Promise<void>;
    expectedInstallationId?: string;
    expectedApplicationId?: string;
  } = {},
) {
  const scope = options.scope ?? scopeFor(fixture);
  return runAtomicWorkerSqlEffect({
    envelope,
    scope,
    verification: {
      secret: SECRET,
      expectedInstallationId:
        options.expectedInstallationId ?? fixture.installationId,
      expectedApplicationId:
        options.expectedApplicationId ?? fixture.applicationId,
      now: Date.now(),
    },
    unitOfWork: options.runner ?? unitOfWork,
    assertCurrentAuthority: async (transaction) => {
      if (options.authority) return options.authority(transaction);
      await transaction.query("SELECT 1");
    },
    sqlEffect: async (transaction, verified) => {
      if (options.effect) return options.effect(transaction);
      await transaction.query(
        `INSERT INTO m02a_protected_effects
           (application_id, tenant_id, nonce, principal_id)
         VALUES ($1, $2, $3, $4)`,
        [
          verified.applicationId,
          verified.tenantId,
          verified.nonce,
          verified.principalId,
        ],
      );
    },
  });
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

async function insertFixture(pool: Pool, fixture: Fixture): Promise<void> {
  await pool.query(
    `INSERT INTO platform_applications (id, name) VALUES ($1, $1)
     ON CONFLICT (id) DO NOTHING`,
    [fixture.applicationId],
  );
  await pool.query(
    `INSERT INTO platform_installations (id, application_id, environment)
     VALUES ($1, $2, 'test') ON CONFLICT (id) DO NOTHING`,
    [fixture.installationId, fixture.applicationId],
  );
  await pool.query(
    `INSERT INTO platform_tenants (id, application_id, name)
     VALUES ($1, $2, $1) ON CONFLICT (id) DO NOTHING`,
    [fixture.tenantId, fixture.applicationId],
  );
  await pool.query(
    `INSERT INTO platform_memberships
       (application_id, tenant_id, principal_id, active, roles, permissions)
     VALUES ($1, $2, $3, true, ARRAY['worker'], ARRAY['jobs.apply'])
     ON CONFLICT (application_id, tenant_id, principal_id) DO NOTHING`,
    [fixture.applicationId, fixture.tenantId, fixture.principalId],
  );
}

beforeAll(async () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required for the M02 receipt PostgreSQL proof");
  }
  const parsed = new URL(databaseUrl);
  if (!["localhost", "127.0.0.1", "::1"].includes(parsed.hostname)) {
    throw new Error(
      "M02 receipt proof refuses a non-loopback database host; use disposable PostgreSQL 16",
    );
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
  await ownerPool.query(`REVOKE UPDATE, DELETE, TRUNCATE ON platform_worker_effect_receipts FROM ${RUNTIME_ROLE}`);

  await insertFixture(ownerPool, appA);
  await insertFixture(ownerPool, appB);
  await ownerPool.query(
    `INSERT INTO platform_installations (id, application_id, environment)
     VALUES ($1, $2, 'test') ON CONFLICT (id) DO NOTHING`,
    [installationA2, appA.applicationId],
  );
  await ownerPool.query(
    `INSERT INTO platform_tenants (id, application_id, name) VALUES ($1, $2, $1)
     ON CONFLICT (id) DO NOTHING`,
    [tenantA2, appA.applicationId],
  );

  runtimeConnectionString = runtimeUrlFrom(databaseUrl);
  runtimePool = new Pool({ connectionString: runtimeConnectionString, max: 12 });
  await runtimePool.query("SELECT 1");
  unitOfWork = new TenantUnitOfWork(runtimePool);
}, 60000);

afterAll(async () => {
  await runtimePool?.end().catch(() => undefined);
  await ownerPool?.end().catch(() => undefined);
});

describe("M02 atomic Worker SQL receipts on real PostgreSQL 16", () => {
  it("commits exactly one SQL effect and returns durable completion on replay", async () => {
    const envelope = envelopeFor(appA);
    const first = await execute(appA, envelope);
    const replay = await execute(appA, envelope);

    expect(first.status).toBe("applied");
    expect(replay.status).toBe("already_committed");
    expect(await effectCount(envelope.nonce)).toBe(1);
    expect(await receiptCount(envelope.nonce)).toBe(1);
  });

  it("serializes ten concurrent deliveries of the same operation to one effect", async () => {
    const envelope = envelopeFor(appA);
    const results = await Promise.all(
      Array.from({ length: 10 }, () => execute(appA, envelope)),
    );
    expect(results.filter((r) => r.status === "applied")).toHaveLength(1);
    expect(results.filter((r) => r.status === "already_committed")).toHaveLength(9);
    expect(await effectCount(envelope.nonce)).toBe(1);
    expect(await receiptCount(envelope.nonce)).toBe(1);
  });

  it("rejects a replayed nonce carrying a different authenticated payload", async () => {
    const nonce = `operation-${randomUUID()}`;
    const original = envelopeFor(appA, { nonce });
    await execute(appA, original);
    await expect(
      execute(appA, envelopeFor(appA, { nonce, payload: { dealId: "deal-2" } })),
    ).rejects.toMatchObject({ code: "IDENTITY_CONFLICT" });
    expect(await effectCount(nonce)).toBe(1);
  });

  it("scopes the same nonce independently per tenant, application and installation", async () => {
    const nonce = `operation-${randomUUID()}`;
    const a = envelopeFor(appA, { nonce });
    const aSecondTenant = envelopeFor(appA, { nonce, tenantId: tenantA2 });
    const b = envelopeFor(appB, { nonce });

    expect((await execute(appA, a)).status).toBe("applied");
    expect(
      (
        await execute(appA, aSecondTenant, {
          scope: scopeFor(appA, tenantA2),
        })
      ).status,
    ).toBe("applied");
    expect(
      (
        await execute(appB, b, {
          scope: scopeFor(appB),
        })
      ).status,
    ).toBe("applied");

    expect(await effectCount(nonce)).toBe(3);
    expect(await receiptCount(nonce)).toBe(3);
  });

  it("scopes the same nonce independently per installation under one application", async () => {
    const nonce = `operation-${randomUUID()}`;
    const first = envelopeFor(appA, { nonce });
    const second = envelopeFor(appA, { nonce, installationId: installationA2 });

    expect((await execute(appA, first)).status).toBe("applied");
    expect(
      (
        await execute(appA, second, {
          expectedInstallationId: installationA2,
        })
      ).status,
    ).toBe("applied");

    expect(await effectCount(nonce)).toBe(2);
    expect(await receiptCount(nonce)).toBe(2);
  });

  it("rejects an envelope presented to the wrong installation", async () => {
    const envelope = envelopeFor(appA);
    await expect(
      execute(appA, envelope, {
        expectedInstallationId: appB.installationId,
      }),
    ).rejects.toMatchObject({ code: "INSTALLATION_MISMATCH" });
    expect(await receiptCount(envelope.nonce)).toBe(0);
    expect(await effectCount(envelope.nonce)).toBe(0);
  });

  it("rolls back the receipt when the protected SQL effect fails", async () => {
    const nonce = `operation-${randomUUID()}`;
    const envelope = envelopeFor(appA, { nonce });
    let fail = true;
    await expect(
      execute(appA, envelope, {
        effect: async (transaction) => {
          if (fail) {
            fail = false;
            throw new Error("disposable protected effect failed");
          }
          await transaction.query(
            `INSERT INTO m02a_protected_effects
               (application_id, tenant_id, nonce, principal_id)
             VALUES ($1, $2, $3, $4)`,
            [appA.applicationId, appA.tenantId, nonce, appA.principalId],
          );
        },
      }),
    ).rejects.toThrow("disposable protected effect failed");

    expect(await receiptCount(nonce)).toBe(0);
    expect(await effectCount(nonce)).toBe(0);

    const retry = await execute(appA, envelope);
    expect(retry.status).toBe("applied");
    expect(await effectCount(nonce)).toBe(1);
  });

  it("reconciles an unknown COMMIT by replaying the same signed operation", async () => {
    const nonce = `operation-${randomUUID()}`;
    const envelope = envelopeFor(appA, { nonce });
    let loseAcknowledgment = true;
    const flakyRunner: TenantUnitOfWorkRunner = {
      run: async (scope, work) => {
        const result = await unitOfWork.run(scope, work);
        if (loseAcknowledgment) {
          loseAcknowledgment = false;
          throw new Error("connection lost after COMMIT; outcome unknown");
        }
        return result;
      },
    };

    await expect(
      execute(appA, envelope, { runner: flakyRunner }),
    ).rejects.toThrow("outcome unknown");
    expect(await effectCount(nonce)).toBe(1);
    expect(await receiptCount(nonce)).toBe(1);

    const replay = await execute(appA, envelope);
    expect(replay.status).toBe("already_committed");
    expect(await effectCount(nonce)).toBe(1);
  });

  it("fails closed for a forged envelope without writing a receipt or effect", async () => {
    const envelope = envelopeFor(appA);
    const forged = { ...envelope, payload: { dealId: "tampered" } };
    await expect(execute(appA, forged)).rejects.toBeInstanceOf(WorkerEnvelopeError);
    expect(await effectCount(envelope.nonce)).toBe(0);
    expect(await receiptCount(envelope.nonce)).toBe(0);
  });

  it("denies receipt visibility without transaction-local tenant context", async () => {
    const envelope = envelopeFor(appA);
    await execute(appA, envelope);

    const unscoped = await runtimePool.query<{ n: number }>(
      "SELECT COUNT(*)::int AS n FROM platform_worker_effect_receipts",
    );
    expect(unscoped.rows[0]?.n).toBe(0);

    const client = await runtimePool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `SELECT set_config('vibress.application_id', $1, true),
                set_config('vibress.tenant_id', $2, true),
                set_config('vibress.principal_id', $3, true)`,
        [appA.applicationId, appA.tenantId, appA.principalId],
      );
      const scoped = await client.query<{ n: number }>(
        "SELECT COUNT(*)::int AS n FROM platform_worker_effect_receipts WHERE nonce = $1",
        [envelope.nonce],
      );
      expect(scoped.rows[0]?.n).toBe(1);
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  });

  it("denies a runtime role INSERT that does not match the transaction tenant", async () => {
    const client = await runtimePool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `SELECT set_config('vibress.application_id', $1, true),
                set_config('vibress.tenant_id', $2, true),
                set_config('vibress.principal_id', $3, true)`,
        [appA.applicationId, tenantA2, appA.principalId],
      );
      await expect(
        client.query(
          `INSERT INTO platform_worker_effect_receipts
             (installation_id, application_id, tenant_id, nonce,
              principal_id, job_type, schema_revision, payload_digest)
           VALUES ($1, $2, $3, $4, $5, 'deal.approve', 'rev-1', $6)`,
          [
            appA.installationId,
            appA.applicationId,
            appA.tenantId,
            `forged-${randomUUID()}`,
            appA.principalId,
            "a".repeat(64),
          ],
        ),
      ).rejects.toMatchObject({ code: "42501" });
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  });

  it("denies a runtime role INSERT that does not match the transaction principal", async () => {
    const client = await runtimePool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `SELECT set_config('vibress.application_id', $1, true),
                set_config('vibress.tenant_id', $2, true),
                set_config('vibress.principal_id', $3, true)`,
        [appA.applicationId, appA.tenantId, appB.principalId],
      );
      await expect(
        client.query(
          `INSERT INTO platform_worker_effect_receipts
             (installation_id, application_id, tenant_id, nonce,
              principal_id, job_type, schema_revision, payload_digest)
           VALUES ($1, $2, $3, $4, $5, 'deal.approve', 'rev-1', $6)`,
          [
            appA.installationId,
            appA.applicationId,
            appA.tenantId,
            `forged-principal-${randomUUID()}`,
            appA.principalId,
            "b".repeat(64),
          ],
        ),
      ).rejects.toMatchObject({ code: "42501" });
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  });

  it("denies a scoped read of another tenant's receipt", async () => {
    const envelope = envelopeFor(appA);
    await execute(appA, envelope);

    const client = await runtimePool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `SELECT set_config('vibress.application_id', $1, true),
                set_config('vibress.tenant_id', $2, true),
                set_config('vibress.principal_id', $3, true)`,
        [appA.applicationId, tenantA2, appA.principalId],
      );
      const scoped = await client.query<{ n: number }>(
        "SELECT COUNT(*)::int AS n FROM platform_worker_effect_receipts WHERE nonce = $1",
        [envelope.nonce],
      );
      expect(scoped.rows[0]?.n).toBe(0);
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  });

  it("denies UPDATE, DELETE and TRUNCATE to the least-privilege runtime role", async () => {
    await expect(
      runtimePool.query("UPDATE platform_worker_effect_receipts SET job_type = job_type"),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      runtimePool.query("DELETE FROM platform_worker_effect_receipts"),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      runtimePool.query("TRUNCATE platform_worker_effect_receipts"),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("does not persist a receipt when authoritative membership is denied", async () => {
    const envelope = envelopeFor(appA);
    await expect(
      execute(appA, envelope, {
        authority: async () => {
          throw new Error("membership revoked");
        },
      }),
    ).rejects.toThrow("membership revoked");
    expect(await receiptCount(envelope.nonce)).toBe(0);
    expect(await effectCount(envelope.nonce)).toBe(0);
  });
});
