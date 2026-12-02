import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";
import { DECISION_IDS, STANDARD_IDS, GATE_EPICS, evaluateEvidence } from "./evaluate-release-gates.mjs";
import { canonicalBytes, sha256 } from "./verify-detached-release-authority.mjs";
import { rehearseDetachedEvaluation } from "./rehearse-detached-release-evaluation.mjs";

const REV = "a".repeat(40);
const TREE = "b".repeat(40);
const NOW = Date.parse("2026-01-01T12:00:00.000Z");
const digest = (text) => sha256(Buffer.from(text));

// Deliberately synthetic ledger, evidence and signatures. Never production approvals.
function fixture() {
  const owner = generateKeyPairSync("ed25519");
  const reviewer = generateKeyPairSync("ed25519");
  const ownerKey = owner.publicKey.export({ format: "der", type: "spki" });
  const reviewerKey = reviewer.publicKey.export({ format: "der", type: "spki" });
  const approval = (field = "status", value = "APPROVED") => ({
    candidateSha: REV, [field]: value, evidenceDigest: digest("synthetic evidence"),
  });
  const group = (ids) => Object.fromEntries(ids.map((id) => [id, approval()]));
  const record = {
    schemaVersion: 1, repository: "vibress/vibress", revision: REV, tree: TREE,
    version: "1.2.0", promotionPlan: digest("fixture plan"), supplyChainEvidence: digest("fixture sboms"),
    issuedAt: "2026-01-01T11:00:00.000Z", expiresAt: "2026-01-01T13:00:00.000Z",
    authorityRecords: {
      decisions: group(DECISION_IDS), standards: group(STANDARD_IDS),
      gates: group(Object.keys(GATE_EPICS)), independentReview: approval("verdict", "ACCEPT"),
      mergeAuthorization: approval("status", "AUTHORIZED"),
      productionAuthorization: approval("status", "AUTHORIZED"), riskAcceptance: "RISK_ACCEPTANCE_NONE",
    },
  };
  const epics = [...new Set(Object.values(GATE_EPICS).flat())].map((id) => ({
    id, milestone: id.slice(0, 3), executionStatus: "FORMALLY_CLOSED", scope: "FULL",
    formallyClosed: true, blockers: [], implementation: { codeSha: REV },
    independentReview: { reviewedSha: REV, verdict: "ACCEPT", url: "https://example.invalid/review" },
    evidence: { sourcePaths: ["fixture.ts"], testNames: ["fixture"], ciRunUrls: ["https://example.invalid/ci"] },
  }));
  const context = {
    epics, candidate: { sha: REV, tree: TREE, dirty: false }, ledgerErrors: [],
    evidence: { sourceExists: () => true, reviewApplies: () => true },
    governanceRecorded: true, decisionRegisterCandidate: REV,
  };
  const signed = () => {
    const payload = canonicalBytes(record);
    const message = (role) => Buffer.concat([Buffer.from("vibress:release-authority:v1:" + role + "\0"), payload]);
    return {
      payload, ownerKey, reviewerKey, ownerSignature: sign(null, message("owner"), owner.privateKey),
      reviewerSignature: sign(null, message("reviewer"), reviewer.privateKey),
      trusted: { recordDigest: sha256(payload), ownerKeyDigest: sha256(ownerKey),
        reviewerKeyDigest: sha256(reviewerKey), revision: REV, tree: TREE, version: record.version,
        promotionPlan: record.promotionPlan, supplyChainEvidence: record.supplyChainEvidence },
      now: NOW,
    };
  };
  return { record, context, signed };
}

test("positive fixture uses real signatures and canonical evaluation without authorizing", () => {
  const { record, context, signed } = fixture();
  const expected = evaluateEvidence({ ...context, authorityRecords: record.authorityRecords });
  assert.equal(expected.finalPosture, "GO");
  const result = rehearseDetachedEvaluation(signed(), context);
  assert.equal(result.status, "REHEARSAL_ONLY_NOT_AUTHORIZATION");
  assert.equal(result.canonicalGateConditionsSatisfied, true);
  assert.deepEqual(result.blockingGates, []);
  for (const field of ["finalPosture", "authorizationStatus", "authorityRecords", "authorizationStages"]) {
    assert.equal(Object.hasOwn(result, field), false);
  }
});

test("signed approvals cannot override a blocked epic", () => {
  const { context, signed } = fixture();
  context.epics.find((epic) => epic.id === "M02-E06").executionStatus = "BLOCKED";
  const result = rehearseDetachedEvaluation(signed(), context);
  assert.equal(result.canonicalGateConditionsSatisfied, false);
  assert.ok(result.blockingGates.some((gate) => gate.id === "A3_SECURITY_ASVS" && gate.status === "CONTRADICTORY_EVIDENCE"));
});

test("missing epic remains a blocker", () => {
  const { context, signed } = fixture();
  context.epics = context.epics.filter((epic) => epic.id !== "M08-E01");
  assert.equal(rehearseDetachedEvaluation(signed(), context).canonicalGateConditionsSatisfied, false);
});

test("stale review cannot be approved by a signed record", () => {
  const { context, signed } = fixture();
  context.evidence.reviewApplies = () => false;
  const result = rehearseDetachedEvaluation(signed(), context);
  assert.equal(result.canonicalGateConditionsSatisfied, false);
  assert.equal(result.blockingGates.length, Object.keys(GATE_EPICS).length);
});

test("missing source remains a blocker", () => {
  const { context, signed } = fixture();
  context.evidence.sourceExists = () => false;
  assert.equal(rehearseDetachedEvaluation(signed(), context).canonicalGateConditionsSatisfied, false);
});

test("ledger errors remain a blocker", () => {
  const { context, signed } = fixture();
  context.ledgerErrors = ["fixture ledger error"];
  const result = rehearseDetachedEvaluation(signed(), context);
  assert.equal(result.canonicalGateConditionsSatisfied, false);
  assert.equal(result.ledgerErrorCount, 1);
});

test("dirty checkout rejected", () => {
  const { context, signed } = fixture();
  context.candidate.dirty = true;
  assert.throws(() => rehearseDetachedEvaluation(signed(), context), /Clean frozen/);
});

test("unknown checkout cleanliness rejected", () => {
  const { context, signed } = fixture();
  delete context.candidate.dirty;
  assert.throws(() => rehearseDetachedEvaluation(signed(), context), /Clean frozen/);
});

for (const field of ["sha", "tree"]) {
  test("wrong evaluation candidate " + field + " rejected", () => {
    const { context, signed } = fixture();
    context.candidate[field] = "c".repeat(40);
    assert.throws(() => rehearseDetachedEvaluation(signed(), context), /does not match/);
  });
}

test("caller-supplied authority records cannot replace signed records", () => {
  const { context, signed, record } = fixture();
  context.authorityRecords = record.authorityRecords;
  assert.throws(() => rehearseDetachedEvaluation(signed(), context), /Caller authority/);
});

test("forged verification status cannot replace signed bytes", () => {
  const { context } = fixture();
  assert.throws(() => rehearseDetachedEvaluation({ status: "DETACHED_EVIDENCE_VERIFIED_NOT_AUTHORIZATION" }, context), /payload/);
});

test("invalid signature stops before consulting evidence", () => {
  const { context, signed } = fixture();
  const input = signed();
  input.ownerSignature[0] ^= 1;
  context.evidence.sourceExists = () => assert.fail("Must not evaluate unverified record");
  assert.throws(() => rehearseDetachedEvaluation(input, context), /signature/);
});

test("expired record cannot reach evaluation", () => {
  const { context, signed } = fixture();
  const input = signed();
  input.now = Date.parse("2026-01-01T13:00:00.000Z");
  assert.throws(() => rehearseDetachedEvaluation(input, context), /not current/);
});

test("replaced current record pin rejected", () => {
  const { context, signed } = fixture();
  const input = signed();
  input.trusted.recordDigest = digest("replacement record");
  assert.throws(() => rehearseDetachedEvaluation(input, context), /currently trusted/);
});

test("scope gaps are reported even when canonical gate conditions pass", () => {
  const { context, signed } = fixture();
  context.epics.push({
    id: "M12-E99", milestone: "M12", executionStatus: "BLOCKED", scope: "RESTRICTED",
    formallyClosed: false, blockers: ["fixture"], evidence: { sourcePaths: [] },
  });
  const result = rehearseDetachedEvaluation(signed(), context);
  assert.equal(result.canonicalGateConditionsSatisfied, true);
  assert.ok(result.incompleteScopes.includes("4_complete_universal_platform_m00_m12"));
  assert.equal(result.formalEpicClosurePending, true);
  assert.equal(result.status, "REHEARSAL_ONLY_NOT_AUTHORIZATION");
});
