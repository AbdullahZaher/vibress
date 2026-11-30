#!/usr/bin/env node
/** Evidence diagnostic; this script does not confer release authority. */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadRegistry, parseMilestoneDocs, parseWaveDocs, validateLedger } from "./platform/execution/epic-ledger.mjs";

const execDir = "docs/platform-roadmap/execution/universal-platform-2026-11-21";
// Links to existing Epic evidence, not substitute acceptance criteria. A gate
// still needs its own authoritative decision/verification record.
export const GATE_EPICS = Object.freeze({
  A1_ARCHITECTURE: ["M00-E02", "M00-E03", "M01-E07"],
  A2_VERSIONING_R40: ["M00-E08", "M05-E08", "M07-E09"],
  A3_SECURITY_ASVS: ["M02-E06", "M08-E01", "M08-E11"],
  A4_SUPPLY_CHAIN: ["M05-E04", "M08-E05"],
  A5_RELIABILITY_SLO: ["M08-E03", "M08-E04", "M08-E12"],
  A6_CMS_STUDIO_COMPAT: ["M01-E05", "M03-E10", "M07-E07", "M08-E02"],
  A7_OWNERSHIP: ["M00-E11", "M08-E10"],
  A8_FINAL_EVIDENCE: ["M00-E06", "M08-E07", "M08-E08"],
  G0_TOPOLOGY: ["M00-E02", "M01-E07", "M03-E10"],
  G1_SQL_PRIVILEGES: ["M02-E03", "M02-E04", "M02-E05", "M02-E08", "M02-E09", "M02-E10", "M02-E12", "M02-E13", "M08-E11"],
  G1b_INSTALL_BOUNDARY: ["M01-E10", "M02-E14"],
  G2_SCHEMA_ENDPOINTS: ["M03-E06", "M03-E08", "M03-E09", "M04-E05", "M04-E08", "M04-E10"],
  G3_LEGACY_CMS: ["M01-E05", "M03-E10", "M07-E07", "M08-E02"],
  G3b_CLEAN_CRM: ["M07-E04", "M07-E08", "M07-E09", "M07-E10"],
  G4_MODULES_EVENTS: ["M05-E05", "M05-E07", "M05-E09", "M06-E07", "M06-E09", "M06-E10"],
  G5_FULL_DR: ["M08-E04", "M08-E12"],
  G6_RELEASE_METADATA: ["M07-E09", "M08-E05", "M08-E06", "M08-E09"],
  G7_INDEPENDENT_GA: ["M08-E01", "M08-E07", "M08-E08", "M08-E09"],
});

export function inspectEpic(epic, evidence) {
  if (!epic) return { status: "MISSING_EPIC" };
  const review = epic.independentReview;
  const paths = epic.evidence?.sourcePaths ?? [];
  const missingPaths = paths.filter((p) => typeof p !== "string" || !evidence.sourceExists(p));
  const unresolved = epic.blockers ?? [];
  if (["BLOCKED", "IN_PROGRESS", "IMPLEMENTED_PENDING_TESTS"].includes(epic.executionStatus)) {
    return { status: "BLOCKED_OR_PENDING_TESTS", missingPaths, unresolved };
  }
  if (missingPaths.length || paths.length === 0 || !review?.reviewedSha || !evidence.reviewApplies(review.reviewedSha, paths)) {
    return { status: "MISSING_OR_STALE_EVIDENCE", missingPaths, unresolved };
  }
  if (epic.scope !== "FULL" || review.verdict !== "ACCEPT" || unresolved.length || !["INDEPENDENTLY_ACCEPTED", "FORMALLY_CLOSED"].includes(epic.executionStatus)) {
    return { status: "RESTRICTED_OR_CONDITIONAL", unresolved, missingPaths };
  }
  if (review.reviewedSha !== epic.implementation?.codeSha || !review.url || !epic.evidence?.testNames?.length || !epic.evidence?.ciRunUrls?.length) {
    return { status: "MISSING_OR_STALE_EVIDENCE", missingPaths, unresolved };
  }
  return { status: "EPIC_EVIDENCE_PRESENT_NOT_GATE_APPROVAL", missingPaths, unresolved };
}

export function evaluateEvidence({ epics, evidence, candidate, ledgerErrors = [], decisionRegisterCandidate = null, governanceRecorded = false }) {
  const byId = new Map(epics.map((epic) => [epic.id, epic]));
  const gates = Object.fromEntries(Object.entries(GATE_EPICS).map(([id, required]) => {
    const checks = required.map((epicId) => ({ epicId, ...inspectEpic(byId.get(epicId), evidence) }));
    const status = ledgerErrors.length || candidate.dirty ? "INVALID_OR_UNFROZEN_EVIDENCE" : checks.some((c) => c.status !== "EPIC_EVIDENCE_PRESENT_NOT_GATE_APPROVAL") ? "PENDING_EPIC_EVIDENCE" : "PENDING_AUTHORITATIVE_GATE_DECISION";
    return [id, { status, checks }];
  }));
  const byVerdict = {};
  for (const e of epics) {
    const v = e.independentReview?.verdict ?? "UNREVIEWED";
    byVerdict[v] = (byVerdict[v] ?? 0) + 1;
  }
  const pending = epics.filter((e) => e.executionStatus === "IMPLEMENTED_PENDING_TESTS").map((e) => e.id);
  const blocked = epics.filter((e) => ["BLOCKED", "IN_PROGRESS"].includes(e.executionStatus)).map((e) => e.id);
  const scopes = Object.fromEntries([
    ["1_core_cms_framework_ga_m00_m08", 0, 8],
    ["2_visual_builder_ai_m09_m10", 9, 10],
    ["3_optional_cloud_marketplace_m11_m12", 11, 12],
    ["4_complete_universal_platform_m00_m12", 0, 12],
  ].map(([id, start, end]) => {
    const required = epics.filter((e) => /^M\d{2}$/.test(e.milestone) && Number(e.milestone.slice(1)) >= start && Number(e.milestone.slice(1)) <= end);
    const requiredIds = new Set(required.map((e) => e.id));
    const blockingGates = Object.entries(GATE_EPICS).filter(([gate, ids]) => gate === "G7_INDEPENDENT_GA" || ids.some((epicId) => requiredIds.has(epicId))).map(([gate]) => gate);
    return [id, { verdict: id.startsWith("4_") ? "PRODUCTION_NO_GO" : id.startsWith("1_") ? "CONDITIONAL_NO_GO" : "NO-GO", blockingGates, pendingEpics: required.filter((e) => inspectEpic(e, evidence).status !== "EPIC_EVIDENCE_PRESENT_NOT_GATE_APPROVAL").map((e) => e.id), reason: "No candidate-bound authoritative release authorization is evaluated by this diagnostic." }];
  }));
  return {
    evaluationMode: "EVIDENCE_DIAGNOSTIC_NOT_RELEASE_AUTHORITY",
    candidate, ledgerErrors,
    governanceModel: governanceRecorded ? "AI_NATIVE_EVIDENCE_BASED_GOVERNANCE_V1" : "ADOPTION_NOT_RECORDED",
    governanceAdoptionRecorded: governanceRecorded,
    ownerDecisionRegister: { candidate: decisionRegisterCandidate, status: decisionRegisterCandidate === candidate.sha ? "CANDIDATE_MATCH_NOT_AUTHORIZATION" : "MISSING_OR_STALE_CANDIDATE" },
    totalEpics: epics.length, formallyClosed: epics.filter((e) => e.formallyClosed).length,
    byVerdict, externalBlockers: pending, governanceBlocked: blocked, gates, scopes,
    // Fail closed: the existing repository has no verified machine-readable gate
    // decision/owner authorization input. Never manufacture one from file existence.
    finalPosture: "PRODUCTION_NO_GO",
    authorizationStatus: "NOT_EVALUATED_MISSING_AUTHORITATIVE_GATE_RECORDS",
  };
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const candidate = { sha: git("rev-parse", "HEAD"), tree: git("rev-parse", "HEAD^{tree}"), dirty: Boolean(git("status", "--porcelain", "--untracked-files=all")) };
  const ledger = loadRegistry(root);
  if (!ledger) throw new Error("Missing canonical Epic ledger");
  const { errors } = validateLedger(ledger, parseWaveDocs(root), parseMilestoneDocs(root));
  const sourceExists = (p) => {
    if (typeof p !== "string" || path.isAbsolute(p) || p.split(/[\\/]/).includes("..")) return false;
    const full = path.resolve(root, p);
    try { return full.startsWith(root + path.sep) && existsSync(full) && statSync(full).isFile(); } catch { return false; }
  };
  const cache = new Map();
  const reviewApplies = (sha, paths) => {
    if (!/^[0-9a-f]{40}$/.test(sha) || !paths.every(sourceExists)) return false;
    const key = JSON.stringify([sha, paths]);
    if (!cache.has(key)) {
      try {
        git("merge-base", "--is-ancestor", sha, candidate.sha);
        // Matching listed source paths is only preliminary evidence applicability,
        // not proof that transitive dependencies or the full gate are unchanged.
        git("diff", "--quiet", sha, candidate.sha, "--", ...paths);
        cache.set(key, true);
      } catch { cache.set(key, false); }
    }
    return cache.get(key);
  };
  const readOptional = (name) => {
    const p = path.join(root, execDir, name);
    return existsSync(p) ? readFileSync(p, "utf8") : "";
  };
  const register = readOptional("FINAL-OWNER-DECISION-REGISTER.md");
  const governance = readOptional("AI-NATIVE-EVIDENCE-BASED-GOVERNANCE-V1.md");
  const result = evaluateEvidence({ epics: ledger.epics, evidence: { sourceExists, reviewApplies }, candidate,
    ledgerErrors: errors, decisionRegisterCandidate: register.match(/\*\*Candidate:\*\*[^\n]*@ `([0-9a-f]{40})`/)?.[1] ?? null,
    governanceRecorded: /^\*\*Status:\*\* `ADOPTED_BY_PROJECT_OWNER \(\d{4}-\d{2}-\d{2}\)`/m.test(governance),
  });
  console.log(JSON.stringify(result, null, 2));
  if (errors.length || (process.argv.includes("--require-go") && result.finalPosture !== "GO")) process.exitCode = 1;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
