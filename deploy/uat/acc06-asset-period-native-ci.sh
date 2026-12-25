#!/usr/bin/env bash
# Affected ACC06 native proof within the existing consolidated CI job only.
# No retained database, external host, production activation or deployment.
set -euo pipefail
umask 077
die(){ printf '%s\n' "$1" >&2; exit 1; }
[[ "$#" == 0 && "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted && "$(uname -s)" == Linux ]] || die ACC06_CI_HOST_HOLD
[[ "$(node -v)" == v24.21.0 && "$(pnpm -v)" == 12.10.1 ]] || die ACC06_CI_TOOLCHAIN_HOLD
cd "$(git rev-parse --show-toplevel)"
[[ "$(pwd -P)" == "$(cd "${GITHUB_WORKSPACE:?}" && pwd -P)" ]] || die ACC06_CI_WORKSPACE_HOLD
identity="$(openssl rand -hex 16)"
password="$(openssl rand -hex 24)"
[[ "$identity" =~ ^[a-f0-9]{32}$ && "$password" =~ ^[a-f0-9]{48}$ ]] || die ACC06_CI_RANDOM_HOLD
printf '::add-mask::%s\n' "$password"
name="erp-ci-acc06-$identity"
db="erp_m4_jai_asset"
port=55432
cid=""
tmp="$(mktemp -d)"
cleanup(){
  local rc=$? owner found
  trap - EXIT
  if [[ -z "$cid" ]]; then
    found="$(docker inspect --format '{{.Id}}' "$name" 2>/dev/null)" || found=""
    cid="$found"
  fi
  if [[ -n "$cid" ]]; then
    owner="$(docker inspect --format '{{index .Config.Labels "erp.ci.owner"}}' "$cid" 2>/dev/null)" || owner=""
    if [[ "$cid" =~ ^[a-f0-9]{64}$ && "$owner" == "$identity" ]]; then
      docker rm -fv "$cid" >/dev/null || rc=1
      if docker inspect "$cid" >/dev/null 2>&1; then rc=1; fi
    else
      rc=1
    fi
  fi
  rm -rf -- "$tmp" || rc=1
  [[ ! -e "$tmp" && ! -L "$tmp" ]] || rc=1
  if [[ "$rc" == 0 ]]; then printf 'ACC06_AFFECTED_NATIVE_CI_PASS; cleanup=owned; productionAuthorized=false\n'; fi
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
# Same loopback, random credentials, image/version and owned-cleanup model
# as accepted R15/R16 hosted disposable PostgreSQL fixtures.
cid="$(docker run --detach --name "$name" --label "erp.ci.owner=$identity" --network host \
  -e POSTGRES_USER=erp_ci -e POSTGRES_PASSWORD="$password" -e POSTGRES_DB="$db" \
  postgres:17.11-alpine -c listen_addresses=127.0.0.1 -c port="$port")"
[[ "$cid" =~ ^[a-f0-9]{64}$ && "$(docker inspect --format '{{index .Config.Labels "erp.ci.owner"}}' "$cid")" == "$identity" ]] || die ACC06_CI_OWNERSHIP_HOLD
sql(){ docker exec -e PGPASSWORD="$password" "$cid" psql -X -w -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$port" -U erp_ci -d "$db" -Atc "$1"; }
ready=false
for i in $(seq 1 90); do
  if sql 'SELECT 1' >/dev/null 2>&1; then ready=true; break; fi
  sleep 1
done
[[ "$ready" == true ]] || die ACC06_CI_START_TIMEOUT
[[ "$(sql "SELECT current_database()||'|'||current_user||'|'||current_setting('server_version_num')||'|'||host(inet_server_addr())||'|'||inet_server_port()")" == "$db|erp_ci|170011|127.0.0.1|$port" ]] || die ACC06_CI_IDENTITY_HOLD
sql "ALTER DATABASE \"$db\" SET erp_ci.identity TO '$identity'" >/dev/null
[[ "$(sql "SELECT current_setting('erp_ci.identity',true)")" == "$identity" ]] || die ACC06_CI_MARKER_HOLD
unset DIRECT_URL XP_MIGRATION_DATABASE_URL SHADOW_DATABASE_URL ERP_LEGACY_FIXTURE
export DATABASE_URL="postgresql://erp_ci:$password@127.0.0.1:$port/$db?schema=public"
printf '::add-mask::%s\n' "$DATABASE_URL"
export ERP_ACC06_TEST_ID="$identity" M4_NON_PRODUCTION_CONFIRMED=YES NODE_ENV=test STORAGE_ROOT="$tmp/docs" DOCUMENT_UPLOAD_TEMP_ROOT="$tmp/uploads"
mkdir -p "$STORAGE_ROOT" "$DOCUMENT_UPLOAD_TEMP_ROOT"
# Verify the actual application client's target before migrating anything.
(
 cd apps/api
 node --input-type=commonjs <<'NODE'
const {PrismaClient}=require('@prisma/client');
const db=new PrismaClient();
(async()=>{
 const rows=await db.$queryRaw`SELECT current_database() AS db, current_user AS role, current_setting('erp_ci.identity',true) AS identity, current_setting('server_version_num') AS version, host(inet_server_addr()) AS address, inet_server_port() AS port`;
 const r=rows[0],id=process.env.ERP_ACC06_TEST_ID;
 if(rows.length!==1||!r||r.db!=='erp_m4_jai_asset'||r.role!=='erp_ci'||r.identity!==id||r.version!=='170011'||r.address!=='127.0.0.1'||r.port!==55432)throw Error('ACC06_CI_PRISMA_IDENTITY_HOLD');
})().catch(()=>{console.error('ACC06_CI_PRISMA_IDENTITY_HOLD');process.exitCode=1;}).finally(()=>db.$disconnect());
NODE
)
pnpm prisma:migrate:deploy
[[ "$(sql "SELECT (SELECT count(*) FROM public.companies)||'|'||(SELECT count(*) FROM public.users)")" == '0|0' ]] || die ACC06_CI_NONEMPTY
node --test deploy/uat/asset-period-reconciliation.test.mjs apps/api/src/accounting/reviewed-journal-draft-command.test.mjs apps/api/src/accounting/reviewed-journal-draft-correction.test.mjs
node --test --test-reporter=tap apps/api/dist/equipment/equipment-asset-register.native.integration.spec.js | tee "$tmp/test.log"
grep -Fxq '# ACC06_SYNTHETIC_PERIOD_CANONICAL_SOURCE_PASS' "$tmp/test.log" &&
grep -Fxq '# ACC06_UNPOSTED_CORRECTION_NET_OFFSET_NATIVE_PASS' "$tmp/test.log" &&
grep -Fxq '# pass 1' "$tmp/test.log" && grep -Fxq '# fail 0' "$tmp/test.log" &&
grep -Fxq '# skipped 0' "$tmp/test.log" && grep -Fxq '# todo 0' "$tmp/test.log" || die ACC06_CI_TEST_RECEIPT_HOLD
