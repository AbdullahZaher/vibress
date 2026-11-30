import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import {
  VisualBuilderError,
  applyVisualCollaborationEdit,
  assertVisualAccessibilityAndRtl,
  type VisualAppIr,
} from "@vibress/studio-core";

export interface VisualBuilderContext {
  readonly installationId: string;
  readonly applicationId: string;
  readonly tenantId: string;
  readonly principalId: string;
  readonly permissions: readonly string[];
}

export function registerPlatformVisualBuilderRoutes(
  app: FastifyInstance,
  deps: {
    readonly pool: Pool;
    readonly resolveContext: (headers: Record<string, string | string[] | undefined>) => Promise<VisualBuilderContext | null>;
  },
): void {
  app.get("/api/platform/v1/visual-builder/apps/:appId", async (request, reply) => {
    const ctx = await deps.resolveContext(request.headers);
    if (!ctx) return reply.code(401).send({ error: "UNAUTHORIZED" });
    if (!ctx.permissions.includes("visual_builder.read")) return reply.code(403).send({ error: "FORBIDDEN" });

    const { appId } = request.params as { appId: string };
    const client = await deps.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('vibress.application_id', $1, true)", [ctx.applicationId]);
      await client.query("SELECT set_config('vibress.tenant_id', $1, true)", [ctx.tenantId]);
      const res = await client.query<{ epoch: number; ir_json: VisualAppIr; updated_by: string }>(
        `SELECT epoch, ir_json, updated_by
         FROM platform_visual_app_irs
         WHERE installation_id = $1 AND application_id = $2 AND tenant_id = $3 AND app_id = $4`,
        [ctx.installationId, ctx.applicationId, ctx.tenantId, appId],
      );
      await client.query("COMMIT");
      if (!res.rows[0]) return reply.code(404).send({ error: "NOT_FOUND" });
      return reply.code(200).send(res.rows[0]);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  });

  app.put("/api/platform/v1/visual-builder/apps/:appId", async (request, reply) => {
    const ctx = await deps.resolveContext(request.headers);
    if (!ctx) return reply.code(401).send({ error: "UNAUTHORIZED" });
    if (!ctx.permissions.includes("visual_builder.write")) return reply.code(403).send({ error: "FORBIDDEN" });

    const { appId } = request.params as { appId: string };
    const body = request.body as { expectedEpoch?: number; ir?: VisualAppIr };
    if (!body?.ir || body.ir.appId !== appId) {
      return reply.code(400).send({ error: "INVALID_VISUAL_IR" });
    }
    try {
      assertVisualAccessibilityAndRtl(body.ir);
    } catch (err) {
      if (err instanceof VisualBuilderError) {
        return reply.code(400).send({ error: "VISUAL_VALIDATION_ERROR", message: err.message });
      }
      throw err;
    }

    const client = await deps.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('vibress.application_id', $1, true)", [ctx.applicationId]);
      await client.query("SELECT set_config('vibress.tenant_id', $1, true)", [ctx.tenantId]);

      const existing = await client.query<{ epoch: number; ir_json: VisualAppIr }>(
        `SELECT epoch, ir_json
         FROM platform_visual_app_irs
         WHERE installation_id = $1 AND application_id = $2 AND tenant_id = $3 AND app_id = $4
         FOR UPDATE`,
        [ctx.installationId, ctx.applicationId, ctx.tenantId, appId],
      );

      if (!existing.rows[0]) {
        await client.query(
          `INSERT INTO platform_visual_app_irs (installation_id, application_id, tenant_id, app_id, epoch, ir_json, updated_by)
           VALUES ($1, $2, $3, $4, 1, $5::jsonb, $6)`,
          [ctx.installationId, ctx.applicationId, ctx.tenantId, appId, JSON.stringify(body.ir), ctx.principalId],
        );
        await client.query("COMMIT");
        return reply.code(201).send({ status: "APPLIED", epoch: 1, ir: body.ir });
      }

      const collab = applyVisualCollaborationEdit({
        baseIr: existing.rows[0].ir_json,
        baseEpoch: existing.rows[0].epoch,
        expectedEpoch: body.expectedEpoch ?? existing.rows[0].epoch,
        incomingIr: body.ir,
      });
      if (collab.status === "CONFLICT_RECOVERABLE") {
        await client.query("ROLLBACK");
        return reply.code(409).send(collab);
      }

      await client.query(
        `UPDATE platform_visual_app_irs
         SET epoch = $5, ir_json = $6::jsonb, updated_by = $7, updated_at = NOW()
         WHERE installation_id = $1 AND application_id = $2 AND tenant_id = $3 AND app_id = $4`,
        [ctx.installationId, ctx.applicationId, ctx.tenantId, appId, collab.epoch, JSON.stringify(collab.ir), ctx.principalId],
      );
      await client.query("COMMIT");
      return reply.code(200).send(collab);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  });
}
