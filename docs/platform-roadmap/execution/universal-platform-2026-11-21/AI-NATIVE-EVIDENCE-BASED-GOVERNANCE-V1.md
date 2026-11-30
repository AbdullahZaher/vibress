# AI_NATIVE_EVIDENCE_BASED_GOVERNANCE_V1 — Governance Amendment

**Document ID:** `GOV-AMEND-2026-11-30-V1`  
**Status:** `ADOPTED_BY_PROJECT_OWNER (2026-11-30)`  
**Authorizing Authority:** Project Owner (explicit adoption recorded 2026-11-30)  
**Baseline:** `0c58ebb6616d92162f7625e0b64eac86e8d6e4cb` (PR #219) · `1bad410eeaadca1d4c0ae1bcad365ae4f66f0c2d` (`AGENTS.md`)  
**Scope:** Replaces discretionary internal human-specialist signature gates with specialized AI engineering assessments, independent Agent 06 verification, and deterministic automated evidence—while preserving Project Owner reserved authority and genuine external/legal/regulatory requirements.

---

## 1. AI-Native Engineering Council (Agents 01–12)

| Agent | Role & Scope | Independent Authority & Constraint |
|---|---|---|
| **Agent 01** | Principal Architect & Engineering Director | Program coordination, integration, architecture boundaries |
| **Agent 02** | PostgreSQL & Database Engineering | Schema, migrations, RLS, non-owner roles, `R26`, `R35`, `M03 D-02/D-03` |
| **Agent 03** | Application Security & Threat Modeling | Threat models, ASVS controls, secret isolation, negative security tests |
| **Agent 04** | Reliability, Infrastructure & DR | Docker, PG16 PITR, S3/Redis/BullMQ recovery, SLOs |
| **Agent 05** | Identity, Authentication & Authorization | OIDC/JWKS, tenant/app isolation, `M03 D-01` fence, revocation |
| **Agent 06** | **Independent Certification Auditor** | **Strictly read-only & independent**; never implements or approves own remediation |
| **Agent 07** | Backend, API & Distributed Systems | Fastify APIs, outbox/inbox, worker idempotency |
| **Agent 08** | Frontend, UX, Accessibility & i18n | Admin/Web UI, Visual Builder, Arabic/RTL, WCAG 2.2 AA, IME |
| **Agent 09** | SDK, Plugins, DX & Compatibility | `@vibress/plugin-sdk`, ABI stability, packed external consumers |
| **Agent 10** | Release Engineering & Supply Chain | Packaging, SBOM, `pnpm audit`, CI/CD, SemVer (`R40`) |
| **Agent 11** | Performance, Scalability & QA | Load/concurrency benchmarks, fault injection, E2E suites |
| **Agent 12** | AI Platform, MCP, Ecosystem & Integration | MCP server, OS/process sandbox, eval harness, Marketplace |

*Limitation Note:* Where separate isolated agent execution is unavailable for a sub-review, that limitation is explicitly recorded; simulated role-play is never presented as independent review. Agent 06 runs as a separate subagent (`78825d17-2d82-4d1d-80cb-ebe385eea66b`) inspecting source, tests, and evidence independently.

---

## 2. Authority Mapping: Internal Human Signatures Replaced vs. Preserved

### Replaced (Internal Discretionary Specialist Signatures → AI Council + Deterministic Tests + Agent 06)
- `DEC-01` (`ADR-PLAT-001/002/003`, `A1`): Verified via `m00-boundary-contract.test.ts` + Agent 06 audit.
- `DEC-04` (`R26` least-privilege PG grants & `FUNCTION EXECUTE` allowlist): Verified via real non-owner PG16 SQL denial tests (`platform-function-privileges.test.ts`, `platform-r26-revocation.test.ts`) + Agent 02/03/06 review.
- `DEC-05` (`R35` `security_invoker = true` & view surface): Verified via `platform-view-surface.test.ts` + `0064` `FORCE RLS` + Agent 02/06 review.
- `DEC-06` (`F-012` legacy CMS / `pub_default` / `0061` immutable): Verified via `c01-legacy-cms-publication-identity.test.ts` & `runtime-multi-publication-isolation.test.ts`.
- `DEC-07` (`M03 D-01/D-02/D-03` technical readiness): Verified via `verify:m03-d02-pitr` (`9/9`), `platform-schema-migration-operator.test.ts`, `platform-schema-migration-fault-injection.test.ts`, and Agent 06 review.
- `DEC-03` (Internal operational roles): Assigned to AI Operational Roles (`Agents 02–05, 07–12`) + Project Owner escalation accountability (zero fabricated human personnel).

### Preserved (Reserved Project Owner Authority & External Dependencies)
- **Project Owner Reserved Operations:** Final adoption of this amendment, merge into `main`, production release (`G7`), production deployment, public npm/OCI publication (`DEC-10`), external spending, destructive operations, high-risk security exceptions, and activation of `M04 Batch 03 Runtime` (`DEC-11`).
- **Genuine External Dependencies:** External human developer adoption trials (`M07-E11`), external third-party ASVS security audit (`M08-E01`), public OSS community launch (`M12-E06`), and live external competitor benchmarks (`M12-E07`, `M12-E09`).

---

## 3. Historical Preservation Guarantee
All prior historical reports, PR #204/#205/#207/#213 evidence branches, `PRODUCTION_NO_GO` records, and unresolved risk registers remain preserved verbatim.
