import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { buildReleaseDescriptor, verifyReleaseDescriptor } from './release-descriptor.mjs';

const REV = 'a'.repeat(40);
const COMPONENTS = ['api', 'worker', 'web', 'admin', 'portal', 'gateway'];

test('builds and verifies cryptographically bound release descriptor', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rel-desc-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const composePath = path.join(dir, 'compose.dist.yml');
  fs.writeFileSync(composePath, 'services:\n  api:\n    image: ghcr.io/vibress/api@sha256:...\n');
  const planPath = path.join(dir, 'promotion-plan.json');
  const readBack = Object.fromEntries(COMPONENTS.map((c, i) => [c, `sha256:${String(i).repeat(64)}`]));
  fs.writeFileSync(
    planPath,
    JSON.stringify({
      schemaVersion: 1,
      revision: REV,
      version: '1.2.0',
      images: COMPONENTS.map((c) => ({ component: c, index: readBack[c] })),
    }),
  );
  const sbomPath = path.join(dir, 'supply-chain-evidence.json');
  fs.writeFileSync(sbomPath, JSON.stringify({ schemaVersion: 1, revision: REV }));

  const bundlePath = path.join(dir, 'vibress-dist-v1.2.0.tar.gz');
  fs.writeFileSync(bundlePath, 'fake-tarball-content');

  const desc = buildReleaseDescriptor({
    planPath,
    sbomEvidencePath: sbomPath,
    composePath,
    releaseTag: 'v1.2.0',
    readBackDigests: readBack,
    bundlePath,
  });
  const descPath = path.join(dir, 'vibress-release-descriptor.json');
  fs.writeFileSync(descPath, JSON.stringify(desc, null, 2));

  const verified = verifyReleaseDescriptor({ descriptorPath: descPath, composePath, expectedVersion: '1.2.0', bundlePath });
  assert.equal(verified.images.api, readBack.api);
  assert.equal(verified.distBundleSha256, desc.distBundleSha256);

  // Tamper bundle -> must fail closed
  fs.writeFileSync(bundlePath, 'tampered-tarball-content');
  assert.throws(
    () => verifyReleaseDescriptor({ descriptorPath: descPath, composePath, expectedVersion: '1.2.0', bundlePath }),
    /distribution bundle SHA-256 mismatch/,
  );

  // Tamper compose.dist.yml -> must fail closed
  fs.writeFileSync(composePath, 'services:\n  api:\n    image: evil:latest\n');
  assert.throws(
    () => verifyReleaseDescriptor({ descriptorPath: descPath, composePath, expectedVersion: '1.2.0' }),
    /compose\.dist\.yml SHA-256 mismatch/,
  );
});
