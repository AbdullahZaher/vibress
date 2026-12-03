import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { buildReleaseDescriptor } from './release-descriptor.mjs';
import { expectedAssetNames, reconcileAndPublishRelease, resolveTagCommitSha } from './release-publisher.mjs';

const REV = 'a'.repeat(40);
const OTHER_REV = 'b'.repeat(40);
const COMPONENTS = ['api', 'worker', 'web', 'admin', 'portal', 'gateway'];

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function makeFixture(dir) {
  const composePath = path.join(dir, 'compose.dist.yml');
  fs.writeFileSync(composePath, 'services:\n  api:\n    image: ghcr.io/vibress/api@sha256:' + '1'.repeat(64) + '\n');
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

  const originDir = path.join(dir, 'origin');
  fs.mkdirSync(originDir);
  const distPath = path.join(originDir, 'vibress-dist-v1.2.0.tar.gz');
  const cliPath = path.join(originDir, 'vibress-cli-v1.2.0.zip');
  fs.writeFileSync(distPath, 'dist-bytes');
  fs.writeFileSync(cliPath, 'cli-bytes');

  const desc = buildReleaseDescriptor({
    planPath,
    sbomEvidencePath: sbomPath,
    composePath,
    releaseTag: 'v1.2.0',
    readBackDigests: readBack,
    bundlePath: distPath,
    cliArchivePath: cliPath,
  });
  const descPath = path.join(originDir, 'vibress-release-descriptor.json');
  fs.writeFileSync(descPath, JSON.stringify(desc, null, 2) + '\n');
  fs.writeFileSync(`${descPath}.pem`, 'cert-desc');
  fs.writeFileSync(`${descPath}.sig`, 'sig-desc');
  fs.writeFileSync(`${cliPath}.pem`, 'cert-cli');
  fs.writeFileSync(`${cliPath}.sig`, 'sig-cli');
  fs.writeFileSync(
    path.join(originDir, 'SHA256SUMS'),
    `${sha256(fs.readFileSync(distPath))}  vibress-dist-v1.2.0.tar.gz\n${sha256(fs.readFileSync(descPath))}  vibress-release-descriptor.json\n`,
  );
  fs.writeFileSync(
    path.join(originDir, 'vibress-cli-v1.2.0.zip.sha256'),
    `${sha256(fs.readFileSync(cliPath))}  vibress-cli-v1.2.0.zip\n`,
  );
  return { composePath, originDir };
}

test('DIST-R02: resolves lightweight and annotated tags to underlying commit SHA', () => {
  assert.equal(
    resolveTagCommitSha({
      repo: 'vibress/vibress',
      releaseTag: 'v1.2.0',
      apiGetJson: () => ({ object: { type: 'commit', sha: REV } }),
    }),
    REV,
  );

  const tagObjSha = 'c'.repeat(40);
  assert.equal(
    resolveTagCommitSha({
      repo: 'vibress/vibress',
      releaseTag: 'v1.2.0',
      apiGetJson: (endpoint) => {
        if (endpoint.includes('/git/ref/tags/')) return { object: { type: 'tag', sha: tagObjSha } };
        if (endpoint.endsWith(tagObjSha)) return { object: { type: 'commit', sha: REV } };
        throw new Error(`unexpected endpoint: ${endpoint}`);
      },
    }),
    REV,
  );
});

test('DIST-R01: interrupted release resumes using original immutable signed assets without regenerating', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rel-pub-resume-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { composePath, originDir } = makeFixture(dir);
  const stageDir = path.join(dir, 'stage');

  // Simulate partial upload: signed assets exist on release, but SHA256SUMS & cli.sha256 were interrupted.
  const onRelease = new Set(
    expectedAssetNames('v1.2.0').filter((n) => n !== 'SHA256SUMS' && n !== 'vibress-cli-v1.2.0.zip.sha256'),
  );
  const uploaded = [];
  const result = reconcileAndPublishRelease({
    repo: 'vibress/vibress',
    releaseTag: 'v1.2.0',
    expectedSha: REV,
    expectedVersion: '1.2.0',
    composePath,
    stageDir,
    buildFreshAssets: () => {
      throw new Error('Must NOT regenerate descriptor/certs/sigs on resume');
    },
    getRelease: () => ({ targetCommitish: REV, assets: [...onRelease].map((name) => ({ name })) }),
    apiGetJson: (ep) =>
      ep.includes('/git/ref/tags/')
        ? { object: { type: 'tag', sha: 'd'.repeat(40) } }
        : { object: { type: 'commit', sha: REV } },
    downloadAsset: (_tag, name, outDir) => fs.copyFileSync(path.join(originDir, name), path.join(outDir, name)),
    createRelease: () => {
      throw new Error('Must NOT recreate existing release');
    },
    uploadAssets: (_tag, paths) => uploaded.push(...paths.map((p) => path.basename(p))),
    verifyCosignBlob: () => {},
  });
  assert.equal(result.mode, 'resumed');
  assert.deepEqual(uploaded.sort(), ['SHA256SUMS', 'vibress-cli-v1.2.0.zip.sha256']);
  // Original descriptor bytes preserved verbatim
  assert.equal(
    fs.readFileSync(path.join(stageDir, 'vibress-release-descriptor.json'), 'utf8'),
    fs.readFileSync(path.join(originDir, 'vibress-release-descriptor.json'), 'utf8'),
  );
});

test('DIST-R01/R02: rejects missing immutable signed asset, tampered checksum, and wrong annotated tag SHA', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rel-pub-fail-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { composePath, originDir } = makeFixture(dir);

  // 1. Wrong annotated tag commit SHA
  assert.throws(
    () =>
      reconcileAndPublishRelease({
        repo: 'vibress/vibress',
        releaseTag: 'v1.2.0',
        expectedSha: REV,
        expectedVersion: '1.2.0',
        composePath,
        stageDir: path.join(dir, 's1'),
        buildFreshAssets: () => {},
        getRelease: () => ({ targetCommitish: 'main', assets: [] }),
        apiGetJson: (ep) =>
          ep.includes('/git/ref/tags/')
            ? { object: { type: 'tag', sha: 'e'.repeat(40) } }
            : { object: { type: 'commit', sha: OTHER_REV } },
        downloadAsset: () => {},
        createRelease: () => {},
        uploadAssets: () => {},
        verifyCosignBlob: () => {},
      }),
    /resolves to b{40}, expected a{40}/,
  );

  // 2. Missing immutable signed asset (.sig)
  assert.throws(
    () =>
      reconcileAndPublishRelease({
        repo: 'vibress/vibress',
        releaseTag: 'v1.2.0',
        expectedSha: REV,
        expectedVersion: '1.2.0',
        composePath,
        stageDir: path.join(dir, 's2'),
        buildFreshAssets: () => {},
        getRelease: () => ({
          targetCommitish: REV,
          assets: expectedAssetNames('v1.2.0')
            .filter((n) => n !== 'vibress-cli-v1.2.0.zip.sig')
            .map((name) => ({ name })),
        }),
        apiGetJson: () => ({ object: { type: 'commit', sha: REV } }),
        downloadAsset: () => {},
        createRelease: () => {},
        uploadAssets: () => {},
        verifyCosignBlob: () => {},
      }),
    /missing immutable signed asset vibress-cli-v1\.2\.0\.zip\.sig/,
  );

  // 3. Mismatched existing SHA256SUMS rejected without overwriting
  assert.throws(
    () =>
      reconcileAndPublishRelease({
        repo: 'vibress/vibress',
        releaseTag: 'v1.2.0',
        expectedSha: REV,
        expectedVersion: '1.2.0',
        composePath,
        stageDir: path.join(dir, 's3'),
        buildFreshAssets: () => {},
        getRelease: () => ({
          targetCommitish: REV,
          assets: expectedAssetNames('v1.2.0').map((name) => ({ name })),
        }),
        apiGetJson: () => ({ object: { type: 'commit', sha: REV } }),
        downloadAsset: (_tag, name, outDir) => {
          if (name === 'SHA256SUMS') {
            fs.writeFileSync(path.join(outDir, name), '0'.repeat(64) + '  evil\n');
          } else {
            fs.copyFileSync(path.join(originDir, name), path.join(outDir, name));
          }
        },
        createRelease: () => {},
        uploadAssets: () => {},
        verifyCosignBlob: () => {},
      }),
    /existing SHA256SUMS does not match/,
  );
});
