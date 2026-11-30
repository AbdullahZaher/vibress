import { describe, expect, it } from "vitest";
import { AgentAuthorizationError, invokeScopedAgentTool } from "../agent-platform";

describe("M10 AI & Agent Platform scoped tool authorization", () => {
  const tool = {
    name: "crm.deleteContact",
    requiredPermission: "crm.contact.delete",
    requiresHumanApproval: true,
  };
  const ctx = {
    installationId: "install-1",
    applicationId: "crm-app",
    tenantId: "tenant-a",
    principalId: "agent-1",
    permissions: ["crm.contact.delete"],
    approvedToolCalls: new Set(["crm.deleteContact"]),
    quotaUsed: 0,
    quotaLimit: 5,
  };

  it("executes authorized approved tool calls and emits audit record", () => {
    const res = invokeScopedAgentTool(tool, ctx, { contactId: "c-1" }, () => ({ deleted: true }));
    expect(res.result).toEqual({ deleted: true });
    expect(res.audit).toEqual({ tool: "crm.deleteContact", tenantId: "tenant-a", principalId: "agent-1" });
  });

  it("blocks prompt-injected cross-tenant escapes, secret access, and unapproved calls", () => {
    expect(() =>
      invokeScopedAgentTool(tool, ctx, { tenantId: "tenant-b" }, () => null),
    ).toThrow(AgentAuthorizationError);
    expect(() =>
      invokeScopedAgentTool(tool, ctx, { databaseUrl: "postgres://..." }, () => null),
    ).toThrow(/credential/);
    expect(() =>
      invokeScopedAgentTool(tool, { ...ctx, approvedToolCalls: new Set() }, {}, () => null),
    ).toThrow(/human approval/);
    expect(() =>
      invokeScopedAgentTool(tool, { ...ctx, quotaUsed: 5 }, {}, () => null),
    ).toThrow(/quota/);
  });
});
