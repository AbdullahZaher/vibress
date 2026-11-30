import { describe, expect, it } from "vitest";
import {
  CloudDeploymentError,
  buildSelfHostableDeploymentPlan,
  planForwardFixPromotion,
} from "../cloud-deployment";

describe("M11 self-hostable deployment and optional cloud isolation", () => {
  it("builds self-hosted deployment plans without proprietary control plane", () => {
    const plan = buildSelfHostableDeploymentPlan({
      installationId: "install-1",
      target: "docker-compose",
      requiresProprietaryControlPlane: false,
      isolatedSecretScope: true,
      tlsEnabled: true,
      deployRoleIsSuperuser: false,
    });
    expect(plan.selfHostable).toBe(true);
    expect(plan.secretNamespace).toBe("sec-install-1");
  });

  it("rejects proprietary lock-in on self-hosted targets and superuser deploy roles", () => {
    expect(() =>
      buildSelfHostableDeploymentPlan({
        installationId: "install-1",
        target: "kubernetes",
        requiresProprietaryControlPlane: true,
        isolatedSecretScope: true,
        tlsEnabled: true,
        deployRoleIsSuperuser: false,
      }),
    ).toThrow(CloudDeploymentError);

    expect(() =>
      buildSelfHostableDeploymentPlan({
        installationId: "install-1",
        target: "docker-compose",
        requiresProprietaryControlPlane: false,
        isolatedSecretScope: true,
        tlsEnabled: true,
        deployRoleIsSuperuser: true,
      }),
    ).toThrow(/superuser/);

    expect(planForwardFixPromotion(62, 63)).toEqual({
      fromVersion: 62,
      toVersion: 63,
      strategy: "forward-fix",
    });
  });
});
