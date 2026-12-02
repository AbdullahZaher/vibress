// Build-time evidence only. This is not an SBOM, lock-graph verification or attestation.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { isBuiltin } from 'node:module';

const NAME = /^(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+$/;
const VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const sha256 = (value) => `sha256:${createHash('sha256').update(value).digest('hex')}`;

function require(condition, message) {
  if (!condition) throw new Error(`Server bundle inventory: ${message}`);
}

function relativeInside(root, filename) {
  const relative = path.relative(root, filename);
  require(relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative), 'path outside evidence root');
  return relative;
}

function fileInside(root, filename) {
  require(typeof filename === 'string' && filename && !path.isAbsolute(filename) && !filename.includes('\\') && filename.split('/').every((part) => part && part !== '.' && part !== '..'), 'invalid relative file path');
  const physical = fs.realpathSync(path.resolve(root, filename));
  relativeInside(root, physical);
  require(fs.statSync(physical).isFile(), 'expected regular file');
  return physical;
}

function packageIdentity(root, directory, kind, expectedName) {
  const manifestPath = path.join(directory, 'package.json');
  const relative = relativeInside(root, manifestPath).split(path.sep).join('/');
  require(fileInside(root, relative) === manifestPath, 'symlinked package manifest');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  require(typeof manifest.name === 'string' && NAME.test(manifest.name) && typeof manifest.version === 'string' && VERSION.test(manifest.version), 'invalid package identity');
  require(!expectedName || manifest.name === expectedName, 'package name mismatch');
  return {
    kind,
    name: manifest.name,
    version: manifest.version,
    // Retain separate installed instances (including peer variants) without raw paths.
    // This is a locator fingerprint, not package-content integrity.
    instance: sha256(relative),
  };
}

function attributeInput(root, filename) {
  const physical = fileInside(root, filename);
  const parts = relativeInside(root, physical).split(path.sep);
  const index = parts.lastIndexOf('node_modules');
  if (index >= 0) {
    const first = parts[index + 1];
    const depth = first?.startsWith('@') ? 2 : 1;
    const name = parts.slice(index + 1, index + 1 + depth).join('/');
    require(NAME.test(name) && !name.startsWith('.') && parts.length > index + 1 + depth, 'unknown installed package boundary');
    return packageIdentity(root, path.join(root, ...parts.slice(0, index + 1 + depth)), 'npm', name);
  }
  // Match the explicit workspace patterns in pnpm-workspace.yaml, not arbitrary
  // ancestors with package.json. The root scripts belong to the monorepo.
  if (parts[0] === 'scripts' && parts.length > 1) return packageIdentity(root, root, 'workspace');
  const depth = parts[0] === 'apps' ? 2 : parts[0] === 'packages' ? (parts[1] === 'domains' ? 3 : 2) : 0;
  require(depth && parts.length > depth, 'unknown workspace input');
  return packageIdentity(root, path.join(root, ...parts.slice(0, depth)), 'workspace');
}

export function collectServerBundleInventory(rootPath, builds) {
  const root = fs.realpathSync(rootPath);
  require(Array.isArray(builds) && builds.length > 0, 'missing build results');
  const outputs = [];
  const seen = new Set();
  for (const { outfile, metafile } of builds) {
    require(metafile && metafile.inputs && metafile.outputs && Object.keys(metafile.outputs).length === 1 && Object.hasOwn(metafile.outputs, outfile), 'missing or unexpected output metadata');
    require(!seen.has(outfile), 'duplicate output');
    seen.add(outfile);
    const output = metafile.outputs[outfile];
    const physical = fileInside(root, outfile);
    require(physical === path.resolve(root, outfile), 'symlinked output');
    const content = fs.readFileSync(physical);
    require(content.length > 0 && output.bytes === content.length, 'output size mismatch');
    require(output.inputs && Object.keys(output.inputs).length > 0 && Array.isArray(output.imports), 'missing output attribution');
    const packages = new Map();
    let attributedBytes = 0;
    for (const [filename, contribution] of Object.entries(output.inputs)) {
      require(Object.hasOwn(metafile.inputs, filename) && Number.isSafeInteger(contribution?.bytesInOutput) && contribution.bytesInOutput >= 0, 'invalid input contribution');
      if (contribution.bytesInOutput === 0) continue;
      attributedBytes += contribution.bytesInOutput;
      require(attributedBytes <= content.length, 'attributed bytes exceed output size');
      const identity = attributeInput(root, filename);
      const key = JSON.stringify(identity);
      const existing = packages.get(key);
      packages.set(key, { ...identity, bytesInOutput: (existing?.bytesInOutput ?? 0) + contribution.bytesInOutput });
    }
    require(packages.size > 0, 'empty emitted package attribution');
    const externals = new Set();
    for (const entry of output.imports) {
      require(entry?.external === true && typeof entry.path === 'string', 'unexpected output import');
      if (isBuiltin(entry.path)) continue;
      require(entry.path === 'argon2', 'unexpected non-builtin external');
      externals.add(entry.path);
    }
    const sortedPackages = [...packages.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, value]) => value);
    outputs.push({ path: outfile, digest: sha256(content), bytes: content.length, packages: sortedPackages, externalPackages: [...externals].sort() });
  }
  outputs.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return {
    schemaVersion: 1,
    kind: 'unsigned-server-bundle-attribution',
    lockfileDigest: sha256(fs.readFileSync(fileInside(root, 'pnpm-lock.yaml'))),
    outputs,
  };
}

export function writeServerBundleInventory(filename, inventory) {
  fs.writeFileSync(filename, `${JSON.stringify(inventory, null, 2)}\n`, { flag: 'wx' });
}
