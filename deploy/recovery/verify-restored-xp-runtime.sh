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
node - "$physical" <<'NODE'
const fs=require('node:fs');
const p=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
if(p.environment!=='drill'||p.databaseRestore!=='PASS'||p.migrationStatus!=='PASS'||
 p.documentMetadataContentConsistency!=='PASS'||p.documentRuntimeOwnership!=='PASS')process.exit(1);
NODE
cd "$repo"
# An explicit separate receipt avoids upgrading the existing physical proof
# or implying that these credentials are cryptographically bound to its dump.
# The final integrated recovery gate must bind the physical recovery manifest
# and this runtime identity to the exact intended target.
node apps/api/scripts/verify-xp-database-pair.mjs restore-drill
echo "XP restored runtime identity and protected role preflight PASS (physical receipt linkage still requires integrated recovery evidence)."
