import { describe, expect, it } from "vitest";
import {
  ModuleAdmissionError,
  assertModuleCapability,
  assertModuleDbPrivilegeBoundary,
  parseUnifiedModuleManifest,
  planModuleUpgrade,
  signModuleArtifact,
  transitionModuleState,
  verifyModuleAdmission,
} from "../index";

const baseManifest = (overrides: Record<string, unknown> = {}) =>
  parseUnifiedModuleManifest({
    manifestVersion: 1,
    id: "billing-ext",
    name: "Billing Extension",
    version: "1.0.0",
    apiVersion: "^1.0.0",
    entrypoint: "dist/index.js",
    dependencies: [],
    provides: { capabilities: ["billing.sync"], resources: [], apis: [], events: ["billing.paid"] },
    requires: { capabilities: ["events.publish"], events: [] },
    permissions: ["billing.read"],
    jobs: ["sync"],
    admin: [],
    migrations: [],
    trustTier: "sandboxed",
    ...overrides,
  });

describe("M05 module admission, trust tiers, upgrades, and privilege boundaries", () => {
  it("verifies signed artifacts and blocks sandboxed modules from host_process", () => {
    const m = baseManifest();
    const sha = "a".repeat(64);
    const signed = signModuleArtifact(m, sha, "pub-key-1", "top-secret");

    expect(() =>
      verifyModuleAdmission(signed, {
        trustedKeys: { "pub-key-1": "top-secret" },
        actualArtifactSha256: sha,
        executionMode: "isolated_sandbox",
      }),
    ).not.toThrow();

    expect(() =>
      verifyModuleAdmission(signed, {
        trustedKeys: { "pub-key-1": "top-secret" },
        actualArtifactSha256: sha,
        executionMode: "host_process",
      }),
    ).toThrow(ModuleAdmissionError);

    expect(() =>
      verifyModuleAdmission(signed, {
        trustedKeys: { "pub-key-1": "wrong-secret" },
        actualArtifactSha256: sha,
        executionMode: "isolated_sandbox",
      }),
    ).toThrow(/invalid module signature/);
  });

  it("enforces lifecycle state transitions and upgrade planning", () => {
    expect(transitionModuleState("INSTALLED", "ACTIVE")).toBe("ACTIVE");
    expect(transitionModuleState("ACTIVE", "UPGRADING")).toBe("UPGRADING");
    expect(() => transitionModuleState("INSTALLED", "DEACTIVATED")).toThrow(ModuleAdmissionError);

    const v1 = baseManifest({ version: "1.0.0" });
    const v2 = baseManifest({ version: "1.1.0" });
    const plan = planModuleUpgrade(v1, v2, "1.2.0");
    expect(plan).toMatchObject({ fromVersion: "1.0.0", toVersion: "1.1.0", rollbackVersion: "1.0.0" });
  });

  it("enforces capability and least-privilege database boundaries", () => {
    const m = baseManifest();
    expect(() => assertModuleCapability(m, "billing.read")).not.toThrow();
    expect(() => assertModuleCapability(m, "admin.delete")).toThrow(ModuleAdmissionError);
    expect(() => assertModuleDbPrivilegeBoundary(m, ["SELECT", "INSERT"])).not.toThrow();
    expect(() => assertModuleDbPrivilegeBoundary(m, ["BYPASSRLS"])).toThrow(ModuleAdmissionError);
  });
});
