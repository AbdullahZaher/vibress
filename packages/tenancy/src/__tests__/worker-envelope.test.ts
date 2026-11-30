import { describe, expect, it } from "vitest";
import {
  createSigningKeyRegistry,
  createWorkerEnvelope,
  verifyWorkerEnvelope,
  WorkerEnvelopeError,
  type WorkerEnvelopeInput,
} from "../worker-envelope";

const SECRET = "installation-a-signing-key";
const input: WorkerEnvelopeInput = {
  applicationId: "crm-app",
  installationId: "install-a",
  tenantId: "tenant-a",
  principalId: "principal-1",
  jobType: "deal.approve",
  schemaRevision: "rev-1",
  nonce: "nonce-1",
  issuedAt: 1000,
  payload: { dealId: "deal-1" },
};
const context = {
  secret: SECRET,
  expectedApplicationId: "crm-app",
  expectedInstallationId: "install-a",
  now: 1100,
};

function expectCode(envelope: unknown, code: string, overrides = {}) {
  let captured: unknown;
  try {
    verifyWorkerEnvelope(envelope as never, { ...context, ...overrides });
  } catch (error) {
    captured = error;
  }
  expect(captured).toBeInstanceOf(WorkerEnvelopeError);
  expect((captured as WorkerEnvelopeError).code).toBe(code);
}

describe("M02-E14 installation-bound worker envelopes", () => {
  it("accepts a signed envelope with matching binding", () => {
    const envelope = createWorkerEnvelope(input, SECRET);
    expect(verifyWorkerEnvelope(envelope, context)).toBe(envelope);
  });

  it("rejects wrong installation and wrong application", () => {
    const envelope = createWorkerEnvelope(input, SECRET);
    expectCode(envelope, "INSTALLATION_MISMATCH", { expectedInstallationId: "install-b" });
    expectCode(envelope, "INSTALLATION_MISMATCH", { expectedApplicationId: "other-app" });
  });

  it("rejects forged signatures and retired secrets", () => {
    const envelope = createWorkerEnvelope(input, SECRET);
    expectCode(envelope, "INVALID_SIGNATURE", { secret: "different-key" });
    const tampered = { ...envelope, payload: { dealId: "deal-2" } };
    expectCode(tampered, "INVALID_SIGNATURE");
  });

  it("rejects stale, future and replayed work", () => {
    const envelope = createWorkerEnvelope(input, SECRET);
    expectCode(envelope, "STALE_ENVELOPE", { now: 1000 + 301_000 });
    expectCode(envelope, "STALE_ENVELOPE", { now: 1000 - 31_000 });
    expectCode(envelope, "REPLAY", { seenNonces: new Set(["nonce-1"]) });
  });

  it("uses seconds for maxAgeSeconds and allows bounded future clock skew", () => {
    const envelope = createWorkerEnvelope(input, SECRET);
    // 60 seconds old is inside the default 300-second window.
    expect(verifyWorkerEnvelope(envelope, { ...context, now: 1000 + 60_000 })).toBe(
      envelope,
    );
    // 10 seconds of future clock skew is tolerated.
    expect(verifyWorkerEnvelope(envelope, { ...context, now: 1000 - 10_000 })).toBe(
      envelope,
    );
    // A custom window is still interpreted in seconds.
    expectCode(envelope, "STALE_ENVELOPE", {
      now: 1000 + 31_000,
      maxAgeSeconds: 30,
    });
    expect(verifyWorkerEnvelope(envelope, {
      ...context,
      now: 1000 + 29_000,
      maxAgeSeconds: 30,
    })).toBe(envelope);
  });

  it("rejects revoked principals", () => {
    const envelope = createWorkerEnvelope(input, SECRET);
    expectCode(envelope, "PRINCIPAL_REVOKED", {
      revokedPrincipalIds: new Set(["principal-1"]),
    });
  });

  it("refuses replay across installations with a different signing key", () => {
    const envelope = createWorkerEnvelope(input, "installation-b-key");
    expectCode(envelope, "INVALID_SIGNATURE", { secret: SECRET });
  });

  it("supports installation-scoped key rotation and rejects revoked or expired keys", () => {
    const registry = createSigningKeyRegistry([
      {
        keyId: "key-v1",
        installationId: "install-a",
        secret: "secret-v1",
        status: "grace",
        expiresAt: 10_000,
      },
      {
        keyId: "key-v2",
        installationId: "install-a",
        secret: "secret-v2",
        status: "active",
      },
      {
        keyId: "key-revoked",
        installationId: "install-a",
        secret: "secret-revoked",
        status: "revoked",
      },
      {
        keyId: "key-other",
        installationId: "install-b",
        secret: "secret-other",
        status: "active",
      },
    ]);

    const envV2 = createWorkerEnvelope({ ...input, keyId: "key-v2" }, "secret-v2");
    expect(verifyWorkerEnvelope(envV2, { ...context, keyRegistry: registry, now: 5_000 })).toBe(
      envV2,
    );

    const envV1 = createWorkerEnvelope({ ...input, keyId: "key-v1" }, "secret-v1");
    expect(verifyWorkerEnvelope(envV1, { ...context, keyRegistry: registry, now: 5_000 })).toBe(
      envV1,
    );
    expectCode(envV1, "KEY_EXPIRED", { keyRegistry: registry, now: 10_001 });

    const envRevoked = createWorkerEnvelope({ ...input, keyId: "key-revoked" }, "secret-revoked");
    expectCode(envRevoked, "KEY_REVOKED", { keyRegistry: registry, now: 5_000 });

    const envOtherInstall = createWorkerEnvelope({ ...input, keyId: "key-other" }, "secret-other");
    expectCode(envOtherInstall, "UNKNOWN_KEY", { keyRegistry: registry, now: 5_000 });
  });
});
