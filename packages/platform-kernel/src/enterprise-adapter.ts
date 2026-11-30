import { createHmac, timingSafeEqual } from "node:crypto";

export class EnterpriseAdapterError extends Error {
  readonly code:
    | "UNSUPPORTED_ABI"
    | "ADAPTER_REVOKED"
    | "INVALID_WEBHOOK_SIGNATURE"
    | "CROSS_TENANT_DENIED"
    | "PROVIDER_UNAVAILABLE";

  constructor(code: EnterpriseAdapterError["code"], message: string) {
    super(message);
    this.name = "EnterpriseAdapterError";
    this.code = code;
  }
}

export interface EnterpriseAdapterRegistration {
  readonly adapterId: string;
  readonly tenantId: string;
  readonly abiVersion: string;
  readonly revoked: boolean;
  readonly secretScope: string;
}

export function verifyEnterpriseAdapterAdmission(
  adapter: EnterpriseAdapterRegistration,
  expectedTenantId: string,
  supportedAbiPrefix = "1.",
): void {
  if (adapter.revoked) {
    throw new EnterpriseAdapterError("ADAPTER_REVOKED", `adapter ${adapter.adapterId} is revoked`);
  }
  if (adapter.tenantId !== expectedTenantId) {
    throw new EnterpriseAdapterError("CROSS_TENANT_DENIED", "cross-tenant enterprise adapter denied");
  }
  if (!adapter.abiVersion.startsWith(supportedAbiPrefix)) {
    throw new EnterpriseAdapterError("UNSUPPORTED_ABI", `incompatible ABI ${adapter.abiVersion}`);
  }
  if (!adapter.secretScope.startsWith(`sec-${expectedTenantId}`)) {
    throw new EnterpriseAdapterError("CROSS_TENANT_DENIED", "secret scope must be tenant-isolated");
  }
}

export function signEnterpriseWebhook(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload).digest("hex");
}

export function processEnterpriseWebhookDelivery(input: {
  readonly adapter: EnterpriseAdapterRegistration;
  readonly expectedTenantId: string;
  readonly deliveryId: string;
  readonly payload: string;
  readonly signatureHex: string;
  readonly secret: string;
  readonly seenDeliveries: Set<string>;
  readonly providerHealthy: boolean;
}): { readonly status: "PROCESSED" | "DUPLICATE_IGNORED" } {
  verifyEnterpriseAdapterAdmission(input.adapter, input.expectedTenantId);
  const expectedSig = signEnterpriseWebhook(input.payload, input.secret);
  const actualBuf = Buffer.from(input.signatureHex, "hex");
  const expectedBuf = Buffer.from(expectedSig, "hex");
  if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
    throw new EnterpriseAdapterError("INVALID_WEBHOOK_SIGNATURE", "webhook signature mismatch");
  }
  if (input.seenDeliveries.has(input.deliveryId)) {
    return Object.freeze({ status: "DUPLICATE_IGNORED" as const });
  }
  if (!input.providerHealthy) {
    throw new EnterpriseAdapterError("PROVIDER_UNAVAILABLE", "downstream provider failed; retryable");
  }
  input.seenDeliveries.add(input.deliveryId);
  return Object.freeze({ status: "PROCESSED" as const });
}
