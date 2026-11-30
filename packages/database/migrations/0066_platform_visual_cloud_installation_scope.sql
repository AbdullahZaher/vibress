-- Additive installation boundary for the two 0065 tables.
-- Existing application/tenant policies stay intact; the restrictive policy also
-- protects against permissive-policy OR composition. Missing context fails closed.
CREATE POLICY platform_visual_app_irs_installation_scope ON platform_visual_app_irs
  AS RESTRICTIVE FOR ALL
  USING (
    installation_id = NULLIF(current_setting('vibress.installation_id', true), '')
    AND application_id = NULLIF(current_setting('vibress.application_id', true), '')
    AND tenant_id = NULLIF(current_setting('vibress.tenant_id', true), '')
  )
  WITH CHECK (
    installation_id = NULLIF(current_setting('vibress.installation_id', true), '')
    AND application_id = NULLIF(current_setting('vibress.application_id', true), '')
    AND tenant_id = NULLIF(current_setting('vibress.tenant_id', true), '')
  );
--> statement-breakpoint
CREATE POLICY platform_cloud_usage_events_installation_scope ON platform_cloud_usage_events
  AS RESTRICTIVE FOR ALL
  USING (
    installation_id = NULLIF(current_setting('vibress.installation_id', true), '')
    AND application_id = NULLIF(current_setting('vibress.application_id', true), '')
    AND tenant_id = NULLIF(current_setting('vibress.tenant_id', true), '')
  )
  WITH CHECK (
    installation_id = NULLIF(current_setting('vibress.installation_id', true), '')
    AND application_id = NULLIF(current_setting('vibress.application_id', true), '')
    AND tenant_id = NULLIF(current_setting('vibress.tenant_id', true), '')
  );
