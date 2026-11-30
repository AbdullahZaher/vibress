import { describe, expect, it } from "vitest";
import {
  planPlatformUpgrade,
  scaffoldApplicationTemplate,
  validateSdkPackagingGate,
} from "../app-platform-sdk";

describe("M07 DX, CLI templates, upgrade planner, and SDK packaging gate", () => {
  it("scaffolds minimal and CRM golden applications using public contracts only", () => {
    const crm = scaffoldApplicationTemplate("crm", { id: "acme-crm", name: "Acme CRM" });
    expect(crm.files.map((f) => f.path)).toEqual(["vibress.app.json", "src/index.ts"]);
    const entry = crm.files.find((f) => f.path === "src/index.ts")!.content;
    expect(entry).toContain("@vibress/plugin-sdk");
    expect(entry).not.toContain("@vibress/database");
    expect(crm.files[0]!.content).toContain("deal_value");
  });

  it("plans minor upgrades cleanly and blocks unsupported major/downgrade jumps", () => {
    expect(planPlatformUpgrade({ fromAbi: "1.0.0", toAbi: "1.2.0", requiresMigration: true })).toMatchObject({
      compatible: true,
      steps: ["verify-manifest", "check-compatibility", "expand-schema", "backfill-if-authorized", "smoke-test"],
    });
    expect(planPlatformUpgrade({ fromAbi: "2.0.0", toAbi: "1.0.0", requiresMigration: false }).compatible).toBe(false);
  });

  it("blocks package publication without A2/G6 authorization or resolved workspace deps", () => {
    const res = validateSdkPackagingGate({
      name: "@vibress/plugin-sdk",
      private: true,
      dependencies: { "@vibress/platform-kernel": "workspace:*" },
      publishAuthorized: false,
    });
    expect(res.publishable).toBe(false);
    expect(res.reasons.length).toBeGreaterThanOrEqual(2);
  });
});
