-- Additive migration 0065: PostgreSQL-backed Visual Builder IR persistence
-- and durable idempotent Cloud usage metering with FORCE ROW LEVEL SECURITY.
-- Preserves 0061_legacy_cms_publication_identity.sql unchanged.

CREATE TABLE IF NOT EXISTS platform_visual_app_irs (
  installation_id TEXT NOT NULL,
  application_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  app_id TEXT NOT NULL,
  epoch INTEGER NOT NULL DEFAULT 1,
  ir_json JSONB NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (installation_id, application_id, tenant_id, app_id)
);

ALTER TABLE platform_visual_app_irs ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_visual_app_irs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS platform_visual_app_irs_scope ON platform_visual_app_irs;
CREATE POLICY platform_visual_app_irs_scope ON platform_visual_app_irs
  USING (
    application_id = NULLIF(current_setting('vibress.application_id', true), '')
    AND tenant_id = NULLIF(current_setting('vibress.tenant_id', true), '')
  )
  WITH CHECK (
    application_id = NULLIF(current_setting('vibress.application_id', true), '')
    AND tenant_id = NULLIF(current_setting('vibress.tenant_id', true), '')
  );

CREATE TABLE IF NOT EXISTS platform_cloud_usage_events (
  installation_id TEXT NOT NULL,
  application_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  units INTEGER NOT NULL CHECK (units > 0),
  provider_mode TEXT NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (installation_id, application_id, tenant_id, event_id)
);

ALTER TABLE platform_cloud_usage_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_cloud_usage_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS platform_cloud_usage_events_scope ON platform_cloud_usage_events;
CREATE POLICY platform_cloud_usage_events_scope ON platform_cloud_usage_events
  USING (
    application_id = NULLIF(current_setting('vibress.application_id', true), '')
    AND tenant_id = NULLIF(current_setting('vibress.tenant_id', true), '')
  )
  WITH CHECK (
    application_id = NULLIF(current_setting('vibress.application_id', true), '')
    AND tenant_id = NULLIF(current_setting('vibress.tenant_id', true), '')
  );
