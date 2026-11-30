export type DeploymentTarget =
  | "docker-compose"
  | "kubernetes"
  | "systemd"
  | "cloud-control-plane";

export class CloudDeploymentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CloudDeploymentError";
  }
}

export interface DeploymentPlanInput {
  readonly installationId: string;
  readonly target: DeploymentTarget;
  readonly requiresProprietaryControlPlane: boolean;
  readonly isolatedSecretScope: boolean;
  readonly tlsEnabled: boolean;
  readonly deployRoleIsSuperuser: boolean;
}

export function buildSelfHostableDeploymentPlan(input: DeploymentPlanInput) {
  if (input.target !== "cloud-control-plane" && input.requiresProprietaryControlPlane) {
    throw new CloudDeploymentError("self-hosted Vibress must not require a proprietary cloud control plane");
  }
  if (!input.isolatedSecretScope) {
    throw new CloudDeploymentError("per-installation secret isolation is required");
  }
  if (!input.tlsEnabled) {
    throw new CloudDeploymentError("TLS is required for deployment networking");
  }
  if (input.deployRoleIsSuperuser) {
    throw new CloudDeploymentError("deployment role must not be database/host superuser");
  }
  return Object.freeze({
    installationId: input.installationId,
    target: input.target,
    selfHostable: input.target !== "cloud-control-plane" || !input.requiresProprietaryControlPlane,
    networkBoundary: `net-${input.installationId}`,
    secretNamespace: `sec-${input.installationId}`,
  });
}

export function planForwardFixPromotion(fromVersion: number, toVersion: number) {
  if (toVersion <= fromVersion) {
    throw new CloudDeploymentError(`forward-fix promotion requires ${toVersion} > ${fromVersion}`);
  }
  return Object.freeze({ fromVersion, toVersion, strategy: "forward-fix" as const });
}
