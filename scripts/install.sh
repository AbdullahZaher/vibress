#!/usr/bin/env bash
# Vibress One-Command Production Installer (Phase 17)
# Safe for repeat execution; preserves existing .env and persistent volumes.
set -euo pipefail

INSTALL_DIR="${VIBRESS_INSTALL_DIR:-/opt/vibress}"
SITE_URL="${VIBRESS_SITE_URL:-http://localhost:8080}"
RELEASE_VERSION="${VIBRESS_VERSION:-1.2.0}"
MIN_DISK_GB="${VIBRESS_MIN_DISK_GB:-5}"
MIN_MEM_MB="${VIBRESS_MIN_MEM_MB:-1536}"
NON_INTERACTIVE="false"
DRY_RUN="false"
VERIFY_SIGNATURES="false"
MANIFEST_FILE=""
CHECKSUM_FILE=""

usage() {
  cat <<'EOF'
Usage: install.sh [options]
  --dir <path>              Target installation directory (default: /opt/vibress)
  --site-url <url>          Public site URL (default: http://localhost:8080)
  --version <semver>        Release version (default: 1.2.0)
  --min-disk-gb <n>         Minimum free disk space in GiB (default: 5)
  --min-mem-mb <n>          Minimum memory in MiB (default: 1536)
  --manifest <path>         Path to release manifest JSON to verify
  --checksums <path>        Path to SHA256SUMS file to verify
  --verify-signatures       Require cosign signature verification
  --non-interactive         Do not prompt for input
  --dry-run                 Validate prerequisites, artifacts, and config without starting containers
  -h, --help                Show help
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --dir) INSTALL_DIR="$2"; shift 2 ;;
    --site-url) SITE_URL="$2"; shift 2 ;;
    --version) RELEASE_VERSION="$2"; shift 2 ;;
    --min-disk-gb) MIN_DISK_GB="$2"; shift 2 ;;
    --min-mem-mb) MIN_MEM_MB="$2"; shift 2 ;;
    --manifest) MANIFEST_FILE="$2"; shift 2 ;;
    --checksums) CHECKSUM_FILE="$2"; shift 2 ;;
    --verify-signatures) VERIFY_SIGNATURES="true"; shift ;;
    --non-interactive) NON_INTERACTIVE="true"; shift ;;
    --dry-run) DRY_RUN="true"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

# 1. Validate inputs (reject multi-line / control characters)
case "$SITE_URL" in
  *$'\n'*|*$'\r'*) echo "Invalid --site-url: control characters not allowed" >&2; exit 2 ;;
esac
if ! printf '%s' "$SITE_URL" | grep -Eq '^https?://[A-Za-z0-9._:-]+(/.*)?$'; then
  echo "Invalid --site-url: $SITE_URL" >&2
  exit 2
fi
case "$RELEASE_VERSION" in
  *$'\n'*|*$'\r'*) echo "Invalid --version: control characters not allowed" >&2; exit 2 ;;
esac
if ! printf '%s' "$RELEASE_VERSION" | grep -Eq '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$'; then
  echo "Invalid --version: $RELEASE_VERSION" >&2
  exit 2
fi

# 2. Detect OS and CPU architecture
OS_NAME="$(uname -s)"
ARCH_RAW="$(uname -m)"
case "$OS_NAME" in
  Linux) PLATFORM_OS="linux" ;;
  Darwin) PLATFORM_OS="darwin" ;;
  *) echo "Unsupported operating system: $OS_NAME" >&2; exit 4 ;;
esac

case "$ARCH_RAW" in
  x86_64|amd64) PLATFORM_ARCH="amd64" ;;
  arm64|aarch64) PLATFORM_ARCH="arm64" ;;
  *) echo "Unsupported CPU architecture: $ARCH_RAW" >&2; exit 4 ;;
esac
echo "Detected platform: ${PLATFORM_OS}/${PLATFORM_ARCH}"

# 3. Check prerequisites (Docker, Docker Compose, OpenSSL, Disk, Memory)
if ! command -v docker >/dev/null 2>&1; then
  echo "Docker is required but not installed." >&2
  exit 4
fi
if ! docker compose version >/dev/null 2>&1; then
  echo "Docker Compose v2 is required." >&2
  exit 4
fi
if ! command -v openssl >/dev/null 2>&1; then
  echo "OpenSSL is required to generate cryptographic secrets." >&2
  exit 4
fi

mkdir -p "$INSTALL_DIR"
LOCK_FILE="${INSTALL_DIR}/.vibress-install.lock"
if ! ( set -o noclobber; printf '%s\n' "$$" > "$LOCK_FILE" ) 2>/dev/null; then
  echo "Another installation is already in progress ($LOCK_FILE)." >&2
  exit 3
fi
trap 'rm -f "$LOCK_FILE"' EXIT INT TERM

FREE_KB="$(df -Pk "$INSTALL_DIR" | awk 'NR==2 {print $4}')"
FREE_GB="$((FREE_KB / 1024 / 1024))"
if [ "$FREE_GB" -lt "$MIN_DISK_GB" ]; then
  echo "Insufficient disk space: ${FREE_GB} GiB available, ${MIN_DISK_GB} GiB required." >&2
  exit 4
fi

if [ "$PLATFORM_OS" = "linux" ]; then
  MEM_KB="$(awk '/MemTotal/ {print $2}' /proc/meminfo)"
  MEM_MB="$((MEM_KB / 1024))"
else
  MEM_BYTES="$(sysctl -n hw.memsize)"
  MEM_MB="$((MEM_BYTES / 1024 / 1024))"
fi
if [ "$MEM_MB" -lt "$MIN_MEM_MB" ]; then
  echo "Insufficient memory: ${MEM_MB} MiB available, ${MIN_MEM_MB} MiB required." >&2
  exit 4
fi

# 4. Verify release checksums & signatures if provided
if [ -n "$CHECKSUM_FILE" ]; then
  if [ ! -f "$CHECKSUM_FILE" ]; then
    echo "Missing checksum file: $CHECKSUM_FILE" >&2
    exit 1
  fi
  CHECKSUM_DIR="$(dirname "$CHECKSUM_FILE")"
  if command -v sha256sum >/dev/null 2>&1; then
    (cd "$CHECKSUM_DIR" && sha256sum -c "$(basename "$CHECKSUM_FILE")")
  else
    (cd "$CHECKSUM_DIR" && shasum -a 256 -c "$(basename "$CHECKSUM_FILE")")
  fi
fi

if [ "$VERIFY_SIGNATURES" = "true" ]; then
  if ! command -v cosign >/dev/null 2>&1; then
    echo "cosign is required when --verify-signatures is enabled." >&2
    exit 4
  fi
  if [ -z "$MANIFEST_FILE" ] || [ ! -f "$MANIFEST_FILE" ] || [ ! -f "${MANIFEST_FILE}.sig" ]; then
    echo "Missing signed release manifest or detached signature." >&2
    exit 1
  fi
  if [ -n "${COSIGN_PUBLIC_KEY:-}" ]; then
    cosign verify-blob --key "$COSIGN_PUBLIC_KEY" --signature "${MANIFEST_FILE}.sig" "$MANIFEST_FILE"
  else
    if [ ! -f "${MANIFEST_FILE}.pem" ]; then
      echo "Missing Cosign certificate (${MANIFEST_FILE}.pem) for keyless verification." >&2
      exit 1
    fi
    cosign verify-blob \
      --certificate "${MANIFEST_FILE}.pem" \
      --signature "${MANIFEST_FILE}.sig" \
      --certificate-identity-regexp "^https://github.com/vibress/vibress/.github/workflows/ghcr-publish.yml@refs/(heads/main|tags/v.*)$" \
      --certificate-oidc-issuer "https://token.actions.githubusercontent.com" \
      "$MANIFEST_FILE"
  fi
fi

# 5. Configure .env idempotently (preserving existing secrets)
ENV_FILE="${INSTALL_DIR}/.env"
if [ -f "$ENV_FILE" ]; then
  echo "Existing .env detected at $ENV_FILE; preserving existing secrets and configuration."
else
  umask 077
  cat > "$ENV_FILE" <<EOF
NODE_ENV=production
VIBRESS_VERSION=${RELEASE_VERSION}
SITE_URL=${SITE_URL}
ADMIN_ORIGIN=${SITE_URL}
PORTAL_ORIGIN=${SITE_URL}
POSTGRES_USER=vibress
POSTGRES_APP_USER=vibress_app
POSTGRES_DB=vibress
POSTGRES_PASSWORD=$(openssl rand -hex 24)
POSTGRES_APP_PASSWORD=$(openssl rand -hex 24)
POSTGRES_WORKER_PASSWORD=$(openssl rand -hex 24)
VIBRESS_ENCRYPTION_KEY=$(openssl rand -hex 32)
NEWSLETTER_UNSUBSCRIBE_SECRET=$(openssl rand -hex 32)
VIBRESS_SETUP_TOKEN=$(openssl rand -hex 32)
STORAGE_PROVIDER=local
STORAGE_LOCAL_ROOT=/repo/content/media
EOF
  chmod 600 "$ENV_FILE"
  echo "Generated secure .env at $ENV_FILE (mode 0600)."
fi

if [ "$DRY_RUN" = "true" ]; then
  echo "Dry-run installation checks succeeded for ${PLATFORM_OS}/${PLATFORM_ARCH} in ${INSTALL_DIR}."
  exit 0
fi

# 6. Pull immutable verified images, run migrations, and start stack
COMPOSE_FILE="${INSTALL_DIR}/compose.prod.yml"
if [ ! -f "$COMPOSE_FILE" ]; then
  echo "Missing $COMPOSE_FILE. Stage release compose bundle into $INSTALL_DIR first." >&2
  exit 1
fi

docker compose -f "$COMPOSE_FILE" pull
docker compose -f "$COMPOSE_FILE" up -d postgres redis
docker compose -f "$COMPOSE_FILE" run --rm migrate
docker compose -f "$COMPOSE_FILE" up -d

echo "Vibress services started. Check health with: docker compose -f $COMPOSE_FILE ps"
echo "Access URL: $SITE_URL"
