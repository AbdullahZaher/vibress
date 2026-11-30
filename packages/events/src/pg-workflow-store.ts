import type { Pool } from "pg";
import {
  runDurableWorkflow,
  type InboxStore,
  type ScopedEventIdentity,
  type WorkflowRunResult,
  type WorkflowStep,
} from "./durable-workflow";

/**
 * M06 — PostgreSQL-backed transactional inbox deduplication store
 * using platform_inbox_events.
 */
export class PgInboxStore implements InboxStore {
  constructor(private readonly pool: Pool) {}

  async claim(identity: ScopedEventIdentity): Promise<"claimed" | "duplicate"> {
    const res = await this.pool.query<{ event_id: string }>(
      `INSERT INTO platform_inbox_events
         (installation_id, application_id, tenant_id, event_id, schema_version)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (installation_id, application_id, tenant_id, event_id)
       DO NOTHING
       RETURNING event_id`,
      [
        identity.installationId,
        identity.applicationId,
        identity.tenantId,
        identity.eventId,
        identity.schemaVersion,
      ],
    );
    return res.rows.length === 1 ? "claimed" : "duplicate";
  }
}

/**
 * M06 — PostgreSQL-persisted durable workflow runner with checkpoint recovery
 * across process restarts and compensation on failure.
 */
export async function runPersistedWorkflow<TState>(
  pool: Pool,
  identity: {
    readonly runId: string;
    readonly installationId: string;
    readonly applicationId: string;
    readonly tenantId: string;
    readonly workflowName: string;
  },
  initialState: TState,
  steps: readonly WorkflowStep<TState>[],
): Promise<WorkflowRunResult<TState>> {
  const existing = await pool.query<{
    completed_steps: string[];
    state_json: TState;
  }>(
    `SELECT completed_steps, state_json
       FROM platform_workflow_runs
      WHERE id = $1 AND installation_id = $2 AND application_id = $3 AND tenant_id = $4`,
    [identity.runId, identity.installationId, identity.applicationId, identity.tenantId],
  );
  const checkpointed = new Set<string>(existing.rows[0]?.completed_steps ?? []);
  const startState = existing.rows[0]?.state_json ?? initialState;

  const instrumentedSteps: WorkflowStep<TState>[] = steps.map((step) => ({
    id: step.id,
    ...(step.compensate ? { compensate: step.compensate } : {}),
    run: async (s) => {
      const next = await step.run(s);
      checkpointed.add(step.id);
      await pool.query(
        `INSERT INTO platform_workflow_runs
           (id, installation_id, application_id, tenant_id, workflow_name, status, state_json, completed_steps)
         VALUES ($1, $2, $3, $4, $5, 'RUNNING', $6::jsonb, $7::jsonb)
         ON CONFLICT (id) DO UPDATE
           SET state_json = EXCLUDED.state_json,
               completed_steps = EXCLUDED.completed_steps,
               updated_at = now()
         WHERE platform_workflow_runs.installation_id = EXCLUDED.installation_id
           AND platform_workflow_runs.application_id = EXCLUDED.application_id
           AND platform_workflow_runs.tenant_id = EXCLUDED.tenant_id`,
        [
          identity.runId,
          identity.installationId,
          identity.applicationId,
          identity.tenantId,
          identity.workflowName,
          JSON.stringify(next),
          JSON.stringify([...checkpointed]),
        ],
      );
      return next;
    },
  }));

  const result = await runDurableWorkflow(startState, instrumentedSteps, {
    checkpointedStepIds: new Set(existing.rows[0]?.completed_steps ?? []),
  });

  await pool.query(
    `INSERT INTO platform_workflow_runs
       (id, installation_id, application_id, tenant_id, workflow_name, status, state_json, completed_steps, failed_step, error_message)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10)
     ON CONFLICT (id) DO UPDATE
       SET status = EXCLUDED.status,
           state_json = EXCLUDED.state_json,
           completed_steps = EXCLUDED.completed_steps,
           failed_step = EXCLUDED.failed_step,
           error_message = EXCLUDED.error_message,
           updated_at = now()
     WHERE platform_workflow_runs.installation_id = EXCLUDED.installation_id
       AND platform_workflow_runs.application_id = EXCLUDED.application_id
       AND platform_workflow_runs.tenant_id = EXCLUDED.tenant_id`,
    [
      identity.runId,
      identity.installationId,
      identity.applicationId,
      identity.tenantId,
      identity.workflowName,
      result.status.toUpperCase(),
      JSON.stringify(result.state),
      JSON.stringify(result.completedSteps),
      result.failedStep ?? null,
      result.error ?? null,
    ],
  );

  return result;
}
