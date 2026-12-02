# Server bundle attribution (#243, first slice)

This is opt-in build evidence, **not** a complete CycloneDX SBOM or a release gate.
The ordinary production bundle command is unchanged. No Dockerfile, publication
workflow, dependency, runtime or database contract changes in this slice.

From the repository root, after installing with the pinned Node/pnpm versions and
`pnpm install --frozen-lockfile`, build the plugin SDK and run:

```sh
pnpm --filter @vibress/plugin-sdk build
node --test scripts/test-server-bundle-inventory.mjs
node scripts/build-production-bundles.mjs --inventory /tmp/vibress-server-inventory.json
```

The evidence file must not already exist. Keep it outside the Docker build context
and the shipped `dist` directories. This captures all ten configured esbuild
outputs, including operator tools and duplicate API/worker entrypoints. Use the
image's actual copied outputs when selecting which records apply to each image.

The versioned JSON records each output's SHA-256, byte length, package name and
version from the installed manifest, package kind, opaque installed-instance
locator fingerprint, positive emitted-byte attribution and non-builtin externals.
Zero-byte contributions do not establish shipped code. Native Argon2 remains an
external and must be accounted for by native/runtime inventory. The lockfile hash
identifies the observed lockfile; it does **not** establish a verified package
resolution, integrity or installed file provenance. Raw input paths and esbuild
metafiles are not exported. The collector rejects unknown input paths, missing
identities, unexpected externals and missing or inconsistent output metadata.

## Remaining release blockers

- Run on the actual pinned toolchain, verify all real esbuild inputs and output
  records (including emitted `ws`/Fastify where present), and verify installed
  identities against the lock graph and integrity metadata. The local fixture
  tests do not run esbuild, pnpm or real Vibress builds.
- Identify dynamic runtime loads, vendored code, generated workspace artifacts,
  package licenses and native dependencies. Instance fingerprints identify
  locations only, not package contents or verified peer resolutions.
- Add Vite/Rollup and Next.js attribution; reconcile with filesystem/native
  inventory, validate CycloneDX and verify output hashes against the exact OCI
  platform image bytes for both architectures. A digest taken at capture time
  cannot by itself prove the output was not modified before capture.
- Enforce completeness in a fail-closed, versioned release evidence pipeline,
  rerun all applicable CI and native image gates, and obtain independent review.
  Neither this file nor its generated evidence authorizes GHCR publication or
  replaces the current scanner, audit, provenance or signing gates.
