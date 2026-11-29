# M02 Track B — Concurrent API/Worker Authorization: Local Execution Report

**Status:** `LOCALLY_EXECUTED` with one bounded gap / `INDEPENDENT_REVIEW_PENDING`
**Production:** `PRODUCTION_NO_GO`
**Risk acceptance:** `RISK_ACCEPTANCE_NONE`
**Author:** Agent 01 (implementer). No independent certification is claimed.
**Frozen candidate:** `50829d1389fa2f86f34f941400617515d264b513` / tree `4a9cf808a4529a5e16ae5b40f0b39993e1418b91`

## Scope executed

- Existing real-PG tenant unit-of-work suite: `tests/integration/platform-tenant-isolation.test.ts` — **24/24 passed** on disposable PostgreSQL 16.16 (pool no-GUC-leak, rollback and pool recovery, nested tenant switch, scope mutation and role-switch rejection, escaped async work).
- New real concurrent-authorization drill: `scripts/platform/m02a/concurrent-authorization-drill.mts` — **5/5 assertions passed** with two independent NONOWNER/NOBYPASSRLS PostgreSQL roles, two installation-prefixed BullMQ queues, real `executePlatformActionJob`, and a transaction-scoped advisory-lock membership-version fence.
- Tenancy unit suite (field denial, explicit-deny precedence, stale membership version, frozen decisions): **82/82 passed**.

Raw log: `M02B-CONCURRENT-AUTHORIZATION-DRILL-LOG.txt` (SHA-256 `bcbb9af58ceb60dbf33b795472555ec080ca78748076ae7c312d9512e3da7162`, drill exit 0). The log records tool versions, source digests, worktree digests, queue prefixes, job states, committed `current_user` per role, and per-case PASS lines.

## Mandatory probe matrix

| # | Probe | Evidence | Result |
|---|---|---|---|
| 1 | Concurrent tenants/installations and distinct API principals | Drill `1/9`: two apps/tenants/principals processed concurrently, each effect bound to its own app/tenant | PASS |
| 2 | Shared pool reuse after rollback; no GUC leakage | `platform-tenant-isolation` real-PG suite: pooled connection context check and escaped-work rollback/recovery | PASS |
| 3 | Nested principal switch under real request overlap | Real-PG suite nested tenant switch rejected before any query; scope/role mutation rejected | PASS (bounded: nested transaction, not a full HTTP overlap) |
| 4 | Async context across awaits | Real-PG suite escaped async work fails closed and recovers the pool | PASS |
| 5 | Worker execution concurrent with membership revocation | Drill `5`: job held before fence, authority revoked under the same advisory-lock key, job failed with zero effects/receipts | PASS |
| 6 | Role-cache change and stale membership version | Drill `6`: version bumped to 2 while worker still expects 1; job rejected with `stale membership version` | PASS |
| 7 | Retry after authorization change | Drill `7`: same job retried by a worker expecting version 2, committed with exactly one effect/receipt | PASS |
| 8 | API → outbox → worker with tenant/installation identity | — | **NOT EXECUTED** — no real HTTP route/outbox/dispatcher wiring exists in this candidate; M04 runtime remains unactivated and no caller-controlled identity is accepted |
| 9 | Multiple Worker processes using independent DB roles | Drill `1/9`: two child processes, `current_user` recorded as `vibress_m02b_role_a` and `vibress_m02b_role_b` | PASS |
| 10 | Field denial, rule precedence, forged queue scope negatives | Tenancy unit suite field/explicit-deny/stale-version cases; drill forged envelope from another installation rejected | PASS |

## Boundaries and limitations

- No production GRANT was issued. Both drill roles exist only on the disposable database and hold SELECT/INSERT on the receipt table, SELECT on authority, and INSERT/SELECT on the fixture effect table.
- Revocation ordering is proved through a transaction-scoped advisory lock shared by the authority check and the revocation transaction. It is not a claim that the existing production membership reader is already migrated to this fence.
- No HTTP surface, SDK consumer, callers-supplied installation/tenant header, M04 REST/Admin runtime, legal hold, backup or S3/queue offboarding is activated.
- No exact-once delivery, external-effect atomicity, independent Agent 06 review, specialist sign-off or human authorization is claimed.

**Decision:** 9 of 10 probes have bounded local evidence; probe 8 remains blocked on real API/outbox integration. M02, Wave 1 and Production remain NO-GO with `RISK_ACCEPTANCE_NONE`; no Epic is formally closed.
