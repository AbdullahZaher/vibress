#!/usr/bin/env node
// Fail-closed admission and promotion plan verifier for GHCR publication (#239 / Phase 15).
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const SHA_RE = /^[0-9a-f]{40}$/;
const SEMVER_TAG_RE = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const COMPONENTS = ['api', 'worker', 'web', 'admin', 'portal', 'gateway'];
const ARCHITECTURES = ['amd64', 'arm64'];

function requireCondition(condition, message) {
  if (!condition) throw new Error(`GHCR admission failed: ${message}`);
}

export function verifyPublishAdmission({
  repository,
  ref,
  refProtected,
  githubSha,
  expectedSha,
  approvedSha,
  environmentSha,
  publishEnabled,
  releaseTag,
  dryRun = false,
}) {
  requireCondition(repository === 'vibress/vibress', 'unexpected repository');
  requireCondition(ref === 'refs/heads/main' || ref === `refs/tags/${releaseTag}`, 'invalid ref context');
  requireCondition(SHA_RE.test(githubSha ?? ''), 'invalid githubSha');
  requireCondition(SHA_RE.test(expectedSha ?? ''), 'invalid expectedSha');
  requireCondition(githubSha === expectedSha, 'githubSha != expectedSha');
  requireCondition(SEMVER_TAG_RE.test(releaseTag ?? ''), 'invalid semver releaseTag');

  if (!dryRun) {
    requireCondition(refProtected === 'true', 'unprotected ref cannot publish');
    requireCondition(publishEnabled === 'true', 'GHCR_PUBLISH_ENABLED is not true');
    requireCondition(SHA_RE.test(approvedSha ?? ''), 'invalid GHCR_APPROVED_SHA');
    requireCondition(SHA_RE.test(environmentSha ?? ''), 'invalid GHCR_ENVIRONMENT_APPROVED_SHA');
    requireCondition(approvedSha === githubSha, 'GHCR_APPROVED_SHA mismatch');
    requireCondition(environmentSha === githubSha, 'GHCR_ENVIRONMENT_APPROVED_SHA mismatch');
  }

  const isPrerelease = releaseTag.includes('-');
  return {
    schemaVersion: 1,
    mode: dryRun ? 'rehearsal' : 'production',
    repository,
    revision: githubSha,
    releaseTag,
    updateLatestTag: !isPrerelease && !dryRun,
    components: COMPONENTS,
    architectures: ARCHITECTURES,
  };
}

export function verifyPromotionArtifacts({ planPath, sbomEvidencePath, expectedRevision }) {
  requireCondition(SHA_RE.test(expectedRevision ?? ''), 'invalid expectedRevision');
  const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
  const sbom = JSON.parse(fs.readFileSync(sbomEvidencePath, 'utf8'));

  requireCondition(plan.schemaVersion === 1 && plan.revision === expectedRevision, 'promotion plan revision mismatch');
  requireCondition(sbom.schemaVersion === 1 && sbom.revision === expectedRevision, 'sbom evidence revision mismatch');

  const planSha = `sha256:${createHash('sha256').update(fs.readFileSync(planPath)).digest('hex')}`;
  requireCondition(sbom.promotionPlan === planSha, 'sbom evidence not bound to promotion plan');

  const images = plan.images ?? [];
  requireCondition(images.length === COMPONENTS.length, 'incomplete image set in promotion plan');
  const seenComponents = new Set();
  for (const img of images) {
    requireCondition(COMPONENTS.includes(img.component) && !seenComponents.has(img.component), `invalid/duplicate component: ${img.component}`);
    seenComponents.add(img.component);
    requireCondition(img.proposedRepository === `ghcr.io/vibress/${img.component}`, `unexpected repository: ${img.proposedRepository}`);
    requireCondition(DIGEST_RE.test(img.index ?? ''), `invalid index digest for ${img.component}`);
    const archs = new Set((img.manifests ?? []).map((m) => m.platform?.architecture));
    requireCondition(archs.size === ARCHITECTURES.length && ARCHITECTURES.every((a) => archs.has(a)), `missing architecture for ${img.component}`);
  }

  requireCondition(Array.isArray(sbom.platformEvidence) && sbom.platformEvidence.length === 12, 'expected 12 platform SBOM bindings');
  return {
    verified: true,
    revision: expectedRevision,
    promotionPlanDigest: planSha,
    imageCount: images.length,
    platformSbomCount: sbom.platformEvidence.length,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const mode = process.argv[2];
  if (mode === 'admit') {
    const result = verifyPublishAdmission({
      repository: process.env.GITHUB_REPOSITORY,
      ref: process.env.GITHUB_REF,
      refProtected: process.env.GITHUB_REF_PROTECTED,
      githubSha: process.env.GITHUB_SHA,
      expectedSha: process.env.EXPECTED_SHA,
      approvedSha: process.env.APPROVED_SHA,
      environmentSha: process.env.ENVIRONMENT_SHA,
      publishEnabled: process.env.GHCR_PUBLISH_ENABLED,
      releaseTag: process.env.RELEASE_TAG,
      dryRun: process.env.DRY_RUN === 'true',
    });
    console.log(JSON.stringify(result, null, 2));
  } else if (mode === 'verify-plan') {
    const [, , , planPath, sbomEvidencePath, expectedRevision] = process.argv;
    const result = verifyPromotionArtifacts({ planPath, sbomEvidencePath, expectedRevision });
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.error('Usage: node scripts/ghcr-publish-admission.mjs <admit|verify-plan> ...');
    process.exit(1);
  }
}
