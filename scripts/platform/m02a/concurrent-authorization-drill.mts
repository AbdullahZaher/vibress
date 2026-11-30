/**
 * M02 Track B — real concurrent authorization drill.
 *
 * Two independent NONOWNER PostgreSQL roles, two installation-scoped BullMQ
 * queues, and a transaction-bound membership-version fence. Never points at
 * production; run through `concurrent-authorization-drill.sh`.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { createWorkerEnvelope } from "../../../packages/tenancy/src/worker-envelope.ts";
import {
  Queue,
  QUEUE_NAMES,
  getBullMqRedisConnection,
  platformActionJobId,
  type Job,
  type PlatformActionQueueJob,
} from "../../../packages/queue/src/index.ts";

const databaseUrl = process.env.DATABASE_URL;
const redisUrl = process.env.REDIS_URL;
const secret = process.env.M02B_SECRET ?? "m02b-concurrent-secret";
if (!databaseUrl || !redisUrl) {
  throw new Error("DATABASE_URL and REDIS_URL are required");
}
for (const value of [databaseUrl, redisUrl]) {
  const host = new URL(value).hostname;
  if (!["localhost", "127.0.0.1", "::1"].includes(host)) {
    throw new Error("Track B drill refuses non-loopback infrastructure");
  }
}

const runId = randomUUID().slice(0, 8);
const fixtures = {
  a: {
    applicationId: `m02b-app-a-${runId}`,
    installationId: `m02b-install-a-${runId}`,
    tenantId: `m02b-tenant-a-${runId}`,
    principalId: `m02b-principal-a-${runId}`,
    role: "vibress_m02b_role_a",
    password: "m02b_role_a_password",
  },
  b: {
    applicationId: `m02b-app-b-${runId}`,
    installationId: `m02b-install-b-${runId}`,
    tenantId: `m02b-tenant-b-${runId}`,
    principalId: `m02b-principal-b-${runId}`,
    role: "vibress_m02b_role_b",
    password: "m02b_role_b_password",
  },
} as const;
type Fixture = (typeof fixtures)[keyof typeof fixtures];

const owner = new Pool({ connectionString: databaseUrl, max: 4 });
const queues = new Map<string, Queue<PlatformActionQueueJob>>();
const results: { name: string; ok: boolean; detail: string }[] = [];
const tsxBin = new URL("../../../node_modules/.bin/tsx", import.meta.url)
  .pathname;
const workerScript = new URL("./concurrent-worker-process.mts", import.meta.url)
  .pathname;

function record(name: string, ok: boolean, detail: string): void {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${detail}`);
}
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
async function waitFor<T>(
  label: string,
  timeoutMs: number,
  probe: () => Promise<T | null | undefined | false>,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await probe();
    if (value) return value;
    await sleep(100);
  }
  throw new Error(`${label} did not converge within ${timeoutMs}ms`);
}

function queueFor(prefix: string): Queue<PlatformActionQueueJob> {
  const existing = queues.get(prefix);
  if (existing) return existing;
  const queue = new Queue<PlatformActionQueueJob>(
    QUEUE_NAMES.PLATFORM_ACTIONS,
    { connection: getBullMqRedisConnection(), prefix },
  );
  queues.set(prefix, queue);
  return queue;
}
function prefixFor(fixture: Fixture): string {
  return `m02b-${runId}:${fixture.installationId}:bull`;
}
function runtimeUrl(fixture: Fixture): string {
  const url = new URL(databaseUrl!);
  url.username = fixture.role;
  url.password = fixture.password;
  return url.toString();
}
function envelope(fixture: Fixture, nonce: string, overrides: Partial<{
  applicationId: string;
  installationId: string;
  tenantId: string;
  principalId: string;
}> = {}) {
  return createWorkerEnvelope(
    {
      applicationId: overrides.applicationId ?? fixture.applicationId,
      installationId: overrides.installationId ?? fixture.installationId,
      tenantId: overrides.tenantId ?? fixture.tenantId,
      principalId: overrides.principalId ?? fixture.principalId,
      jobType: "crm.deal.approve",
      schemaRevision: "rev-1",
      nonce,
      issuedAt: Date.now(),
      payload: { dealId: `deal-${nonce}` },
    },
    secret,
  );
}
async function enqueue(
  fixture: Fixture,
  signed: ReturnType<typeof envelope>,
  options: { attempts?: number } = {},
): Promise<Job<PlatformActionQueueJob>> {
  const queue = queueFor(prefixFor(fixture));
  await queue.waitUntilReady();
  return queue.add(
    "execute",
    { envelope: signed },
    {
      jobId: `${platformActionJobId(signed)}-${randomUUID()}`,
      attempts: options.attempts ?? 1,
      removeOnComplete: 1000,
      removeOnFail: 1000,
    },
  );
}
async function terminal(job: Job<PlatformActionQueueJob>, timeout = 30000) {
  return waitFor(`job ${job.id} terminal`, timeout, async () => {
    const state = await job.getState();
    return state === "completed" || state === "failed" ? state : null;
  });
}
async function effectRows(nonce: string) {
  const result = await owner.query<{
    application_id: string;
    tenant_id: string;
    db_role: string;
  }>(
    `SELECT application_id, tenant_id, db_role FROM m02b_effects WHERE nonce = $1`,
    [nonce],
  );
  return result.rows;
}
async function receiptCount(nonce: string) {
  const result = await owner.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM platform_worker_effect_receipts WHERE nonce = $1`,
    [nonce],
  );
  return result.rows[0]?.n ?? 0;
}
async function setAuthority(
  fixture: Fixture,
  active: boolean,
  version: string,
): Promise<void> {
  const client = await owner.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
      [
        `m02b-authority:${fixture.applicationId}:${fixture.tenantId}:${fixture.principalId}`,
      ],
    );
    await client.query(
      `UPDATE m02b_authority SET active = $4, version = $5
       WHERE application_id = $1 AND tenant_id = $2 AND principal_id = $3`,
      [fixture.applicationId, fixture.tenantId, fixture.principalId, active, version],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

interface WorkerHandle {
  label: string;
  child: ChildProcess;
  exited: Promise<number | null>;
}
async function startWorker(options: {
  fixture: Fixture;
  label: string;
  version: string;
  delayMs?: number;
}): Promise<WorkerHandle> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    M02B_RUNTIME_DATABASE_URL: runtimeUrl(options.fixture),
    DATABASE_URL: databaseUrl,
    REDIS_URL: redisUrl,
    M02B_SECRET: secret,
    M02B_APPLICATION_ID: options.fixture.applicationId,
    M02B_INSTALLATION_ID: options.fixture.installationId,
    M02B_TENANT_ID: options.fixture.tenantId,
    M02B_PRINCIPAL_ID: options.fixture.principalId,
    M02B_AUTH_VERSION: options.version,
    M02B_AUTH_DELAY_MS: String(options.delayMs ?? 0),
    M02B_WORKER_LABEL: options.label,
    VIBRESS_REQUIRE_INSTALLATION_ISOLATION: "1",
    VIBRESS_QUEUE_PREFIX: prefixFor(options.fixture),
    VIBRESS_INSTALLATION_ID: options.fixture.installationId,
  };
  const child = spawn(tsxBin, [workerScript], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  child.stdout?.on("data", (chunk) => {
    stdout += String(chunk);
    process.stdout.write(`[${options.label}] ${String(chunk)}`);
  });
  child.stderr?.on("data", (chunk) => {
    process.stdout.write(`[${options.label}!] ${String(chunk)}`);
  });
  const exited = new Promise<number | null>((resolve) =>
    child.on("exit", (code) => resolve(code)),
  );
  const handle = { label: options.label, child, exited };
  await waitFor(`${options.label} ready`, 20000, async () =>
    stdout.includes("READY") ? handle : null,
  );
  return handle;
}
async function stopWorker(handle: WorkerHandle): Promise<void> {
  if (handle.child.exitCode !== null) return;
  handle.child.kill("SIGTERM");
  const result = await Promise.race([
    handle.exited,
    sleep(5000).then(() => "timeout" as const),
  ]);
  if (result === "timeout" && handle.child.exitCode === null) {
    handle.child.kill("SIGKILL");
    await handle.exited;
  }
}

async function provision(): Promise<void> {
  const parsed = new URL(databaseUrl!);
  await owner.query(`
    CREATE TABLE IF NOT EXISTS m02b_effects (
      id bigserial PRIMARY KEY,
      application_id text NOT NULL,
      tenant_id text NOT NULL,
      nonce text NOT NULL,
      principal_id text NOT NULL,
      db_role text NOT NULL
    )
  `);
  await owner.query(`
    CREATE TABLE IF NOT EXISTS m02b_authority (
      application_id text NOT NULL,
      tenant_id text NOT NULL,
      principal_id text NOT NULL,
      active boolean NOT NULL,
      version text NOT NULL,
      PRIMARY KEY (application_id, tenant_id, principal_id)
    )
  `);
  for (const fixture of Object.values(fixtures)) {
    await owner.query(
      `DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${fixture.role}') THEN
          CREATE ROLE ${fixture.role} LOGIN PASSWORD '${fixture.password}'
            NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
        ELSE
          ALTER ROLE ${fixture.role} WITH LOGIN PASSWORD '${fixture.password}'
            NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
        END IF;
      END
      $$`,
    );
    await owner.query(
      `GRANT CONNECT ON DATABASE ${parsed.pathname.slice(1)} TO ${fixture.role}`,
    );
    await owner.query(`GRANT USAGE ON SCHEMA public TO ${fixture.role}`);
    await owner.query(
      `GRANT SELECT, INSERT ON platform_worker_effect_receipts TO ${fixture.role}`,
    );
    await owner.query(
      `REVOKE UPDATE, DELETE, TRUNCATE ON platform_worker_effect_receipts FROM ${fixture.role}`,
    );
    await owner.query(
      `GRANT INSERT, SELECT ON m02b_effects TO ${fixture.role}`,
    );
    await owner.query(
      `GRANT USAGE, SELECT ON SEQUENCE m02b_effects_id_seq TO ${fixture.role}`,
    );
    await owner.query(`GRANT SELECT ON m02b_authority TO ${fixture.role}`);
    await owner.query(
      `INSERT INTO platform_applications (id, name) VALUES ($1, $1)
       ON CONFLICT (id) DO NOTHING`,
      [fixture.applicationId],
    );
    await owner.query(
      `INSERT INTO platform_installations (id, application_id, environment)
       VALUES ($1, $2, 'test') ON CONFLICT (id) DO NOTHING`,
      [fixture.installationId, fixture.applicationId],
    );
    await owner.query(
      `INSERT INTO platform_tenants (id, application_id, name)
       VALUES ($1, $2, $1) ON CONFLICT (id) DO NOTHING`,
      [fixture.tenantId, fixture.applicationId],
    );
    await owner.query(
      `INSERT INTO platform_memberships
         (application_id, tenant_id, principal_id, active, roles, permissions)
       VALUES ($1, $2, $3, true, ARRAY['worker'], ARRAY['jobs.apply'])
       ON CONFLICT (application_id, tenant_id, principal_id) DO NOTHING`,
      [fixture.applicationId, fixture.tenantId, fixture.principalId],
    );
    await owner.query(
      `INSERT INTO m02b_authority
         (application_id, tenant_id, principal_id, active, version)
       VALUES ($1, $2, $3, true, '1')
       ON CONFLICT (application_id, tenant_id, principal_id)
       DO UPDATE SET active = true, version = '1'`,
      [fixture.applicationId, fixture.tenantId, fixture.principalId],
    );
    await setAuthority(fixture, true, "1");
  }
}

async function main(): Promise<void> {
  console.log(`M02B concurrent authorization drill run=${runId}`);
  for (const fixture of Object.values(fixtures)) {
    await queueFor(prefixFor(fixture))
      .obliterate({ force: true })
      .catch(() => undefined);
  }
  await provision();

  let workerA = await startWorker({
    fixture: fixtures.a,
    label: "role-a",
    version: "1",
  });
  let workerB = await startWorker({
    fixture: fixtures.b,
    label: "role-b",
    version: "1",
  });
  try {
    const nonceA = `concurrent-a-${randomUUID()}`;
    const nonceB = `concurrent-b-${randomUUID()}`;
    const [stateA, stateB] = await Promise.all([
      terminal(await enqueue(fixtures.a, envelope(fixtures.a, nonceA))),
      terminal(await enqueue(fixtures.b, envelope(fixtures.b, nonceB))),
    ]);
    const [rowsA, rowsB] = await Promise.all([
      effectRows(nonceA),
      effectRows(nonceB),
    ]);
    record(
      "1/9 concurrent tenants and independent DB roles",
      stateA === "completed" &&
        stateB === "completed" &&
        rowsA.length === 1 &&
        rowsB.length === 1 &&
        rowsA[0]?.application_id === fixtures.a.applicationId &&
        rowsA[0]?.tenant_id === fixtures.a.tenantId &&
        rowsA[0]?.db_role === fixtures.a.role &&
        rowsB[0]?.application_id === fixtures.b.applicationId &&
        rowsB[0]?.tenant_id === fixtures.b.tenantId &&
        rowsB[0]?.db_role === fixtures.b.role,
      `states=${stateA},${stateB} roles=${rowsA[0]?.db_role},${rowsB[0]?.db_role}`,
    );

    const forgedNonce = `forged-scope-${randomUUID()}`;
    const forgedJob = await enqueue(
      fixtures.b,
      envelope(fixtures.a, forgedNonce),
    );
    const forgedState = await terminal(forgedJob);
    record(
      "10 forged queue scope fails closed",
      forgedState === "failed" &&
        (await effectRows(forgedNonce)).length === 0 &&
        (await receiptCount(forgedNonce)) === 0,
      `state=${forgedState}`,
    );
  } finally {
    await Promise.all([stopWorker(workerA), stopWorker(workerB)]);
  }

  workerA = await startWorker({
    fixture: fixtures.a,
    label: "role-a-revocation",
    version: "1",
    delayMs: 600,
  });
  try {
    const nonce = `revoked-${randomUUID()}`;
    const job = await enqueue(fixtures.a, envelope(fixtures.a, nonce));
    await sleep(150);
    await setAuthority(fixtures.a, false, "2");
    const state = await terminal(job);
    const rows = await effectRows(nonce);
    record(
      "5 concurrent revocation blocks the in-flight Worker",
      state === "failed" && rows.length === 0 && (await receiptCount(nonce)) === 0,
      `state=${state} effects=${rows.length}`,
    );

    await setAuthority(fixtures.a, true, "2");
    const staleNonce = `stale-version-${randomUUID()}`;
    const staleJob = await enqueue(
      fixtures.a,
      envelope(fixtures.a, staleNonce),
    );
    const staleState = await terminal(staleJob);
    const staleRows = await effectRows(staleNonce);
    record(
      "6 stale membership version is rejected",
      staleState === "failed" &&
        staleRows.length === 0 &&
        (await receiptCount(staleNonce)) === 0,
      `state=${staleState} effects=${staleRows.length}`,
    );

    await stopWorker(workerA);
    workerA = await startWorker({
      fixture: fixtures.a,
      label: "role-a-version-2",
      version: "2",
    });
    await staleJob.retry();
    const retriedState = await terminal(staleJob);
    const retriedRows = await effectRows(staleNonce);
    record(
      "7 retry after authorization change commits once",
      retriedState === "completed" &&
        retriedRows.length === 1 &&
        (await receiptCount(staleNonce)) === 1,
      `state=${retriedState} effects=${retriedRows.length}`,
    );
  } finally {
    await stopWorker(workerA);
  }

  const passed = results.filter((result) => result.ok).length;
  console.log(`SUMMARY ${passed}/${results.length} PASS`);
  process.exitCode = passed === results.length ? 0 : 1;
}

main()
  .catch((error) => {
    console.error("DRILL FAILED", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await Promise.all([...queues.values()].map((queue) => queue.close()));
    await owner.end();
    await getBullMqRedisConnection().quit().catch(() => undefined);
  });
