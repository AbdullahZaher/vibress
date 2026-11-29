/**
 * M02 Track A — real multi-process receipt fault drill.
 *
 * Requires disposable PostgreSQL 16 and Redis 7 on loopback. It provisions a
 * NONOWNER, NOBYPASSRLS runtime role, starts independent `tsx` worker child
 * processes, and records PASS/FAIL with observed SQL and process evidence.
 *
 * This is not a claim of exactly-once message delivery or atomicity across
 * external systems. It proves at-most-one committed SQL effect for one
 * immutable operation identity under the executed faults.
 *
 * Run through `m02a-receipt-fault-drill.sh` so the log and exit code are
 * captured. Never point this at production.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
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
const runtimeDatabaseUrl = process.env.M02A_RUNTIME_DATABASE_URL;
const secret = process.env.M02A_SECRET ?? "m02a-drill-secret";
const redisContainer = process.env.M02A_REDIS_CONTAINER;

if (!databaseUrl || !redisUrl || !runtimeDatabaseUrl) {
  throw new Error(
    "DATABASE_URL, REDIS_URL and M02A_RUNTIME_DATABASE_URL are required",
  );
}
for (const [label, value] of [
  ["DATABASE_URL", databaseUrl],
  ["REDIS_URL", redisUrl],
  ["M02A_RUNTIME_DATABASE_URL", runtimeDatabaseUrl],
] as const) {
  const host = new URL(value).hostname;
  if (!["localhost", "127.0.0.1", "::1"].includes(host)) {
    throw new Error(`${label} must point at disposable loopback infrastructure`);
  }
}

const runId = randomUUID().slice(0, 8);
const applicationId = `drill-app-${runId}`;
const tenantId = `drill-tenant-${runId}`;
const principalId = `drill-principal-${runId}`;
const installationA = `drill-install-a-${runId}`;
const installationB = `drill-install-b-${runId}`;
const workerScript = new URL("./receipt-worker-process.mts", import.meta.url)
  .pathname;
const tsxBin = new URL("../../../node_modules/.bin/tsx", import.meta.url)
  .pathname;

const owner = new Pool({ connectionString: databaseUrl, max: 4 });
const queues = new Map<string, Queue<PlatformActionQueueJob>>();
const results: { name: string; ok: boolean; detail: string }[] = [];
const pending: { name: string; detail: string }[] = [];

function record(name: string, ok: boolean, detail: string): void {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${detail}`);
}

function markPending(name: string, detail: string): void {
  pending.push({ name, detail });
  console.log(`PENDING ${name}: ${detail}`);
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
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await sleep(100);
  }
  throw new Error(
    `${label} did not converge within ${timeoutMs}ms${last ? `: ${String(last)}` : ""}`,
  );
}

function queueFor(prefix?: string): Queue<PlatformActionQueueJob> {
  const key = prefix ?? "default";
  const existing = queues.get(key);
  if (existing) return existing;
  const queue = new Queue<PlatformActionQueueJob>(
    QUEUE_NAMES.PLATFORM_ACTIONS,
    {
      connection: getBullMqRedisConnection(),
      ...(prefix ? { prefix } : {}),
    },
  );
  queues.set(key, queue);
  return queue;
}

function envelope(
  nonce: string,
  overrides: {
    installationId?: string;
    payload?: unknown;
    issuedAt?: number;
  } = {},
) {
  return createWorkerEnvelope(
    {
      applicationId,
      installationId: overrides.installationId ?? installationA,
      tenantId,
      principalId,
      jobType: "crm.deal.approve",
      schemaRevision: "rev-1",
      nonce,
      issuedAt: overrides.issuedAt ?? Date.now(),
      payload: overrides.payload ?? { dealId: `deal-${nonce}` },
    },
    secret,
  );
}

async function enqueue(
  prefix: string | undefined,
  signedEnvelope: ReturnType<typeof envelope>,
  options: { jobId?: string; attempts?: number; delay?: number } = {},
): Promise<Job<PlatformActionQueueJob>> {
  const queue = queueFor(prefix);
  await queue.waitUntilReady();
  return queue.add(
    "execute",
    { envelope: signedEnvelope },
    {
      jobId:
        options.jobId ??
        `${platformActionJobId(signedEnvelope)}-${randomUUID()}`,
      attempts: options.attempts ?? 1,
      delay: options.delay ?? 0,
      backoff: { type: "fixed", delay: 200 },
      removeOnComplete: 1000,
      removeOnFail: 1000,
    },
  );
}

async function jobState(job: Job<PlatformActionQueueJob>): Promise<string> {
  return job.getState();
}

async function waitForTerminal(
  job: Job<PlatformActionQueueJob>,
  timeoutMs: number,
): Promise<string> {
  return waitFor(`job ${job.id} terminal state`, timeoutMs, async () => {
    const state = await jobState(job);
    return state === "completed" || state === "failed" ? state : null;
  });
}

async function counts(nonce: string): Promise<{ effect: number; receipt: number }> {
  const result = await owner.query<{ effect: number; receipt: number }>(
    `SELECT
       (SELECT COUNT(*)::int FROM m02a_protected_effects WHERE nonce = $1) AS effect,
       (SELECT COUNT(*)::int FROM platform_worker_effect_receipts WHERE nonce = $1) AS receipt`,
    [nonce],
  );
  return result.rows[0] ?? { effect: 0, receipt: 0 };
}

async function waitForCounts(
  nonce: string,
  expected: { effect: number; receipt: number },
  timeoutMs: number,
): Promise<{ effect: number; receipt: number }> {
  return waitFor(`counts for ${nonce}`, timeoutMs, async () => {
    const current = await counts(nonce);
    return current.effect === expected.effect &&
      current.receipt === expected.receipt
      ? current
      : null;
  });
}

interface WorkerHandle {
  readonly label: string;
  readonly child: ChildProcess;
  readonly logs: () => string;
  readonly exited: Promise<number | null>;
}

function startWorker(options: {
  label: string;
  fault:
    | "none"
    | "crash_before_commit"
    | "crash_after_commit"
    | "connection_loss_on_commit";
  installationId: string;
  prefix?: string;
}): Promise<WorkerHandle> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    M02A_RUNTIME_DATABASE_URL: runtimeDatabaseUrl,
    DATABASE_URL: databaseUrl,
    REDIS_URL: redisUrl,
    M02A_SECRET: secret,
    M02A_APPLICATION_ID: applicationId,
    M02A_INSTALLATION_ID: options.installationId,
    M02A_TENANT_ID: tenantId,
    M02A_PRINCIPAL_ID: principalId,
    M02A_FAULT: options.fault,
    M02A_WORKER_LABEL: options.label,
    M02A_CONCURRENCY: "1",
    M02A_LOCK_MS: "1000",
    M02A_STALLED_MS: "500",
  };
  if (options.prefix) {
    env.VIBRESS_REQUIRE_INSTALLATION_ISOLATION = "1";
    env.VIBRESS_QUEUE_PREFIX = options.prefix;
    env.VIBRESS_INSTALLATION_ID = options.installationId;
  }
  const child = spawn(tsxBin, [workerScript], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk) => {
    stdout += String(chunk);
    process.stdout.write(`[${options.label}] ${String(chunk)}`);
  });
  child.stderr?.on("data", (chunk) => {
    stderr += String(chunk);
    process.stdout.write(`[${options.label}!] ${String(chunk)}`);
  });
  const exited = new Promise<number | null>((resolve) => {
    child.on("exit", (code) => resolve(code));
  });
  const handle: WorkerHandle = {
    label: options.label,
    child,
    logs: () => `${stdout}\n${stderr}`,
    exited,
  };
  return waitFor(`${options.label} ready`, 20000, async () =>
    stdout.includes("READY") ? handle : null,
  );
}

async function stopWorker(handle: WorkerHandle): Promise<void> {
  if (handle.child.exitCode !== null) return;
  handle.child.kill("SIGTERM");
  const code = await Promise.race([
    handle.exited,
    sleep(5000).then(() => "timeout" as const),
  ]);
  if (code === "timeout" && handle.child.exitCode === null) {
    handle.child.kill("SIGKILL");
    await handle.exited;
  }
}

async function provision(): Promise<void> {
  const parsed = new URL(databaseUrl!);
  await owner.query(`
    CREATE TABLE IF NOT EXISTS m02a_protected_effects (
      id bigserial PRIMARY KEY,
      application_id text NOT NULL,
      tenant_id text NOT NULL,
      nonce text NOT NULL,
      principal_id text NOT NULL
    )
  `);
  await owner.query(`
    CREATE TABLE IF NOT EXISTS m02a_authority (
      application_id text NOT NULL,
      tenant_id text NOT NULL,
      principal_id text NOT NULL,
      active boolean NOT NULL,
      PRIMARY KEY (application_id, tenant_id, principal_id)
    )
  `);
  await owner.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vibress_m02a_runtime') THEN
        CREATE ROLE vibress_m02a_runtime LOGIN PASSWORD 'm02a_runtime_password'
          NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
      ELSE
        ALTER ROLE vibress_m02a_runtime WITH LOGIN PASSWORD 'm02a_runtime_password'
          NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
      END IF;
    END
    $$
  `);
  await owner.query(
    `GRANT CONNECT ON DATABASE ${parsed.pathname.slice(1)} TO vibress_m02a_runtime`,
  );
  await owner.query("GRANT USAGE ON SCHEMA public TO vibress_m02a_runtime");
  await owner.query(
    "GRANT SELECT, INSERT ON platform_worker_effect_receipts TO vibress_m02a_runtime",
  );
  await owner.query(
    "REVOKE UPDATE, DELETE, TRUNCATE ON platform_worker_effect_receipts FROM vibress_m02a_runtime",
  );
  await owner.query(
    "GRANT INSERT, SELECT ON m02a_protected_effects TO vibress_m02a_runtime",
  );
  await owner.query(
    "GRANT USAGE, SELECT ON SEQUENCE m02a_protected_effects_id_seq TO vibress_m02a_runtime",
  );
  await owner.query("GRANT SELECT ON m02a_authority TO vibress_m02a_runtime");

  await owner.query(
    `INSERT INTO platform_applications (id, name) VALUES ($1, $1)
     ON CONFLICT (id) DO NOTHING`,
    [applicationId],
  );
  await owner.query(
    `INSERT INTO platform_installations (id, application_id, environment)
     VALUES ($1, $2, 'test'), ($3, $2, 'test')
     ON CONFLICT (id) DO NOTHING`,
    [installationA, applicationId, installationB],
  );
  await owner.query(
    `INSERT INTO platform_tenants (id, application_id, name) VALUES ($1, $2, $1)
     ON CONFLICT (id) DO NOTHING`,
    [tenantId, applicationId],
  );
  await owner.query(
    `INSERT INTO platform_memberships
       (application_id, tenant_id, principal_id, active, roles, permissions)
     VALUES ($1, $2, $3, true, ARRAY['worker'], ARRAY['jobs.apply'])
     ON CONFLICT (application_id, tenant_id, principal_id) DO NOTHING`,
    [applicationId, tenantId, principalId],
  );
  await owner.query(
    `INSERT INTO m02a_authority
       (application_id, tenant_id, principal_id, active)
     VALUES ($1, $2, $3, true)
     ON CONFLICT (application_id, tenant_id, principal_id)
     DO UPDATE SET active = true`,
    [applicationId, tenantId, principalId],
  );
}

async function setAuthority(active: boolean): Promise<void> {
  const client = await owner.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
      [`m02a-authority:${applicationId}:${tenantId}:${principalId}`],
    );
    await client.query(
      `UPDATE m02a_authority SET active = $4
       WHERE application_id = $1 AND tenant_id = $2 AND principal_id = $3`,
      [applicationId, tenantId, principalId, active],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function scenarioSeparateProcesses(): Promise<void> {
  const workers = await Promise.all([
    startWorker({ label: "separate-a", fault: "none", installationId: installationA }),
    startWorker({ label: "separate-b", fault: "none", installationId: installationA }),
  ]);
  try {
    const nonce = `separate-${randomUUID()}`;
    const signed = envelope(nonce);
    const jobs = await Promise.all(
      Array.from({ length: 10 }, () => enqueue(undefined, signed)),
    );
    const states = await Promise.all(
      jobs.map((job) => waitForTerminal(job, 30000)),
    );
    const final = await waitForCounts(nonce, { effect: 1, receipt: 1 }, 10000);
    record(
      "3/1-2 separate Worker processes collapse ten duplicates",
      states.every((state) => state === "completed") &&
        final.effect === 1 &&
        final.receipt === 1,
      `pids=${workers.map((w) => w.child.pid).join(",")} states=${states.join(",")} effect=${final.effect} receipt=${final.receipt}`,
    );
  } finally {
    await Promise.all(workers.map(stopWorker));
  }
}

async function scenarioCrashBeforeCommit(): Promise<void> {
  const nonce = `crash-before-${randomUUID()}`;
  const signed = envelope(nonce);
  const crashing = await startWorker({
    label: "crash-before",
    fault: "crash_before_commit",
    installationId: installationA,
  });
  const job = await enqueue(undefined, signed, { attempts: 3 });
  const exitCode = await crashing.exited;
  const afterCrash = await counts(nonce);
  record(
    "8 crash before COMMIT leaves no receipt or effect",
    exitCode === 42 && afterCrash.effect === 0 && afterCrash.receipt === 0,
    `exit=${exitCode} effect=${afterCrash.effect} receipt=${afterCrash.receipt}`,
  );

  const recovery = await startWorker({
    label: "crash-before-recovery",
    fault: "none",
    installationId: installationA,
  });
  try {
    const recovered = await waitForCounts(nonce, { effect: 1, receipt: 1 }, 40000);
    const state = await waitForTerminal(job, 40000);
    record(
      "15 retry after process restart commits once",
      state === "completed" && recovered.effect === 1 && recovered.receipt === 1,
      `state=${state} effect=${recovered.effect} receipt=${recovered.receipt}`,
    );
  } finally {
    await stopWorker(recovery);
  }
}

async function scenarioCrashAfterCommit(): Promise<void> {
  const nonce = `crash-after-${randomUUID()}`;
  const signed = envelope(nonce);
  const crashing = await startWorker({
    label: "crash-after",
    fault: "crash_after_commit",
    installationId: installationA,
  });
  const job = await enqueue(undefined, signed, { attempts: 3 });
  const exitCode = await crashing.exited;
  const afterCrash = await counts(nonce);
  record(
    "9-10 crash after COMMIT before BullMQ ack persists one effect",
    exitCode === 43 && afterCrash.effect === 1 && afterCrash.receipt === 1,
    `exit=${exitCode} effect=${afterCrash.effect} receipt=${afterCrash.receipt}`,
  );

  const recovery = await startWorker({
    label: "crash-after-recovery",
    fault: "none",
    installationId: installationA,
  });
  try {
    const state = await waitForTerminal(job, 40000);
    const recovered = await waitForCounts(nonce, { effect: 1, receipt: 1 }, 40000);
    record(
      "10 redelivery after lost ack does not duplicate the effect",
      state === "completed" && recovered.effect === 1 && recovered.receipt === 1,
      `state=${state} effect=${recovered.effect} receipt=${recovered.receipt}`,
    );
  } finally {
    await stopWorker(recovery);
  }
}

async function scenarioConnectionLoss(): Promise<void> {
  const nonce = `connection-loss-${randomUUID()}`;
  const signed = envelope(nonce);
  const faulty = await startWorker({
    label: "connection-loss",
    fault: "connection_loss_on_commit",
    installationId: installationA,
  });
  const job = await enqueue(undefined, signed, { attempts: 1 });
  const state = await waitForTerminal(job, 30000);
  const unknown = await counts(nonce);
  await stopWorker(faulty);
  record(
    "12 PostgreSQL connection loss during COMMIT yields an unknown, consistent outcome",
    state === "failed" &&
      (unknown.effect === 0 || unknown.effect === 1) &&
      unknown.effect === unknown.receipt,
    `state=${state} effect=${unknown.effect} receipt=${unknown.receipt} (outcome not asserted as committed)`,
  );

  const recovery = await startWorker({
    label: "connection-loss-recovery",
    fault: "none",
    installationId: installationA,
  });
  try {
    const replay = await enqueue(undefined, signed, { attempts: 1 });
    const replayState = await waitForTerminal(replay, 30000);
    const reconciled = await waitForCounts(nonce, { effect: 1, receipt: 1 }, 10000);
    record(
      "13 replay reconciles unknown COMMIT to one effect",
      replayState === "completed" &&
        reconciled.effect === 1 &&
        reconciled.receipt === 1,
      `state=${replayState} effect=${reconciled.effect} receipt=${reconciled.receipt}`,
    );
  } finally {
    await stopWorker(recovery);
  }
}

async function scenarioDelayedRevocation(): Promise<void> {
  const nonce = `delayed-revocation-${randomUUID()}`;
  const signed = envelope(nonce);
  const worker = await startWorker({
    label: "delayed-revocation",
    fault: "none",
    installationId: installationA,
  });
  try {
    const job = await enqueue(undefined, signed, { attempts: 1, delay: 1500 });
    await setAuthority(false);
    const state = await waitForTerminal(job, 30000);
    const denied = await counts(nonce);
    record(
      "14 delayed delivery after revocation fails closed",
      state === "failed" && denied.effect === 0 && denied.receipt === 0,
      `state=${state} effect=${denied.effect} receipt=${denied.receipt}`,
    );

    await setAuthority(true);
    await job.retry();
    const retried = await waitForTerminal(job, 30000);
    const repaired = await waitForCounts(nonce, { effect: 1, receipt: 1 }, 10000);
    record(
      "16 dead-letter replay after repair commits once",
      retried === "completed" && repaired.effect === 1 && repaired.receipt === 1,
      `state=${retried} effect=${repaired.effect} receipt=${repaired.receipt}`,
    );
  } finally {
    await stopWorker(worker);
  }
}

async function scenarioRedisReconnect(): Promise<void> {
  if (!redisContainer) {
    markPending(
      "11 Redis reconnect",
      "M02A_REDIS_CONTAINER is not set",
    );
    return;
  }
  const nonce = `redis-reconnect-${randomUUID()}`;
  const worker = await startWorker({
    label: "redis-reconnect",
    fault: "none",
    installationId: installationA,
  });
  try {
    execFileSync("docker", [
      "exec",
      redisContainer,
      "redis-cli",
      "CLIENT",
      "KILL",
      "TYPE",
      "normal",
    ]);
    await sleep(1500);
    const signed = envelope(nonce);
    const job = await enqueue(undefined, signed, { attempts: 1 });
    const state = await waitForTerminal(job, 30000);
    const final = await waitForCounts(nonce, { effect: 1, receipt: 1 }, 10000);
    record(
      "11 Redis reconnect does not lose the durable receipt guard",
      state === "completed" && final.effect === 1 && final.receipt === 1,
      `state=${state} effect=${final.effect} receipt=${final.receipt}`,
    );
  } finally {
    await stopWorker(worker);
  }
}

async function scenarioIdentityRejections(): Promise<void> {
  const worker = await startWorker({
    label: "identity",
    fault: "none",
    installationId: installationA,
  });
  try {
    const expiredNonce = `expired-${randomUUID()}`;
    const expiredJob = await enqueue(
      undefined,
      envelope(expiredNonce, { issuedAt: Date.now() - 2 * 60 * 60 * 1000 }),
      { attempts: 1 },
    );
    const expiredState = await waitForTerminal(expiredJob, 30000);
    const expiredCounts = await counts(expiredNonce);
    record(
      "20 expired envelope fails closed",
      expiredState === "failed" &&
        expiredCounts.effect === 0 &&
        expiredCounts.receipt === 0,
      `state=${expiredState} effect=${expiredCounts.effect} receipt=${expiredCounts.receipt}`,
    );

    const forgedNonce = `forged-${randomUUID()}`;
    const forged = { ...envelope(forgedNonce), payload: { dealId: "tampered" } };
    const forgedJob = await enqueue(undefined, forged as never, { attempts: 1 });
    const forgedState = await waitForTerminal(forgedJob, 30000);
    const forgedCounts = await counts(forgedNonce);
    record(
      "18 forged HMAC fails closed",
      forgedState === "failed" &&
        forgedCounts.effect === 0 &&
        forgedCounts.receipt === 0,
      `state=${forgedState} effect=${forgedCounts.effect} receipt=${forgedCounts.receipt}`,
    );

    const conflictNonce = `conflict-${randomUUID()}`;
    const original = envelope(conflictNonce);
    const first = await enqueue(undefined, original, { attempts: 1 });
    await waitForTerminal(first, 30000);
    const conflicting = await enqueue(
      undefined,
      envelope(conflictNonce, { payload: { dealId: "different" } }),
      { attempts: 1 },
    );
    const conflictState = await waitForTerminal(conflicting, 30000);
    const conflictCounts = await waitForCounts(
      conflictNonce,
      { effect: 1, receipt: 1 },
      10000,
    );
    record(
      "4 same nonce with changed payload digest is rejected",
      conflictState === "failed" &&
        conflictCounts.effect === 1 &&
        conflictCounts.receipt === 1,
      `state=${conflictState} effect=${conflictCounts.effect} receipt=${conflictCounts.receipt}`,
    );
  } finally {
    await stopWorker(worker);
  }
}

async function scenarioInstallationIsolation(): Promise<void> {
  const prefixA = `m02a-${runId}:${installationA}:bull`;
  const prefixB = `m02a-${runId}:${installationB}:bull`;
  await queueFor(prefixA).obliterate({ force: true }).catch(() => undefined);
  await queueFor(prefixB).obliterate({ force: true }).catch(() => undefined);
  const workers: WorkerHandle[] = [];
  try {
    workers.push(
      await startWorker({
        label: "install-a",
        fault: "none",
        installationId: installationA,
        prefix: prefixA,
      }),
    );
    workers.push(
      await startWorker({
        label: "install-b",
        fault: "none",
        installationId: installationB,
        prefix: prefixB,
      }),
    );
    const nonce = `installation-${randomUUID()}`;
    const a = envelope(nonce, { installationId: installationA });
    const b = envelope(nonce, { installationId: installationB });
    const jobA = await enqueue(prefixA, a, { attempts: 1 });
    const jobB = await enqueue(prefixB, b, { attempts: 1 });
    const [stateA, stateB] = await Promise.all([
      waitForTerminal(jobA, 30000),
      waitForTerminal(jobB, 30000),
    ]);
    const both = await waitForCounts(nonce, { effect: 2, receipt: 2 }, 10000);
    record(
      "7 same nonce is independent per installation",
      stateA === "completed" &&
        stateB === "completed" &&
        both.effect === 2 &&
        both.receipt === 2,
      `states=${stateA},${stateB} effect=${both.effect} receipt=${both.receipt}`,
    );

    const wrongNonce = `wrong-installation-${randomUUID()}`;
    const wrong = envelope(wrongNonce, { installationId: installationA });
    const wrongJob = await enqueue(prefixB, wrong, { attempts: 1 });
    const wrongState = await waitForTerminal(wrongJob, 30000);
    const wrongCounts = await counts(wrongNonce);
    record(
      "19 wrong application/installation binding is rejected",
      wrongState === "failed" &&
        wrongCounts.effect === 0 &&
        wrongCounts.receipt === 0,
      `state=${wrongState} effect=${wrongCounts.effect} receipt=${wrongCounts.receipt}`,
    );
  } finally {
    await Promise.all(workers.map(stopWorker));
  }
}

async function main(): Promise<void> {
  console.log(`M02A receipt fault drill run=${runId}`);
  await queueFor(undefined).obliterate({ force: true }).catch(() => undefined);
  await provision();
  const scenarios: [string, () => Promise<void>][] = [
    ["separate processes", scenarioSeparateProcesses],
    ["crash before COMMIT", scenarioCrashBeforeCommit],
    ["crash after COMMIT", scenarioCrashAfterCommit],
    ["connection loss", scenarioConnectionLoss],
    ["delayed revocation", scenarioDelayedRevocation],
    ["redis reconnect", scenarioRedisReconnect],
    ["identity rejections", scenarioIdentityRejections],
    ["installation isolation", scenarioInstallationIsolation],
  ];
  for (const [name, scenario] of scenarios) {
    console.log(`--- ${name} ---`);
    try {
      await scenario();
    } catch (error) {
      record(
        name,
        false,
        error instanceof Error ? error.message : String(error),
      );
    }
  }
  markPending(
    "17 retention boundary",
    "no approved receipt-retention/tombstone policy exists",
  );
  markPending(
    "20 revoked signing key",
    "no signing-key registry/rotation contract exists",
  );

  const passed = results.filter((result) => result.ok).length;
  console.log(
    `SUMMARY ${passed}/${results.length} executed assertions PASS; ${pending.length} NOT_EXECUTED`,
  );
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
