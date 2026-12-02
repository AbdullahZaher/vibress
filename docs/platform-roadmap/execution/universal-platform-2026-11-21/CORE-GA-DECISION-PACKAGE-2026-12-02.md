# Vibress — Core Framework (M00–M08) GA Decision Package & ASVS Assessment

**Date:** `2026-12-02`  
**Verified `main` Baseline:** `2697f328e2696fa17594cf9ed82785a7f9df32b9` (tree `9fa2a10979d64f3545f939757524bdaf8f6e3518`)  
**Local GA Readiness Branch:** `readiness/core-ga-certification` (unpushed, local verification only)  
**Posture:** `PRODUCTION_NO_GO` | `RISK_ACCEPTANCE_NONE` | `RELEASE_AUTHORIZATION_PENDING`  
**Scope:** Core Framework & Legacy CMS (`M00–M08`) evaluated independently of Visual Builder / AI (`M09–M10`, default-off) and Cloud / Marketplace (`M11–M12`).

---

## 1. Issue Dispositions (#241, #243, #239)

| Issue | Disposition | Summary of Evidence |
| --- | --- | --- |
| **#241** (`argon2` hash-encoding compatibility) | **REMEDIATED_LOCALLY** | Upgraded `packages/security/package.json` & `pnpm-lock.yaml` from `argon2@0.45.1` (deprecated for hash-encoding defect) to `argon2@0.45.2` + `node-addon-api@8.9.2`; preserved `ws: ^8.23.1`; added `packages/security/src/__tests__/argon2-phc-compatibility.test.ts` (canonical PHC parameters, valid/wrong/Unicode/boundary passwords, fail-closed malformed encodings). `@vibress/security` tests & `pnpm audit --prod --audit-level moderate` (`0` vulnerabilities) passed. |
| **#243** (Bundled JS dependencies in OCI SBOMs) | **REMEDIATED_LOCALLY** | Added build-time attribution (`VIBRESS_EMIT_BUNDLE_ATTRIBUTION=1`) in `scripts/build-production-bundles.mjs` (esbuild `metafile`), `scripts/lib/vite-attribution-plugin.mjs` (`admin`, `portal` Vite/Rollup chunks), and `scripts/lib/bundle-sbom.mjs` (Next.js `.nft.json` + lockfile SRI verification + output SHA-256 binding), wired into `scripts/generate-bundle-sbom.mjs` and `.github/workflows/container-distribution-validation.yml`. Verified on real outputs (`api`: 354 packages incl. `ws@8.23.1`, `fastify`, `argon2@0.45.2`; `worker`: 246; `admin`: 52 incl. `react`/`react-dom`; `portal`: 4; `web`: 13 incl. `next@15.5.29`, `react`) and `scripts/test-bundle-sbom.mjs` (4/4). |
| **#239** (Release trust & OCI distribution) | **CONSOLIDATED_LOCAL_ONLY** | Reconciled PR #240 (multi-arch OCI layout validation, SBOM binding, promotion plan) and PR #238 (detached Ed25519 authority, persistent revocation checkpoint, admission/preflight/verify scripts, `CONTAINER_RELEASE_TRUST_POLICY.md`) without activating GHCR publication or production signing keys. Fixed `scripts/verify-oci-candidate.py:30` symlink/root resolution (`root.resolve()`). |

---

## 2. M00–M08 Acceptance Matrix (Reconciled Ledger: `0/140` Formally Closed)

| Milestone | Epics | Current Ledger State | Core GA Status |
| --- | ---: | --- | --- |
| **M00** Foundations & Governance | 13 | 11 `TESTED_PENDING_REVIEW`, 2 `BLOCKED` (`M00-E02`, `M00-E11`) | Pending Owner topology/ADR (`DEC-01`) & operational/privacy escalation (`DEC-03`) |
| **M01** Kernel & Installation Isolation | 10 | 10 `TESTED_PENDING_REVIEW` | Engineering complete; external consumer proof (`scripts/verify-external-consumer.mjs`) passed; public npm blocked |
| **M02** Security, RLS & Least Privilege | 14 | 12 `TESTED_PENDING_REVIEW`, 2 `BLOCKED` (`M02-E10`, `M02-E12`) | `runtime-role.test.ts` (`10/10`) & `platform-role-atomic-provisioning.test.ts` (`8/8`) passed with `AG02_DISPOSABLE_PG_CONFIRMED=1`; permanent R26/R35 grant policy pending |
| **M03** Schema Engine & PG16 Operator | 11 | 8 `TESTED_PENDING_REVIEW`, 3 `IN_PROGRESS` (`M03-E06`, `M03-E09`, `M03-E10`) | 155 operator tests passed in PR #244 CI (`46855213766`); 4 physical PITR (`M03_PHYSICAL_COMPONENT=1`) & `D-01/D-02/D-03` (`F-012`, `0061` unchanged) pending |
| **M04** Generated API/Admin & Policies | 10 | 10 `TESTED_PENDING_REVIEW` | `M04-S01` pure contracts green; Batch 03 remains disabled (`DEC-11`) |
| **M05** Plugins & Tier-2 Sandbox | 11 | 11 `TESTED_PENDING_REVIEW` | Restricted Core engineering complete; public SDK ABI/npm (`M05-E08`) pending `DEC-10` |
| **M06** Actions, Outbox & Durable Workers | 10 | 10 `TESTED_PENDING_REVIEW` | Durable storage/outbox/worker recovery verified in PR #244 + `verify-recovery.sh` (RTO 20s) |
| **M07** SDK, CLI & Golden Apps | 11 | 9 `TESTED_PENDING_REVIEW`, 2 `IMPLEMENTED_PENDING_TESTS` (`M07-E09`, `M07-E11`) | `m07-external-crm-e2e.test.ts` & `native-admin-independent-packaged-consumer.test.ts` (`10/10`) passed; public npm (`M07-E09`) & external developer trials (`M07-E11`) pending |
| **M08** Production Readiness & GA | 12 | 8 `TESTED_PENDING_REVIEW`, 4 `IMPLEMENTED_PENDING_TESTS` (`M08-E01/07/08/09`) | External security audit (`M08-E01`), support/scope policy (`M08-E09`), real OCI signing (`M08-E05`), and Owner GO/NO-GO (`M08-E07/08`) pending |

---

## 3. Standards (`A1–A8`), Gates (`G0–G7`), and Decisions (`DEC-01–11`)

- **Standards `A1–A8`:**
  - `A1` (Architecture): Core kernel/strangler boundaries & clean-tree/inventory (`0` boundary violations) verified; `DEC-01` scoped topology approval pending.
  - `A2` (Versioning / R40): Private-only packages (`71/71` private, `0` public); public npm publication blocked pending `DEC-10`.
  - `A3` (Security / OWASP ASVS): Internal AI ASVS review completed (see Section 4); external third-party pentest/audit pending (`M08-E01`).
  - `A4` (Supply Chain): `argon2@0.45.2` + `ws@^8.23.1` (`0` prod audit vulns), Trivy (`0` HIGH/CRITICAL), bundled JS SBOM attribution implemented (#243); live GHCR signing/provenance attestation pending (#239).
  - `A5` (Reliability / SLO): Physical DR (`verify-recovery.sh` RTO 20s) & HTTP load/soak (`0%` error rate) verified on Core stage; production-shaped multi-node SLO/alerting & backup erasure (`NOT_CLAIMED`) pending.
  - `A6` (CMS / Studio Compatibility): Legacy CMS & Studio E2E green (`CI/e2e`, `CI/platform-reference-e2e`); live legacy media cutover (`#148`) remains operator-gated (`VIBRESS_STORAGE_LEGACY_FALLBACK` preserved).
  - `A7` (Operational & Privacy Ownership): Accountable human on-call, privacy officer, and support SLAs pending (`M00-E11`, `M08-E09`, `M08-E10`).
  - `A8` (Final Evidence): Canonical ledger reconciled (`0` traceability errors); formal Epic closure and production GO withheld (`PRODUCTION_NO_GO`).
- **Gates `G0–G7`:** All gates remain `PENDING_OWNER_AND_EXTERNAL_GATES` for `PRODUCTION` (`G7_INDEPENDENT_GA` cannot approve production without `A1–A8`, `DEC-01–11`, external audit, and owner sign-off).
- **Decisions `DEC-01–11`:** `DEC-07/D-03` (`0061` unchanged), `DEC-10` (no public npm/GHCR), and `DEC-11` (Visual Builder default-off, M04 Batch 03, DELTA-08, P07-RC-C disabled) remain enforced.

---

## 4. Evidence-Based OWASP ASVS Security Assessment (Internal AI Review Only)

> **Governance Notice:** Under `AI_NATIVE_EVIDENCE_BASED_GOVERNANCE_V1`, this internal assessment provides technical evidence only and **is not** a third-party penetration test, SOC/ISO certification, or risk acceptance.

- **V2 Authentication:** `argon2@0.45.2` Argon2id (`MIN_PASSWORD_LENGTH=12`, `MAX_PASSWORD_LENGTH=128`), fail-closed `verifyPassword()`, constant-time dummy verification (`dummyVerifyPassword()`), and PHC compatibility tests verified.
- **V3 Session & V4 Access Control:** PostgreSQL RLS (`11` forced-RLS tables, `13` policies, `2` restrictive policies), `0` public grants, `10` `SECURITY DEFINER` / `9` `search_path`-hardened functions verified by `verify:pg-security-inventory` and `runtime-role.test.ts` (`10/10`) + `platform-role-atomic-provisioning.test.ts` (`8/8`).
- **V5/V12 File & Object Storage:** Staged upload verification (`verifyObject`, `publishVerifiedUpload`, `deleteIfMatch`, fail-closed `rejectStaged()` without unconditional delete) verified across `24/24` storage/media security tests.
- **V14 Configuration & Supply Chain:** `pnpm audit --prod --audit-level moderate` clean; `verify:explicit-any` (`193 <= 220`); Alpine `libcrypto3>=3.5.9-r2` / `libssl3>=3.5.9-r2` enforced across Dockerfiles.
- **Repository Protection Gap:** `vibress/vibress` `main` currently has **no branch protection (`404`)**, **0 rulesets**, and **0 environments**; remediation policy documented in [`REPOSITORY_PROTECTION_POLICY.md`](file:///Users/abdullahzaher/vibress-readiness/docs/deployment/REPOSITORY_PROTECTION_POLICY.md) pending Owner execution.

---

## 5. Supported Scope, Operational Limitations & Owner Decisions Required

- **Supported Core Scope (if authorized after external/owner gates):** Core CMS, Platform Kernel, Schema Engine bounded `ADD_FIELD` (`CREATE_RESOURCE` / `CONTRACT` / `DELTA-08` / `P07-RC-C` disabled), M04 generated CRUD (Batch 03 disabled), M05/M06 durable plugins & BullMQ workers.
- **Explicitly Excluded / Disabled:** Visual Builder (`M09`), AI Agents (`M10`), Cloud Control Plane (`M11`), Marketplace (`M12`), backup erasure (`NOT_CLAIMED`), public npm SDK (`private: true`).
- **Owner Decisions Required Before Any Release Authorization:**
  1. **Repo & Registry Protections:** Enable `main` branch ruleset, `v*` tag protection, `release-promotion` / `production` environments (`REPOSITORY_PROTECTION_POLICY.md`), and GHCR package ownership/writers.
  2. **Release Trust Mechanism (`#239` D3):** Choose detached dual-Ed25519 authority vs protected CI/environment cosign approval, and provision production signing/KMS keys.
  3. **Architecture & Privilege Policy (`DEC-01`, `DEC-04/05`, `F-012`):** Approve Core deployment topology and permanent R26/R35 PostgreSQL grant posture.
  4. **External Gates & Commercial Ownership (`M07-E11`, `M08-E01`, `M08-E09`, `#148`):** Authorize external security audit, external developer trials, support/SLA/privacy ownership, and (when ready) legacy media cutover (`VIBRESS_STORAGE_LEGACY_FALLBACK=0`), public npm (`DEC-10`), and `G7` release authorization.
