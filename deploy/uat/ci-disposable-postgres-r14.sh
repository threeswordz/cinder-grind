#!/usr/bin/env bash
# Focused-only: no retained database, host deployment or release admission.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
die() { printf '%s\n' "$1" >&2; exit 1; }
[[ $# == 1 && "$1" == ../candidate ]] || die ERP_PG_CI_ARGUMENT_HOLD
node deploy/uat/ci-disposable-admission-r14.mjs verify "$1"
stage="$(node deploy/uat/ci-disposable-admission-r14.mjs stage "$1")"
cd "$1"
identity="$(openssl rand -hex 16)"
password="$(openssl rand -hex 24)"
[[ "$identity" =~ ^[0-9a-f]{32}$ && "$password" =~ ^[0-9a-f]{48}$ ]] || die ERP_PG_CI_RANDOM_HOLD
printf '::add-mask::%s\n' "$password"
case "$stage" in
 equipment) db=erp_m4_jai_asset;;
 role) db="role_uat_$identity";;
 receipt) db="erp_billing_issue_r5_$identity";;
 *) die ERP_PG_CI_UNKNOWN_STAGE;;
esac
port=55432
name="erp-ci-r14-$identity"
cid=""
tmp="$(mktemp -d)"
cleanup() {
  local rc=$? found owner
  trap - EXIT
  # Resolve by generated name if docker run failed after creating its container.
  if [[ -z "$cid" ]]; then
    found="$(docker inspect --format '{{.Id}}' "$name" 2>/dev/null)" || found=""
    cid="$found"
  fi
  if [[ -n "$cid" ]]; then
    owner="$(docker inspect --format '{{index .Config.Labels "erp.ci.owner"}}' "$cid" 2>/dev/null)" || owner=""
    if [[ "$cid" =~ ^[0-9a-f]{64}$ && "$owner" == "$identity" ]]; then
      docker rm -fv "$cid" >/dev/null || rc=1
    else
      rc=1
    fi
  fi
  rm -rf -- "$tmp" || rc=1
  if [[ "$rc" == 0 ]]; then
    printf 'ERP_PG_CI_STAGE_PASS=%s; cleanup=owned; fullSuiteExecuted=false; releaseAdmission=false\n' "$stage"
  fi
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
# Same disposable hosted-VM loopback boundary as the accepted R13 pilot.
cid="$(docker run --detach --name "$name" --label "erp.ci.owner=$identity" --network host \
  -e POSTGRES_USER=erp_ci -e POSTGRES_PASSWORD="$password" -e POSTGRES_DB="$db" \
  postgres:17.11-alpine -c listen_addresses=127.0.0.1 -c port="$port")"
[[ "$cid" =~ ^[0-9a-f]{64}$ && "$(docker inspect --format '{{index .Config.Labels "erp.ci.owner"}}' "$cid")" == "$identity" ]] || die ERP_PG_CI_OWNERSHIP_HOLD
sql() { docker exec -e PGPASSWORD="$password" "$cid" psql -X -w -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$port" -U erp_ci -d "$db" -Atc "$1"; }
ready=false
for i in $(seq 1 90); do
  if sql 'SELECT 1' >/dev/null 2>&1; then ready=true; break; fi
  sleep 1
done
[[ "$ready" == true ]] || die ERP_PG_CI_START_TIMEOUT
[[ "$(sql "SELECT current_database()||'|'||current_user||'|'||current_setting('server_version_num')||'|'||host(inet_server_addr())||'|'||inet_server_port()")" == "$db|erp_ci|170011|127.0.0.1|$port" ]] || die ERP_PG_CI_IDENTITY_HOLD
sql "ALTER DATABASE \"$db\" SET erp_ci.identity TO '$identity'" >/dev/null
case "$stage" in
 role) sql "ALTER DATABASE \"$db\" SET role_uat_fixture.identity TO '$identity'" >/dev/null;;
 receipt) sql "ALTER DATABASE \"$db\" SET acc03_fixture.identity TO '$identity'" >/dev/null;;
esac
[[ "$(sql "SELECT current_setting('erp_ci.identity',true)")" == "$identity" ]] || die ERP_PG_CI_MARKER_HOLD
export DATABASE_URL="postgresql://erp_ci:$password@127.0.0.1:$port/$db?schema=public"
export ERP_PG_EXPECTED_DB="$db" ERP_PG_EXPECTED_ID="$identity"
(
 cd apps/api
 node --input-type=commonjs <<'NODE'
const {PrismaClient}=require('@prisma/client');
const db=new PrismaClient();
(async()=>{
 const rows=await db.$queryRaw`SELECT current_database() AS db, current_user AS role, current_setting('erp_ci.identity',true) AS identity, current_setting('server_version_num') AS version, host(inet_server_addr()) AS address, inet_server_port() AS port`;
 const r=rows[0];
 if(rows.length!==1||r.db!==process.env.ERP_PG_EXPECTED_DB||r.role!=='erp_ci'||r.identity!==process.env.ERP_PG_EXPECTED_ID||r.version!=='170011'||r.address!=='127.0.0.1'||r.port!==55432) throw Error('ERP_PG_CI_PRISMA_IDENTITY_HOLD');
})().catch(()=>{console.error('ERP_PG_CI_PRISMA_IDENTITY_HOLD');process.exitCode=1;}).finally(()=>db.$disconnect());
NODE
)
pnpm prisma:migrate:deploy
[[ "$(sql "SELECT (SELECT count(*) FROM public.companies)||'|'||(SELECT count(*) FROM public.users)")" == '0|0' ]] || die ERP_PG_CI_NONEMPTY
export NODE_ENV=test STORAGE_ROOT="$tmp/docs" DOCUMENT_UPLOAD_TEMP_ROOT="$tmp/uploads"
mkdir -p "$STORAGE_ROOT" "$DOCUMENT_UPLOAD_TEMP_ROOT"
case "$stage" in
 equipment)
   M4_NON_PRODUCTION_CONFIRMED=YES node --test apps/api/dist/equipment/equipment-asset-register.native.integration.spec.js | tee "$tmp/test.log"
   markers=(JAI_ASSET_CI_OWNER_DISPOSABLE_IDENTITY_PASS JAI_ASSET_NATIVE_CG_CONCURRENT_VERSION_AUDIT_SCOPE_PASS)
   ;;
 role)
   ROLE_UAT_NATIVE_CONFIRMED=YES ROLE_UAT_FIXTURE_IDENTITY="$identity" node deploy/uat/role-r13-loss-native.mjs | tee "$tmp/test.log"
   markers=(ROLE_R13_SS13_NATIVE_JOURNEY_PASS)
   ;;
 receipt)
   ACC03_NATIVE_TEST=YES ACC03_FIXTURE_IDENTITY="$identity" ACC03_FIXTURE_DATABASE_URL="$DATABASE_URL" node --test deploy/uat/acc03-billing-issuance-native.test.mjs | tee "$tmp/test.log"
   markers=(ACC03_RECEIPT_MIGRATION_DELTA_PASS ACC03_EXISTING_RECEIPT_HTTP_JOURNEY_PASS ACC03_AR_CONSUMER_DELTA_PASS ACC03_PAYMENT_CONSUMER_DELTA_PASS ACC03_CANONICAL_ISSUANCE_NATIVE_PASS)
   ;;
esac
for marker in "${markers[@]}"; do
  grep -Fq "$marker" "$tmp/test.log" || die ERP_PG_CI_FIXTURE_MARKER_HOLD
done
