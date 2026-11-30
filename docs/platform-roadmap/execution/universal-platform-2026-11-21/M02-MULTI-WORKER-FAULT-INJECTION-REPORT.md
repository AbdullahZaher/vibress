# M02 — Multi-Worker Fault Injection

**Status:** EXECUTED_LOCALLY for the atomic receipt candidate / `INDEPENDENT_REVIEW_PENDING`
**Production:** PRODUCTION_NO_GO
**Executed log:** `M02A-RECEIPT-FAULT-DRILL-LOG.txt` (SHA-256 `4ce78be4fc3d003fea58a3687274430ea6e9467088ac8c3808a8005a4c2a529d`, drill exit 0).
**Full mapping:** `M02A-ATOMIC-RECEIPT-EXECUTION-REPORT.md`.

The historical BullMQ 9/9 result used file-backed replay state and is not proof of multi-process idempotency. The drill below used disposable PostgreSQL 16.16, Redis 7.4.12, independent `tsx` worker child processes, a NONOWNER/NOBYPASSRLS runtime role, real BullMQ queues with installation-bound prefixes, and a TCP proxy that drops the connection after forwarding COMMIT.

## Execution matrix

| # | Scenario | Result |
|---|---|---|
| 1 | Two workers deliver same operation concurrently | PASS (two child PIDs, one committed effect) |
| 2 | Ten concurrent duplicates | PASS (10/10 jobs completed, effect=1 receipt=1) |
| 3 | Separate independent Worker processes | PASS (`spawn`ed processes, not threads) |
| 4 | Same nonce with changed payload digest | PASS (rejected, original effect unchanged) |
| 5 | Same nonce, different application | PASS (PG16 receipt suite) |
| 6 | Same nonce, different tenant | PASS (PG16 receipt suite) |
| 7 | Same nonce, different installation | PASS (effect=2 receipt=2 in distinct prefixed queues) |
| 8 | Crash before PostgreSQL COMMIT | PASS (exit 42, effect=0 receipt=0) |
| 9 | Crash after COMMIT | PASS (exit 43, effect=1 receipt=1) |
| 10 | Crash before BullMQ ack | PASS (stalled redelivery, effect stays 1) |
| 11 | Redis reconnect | PASS (`CLIENT KILL TYPE normal`, then completed) |
| 12 | PostgreSQL connection loss during COMMIT | PASS (TCP commit-drop, job failed, effect=receipt) |
| 13 | Unknown COMMIT reconciliation | PASS (same-envelope replay converges to one effect) |
| 14 | Delayed delivery after membership revocation | PASS (1.5 s delay, advisory-lock fence, effect=0) |
| 15 | Retry after process restart | PASS (stalled job recovered by second process) |
| 16 | Dead-letter replay after repair | PASS (`job.retry()` after authority restored) |
| 17 | Retention boundary | NOT EXECUTED — no approved retention/tombstone/legal-hold policy |
| 18 | Forged HMAC | PASS (no receipt, no effect) |
| 19 | Invalid application/installation binding | PASS (wrong-installation queue job failed) |
| 20 | Expired or revoked signing key | PARTIAL — expired envelope PASS; key rotation/revocation registry NOT IMPLEMENTED |

## Evidence recorded

Raw log contains: run id, UTC time, Node/pnpm/PostgreSQL/Redis versions, parent SHA, worktree delta/status digests, drill source digests, migration exit code, per-scenario worker PIDs and labels, exit codes, job states, effect/receipt counts, PASS/FAIL/PENDING lines, summary `15/15 executed assertions PASS; 2 NOT_EXECUTED`, and final log SHA-256.

**Decision:** Bounded local reliability evidence only. No exactly-once message-delivery claim, no external-effect atomicity claim, no independent certification, no formal M02 closure, and no production action.
