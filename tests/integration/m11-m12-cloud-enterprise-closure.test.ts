import { describe, expect, it } from "vitest";
import {
  buildSelfHostableDeploymentPlan,
  evaluateCloudOperationsHealth,
  processEnterpriseWebhookDelivery,
  recordCloudUsageEvent,
  signEnterpriseWebhook,
  verifyEnterpriseAdapterAdmission,
} from "@vibress/platform-kernel";

describe("Workstream E & F (M11-E05, M11-E06, M12-E05): Cloud Ops, Usage Metering & Enterprise Adapters", () => {
  it("M11-E05: evaluates health, metrics, alerts, incident recovery, and self-hosted operation without cloud credentials", () => {
    const selfHosted = buildSelfHostableDeploymentPlan({
      installationId: "install-self-host",
      target: "docker-compose",
      requiresProprietaryControlPlane: false,
      isolatedSecretScope: true,
      tlsEnabled: true,
      deployRoleIsSuperuser: false,
    });
    expect(selfHosted.selfHostable).toBe(true);

    const healthy = evaluateCloudOperationsHealth({
      installationId: "install-cloud-1",
      p95LatencyMs: 42,
      queueDepth: 10,
      errorRatePct: 0.1,
    });
    expect(healthy.healthy).toBe(true);
    expect(healthy.alerts).toEqual([]);

    const degraded = evaluateCloudOperationsHealth({
      installationId: "install-cloud-1",
      p95LatencyMs: 820,
      queueDepth: 1500,
      errorRatePct: 3.5,
    });
    expect(degraded.healthy).toBe(false);
    expect(degraded.alerts).toEqual(["HIGH_P95_LATENCY", "QUEUE_BACKLOG", "ELEVATED_ERROR_RATE"]);
    expect(degraded.recoveryActions.length).toBe(3);
  });

  it("M11-E06: enforces tenant-scoped idempotent usage metering, quota limits, and cross-tenant denial", () => {
    const s0 = {
      tenantId: "tenant-a",
      quotaUnits: 100,
      usedUnits: 0,
      processedEventIds: new Set<string>(),
    };

    const r1 = recordCloudUsageEvent(s0, {
      eventId: "evt-1",
      tenantId: "tenant-a",
      units: 40,
      providerMode: "disposable-test",
    });
    expect(r1.status).toBe("RECORDED");
    expect(r1.state.usedUnits).toBe(40);

    // Duplicate delivery is idempotent
    const dup = recordCloudUsageEvent(r1.state, {
      eventId: "evt-1",
      tenantId: "tenant-a",
      units: 40,
      providerMode: "disposable-test",
    });
    expect(dup.status).toBe("DUPLICATE_IGNORED");
    expect(dup.state.usedUnits).toBe(40);

    // Cross-tenant billing denied
    expect(() =>
      recordCloudUsageEvent(r1.state, {
        eventId: "evt-2",
        tenantId: "tenant-b",
        units: 10,
        providerMode: "disposable-test",
      }),
    ).toThrow(/CROSS_TENANT_BILLING_DENIED/);

    // Quota exceeded denied
    expect(() =>
      recordCloudUsageEvent(r1.state, {
        eventId: "evt-3",
        tenantId: "tenant-a",
        units: 61,
        providerMode: "disposable-test",
      }),
    ).toThrow(/CLOUD_QUOTA_EXCEEDED/);
  });

  it("M12-E05: verifies enterprise adapter ABI, secret isolation, HMAC webhook, idempotency, retry failure, tenant isolation & revocation", () => {
    const adapter = {
      adapterId: "okta-sso-connector",
      tenantId: "tenant-a",
      abiVersion: "1.2.0",
      revoked: false,
      secretScope: "sec-tenant-a-okta",
    };
    const seen = new Set<string>();
    const payload = JSON.stringify({ event: "user.provisioned", userId: "u-1" });
    const secret = "ent-secret-tenant-a";
    const sig = signEnterpriseWebhook(payload, secret);

    // Valid delivery
    const ok = processEnterpriseWebhookDelivery({
      adapter,
      expectedTenantId: "tenant-a",
      deliveryId: "del-1",
      payload,
      signatureHex: sig,
      secret,
      seenDeliveries: seen,
      providerHealthy: true,
    });
    expect(ok.status).toBe("PROCESSED");

    // Duplicate delivery ignored
    const dup = processEnterpriseWebhookDelivery({
      adapter,
      expectedTenantId: "tenant-a",
      deliveryId: "del-1",
      payload,
      signatureHex: sig,
      secret,
      seenDeliveries: seen,
      providerHealthy: true,
    });
    expect(dup.status).toBe("DUPLICATE_IGNORED");

    // Provider failure preserves retryability (does not mark seen)
    expect(() =>
      processEnterpriseWebhookDelivery({
        adapter,
        expectedTenantId: "tenant-a",
        deliveryId: "del-2",
        payload,
        signatureHex: sig,
        secret,
        seenDeliveries: seen,
        providerHealthy: false,
      }),
    ).toThrow(/retryable/);
    expect(seen.has("del-2")).toBe(false);

    // Invalid signature rejected
    expect(() =>
      processEnterpriseWebhookDelivery({
        adapter,
        expectedTenantId: "tenant-a",
        deliveryId: "del-3",
        payload,
        signatureHex: "00".repeat(32),
        secret,
        seenDeliveries: seen,
        providerHealthy: true,
      }),
    ).toThrow(/mismatch/);

    // Cross-tenant denied
    expect(() => verifyEnterpriseAdapterAdmission(adapter, "tenant-b")).toThrow(/denied/);

    // Incompatible ABI rejected
    expect(() =>
      verifyEnterpriseAdapterAdmission({ ...adapter, abiVersion: "2.0.0" }, "tenant-a"),
    ).toThrow(/incompatible ABI/);

    // Revoked adapter rejected
    expect(() =>
      verifyEnterpriseAdapterAdmission({ ...adapter, revoked: true }, "tenant-a"),
    ).toThrow(/revoked/);
  });
});
