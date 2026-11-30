// @vitest-environment node
import { describe, expect, it } from "vitest";
import { evaluateEvidence, inspectEpic } from "../evaluate-release-gates.mjs";
const sha = "a".repeat(40);
const evidence = { sourceExists: () => true, reviewApplies: () => true };
const epic = { id: "M00-E02", milestone: "M00", scope: "FULL", executionStatus: "INDEPENDENTLY_ACCEPTED", implementation: { codeSha: sha }, blockers: [], evidence: { sourcePaths: ["a.ts"], testNames: ["test"], ciRunUrls: ["https://github.com/example/run"] }, independentReview: { verdict: "ACCEPT", reviewedSha: sha, url: "https://github.com/example/review" } };
describe("Release evidence diagnostic", () => {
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
    const result = evaluateEvidence({ epics: [epic], evidence, candidate: { sha, tree: sha, dirty: false }, decisionRegisterCandidate: "b".repeat(40), governanceRecorded: true });
    expect(result.ownerDecisionRegister.status).toBe("MISSING_OR_STALE_CANDIDATE");
    expect(result.finalPosture).toBe("PRODUCTION_NO_GO");
    expect(result.gates.A1_ARCHITECTURE.status).toBe("PENDING_EPIC_EVIDENCE");
  });
  it("blocks unfrozen or invalid evidence", () => {
    const result = evaluateEvidence({ epics: [epic], evidence, candidate: { sha, tree: sha, dirty: true } });
    expect(result.gates.A1_ARCHITECTURE.status).toBe("INVALID_OR_UNFROZEN_EVIDENCE");
  });
});
