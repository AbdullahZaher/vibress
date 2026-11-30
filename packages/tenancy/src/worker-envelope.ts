import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/**
 * M02-E14 — installation-bound, replay-resistant Worker job envelope.
 * Deterministic and adapter-agnostic: BullMQ/Redis transport is intentionally
 * outside this contract. Signing keys are installation-scoped test secrets.
 */
export interface WorkerEnvelopeInput {
  readonly applicationId: string;
  readonly installationId: string;
  readonly tenantId: string;
  readonly principalId: string;
  readonly jobType: string;
  readonly schemaRevision: string;
  readonly nonce: string;
  readonly issuedAt: number;
  readonly payload: unknown;
  readonly keyId?: string;
}

export interface WorkerEnvelope {
  readonly version: 1;
  readonly applicationId: string;
  readonly installationId: string;
  readonly tenantId: string;
  readonly principalId: string;
  readonly jobType: string;
  readonly schemaRevision: string;
  readonly nonce: string;
  readonly issuedAt: number;
  readonly payload: unknown;
  readonly keyId?: string;
  readonly signature: string;
}

export interface SigningKeyRecord {
  readonly keyId: string;
  readonly installationId: string;
  readonly secret: string;
  readonly status: "active" | "grace" | "revoked";
  readonly expiresAt?: number;
}

export interface SigningKeyRegistry {
  resolve(installationId: string, keyId: string, now: number): string;
}

export function createSigningKeyRegistry(
  records: readonly SigningKeyRecord[],
): SigningKeyRegistry {
  const byScope = new Map<string, SigningKeyRecord>();
  for (const record of records) {
    const scopeKey = `${record.installationId}\0${record.keyId}`;
    if (byScope.has(scopeKey)) {
      throw new WorkerEnvelopeError(
        "DUPLICATE_KEY",
        `duplicate signing key ${record.keyId} for installation ${record.installationId}`,
      );
    }
    byScope.set(scopeKey, Object.freeze({ ...record }));
  }
  return {
    resolve(installationId: string, keyId: string, now: number): string {
      const record = byScope.get(`${installationId}\0${keyId}`);
      if (!record) {
        throw new WorkerEnvelopeError(
          "UNKNOWN_KEY",
          `signing key ${keyId} is not registered for installation ${installationId}`,
        );
      }
      if (record.status === "revoked") {
        throw new WorkerEnvelopeError("KEY_REVOKED", `signing key ${keyId} has been revoked`);
      }
      if (record.expiresAt !== undefined && now > record.expiresAt) {
        throw new WorkerEnvelopeError("KEY_EXPIRED", `signing key ${keyId} has expired`);
      }
      return record.secret;
    },
  };
}

export class WorkerEnvelopeError extends Error {
  readonly code: string;
  constructor(code: string, reason: string) {
    super(reason);
    this.name = "WorkerEnvelopeError";
    this.code = code;
  }
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function sign(body: string, secret: string): string {
  return createHmac("sha256", secret).update(body).digest("hex");
}

export function createWorkerEnvelope(
  input: WorkerEnvelopeInput,
  secret: string,
): WorkerEnvelope {
  if (!input.nonce || input.nonce.trim() === "") {
    throw new WorkerEnvelopeError("INVALID_NONCE", "nonce is required");
  }
  const body = canonical({ version: 1 as const, ...input });
  return Object.freeze({ version: 1 as const, ...input, signature: sign(body, secret) });
}

export interface WorkerVerificationContext {
  readonly secret?: string;
  readonly keyRegistry?: SigningKeyRegistry;
  readonly expectedApplicationId: string;
  readonly expectedInstallationId: string;
  readonly now: number;
  readonly maxAgeSeconds?: number;
  readonly seenNonces?: ReadonlySet<string>;
  readonly revokedPrincipalIds?: ReadonlySet<string>;
}

export function verifyWorkerEnvelope(
  envelope: WorkerEnvelope,
  context: WorkerVerificationContext,
): WorkerEnvelope {
  if (envelope.version !== 1) {
    throw new WorkerEnvelopeError("UNSUPPORTED_VERSION", "unsupported envelope version");
  }
  if (
    envelope.applicationId !== context.expectedApplicationId ||
    envelope.installationId !== context.expectedInstallationId
  ) {
    throw new WorkerEnvelopeError(
      "INSTALLATION_MISMATCH",
      "envelope does not belong to the receiving application/installation",
    );
  }
  if (context.revokedPrincipalIds?.has(envelope.principalId)) {
    throw new WorkerEnvelopeError("PRINCIPAL_REVOKED", "principal was revoked");
  }
  const maxAgeMs = (context.maxAgeSeconds ?? 300) * 1000;
  // Allow a bounded future clock skew (30 seconds), not 30 milliseconds.
  if (
    context.now - envelope.issuedAt > maxAgeMs ||
    envelope.issuedAt > context.now + 30_000
  ) {
    throw new WorkerEnvelopeError("STALE_ENVELOPE", "envelope is outside its acceptance window");
  }
  if (context.seenNonces?.has(envelope.nonce)) {
    throw new WorkerEnvelopeError("REPLAY", "envelope nonce was already consumed");
  }
  const { signature, ...claims } = envelope;
  const verificationSecret = context.keyRegistry
    ? context.keyRegistry.resolve(
        context.expectedInstallationId,
        envelope.keyId ?? "default",
        context.now,
      )
    : context.secret;
  if (!verificationSecret) {
    throw new WorkerEnvelopeError("MISSING_KEY", "verification secret or keyRegistry is required");
  }
  const expected = sign(canonical(claims), verificationSecret);
  const actualBuffer = Buffer.from(signature, "hex");
  const expectedBuffer = Buffer.from(expected, "hex");
  if (
    actualBuffer.length !== expectedBuffer.length ||
    !timingSafeEqual(actualBuffer, expectedBuffer)
  ) {
    throw new WorkerEnvelopeError("INVALID_SIGNATURE", "envelope signature is invalid");
  }
  return envelope;
}


/** Stable digest for the immutable authenticated SQL operation, independent
 * of JSON object insertion order. The scope and nonce are stored separately
 * in the receipt's unique identity. */
export function workerOperationDigest(
  envelope: Pick<WorkerEnvelope, "jobType" | "schemaRevision" | "payload">,
): string {
  return createHash("sha256")
    .update(canonical({
      jobType: envelope.jobType,
      schemaRevision: envelope.schemaRevision,
      payload: envelope.payload,
    }))
    .digest("hex");
}
