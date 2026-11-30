export class AgentAuthorizationError extends Error {
  readonly code:
    | "FORBIDDEN"
    | "HUMAN_APPROVAL_REQUIRED"
    | "TENANT_ESCAPE_BLOCKED"
    | "CREDENTIAL_ACCESS_BLOCKED"
    | "QUOTA_EXCEEDED";

  constructor(code: AgentAuthorizationError["code"], message: string) {
    super(message);
    this.name = "AgentAuthorizationError";
    this.code = code;
  }
}

export interface AgentToolDefinition {
  readonly name: string;
  readonly requiredPermission: string;
  readonly requiresHumanApproval: boolean;
}

export interface AgentInvocationContext {
  readonly installationId: string;
  readonly applicationId: string;
  readonly tenantId: string;
  readonly principalId: string;
  readonly permissions: readonly string[];
  readonly approvedToolCalls?: ReadonlySet<string>;
  readonly quotaUsed: number;
  readonly quotaLimit: number;
}

const SECRET_KEYS = new Set(["secret", "password", "token", "privateKey", "databaseUrl"]);

export function invokeScopedAgentTool<TResult>(
  tool: AgentToolDefinition,
  context: AgentInvocationContext,
  args: Readonly<Record<string, unknown>>,
  execute: () => TResult,
): { readonly result: TResult; readonly audit: { readonly tool: string; readonly tenantId: string; readonly principalId: string } } {
  if (context.quotaUsed + 1 > context.quotaLimit) {
    throw new AgentAuthorizationError("QUOTA_EXCEEDED", "agent invocation quota exceeded");
  }
  if (!context.permissions.includes(tool.requiredPermission)) {
    throw new AgentAuthorizationError("FORBIDDEN", `missing permission ${tool.requiredPermission}`);
  }
  if (tool.requiresHumanApproval && !context.approvedToolCalls?.has(tool.name)) {
    throw new AgentAuthorizationError(
      "HUMAN_APPROVAL_REQUIRED",
      `tool ${tool.name} requires explicit human approval`,
    );
  }
  // Block prompt-injected cross-tenant overrides or secret exfiltration attempts.
  if (typeof args.tenantId === "string" && args.tenantId !== context.tenantId) {
    throw new AgentAuthorizationError("TENANT_ESCAPE_BLOCKED", "cross-tenant argument rejected");
  }
  for (const key of Object.keys(args)) {
    if (SECRET_KEYS.has(key)) {
      throw new AgentAuthorizationError("CREDENTIAL_ACCESS_BLOCKED", `credential field ${key} blocked`);
    }
  }
  const result = execute();
  return Object.freeze({
    result,
    audit: Object.freeze({
      tool: tool.name,
      tenantId: context.tenantId,
      principalId: context.principalId,
    }),
  });
}
