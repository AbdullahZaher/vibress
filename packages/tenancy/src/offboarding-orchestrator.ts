export interface OffboardingDbClient {
  query<TRow = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<{ readonly rows: readonly TRow[] }>;
  release(): void;
}

export interface OffboardingDbPool {
  query<TRow = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<{ readonly rows: readonly TRow[] }>;
  connect(): Promise<OffboardingDbClient>;
}

import {
  buildExportManifest,
  createTenantTombstone,
  LifecycleContractError,
  type LifecycleSurface,
} from "./lifecycle";
import { assertVerifiedScope, type VerifiedScope } from "./scope";

export interface PersistedOffboardingOptions {
  readonly pool: OffboardingDbPool;
  readonly installationId: string;
  readonly scope: VerifiedScope;
  readonly legalHold: boolean;
  readonly reason: string;
  readonly surfaces: readonly LifecycleSurface[];
  readonly exportSqlRows: () => Promise<Readonly<Record<string, number>>>;
  readonly deleteSqlTenantData: () => Promise<void>;
  readonly purgeQueueJobs: () => Promise<number>;
  readonly deleteS3Prefix?: () => Promise<number>;
}

export interface PersistedOffboardingResult {
  readonly jobId: string;
  readonly status: "COMPLETED" | "BLOCKED_LEGAL_HOLD";
  readonly exportDigest: string;
  readonly purgedQueueJobs: number;
  readonly deletedS3Objects: number;
  readonly tombstoneDigest: string | null;
  readonly backupErasureClaim: "NOT_CLAIMED";
}

/**
 * M02 Track C — Persisted, idempotent tenant offboarding orchestrator.
 * Writes durable job state to platform_tenant_offboarding_jobs and durable
 * resurrection-blocking tombstones to platform_tenant_tombstones.
 */
export async function executePersistedTenantOffboarding(
  options: PersistedOffboardingOptions,
): Promise<PersistedOffboardingResult> {
  assertVerifiedScope(options.scope);
  const { pool, installationId, scope } = options;
  const jobId = `offboard:${installationId}:${scope.applicationId}:${scope.tenantId}`;

  const existingTombstone = await pool.query<{ digest: string }>(
    `SELECT digest FROM platform_tenant_tombstones
      WHERE installation_id = $1 AND application_id = $2 AND tenant_id = $3`,
    [installationId, scope.applicationId, scope.tenantId],
  );
  if (existingTombstone.rows[0]) {
    throw new LifecycleContractError(
      `tenant ${scope.tenantId} is already tombstoned (${existingTombstone.rows[0].digest.slice(0, 12)})`,
    );
  }

  const counts = await options.exportSqlRows();
  const manifest = buildExportManifest(scope, {
    applicationId: scope.applicationId,
    tenantId: scope.tenantId,
    surfaces: options.surfaces,
    recordCounts: counts,
  });

  await pool.query(
    `INSERT INTO platform_tenant_offboarding_jobs
       (id, installation_id, application_id, tenant_id, requested_by, status, legal_hold, export_manifest_digest, surfaces_json, backup_erasure_claim)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, 'NOT_CLAIMED')
     ON CONFLICT (id) DO UPDATE
       SET status = EXCLUDED.status,
           legal_hold = EXCLUDED.legal_hold,
           export_manifest_digest = EXCLUDED.export_manifest_digest,
           updated_at = now()`,
    [
      jobId,
      installationId,
      scope.applicationId,
      scope.tenantId,
      scope.principal.id,
      options.legalHold ? "BLOCKED_LEGAL_HOLD" : "EXPORTED",
      options.legalHold,
      manifest.digest,
      JSON.stringify(options.surfaces),
    ],
  );

  if (options.legalHold) {
    return Object.freeze({
      jobId,
      status: "BLOCKED_LEGAL_HOLD",
      exportDigest: manifest.digest,
      purgedQueueJobs: 0,
      deletedS3Objects: 0,
      tombstoneDigest: null,
      backupErasureClaim: "NOT_CLAIMED",
    });
  }

  const purgedQueueJobs = await options.purgeQueueJobs();
  const deletedS3Objects = options.deleteS3Prefix ? await options.deleteS3Prefix() : 0;
  await options.deleteSqlTenantData();

  const tombstone = createTenantTombstone({
    installationId,
    applicationId: scope.applicationId,
    tenantId: scope.tenantId,
    offboardedAt: Date.now(),
    reason: options.reason,
  });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO platform_tenant_tombstones
         (installation_id, application_id, tenant_id, reason, digest, backup_erasure_claim)
       VALUES ($1, $2, $3, $4, $5, 'NOT_CLAIMED')
       ON CONFLICT (installation_id, application_id, tenant_id) DO NOTHING`,
      [installationId, scope.applicationId, scope.tenantId, options.reason, tombstone.digest],
    );
    await client.query(
      `UPDATE platform_tenant_offboarding_jobs
          SET status = 'COMPLETED', updated_at = now()
        WHERE id = $1`,
      [jobId],
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  return Object.freeze({
    jobId,
    status: "COMPLETED",
    exportDigest: manifest.digest,
    purgedQueueJobs,
    deletedS3Objects,
    tombstoneDigest: tombstone.digest,
    backupErasureClaim: "NOT_CLAIMED",
  });
}

export async function assertPersistedNotTombstoned(
  pool: OffboardingDbPool,
  installationId: string,
  applicationId: string,
  tenantId: string,
): Promise<void> {
  const res = await pool.query<{ digest: string }>(
    `SELECT digest FROM platform_tenant_tombstones
      WHERE installation_id = $1 AND application_id = $2 AND tenant_id = $3`,
    [installationId, applicationId, tenantId],
  );
  if (res.rows[0]) {
    throw new LifecycleContractError(
      `tenant ${tenantId} is tombstoned (${res.rows[0].digest.slice(0, 12)}) and cannot be resurrected`,
    );
  }
}
