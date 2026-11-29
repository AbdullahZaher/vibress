#!/usr/bin/env bash
# M02 Track C — fail-closed, NON-DESTRUCTIVE offboarding evidence drill.
set -uo pipefail
if [ "${VIBRESS_M02C_CONFIRM:-}" != "1" ]; then
  echo "REFUSED: set VIBRESS_M02C_CONFIRM=1" >&2
  exit 2
fi
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
LOG="${M02C_DRILL_LOG:-$ROOT/docs/platform-roadmap/execution/universal-platform-2026-11-21/M02C-TENANT-OFFBOARDING-DRILL-LOG.txt}"
mkdir -p "$(dirname "$LOG")"
for name in DATABASE_URL REDIS_URL; do
  if [[ -z "${!name:-}" ]]; then echo "FAIL: $name is required" | tee "$LOG"; exit 2; fi
  host="$(node -e 'const u=new URL(process.argv[1]);process.stdout.write(u.hostname)' "${!name}")"
  case "$host" in localhost|127.0.0.1|::1) ;; *) echo "FAIL: $name must be loopback" | tee "$LOG"; exit 2 ;; esac
done
export PATH="$HOME/.nvm/versions/node/v24.22.3/bin:$PATH"
cd "$ROOT" || exit 2
NAME="vibress_m02c_s3_$$"
PORT="${M02C_S3_PORT:-19010}"
IMAGE="docker.io/pgsty/silo:RELEASE.2026-09-16T00-00-00Z@sha256:635197cb9f36d01bee221d34d1c7d7960f6a95c48b0b6c01d99cd13bdae51a46"
cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT INT TERM

{
  echo "M02C_TENANT_OFFBOARDING_DRILL_NON_DESTRUCTIVE"
  echo "run_at_utc=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "node=$(node --version) pnpm=$(pnpm --version)"
  echo "postgres=$(docker exec vibress-m02a-pg psql -U vibress -d postgres -tAc 'select version();' 2>/dev/null | head -1)"
  echo "redis=$(docker exec vibress-m02a-redis redis-cli INFO server 2>/dev/null | grep -E '^redis_version:' | tr -d '\r')"
  echo "s3_image=${IMAGE}"
  echo "source_sha256=$(shasum -a 256 scripts/platform/m02a/tenant-offboarding-drill.mts | awk '{print $1}')"
  echo "working_tree_sha=$(git rev-parse HEAD)"
  echo "working_tree_delta_sha256=$(git diff HEAD | shasum -a 256 | awk '{print $1}')"
  echo "--- migrations ---"
} > "$LOG"
DATABASE_URL="$DATABASE_URL" pnpm --filter @vibress/database run db:migrate >> "$LOG" 2>&1
migrate_code=$?
echo "migration_exit=$migrate_code" >> "$LOG"
if [[ $migrate_code -ne 0 ]]; then echo "sha256=$(shasum -a 256 "$LOG" | awk '{print $1}')" >> "$LOG"; exit "$migrate_code"; fi

if ! docker run -d --name "$NAME" -p "127.0.0.1:${PORT}:9000" \
  -e MINIO_ROOT_USER=m02c_user -e MINIO_ROOT_PASSWORD=m02c_password \
  "$IMAGE" server /data >> "$LOG" 2>&1; then
  echo "FAIL: could not start disposable S3 service" >> "$LOG"
  exit 2
fi
sleep 4
echo "--- drill ---" >> "$LOG"
M02C_S3_CONTAINER="$NAME" M02C_S3_PORT="$PORT" \
./node_modules/.bin/tsx scripts/platform/m02a/tenant-offboarding-drill.mts >> "$LOG" 2>&1
drill_code=$?
echo "drill_exit=$drill_code" >> "$LOG"
echo "sha256=$(shasum -a 256 "$LOG" | awk '{print $1}')" >> "$LOG"
exit "$drill_code"
