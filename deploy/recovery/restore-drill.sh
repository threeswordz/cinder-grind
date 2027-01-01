#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/common.sh"

set_dir="${1:-}"
[[ -n "$set_dir" ]] || fail "usage: restore-drill.sh <recovery-set-dir>"
set_dir="$(cd "$set_dir" && pwd -P)"

for required_name in RESTORE_ENVIRONMENT RESTORE_DATABASE_URL RESTORE_STORAGE_ROOT RESTORE_RUNTIME_UID RESTORE_RUNTIME_GID; do
  require_env "$required_name"
done
[[ "$RESTORE_ENVIRONMENT" == "drill" ]] || fail "RESTORE_ENVIRONMENT must equal drill"
[[ "$RESTORE_STORAGE_ROOT" = /* ]] || fail "RESTORE_STORAGE_ROOT must be absolute"
[[ "$RESTORE_DATABASE_URL" != "$DATABASE_URL" ]] || fail "restore drill database must not equal the source database"
[[ "$RESTORE_RUNTIME_UID" =~ ^[0-9]+$ ]] || fail "RESTORE_RUNTIME_UID must be a numeric Unix uid"
[[ "$RESTORE_RUNTIME_GID" =~ ^[0-9]+$ ]] || fail "RESTORE_RUNTIME_GID must be a numeric Unix gid"

# Each drill uses a fresh private staging set. Never inherit or replace an
# earlier PASS, including a dangling symlink at the receipt path.
evidence_file="$set_dir/restore-drill-evidence.json"
[[ ! -e "$evidence_file" && ! -L "$evidence_file" ]] || fail "restore receipt path is occupied; use a fresh private staging set"

for command_name in pg_restore psql tar node pnpm find id chown; do
  command -v "$command_name" >/dev/null || fail "required command not found: $command_name"
done

trap cleanup_native_postgres_auth EXIT

# Canonicalize and refuse all overlapping roots before connecting to either
# database, creating a target directory, or attempting a restore. The staged
# recovery set is evidence storage, not a valid restore destination.
canonical_repo_root="$(cd "$REPO_ROOT" && pwd -P)"
set_dir="$(node "$RECOVERY_DIR/path-safety.mjs" recovery-root "$set_dir" "$canonical_repo_root" "$STORAGE_ROOT")"
assert_disjoint_roots() {
  local first="$1" second="$2" description="$3"
  [[ "$first" != "$second" && "$first" != "$second/"* && "$second" != "$first/"* ]] ||
    fail "$description must be disjoint"
}
assert_disjoint_roots "$set_dir" "$canonical_repo_root" "recovery stage and repository"

restore_storage_root_raw="$RESTORE_STORAGE_ROOT"
RESTORE_STORAGE_ROOT="$(
  node "$RECOVERY_DIR/path-safety.mjs" restore-storage "$restore_storage_root_raw" "$STORAGE_ROOT"
)"
export RESTORE_STORAGE_ROOT
assert_disjoint_roots "$RESTORE_STORAGE_ROOT" "$set_dir" "restore Documents and recovery stage"
assert_disjoint_roots "$RESTORE_STORAGE_ROOT" "$canonical_repo_root" "restore Documents and repository"

assert_empty_storage_target() {
  local current contents ancestor
  current="$(node "$RECOVERY_DIR/path-safety.mjs" restore-storage "$restore_storage_root_raw" "$STORAGE_ROOT")"
  [[ "$current" == "$RESTORE_STORAGE_ROOT" ]] || fail "restore storage canonical target changed"
  [[ ! -L "$restore_storage_root_raw" ]] || fail "RESTORE_STORAGE_ROOT must not be a symlink"
  # An empty new child of another captured set is not an isolated target.
  # Check the canonical ancestors on every recheck, including after probes.
  ancestor="$RESTORE_STORAGE_ROOT"
  while [[ "$ancestor" != "/" ]]; do
    if [[ -e "$ancestor/RECOVERY-SET.READY" || -L "$ancestor/RECOVERY-SET.READY" ||
          ( "${ancestor##*/}" =~ ^[0-9]{8}T[0-9]{6}Z-[0-9a-fA-F]{12}$ &&
            ( -e "$ancestor/manifest.json" || -L "$ancestor/manifest.json" ) ) ]]; then
      fail "restore Documents must be outside every recovery set"
    fi
    ancestor="$(dirname "$ancestor")"
  done
  if [[ -e "$RESTORE_STORAGE_ROOT" ]]; then
    [[ -d "$RESTORE_STORAGE_ROOT" ]] || fail "RESTORE_STORAGE_ROOT exists and is not a directory"
    contents="$(find "$RESTORE_STORAGE_ROOT" -mindepth 1 -print -quit)" || fail "unable to inspect RESTORE_STORAGE_ROOT"
    [[ -z "$contents" ]] || fail "RESTORE_STORAGE_ROOT must be empty"
  fi
}
assert_empty_storage_target

# Verify archive structure and paired artifact checksums before even read-only
# native database probes. Pin the exact manifest around verification and
# before restoration; private staging custody remains mandatory.
manifest_digest() {
  node -e 'const fs=require("node:fs");if(!fs.lstatSync(process.argv[1]).isFile())process.exit(1);process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync(process.argv[1])).digest("hex"))' "$set_dir/manifest.json"
}
verified_manifest_sha="$(manifest_digest)"
EXPECTED_RECOVERY_RELEASE_COMMIT="$RELEASE_COMMIT" EXPECTED_STORAGE_DEPLOYMENT_ID="$STORAGE_DEPLOYMENT_ID" bash "$RECOVERY_DIR/verify-recovery-set.sh" "$set_dir"
[[ "$(manifest_digest)" == "$verified_manifest_sha" ]] || fail "recovery manifest changed during verification"
assert_xp_check_keyless_archive "$set_dir/database.dump"

prepare_native_postgres_auth "$DATABASE_URL" native_source_database_url source_pgpass_file
prepare_native_postgres_auth "$RESTORE_DATABASE_URL" native_restore_database_url restore_pgpass_file

source_database_identity="$(
  PGPASSFILE="$source_pgpass_file" node "$RECOVERY_DIR/postgres-identity.mjs" "$native_source_database_url"
)"
restore_database_identity="$(
  PGPASSFILE="$restore_pgpass_file" node "$RECOVERY_DIR/postgres-identity.mjs" "$native_restore_database_url"
)"
[[ "$source_database_identity" != "$restore_database_identity" ]] || fail "restore target resolves to the source PostgreSQL database; hostname aliases or Prisma schema changes do not isolate a database-level restore"
PGPASSFILE="$restore_pgpass_file" node "$RECOVERY_DIR/verify-empty-database.mjs" "$native_restore_database_url"

# Recheck after native probes, before creating a previously absent directory.
[[ "$(manifest_digest)" == "$verified_manifest_sha" ]] || fail "recovery manifest changed before restore"
assert_empty_storage_target
if [[ ! -e "$RESTORE_STORAGE_ROOT" ]]; then
  mkdir -m 700 "$RESTORE_STORAGE_ROOT"
fi

DATABASE_URL="$RESTORE_DATABASE_URL" DEPLOYMENT_MODE=fresh node apps/api/scripts/verify-production-target.mjs

# Capture epoch and ISO representation in one UTC clock sample. Separate date
# calls can straddle a second and invalidate the exact receipt duration join.
started_sample="$(date -u '+%s %Y-%m-%dT%H:%M:%SZ')"
read -r started_epoch started_at <<< "$started_sample"
[[ "$started_epoch" =~ ^[0-9]+$ && "$started_at" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]] || fail "restore start clock sample invalid"

[[ "$(manifest_digest)" == "$verified_manifest_sha" ]] || fail "recovery manifest changed before database restore"
PGPASSFILE="$restore_pgpass_file" pg_restore --exit-on-error --no-owner --no-privileges --dbname="$native_restore_database_url" < "$set_dir/database.dump"

# A legacy archive may have no private schema. A successor restore must
# contain an empty key table; never silently delete or reactivate restored keys.
key_table_present="$(PGPASSFILE="$restore_pgpass_file" psql "$native_restore_database_url" --no-psqlrc --set=ON_ERROR_STOP=1 --tuples-only --no-align --command="SELECT to_regclass('xp_check_private.signing_keys') IS NOT NULL")"
case "$key_table_present" in
  t)
    key_count="$(PGPASSFILE="$restore_pgpass_file" psql "$native_restore_database_url" --no-psqlrc --set=ON_ERROR_STOP=1 --tuples-only --no-align --command='SELECT count(*) FROM xp_check_private.signing_keys')"
    [[ "$key_count" == 0 ]] || fail "XP CHECK restored signing key table must be empty"
    ;;
  f) ;; # Pre-capability release; no key table expected.
  *) fail "XP CHECK restored signing key table state unavailable" ;;
esac

# Never preserve archive ownership implicitly. After extraction, assign the
# explicitly configured API runtime uid/gid (or require the operator to already
# be that account when not privileged).
[[ "$(manifest_digest)" == "$verified_manifest_sha" ]] || fail "recovery manifest changed before Documents extraction"
assert_empty_storage_target
LC_ALL=C TAR_OPTIONS= tar --extract --gzip --no-same-owner --directory="$RESTORE_STORAGE_ROOT" --file="$set_dir/documents.tar.gz"

current_uid="$(id -u)"
current_gid="$(id -g)"
if [[ "$current_uid" != "$RESTORE_RUNTIME_UID" || "$current_gid" != "$RESTORE_RUNTIME_GID" ]]; then
  [[ "$current_uid" == "0" ]] || fail "restore must run as the configured runtime uid/gid or as root so restored Documents ownership can be assigned"
  chown --recursive --no-dereference "$RESTORE_RUNTIME_UID:$RESTORE_RUNTIME_GID" "$RESTORE_STORAGE_ROOT"
fi

ownership_mismatch="$(
  find "$RESTORE_STORAGE_ROOT" \( ! -uid "$RESTORE_RUNTIME_UID" -o ! -gid "$RESTORE_RUNTIME_GID" \) -print -quit
)"
[[ -z "$ownership_mismatch" ]] || fail "restored Documents ownership does not match configured runtime uid/gid: $ownership_mismatch"

DATABASE_URL="$RESTORE_DATABASE_URL" pnpm --filter @construction-erp/api exec prisma migrate status
DATABASE_URL="$RESTORE_DATABASE_URL" RESTORE_STORAGE_ROOT="$RESTORE_STORAGE_ROOT" node apps/api/scripts/verify-restored-documents.mjs

# This is physical recovery only: pg_restore deliberately strips ACLs.
# Never claim that the owner connection proves restricted runtime readiness.
# Run the separate XP runtime verification after separately authorized ACL reconstruction.

# Bind the physical receipt to the actual restored database and verified
# recovery manifest. A role without identity metadata access cannot certify XP
# recovery; do not grant it automatically. Legacy physical evidence can still
# be produced with an explicit HOLD for XP.
xp_restore_fingerprint=""
if [[ -f apps/api/dist/authorization/xp-database-pair.js ]]; then
  if ! xp_restore_fingerprint="$(DATABASE_URL="$RESTORE_DATABASE_URL" node apps/api/scripts/verify-xp-database-pair.mjs fingerprint)"; then
    xp_restore_fingerprint=""
  fi
fi
completed_sample="$(date -u '+%s %Y-%m-%dT%H:%M:%SZ')"
read -r completed_epoch completed_at <<< "$completed_sample"
[[ "$completed_epoch" =~ ^[0-9]+$ && "$completed_at" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]] || fail "restore completion clock sample invalid"
[[ "$completed_epoch" -ge "$started_epoch" ]] || fail "restore clock moved backwards; no physical receipt produced"
duration_seconds="$((completed_epoch - started_epoch))"
RESTORE_STARTED_AT="$started_at" RESTORE_COMPLETED_AT="$completed_at" RESTORE_DURATION_SECONDS="$duration_seconds" RESTORE_EVIDENCE_FILE="$evidence_file" XP_RESTORE_FINGERPRINT="$xp_restore_fingerprint" RECOVERY_MANIFEST_PATH="$set_dir/manifest.json" VERIFIED_MANIFEST_SHA="$verified_manifest_sha" node <<'NODE'
const { writeFileSync, readFileSync, lstatSync, mkdtempSync, linkSync, rmSync } = require('node:fs');
const { dirname, join } = require('node:path');
const { createHash } = require('node:crypto');
const manifest = process.env.RECOVERY_MANIFEST_PATH;
const verifiedSha = process.env.VERIFIED_MANIFEST_SHA;
if (!/^[a-f0-9]{64}$/.test(verifiedSha || '') || !lstatSync(manifest).isFile() ||
    createHash('sha256').update(readFileSync(manifest)).digest('hex') !== verifiedSha) {
  console.error('Recovery manifest changed; no physical receipt produced.');
  process.exit(1);
}
const evidence = {
  version: 1,
  environment: process.env.RESTORE_ENVIRONMENT,
  startedAt: process.env.RESTORE_STARTED_AT,
  completedAt: process.env.RESTORE_COMPLETED_AT,
  durationSeconds: Number(process.env.RESTORE_DURATION_SECONDS),
  databaseRestore: 'PASS',
  migrationStatus: 'PASS',
  documentMetadataContentConsistency: 'PASS',
  documentRuntimeOwnership: 'PASS',
  xpRuntimeRoleAdmission: 'PENDING_SEPARATE_VERIFICATION',
  xpRestoreIdentitySha256: /^[a-f0-9]{64}$/.test(process.env.XP_RESTORE_FINGERPRINT||'')?process.env.XP_RESTORE_FINGERPRINT:null,
  recoveryManifestSha256: verifiedSha,
};
// Publish complete private bytes on the same filesystem, without replacing
// any existing entry or following a destination link (even on a late race).
const target = process.env.RESTORE_EVIDENCE_FILE;
const temporary = mkdtempSync(join(dirname(target), '.restore-drill-receipt-'));
try {
  const pending = join(temporary, 'receipt.json');
  writeFileSync(pending, JSON.stringify(evidence, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  linkSync(pending, target);
} catch {
  console.error('Physical restore receipt publication failed; existing evidence was not replaced.');
  process.exitCode = 1;
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
NODE

cleanup_native_postgres_auth
trap - EXIT
echo "Isolated restore drill passed in ${duration_seconds}s."
