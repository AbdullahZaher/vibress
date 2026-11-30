import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import {
  AgentAuthorizationError,
  invokeScopedAgentTool,
  type AgentInvocationContext,
  type AgentToolDefinition,
} from "@vibress/platform-kernel";

export interface PlatformMcpRouteOptions {
  readonly pool: Pool;
  readonly tools: readonly AgentToolDefinition[];
  readonly handlers: Readonly<Record<string, (args: Readonly<Record<string, unknown>>) => unknown>>;
  readonly resolveContext: (
    headers: Readonly<Record<string, string | string[] | undefined>>,
  ) => Promise<AgentInvocationContext | null>;
}

export function registerPlatformMcpRoutes(
  fastify: FastifyInstance,
  options: PlatformMcpRouteOptions,
): void {
  const toolMap = new Map(options.tools.map((t) => [t.name, t]));

  fastify.get("/api/platform/v1/mcp/tools", async (request, reply) => {
    const context = await options.resolveContext(request.headers);
    if (!context) {
      return reply.status(401).send({ error: "UNAUTHENTICATED" });
    }
    return {
      tools: options.tools
        .filter((t) => context.permissions.includes(t.requiredPermission))
        .map((t) => ({
          name: t.name,
          requiredPermission: t.requiredPermission,
          requiresHumanApproval: t.requiresHumanApproval,
        })),
    };
  });

  fastify.post("/api/platform/v1/mcp/tools/call", async (request, reply) => {
    const context = await options.resolveContext(request.headers);
    if (!context) {
      return reply.status(401).send({ error: "UNAUTHENTICATED" });
    }
    const body = (request.body ?? {}) as { tool?: string; arguments?: Record<string, unknown> };
    const tool = body.tool ? toolMap.get(body.tool) : undefined;
    if (!tool) {
      return reply.status(404).send({ error: "UNKNOWN_TOOL" });
    }
    const handler = options.handlers[tool.name];
    if (!handler) {
      return reply.status(404).send({ error: "HANDLER_NOT_FOUND" });
    }

    try {
      const { result, audit } = invokeScopedAgentTool(
        tool,
        context,
        body.arguments ?? {},
        () => handler(body.arguments ?? {}),
      );
      await options.pool.query(
        `INSERT INTO platform_agent_audit_logs
           (id, installation_id, application_id, tenant_id, principal_id, tool_name, approved, outcome)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'ALLOWED')`,
        [
          `audit_${randomUUID()}`,
          context.installationId,
          context.applicationId,
          context.tenantId,
          audit.principalId,
          audit.tool,
          Boolean(context.approvedToolCalls?.has(tool.name)),
        ],
      );
      return reply.send({ ok: true, result, audit });
    } catch (err) {
      if (err instanceof AgentAuthorizationError) {
        await options.pool.query(
          `INSERT INTO platform_agent_audit_logs
             (id, installation_id, application_id, tenant_id, principal_id, tool_name, approved, outcome)
           VALUES ($1, $2, $3, $4, $5, $6, false, $7)`,
          [
            `audit_${randomUUID()}`,
            context.installationId,
            context.applicationId,
            context.tenantId,
            context.principalId,
            tool.name,
            err.code,
          ],
        );
        const status = err.code === "QUOTA_EXCEEDED" ? 429 : 403;
        return reply.status(status).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });
}
