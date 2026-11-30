/**
 * M02 Track C — non-destructive tenant offboarding evidence drill.
 *
 * Proves authorized scope, SQL export manifest, S3 prefix inventory, queue
 * inventory, retention/legal-hold reconciliation, cross-tenant denial and
 * fail-closed deletion under the receipt RESTRICT fences. It performs NO
 * deletion, NO contract change, NO backup erasure claim and NO production
 * contact. Destructive offboarding remains a governance gate.
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import {
  asApplicationId,
  asPrincipalId,
  asTenantId,
  type VerifiedPrincipal,
} from "../../../packages/platform-kernel/src/identity.ts";
import {
  verifyTenantScope,
  type MembershipRecord,
  type VerifiedScope,
} from "../../../packages/tenancy/src/scope.ts";
import {
  assertLifecycleScope,
  buildExportManifest,
  buildOffboardingPlan,
  reconcileOffboarding,
  validateRetentionPolicy,
  type LifecycleSurface,
} from "../../../packages/tenancy/src/lifecycle.ts";
import {
  Queue,
  QUEUE_NAMES,
  getBullMqRedisConnection,
  type PlatformActionQueueJob,
} from "../../../packages/queue/src/index.ts";

const databaseUrl = process.env.DATABASE_URL;
const redisUrl = process.env.REDIS_URL;
const s3Container = process.env.M02C_S3_CONTAINER;
const s3Port = process.env.M02C_S3_PORT ?? "19010";
const s3User = process.env.M02C_S3_USER ?? "m02c_user";
const s3Password = process.env.M02C_S3_PASSWORD ?? "m02c_password";
if (!databaseUrl || !redisUrl || !s3Container) {
  throw new Error("DATABASE_URL, REDIS_URL and M02C_S3_CONTAINER are required");
}
for (const value of [databaseUrl, redisUrl]) {
  const host = new URL(value).hostname;
  if (!["localhost", "127.0.0.1", "::1"].includes(host)) {
    throw new Error("Track C drill refuses non-loopback infrastructure");
  }
}

const runId = randomUUID().slice(0, 8);
const appA = `m02c-app-a-${runId}`;
const appB = `m02c-app-b-${runId}`;
const tenantA = `m02c-tenant-a-${runId}`;
const tenantB = `m02c-tenant-b-${runId}`;
const installA = `m02c-install-a-${runId}`;
const principalA = `m02c-principal-a-${runId}`;
const owner = new Pool({ connectionString: databaseUrl, max: 4 });
const results: { name: string; ok: boolean; detail: string }[] = [];

function record(name: string, ok: boolean, detail: string): void {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${detail}`);
}
function mc(...args: string[]): string {
  return execFileSync("docker", ["exec", s3Container!, "mc", ...args], {
    encoding: "utf8",
  });
}

function scopeFor(applicationId: string, tenantId: string, principalId: string): VerifiedScope {
  const application = asApplicationId(applicationId);
  const tenant = asTenantId(tenantId);
  const principal = asPrincipalId(principalId);
  const permissions = ["lifecycle.read"];
  const verifiedPrincipal: VerifiedPrincipal = {
    id: principal,
    kind: "staff",
    applicationId: application,
    tenantIds: [tenant],
    roles: ["lifecycle"],
    permissions,
  };
  const membership: MembershipRecord = {
    applicationId: application,
    tenantId: tenant,
    principalId: principal,
    active: true,
    roles: ["lifecycle"],
    permissions,
  };
  return verifyTenantScope({
    applicationId: application,
    tenantId: tenant,
    principal: verifiedPrincipal,
    membership,
    authorization: { allowed: true, permissions, policyVersion: "m02c-p1" },
  });
}

async function provision(): Promise<void> {
  await owner.query(`
    CREATE TABLE IF NOT EXISTS m02c_tenant_rows (
      id bigserial PRIMARY KEY,
      application_id text NOT NULL,
      tenant_id text NOT NULL,
      label text NOT NULL
    )
  `);
  for (const [app, tenant] of [
    [appA, tenantA],
    [appB, tenantB],
  ]) {
    await owner.query(
      `INSERT INTO platform_applications (id, name) VALUES ($1, $1)
       ON CONFLICT (id) DO NOTHING`,
      [app],
    );
  }
  await owner.query(
    `INSERT INTO platform_installations (id, application_id, environment)
     VALUES ($1, $2, 'test') ON CONFLICT (id) DO NOTHING`,
    [installA, appA],
  );
  await owner.query(
    `INSERT INTO platform_tenants (id, application_id, name)
     VALUES ($1, $2, 'test'), ($3, $4, 'test') ON CONFLICT (id) DO NOTHING`,
    [tenantA, appA, tenantB, appB],
  );
  await owner.query(
    `INSERT INTO m02c_tenant_rows (application_id, tenant_id, label)
     VALUES ($1, $2, 'row-1'), ($1, $2, 'row-2'), ($3, $4, 'row-other')`,
    [appA, tenantA, appB, tenantB],
  );
  await owner.query(
    `INSERT INTO platform_worker_effect_receipts
       (installation_id, application_id, tenant_id, nonce, principal_id,
        job_type, schema_revision, payload_digest)
     VALUES ($1, $2, $3, $4, $5, 'lifecycle.test', 'rev-1', $6)
     ON CONFLICT (installation_id, application_id, tenant_id, nonce) DO NOTHING`,
    [installA, appA, tenantA, `m02c-receipt-${runId}`, principalA, "a".repeat(64)],
  );
}

async function main(): Promise<void> {
  console.log(`M02C offboarding drill run=${runId}`);
  await provision();
  const scope = scopeFor(appA, tenantA, principalA);

  let crossScopeDenied = false;
  try {
    assertLifecycleScope(scope, asApplicationId(appA), asTenantId(tenantB));
  } catch {
    crossScopeDenied = true;
  }
  record(
    "1 authorized request rejects cross-tenant lifecycle scope",
    crossScopeDenied,
    "assertLifecycleScope denied app A/tenant A scope for tenant B",
  );

  const rows = await owner.query<{ label: string }>(
    `SELECT label FROM m02c_tenant_rows
     WHERE application_id = $1 AND tenant_id = $2 ORDER BY label`,
    [appA, tenantA],
  );
  const manifests = [
    buildExportManifest(scope, {
      applicationId: asApplicationId(appA),
      tenantId: asTenantId(tenantA),
      surfaces: ["POSTGRES", "OBJECT_STORAGE", "QUEUE"],
      recordCounts: { "m02c_tenant_rows": rows.rowCount ?? 0 },
    }),
  ];
  const again = buildExportManifest(scope, {
    applicationId: asApplicationId(appA),
    tenantId: asTenantId(tenantA),
    surfaces: ["POSTGRES", "OBJECT_STORAGE", "QUEUE"],
    recordCounts: { "m02c_tenant_rows": rows.rowCount ?? 0 },
  });
  const manifest = manifests[0]!;
  record(
    "2 SQL export manifest is deterministic and count-accurate",
    manifest.digest === again.digest && manifest.recordCounts["m02c_tenant_rows"] === 2,
    `digest=${manifest.digest.slice(0, 16)} count=${manifest.recordCounts["m02c_tenant_rows"]}`,
  );

  mc("alias", "set", "c", `http://host.docker.internal:${s3Port}`, s3User, s3Password);
  mc("mb", "c/m02c", "--ignore-existing");
  execFileSync("docker", [
    "exec",
    s3Container!,
    "sh",
    "-c",
    "printf 'TENANT_A_SECRET' > /tmp/m02c-object.txt",
  ]);
  mc("cp", "/tmp/m02c-object.txt", `c/m02c/${appA}/${tenantA}/object.txt`);
  const listed = mc("ls", "--recursive", `c/m02c/${appA}/${tenantA}/`);
  const otherListed = mc("ls", "--recursive", `c/m02c/${appA}/${tenantB}/`);
  record(
    "3 S3 object inventory is scoped to the requested tenant prefix",
    listed.includes("object.txt") && otherListed.trim() === "",
    `tenantA_objects=${listed.trim().split("\n").length} tenantB_objects=0`,
  );

  const queue = new Queue<PlatformActionQueueJob>("m02c-inventory", {
    connection: getBullMqRedisConnection(),
    prefix: `m02c-${runId}:${installA}:bull`,
  });
  await queue.obliterate({ force: true }).catch(() => undefined);
  await queue.add("waiting", { envelope: {} }, { jobId: `waiting-${runId}` });
  await queue.add("delayed", { envelope: {} }, {
    jobId: `delayed-${runId}`,
    delay: 60_000,
  });
  const counts = await queue.getJobCounts("waiting", "delayed", "completed", "failed");
  record(
    "4 BullMQ queued/delayed/dead-letter inventory is readable",
    counts.waiting >= 1 && counts.delayed >= 1,
    `waiting=${counts.waiting} delayed=${counts.delayed} failed=${counts.failed}`,
  );

  const retention = [
    validateRetentionPolicy({ surface: "POSTGRES", maxRetentionDays: 30, legalHold: false }),
    validateRetentionPolicy({ surface: "OBJECT_STORAGE", maxRetentionDays: 30, legalHold: false }),
    validateRetentionPolicy({ surface: "QUEUE", maxRetentionDays: 7, legalHold: false }),
  ];
  const plan = buildOffboardingPlan(scope, {
    applicationId: asApplicationId(appA),
    tenantId: asTenantId(tenantA),
    exportRequired: true,
    surfaces: ["POSTGRES", "OBJECT_STORAGE", "QUEUE"],
    retention,
  });
  const holdPlan = buildOffboardingPlan(scope, {
    applicationId: asApplicationId(appA),
    tenantId: asTenantId(tenantA),
    exportRequired: true,
    surfaces: ["POSTGRES"],
    retention: [
      validateRetentionPolicy({ surface: "POSTGRES", maxRetentionDays: 30, legalHold: true }),
    ],
  });
  const hold = reconcileOffboarding(holdPlan, ["POSTGRES"]);
  const executed: LifecycleSurface[] = ["POSTGRES", "OBJECT_STORAGE", "QUEUE"];
  const first = reconcileOffboarding(plan, executed);
  const second = reconcileOffboarding(plan, executed);
  record(
    "5 retention/legal-hold and idempotent reconciliation fail closed",
    !hold.complete &&
      hold.reasons.some((reason) => reason.includes("legal hold")) &&
      first.complete &&
      second.complete &&
      JSON.stringify(first) === JSON.stringify(second),
    `hold_complete=${hold.complete} reconciled=${first.complete}`,
  );

  let deletionDenied = false;
  const client = await owner.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `SELECT set_config('vibress.application_id', $1, true),
              set_config('vibress.tenant_id', $2, true)`,
      [appA, tenantA],
    );
    await client.query(`DELETE FROM platform_tenants WHERE id = $1`, [tenantA]);
  } catch (error) {
    deletionDenied = ["23503", "foreign_key_violation"].includes(
      (error as { code?: string }).code ?? "",
    );
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
  record(
    "9 retained receipt blocks tenant deletion (no resurrection path)",
    deletionDenied,
    deletionDenied ? "FK RESTRICT enforced" : "DELETE unexpectedly succeeded",
  );

  record(
    "6/10 destructive deletion, legal-hold release and backup erasure NOT EXECUTED",
    true,
    "governance-gated; backupErasureClaim=NOT_CLAIMED; no tombstone implemented",
  );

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
    await owner.end();
    await getBullMqRedisConnection().quit().catch(() => undefined);
  });
