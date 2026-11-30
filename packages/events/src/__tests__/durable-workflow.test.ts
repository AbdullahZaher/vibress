import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  InMemoryInboxStore,
  WorkflowExecutionError,
  assertTenantEntitlementQuota,
  processInboxEvent,
  runDurableWorkflow,
  verifyWebhookSignature,
} from "../index";

describe("M06 durable workflows, inbox deduplication, webhooks, and entitlements", () => {
  it("deduplicates inbox events per installation/app/tenant and rejects cross-install replay", async () => {
    const inbox = new InMemoryInboxStore();
    const id = {
      installationId: "install-1",
      applicationId: "crm",
      tenantId: "tenant-a",
      eventId: "evt-1",
      schemaVersion: 1,
    };
    const first = await processInboxEvent(inbox, "install-1", id, [1], async () => "ok");
    expect(first).toEqual({ status: "processed", result: "ok" });
    const second = await processInboxEvent(inbox, "install-1", id, [1], async () => "should-not-run");
    expect(second).toEqual({ status: "duplicate" });

    await expect(
      processInboxEvent(inbox, "install-2", id, [1], async () => "x"),
    ).rejects.toThrow(WorkflowExecutionError);

    await expect(
      processInboxEvent(inbox, "install-1", { ...id, eventId: "evt-2", schemaVersion: 99 }, [1], async () => "x"),
    ).rejects.toThrow(/unsupported event schema version/);
  });

  it("executes durable workflow steps with checkpoint skip and compensation on failure", async () => {
    const log: string[] = [];
    const ok = await runDurableWorkflow(
      { count: 0 },
      [
        { id: "step-1", run: async (s) => { log.push("s1"); return { count: s.count + 1 }; } },
        { id: "step-2", run: async (s) => { log.push("s2"); return { count: s.count + 10 }; } },
      ],
      { checkpointedStepIds: new Set(["step-1"]) },
    );
    expect(ok).toEqual({
      status: "completed",
      state: { count: 10 },
      completedSteps: ["step-1", "step-2"],
    });
    expect(log).toEqual(["s2"]);

    const compensated: string[] = [];
    const failed = await runDurableWorkflow(
      { count: 0 },
      [
        {
          id: "reserve",
          run: async (s) => ({ count: s.count + 1 }),
          compensate: async () => { compensated.push("release"); },
        },
        {
          id: "charge",
          run: async () => { throw new Error("gateway timeout"); },
        },
      ],
    );
    expect(failed.status).toBe("compensated");
    expect(failed.failedStep).toBe("charge");
    expect(compensated).toEqual(["release"]);
  });

  it("verifies provider webhooks and enforces tenant entitlement quotas", () => {
    const payload = '{"event":"invoice.paid"}';
    const ts = 1_700_000_000_000;
    const sig = createHmac("sha256", "whsec_123").update(`${ts}.${payload}`).digest("hex");
    expect(() =>
      verifyWebhookSignature({ payload, signatureHex: sig, timestampMs: ts, nowMs: ts + 1000, secret: "whsec_123" }),
    ).not.toThrow();
    expect(() =>
      verifyWebhookSignature({ payload, signatureHex: sig, timestampMs: ts, nowMs: ts + 400_000, secret: "whsec_123" }),
    ).toThrow(/tolerance/);

    expect(() =>
      assertTenantEntitlementQuota({ tenantId: "tenant-a", metric: "workflows", currentUsage: 9, limit: 10 }),
    ).not.toThrow();
    expect(() =>
      assertTenantEntitlementQuota({ tenantId: "tenant-a", metric: "workflows", currentUsage: 10, limit: 10 }),
    ).toThrow(/quota/);
  });
});
