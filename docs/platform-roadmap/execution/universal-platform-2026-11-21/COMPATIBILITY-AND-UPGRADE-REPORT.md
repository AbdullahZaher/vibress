# Compatibility and Upgrade Report — Local Execution Cycle

**Status:** bounded local compatibility evidence / NOT_FORMALLY_ACCEPTED

## Migration 0059 upgrade proof

- Baseline migration journal ends at `0058_platform_installation_audit` (58 entries).
- A populated disposable PostgreSQL 16.16 database was migrated to 0058 using a copy of the migrations folder with 0059 removed and the journal trimmed to 58 entries.
- Application, installation, tenant and membership rows were inserted; counts `1/1/1/1` and absence of `platform_worker_effect_receipts` were recorded.
- The real migrations folder was then applied: receipt table created, `platform_installations_id_application_idx` present, counts unchanged `1/1/1/1`.
- Verified: valid receipt insert succeeds; installation/application and tenant/application FK mismatches rejected; duplicate `(installation, application, tenant, nonce)` rejected; `RESTRICT` blocks tenant and installation deletion; rerunning migrations is a no-op (exit 0).
- Migration 0061 was not read, rewritten, activated or tested in this cycle.

## Backward compatibility

- Existing CMS publication identity, Studio documents, themes, plugins, APIs and member/billing data were not modified.
- No destructive `CONTRACT`, no public function GRANT, no R26/F-012/R35 change, no M04 Batch 03 activation, no DELTA-08/P07-RC-C activation.
- Additive only: new queue name, new executor/consumer, one new RLS `WITH CHECK` condition, two drill tables on disposable databases only.

## Preserved restrictions

`PRODUCTION_NO_GO`, `RISK_ACCEPTANCE_NONE`, ADR-PLAT-001/002/003, R40, A1–A8, G0–G7, M03 D-01/D-02/D-03, Policy A, P05/R1, P06/E2-A, D1 = 2517 ms, M = NOT DETERMINABLE.

## Outstanding compatibility work

Fresh-install and mixed-version runtime drills, external SDK consumer, clean CRM application, visual builder, AI/MCP, optional cloud and marketplace compatibility remain unexecuted in this cycle. No production-shaped staging or upgrade from a real supported installation was performed.
