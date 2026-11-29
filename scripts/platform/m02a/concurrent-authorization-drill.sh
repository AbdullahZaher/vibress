#!/usr/bin/env bash
# M02 Track B — fail-closed wrapper for the real concurrent authorization drill.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
LOG="${M02B_DRILL_LOG:-$ROOT/docs/platform-roadmap/execution/universal-platform-2026-11-21/M02B-CONCURRENT-AUTHORIZATION-DRILL-LOG.txt}"
mkdir -p "$(dirname "$LOG")"

for name in DATABASE_URL REDIS_URL; do
  if [[ -z "${!name:-}" ]]; then
    echo "FAIL: $name is required" | tee "$LOG"
    exit 2
  fi
  host="$(node -e 'const u=new URL(process.argv[1]);process.stdout.write(u.hostname)' "${!name}")"
  case "$host" in
    localhost|127.0.0.1|::1) ;;
    *) echo "FAIL: $name must be loopback (received $host)" | tee "$LOG"; exit 2 ;;
  esac
done

export PATH="$HOME/.nvm/versions/node/v24.22.3/bin:$PATH"
cd "$ROOT" || exit 2
{
  echo "M02B_CONCURRENT_AUTHORIZATION_DRILL"
  echo "run_at_utc=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "node=$(node --version) pnpm=$(pnpm --version)"
  echo "postgres=$(docker exec "${M02B_PG_CONTAINER:-vibress-m02a-pg}" psql -U vibress -d postgres -tAc 'select version();' 2>/dev/null | head -1)"
  echo "redis=$(docker exec "${M02B_REDIS_CONTAINER:-vibress-m02a-redis}" redis-cli INFO server 2>/dev/null | grep -E '^redis_version:' | tr -d '\r')"
  echo "coordinator_sha256=$(shasum -a 256 scripts/platform/m02a/concurrent-authorization-drill.mts | awk '{print $1}')"
  echo "worker_sha256=$(shasum -a 256 scripts/platform/m02a/concurrent-worker-process.mts | awk '{print $1}')"
  echo "working_tree_sha=$(git rev-parse HEAD)"
  echo "working_tree_delta_sha256=$(git diff HEAD | shasum -a 256 | awk '{print $1}')"
  echo "working_tree_status_sha256=$(git status --porcelain | shasum -a 256 | awk '{print $1}')"
  echo "--- migrations ---"
} > "$LOG"
DATABASE_URL="$DATABASE_URL" pnpm --filter @vibress/database run db:migrate >> "$LOG" 2>&1
migrate_code=$?
echo "migration_exit=$migrate_code" >> "$LOG"
if [[ $migrate_code -ne 0 ]]; then
  echo "sha256=$(shasum -a 256 "$LOG" | awk '{print $1}')" >> "$LOG"
  exit "$migrate_code"
fi
echo "--- drill ---" >> "$LOG"
./node_modules/.bin/tsx scripts/platform/m02a/concurrent-authorization-drill.mts >> "$LOG" 2>&1
drill_code=$?
echo "drill_exit=$drill_code" >> "$LOG"
echo "sha256=$(shasum -a 256 "$LOG" | awk '{print $1}')" >> "$LOG"
exit "$drill_code"
