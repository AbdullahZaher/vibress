# Container distribution — candidate validation and release gates

Status: **validation only; no production image distribution is authorized**.

The existing source-based deployment (`compose.prod.yml` and
`scripts/deploy-production.sh`) remains canonical. This change adds a read-only
validation workflow, not a replacement installation method. The temporary
same-repository integration PR trigger is for candidate evidence only; remove
it before a permanent merge. Manual dispatch remains the normal intended mode.

## Component mapping

| Candidate image | Dockerfile | Additional argument | Proposed GHCR package |
| --- | --- | --- | --- |
| api | `docker/api.Dockerfile` | `VIBRESS_VERSION`, `GIT_SHA` | `ghcr.io/vibress/api` |
| worker | `docker/worker.Dockerfile` | `VIBRESS_VERSION`, `GIT_SHA` | `ghcr.io/vibress/worker` |
| web | `docker/web.Dockerfile` | — | `ghcr.io/vibress/web` |
| admin | `docker/spa.Dockerfile` | `APP=admin` | `ghcr.io/vibress/admin` |
| portal | `docker/spa.Dockerfile` | `APP=portal` | `ghcr.io/vibress/portal` |
| gateway | `docker/gateway.Dockerfile` | — | `ghcr.io/vibress/gateway` |

The `migrate` service must use the exact API image digest in a future
image-based deployment; it is not a seventh independently built image.
PostgreSQL and Redis continue to use their existing upstream images.

## Candidate validation

The temporary integration PR checks the actual GitHub-generated merge checkout
with `GITHUB_SHA` recorded in each candidate image. Evidence applies only to
that exact source revision; re-run on the final merged/release candidate.

Once the workflow exists on the default branch, use **Actions → Container
 distribution validation → Run workflow** and select the candidate ref. The
workflow checks the actual checkout SHA and requires the existing production
dependency audit threshold (`moderate`). An audit failure blocks the entire
matrix. The six components build and scan independently on native AMD64 and
ARM64 GitHub-hosted runners (12 jobs, at most four concurrent).

Each job loads one image into its ephemeral Docker engine, checks its platform
and revision, and fails on HIGH or CRITICAL findings, including unfixed ones.
The job summary records the local image ID. This is not a registry digest,
SBOM, signed attestation, or evidence that the stack boots. No registry login,
package-write permission, OIDC token, release tag, or publication is involved.

## Required before publication (not implemented by this workflow)

- Resolve the current production dependency audit findings and pass all existing
  mandatory CI/release gates on the exact candidate SHA; no severity waiver or
  skipped test substitutes for success. Obtain independent review and owner
  authorization under the repository's release policy.
- Verify GHCR package names, visibility, repository linkage and least-privilege
  publishing permissions. Pin and review publishing actions and base images;
  no long-lived credentials in build arguments or logs.
- Build release candidates once, generate SBOM and provenance, scan those exact
  platform manifests, and promote the same digests without rebuilding. Publish
  immutable multi-platform indexes with version and revision metadata, signed
  by an approved identity. Verify both signature policy and digest references
  from a clean unauthenticated consumer for public images. Do not use `latest`
  for installation or upgrades. Prevent overwriting a released version.
- Distribute a complete, versioned and verified deployment bundle, including
  Compose configuration, initialization files, environment template, and
  operator lifecycle scripts. Use digest-pinned references and an explicit
  no-build path; retain the existing source-build path. Preserve the current
  database roles, migration ordering, network isolation, volumes, secrets,
  health checks, backup signing, and pre-upgrade backup enforcement.
- Test first-run setup, migration, backup/restore and an upgrade from supported
  releases using the actual pulled images on both architectures. Test missing,
  tampered, wrong-architecture and partially published artifacts; fail closed
  without replacing an existing installation. Rollback must respect database
  schema compatibility and must not automatically revert migrations.

Only after those checks and formal release authorization may a CLI consume the
release bundle. No published GHCR packages or installation commands are implied
by this candidate workflow.
