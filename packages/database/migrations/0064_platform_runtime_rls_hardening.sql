-- Additive migration 0064: Enable and force RLS on all 0063 runtime persistence tables.
-- Preserves 0061_legacy_cms_publication_identity.sql unchanged.

ALTER TABLE platform_tenant_offboarding_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_tenant_offboarding_jobs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS platform_tenant_offboarding_jobs_scope ON platform_tenant_offboarding_jobs;
CREATE POLICY platform_tenant_offboarding_jobs_scope ON platform_tenant_offboarding_jobs
  USING (
    application_id = NULLIF(current_setting('vibress.application_id', true), '')
    AND tenant_id = NULLIF(current_setting('vibress.tenant_id', true), '')
  )
  WITH CHECK (
    application_id = NULLIF(current_setting('vibress.application_id', true), '')
    AND tenant_id = NULLIF(current_setting('vibress.tenant_id', true), '')
  );

ALTER TABLE platform_tenant_tombstones ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_tenant_tombstones FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS platform_tenant_tombstones_scope ON platform_tenant_tombstones;
CREATE POLICY platform_tenant_tombstones_scope ON platform_tenant_tombstones
  USING (
    application_id = NULLIF(current_setting('vibress.application_id', true), '')
    AND tenant_id = NULLIF(current_setting('vibress.tenant_id', true), '')
  )
  WITH CHECK (
    application_id = NULLIF(current_setting('vibress.application_id', true), '')
    AND tenant_id = NULLIF(current_setting('vibress.tenant_id', true), '')
  );

ALTER TABLE platform_inbox_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_inbox_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS platform_inbox_events_scope ON platform_inbox_events;
CREATE POLICY platform_inbox_events_scope ON platform_inbox_events
  USING (
    application_id = NULLIF(current_setting('vibress.application_id', true), '')
    AND tenant_id = NULLIF(current_setting('vibress.tenant_id', true), '')
  )
  WITH CHECK (
    application_id = NULLIF(current_setting('vibress.application_id', true), '')
    AND tenant_id = NULLIF(current_setting('vibress.tenant_id', true), '')
  );

ALTER TABLE platform_workflow_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_workflow_runs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS platform_workflow_runs_scope ON platform_workflow_runs;
CREATE POLICY platform_workflow_runs_scope ON platform_workflow_runs
  USING (
    application_id = NULLIF(current_setting('vibress.application_id', true), '')
    AND tenant_id = NULLIF(current_setting('vibress.tenant_id', true), '')
  )
  WITH CHECK (
    application_id = NULLIF(current_setting('vibress.application_id', true), '')
    AND tenant_id = NULLIF(current_setting('vibress.tenant_id', true), '')
  );

ALTER TABLE platform_agent_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_agent_audit_logs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS platform_agent_audit_logs_scope ON platform_agent_audit_logs;
CREATE POLICY platform_agent_audit_logs_scope ON platform_agent_audit_logs
  USING (
    application_id = NULLIF(current_setting('vibress.application_id', true), '')
    AND tenant_id = NULLIF(current_setting('vibress.tenant_id', true), '')
  )
  WITH CHECK (
    application_id = NULLIF(current_setting('vibress.application_id', true), '')
    AND tenant_id = NULLIF(current_setting('vibress.tenant_id', true), '')
  );
