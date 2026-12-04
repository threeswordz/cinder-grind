#!/usr/bin/env bash
# Focused validation transport only; exact R14 candidate plus two transport files.
set -euo pipefail
umask 077
cd "$(git rev-parse --show-toplevel)"
die() { printf '%s\n' "$1" >&2; exit 1; }
[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted && "${GITHUB_EVENT_NAME:-}" == push && "${GITHUB_RUN_ATTEMPT:-}" == 1 ]] || die ERP_R14_NEW_NATIVE_HOSTED_HOLD
[[ "${GITHUB_REF:-}" == refs/heads/work-native-validation-r14-new-stages-20261205 && "${GITHUB_SHA:-}" =~ ^[0-9a-f]{40}$ && "$(git rev-parse HEAD)" == "$GITHUB_SHA" && "$(git rev-parse HEAD^)" == d8d037bea0fd10332b39b97075d04978698ad877 ]] || die ERP_R14_NEW_NATIVE_PIN_HOLD
[[ "$(git diff --name-only HEAD^ HEAD | sort)" == $'.github/workflows/erp-r14-new-native-stages.yml\ndeploy/uat/ci-r14-new-native-stages.sh' ]] || die ERP_R14_NEW_NATIVE_SCOPE_HOLD
git diff --quiet HEAD -- || die ERP_R14_NEW_NATIVE_DIRTY
if env | cut -d= -f1 | grep -Eq '^(PG|POSTGRES_|DATABASE_|DIRECT_URL$|XP_MIGRATION_DATABASE_URL$|DATA_INTAKE_|ACC03_FIXTURE_|ROLE_UAT_FIXTURE_|ERP_PG_EXPECTED_|STORAGE_ROOT$|DOCUMENT_UPLOAD_TEMP_ROOT$|BASH_ENV$|ENV$)'; then die ERP_R14_NEW_NATIVE_AMBIENT_HOLD; fi
[[ "${NODE_ENV:-}" != production ]] || die ERP_R14_NEW_NATIVE_PRODUCTION_HOLD
for dir in . apps/api apps/web; do
 for name in .env .env.local .env.test .env.test.local .env.production .env.production.local .env.development .env.development.local; do
   [[ ! -e "$dir/$name" && ! -L "$dir/$name" ]] || die ERP_R14_NEW_NATIVE_ENV_FILE_HOLD
 done
done
printf 'ERP_R14_NEW_NATIVE_SHA=%s TREE=%s\n' "$GITHUB_SHA" "$(git rev-parse 'HEAD^{tree}')"
[[ $# == 1 ]] || die ERP_R14_NEW_NATIVE_ARGUMENT
stage="$1"
case "$stage" in admit) exit 0;; role|data) ;; *) die ERP_R14_NEW_NATIVE_UNKNOWN_STAGE;; esac
identity="$(openssl rand -hex 16)"
password="$(openssl rand -hex 24)"
[[ "$identity" =~ ^[0-9a-f]{32}$ && "$password" =~ ^[0-9a-f]{48}$ ]] || die ERP_PG_CI_RANDOM_HOLD
printf '::add-mask::%s\n' "$password"
case "$stage" in
 role) db="role_uat_$identity";;
 data) db="data_intake_$identity";;
 *) die ERP_PG_CI_UNKNOWN_STAGE;;
esac
port=55432
name="erp-ci-r14-new-$identity"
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
 data) sql "ALTER DATABASE \"$db\" SET data_intake_fixture.identity TO '$identity'" >/dev/null;;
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
 role)
   ROLE_UAT_NATIVE_CONFIRMED=YES ROLE_UAT_FIXTURE_IDENTITY="$identity" node deploy/uat/role-r14-minimum-native.mjs | tee "$tmp/test.log"
   markers=(ROLE_R14_SS14_MINIMUM_NATIVE_JOURNEY_PASS)
   ;;
 data)
   DATA_INTAKE_COMPLETE_ONBOARDING_TEST=YES DATA_INTAKE_CANONICAL_IMPORT_TEST=YES DATA_INTAKE_FIXTURE_IDENTITY="$identity" DATA_INTAKE_FIXTURE_DATABASE_URL="$DATABASE_URL" node --test deploy/uat/data-onboarding-complete-native-r14.test.mjs | tee "$tmp/test.log"
   markers=(DATA_R14_COMPOSITE_NATIVE_READBACK_PASS)
   ;;
esac
for marker in "${markers[@]}"; do
  grep -Fq "$marker" "$tmp/test.log" || die ERP_PG_CI_FIXTURE_MARKER_HOLD
done
