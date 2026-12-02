import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";
import { DECISION_IDS, GATE_EPICS, STANDARD_IDS, evaluateEvidence, ownerRequirements } from "./evaluate-release-gates.mjs";
import { RELEASE_SCOPES, REQUIRED_ARTIFACTS } from "./lib/release-authority.mjs";
import { canonicalBytes, sha256 } from "./verify-detached-release-authority.mjs";
import { rehearseDetachedEvaluation } from "./rehearse-detached-release-evaluation.mjs";

const REV = "a".repeat(40);
const TREE = "b".repeat(40);
const NOW = Date.parse("2026-01-01T12:00:00.000Z");
const digest = (text) => sha256(Buffer.from(text));
const hexSha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function signAuthorityEnvelope(obj, privateKey) {
  const payload = Buffer.from(JSON.stringify(obj), "utf8");
  const sig = sign(null, Buffer.concat([Buffer.from("vibress:detached-release-authority:v1\0"), payload]), privateKey);
  return { payload: payload.toString("base64"), signature: sig.toString("base64") };
}

// Deliberately synthetic ledger, evidence and signatures. Never production approvals.
function fixture() {
  const owner = generateKeyPairSync("ed25519");
  const reviewer = generateKeyPairSync("ed25519");
  const builder = generateKeyPairSync("ed25519");
  const ownerKey = owner.publicKey.export({ format: "der", type: "spki" });
  const reviewerKey = reviewer.publicKey.export({ format: "der", type: "spki" });

  const blobs = new Map();
  const putBlob = (obj) => {
    const buf = Buffer.from(JSON.stringify(obj), "utf8");
    const hash = hexSha256(buf);
    blobs.set(hash, buf);
    return hash;
  };

  const configHash = putBlob({
    version: 1,
    defaults: { visualBuilder: false, m04Batch03: false, delta08: false, p07RcC: false },
    backupErasureClaim: "NOT_CLAIMED",
    publicNpmPublication: false,
  });

  const artifacts = {};
  const sboms = {};
  for (const name of REQUIRED_ARTIFACTS) {
    const artHash = putBlob({ artifact: name, rev: REV });
    artifacts[name] = artHash;
    sboms[name] = putBlob({
      spdxVersion: "SPDX-2.3",
      dataLicense: "CC0-1.0",
      SPDXID: "SPDXRef-DOCUMENT",
      documentNamespace: `https://example.invalid/sbom/${name}`,
      documentDescribes: [`SPDXRef-${name}`],
      packages: [{
        name,
        SPDXID: `SPDXRef-${name}`,
        checksums: [{ algorithm: "SHA256", checksumValue: artHash }],
      }],
    });
  }

  const provenanceHash = putBlob({
    _type: "https://in-toto.io/Statement/v1",
    predicateType: "https://slsa.dev/provenance/v1",
    subject: REQUIRED_ARTIFACTS.map((name) => ({ name, digest: { sha256: artifacts[name] } })),
    predicate: {
      buildDefinition: {
        buildType: "https://github.com/vibress/vibress/build/production/v1",
        externalParameters: { configurationSha256: configHash },
        resolvedDependencies: [{ uri: "git+https://github.com/vibress/vibress", digest: { gitCommit: REV, gitTree: TREE } }],
      },
      runDetails: {
        builder: { id: "builder-1" },
        metadata: { invocationId: "run-12345678" },
      },
    },
  });

  const reviewReportHash = putBlob({ verdict: "ACCEPT", rev: REV });
  const verifyReportHash = putBlob({ status: "VERIFIED", rev: REV });

  const scopeBundles = {};
  const currentPins = {};
  const scopeIssuedAt = new Date(Date.now() - 3600_000).toISOString();
  const scopeExpiresAt = new Date(Date.now() + 3600_000).toISOString();
  for (const scope of Object.keys(RELEASE_SCOPES)) {
    const manifest = {
      version: 2,
      scope,
      source: { sha: REV, tree: TREE },
      issuedAt: scopeIssuedAt,
      expiresAt: scopeExpiresAt,
      artifacts,
      evidence: { independentReview: reviewReportHash, verificationReport: verifyReportHash },
      configurationSha256: configHash,
      provenance: provenanceHash,
      sboms,
    };
    const manifestSha256 = hexSha256(Buffer.from(JSON.stringify(manifest), "utf8"));
    const reqs = ownerRequirements(scope);
    const records = Object.entries(reqs).map(([id, outcome]) => ({ id, outcome }));
    const bundle = {
      manifest,
      owner: signAuthorityEnvelope({ kind: "PROJECT_OWNER", signer: "owner-1", manifestSha256, records }, owner.privateKey),
      reviewer: signAuthorityEnvelope({ kind: "AGENT_06", signer: "reviewer-1", manifestSha256, verdict: "ACCEPT", session: "session-12345678", reportSha256: reviewReportHash }, reviewer.privateKey),
      build: signAuthorityEnvelope({ kind: "RELEASE_BUILD", signer: "builder-1", manifestSha256, run: "run-12345678", result: "VERIFIED" }, builder.privateKey),
    };
    scopeBundles[scope] = bundle;
    currentPins[scope] = hexSha256(Buffer.from(JSON.stringify(bundle), "utf8"));
  }

  const trust = {
    owner: { id: "owner-1", publicKey: owner.publicKey.export({ format: "pem", type: "spki" }) },
    reviewer: { id: "reviewer-1", publicKey: reviewer.publicKey.export({ format: "pem", type: "spki" }) },
    builder: { id: "builder-1", publicKey: builder.publicKey.export({ format: "pem", type: "spki" }) },
    current: currentPins,
  };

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

  const requiredEpicIds = new Set([
    ...Object.values(GATE_EPICS).flat(),
    "M09-E01",
    "M11-E01",
  ]);
  const epics = [...requiredEpicIds].map((id) => ({
    id, milestone: id.slice(0, 3), executionStatus: "FORMALLY_CLOSED", scope: "FULL",
    formallyClosed: true, blockers: [], implementation: { codeSha: REV },
    independentReview: { reviewedSha: REV, verdict: "ACCEPT", url: "https://example.invalid/review" },
    evidence: { sourcePaths: ["fixture.ts"], testNames: ["fixture"], ciRunUrls: ["https://example.invalid/ci"] },
  }));

  const context = {
    epics, candidate: { sha: REV, tree: TREE, dirty: false }, ledgerErrors: [],
    evidence: { sourceExists: () => true, reviewApplies: () => true },
    governanceRecorded: true, decisionRegisterCandidate: REV,
    trust,
    scopeBundles,
    verifyBlob: (hash) => blobs.has(hash),
    readEvidenceBlob: (hash) => blobs.get(hash),
  };

  const signRecord = (rec = record) => {
    const payload = canonicalBytes(rec);
    const message = (role) => Buffer.concat([Buffer.from("vibress:release-authority:v1:" + role + "\0"), payload]);
    return {
      payload, ownerKey, reviewerKey, ownerSignature: sign(null, message("owner"), owner.privateKey),
      reviewerSignature: sign(null, message("reviewer"), reviewer.privateKey),
      trusted: { recordDigest: sha256(payload), ownerKeyDigest: sha256(ownerKey),
        reviewerKeyDigest: sha256(reviewerKey), revision: REV, tree: TREE, version: rec.version,
        promotionPlan: rec.promotionPlan, supplyChainEvidence: rec.supplyChainEvidence },
      now: NOW,
    };
  };

  return { record, context, signed: signRecord, owner, reviewer, builder, signRecord, blobs, currentPins, scopeBundles };
}

test("positive fixture uses real signatures and canonical evaluation without authorizing", () => {
  const { context, signed } = fixture();
  const result = rehearseDetachedEvaluation(signed(), context);
  assert.equal(result.status, "REHEARSAL_ONLY_NOT_AUTHORIZATION");
  assert.equal(result.canonicalGateConditionsSatisfied, true);
  assert.deepEqual(result.blockingGates, []);
  for (const field of ["finalPosture", "authorizationStatus", "authorityRecords", "authorizationStages"]) {
    assert.equal(Object.hasOwn(result, field), false);
  }
});

test("signed approvals cannot override a blocked epic (contradictory authorization)", () => {
  const { context, signed } = fixture();
  context.epics.find((epic) => epic.id === "M02-E06").executionStatus = "BLOCKED";
  const result = rehearseDetachedEvaluation(signed(), context);
  assert.equal(result.canonicalGateConditionsSatisfied, false);
  assert.ok(result.blockingGates.some((gate) => gate.id === "A3_SECURITY_ASVS" && gate.status === "CONTRADICTORY_EVIDENCE"));
});

test("missing mandatory gate blocks authorization", () => {
  const { record, context, signRecord, owner, currentPins, scopeBundles } = fixture();
  const scope = "4_complete_universal_platform_m00_m12";
  const bundle = scopeBundles[scope];
  const manifestSha256 = hexSha256(Buffer.from(JSON.stringify(bundle.manifest), "utf8"));
  const filteredRecords = Object.entries(ownerRequirements(scope))
    .filter(([id]) => id !== "A3_SECURITY_ASVS")
    .map(([id, outcome]) => ({ id, outcome }));
  bundle.owner = signAuthorityEnvelope({ kind: "PROJECT_OWNER", signer: "owner-1", manifestSha256, records: filteredRecords }, owner.privateKey);
  currentPins[scope] = hexSha256(Buffer.from(JSON.stringify(bundle), "utf8"));
  const signed = signRecord(record);
  const result = rehearseDetachedEvaluation(signed, context);
  assert.equal(result.canonicalGateConditionsSatisfied, false);
  assert.ok(result.blockingGates.some((g) => g.id === "A3_SECURITY_ASVS"));
});

test("emergency suspension (REJECTED gate) and cross-scope bundle substitution fail closed", () => {
  const { record, context, signRecord, owner, currentPins, scopeBundles } = fixture();
  // Emergency suspension via REJECTED record
  const scope = "4_complete_universal_platform_m00_m12";
  const bundle = scopeBundles[scope];
  const manifestSha256 = hexSha256(Buffer.from(JSON.stringify(bundle.manifest), "utf8"));
  const suspended = Object.entries(ownerRequirements(scope))
    .map(([id, outcome]) => ({ id, outcome: id === "G7_INDEPENDENT_GA" ? "REJECTED" : outcome }));
  bundle.owner = signAuthorityEnvelope({ kind: "PROJECT_OWNER", signer: "owner-1", manifestSha256, records: suspended }, owner.privateKey);
  currentPins[scope] = hexSha256(Buffer.from(JSON.stringify(bundle), "utf8"));
  const resSuspended = rehearseDetachedEvaluation(signRecord(record), context);
  assert.equal(resSuspended.canonicalGateConditionsSatisfied, false);
  assert.ok(resSuspended.blockingGates.some((g) => g.id === "G7_INDEPENDENT_GA" && g.status === "REJECTED"));

  // Cross-scope substitution: place scope 1 bundle into scope 4 slot
  const f2 = fixture();
  f2.scopeBundles[scope] = f2.scopeBundles["1_core_cms_framework_ga_m00_m08"];
  f2.currentPins[scope] = hexSha256(Buffer.from(JSON.stringify(f2.scopeBundles[scope]), "utf8"));
  const resCross = rehearseDetachedEvaluation(f2.signRecord(f2.record), f2.context);
  assert.equal(resCross.canonicalGateConditionsSatisfied, false);
});

test("tampered artifact blob fails closed before evaluation", () => {
  const { context, signed, blobs } = fixture();
  const firstKey = blobs.keys().next().value;
  blobs.delete(firstKey);
  const result = rehearseDetachedEvaluation(signed(), context);
  assert.equal(result.canonicalGateConditionsSatisfied, false);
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
  const { context, signed } = fixture();
  context.authorityRecords = {};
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
  assert.equal(result.canonicalGateConditionsSatisfied, false);
  assert.deepEqual(result.blockingGates, []);
  assert.ok(result.incompleteScopes.includes("4_complete_universal_platform_m00_m12"));
  assert.equal(result.formalEpicClosurePending, true);
  assert.equal(result.status, "REHEARSAL_ONLY_NOT_AUTHORIZATION");
});
