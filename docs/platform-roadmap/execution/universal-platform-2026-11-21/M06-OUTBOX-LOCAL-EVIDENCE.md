# M06 — Transactional Outbox Local Evidence

**Status:** `LOCALLY_EXECUTED_BOUNDED` — outbox verified; durable inbox and runtime fault matrix remain open
**Production:** `PRODUCTION_NO_GO`
**Risk acceptance:** `RISK_ACCEPTANCE_NONE`
**Independent review:** `INDEPENDENT_REVIEW_PENDING`

## Candidate

- Worktree: `/Users/abdullahzaher/vibress-m04`
- Branch: `experiment/m04-api-admin-generation-20261130`
- Code candidate: `2d61baccaff98f77e37c6563b7576a3ae120e087` / tree `6965ce138f3fa4f92e5ecb6e7558989f3666cf8d`
- Disposable PostgreSQL 16.16 (`vibress-m04-pg16`, `127.0.0.1:5434`) and Redis 7.4.12 (`vibress-m02a-redis`, `127.0.0.1:56380`).

## Executed evidence

`tests/integration/outbox.test.ts` — **15/15 passed**, exit 0, against real PostgreSQL 16:

- outbox rows commit inside the business transaction and roll back with it;
- replayed producer event ids dedupe instead of duplicating or failing;
- rows written outside a transaction remain pending;
- active trace ids propagate into the envelope;
- pending rows are claimed once under contention using `SKIP LOCKED`;
- stale delivering claims are reclaimed;
- `availableAfter` backoff is honored;
- permanent failure after max attempts;
- typed envelope round-trip and rejection of unknown/malformed events;
- relay delivery marks rows published and preserves claim order;
- retry after backoff tolerates re-delivery;
- retention purge works.

## Not executed / not present

- `tests/integration/c03-m03-resource-outbox.test.ts` was attempted on a disposable PG16 fixture (port 5434) but the local run hung and was terminated; **zero assertions executed**, so it is not counted as evidence. The committed test and its 60-second hook timeout are unchanged.
- No durable inbox/consumer-dedup table exists in `packages/database`; consumer dedup in the executed suite is test-local. M06-E03's inbox requirement therefore remains unimplemented.
- No duplicate Stripe webhook, queue-loss, worker-crash or interrupted-workflow fault matrix was executed (M06-E07).
- No tenant-scoped BullMQ replay across independent installations was executed (M06-E10).

## Epic mapping

| Epic | Evidence | Remaining gap |
|---|---|---|
| M06-E03 Transactional outbox/inbox | 15/15 real-PG outbox tests | Durable inbox/dedupe, tenant-scoped consumer contract |
| M06-E09 Versioned envelopes / poison events | Envelope round-trip and malformed-event rejection tests | Poison-event quarantine and operator replay |
| M06-E04 Tenant-scoped jobs | M02 Track A/B bounded drills (separate candidate) | Unified outbox-to-worker tenant propagation proof |

## Boundaries

No migration was added or changed, no runtime activation occurred, no remote CI ran, and no exactly-once delivery is claimed. The outbox is at-least-once; consumers must be idempotent.
