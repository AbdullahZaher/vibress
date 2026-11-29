/**
 * M02 Track B — disposable concurrent authorization Worker fixture.
 *
 * NOT a production entry point. Composes the real `executePlatformActionJob`
 * with real BullMQ and a NONOWNER PostgreSQL role. Adds a transaction-bound
 * membership version fence and records the effective database role so a drill
 * can prove cross-role and stale-version behavior.
 */
import { Pool, type PoolClient, type QueryResult } from "pg";
import {
  asApplicationId,
  asPrincipalId,
  asTenantId,
  type VerifiedPrincipal,
} from "../../../packages/platform-kernel/src/identity.ts";
import {
  TenantUnitOfWork,
  type PoolClientLike,
  type PoolLike,
  type ScopedTransaction,
} from "../../../packages/tenancy/src/unit-of-work.ts";
import {
  executePlatformActionJob,
  type PlatformActionExecutorOptions,
  type PlatformActionHandler,
} from "../../../packages/tenancy/src/platform-action.ts";
import type { MembershipRecord } from "../../../packages/tenancy/src/scope.ts";
import {
  Worker,
  QUEUE_NAMES,
  getBullMqRedisConnection,
  getQueueIsolationOptions,
  type PlatformActionQueueJob,
} from "../../../packages/queue/src/index.ts";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

const runtimeDatabaseUrl = required("M02B_RUNTIME_DATABASE_URL");
const secret = required("M02B_SECRET");
const applicationId = required("M02B_APPLICATION_ID");
const installationId = required("M02B_INSTALLATION_ID");
const tenantId = required("M02B_TENANT_ID");
const principalId = required("M02B_PRINCIPAL_ID");
const expectedVersion = required("M02B_AUTH_VERSION");
const authDelayMs = Number(process.env.M02B_AUTH_DELAY_MS ?? 0);
const label = process.env.M02B_WORKER_LABEL ?? `worker-${process.pid}`;

class ScopedClient implements PoolClientLike {
  constructor(private readonly client: PoolClient) {
    this.client.on("error", (error) => {
      console.error(`CLIENT_ERROR ${label} ${error.message}`);
    });
  }
  async query<TRow = unknown>(
    sql: string,
    parameters?: readonly unknown[],
  ): Promise<QueryResult<TRow>> {
    return this.client.query<TRow>(sql, parameters as unknown[] | undefined);
  }
  release(destroy?: boolean): void {
    this.client.release(destroy);
  }
}
class ScopedPool implements PoolLike {
  constructor(private readonly pool: Pool) {}
  async connect(): Promise<PoolClientLike> {
    return new ScopedClient(await this.pool.connect());
  }
}

const pool = new Pool({ connectionString: runtimeDatabaseUrl, max: 3 });
pool.on("error", (error) => console.error(`POOL_ERROR ${label} ${error.message}`));
const unitOfWork = new TenantUnitOfWork(new ScopedPool(pool));

const principal: VerifiedPrincipal = {
  id: asPrincipalId(principalId),
  kind: "staff",
  applicationId: asApplicationId(applicationId),
  tenantIds: [asTenantId(tenantId)],
  roles: ["worker"],
  permissions: ["jobs.apply"],
};
const membership: MembershipRecord = {
  applicationId: asApplicationId(applicationId),
  tenantId: asTenantId(tenantId),
  principalId: asPrincipalId(principalId),
  active: true,
  roles: ["worker"],
  permissions: ["jobs.apply"],
};

const handler: PlatformActionHandler = async ({ transaction, envelope }) => {
  await transaction.query(
    `INSERT INTO m02b_effects
       (application_id, tenant_id, nonce, principal_id, db_role)
     VALUES ($1, $2, $3, $4, current_user)`,
    [
      envelope.applicationId,
      envelope.tenantId,
      envelope.nonce,
      envelope.principalId,
    ],
  );
};

const options: PlatformActionExecutorOptions = {
  verification: {
    secret,
    expectedApplicationId: applicationId,
    expectedInstallationId: installationId,
    now: Date.now(),
    maxAgeSeconds: 3600,
  },
  principals: {
    resolve: async (input) =>
      input.applicationId === applicationId && input.principalId === principalId
        ? principal
        : null,
  },
  memberships: {
    resolve: async (candidatePrincipal, candidateApplication, candidateTenant) =>
      candidatePrincipal === principalId &&
      candidateApplication === applicationId &&
      candidateTenant === tenantId
        ? membership
        : null,
  },
  unitOfWork,
  handlers: { "crm.deal.approve": handler },
  policyVersion: "m02b-drill-p1",
  assertCurrentAuthority: async (
    transaction: ScopedTransaction,
    envelope,
  ) => {
    if (authDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, authDelayMs));
    }
    await transaction.query(
      `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
      [
        `m02b-authority:${envelope.applicationId}:${envelope.tenantId}:${envelope.principalId}`,
      ],
    );
    const result = await transaction.query<{
      active: boolean;
      version: string;
    }>(
      `SELECT active, version FROM m02b_authority
       WHERE application_id = $1 AND tenant_id = $2 AND principal_id = $3`,
      [envelope.applicationId, envelope.tenantId, envelope.principalId],
    );
    const row = result.rows[0];
    if (!row?.active) {
      throw new Error("authority revoked");
    }
    if (row.version !== expectedVersion) {
      throw new Error(
        `stale membership version (expected ${expectedVersion}, have ${row.version})`,
      );
    }
  },
};

const worker = new Worker<PlatformActionQueueJob>(
  QUEUE_NAMES.PLATFORM_ACTIONS,
  async (job) => {
    await executePlatformActionJob(job.data, options);
  },
  {
    connection: getBullMqRedisConnection(),
    ...getQueueIsolationOptions(),
    concurrency: 1,
    lockDuration: 1000,
    stalledInterval: 500,
    maxStalledCount: 5,
  },
);
worker.on("ready", () => console.log(`READY ${label} ${process.pid}`));
worker.on("failed", (job, error) => {
  console.log(`FAILED ${label} ${job?.id ?? "unknown"} ${error.message}`);
});
worker.on("error", (error) => console.error(`ERROR ${label} ${error.message}`));

async function shutdown(): Promise<void> {
  await worker.close().catch(() => undefined);
  await pool.end().catch(() => undefined);
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
