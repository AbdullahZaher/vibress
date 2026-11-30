// @vitest-environment node
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { evaluateEvidence, inspectEpic, ownerRequirements } from "../evaluate-release-gates.mjs";
import { COMPLETE_SCOPE, loadReleaseAuthority, RELEASE_SCOPES, REQUIRED_ARTIFACTS, verifyReleaseAuthority } from "../lib/release-authority.mjs";
import { loadRegistry, repoRootFromModule } from "../platform/execution/epic-ledger.mjs";

const candidate = { sha: "a".repeat(40), tree: "b".repeat(40), dirty: false };
const evidence = { sourceExists: () => true, reviewApplies: () => true };
const [core, visual, cloud] = Object.keys(RELEASE_SCOPES);
const epics = loadRegistry(repoRootFromModule()).epics.map((epic) => ({
  ...epic, scope: "FULL", executionStatus: "INDEPENDENTLY_ACCEPTED", formallyClosed: false, blockers: [],
  implementation: { codeSha: candidate.sha },
  evidence: { sourcePaths: ["fixture.ts"], testNames: ["fixture"], ciRunUrls: ["https://example.invalid/fixture-run"] },
  independentReview: { verdict: "ACCEPT", reviewedSha: candidate.sha, url: "https://example.invalid/fixture-review" },
}));

// Throwaway authority generated only inside tests. Never write it to the repository.
const keys = Array.from({ length: 3 }, () => generateKeyPairSync("ed25519"));
const pin = (id, pair) => ({ id, publicKey: pair.publicKey.export({ type: "spki", format: "pem" }) });
const trust = { owner: pin("test-owner", keys[0]), reviewer: pin("test-reviewer", keys[1]), builder: pin("test-builder", keys[2]) };
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const withCurrent = (scope, bundle) => ({ ...trust, current: { [scope]: sha(JSON.stringify(bundle)) } });
const blobs = Object.fromEntries([...REQUIRED_ARTIFACTS, "review report", "verification report", "other web", "profile", "other profile"].map((name) => [sha(name), name]));
function envelope(value, key, serialize = JSON.stringify) {
  const bytes = Buffer.from(serialize(value));
  return { payload: bytes.toString("base64"), signature: sign(null, Buffer.concat([Buffer.from("vibress:detached-release-authority:v1\0"), bytes]), key.privateKey).toString("base64") };
}
function make(scope = core, opts = {}) {
  const manifest = {
    version: 1, scope, source: { sha: candidate.sha, tree: candidate.tree },
    issuedAt: new Date(Date.now() - 60000).toISOString(), expiresAt: new Date(Date.now() + 60000).toISOString(),
    artifacts: Object.fromEntries(REQUIRED_ARTIFACTS.map((name) => [name, sha(name)])),
    evidence: { independentReview: sha("review report"), verificationReport: sha("verification report") }, configurationSha256: sha("profile"), ...opts.manifest,
  };
  const manifestSha256 = sha(JSON.stringify(manifest));
  const records = Object.entries(ownerRequirements(scope)).map(([id, outcome]) => ({ id, outcome }));
  return {
    manifest,
    owner: envelope({ kind: "PROJECT_OWNER", signer: trust.owner.id, manifestSha256, records: opts.records?.(records) ?? records }, opts.ownerKey ?? keys[0], opts.ownerSerializer),
    reviewer: envelope({ kind: "AGENT_06", signer: trust.reviewer.id, manifestSha256, verdict: opts.verdict ?? "ACCEPT", session: "test-session", reportSha256: manifest.evidence.independentReview }, keys[1]),
    build: envelope({ kind: "RELEASE_BUILD", signer: trust.builder.id, manifestSha256, run: "test-build-run", result: opts.buildResult ?? "VERIFIED" }, opts.buildKey ?? keys[2]),
  };
}
function verified(scope, bundle = make(scope), overrides) {
  return verifyReleaseAuthority({ bundle, trust: withCurrent(scope, bundle), scope, candidate, allowedOwnerRecords: ownerRequirements(scope), verifyBlob: (hash) => Object.hasOwn(blobs, hash), ...overrides });
}
const evaluate = (overrides = {}) => evaluateEvidence({ epics, candidate, evidence, governanceRecorded: true, ...overrides });

const ready = "EPIC_EVIDENCE_PRESENT_NOT_GATE_APPROVAL";
describe("Scoped release evidence", () => {
  it("retains the distinction between Epic implementation, acceptance and authorization", () => {
    const epic = epics[0];
    expect(inspectEpic(epic, evidence).status).toBe(ready);
    expect(inspectEpic({ ...epic, scope: "RESTRICTED" }, evidence).status).toBe("RESTRICTED_OR_CONDITIONAL");
    expect(inspectEpic(epic, { ...evidence, reviewApplies: () => false }).status).toBe("MISSING_OR_STALE_EVIDENCE");
    expect(inspectEpic(epic, { ...evidence, sourceExists: () => false }).status).toBe("MISSING_OR_STALE_EVIDENCE");
    const result = evaluate({ selectedScope: core, decisionRegisterCandidate: "c".repeat(40) });
    expect(result.ownerDecisionRegister.status).toBe("MISSING_OR_STALE_CANDIDATE");
    expect(result.authorizationStages.technicalAcceptance.status).toBe("ACCEPTED");
    expect(result.authorizationStages.formalEpicClosure.status).toBe("PENDING");
    expect(result.finalPosture).toBe("PRODUCTION_NO_GO");
  });

  it("accepts a fully evidenced signed Core scope without authorizing unrelated optional products", () => {
    const authorityRecords = { [core]: verified(core) };
    const withBlockedOptional = epics.map((epic) => epic.milestone === "M11" ? { ...epic, executionStatus: "BLOCKED" } : epic);
    const result = evaluate({ authorityRecords, selectedScope: core, epics: withBlockedOptional });
    expect(result.finalPosture).toBe("GO");
    expect(result.scopes[core].verdict).toBe(result.finalPosture);
    expect(result.scopes[visual].verdict).toBe("PRODUCTION_NO_GO");
    expect(result.scopes[cloud].verdict).toBe("PRODUCTION_NO_GO");
    expect(result.scopes[COMPLETE_SCOPE].verdict).toBe("PRODUCTION_NO_GO");
    expect(evaluate({ authorityRecords }).finalPosture).toBe("PRODUCTION_NO_GO");
  });

  it("requires all four scoped decisions over the same artifacts for complete GO", () => {
    const authorityRecords = Object.fromEntries(Object.keys(RELEASE_SCOPES).map((scope) => [scope, verified(scope)]));
    expect(evaluate({ authorityRecords }).finalPosture).toBe("GO");
    const changed = make(visual);
    const different = verified(visual, make(visual, { manifest: { artifacts: { ...changed.manifest.artifacts, web: sha("other web") } } }));
    const result = evaluate({ authorityRecords: { ...authorityRecords, [visual]: different } });
    expect(result.scopes[visual].verdict).toBe("GO");
    expect(result.scopes[COMPLETE_SCOPE].blockingScopes).toEqual([visual]);
    expect(result.finalPosture).toBe("PRODUCTION_NO_GO");
    const otherProfile = verified(visual, make(visual, { manifest: { configurationSha256: sha("other profile") } }));
    expect(evaluate({ authorityRecords: { ...authorityRecords, [visual]: otherProfile } }).scopes[COMPLETE_SCOPE].blockingScopes).toEqual([visual]);
  });

  it("binds review to the exact scope, candidate, and immutable artifacts", () => {
    const auth = verified(core);
    const result = evaluate({ authorityRecords: { [visual]: auth }, selectedScope: visual });
    expect(result.scopes[visual].authorityStatus).toBe("INVALID_AUTHORITY_RECORD");
    expect(result.finalPosture).toBe("PRODUCTION_NO_GO");
    expect(() => verified(visual, make(core))).toThrow("INVALID_RELEASE_SCOPE");
    expect(() => verified(core, make(core, { manifest: { scope: undefined } }))).toThrow("INVALID_RELEASE_SCOPE");
    expect(() => evaluate({ selectedScope: "all" })).toThrow("INVALID_RELEASE_SCOPE");
    expect(() => verified(core, make(core), { candidate: { ...candidate, tree: "c".repeat(40) } })).toThrow("STALE_CANDIDATE");
    expect(() => verified(core, make(core), { now: Date.now() + 120000 })).toThrow("EXPIRED_OR_FUTURE_AUTHORITY");
    expect(() => verified(core, make(core), { verifyBlob: (hash) => hash !== sha("review report") })).toThrow("UNVERIFIED_EVIDENCE_BLOB");
    expect(() => verified(core, make(core, { manifest: { artifacts: {} } }))).toThrow("INVALID_EVIDENCE_MANIFEST");
  });

  it("rejects forged, mixed, duplicate and ambiguous decisions", () => {
    expect(() => verified(core, make(core, { ownerKey: keys[1] }))).toThrow("INVALID_AUTHORITY_SIGNATURE");
    const valid = make(core);
    expect(() => verified(core, valid, { trust: { ...withCurrent(core, valid), reviewer: pin("other-id", keys[0]) } })).toThrow("NONINDEPENDENT_TRUST_ROOTS");
    expect(() => verified(core, make(core, { buildKey: keys[0] }))).toThrow("INVALID_AUTHORITY_SIGNATURE");
    expect(() => verified(core, make(core, { buildResult: "FAILED" }))).toThrow("INVALID_BUILD_ATTESTATION");
    const withdrawal = make(core, { records: () => [{ id: "PRODUCTION", outcome: "REJECTED" }] });
    expect(() => verified(core, valid, { trust: withCurrent(core, withdrawal) })).toThrow("SUPERSEDED_OR_UNPINNED_AUTHORITY");
    expect(() => verified(core, valid, { trust: { ...trust, current: {} } })).toThrow("SUPERSEDED_OR_UNPINNED_AUTHORITY");
    expect(() => verified(core, make(core, { records: (records) => [...records, { id: "PRODUCTION", outcome: "REJECTED" }] }))).toThrow("CONTRADICTORY_OR_DUPLICATE_OWNER_DECISIONS");
    expect(() => verified(core, make(core, { records: (records) => [...records, { id: "PRODUCTION", outcome: "AUTHORIZED", verdict: "REJECT" }] }))).toThrow("INVALID_OWNER_DECISIONS");
    expect(() => verified(core, make(core, { ownerSerializer: (owner) => `{"kind":"INVALID",${JSON.stringify(owner).slice(1)}` }))).toThrow("INVALID_AUTHORITY_RECORD");
    const bundle = make(core);
    bundle.manifest.artifacts.web = sha("other web");
    expect(() => verified(core, bundle)).toThrow("INVALID_BUILD_ATTESTATION");
  });

  it("does not let pending Epics, rejected decisions, dirty files or baseline review imply production GO", () => {
    const resultFor = (opts, extra) => evaluate({ authorityRecords: { [core]: verified(core, make(core, opts)) }, selectedScope: core, ...extra });
    expect(resultFor({ verdict: "REJECT" }).authorizationStages.ownerMergeAuthorization.status).toBe("BLOCKED_BY_EVIDENCE");
    expect(resultFor({ verdict: "ACCEPT_FOR_INTEGRATION_BASELINE" }).authorizationStages.integrationReadiness.status).toBe("READY_FOR_MERGE_DECISION");
    expect(resultFor({ verdict: "ACCEPT_FOR_INTEGRATION_BASELINE" }).finalPosture).toBe("PRODUCTION_NO_GO");
    expect(resultFor({}, { candidate: { ...candidate, dirty: true } }).finalPosture).toBe("PRODUCTION_NO_GO");
    expect(resultFor({}, { ledgerErrors: ["missing Epic"] }).finalPosture).toBe("PRODUCTION_NO_GO");
    const rejected = resultFor({ records: (records) => records.map((record) => record.id === "PRODUCTION" ? { ...record, outcome: "REJECTED" } : record) });
    expect(rejected.authorizationStages.productionReleaseAuthorization.productionRecordStatus).toBe("REJECTED");
    expect(rejected.finalPosture).toBe("PRODUCTION_NO_GO");
    const rejectedGate = resultFor({ records: (records) => records.map((record) => record.id === "G1_SQL_PRIVILEGES" ? { ...record, outcome: "REJECTED" } : record) });
    expect(rejectedGate.authorizationStages.ownerMergeAuthorization.status).toBe("BLOCKED_BY_EVIDENCE");
    const incomplete = resultFor({}, { epics: epics.map((epic) => ["M00-E02", "M07-E11"].includes(epic.id) ? { ...epic, scope: "RESTRICTED" } : epic) });
    expect(incomplete.gates.A1_ARCHITECTURE.status).toBe("CONTRADICTORY_EVIDENCE");
    expect(incomplete.scopes[core].pendingEpics).toContain("M07-E11");
    expect(incomplete.finalPosture).toBe("PRODUCTION_NO_GO");
  });

  it("loads detached files and hashes the actual artifact and report bytes; refuses candidate-local trust", () => {
    const temp = mkdtempSync(path.join(tmpdir(), "vibress-authority-test-"));
    try {
      const root = path.join(temp, "checkout"), bundleDir = path.join(temp, "release"), trustFile = path.join(temp, "trust.json");
      mkdirSync(root);
      mkdirSync(path.join(bundleDir, "blobs"), { recursive: true });
      const bundle = make(core);
      const trustBody = JSON.stringify(withCurrent(core, bundle));
      writeFileSync(trustFile, trustBody);
      writeFileSync(path.join(bundleDir, `${core}.json`), JSON.stringify(bundle));
      for (const [hash, bytes] of Object.entries(blobs)) writeFileSync(path.join(bundleDir, "blobs", hash), bytes);
      const args = { root, trustFile, trustSha256: sha(trustBody), bundleDir, candidate, requirements: ownerRequirements };
      const { records } = loadReleaseAuthority(args);
      expect(evaluate({ authorityRecords: records, selectedScope: core }).finalPosture).toBe("GO");
      expect(loadReleaseAuthority({ ...args, trustSha256: sha("untrusted pin") }).errors[core]).toBe("INVALID_TRUST_ROOT_DIGEST");
      writeFileSync(path.join(bundleDir, "blobs", sha("api")), "changed artifact");
      expect(loadReleaseAuthority(args).errors[core]).toBe("UNVERIFIED_EVIDENCE_BLOB");
      const inside = path.join(root, "trust.json");
      writeFileSync(inside, JSON.stringify(trust));
      expect(loadReleaseAuthority({ ...args, trustFile: inside }).errors[core]).toBe("AUTHORITY_INSIDE_CANDIDATE");
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});
