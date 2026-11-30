import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import {
  MarketplaceError,
  verifyMarketplaceListing,
  type MarketplaceListing,
} from "@vibress/plugin-core";

export interface PlatformMarketplaceRouteOptions {
  readonly pool: Pool;
  readonly publisherSecret: string;
  readonly resolveOperator?: (
    headers: Readonly<Record<string, string | string[] | undefined>>,
  ) => Promise<{ readonly operatorUserId: string; readonly permissions: readonly string[] } | null>;
}

export function registerPlatformMarketplaceRoutes(
  fastify: FastifyInstance,
  options: PlatformMarketplaceRouteOptions,
): void {
  fastify.post("/api/platform/v1/marketplace/listings", async (request, reply) => {
    const listing = request.body as MarketplaceListing;
    const revPubRes = await options.pool.query<{ publisher_id: string }>(
      `SELECT publisher_id FROM plugin_marketplace_publisher_revocations`,
    );
    const revokedPublishers = new Set(revPubRes.rows.map((r) => r.publisher_id));

    const revExtRes = await options.pool.query<{ plugin_id: string; admission: { version?: string; revokedVersions?: string[] } }>(
      `SELECT plugin_id, admission FROM plugin_marketplace_admissions WHERE revoked = true`,
    );
    const revokedExtensions = new Set<string>();
    const revokedPluginIds = new Set<string>();
    for (const r of revExtRes.rows) {
      revokedPluginIds.add(r.plugin_id);
      if (r.admission?.version) revokedExtensions.add(`${r.plugin_id}@${r.admission.version}`);
      for (const v of r.admission?.revokedVersions ?? []) {
        revokedExtensions.add(`${r.plugin_id}@${v}`);
      }
    }
    if (revokedPluginIds.has(listing.extensionId)) {
      return reply.status(403).send({
        error: "EXTENSION_REVOKED",
        message: `extension ${listing.extensionId} is revoked`,
      });
    }

    try {
      verifyMarketplaceListing(listing, {
        publisherSecret: options.publisherSecret,
        revokedPublishers,
        revokedExtensions,
      });
    } catch (err) {
      if (err instanceof MarketplaceError) {
        return reply.status(403).send({ error: err.code, message: err.message });
      }
      throw err;
    }

    await options.pool.query(
      `INSERT INTO plugin_marketplace_admissions
         (plugin_id, publisher_id, policy_revision, admission, revoked)
       VALUES ($1, $2, 1, $3::jsonb, false)
       ON CONFLICT (plugin_id) DO UPDATE
         SET publisher_id = EXCLUDED.publisher_id,
             policy_revision = plugin_marketplace_admissions.policy_revision + 1,
             admission = EXCLUDED.admission,
             updated_at = now()
       WHERE plugin_marketplace_admissions.revoked = false`,
      [
        listing.extensionId,
        listing.publisherId,
        JSON.stringify({ version: listing.version, sbomSha256: listing.sbomSha256 }),
      ],
    );
    return reply.status(201).send({ admitted: true, extensionId: listing.extensionId });
  });

  fastify.get("/api/platform/v1/marketplace/listings", async (_request, reply) => {
    const res = await options.pool.query(
      `SELECT plugin_id, publisher_id, policy_revision, admission, revoked
         FROM plugin_marketplace_admissions
        WHERE revoked = false
        ORDER BY updated_at DESC LIMIT 50`,
    );
    return reply.send({ items: res.rows });
  });

  fastify.post("/api/platform/v1/marketplace/revoke", async (request, reply) => {
    const operator = options.resolveOperator ? await options.resolveOperator(request.headers) : null;
    if (!operator) {
      return reply.status(401).send({ error: "UNAUTHENTICATED", message: "operator authentication required" });
    }
    if (!operator.permissions.includes("marketplace.revoke")) {
      return reply.status(403).send({ error: "FORBIDDEN", message: "missing marketplace.revoke permission" });
    }
    const body = (request.body ?? {}) as { extensionId?: string; publisherId?: string };
    if (body.publisherId) {
      await options.pool.query(
        `INSERT INTO plugin_marketplace_publisher_revocations (publisher_id, reason, operator_user_id)
         VALUES ($1, 'operator revocation', $2)
         ON CONFLICT (publisher_id) DO NOTHING`,
        [body.publisherId, operator.operatorUserId],
      );
    }
    if (body.extensionId) {
      await options.pool.query(
        `UPDATE plugin_marketplace_admissions SET revoked = true, updated_at = now()
          WHERE plugin_id = $1`,
        [body.extensionId],
      );
    }
    return reply.send({ revoked: true, operatorUserId: operator.operatorUserId });
  });
}
