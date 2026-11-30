# Wave 1 / Wave 2 Local Integration Report

**Date:** 2026-11-30
**Status:** `LOCALLY_EXECUTED_BOUNDED` — integration candidate only
**Production:** `PRODUCTION_NO_GO`
**Risk acceptance:** `RISK_ACCEPTANCE_NONE`
**Independent review:** `INDEPENDENT_REVIEW_PENDING`

## Purpose

The M02 line and the M03/M04 line were developed in separate worktrees and each
added a different migration at Drizzle journal index 58 with the same numeric
prefix (`0059_`). Applying both histories to one database is impossible: the
journal would contain two different `0059_*` entries and a release would have
ambiguous migration identity. This report records the local resolution and the
evidence that the merged candidate applies and passes its focused suites.

## Candidate

- Worktree: `/Users/abdullahzaher/vibress-integration`
- Branch: `integration/wave1-wave2-20261130`
- Base: `6a6ec8b2224dd483bba742ed7c476722954e2cf2` (M02 line, includes M02 Tracks A/B/C and the M04/M06 docs)
- Merged: `831730ce6d49d99c61e8e544e0d5cf725c07a260` (M03/M04 line, includes M03 schema execution, authenticated approvals, legacy CMS identity and M04 contracts)
- Merge commit: `5704dc5392c907398fbcd2f2b8af994ad2e400a5` / tree `cc21f585be580edc46cea76014f9f9280dc0580c`
- Docs/inventory commit: `a60d82b414c7db939f4be3d86473718583084135` / tree `a54e4c84f6a17bf4965ca6b236c6cdf10bcfe200`
- M04 field-kind code candidate: `4a5dc184124ae1ed00ea1800fef99537cd9400bc` / tree `772c50bc84f80225cf9dbdc4f8e27de33616e5d9`

No push, PR, remote merge, GitHub Actions run, deployment or production change
was performed.

## Migration collision and resolution

| Line | Journal idx | Tag | Disposition |
|---|---|---|---|
| M02 | 58 | `0059_platform_worker_effect_receipts` | Content unchanged; renamed to `0062_platform_worker_effect_receipts`, journal idx 61 |
| M03/M04 | 58 | `0059_platform_schema_execution_registry` | Kept at idx 58 |
| M03/M04 | 59 | `0060_platform_schema_authenticated_approvals` | Kept at idx 59 |
| M03/M04 | 60 | `0061_legacy_cms_publication_identity` | Kept at idx 60; **unchanged** |

The receipt migration's SQL was not edited. Only its filename and journal
position changed. `packages/database/src/schema/index.ts` now exports both
`platform-worker-receipts` and `platform-schema-execution`.

Historical reports in the frozen M02 worktree continue to cite
`0059_platform_worker_effect_receipts`; those citations describe that frozen
candidate and must not be retroactively rewritten. On this integration branch
the file is `0062_platform_worker_effect_receipts.sql`.

## Executed evidence

All runs used Node `v24.22.3` and pnpm `11.22.0`.

### Fresh-database migration

- Database: `vibress_integration_fresh` on disposable PostgreSQL 16.16 (`127.0.0.1:55433`).
- `pnpm --filter @vibress/database run db:migrate` exit 0.
- `drizzle.__drizzle_migrations` count: **62**.
- `to_regclass('public.platform_worker_effect_receipts')` resolved (receipt table present).
- M03 schema registry, authenticated approvals and legacy CMS identity tables are present in the same history.

### Focused suites

| Suite | Result |
|---|---|
| `@vibress/tenancy` | 82/82 |
| `@vibress/schema-engine` | 127/127 |
| `@vibress/m04-consumer-tests` | 22/22 (34-case internal/independent corpus) |
| `tests/integration/m02-atomic-worker-receipts.test.ts` | 15/15 |
| `tests/integration/m02-platform-action-worker.test.ts` | 5/5 |
| `tests/architecture/platform-boundaries.test.ts` | 9/9 |
| `tests/integration/outbox.test.ts` | 15/15 |

The M04 follow-on adds exact wire contracts for `integer`, `date`, `decimal`
and `money` (amount plus ISO-style currency). `json`, `media`, `localized` and
`studio` remain fail-closed. The external clean consumer was re-run after the
change: **PASS**, `documents=2`, `invalid_controls=6`.

### Static checks

- `@vibress/plugin-sdk` build: exit 0.
- Typecheck exit 0: `tenancy`, `queue`, `worker`, `database`, `schema-engine`, `m04-consumer-tests` (6/6).
- Lint exit 0: same six packages (6/6).
- `verify-execution-traceability.mjs`: exit 0.
- `verify-m00-evidence.mjs`: exit 0.
- `generate-repository-inventory.mjs --check`: exit 0 after regeneration.

## Not executed

- No full repository unit/integration sweep, milestone-end acceptance cycle or wave-end acceptance cycle was run on this merged candidate.
- `tests/integration/c03-m03-resource-outbox.test.ts` remains excluded: its local run previously hung with zero assertions; it was not retried here.
- No M04 runtime route, Admin runtime, transport SDK or authorization enforcement exists.
- No M05+ work was integrated.
- No independent Agent 06 review, remote CI, merge authorization or production grant exists.

## Boundaries preserved

- Migration `0061_legacy_cms_publication_identity.sql` is unchanged.
- No destructive `CONTRACT` step was added.
- No DELTA-08, P07-RC-C, M04 Batch 03 or M02 destructive offboarding was activated.
- No exactly-once delivery or cross-system atomicity is claimed.
- `PRODUCTION_NO_GO`, `RISK_ACCEPTANCE_NONE` and all M03 D-01/D-02/D-03 decisions remain in force.
