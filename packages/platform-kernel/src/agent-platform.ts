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

function assertSafeAgentValue(
  value: unknown,
  context: AgentInvocationContext,
  depth = 0,
): void {
  if (depth > 16 || value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) assertSafeAgentValue(item, context, depth + 1);
    return;
  }
  const obj = value as Record<string, unknown>;
  for (const [key, val] of Object.entries(obj)) {
    if (SECRET_KEYS.has(key)) {
      throw new AgentAuthorizationError("CREDENTIAL_ACCESS_BLOCKED", `credential field ${key} blocked`);
    }
    if ((key === "tenantId" || key === "tenant_id") && typeof val === "string" && val !== context.tenantId) {
      throw new AgentAuthorizationError("TENANT_ESCAPE_BLOCKED", "cross-tenant argument rejected");
    }
    if ((key === "applicationId" || key === "application_id") && typeof val === "string" && val !== context.applicationId) {
      throw new AgentAuthorizationError("TENANT_ESCAPE_BLOCKED", "cross-application argument rejected");
    }
    if ((key === "installationId" || key === "installation_id") && typeof val === "string" && val !== context.installationId) {
      throw new AgentAuthorizationError("TENANT_ESCAPE_BLOCKED", "cross-installation argument rejected");
    }
    assertSafeAgentValue(val, context, depth + 1);
  }
}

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
  assertSafeAgentValue(args, context);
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
