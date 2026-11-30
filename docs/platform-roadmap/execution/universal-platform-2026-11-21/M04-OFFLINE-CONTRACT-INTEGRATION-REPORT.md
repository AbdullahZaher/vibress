# M04 — Offline API/Admin Contract Integration Report

**Status:** `LOCALLY_EXECUTED_BOUNDED` — runtime `DISABLED`, enforcement `NOT_IMPLEMENTED`
**Production:** `PRODUCTION_NO_GO`
**Risk acceptance:** `RISK_ACCEPTANCE_NONE`
**Independent review:** `INDEPENDENT_REVIEW_PENDING`
**Author:** Agent 01 (implementer). No independent certification or CI attribution is claimed.

## Candidate

| Item | Value |
|---|---|
| Worktree | `/Users/abdullahzaher/vibress-m04` |
| Branch | `experiment/m04-api-admin-generation-20261130` |
| Base | `8651f27d` (M03 local line) |
| Integrated M04 contracts | `cf5d106a` (merge of `origin/feat/wave2-m04-s01-pure-crud-contracts-20261118` at `7e6cfdb7`) |
| Integrated external consumer | `79c8dd28` (merge of `origin/experiment/m04-external-clean-consumer-20261118` at `5a772368`) |
| Verification/fix candidate | `2d61bacc` / tree `6965ce138f3fa4f92e5ecb6e7558989f3666cf8d` |

The integrated commits were previously authored on separate M04 experiment branches. They are reused locally, not rebuilt. Their original CI workflows are present but **were not executed** in this cycle and are not cited as evidence.

## What the accepted implementation provides

- `packages/schema-engine/src/crud-contracts.ts`: deterministic offline compilation of five bounded operations (`list`, `get`, `create`, `update`, `delete`) plus declared custom actions from an exact canonical schema manifest and explicit field exposure.
- Strict input/output validation, optimistic concurrency requirement, bounded pagination, payload/size limits, hidden-field exclusion, row/field authorization metadata, and a binding identity digest.
- OpenAPI 3.1 document generation validated by an independent Python `jsonschema` validator.
- Generated TypeScript declarations and a mock-only consumer adapter with exact binding-identity checks.
- Admin metadata and a sanitized mock renderer for contract tests — **not** a host-rendered Admin runtime.
- Every compiled contract is `runtime: "DISABLED"`, and authorization enforcement is declared `REQUIRED_NOT_IMPLEMENTED`; `assertRuntimeAvailable()` throws `RUNTIME_UNAVAILABLE`.

## Integration defect found and corrected

M03 extended `FieldDefinition` with `integer`, `date`, `decimal`, `money`, `json`, `media`, `localized` and `studio` kinds after M04-S01 was authored. The CRUD compiler's field switch was no longer exhaustive, so an exposed extended field produced a malformed schema and a `TypeError` instead of a contract error. The compiler now rejects every unsupported kind with `INVALID_CONTRACT` (fail closed). A regression test was observed failing with the original `TypeError` and passing after the fix.

## Local verification

| Check | Command | Result |
|---|---|---|
| Schema-engine unit/contract tests | `pnpm --filter @vibress/schema-engine test` | **126/126 passed** (12 files) |
| M04 consumer/OpenAPI tests | `pnpm --filter @vibress/m04-consumer-tests test` | **21/21 passed** (2 files) |
| Schema-engine typecheck | `pnpm --filter @vibress/schema-engine typecheck` | exit 0 |
| M04 consumer typecheck | `pnpm --filter @vibress/m04-consumer-tests typecheck` | exit 0 |
| Schema-engine lint | `pnpm --filter @vibress/schema-engine lint` | exit 0 |
| M04 consumer lint | `pnpm --filter @vibress/m04-consumer-tests lint` | exit 0 |
| Architecture boundaries | `vitest run tests/architecture/platform-boundaries.test.ts` | **9/9 passed** |
| External clean consumer | `tests/fixtures/m04-external-consumer.sh` | **PASS** — local tarballs only, strict TS, independent OpenAPI validator (`documents=2`, `invalid_controls=6`) |

The architecture and external-consumer runs used disposable local PostgreSQL 16 (`vibress_m04_arch` on `127.0.0.1:55433`) and locally packed artifacts only. No registry publish and no remote CI run occurred.

## Follow-on: CRM-critical field kinds (integration candidate)

On the integrated Wave 1/2 candidate, the offline compiler now supports four
additional M03 field kinds with exact wire semantics:

| Kind | Wire contract | Validation |
|---|---|---|
| `integer` | JSON integer within the safe-integer range | safe integer, bounds |
| `date` | string, `format: date`, `YYYY-MM-DD` | real calendar date, leap years, year ≥ 0001 |
| `decimal` | exact decimal string bounded by `precision`/`scale` | no exponent, no float, no excess digits |
| `money` | object `{ amount: exact decimal string, currency: ^[A-Z]{3}$ }` | exact amount plus explicit currency, no extra keys |

`json`, `media`, `localized` and `studio` remain fail-closed with
`INVALID_CONTRACT`; they need a bounded JSON value schema and structural
limits before they can be exposed.

Executed on the integration candidate `4a5dc184` / tree `772c50bc`:

| Check | Result |
|---|---|
| Schema-engine suite | **127/127 passed** (12 files) |
| M04 consumer/OpenAPI suite | **22/22 passed** (2 files), 34-case internal/independent corpus |
| Architecture boundaries | **9/9 passed** |
| Schema-engine + consumer typecheck/lint | exit 0 |
| External clean consumer | **PASS** — `documents=2`, `invalid_controls=6` |

The external consumer fixture now includes all four kinds, so the independently
validated OpenAPI document and generated TypeScript declarations cover them.

## Epic mapping (honest partial scope)

| Epic | What exists | What does not exist | Status |
|---|---|---|---|
| M04-E01 CRUD operations compiler | Five bounded operations, validation, optimistic concurrency, pagination limits; integer/date/decimal/money wire kinds | Runtime executor, real filters/sort/export; JSON/media/localized/studio kinds remain fail-closed | TESTED_PENDING_REVIEW (partial) |
| M04-E02 REST/OpenAPI generator | Offline OpenAPI 3.1 documents validated independently | HTTP routes, authenticated exposure, runtime errors | IN_PROGRESS |
| M04-E03 Typed application SDK | Generated declarations and mock adapter in a clean external consumer | Real transport SDK, scopes, live error model | IN_PROGRESS |
| M04-E04 Host-rendered Admin UI | Admin metadata and sanitized mock renderer | Host-rendered forms/list/detail/relations | IN_PROGRESS |
| M04-E09 Resource cost/exposure budget | Contract-level limits, private-field exclusion, no count/filter/export | Runtime enforcement and observability | IN_PROGRESS (partial) |
| M04-E05/E06/E07/E08/E10 | — | Authorization binding runtime, extensions, rate limits, negative runtime conformance, custom endpoints | NOT_STARTED |

## Boundaries preserved

- No runtime activation, no M04 Batch 03 activation, no route registration, no production GRANT, no deployment and no remote CI.
- No D-01/D-02/D-03 decision, no migration change (0061 untouched), no destructive `CONTRACT`, no DELTA-08/P07-RC-C activation.
- No exactly-once claim, no cross-system atomicity claim, no independent review, no owner authorization.
- M04 remains formally open; all 140 epics remain unclosed.

**Decision:** M04 has a verified offline contract foundation. It is not a working REST/Admin/SDK runtime and does not change `PRODUCTION_NO_GO`.
