#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
INSTALLER="${ROOT_DIR}/scripts/install.sh"
TMP_BASE="$(mktemp -d)"
trap 'rm -rf "$TMP_BASE"' EXIT

echo "1. Fresh dry-run installation"
DIR1="${TMP_BASE}/fresh"
bash "$INSTALLER" --dir "$DIR1" --site-url "https://press.example.org" --non-interactive --dry-run
test -f "${DIR1}/.env"
ORIG_PASS="$(grep '^POSTGRES_PASSWORD=' "${DIR1}/.env")"

echo "2. Repeat execution preserves existing secrets"
bash "$INSTALLER" --dir "$DIR1" --site-url "https://other.example.org" --non-interactive --dry-run
NEW_PASS="$(grep '^POSTGRES_PASSWORD=' "${DIR1}/.env")"
test "$ORIG_PASS" = "$NEW_PASS"

echo "3. Invalid site-url fails closed"
if bash "$INSTALLER" --dir "$DIR1" --site-url "not-a-url" --non-interactive --dry-run 2>/dev/null; then
  echo "Expected invalid site-url to fail" >&2
  exit 1
fi

echo "4. Insufficient disk space fails closed"
if bash "$INSTALLER" --dir "${TMP_BASE}/diskfail" --min-disk-gb 999999 --non-interactive --dry-run 2>/dev/null; then
  echo "Expected insufficient disk check to fail" >&2
  exit 1
fi

echo "5. Corrupted artifact checksum fails closed"
ART_DIR="${TMP_BASE}/artifacts"
mkdir -p "$ART_DIR"
printf 'hello\n' > "${ART_DIR}/release.json"
if command -v sha256sum >/dev/null 2>&1; then
  (cd "$ART_DIR" && sha256sum release.json > SHA256SUMS)
else
  (cd "$ART_DIR" && shasum -a 256 release.json > SHA256SUMS)
fi
printf 'corrupted\n' > "${ART_DIR}/release.json"
if bash "$INSTALLER" --dir "${TMP_BASE}/badsum" --checksums "${ART_DIR}/SHA256SUMS" --non-interactive --dry-run 2>/dev/null; then
  echo "Expected corrupted checksum to fail" >&2
  exit 1
fi

echo "6. Missing signature fails closed when --verify-signatures is set"
if bash "$INSTALLER" --dir "${TMP_BASE}/nosig" --verify-signatures --manifest "${ART_DIR}/release.json" --non-interactive --dry-run 2>/dev/null; then
  echo "Expected missing signature to fail" >&2
  exit 1
fi

echo "7. Multi-line --site-url and invalid --version fail closed"
if bash "$INSTALLER" --dir "${TMP_BASE}/inj" --site-url $'https://press.example.org\nVIBRESS_ENCRYPTION_KEY=evil' --non-interactive --dry-run 2>/dev/null; then
  echo "Expected multi-line site-url to fail" >&2
  exit 1
fi
if bash "$INSTALLER" --dir "${TMP_BASE}/badver" --version "1.2.0;id" --non-interactive --dry-run 2>/dev/null; then
  echo "Expected invalid version to fail" >&2
  exit 1
fi

echo "All installer verification matrix checks passed."
