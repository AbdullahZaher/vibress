import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import {
  M04RuntimeError,
  validateCustomRouteRequest,
  type CrudOperationDescriptor,
  type M04PrincipalScope,
  type M04RuntimeActivation,
} from "@vibress/schema-engine";

export interface PlatformCrudRouteOptions {
  readonly pool: Pool;
  readonly runtimeActivation?: M04RuntimeActivation;
  readonly operations: readonly CrudOperationDescriptor[];
  readonly allowedOrigins: readonly string[];
  readonly resolveScope: (request: FastifyRequest) => Promise<M04PrincipalScope | null>;
}

function sendError(reply: FastifyReply, status: number, code: string, message: string) {
  return reply.status(status).send({ error: code, message });
}

export function registerPlatformCrudRoutes(
  fastify: FastifyInstance,
  options: PlatformCrudRouteOptions,
): void {
  const activation = options.runtimeActivation ?? "DISABLED";
  const byResourceAction = new Map<string, CrudOperationDescriptor>();
  for (const op of options.operations) {
    byResourceAction.set(`${op.resourceId}:${op.action}`, op);
  }

  const guardRuntime = async (
    request: FastifyRequest,
    reply: FastifyReply,
    resourceId: string,
    action: CrudOperationDescriptor["action"],
  ): Promise<{ op: CrudOperationDescriptor; scope: M04PrincipalScope } | null> => {
    if (activation !== "AUTHORIZED") {
      sendError(reply, 503, "RUNTIME_DISABLED", "M04 Batch 03 Runtime is disabled");
      return null;
    }
    const op = byResourceAction.get(`${resourceId}:${action}`);
    if (!op) {
      sendError(reply, 404, "NOT_FOUND", `unknown operation ${resourceId}:${action}`);
      return null;
    }
    const scope = await options.resolveScope(request);
    if (!scope) {
      sendError(reply, 401, "UNAUTHENTICATED", "authenticated principal required");
      return null;
    }
    try {
      validateCustomRouteRequest(
        op,
        scope,
        request.headers as Record<string, string | undefined>,
        options.allowedOrigins,
      );
    } catch (err) {
      if (err instanceof M04RuntimeError) {
        const status = err.code === "FORBIDDEN" ? 403 : 400;
        sendError(reply, status, err.code, err.message);
        return null;
      }
      throw err;
    }
    return { op, scope };
  };

  const withScopedTx = async <T>(
    scope: M04PrincipalScope,
    fn: (query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>) => Promise<T>,
  ): Promise<T> => {
    const client = await options.pool.connect();
    let destroy = false;
    try {
      await client.query("BEGIN");
      await client.query(`SELECT set_config('vibress.application_id', $1, true)`, [scope.applicationId]);
      await client.query(`SELECT set_config('vibress.tenant_id', $1, true)`, [scope.tenantId ?? ""]);
      const res = await fn((sql, params) => client.query(sql, params));
      const settlement = await client.query("COMMIT");
      if (settlement.command !== "COMMIT") throw new Error("Scoped transaction did not commit");
      return res;
    } catch (err) {
      try {
        const settlement = await client.query("ROLLBACK");
        destroy = settlement.command !== "ROLLBACK";
      } catch {
        // We cannot prove that the transaction and its local authorization
        // settings were cleared. Never hand this session to another request.
        destroy = true;
      }
      throw err;
    } finally {
      client.release(destroy);
    }
  };

  const redactRow = (op: CrudOperationDescriptor, scope: M04PrincipalScope, row: Record<string, unknown>) => {
    const allowedRead = new Set(
      scope.readableFields
        ? op.authorization.readFieldIds.filter((f) => scope.readableFields!.includes(f))
        : op.authorization.readFieldIds,
    );
    const data = (row.data_json ?? {}) as Record<string, unknown>;
    const filtered: Record<string, unknown> = {};
    for (const k of allowedRead) {
      if (k in data) filtered[k] = data[k];
    }
    return { id: row.id, version: row.version, data: filtered };
  };

  fastify.get("/api/platform/v1/:resourceId", async (request, reply) => {
    const { resourceId } = request.params as { resourceId: string };
    const ctx = await guardRuntime(request, reply, resourceId, "list");
    if (!ctx) return;
    const rows = await withScopedTx(ctx.scope, async (q) => {
      const r = await q(
        `SELECT id, version, data_json FROM platform_crm_records
          WHERE application_id = $1 AND tenant_id = $2 AND resource_id = $3
          ORDER BY created_at ASC LIMIT $4`,
        [ctx.scope.applicationId, ctx.scope.tenantId, resourceId, ctx.op.cost.maxRows],
      );
      return r.rows;
    });
    return reply.send({ items: rows.map((r) => redactRow(ctx.op, ctx.scope, r)) });
  });

  fastify.post("/api/platform/v1/:resourceId", async (request, reply) => {
    const { resourceId } = request.params as { resourceId: string };
    const ctx = await guardRuntime(request, reply, resourceId, "create");
    if (!ctx) return;
    const body = (request.body ?? {}) as Record<string, unknown>;
    const allowedWrite = new Set(
      ctx.scope.writableFields
        ? ctx.op.authorization.writeFieldIds.filter((f) => ctx.scope.writableFields!.includes(f))
        : ctx.op.authorization.writeFieldIds,
    );
    for (const key of Object.keys(body)) {
      if (!allowedWrite.has(key)) {
        return sendError(reply, 403, "FIELD_WRITE_DENIED", `field ${key} is not writable`);
      }
    }
    const id = `rec_${randomUUID()}`;
    const row = await withScopedTx(ctx.scope, async (q) => {
      const r = await q(
        `INSERT INTO platform_crm_records (id, application_id, tenant_id, resource_id, version, data_json)
         VALUES ($1, $2, $3, $4, 1, $5::jsonb)
         RETURNING id, version, data_json`,
        [id, ctx.scope.applicationId, ctx.scope.tenantId, resourceId, JSON.stringify(body)],
      );
      return r.rows[0]!;
    });
    return reply.status(201).send(redactRow(ctx.op, ctx.scope, row));
  });

  fastify.patch("/api/platform/v1/:resourceId/:id", async (request, reply) => {
    const { resourceId, id } = request.params as { resourceId: string; id: string };
    const ctx = await guardRuntime(request, reply, resourceId, "update");
    if (!ctx) return;
    const body = (request.body ?? {}) as { version?: number; data?: Record<string, unknown> };
    const data = body.data ?? {};
    const allowedWrite = new Set(
      ctx.scope.writableFields
        ? ctx.op.authorization.writeFieldIds.filter((f) => ctx.scope.writableFields!.includes(f))
        : ctx.op.authorization.writeFieldIds,
    );
    for (const key of Object.keys(data)) {
      if (!allowedWrite.has(key)) {
        return sendError(reply, 403, "FIELD_WRITE_DENIED", `field ${key} is not writable`);
      }
    }
    if (ctx.op.requiresOptimisticConcurrency && typeof body.version !== "number") {
      return sendError(reply, 409, "CONFLICT", "expected version is required for optimistic concurrency");
    }
    const result = await withScopedTx(ctx.scope, async (q) => {
      if (ctx.op.requiresOptimisticConcurrency) {
        const r = await q(
          `UPDATE platform_crm_records
              SET data_json = data_json || $1::jsonb,
                  version = version + 1,
                  updated_at = now()
            WHERE id = $2 AND application_id = $3 AND tenant_id = $4 AND resource_id = $5 AND version = $6
            RETURNING id, version, data_json`,
          [JSON.stringify(data), id, ctx.scope.applicationId, ctx.scope.tenantId, resourceId, body.version],
        );
        if (r.rows[0]) return { status: "updated" as const, row: r.rows[0] };
        const exists = await q(
          `SELECT id FROM platform_crm_records WHERE id = $1 AND application_id = $2 AND tenant_id = $3 AND resource_id = $4`,
          [id, ctx.scope.applicationId, ctx.scope.tenantId, resourceId],
        );
        return exists.rows[0] ? { status: "conflict" as const } : { status: "not_found" as const };
      }
      const r = await q(
        `UPDATE platform_crm_records
            SET data_json = data_json || $1::jsonb,
                version = version + 1,
                updated_at = now()
          WHERE id = $2 AND application_id = $3 AND tenant_id = $4 AND resource_id = $5
          RETURNING id, version, data_json`,
        [JSON.stringify(data), id, ctx.scope.applicationId, ctx.scope.tenantId, resourceId],
      );
      return r.rows[0] ? { status: "updated" as const, row: r.rows[0] } : { status: "not_found" as const };
    });
    if (result.status === "conflict") return sendError(reply, 409, "CONFLICT", "version conflict");
    if (result.status === "not_found") return sendError(reply, 404, "NOT_FOUND", "record not found");
    return reply.send(redactRow(ctx.op, ctx.scope, result.row));
  });

  fastify.delete("/api/platform/v1/:resourceId/:id", async (request, reply) => {
    const { resourceId, id } = request.params as { resourceId: string; id: string };
    const ctx = await guardRuntime(request, reply, resourceId, "delete");
    if (!ctx) return;
    const deleted = await withScopedTx(ctx.scope, async (q) => {
      const r = await q(
        `DELETE FROM platform_crm_records
          WHERE id = $1 AND application_id = $2 AND tenant_id = $3 AND resource_id = $4
          RETURNING id`,
        [id, ctx.scope.applicationId, ctx.scope.tenantId, resourceId],
      );
      return r.rows[0] ?? null;
    });
    if (!deleted) return sendError(reply, 404, "NOT_FOUND", "record not found");
    return reply.send({ deleted: true, id });
  });
}
