import { describe, expect, it } from "vitest";
import {
  MarketplaceError,
  evaluateComparativeBenchmark,
  signMarketplaceListing,
  verifyMarketplaceListing,
} from "../marketplace";

describe("M12 marketplace signing, revocation, and benchmark verification", () => {
  it("verifies signed listings with SBOM and blocks revoked publishers/extensions", () => {
    const sbom = "b".repeat(64);
    const signed = signMarketplaceListing(
      { extensionId: "acme-crm", version: "1.0.0", publisherId: "pub-1", sbomSha256: sbom },
      "pub-secret",
    );

    expect(() =>
      verifyMarketplaceListing(signed, {
        publisherSecret: "pub-secret",
        revokedPublishers: new Set(),
        revokedExtensions: new Set(),
      }),
    ).not.toThrow();

    expect(() =>
      verifyMarketplaceListing(signed, {
        publisherSecret: "pub-secret",
        revokedPublishers: new Set(["pub-1"]),
        revokedExtensions: new Set(),
      }),
    ).toThrow(MarketplaceError);

    expect(() =>
      verifyMarketplaceListing(signed, {
        publisherSecret: "pub-secret",
        revokedPublishers: new Set(),
        revokedExtensions: new Set(["acme-crm@1.0.0"]),
      }),
    ).toThrow(/revoked/);
  });

  it("rejects unverified comparative benchmark claims", () => {
    expect(() =>
      evaluateComparativeBenchmark({
        reproducibleCommand: "",
        featureMatched: false,
        artifactDigest: "bad",
      }),
    ).toThrow(MarketplaceError);

    expect(
      evaluateComparativeBenchmark({
        reproducibleCommand: "pnpm bench:crm",
        featureMatched: true,
        artifactDigest: "c".repeat(64),
      }).verified,
    ).toBe(true);
  });
});
