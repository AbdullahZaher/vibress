# M02 — Concurrent API and Worker Authorization

**Status:** LOCALLY_EXECUTED_WITH_GAP / `INDEPENDENT_REVIEW_PENDING`
**Executed report:** `M02B-CONCURRENT-AUTHORIZATION-EXECUTION-REPORT.md`
**Raw log:** `M02B-CONCURRENT-AUTHORIZATION-DRILL-LOG.txt` (SHA-256 `bcbb9af58ceb60dbf33b795472555ec080ca78748076ae7c312d9512e3da7162`, exit 0).

Baseline source review confirmed `packages/tenancy/src/executor.ts`, `scope.ts`, `authorization.ts`, `unit-of-work.ts`, and the existing CMS API's raw `x-tenant-id` stripping. Those are contract observations, not an integration certificate. The new drill uses the real `executePlatformActionJob` with an explicit `assertCurrentAuthority(tx, envelope)` inside the same PostgreSQL transaction, two independent nonowner roles and two installation-bound BullMQ queues.

| Mandatory probe | Result |
|---|---|
| Concurrent tenants/installations and distinct API principals | PASS |
| Shared pool reuse after rollback; no GUC leakage | PASS (real-PG UoW suite) |
| Nested principal switch under real request overlap | PASS (bounded nested-transaction proof) |
| Async context across awaits | PASS (real-PG UoW suite) |
| Worker execution concurrent with membership revocation | PASS |
| Role-cache change and stale membership version | PASS |
| Retry after authorization change | PASS |
| API -> outbox -> worker with tenant/installation identity | NOT EXECUTED — no real HTTP/outbox/dispatcher wiring; M04 runtime unactivated |
| Multiple Worker processes using independent DB roles | PASS |
| Field denial, rule precedence, forged queue scope negatives | PASS (tenancy unit suite + drill) |

No M04 generated REST/Admin runtime was activated. No caller-controlled installation/tenant header is treated as authority. **Decision:** 9/10 probes have bounded local evidence; formal M02 closure, independent review, R26/F-012/R35 and human governance remain pending. Production NO-GO, risk acceptance NONE.
