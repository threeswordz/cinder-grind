#!/usr/bin/env bash
set -euo pipefail

RECOVERY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$RECOVERY_DIR/../.." && pwd)"
PROD_DIR="$REPO_ROOT/deploy/production"
ENV_FILE="${PRODUCTION_ENV_FILE:-$PROD_DIR/.env}"

fail() {
  echo "Application rollback compatibility check failed: $*" >&2
  exit 1
}

[[ -f "$ENV_FILE" ]] || fail "missing Production environment file: $ENV_FILE"
[[ -n "${ROLLBACK_RELEASE_COMMIT:-}" ]] || fail "ROLLBACK_RELEASE_COMMIT is required"
[[ -n "${CURRENT_RELEASE_COMMIT:-}" ]] || fail "CURRENT_RELEASE_COMMIT is required"
[[ "$ROLLBACK_RELEASE_COMMIT" =~ ^[0-9a-fA-F]{40}$ ]] || fail "ROLLBACK_RELEASE_COMMIT must be a full Git SHA"
[[ "$CURRENT_RELEASE_COMMIT" =~ ^[0-9a-fA-F]{40}$ ]] || fail "CURRENT_RELEASE_COMMIT must be a full Git SHA"

umask 077
env_dump="$(mktemp)"
trap 'rm -f "$env_dump"' EXIT
node "$PROD_DIR/load-env.mjs" "$ENV_FILE" > "$env_dump"
while IFS= read -r -d '' env_key && IFS= read -r -d '' env_value; do
  printf -v "$env_key" '%s' "$env_value"
  export "$env_key"
done < "$env_dump"
rm -f "$env_dump"
trap - EXIT

[[ "${NODE_ENV:-}" == "production" ]] || fail "NODE_ENV must equal production"
[[ -n "${DATABASE_URL:-}" ]] || fail "DATABASE_URL is required"

cd "$REPO_ROOT"
export GIT_NO_REPLACE_OBJECTS=1
actual_commit="$(git rev-parse HEAD)"
[[ "$actual_commit" == "$ROLLBACK_RELEASE_COMMIT" ]] || fail "check must run from the exact rollback release checkout"
[[ -z "$(git status --porcelain)" ]] || fail "rollback compatibility check requires a clean working tree"

if ! git cat-file -e "$CURRENT_RELEASE_COMMIT^{commit}" 2>/dev/null; then
  fail "CURRENT_RELEASE_COMMIT is not available in the local Git history"
fi

# A migration-status report alone cannot prove that the rollback Prisma client
# uses the same schema contract. Empty, missing or non-regular Git entries are
# not compatibility evidence, even when both revisions have the same absence.
schema_path="apps/api/prisma/schema.prisma"
migration_path="apps/api/prisma/migrations"
regular_blob() {
  local release="$1" path="$2" entry size
  entry="$(git ls-tree "$release" -- "$path")" || return 1
  [[ "$entry" =~ ^100(644|755)[[:space:]]blob[[:space:]][0-9a-f]{40}[[:space:]] ]] || return 1
  size="$(git cat-file -s "$release:$path")" || return 1
  [[ "$size" =~ ^[1-9][0-9]*$ ]]
}
for release in "$ROLLBACK_RELEASE_COMMIT" "$CURRENT_RELEASE_COMMIT"; do
  regular_blob "$release" "$schema_path" ||
    fail "Prisma schema contract missing or not an ordinary nonempty tracked file; application-only rollback is not authorized."
  migration_tree="$(git ls-tree "$release" -- "$migration_path")" ||
    fail "Prisma migration tree could not be read"
  [[ "$migration_tree" =~ ^040000[[:space:]]tree[[:space:]][0-9a-f]{40}[[:space:]] ]] &&
    regular_blob "$release" "$migration_path/migration_lock.toml" ||
    fail "Prisma migration tree or lockfile is missing or invalid; application-only rollback is not authorized."
done

if ! git diff --quiet --no-ext-diff --no-textconv "$ROLLBACK_RELEASE_COMMIT" "$CURRENT_RELEASE_COMMIT" -- "$migration_path"; then
  fail "Prisma migration history differs between rollback and current releases; application-only rollback is not authorized. Use the matching database + Documents recovery set."
fi

if ! git diff --quiet --no-ext-diff --no-textconv "$ROLLBACK_RELEASE_COMMIT" "$CURRENT_RELEASE_COMMIT" -- "$schema_path"; then
  fail "Prisma schema contract differs between rollback and current releases; application-only rollback is not authorized. Use the matching database + Documents recovery set."
fi

pnpm prisma:validate
pnpm --filter @construction-erp/api exec prisma migrate status

echo "Application-only rollback compatibility check PASSED: migration history and schema contract are unchanged and Prisma reports the current database compatible with the rollback release."
