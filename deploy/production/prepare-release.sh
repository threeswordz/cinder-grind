#!/usr/bin/env bash
set -euo pipefail
# Migration credential comes only from the protected operator environment,
# never the runtime .env. Remove from exported environment before tooling.
if [[ -z "${XP_MIGRATION_DATABASE_URL:-}" ]]; then
  echo "XP_MIGRATION_DATABASE_URL is required for release preparation." >&2
  exit 1
fi
xp_migration_url="$XP_MIGRATION_DATABASE_URL"
export -n xp_migration_url
unset XP_MIGRATION_DATABASE_URL
source "$(dirname "$0")/common.sh"

# Verify the inactive versioned checkout before any preparation mutation.
node "$PROD_DIR/clean-inactive-api-build.mjs" check "$RELEASE_COMMIT" "$DEPLOYMENT_MODE"

if [[ -n "$(git status --porcelain)" ]]; then
  echo "Production release preparation requires a clean Git working tree."
  exit 1
fi

if [[ ! -d "$STORAGE_ROOT" || ! -w "$STORAGE_ROOT" ]]; then
  echo "STORAGE_ROOT must already exist and be writable by the application account: $STORAGE_ROOT"
  exit 1
fi

storage_sentinel="$STORAGE_ROOT/.construction-erp-storage-ready"
storage_sentinel_value="construction-erp-production-storage-v1:$STORAGE_DEPLOYMENT_ID"
# Deliberately never create this marker here. It must be provisioned only after
# the operator independently verifies the intended persistent volume is mounted.
if [[ ! -f "$storage_sentinel" || "$(cat "$storage_sentinel")" != "$storage_sentinel_value" ]]; then
  echo "Production document storage sentinel is missing or invalid: $storage_sentinel"
  echo "Do not continue if the intended persistent storage volume is not mounted."
  exit 1
fi

expected_node="$(node -p "require('./package.json').engines.node")"
actual_node="$(node --version | sed 's/^v//')"
if [[ "$actual_node" != "$expected_node" ]]; then
  echo "Node.js version mismatch: expected $expected_node, got $actual_node"
  exit 1
fi

expected_pnpm="$(node -p "require('./package.json').packageManager.split('@').at(-1)")"
actual_pnpm="$(pnpm --version)"
if [[ "$actual_pnpm" != "$expected_pnpm" ]]; then
  echo "pnpm version mismatch: expected $expected_pnpm, got $actual_pnpm"
  exit 1
fi

pnpm install --frozen-lockfile
pnpm prisma:generate
pnpm prisma:validate
DATABASE_URL="$xp_migration_url" node apps/api/scripts/verify-production-target.mjs
pnpm audit --prod --audit-level=high

# Never execute the repository integration test suite against Production data.
# Full tests are a required CI gate against isolated CI PostgreSQL. The target
# host performs only non-destructive compile/type validation before migrations.
pnpm typecheck
# Remove only the approved inactive API build outputs and incremental caches.
node "$PROD_DIR/clean-inactive-api-build.mjs" clean "$RELEASE_COMMIT" "$DEPLOYMENT_MODE"
pnpm build
node "$PROD_DIR/clean-inactive-api-build.mjs" check "$RELEASE_COMMIT" "$DEPLOYMENT_MODE"
release_tree="$(git rev-parse 'HEAD^{tree}')"
# Stamp only a successful freshly rebuilt API, then write independent web identity.
node apps/api/scripts/stamp-release-build.mjs "$RELEASE_COMMIT" "$release_tree"
bash "$PROD_DIR/write-web-release.sh" "$REPO_ROOT/apps/web/dist" "$RELEASE_COMMIT" "$release_tree"

echo "Verified recovery point: $RECOVERY_POINT_REFERENCE (deployment mode: $DEPLOYMENT_MODE)"
XP_MIGRATION_DATABASE_URL="$xp_migration_url" node apps/api/scripts/verify-xp-database-pair.mjs before-migrate
printf '{"event":"migration.start","releaseCommit":"%s","deploymentMode":"%s"}\n' "$RELEASE_COMMIT" "$DEPLOYMENT_MODE"
DATABASE_URL="$xp_migration_url" pnpm prisma:migrate:deploy
printf '{"event":"migration.complete","releaseCommit":"%s","deploymentMode":"%s"}\n' "$RELEASE_COMMIT" "$DEPLOYMENT_MODE"
DATABASE_URL="$xp_migration_url" pnpm --filter @construction-erp/api exec prisma migrate status
XP_MIGRATION_DATABASE_URL="$xp_migration_url" node apps/api/scripts/verify-xp-database-pair.mjs after-migrate
unset xp_migration_url

echo "Production release $RELEASE_COMMIT prepared successfully."
echo "The web build uses VITE_API_BASE_URL=$VITE_API_BASE_URL."
