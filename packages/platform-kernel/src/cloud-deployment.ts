export type DeploymentTarget =
  | "docker-compose"
  | "kubernetes"
  | "systemd"
  | "cloud-control-plane";

export class CloudDeploymentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CloudDeploymentError";
  }
}

export interface DeploymentPlanInput {
  readonly installationId: string;
  readonly target: DeploymentTarget;
  readonly requiresProprietaryControlPlane: boolean;
  readonly isolatedSecretScope: boolean;
  readonly tlsEnabled: boolean;
  readonly deployRoleIsSuperuser: boolean;
}

export function buildSelfHostableDeploymentPlan(input: DeploymentPlanInput) {
  if (input.target !== "cloud-control-plane" && input.requiresProprietaryControlPlane) {
    throw new CloudDeploymentError("self-hosted Vibress must not require a proprietary cloud control plane");
  }
  if (!input.isolatedSecretScope) {
    throw new CloudDeploymentError("per-installation secret isolation is required");
  }
  if (!input.tlsEnabled) {
    throw new CloudDeploymentError("TLS is required for deployment networking");
  }
  if (input.deployRoleIsSuperuser) {
    throw new CloudDeploymentError("deployment role must not be database/host superuser");
  }
  return Object.freeze({
    installationId: input.installationId,
    target: input.target,
    selfHostable: input.target !== "cloud-control-plane" || !input.requiresProprietaryControlPlane,
    networkBoundary: `net-${input.installationId}`,
    secretNamespace: `sec-${input.installationId}`,
  });
}

export function planForwardFixPromotion(fromVersion: number, toVersion: number) {
  if (toVersion <= fromVersion) {
    throw new CloudDeploymentError(`forward-fix promotion requires ${toVersion} > ${fromVersion}`);
  }
  return Object.freeze({ fromVersion, toVersion, strategy: "forward-fix" as const });
}

export interface CloudOperationsSnapshot {
  readonly installationId: string;
  readonly healthy: boolean;
  readonly p95LatencyMs: number;
  readonly queueDepth: number;
  readonly errorRatePct: number;
  readonly alerts: readonly string[];
  readonly recoveryActions: readonly string[];
}

/**
 * M11-E05: Evaluates cloud operations health, metrics, alert thresholds, and incident recovery actions.
 */
export function evaluateCloudOperationsHealth(input: {
  readonly installationId: string;
  readonly p95LatencyMs: number;
  readonly queueDepth: number;
  readonly errorRatePct: number;
}): CloudOperationsSnapshot {
  const alerts: string[] = [];
  const recoveryActions: string[] = [];
  if (input.p95LatencyMs > 500) {
    alerts.push("HIGH_P95_LATENCY");
    recoveryActions.push("scale-read-replicas-or-shed-load");
  }
  if (input.queueDepth > 1000) {
    alerts.push("QUEUE_BACKLOG");
    recoveryActions.push("scale-bullmq-workers");
  }
  if (input.errorRatePct > 1) {
    alerts.push("ELEVATED_ERROR_RATE");
    recoveryActions.push("trigger-forward-fix-or-drain-canary");
  }
  return Object.freeze({
    installationId: input.installationId,
    healthy: alerts.length === 0,
    p95LatencyMs: input.p95LatencyMs,
    queueDepth: input.queueDepth,
    errorRatePct: input.errorRatePct,
    alerts: Object.freeze(alerts),
    recoveryActions: Object.freeze(recoveryActions),
  });
}

export interface CloudUsageLedgerState {
  readonly tenantId: string;
  readonly quotaUnits: number;
  readonly usedUnits: number;
  readonly processedEventIds: ReadonlySet<string>;
}

/**
 * M11-E06: Idempotent, tenant-scoped cloud usage metering distinct from application subscriptions.
 */
export function recordCloudUsageEvent(
  state: CloudUsageLedgerState,
  event: {
    readonly eventId: string;
    readonly tenantId: string;
    readonly units: number;
    readonly providerMode: "disposable-test";
  },
): { readonly status: "RECORDED" | "DUPLICATE_IGNORED"; readonly state: CloudUsageLedgerState } {
  if (event.tenantId !== state.tenantId) {
    throw new CloudDeploymentError("CROSS_TENANT_BILLING_DENIED");
  }
  if (event.units <= 0) {
    throw new CloudDeploymentError("usage units must be positive");
  }
  if (state.processedEventIds.has(event.eventId)) {
    return Object.freeze({ status: "DUPLICATE_IGNORED" as const, state });
  }
  if (state.usedUnits + event.units > state.quotaUnits) {
    throw new CloudDeploymentError("CLOUD_QUOTA_EXCEEDED");
  }
  const nextIds = new Set(state.processedEventIds);
  nextIds.add(event.eventId);
  return Object.freeze({
    status: "RECORDED" as const,
    state: Object.freeze({
      tenantId: state.tenantId,
      quotaUnits: state.quotaUnits,
      usedUnits: state.usedUnits + event.units,
      processedEventIds: nextIds,
    }),
  });
}

/**
 * M11-E06: PostgreSQL-backed durable idempotent cloud usage metering with transaction-scoped RLS.
 */
export async function recordCloudUsageEventPg(input: {
  readonly pool: { connect: () => Promise<{ query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>; release: () => void }> };
  readonly installationId: string;
  readonly applicationId: string;
  readonly tenantId: string;
  readonly eventId: string;
  readonly units: number;
  readonly quotaUnits: number;
  readonly providerMode: "disposable-test";
}): Promise<{ readonly status: "RECORDED" | "DUPLICATE_IGNORED"; readonly usedUnits: number }> {
  if (input.units <= 0) throw new CloudDeploymentError("usage units must be positive");
  const client = await input.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('vibress.installation_id', $1, true)", [input.installationId]);
    await client.query("SELECT set_config('vibress.application_id', $1, true)", [input.applicationId]);
    await client.query("SELECT set_config('vibress.tenant_id', $1, true)", [input.tenantId]);
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext($1 || ':' || $2 || ':' || $3))",
      [input.installationId, input.applicationId, input.tenantId],
    );

    const existing = await client.query(
      `SELECT 1 FROM platform_cloud_usage_events
       WHERE installation_id = $1 AND application_id = $2 AND tenant_id = $3 AND event_id = $4`,
      [input.installationId, input.applicationId, input.tenantId, input.eventId],
    );
    const sumRes = await client.query(
      `SELECT COALESCE(SUM(units), 0)::int AS total
       FROM platform_cloud_usage_events
       WHERE installation_id = $1 AND application_id = $2 AND tenant_id = $3`,
      [input.installationId, input.applicationId, input.tenantId],
    );
    const currentTotal = Number(sumRes.rows[0]?.total ?? 0);

    if (existing.rows.length > 0) {
      await client.query("COMMIT");
      return Object.freeze({ status: "DUPLICATE_IGNORED" as const, usedUnits: currentTotal });
    }
    if (currentTotal + input.units > input.quotaUnits) {
      await client.query("ROLLBACK");
      throw new CloudDeploymentError("CLOUD_QUOTA_EXCEEDED");
    }

    await client.query(
      `INSERT INTO platform_cloud_usage_events (installation_id, application_id, tenant_id, event_id, units, provider_mode)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [input.installationId, input.applicationId, input.tenantId, input.eventId, input.units, input.providerMode],
    );
    await client.query("COMMIT");
    return Object.freeze({ status: "RECORDED" as const, usedUnits: currentTotal + input.units });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
