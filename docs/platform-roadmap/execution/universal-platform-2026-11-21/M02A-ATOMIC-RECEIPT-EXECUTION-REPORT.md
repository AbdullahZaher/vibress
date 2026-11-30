# M02 Track A — Atomic Worker SQL Receipts: Locally Executed Engineering Slice

**Status:** `LOCALLY_EXECUTED` / `NOT_ACCEPTED` / `INDEPENDENT_REVIEW_PENDING`
**Production:** `PRODUCTION_NO_GO`
**Risk acceptance:** `RISK_ACCEPTANCE_NONE`
**Implementation branch:** `integration/m02-track-a-atomic-receipts`
**Worktree:** `/Users/abdullahzaher/vibress-m02a`
**Parent candidate:** `90ba116569f4ea393414b7d4114348f8ff24c3ff` (PR #217 tip)
**Frozen local implementation candidate:** `60f61bc3981abc2dadf3e7ed6e38b9d5a6a25417` / tree `ef5104989935aa18d1b24ff106bc6e91993d75cf`
**Baseline:** `6326a37a8e34315358ea37f1ee75bfaf4523329a`
**Author:** Agent 01 (implementer). No independent certification is claimed here.

## What changed

- `packages/tenancy/src/platform-action.ts` adds a transport-agnostic `executePlatformActionJob`: authenticate signed envelope → resolve current principal/membership → register handler → re-check authority inside the tenant transaction → claim durable receipt → commit SQL effect with it.
- `apps/worker/src/processors/platform-action-worker.ts` adds a real BullMQ consumer on `QUEUE_NAMES.PLATFORM_ACTIONS`; production composition remains gated on installation-scoped secrets, a least-privilege runtime pool and a registered authority fence.
- `packages/queue/src/index.ts` adds the queue name, `PlatformActionQueueJob` and stable `platformActionJobId` (BullMQ dedupe helper; the PostgreSQL receipt is the durable guard).
- `packages/database/migrations/0059_platform_worker_effect_receipts.sql` binds the INSERT RLS policy to the transaction principal in addition to application and tenant. No role grant, activation, migration 0061 change or external-effect guarantee was added.
- `packages/tenancy/src/worker-envelope.ts` fixes a real defect found during execution: `maxAgeSeconds` was compared against milliseconds and future skew was 30 ms instead of 30 s. This would have rejected almost every real job. A regression test was added.
- `apps/worker/package.json` and `pnpm-lock.yaml` add the workspace tenancy dependency.

## Defects found and corrected during execution

| Finding | Root cause | Correction | Evidence |
|---|---|---|---|
| P1 — real jobs rejected as `STALE_ENVELOPE` | `maxAgeSeconds` used as milliseconds; 30 ms future window | Convert seconds → ms; allow 30 s future skew; add unit regression | `packages/tenancy/src/__tests__/worker-envelope.test.ts`, 82/82 package tests |
| P2 — runtime role could insert a receipt for another principal | RLS INSERT policy checked application/tenant only | Add `principal_id = vibress.principal_id` to WITH CHECK | 15/15 PostgreSQL integration tests, including principal- and tenant-mismatch denials |
| P2 — authority fence needed UPDATE privilege under `FOR SHARE` | Row-locking clauses require UPDATE, violating least privilege | Drill uses a transaction-scoped advisory lock shared with revocation | 15/15 fault-drill assertions; runtime role has only SELECT/INSERT |

No production role GRANT was issued; the runtime role used in evidence exists only on the disposable database.

## Local verification (fresh commands)

| Check | Command | Result |
|---|---|---|
| Typecheck | `pnpm --filter @vibress/{tenancy,queue,worker,database} typecheck` | 4/4 exit 0 |
| Lint | `pnpm --filter @vibress/{tenancy,queue,worker,database} lint` | 4/4 exit 0 (nx graph warning only) |
| Unit | `pnpm --filter @vibress/tenancy test` | 8 files / 82 tests, exit 0 |
| Real PG16 receipts | `pnpm vitest run --config vitest.config.ts tests/integration/m02-atomic-worker-receipts.test.ts` | 1 file / 15 tests, exit 0 |
| Real BullMQ + PG16 worker | `pnpm vitest run --config vitest.config.ts tests/integration/m02-platform-action-worker.test.ts` | 1 file / 5 tests, exit 0 |
| Populated 0058 → 0059 upgrade | `MIGRATIONS_FOLDER=<0058-only copy>` then real migrations | Data preserved 1/1/1/1, index+FKS+RESTRICT verified, rerun exit 0 |
| Multi-process fault drill | `scripts/platform/m02a/receipt-fault-drill.sh` | 15/15 executed assertions PASS, exit 0, log SHA-256 `4ce78be4fc3d003fea58a3687274430ea6e9467088ac8c3808a8005a4c2a529d` |
| Repository inventory | `node scripts/generate-repository-inventory.mjs --write` then `--check` | Exit 0, 0 boundary violations |

Environment: Node `v24.22.3`, pnpm `11.22.0`, PostgreSQL `16.16`, Redis `7.4.12`. All databases and queues were disposable loopback containers (`vibress-m02a-pg`, `vibress-m02a-redis`); no production or foreign service was contacted.

Raw drill log: `docs/platform-roadmap/execution/universal-platform-2026-11-21/M02A-RECEIPT-FAULT-DRILL-LOG.txt` (records tool versions, parent SHA, delta/status digests, drill source digests, per-case process IDs, counts and exit codes).

## Original 20-scenario matrix

| # | Scenario | Evidence | Result |
|---|---|---|---|
| 1 | Two workers deliver same operation concurrently | Drill `separate processes`, two PIDs | PASS |
| 2 | Ten concurrent duplicates | Drill `separate processes`, 10/10 completed | PASS |
| 3 | Separate independent Worker processes | Drill PIDs from `spawn`ed `tsx` children | PASS |
| 4 | Same nonce with changed payload digest | Drill `identity rejections`; PG receipt test | PASS |
| 5 | Same nonce, different application | PG receipt test (independent app keys) | PASS |
| 6 | Same nonce, different tenant | PG receipt test (second tenant fixture) | PASS |
| 7 | Same nonce, different installation | Drill `installation isolation`, distinct queue prefixes | PASS |
| 8 | Crash before PostgreSQL COMMIT | Drill exit 42, effect=0 receipt=0 | PASS |
| 9 | Crash after COMMIT | Drill exit 43, effect=1 receipt=1 | PASS |
| 10 | Crash before BullMQ ack | Drill lost-ack redelivery, effect stays 1 | PASS |
| 11 | Redis reconnect | Drill `CLIENT KILL TYPE normal` then replay | PASS |
| 12 | PostgreSQL connection loss during COMMIT | Drill TCP commit-drop proxy, job failed, consistent counts | PASS |
| 13 | Unknown COMMIT reconciliation | Drill replay on same envelope; PG test simulated unknown commit | PASS |
| 14 | Delayed delivery after revocation | Drill 1.5 s delayed job + advisory-lock revocation | PASS |
| 15 | Retry after process restart | Drill stalled-job recovery after exit 42 | PASS |
| 16 | Dead-letter replay after repair | Drill failed-job `retry()` after authority restored | PASS |
| 17 | Retention boundary | — | `PENDING` — no approved retention/tombstone policy |
| 18 | Forged HMAC | Drill `identity rejections`, PG receipt test | PASS |
| 19 | Invalid application/installation binding | Drill wrong-installation queue; PG test | PASS |
| 20 | Expired or revoked signing key | Drill expired envelope PASS; key rotation/revocation registry `PENDING` | PARTIAL |

This is **at-most-one committed SQL effect** for one immutable operation identity. It is not exactly-once message delivery and not atomicity across S3, HTTP, email or payment systems.

## Remaining gates

1. Retention/tombstone/legal-hold/backup policy and offboarding integration (Track C) before any receipt-bearing tenant deletion.
2. Signing-key rotation/revocation registry with installation-scoped key epochs.
3. Full API → Outbox → Worker concurrent authorization matrix (Track B) and real revocation ordering under shared pools.
4. Complete M02 milestone-end acceptance cycle and genuinely independent Agent 06 recertification of a frozen candidate SHA/tree.
5. All preserved governance gates: `PRODUCTION_NO_GO`, `RISK_ACCEPTANCE_NONE`, R26, F-012, R35, ADR-PLAT-001/002/003, R40, A1–A8, G0–G7, M03 D-01/D-02/D-03, migration 0061 unchanged, Policy A, P05/R1, P06/E2-A, D1=2517 ms, M=NOT DETERMINABLE.

**Decision:** the engineering slice is locally executed with honest evidence. M02 is **not** accepted; independent review is pending; no Epic is formally closed; no remote upload, CI run, merge or production action was performed.
