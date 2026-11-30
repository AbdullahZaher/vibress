# Governance Decision Packages — Vibress Universal Platform

**Candidate:** `integration/wave1-wave2-20261130`
**Posture:** `PRODUCTION_NO_GO` | `RISK_ACCEPTANCE_NONE` | `RELEASE_AUTHORIZATION_PENDING`

This document records the exact unresolved human governance decisions required before formal Epic closure, remote merge, package publication, or production deployment. No human approval is simulated or assumed.

---

## 1. Blocked & Governance-Gated Epics

### M00-E02 — Architecture ADRs (`BLOCKED_GOVERNANCE`)
- **Required Authorization:** Formal sign-off on `ADR-PLAT-001`, `ADR-PLAT-002`, and `ADR-PLAT-003` (including `R40` Host `1.2.0` vs Compose `VIBRESS_VERSION` fallback).
- **Responsible Authority:** Project Owner + Principal Architect (A01).
- **Alternatives:** (A) Ratify current ADR-PLAT-001/002/003 and Host `1.2.0` SemVer baseline (**Recommended**); (B) Reset version alignment to `v1.0.0` (breaks existing 1.2.0 artifacts).
- **Security & Compatibility Implications:** Prevents version-skew ambiguity across SDK, CLI, and Docker Compose deployments.
- **Evidence:** [M00-E02-ADR-DECISION-PACKAGES.md](file:///Users/abdullahzaher/vibress-integration/docs/platform-roadmap/execution/universal-platform-2026-11-21/M00-E02-ADR-DECISION-PACKAGES.md), `pnpm verify:sdk-compatibility` (`failedChecks: []`).
- **Consequences:** Approval unblocks `M00-E02` and `R40`; rejection requires re-versioning all workspace manifests.

### M00-E11 — Operational / Privacy Ownership (`BLOCKED_GOVERNANCE`)
- **Required Authorization:** Named human owners for Operations, Privacy/GDPR, Security Incident Response, and Organizational IdP administration (`A1–A8`, `G0–G7`).
- **Responsible Authority:** Project Owner / Executive Sponsor.
- **Alternatives:** (A) Assign named owners to the ownership register (**Recommended**); (B) Defer general multi-tenant hosting and restrict to single-installation self-hosting.
- **Evidence:** [OWNERSHIP-ASSIGNMENT-REQUEST.md](file:///Users/abdullahzaher/vibress-integration/docs/platform-roadmap/execution/OWNERSHIP-ASSIGNMENT-REQUEST.md), [W1-T07-IDENTITY-PROVIDER-REQUEST.md](file:///Users/abdullahzaher/vibress-integration/docs/platform-roadmap/execution/W1-T07-IDENTITY-PROVIDER-REQUEST.md).
- **Post-Approval Work:** Provision production organizational IdP and on-call runbooks.

### M02-E10 — Plugin Provisioning Grant Migration (`BLOCKED_GOVERNANCE` / `R26`)
- **Required Authorization:** DBA + Security Owner approval of Scope A/B `EXECUTE` and plugin role `GRANT` revocations/scoped grants (`R26`).
- **Responsible Authority:** Database Owner + Security Lead (A02/A03).
- **Alternatives:** (A) Apply least-privilege Scope A/B grant packet in staging first (**Recommended**); (B) Retain restricted provisioning-only grants.
- **Security Implications:** Ensures plugin runtime roles cannot escalate privileges or bypass RLS.
- **Evidence:** [R26-SCOPE-A-B-EXACT-AUTHORIZATION-PACKET.md](file:///Users/abdullahzaher/vibress-integration/docs/platform-roadmap/execution/R26-SCOPE-A-B-EXACT-AUTHORIZATION-PACKET.md), `pnpm verify:pg-security-inventory` (64 migrations, 8 `FORCE RLS`, 9 RLS policies).

### M02-E12 — Function ACL / SECURITY DEFINER (`BLOCKED_GOVERNANCE` / `R26` / `R35`)
- **Required Authorization:** Explicit sign-off on `SECURITY DEFINER` function `search_path` and `REVOKE ALL FROM PUBLIC` posture (`R26` / `R35`).
- **Responsible Authority:** Database Owner + AppSec Lead.
- **Evidence:** [R35-INTEGRATED-APPSEC-VERIFICATION.md](file:///Users/abdullahzaher/vibress-integration/docs/platform-roadmap/execution/R35-INTEGRATED-APPSEC-VERIFICATION.md), `0061_legacy_cms_publication_identity.sql` (unchanged).

### M03-E06 & M03-E09 — Schema Evolution & Drift/Recovery (`PARTIAL_BLOCKED_D02`)
- **Required Authorization:** Operator & Owner approval of `D-02` Backfill PITR authority, recovery epoch, and `D1 = 2517 ms` budget (`M = NOT DETERMINABLE` until production topology is fixed).
- **Responsible Authority:** Project Owner + DBA + SRE.
- **Alternatives:** (A) Approve `D-02` operator recovery authority using external signed anchor (**Recommended**); (B) Keep schema backfill disabled in production.
- **Evidence:** `VIBRESS_DRILL_CONFIRM=1 pnpm verify:m03-d02-pitr` (**9/9 PASS**, 5 archived WAL files) and Linux `procfs`/`SIGKILL` suite (**21/21 PASS** in `node:24-bookworm-slim`).

### M03-E10 — Topology-Aware Identity / CMS (`PARTIAL_GOVERNANCE_D03` / `F-012`)
- **Required Authorization:** Approval of `D-03` trusted-owner `UPDATE`/`TRUNCATE` governance and `F-012` single-installation vs multi-tenant CMS topology.
- **Responsible Authority:** Project Owner + Security Lead.
- **Preserved Guardrails:** `0061_legacy_cms_publication_identity.sql` is **unchanged**; `F-012` refuses shared multi-tenant CMS onboarding; `DELTA-08` and `P07-RC-C` remain disabled.

---

## 2. Preserved Runtime & Release Restrictions
- **`M04 Batch 03 Runtime`:** Remains `"DISABLED"` (HTTP `503 RUNTIME_DISABLED`) unless explicitly authorized.
- **`backupErasureClaim`:** Strictly `"NOT_CLAIMED"` across contracts, orchestrator, and SQL `CHECK` constraints.
- **Package Publication:** Blocked (`private: true` on all 71 packages) pending `A2`/`G6` owner authorization.
