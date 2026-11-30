#!/usr/bin/env bash
set -euo pipefail
# Protected operator environment; no credential is written to the receipt.
# No restore, migration, ACL reconstruction or grant occurs in this command.
set_dir="${1:-}"
[[ -n "$set_dir" ]] || { echo "usage: verify-restored-xp-runtime.sh <recovery-set-dir>" >&2; exit 1; }
[[ "${RESTORE_ENVIRONMENT:-}" == drill ]] || { echo "XP restored runtime verification requires drill mode" >&2; exit 1; }
for key in XP_SOURCE_DATABASE_URL XP_MIGRATION_DATABASE_URL DATABASE_URL; do
  [[ -n "${!key:-}" ]] || { echo "Required protected credential missing: $key" >&2; exit 1; }
done
repo="$(cd "$(dirname "$0")/../.." && pwd)"
set_dir="$(cd "$set_dir" && pwd)"
physical="$set_dir/restore-drill-evidence.json"
[[ -f "$physical" && ! -L "$physical" ]] || { echo "Missing physical restore receipt" >&2; exit 1; }
expected="$(node - "$physical" "$set_dir/manifest.json" <<'NODE'
const fs=require('node:fs');
const {createHash}=require('node:crypto');
const p=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
if(p.environment!=='drill'||p.databaseRestore!=='PASS'||p.migrationStatus!=='PASS'||
 p.documentMetadataContentConsistency!=='PASS'||p.documentRuntimeOwnership!=='PASS'||
 !/^[a-f0-9]{64}$/.test(p.xpRestoreIdentitySha256||'')||
 p.recoveryManifestSha256!==createHash('sha256').update(fs.readFileSync(process.argv[3])).digest('hex'))process.exit(1);
console.log(p.xpRestoreIdentitySha256);
NODE
)"
cd "$repo"
node deploy/recovery/manifest.mjs verify "$set_dir"
XP_EXPECTED_RESTORE_IDENTITY_SHA256="$expected" node apps/api/scripts/verify-xp-database-pair.mjs restore-drill
echo "XP restored runtime identity and protected role preflight PASS; full runtime admission remains separate."
