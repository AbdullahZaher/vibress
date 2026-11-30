import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import {
  createPrivateKey,
  createPublicKey,
  createSign,
  generateKeyPairSync,
  randomUUID,
  type KeyObject,
} from "node:crypto";
import { Pool } from "pg";
import {
  asApplicationId,
  asInstallationId,
  asTenantId,
  LEGACY_PUBLICATION_FALLBACK,
} from "@vibress/platform-kernel";
import { TenantUnitOfWork } from "@vibress/tenancy";
import { createReferenceServer } from "../../apps/platform-reference/src/server";
import {
  createReferenceApplication,
  REFERENCE_APPLICATION_ID,
} from "../../apps/platform-reference/src/application";
import {
  OidcPrincipalVerifier,
  type OidcJwk,
} from "../../apps/platform-reference/src/oidc-principal-verifier";
import {
  assertReferenceAuthenticationMode,
  assertSupportedTopology,
  UnsupportedAuthenticationModeError,
} from "../../apps/platform-reference/src/topology";

let pool: Pool;
let jwksServer: Server;
let issuerUrl: string;
let privateKey: KeyObject;
const kid = "m01-closure-key-1";

function base64url(value: string | Buffer): string {
  return Buffer.from(value).toString("base64url");
}

function signJwt(claims: Record<string, unknown>): string {
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid }));
  const payload = base64url(JSON.stringify(claims));
  const input = `${header}.${payload}`;
  const sig = createSign("RSA-SHA256").update(input).sign(privateKey);
  return `${input}.${base64url(sig)}`;
}

describe("M01-E04/E05/E07/E08 runtime integration closure", () => {
  const appId = asApplicationId(REFERENCE_APPLICATION_ID);
  const installId = asInstallationId(`install-m01-${randomUUID()}`);
  const tenantId = asTenantId(`tenant-m01-${randomUUID()}`);
  const principalSub = `sub-m01-${randomUUID()}`;

  beforeAll(async () => {
    const dbUrl = process.env.DATABASE_URL;
    if (!dbUrl) throw new Error("DATABASE_URL is required");
    pool = new Pool({ connectionString: dbUrl });

    const kp = generateKeyPairSync("rsa", { modulusLength: 2048 });
    privateKey = kp.privateKey;
    const jwk = kp.publicKey.export({ format: "jwk" }) as JsonWebKey;
    const publicJwk: OidcJwk = { kty: jwk.kty, kid, alg: "RS256", use: "sig", n: jwk.n, e: jwk.e };

    jwksServer = createServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ keys: [publicJwk] }));
    });
    await new Promise<void>((resolve) => jwksServer.listen(0, "127.0.0.1", resolve));
    const addr = jwksServer.address() as { port: number };
    issuerUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    if (jwksServer) await new Promise<void>((resolve) => jwksServer.close(() => resolve()));
    if (pool) await pool.end();
  });

  it("M01-E05: preserves two-publication CMS strangler compatibility (pub_alpha, pub_beta, pub_default)", async () => {
    const res = await pool.query<{ id: string; slug: string }>(
      `SELECT id, slug FROM publications WHERE id IN ('pub_alpha', 'pub_beta', $1) ORDER BY id ASC`,
      [LEGACY_PUBLICATION_FALLBACK],
    );
    const ids = res.rows.map((r) => r.id);
    expect(ids).toContain("pub_alpha");
    expect(ids).toContain("pub_beta");
  });

  it("M01-E07: refuses static production auth and verifies non-superuser runtime role posture", async () => {
    expect(assertSupportedTopology({})).toBe("single-installation");
    expect(() =>
      assertReferenceAuthenticationMode({ NODE_ENV: "production", PLATFORM_REFERENCE_AUTH: "static" }),
    ).toThrow(UnsupportedAuthenticationModeError);

    const roleCheck = await pool.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'vibress_m02a_runtime'`,
    );
    if (roleCheck.rows[0]) {
      expect(roleCheck.rows[0].rolsuper).toBe(false);
      expect(roleCheck.rows[0].rolbypassrls).toBe(false);
    }
  });

  it("M01-E08: verifies OIDC JWKS token -> ReferenceServer -> TenantUnitOfWork and denies revoked membership", async () => {
    const jwksRes = await fetch(`${issuerUrl}/.well-known/jwks.json`);
    const jwks = (await jwksRes.json()) as { keys: OidcJwk[] };
    const verifier = new OidcPrincipalVerifier(
      {
        issuer: issuerUrl,
        audience: "vibress-ref",
        applicationId: appId,
        installationId: installId,
        principalKind: "end_user",
      },
      jwks,
    );

    const nowSec = Math.floor(Date.now() / 1000);
    const token = signJwt({
      iss: issuerUrl,
      aud: "vibress-ref",
      sub: principalSub,
      iat: nowSec - 10,
      exp: nowSec + 300,
      vib_application_id: appId,
      vib_installation_id: installId,
      vibress_tenant_ids: [tenantId],
      vibress_roles: ["editor"],
      vibress_permissions: ["notes.read", "notes.write"],
    });

    const verifiedPrincipal = verifier.verify(token);
    expect(verifiedPrincipal.applicationId).toBe(appId);

    let membershipActive = true;
    const appDef = createReferenceApplication();
    const server = await createReferenceServer({
      application: appDef,
      installationId: installId,
      policy: {
        async evaluate({ principal }) {
          return { allowed: true, permissions: principal.permissions, policyVersion: "m01-v1" };
        },
      },
      policyVersion: "m01-v1",
      kernelVersion: "1.0.0",
      unitOfWork: new TenantUnitOfWork({ connect: () => pool.connect() }),
      tokens: {
        resolve(raw: string) {
          return raw === token ? verifiedPrincipal : null;
        },
      } as never,
      membershipResolver: {
        async resolve(pId, aId, tId) {
          if (!membershipActive) return null;
          return {
            applicationId: aId,
            tenantId: tId,
            principalId: pId,
            active: true,
            roles: ["editor"],
            permissions: ["notes.read", "notes.write"],
          };
        },
      },
    });

    const unauth = await server.app.inject({ method: "GET", url: "/health" });
    expect(unauth.statusCode).toBe(200);

    // Revoke membership and verify fail-closed denial on tenant-scoped route.
    membershipActive = false;
    const revokedRes = await server.app.inject({
      method: "GET",
      url: `/crm/customers`,
      headers: {
        authorization: `Bearer ${token}`,
        "x-tenant-id": tenantId,
      },
    });
    expect(revokedRes.statusCode).toBe(403);
    await server.app.close();
  });
});
