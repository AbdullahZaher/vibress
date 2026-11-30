export type ProductionReadinessDecision =
  | "PRODUCTION_GO"
  | "PRODUCTION_NO_GO";

export interface ReadinessGateInput {
  readonly localTestsPassed: boolean;
  readonly compatibilityMatrixPassed: boolean;
  readonly supplyChainVerified: boolean;
  readonly drDrillPassed: boolean;
  readonly effectivePrivilegesVerified: boolean;
  readonly versionSkewVerified: boolean;
  readonly independentAgent06Accepted: boolean;
  readonly humanOwnerAuthorized: boolean;
}

export interface ReadinessEvaluation {
  readonly decision: ProductionReadinessDecision;
  readonly localEngineeringReady: boolean;
  readonly blockingReasons: readonly string[];
}

export function evaluateProductionReadinessGate(
  input: ReadinessGateInput,
): ReadinessEvaluation {
  const blockingReasons: string[] = [];
  if (!input.localTestsPassed) blockingReasons.push("local verification failed or incomplete");
  if (!input.compatibilityMatrixPassed) blockingReasons.push("compatibility matrix incomplete");
  if (!input.supplyChainVerified) blockingReasons.push("supply-chain verification incomplete");
  if (!input.drDrillPassed) blockingReasons.push("disaster recovery drill incomplete");
  if (!input.effectivePrivilegesVerified) blockingReasons.push("effective DB/infra privileges unverified");
  if (!input.versionSkewVerified) blockingReasons.push("mixed-version skew test incomplete");

  const localEngineeringReady = blockingReasons.length === 0;

  if (!input.independentAgent06Accepted) {
    blockingReasons.push("INDEPENDENT_CERTIFICATION_PENDING: Agent 06 acceptance required");
  }
  if (!input.humanOwnerAuthorized) {
    blockingReasons.push("RELEASE_AUTHORIZATION_PENDING: Project Owner authorization required");
  }

  return Object.freeze({
    decision: blockingReasons.length === 0 ? "PRODUCTION_GO" : "PRODUCTION_NO_GO",
    localEngineeringReady,
    blockingReasons: Object.freeze(blockingReasons),
  });
}
