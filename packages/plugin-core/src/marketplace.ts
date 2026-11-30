import { createHmac, timingSafeEqual } from "node:crypto";

export class MarketplaceError extends Error {
  readonly code: "PUBLISHER_REVOKED" | "EXTENSION_REVOKED" | "INVALID_SIGNATURE" | "MISSING_SBOM" | "UNVERIFIED_BENCHMARK";
  constructor(code: MarketplaceError["code"], message: string) {
    super(message);
    this.name = "MarketplaceError";
    this.code = code;
  }
}

export interface MarketplaceListing {
  readonly extensionId: string;
  readonly version: string;
  readonly publisherId: string;
  readonly sbomSha256: string;
  readonly signature: string;
}

export function signMarketplaceListing(
  listing: Omit<MarketplaceListing, "signature">,
  publisherSecret: string,
): MarketplaceListing {
  const payload = `${listing.extensionId}@${listing.version}:${listing.publisherId}:${listing.sbomSha256}`;
  const signature = createHmac("sha256", publisherSecret).update(payload).digest("hex");
  return Object.freeze({ ...listing, signature });
}

export function verifyMarketplaceListing(
  listing: MarketplaceListing,
  options: {
    readonly publisherSecret: string;
    readonly revokedPublishers: ReadonlySet<string>;
    readonly revokedExtensions: ReadonlySet<string>;
  },
): void {
  if (options.revokedPublishers.has(listing.publisherId)) {
    throw new MarketplaceError("PUBLISHER_REVOKED", `publisher ${listing.publisherId} is revoked`);
  }
  if (options.revokedExtensions.has(`${listing.extensionId}@${listing.version}`)) {
    throw new MarketplaceError("EXTENSION_REVOKED", `extension ${listing.extensionId}@${listing.version} is revoked`);
  }
  if (!/^[a-f0-9]{64}$/.test(listing.sbomSha256)) {
    throw new MarketplaceError("MISSING_SBOM", "valid 64-char SHA-256 SBOM digest is required");
  }
  const payload = `${listing.extensionId}@${listing.version}:${listing.publisherId}:${listing.sbomSha256}`;
  const expected = createHmac("sha256", options.publisherSecret).update(payload).digest("hex");
  const a = Buffer.from(listing.signature, "hex");
  const b = Buffer.from(expected, "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new MarketplaceError("INVALID_SIGNATURE", "marketplace listing signature invalid");
  }
}

export function evaluateComparativeBenchmark(input: {
  readonly reproducibleCommand: string;
  readonly featureMatched: boolean;
  readonly artifactDigest: string;
}) {
  if (!input.reproducibleCommand.trim() || !input.featureMatched || !/^[a-f0-9]{64}$/.test(input.artifactDigest)) {
    throw new MarketplaceError(
      "UNVERIFIED_BENCHMARK",
      "comparative benchmarks require reproducible, feature-matched evidence",
    );
  }
  return Object.freeze({ verified: true as const, ...input });
}
