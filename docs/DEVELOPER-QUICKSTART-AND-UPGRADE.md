# Vibress Developer Quickstart, SDK, Migration & Production Checklist

This guide covers `M07-E06` developer onboarding, code-first application scaffolding, SDK packaging boundaries, safe upgrades, and the production readiness checklist.

## 1. Quickstart (Code-First External Application)

1. Install the public SDK package (`@vibress/plugin-sdk`) from your authorized registry or local packed tarball (`vibress-plugin-sdk-*.tgz`).
2. Scaffold a new application with `cliInitApplication(targetDir, "crm", "my-crm", "My CRM")`:
   - `vibress.app.json` (generated manifest with `publicImportsOnly: true` and `apiVersion: "^1.0.0"`).
   - `src/index.ts` (developer-owned entrypoint importing only from `@vibress/plugin-sdk`).
3. Add developer-owned routes, custom actions, and tenant-safe worker handlers without importing internal `@vibress/*` kernel packages.
4. Type-check with `tsc --strict` and validate manifest compatibility before deploying.

## 2. Plugin & Application SDK Contract

- Public imports are restricted to `@vibress/plugin-sdk` (`SDK_VERSION = "1.0.0"`, Host `1.2.0`).
- Use `defineNativeAdminPageV1`, `defineNativeAdminResourceV1`, `defineNativeAdminActionV1`, and `defineNativeAdminDomainWorkflowV1` for native admin UI extensions.
- Never import private kernel packages (`@vibress/platform-kernel`, `@vibress/database`, `@vibress/tenancy`) from external applications.

## 3. Upgrade UX & Restore Guidance (`M07-E05`)

- Run `cliUpgradeApplication(targetDir, { toAbi: "1.2.0", apply: false })` to preview:
  - **Generated files** (`vibress.app.json`, `.vibress/generated/*`) eligible for manifest/codemod updates.
  - **Handwritten files** (`src/index.ts`, `src/routes.ts`) that are strictly preserved untouched.
- Incompatible major bumps or downgrades fail closed with explicit `breakingReasons` and `restoreGuidance`.
- Always snapshot `vibress.app.json` and PostgreSQL before applying forward-fix migrations; never run destructive `CONTRACT` migrations during an upgrade window.

## 4. Production Checklist (`M08-E06`)

- Verify PostgreSQL 16 non-owner runtime role with `FORCE ROW LEVEL SECURITY` and `security_invoker = true` views.
- Verify Redis/BullMQ queue isolation and S3/object storage per-tenant prefix isolation.
- Confirm `M04 Batch 03 Runtime` remains disabled unless explicitly authorized, and `backupErasureClaim` is `"NOT_CLAIMED"` unless physical backup erasure is verified.
- Complete owner governance sign-off (`FINAL-OWNER-DECISION-REGISTER.md`) before any production deployment.
