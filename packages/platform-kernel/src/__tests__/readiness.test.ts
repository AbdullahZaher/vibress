import { describe, expect, it } from "vitest";
import { evaluateProductionReadinessGate } from "../readiness";

describe("M08 production readiness gate", () => {
  it("keeps PRODUCTION_NO_GO when independent Agent 06 or human authorization is missing", () => {
    const res = evaluateProductionReadinessGate({
      localTestsPassed: true,
      compatibilityMatrixPassed: true,
      supplyChainVerified: true,
      drDrillPassed: true,
      effectivePrivilegesVerified: true,
      versionSkewVerified: true,
      independentAgent06Accepted: false,
      humanOwnerAuthorized: false,
    });
    expect(res.localEngineeringReady).toBe(true);
    expect(res.decision).toBe("PRODUCTION_NO_GO");
    expect(res.blockingReasons).toHaveLength(2);
  });

  it("grants PRODUCTION_GO only when all local, independent, and human gates pass", () => {
    const res = evaluateProductionReadinessGate({
      localTestsPassed: true,
      compatibilityMatrixPassed: true,
      supplyChainVerified: true,
      drDrillPassed: true,
      effectivePrivilegesVerified: true,
      versionSkewVerified: true,
      independentAgent06Accepted: true,
      humanOwnerAuthorized: true,
    });
    expect(res.decision).toBe("PRODUCTION_GO");
    expect(res.blockingReasons).toEqual([]);
  });
});
