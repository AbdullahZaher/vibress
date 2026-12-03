#!/usr/bin/env node
// Fail-closed GitHub Release publisher with annotated-tag verification (DIST-R02)
// and immutable-asset partial-publication recovery (DIST-R01).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { verifyReleaseDescriptor } from './release-descriptor.mjs';

const SHA_RE = /^[0-9a-f]{40}$/;
const SIGNER_REGEX = '^https://github.com/vibress/vibress/.github/workflows/ghcr-publish.yml@refs/heads/main$';
const OIDC_ISSUER = 'https://token.actions.githubusercontent.com';

function sha256Hex(filePath) {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function requireCond(condition, message) {
  if (!condition) {
    throw new Error(`Release publisher error: ${message}`);
  }
}

export function expectedAssetNames(releaseTag) {
  return [
    'vibress-release-descriptor.json',
    'vibress-release-descriptor.json.pem',
    'vibress-release-descriptor.json.sig',
    `vibress-dist-${releaseTag}.tar.gz`,
    'SHA256SUMS',
    `vibress-cli-${releaseTag}.zip`,
    `vibress-cli-${releaseTag}.zip.pem`,
    `vibress-cli-${releaseTag}.zip.sig`,
    `vibress-cli-${releaseTag}.zip.sha256`,
  ];
}

export function resolveTagCommitSha({ repo, releaseTag, apiGetJson }) {
  const ref = apiGetJson(`repos/${repo}/git/ref/tags/${releaseTag}`);
  let obj = ref?.object;
  let depth = 0;
  while (obj && obj.type === 'tag') {
    requireCond(depth < 8, `tag dereference depth exceeded for ${releaseTag}`);
    requireCond(SHA_RE.test(obj.sha ?? ''), `invalid tag object SHA for ${releaseTag}`);
    const tagObj = apiGetJson(`repos/${repo}/git/tags/${obj.sha}`);
    obj = tagObj?.object;
    depth += 1;
  }
  requireCond(obj?.type === 'commit' && SHA_RE.test(obj.sha ?? ''), `tag ${releaseTag} did not resolve to a commit`);
  return obj.sha;
}

function defaultGhJson(args) {
  const out = execFileSync('gh', args, { encoding: 'utf8' });
  return JSON.parse(out);
}

function defaultApiGetJson(endpoint) {
  return defaultGhJson(['api', endpoint]);
}

function defaultVerifyCosignBlob({ filePath, certPath, sigPath }) {
  execFileSync(
    'cosign',
    [
      'verify-blob',
      '--certificate',
      certPath,
      '--signature',
      sigPath,
      '--certificate-identity-regexp',
      SIGNER_REGEX,
      '--certificate-oidc-issuer',
      OIDC_ISSUER,
      filePath,
    ],
    { stdio: 'inherit' },
  );
}

export function reconcileAndPublishRelease({
  repo,
  releaseTag,
  expectedSha,
  expectedVersion,
  composePath,
  stageDir,
  buildFreshAssets,
  getRelease,
  apiGetJson = defaultApiGetJson,
  downloadAsset,
  createRelease,
  uploadAssets,
  verifyCosignBlob = defaultVerifyCosignBlob,
}) {
  requireCond(SHA_RE.test(expectedSha ?? ''), 'expectedSha must be a 40-char commit SHA');
  const assetNames = expectedAssetNames(releaseTag);
  const existing = getRelease(releaseTag);

  if (!existing) {
    buildFreshAssets(stageDir);
    const assetPaths = assetNames.map((name) => path.join(stageDir, name));
    for (const p of assetPaths) {
      requireCond(fs.existsSync(p), `missing freshly built asset: ${path.basename(p)}`);
    }
    createRelease(releaseTag, assetPaths);
    return { mode: 'fresh', uploaded: assetNames };
  }

  // DIST-R02: Always resolve the actual release tag (including annotated tags) to its commit SHA.
  const resolvedTagCommit = resolveTagCommitSha({ repo, releaseTag, apiGetJson });
  requireCond(
    resolvedTagCommit === expectedSha,
    `existing release tag ${releaseTag} resolves to ${resolvedTagCommit}, expected ${expectedSha}`,
  );
  if (SHA_RE.test(existing.targetCommitish ?? '')) {
    requireCond(
      existing.targetCommitish === expectedSha,
      `existing release targetCommitish ${existing.targetCommitish} !== ${expectedSha}`,
    );
  }

  // DIST-R01: Resume using ONLY the original immutable signed asset set.
  // Never regenerate timestamps, certificates, or signatures during recovery.
  const existingNames = new Set((existing.assets ?? []).map((a) => a.name));
  const mandatorySigned = [
    'vibress-release-descriptor.json',
    'vibress-release-descriptor.json.pem',
    'vibress-release-descriptor.json.sig',
    `vibress-dist-${releaseTag}.tar.gz`,
    `vibress-cli-${releaseTag}.zip`,
    `vibress-cli-${releaseTag}.zip.pem`,
    `vibress-cli-${releaseTag}.zip.sig`,
  ];
  for (const name of mandatorySigned) {
    requireCond(
      existingNames.has(name),
      `cannot resume interrupted release ${releaseTag}: missing immutable signed asset ${name}`,
    );
  }

  fs.mkdirSync(stageDir, { recursive: true });
  for (const name of assetNames) {
    if (existingNames.has(name)) {
      downloadAsset(releaseTag, name, stageDir);
      requireCond(fs.existsSync(path.join(stageDir, name)), `failed to download existing asset ${name}`);
    }
  }

  const descPath = path.join(stageDir, 'vibress-release-descriptor.json');
  const distPath = path.join(stageDir, `vibress-dist-${releaseTag}.tar.gz`);
  const cliPath = path.join(stageDir, `vibress-cli-${releaseTag}.zip`);

  verifyCosignBlob({
    filePath: descPath,
    certPath: `${descPath}.pem`,
    sigPath: `${descPath}.sig`,
  });
  verifyCosignBlob({
    filePath: cliPath,
    certPath: `${cliPath}.pem`,
    sigPath: `${cliPath}.sig`,
  });

  const desc = verifyReleaseDescriptor({
    descriptorPath: descPath,
    composePath,
    expectedVersion,
    bundlePath: distPath,
    cliArchivePath: cliPath,
  });
  requireCond(desc.revision === expectedSha, `descriptor revision ${desc.revision} !== ${expectedSha}`);

  const expectedSums = `${sha256Hex(distPath)}  vibress-dist-${releaseTag}.tar.gz\n${sha256Hex(descPath)}  vibress-release-descriptor.json\n`;
  const expectedCliSum = `${sha256Hex(cliPath)}  vibress-cli-${releaseTag}.zip\n`;

  const sumsPath = path.join(stageDir, 'SHA256SUMS');
  const cliSumPath = path.join(stageDir, `vibress-cli-${releaseTag}.zip.sha256`);

  const missingToUpload = [];
  if (existingNames.has('SHA256SUMS')) {
    requireCond(fs.readFileSync(sumsPath, 'utf8') === expectedSums, 'existing SHA256SUMS does not match verified immutable assets');
  } else {
    fs.writeFileSync(sumsPath, expectedSums, 'utf8');
    missingToUpload.push(sumsPath);
  }

  if (existingNames.has(`vibress-cli-${releaseTag}.zip.sha256`)) {
    requireCond(
      fs.readFileSync(cliSumPath, 'utf8') === expectedCliSum,
      `existing vibress-cli-${releaseTag}.zip.sha256 does not match verified CLI archive`,
    );
  } else {
    fs.writeFileSync(cliSumPath, expectedCliSum, 'utf8');
    missingToUpload.push(cliSumPath);
  }

  if (missingToUpload.length > 0) {
    uploadAssets(releaseTag, missingToUpload);
  }
  return { mode: 'resumed', uploaded: missingToUpload.map((p) => path.basename(p)) };
}

function isMainModule(metaUrl, entryArg) {
  if (!entryArg) return false;
  try {
    return metaUrl === pathToFileURL(fs.realpathSync(entryArg)).href;
  } catch {
    return metaUrl === pathToFileURL(path.resolve(entryArg)).href;
  }
}

if (isMainModule(import.meta.url, process.argv[1])) {
  const [, , mode, releaseTag, expectedSha, composePath, stageDir] = process.argv;
  const repo = process.env.GITHUB_REPOSITORY || 'vibress/vibress';
  if (mode === 'check-resume') {
    const existing = (() => {
      try {
        return defaultGhJson(['release', 'view', releaseTag, '--json', 'targetCommitish,assets']);
      } catch {
        return null;
      }
    })();
    if (!existing) {
      console.log('FRESH_RELEASE_REQUIRED');
      process.exit(0);
    }
    const result = reconcileAndPublishRelease({
      repo,
      releaseTag,
      expectedSha,
      expectedVersion: releaseTag.replace(/^v/, ''),
      composePath,
      stageDir,
      buildFreshAssets: () => {
        throw new Error('Unexpected buildFreshAssets call during recovery');
      },
      getRelease: () => existing,
      downloadAsset: (tag, name, dir) => {
        execFileSync('gh', ['release', 'download', tag, '--pattern', name, '--dir', dir], { stdio: 'inherit' });
      },
      createRelease: () => {
        throw new Error('Unexpected createRelease call during recovery');
      },
      uploadAssets: (tag, paths) => {
        execFileSync('gh', ['release', 'upload', tag, ...paths], { stdio: 'inherit' });
      },
    });
    console.log(JSON.stringify(result));
  } else if (mode === 'publish-fresh') {
    const assetPaths = expectedAssetNames(releaseTag).map((name) => path.join(stageDir, name));
    for (const p of assetPaths) {
      requireCond(fs.existsSync(p), `missing freshly built asset: ${path.basename(p)}`);
    }
    execFileSync(
      'gh',
      [
        'release',
        'create',
        releaseTag,
        ...assetPaths,
        '--target',
        expectedSha,
        '--title',
        `Vibress ${releaseTag}`,
        '--notes',
        `Signed release assets for ${releaseTag} (${expectedSha}).`,
      ],
      { stdio: 'inherit' },
    );
  } else {
    console.error('Usage: node scripts/release-publisher.mjs <check-resume|publish-fresh> <tag> <sha> <composePath> <stageDir>');
    process.exit(2);
  }
}
