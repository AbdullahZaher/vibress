-- Additive migration 0063: Persisted runtime tables for M02 Track C offboarding/tombstones,
-- M04 CRM records, M06 durable workflows/inbox, and M10 agent audit logs.
-- Preserves 0061_legacy_cms_publication_identity.sql unchanged.

CREATE TABLE IF NOT EXISTS platform_tenant_offboarding_jobs (
  id text PRIMARY KEY,
  installation_id text NOT NULL,
  application_id text NOT NULL,
  tenant_id text NOT NULL,
  requested_by text NOT NULL,
  status text NOT NULL DEFAULT 'PENDING',
  legal_hold boolean NOT NULL DEFAULT false,
  export_manifest_digest text,
  surfaces_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  backup_erasure_claim text NOT NULL DEFAULT 'NOT_CLAIMED' CHECK (backup_erasure_claim = 'NOT_CLAIMED'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS platform_tenant_tombstones (
  installation_id text NOT NULL,
  application_id text NOT NULL,
  tenant_id text NOT NULL,
  reason text NOT NULL,
  digest text NOT NULL,
  backup_erasure_claim text NOT NULL DEFAULT 'NOT_CLAIMED' CHECK (backup_erasure_claim = 'NOT_CLAIMED'),
  offboarded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (installation_id, application_id, tenant_id)
);

CREATE TABLE IF NOT EXISTS platform_inbox_events (
  installation_id text NOT NULL,
  application_id text NOT NULL,
  tenant_id text NOT NULL,
  event_id text NOT NULL,
  schema_version integer NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (installation_id, application_id, tenant_id, event_id)
);

CREATE TABLE IF NOT EXISTS platform_workflow_runs (
  id text PRIMARY KEY,
  installation_id text NOT NULL,
  application_id text NOT NULL,
  tenant_id text NOT NULL,
  workflow_name text NOT NULL,
  status text NOT NULL,
  state_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  completed_steps jsonb NOT NULL DEFAULT '[]'::jsonb,
  failed_step text,
  error_message text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS platform_agent_audit_logs (
  id text PRIMARY KEY,
  installation_id text NOT NULL,
  application_id text NOT NULL,
  tenant_id text NOT NULL,
  principal_id text NOT NULL,
  tool_name text NOT NULL,
  approved boolean NOT NULL DEFAULT false,
  outcome text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS platform_crm_records (
  id text PRIMARY KEY,
  application_id text NOT NULL,
  tenant_id text NOT NULL,
  resource_id text NOT NULL,
  version integer NOT NULL DEFAULT 1,
  data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS platform_crm_records_scope_idx
  ON platform_crm_records (application_id, tenant_id, resource_id);

ALTER TABLE platform_crm_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_crm_records FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS platform_crm_records_scope ON platform_crm_records;
CREATE POLICY platform_crm_records_scope ON platform_crm_records
  USING (
    application_id = NULLIF(current_setting('vibress.application_id', true), '')
    AND tenant_id = NULLIF(current_setting('vibress.tenant_id', true), '')
  )
  WITH CHECK (
    application_id = NULLIF(current_setting('vibress.application_id', true), '')
    AND tenant_id = NULLIF(current_setting('vibress.tenant_id', true), '')
  );
