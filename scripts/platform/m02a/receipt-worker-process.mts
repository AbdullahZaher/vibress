/**
 * M02 Track A — disposable multi-process Worker fixture.
 *
 * This process is NOT a production entry point. It composes the real
 * `executePlatformActionJob` executor with a real BullMQ Worker and a real
 * PostgreSQL runtime role so the fault drill can kill the process at
 * deterministic points around COMMIT.
 *
 * Fault modes:
 *   none                       normal execution
 *   crash_before_commit        exit 42 before the COMMIT reaches PostgreSQL
 *   crash_after_commit         exit 43 after PostgreSQL acknowledged COMMIT,
 *                              before BullMQ can acknowledge the job
 *   connection_loss_on_commit  send COMMIT, destroy the socket before reading
 *                              the response, and let the Unit of Work surface
 *                              an unknown outcome
 *
 * All identities are supplied by the coordinator. No secret or payload is
 * logged.
 */
import { Pool, type PoolClient, type QueryResult } from "pg";
import net from "node:net";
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

type FaultMode =
  | "none"
  | "crash_before_commit"
  | "crash_after_commit"
  | "connection_loss_on_commit";

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is required`);
  }
  return value;
}

const fault = (process.env.M02A_FAULT ?? "none") as FaultMode;
if (
  !["none", "crash_before_commit", "crash_after_commit", "connection_loss_on_commit"].includes(
    fault,
  )
) {
  throw new Error(`unsupported M02A_FAULT: ${fault}`);
}

const runtimeDatabaseUrl = required("M02A_RUNTIME_DATABASE_URL");
const secret = required("M02A_SECRET");
const applicationId = required("M02A_APPLICATION_ID");
const installationId = required("M02A_INSTALLATION_ID");
const tenantId = required("M02A_TENANT_ID");
const principalId = required("M02A_PRINCIPAL_ID");
const workerLabel = process.env.M02A_WORKER_LABEL ?? `worker-${process.pid}`;
const concurrency = Number(process.env.M02A_CONCURRENCY ?? 1);
const lockDuration = Number(process.env.M02A_LOCK_MS ?? 1000);
const stalledInterval = Number(process.env.M02A_STALLED_MS ?? 500);

class FaultClient implements PoolClientLike {
  constructor(
    private readonly client: PoolClient,
    private readonly mode: FaultMode,
  ) {
    this.client.on("error", (error) => {
      console.error(`CLIENT_ERROR ${error.message}`);
    });
  }

  async query<TRow = unknown>(
    sql: string,
    parameters?: readonly unknown[],
  ): Promise<QueryResult<TRow>> {
    const statement = sql.trim().toUpperCase();
    if (statement === "COMMIT") {
      if (this.mode === "crash_before_commit") {
        process.exit(42);
      }
      if (this.mode === "crash_after_commit") {
        await this.client.query(sql, parameters as unknown[] | undefined);
        process.exit(43);
      }
      if (this.mode === "connection_loss_on_commit") {
        // The commit-drop proxy closes the client socket after forwarding
        // COMMIT to PostgreSQL. Forward normally here; the proxy injects the
        // network loss before the response is returned.
        return this.client.query<TRow>(sql, parameters as unknown[] | undefined);
      }
    }
    return this.client.query<TRow>(sql, parameters as unknown[] | undefined);
  }

  release(destroy?: boolean): void {
    this.client.release(destroy);
  }
}

class FaultPool implements PoolLike {
  constructor(
    private readonly pool: Pool,
    private readonly mode: FaultMode,
  ) {}

  async connect(): Promise<PoolClientLike> {
    return new FaultClient(await this.pool.connect(), this.mode);
  }
}

/**
 * Loopback TCP proxy that forwards PostgreSQL traffic, then destroys both
 * sockets immediately after the client sends COMMIT. PostgreSQL receives and
 * may commit the transaction; the client loses the response and surfaces an
 * unknown outcome. This is a real network fault, not a mocked exception.
 */
async function startCommitDropProxy(
  upstream: URL,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = net.createServer((client) => {
    const upstreamSocket = net.connect({
      host: upstream.hostname,
      port: Number(upstream.port),
    });
    let dropped = false;
    client.on("data", (chunk) => {
      const text = chunk.toString("latin1");
      upstreamSocket.write(chunk);
      if (!dropped && /COMMIT/i.test(text)) {
        dropped = true;
        setTimeout(() => {
          client.destroy();
          upstreamSocket.destroy();
        }, 25);
      }
    });
    upstreamSocket.on("data", (chunk) => {
      if (!dropped) {
        client.write(chunk);
      }
    });
    client.on("error", () => undefined);
    upstreamSocket.on("error", () => undefined);
    client.on("close", () => upstreamSocket.destroy());
    upstreamSocket.on("close", () => client.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("commit-drop proxy did not bind a TCP port");
  }
  const url = new URL(upstream.toString());
  url.hostname = "127.0.0.1";
  url.port = String(address.port);
  return {
    url: url.toString(),
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

const commitDropProxy =
  fault === "connection_loss_on_commit"
    ? await startCommitDropProxy(new URL(runtimeDatabaseUrl))
    : null;

const pool = new Pool({
  connectionString: commitDropProxy?.url ?? runtimeDatabaseUrl,
  max: 4,
});
pool.on("error", (error) => {
  console.error(`POOL_ERROR ${error.message}`);
});
const unitOfWork = new TenantUnitOfWork(new FaultPool(pool, fault));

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
      input.applicationId === applicationId &&
      input.principalId === principalId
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
  policyVersion: "m02a-drill-p1",
  assertCurrentAuthority: async (
    transaction: ScopedTransaction,
    envelope,
  ) => {
    // Row locks (FOR SHARE) require UPDATE privilege, which the runtime role
    // must not hold. A transaction-scoped advisory lock gives the same
    // serialization against revocation without granting table mutation.
    await transaction.query(
      `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
      [
        `m02a-authority:${envelope.applicationId}:${envelope.tenantId}:${envelope.principalId}`,
      ],
    );
    const result = await transaction.query<{ active: boolean }>(
      `SELECT active FROM m02a_authority
       WHERE application_id = $1 AND tenant_id = $2 AND principal_id = $3`,
      [envelope.applicationId, envelope.tenantId, envelope.principalId],
    );
    if (!result.rows[0]?.active) {
      throw new Error("authority is not active");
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
    concurrency,
    lockDuration,
    stalledInterval,
    maxStalledCount: 5,
  },
);

worker.on("ready", () => {
  console.log(`READY ${workerLabel} ${process.pid}`);
});
worker.on("failed", (job, error) => {
  console.log(
    `FAILED ${workerLabel} ${job?.id ?? "unknown"} ${error.message}`,
  );
});
worker.on("error", (error) => {
  console.error(`ERROR ${workerLabel} ${error.message}`);
});

async function shutdown(): Promise<void> {
  await worker.close().catch(() => undefined);
  await pool.end().catch(() => undefined);
  await commitDropProxy?.close().catch(() => undefined);
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
