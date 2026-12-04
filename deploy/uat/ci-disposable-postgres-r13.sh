#!/usr/bin/env bash
# Experimental, focused-only pilot: never a release gate or a production runner.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
die() { printf '%s\n' "$1" >&2; exit 1; }
[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted && "${GITHUB_EVENT_NAME:-}" == push ]] || die ERP_PG_CI_HOSTED_ONLY
[[ "${GITHUB_REF:-}" == refs/heads/work-native-validation-r13-20261204 ]] || die ERP_PG_CI_REF_HOLD
[[ "${GITHUB_SHA:-}" =~ ^[0-9a-f]{40}$ && "$(git rev-parse HEAD)" == "$GITHUB_SHA" ]] || die ERP_PG_CI_SHA_HOLD
[[ "$(git rev-parse HEAD^)" == b23ada1344b609e88a2a42c5a02c5e93112a7f87 ]] || die ERP_PG_CI_CANDIDATE_HOLD
[[ "$(git diff --name-only HEAD^ HEAD | sort)" == $'.github/workflows/erp-disposable-pg-r13.yml\ndeploy/uat/ci-disposable-postgres-r13.sh' ]] || die ERP_PG_CI_SCOPE_HOLD
git diff --quiet HEAD -- || die ERP_PG_CI_DIRTY
[[ -z "${DATABASE_URL+x}${DIRECT_URL+x}${XP_MIGRATION_DATABASE_URL+x}${PGHOST+x}${PGSERVICE+x}${PGPASSWORD+x}" && "${NODE_ENV:-}" != production ]] || die ERP_PG_CI_AMBIENT_DB_HOLD
printf 'ERP_PG_CI_EXACT_SHA=%s TREE=%s\n' "$GITHUB_SHA" "$(git rev-parse 'HEAD^{tree}')"
stage="${1:-}"
case "$stage" in admit) exit 0;; equipment|role|receipt) ;; *) die ERP_PG_CI_UNKNOWN_STAGE;; esac
identity="$(openssl rand -hex 16)"
password="$(openssl rand -hex 24)"
printf '::add-mask::%s\n' "$password"
case "$stage" in
 equipment) db=erp_m4_jai_asset;;
 role) db="role_uat_$identity";;
 receipt) db="erp_billing_issue_r5_$identity";;
esac
port=55432
name="erp-ci-r13-$identity"
cid=""
tmp="$(mktemp -d)"
cleanup() {
  local rc=$?
  trap - EXIT
  if [[ -n "$cid" ]]; then
    if [[ "$(docker inspect --format '{{index .Config.Labels "erp.ci.owner"}}' "$cid" 2>/dev/null)" == "$identity" ]]; then
      docker rm -fv "$cid" >/dev/null || rc=1
    else
      rc=1
    fi
  fi
  rm -rf -- "$tmp" || rc=1
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
# Host network is confined to this disposable GitHub-hosted VM; PostgreSQL listens only on loopback.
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
# Verify host Prisma reaches the same owned service before any migration.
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
   grep -q 'JAI_ASSET_CI_OWNER_DISPOSABLE_IDENTITY_PASS' "$tmp/test.log"
   ;;
 role)
   ROLE_UAT_NATIVE_CONFIRMED=YES ROLE_UAT_FIXTURE_IDENTITY="$identity" node deploy/uat/role-r13-loss-native.mjs | tee "$tmp/test.log"
   grep -q 'ROLE_R13_SS13_NATIVE_JOURNEY_PASS' "$tmp/test.log"
   ;;
 receipt)
   ACC03_NATIVE_TEST=YES ACC03_FIXTURE_IDENTITY="$identity" ACC03_FIXTURE_DATABASE_URL="$DATABASE_URL" node --test deploy/uat/acc03-billing-issuance-native.test.mjs | tee "$tmp/test.log"
   grep -q 'ACC03_EXISTING_RECEIPT_HTTP_JOURNEY_PASS' "$tmp/test.log"
   ;;
esac
printf 'ERP_PG_CI_STAGE_EXECUTED=%s\n' "$stage"
