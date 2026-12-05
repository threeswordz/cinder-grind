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
manifest="$set_dir/manifest.json"
[[ -f "$manifest" && ! -L "$manifest" ]] || { echo "Missing recovery manifest" >&2; exit 1; }
pins="$(node - "$physical" "$manifest" <<'NODE'
const fs=require('node:fs');
const {createHash}=require('node:crypto');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const physical=fs.readFileSync(process.argv[2]);
const manifestSha=hash(fs.readFileSync(process.argv[3]));
const p=JSON.parse(physical);
if(p.environment!=='drill'||p.databaseRestore!=='PASS'||p.migrationStatus!=='PASS'||
 p.documentMetadataContentConsistency!=='PASS'||p.documentRuntimeOwnership!=='PASS'||
 !/^[a-f0-9]{64}$/.test(p.xpRestoreIdentitySha256||'')||
 p.xpRuntimeRoleAdmission!=='PENDING_SEPARATE_VERIFICATION'||
 p.recoveryManifestSha256!==manifestSha)process.exit(1);
console.log([p.xpRestoreIdentitySha256,hash(physical),manifestSha].join(' '));
NODE
)"
read -r expected physical_sha manifest_sha <<< "$pins"
cd "$repo"
node deploy/recovery/manifest.mjs verify "$set_dir"
result="$(XP_EXPECTED_RESTORE_IDENTITY_SHA256="$expected" node apps/api/scripts/verify-xp-database-pair.mjs restore-drill)"
# Emit a separate, bounded evidence record. Do not mutate the physical receipt
# or publish credentials. A stale/changed input cannot inherit this PASS.
node - "$physical" "$manifest" "$physical_sha" "$manifest_sha" "$expected" "$result" <<'NODE'
const fs=require('node:fs');
const {createHash}=require('node:crypto');
const [physical,manifest,physicalSha,manifestSha,fingerprint,raw]=process.argv.slice(2);
const hash=path=>createHash('sha256').update(fs.readFileSync(path)).digest('hex');
const result=JSON.parse(raw);
if(result.status!=='XP_DATABASE_PAIR_PASS'||result.phase!=='restore-drill'||result.fullSecurityAdmission!==false||
 fs.lstatSync(physical).isSymbolicLink()||fs.lstatSync(manifest).isSymbolicLink()||
 hash(physical)!==physicalSha||hash(manifest)!==manifestSha)process.exit(1);
console.log(JSON.stringify({status:'XP_RESTORED_RUNTIME_PREFLIGHT_PASS',physicalReceiptSha256:physicalSha,
 recoveryManifestSha256:manifestSha,xpRestoreIdentitySha256:fingerprint,
 verifiedAt:new Date().toISOString(),fullSecurityAdmission:false}));
NODE
