# Security Findings Register — Local Execution Cycle

**Scope:** M02 Tracks A/B/C locally executed on disposable infrastructure. No production finding was introduced or remediated in production. No independent audit verdict is issued here.

## Findings found and corrected during execution

| ID | Severity | Finding | Correction | Evidence |
|---|---|---|---|---|
| SF-2026-11-29-01 | P1 | `verifyWorkerEnvelope` compared `maxAgeSeconds` to milliseconds and allowed only 30 ms future skew; real jobs were rejected as `STALE_ENVELOPE` | Convert to ms; allow 30 s future skew; add regression test | `worker-envelope.test.ts`; 82/82 |
| SF-2026-11-29-02 | P2 | Receipt RLS INSERT policy bound application/tenant but not principal | Add `principal_id = vibress.principal_id` to `WITH CHECK` | 15/15 PG16 receipt tests incl. principal mismatch denial |
| SF-2026-11-29-03 | P2 | `SELECT ... FOR SHARE` authority fence requires UPDATE, which would breach least privilege | Use transaction-scoped advisory lock shared with revocation; runtime role keeps SELECT only | 5/5 Track B drill; no UPDATE grant |
| SF-2026-11-29-04 | P3 | Track B drill omitted authority row insertion, causing all jobs to fail closed | Insert authority rows before drill | 5/5 rerun |
| SF-2026-11-29-05 | P3 | Track C SQLSTATE check used symbolic name instead of `23503` | Accept numeric SQLSTATE | 7/7 rerun |
| SF-2026-11-29-06 | P2 | Track C DELETE without tenant context affected zero rows and masked the FK | Set transaction-local tenant context before asserting RESTRICT | 7/7 rerun |

## Preserved unresolved gates (not fixed, not authorized)

- R26 function EXECUTE A/B, F-012 legacy CMS topology, R35 view/non-row privileges, ADR-PLAT-001/002/003, R40, A1–A8, G0–G7.
- M03 D-01/D-02/D-03; migration 0061 unchanged; no destructive CONTRACT; no DELTA-08/P07-RC-C/M04 Batch 03 activation.
- Policy A, P05/R1, P06/E2-A, D1 = 2517 ms, M = NOT DETERMINABLE.
- Live organizational IdP, production RLS/backup deployment, shared-instance Redis ACL, S3 IAM, legal hold, backup erasure.

## Claims explicitly not made

- No exactly-once message delivery or atomicity across external systems.
- No production database role GRANT, no tenant/object/job deletion, no backup erasure.
- No independent Agent 06 review, specialist sign-off or human authorization.
