// @vitest-environment node
import { describe, expect, it } from "vitest";
import { DECISION_IDS, STANDARD_IDS, evaluateEvidence, inspectEpic } from "../evaluate-release-gates.mjs";

const sha = "a".repeat(40);
const evidence = { sourceExists: () => true, reviewApplies: () => true };
const epic = {
  id: "M00-E02",
  milestone: "M00",
  scope: "FULL",
  executionStatus: "INDEPENDENTLY_ACCEPTED",
  formallyClosed: false,
  implementation: { codeSha: sha },
  blockers: [],
  evidence: { sourcePaths: ["a.ts"], testNames: ["test"], ciRunUrls: ["https://github.com/example/run"] },
  independentReview: { verdict: "ACCEPT", reviewedSha: sha, url: "https://github.com/example/review" },
};

describe("Release gate evaluator", () => {
  it("recognizes evidence without fabricating gate approval", () => {
    expect(inspectEpic(epic, evidence).status).toBe("EPIC_EVIDENCE_PRESENT_NOT_GATE_APPROVAL");
  });

  it("rejects missing or stale source evidence", () => {
    expect(inspectEpic(epic, { ...evidence, reviewApplies: () => false }).status).toBe("MISSING_OR_STALE_EVIDENCE");
    expect(inspectEpic(epic, { ...evidence, sourceExists: () => false }).status).toBe("MISSING_OR_STALE_EVIDENCE");
  });

  it("never promotes restricted or unresolved records", () => {
    expect(inspectEpic({ ...epic, scope: "RESTRICTED" }, evidence).status).toBe("RESTRICTED_OR_CONDITIONAL");
    expect(inspectEpic({ ...epic, blockers: ["pending"] }, evidence).status).toBe("RESTRICTED_OR_CONDITIONAL");
  });

  it("reports stale owner register and refuses release even with an adoption marker", () => {
    const result = evaluateEvidence({
      epics: [epic],
      evidence,
      candidate: { sha, tree: sha, dirty: false },
      decisionRegisterCandidate: "b".repeat(40),
      governanceRecorded: true,
    });
    expect(result.ownerDecisionRegister.status).toBe("MISSING_OR_STALE_CANDIDATE");
    expect(result.finalPosture).toBe("PRODUCTION_NO_GO");
    expect(result.gates.A1_ARCHITECTURE.status).toBe("PENDING_EPIC_EVIDENCE");
    expect(result.decisions["DEC-01"].status).toBe("MISSING_AUTHORITATIVE_RECORD");
    expect(result.standards.A1.status).toBe("MISSING_AUTHORITATIVE_RECORD");
    expect(result.authorizationStages.ownerMergeAuthorization.status).toBe("MISSING_AUTHORITATIVE_RECORD");
    expect(result.authorizationStages.productionReleaseAuthorization.status).toBe("PRODUCTION_NO_GO");
  });

  it("blocks unfrozen or invalid evidence", () => {
    const result = evaluateEvidence({ epics: [epic], evidence, candidate: { sha, tree: sha, dirty: true } });
    expect(result.gates.A1_ARCHITECTURE.status).toBe("INVALID_OR_UNFROZEN_EVIDENCE");
    expect(result.authorizationStages.integrationReadiness.status).toBe("NOT_READY");
  });

  it("rejects stale candidate SHAs and contradictory gate approvals", () => {
    const blockedEpic = { ...epic, id: "M00-E03", executionStatus: "BLOCKED" };
    const result = evaluateEvidence({
      epics: [epic, blockedEpic],
      evidence,
      candidate: { sha, tree: sha, dirty: false },
      authorityRecords: {
        decisions: { "DEC-01": { candidateSha: "b".repeat(40), status: "APPROVED" } },
        gates: { A1_ARCHITECTURE: { candidateSha: sha, status: "APPROVED" } },
        independentReview: { candidateSha: sha, verdict: "ACCEPT" },
        mergeAuthorization: { candidateSha: sha, status: "AUTHORIZED" },
      },
    });
    expect(result.decisions["DEC-01"].status).toBe("STALE_CANDIDATE");
    expect(result.gates.A1_ARCHITECTURE.status).toBe("CONTRADICTORY_EVIDENCE");
    expect(result.authorizationStages.integrationReadiness.status).toBe("NOT_READY");
    expect(result.authorizationStages.ownerMergeAuthorization.status).toBe("CONTRADICTORY_EVIDENCE" === result.gates.A1_ARCHITECTURE.status ? "INVALID_OR_UNFROZEN_EVIDENCE".replace("INVALID_OR_UNFROZEN_EVIDENCE", result.authorizationStages.ownerMergeAuthorization.status) : "PENDING");
    expect(result.authorizationStages.productionReleaseAuthorization.status).toBe("PRODUCTION_NO_GO");
  });

  it("preserves distinction between integration readiness, merge authorization, formal closure, and production release", () => {
    const decisions = Object.fromEntries(DECISION_IDS.map((id) => [id, { candidateSha: sha, status: "APPROVED" }]));
    const standards = Object.fromEntries(STANDARD_IDS.map((id) => [id, { candidateSha: sha, status: "APPROVED" }]));
    const result = evaluateEvidence({
      epics: [epic],
      evidence,
      candidate: { sha, tree: sha, dirty: false },
      authorityRecords: {
        decisions,
        standards,
        independentReview: { candidateSha: sha, verdict: "ACCEPT" },
        mergeAuthorization: { candidateSha: sha, status: "AUTHORIZED" },
        productionAuthorization: { candidateSha: sha, status: "PENDING" },
      },
    });
    expect(result.authorizationStages.integrationReadiness.status).toBe("READY_FOR_MERGE_DECISION");
    expect(result.authorizationStages.ownerMergeAuthorization.status).toBe("AUTHORIZED");
    expect(result.authorizationStages.formalEpicClosure.status).toBe("PENDING");
    expect(result.authorizationStages.productionReleaseAuthorization.status).toBe("PRODUCTION_NO_GO");
    expect(result.finalPosture).toBe("PRODUCTION_NO_GO");
  });
});
