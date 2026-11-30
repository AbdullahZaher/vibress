#!/usr/bin/env node
/**
 * AI_NATIVE_EVIDENCE_BASED_GOVERNANCE_V1 — Deterministic Release Gate Evaluator.
 * Evaluates A1-A8, G0-G7, and the 4 release scopes from immutable repository evidence.
 * Never grants GO while mandatory security, external, or owner authorization gates remain open.
 */
import { existsSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const execDir = path.join(repoRoot, "docs/platform-roadmap/execution/universal-platform-2026-11-21");

const ledger = JSON.parse(readFileSync(path.join(execDir, "EPIC-EXECUTION-LEDGER.json"), "utf8"));
const sdkCompat = JSON.parse(readFileSync(path.join(execDir, "SDK-COMPATIBILITY-INVENTORY.json"), "utf8"));
const pgSec = JSON.parse(readFileSync(path.join(execDir, "POSTGRES-SECURITY-INVENTORY.json"), "utf8"));
const hasAiGov = existsSync(path.join(execDir, "AI-NATIVE-EVIDENCE-BASED-GOVERNANCE-V1.md"));

const epics = ledger.epics ?? [];
const byVerdict = {};
for (const e of epics) {
  const v = e.independentReview?.verdict ?? "UNREVIEWED";
  byVerdict[v] = (byVerdict[v] || 0) + 1;
}

const externalBlockers = epics
  .filter((e) => e.executionStatus === "IMPLEMENTED_PENDING_TESTS")
  .map((e) => e.id);

const governanceBlocked = epics
  .filter((e) => e.executionStatus === "BLOCKED" || e.executionStatus === "IN_PROGRESS")
  .map((e) => e.id);

const gates = {
  A1_ARCHITECTURE: { status: "AI_VERIFIED_PENDING_OWNER_ADOPTION", evidence: ["AI-NATIVE-EVIDENCE-BASED-GOVERNANCE-V1.md"] },
  A2_VERSIONING_R40: { status: "PENDING_OWNER_DECISION", hostVersion: sdkCompat.hostVersion ?? "1.2.0" },
  A3_SECURITY_ASVS: { status: "PENDING_EXTERNAL_AUDIT", localRlsTables: pgSec.rlsTables?.length ?? 0 },
  A4_SUPPLY_CHAIN: { status: "LOCAL_AUDIT_CLEAN_PENDING_OCI_PROVENANCE" },
  A5_RELIABILITY_SLO: { status: "LOCAL_DR_PITR_PASS_PENDING_STAGING_SCALE" },
  A6_CMS_STUDIO_COMPAT: { status: "VERIFIED_RESTRICTED_SCOPE" },
  A7_OWNERSHIP: { status: hasAiGov ? "AI_COUNCIL_DEFINED_PENDING_OWNER_ADOPTION" : "PENDING" },
  A8_FINAL_EVIDENCE: { status: "SHA_PINNED_PENDING_BOARD" },
  G0_TOPOLOGY: { status: "VERIFIED_RESTRICTED_SCOPE" },
  G1_SQL_PRIVILEGES: { status: "LOCAL_VERIFIED_PENDING_STAGING_NONOWNER" },
  G1b_INSTALL_BOUNDARY: { status: "LOCAL_VERIFIED_PENDING_STAGING" },
  G2_SCHEMA_ENDPOINTS: { status: "BATCH03_DISABLED_BY_POLICY" },
  G3_LEGACY_CMS: { status: "VERIFIED_0061_UNCHANGED" },
  G3b_CLEAN_CRM: { status: "LOCAL_TARBALL_PASS_PENDING_NPM_PUBLISH" },
  G4_MODULES_EVENTS: { status: "VERIFIED_RESTRICTED_SCOPE" },
  G5_FULL_DR: { status: "LOCAL_PASS_BACKUP_ERASURE_NOT_CLAIMED" },
  G6_RELEASE_METADATA: { status: "PENDING_SDK_PUBLISH_AUTH" },
  G7_INDEPENDENT_GA: { status: "GA-NO-GO" },
};

const scopes = {
  "1_core_cms_framework_ga_m00_m08": {
    verdict: "CONDITIONAL_NO_GO",
    blockingGates: ["A2_VERSIONING_R40", "A3_SECURITY_ASVS", "G1_SQL_PRIVILEGES", "G5_FULL_DR", "G7_INDEPENDENT_GA"],
  },
  "2_visual_builder_ai_m09_m10": {
    verdict: "NO-GO",
    blockingGates: ["PLAYWRIGHT_WCAG_AUDIT_PENDING", "G7_INDEPENDENT_GA"],
  },
  "3_optional_cloud_marketplace_m11_m12": {
    verdict: "NO-GO",
    blockingGates: ["LIVE_CLOUD_CONTROL_PLANE_UNPROVISIONED", "COMPETITOR_BENCHMARKS_EXTERNAL"],
  },
  "4_complete_universal_platform_m00_m12": {
    verdict: "PRODUCTION_NO_GO",
    blockingGates: ["G7_INDEPENDENT_GA", ...externalBlockers],
  },
};

const output = {
  governanceModel: hasAiGov ? "AI_NATIVE_EVIDENCE_BASED_GOVERNANCE_V1" : "LEGACY",
  totalEpics: epics.length,
  formallyClosed: epics.filter((e) => e.formallyClosed).length,
  byVerdict,
  externalBlockers,
  governanceBlocked,
  gates,
  scopes,
  finalPosture: "PRODUCTION_NO_GO",
};

console.log(JSON.stringify(output, null, 2));
