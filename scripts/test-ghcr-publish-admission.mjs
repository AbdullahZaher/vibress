import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { verifyPromotionArtifacts, verifyPublishAdmission } from './ghcr-publish-admission.mjs';

const REV = 'a'.repeat(40);
const BASE_ENV = {
  repository: 'vibress/vibress',
  ref: 'refs/heads/main',
  refProtected: 'true',
  githubSha: REV,
  expectedSha: REV,
  approvedSha: REV,
  environmentSha: REV,
  publishEnabled: 'true',
  releaseTag: 'v1.2.0',
  dryRun: false,
};

test('admits exact protected production release with matching pins', () => {
  const res = verifyPublishAdmission(BASE_ENV);
  assert.equal(res.mode, 'production');
  assert.equal(res.updateLatestTag, true);
});

test('disables latest tag update for prerelease tags and dry-run rehearsals', () => {
  assert.equal(verifyPublishAdmission({ ...BASE_ENV, releaseTag: 'v1.2.0-rc.1' }).updateLatestTag, false);
  assert.equal(
    verifyPublishAdmission({ ...BASE_ENV, publishEnabled: 'false', refProtected: 'false', dryRun: true }).mode,
    'rehearsal',
  );
});

test('fails closed on missing approval, unprotected ref, mismatched SHA, or mutable tag', () => {
  assert.throws(() => verifyPublishAdmission({ ...BASE_ENV, publishEnabled: 'false' }), /GHCR_PUBLISH_ENABLED/);
  assert.throws(() => verifyPublishAdmission({ ...BASE_ENV, refProtected: 'false' }), /unprotected ref/);
  assert.throws(() => verifyPublishAdmission({ ...BASE_ENV, environmentSha: 'b'.repeat(40) }), /ENVIRONMENT_APPROVED_SHA/);
  assert.throws(() => verifyPublishAdmission({ ...BASE_ENV, releaseTag: 'latest' }), /invalid semver/);
  assert.throws(() => verifyPublishAdmission({ ...BASE_ENV, repository: 'fork/vibress' }), /unexpected repository/);
});

test('verifies bound promotion plan and 12 platform SBOMs', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ghcr-admit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const plan = {
    schemaVersion: 1,
    revision: REV,
    images: ['api', 'worker', 'web', 'admin', 'portal', 'gateway'].map((c) => ({
      component: c,
      proposedRepository: `ghcr.io/vibress/${c}`,
      index: `sha256:${'d'.repeat(64)}`,
      manifests: [
        { platform: { os: 'linux', architecture: 'amd64' }, digest: `sha256:${'b'.repeat(64)}` },
        { platform: { os: 'linux', architecture: 'arm64' }, digest: `sha256:${'c'.repeat(64)}` },
      ],
    })),
  };
  const planPath = path.join(dir, 'promotion-plan.json');
  fs.writeFileSync(planPath, JSON.stringify(plan));
  const planDigest = `sha256:${createHash('sha256').update(fs.readFileSync(planPath)).digest('hex')}`;
  const sbomPath = path.join(dir, 'sbom-evidence.json');
  fs.writeFileSync(
    sbomPath,
    JSON.stringify({
      schemaVersion: 1,
      revision: REV,
      promotionPlan: planDigest,
      platformEvidence: Array.from({ length: 12 }, (_, i) => ({ index: i })),
    }),
  );
  const res = verifyPromotionArtifacts({ planPath, sbomEvidencePath: sbomPath, expectedRevision: REV });
  assert.equal(res.verified, true);
  assert.equal(res.imageCount, 6);
  assert.equal(res.platformSbomCount, 12);
});
