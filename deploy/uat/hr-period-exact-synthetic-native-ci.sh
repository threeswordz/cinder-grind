#!/usr/bin/env bash
# Affected HR period and optional bank series proof in one owned CI container.
# No retained database, external host, production activation or deployment.
set -euo pipefail
umask 077
die(){ printf '%s\n' "$1" >&2; exit 1; }
[[ ( "$#" == 0 || ( "$#" == 1 && "${1:-}" == --bank-series ) ) &&
   "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted && "$(uname -s)" == Linux ]] || die HR_PERIOD_CI_HOST_HOLD
[[ "$(node -v)" == v24.21.0 && "$(pnpm -v)" == 12.10.1 ]] || die HR_PERIOD_CI_TOOLCHAIN_HOLD
cd "$(git rev-parse --show-toplevel)"
[[ "$(pwd -P)" == "$(cd "${GITHUB_WORKSPACE:?}" && pwd -P)" ]] || die HR_PERIOD_CI_WORKSPACE_HOLD
identity="$(openssl rand -hex 16)"
password="$(openssl rand -hex 24)"
[[ "$identity" =~ ^[a-f0-9]{32}$ && "$password" =~ ^[a-f0-9]{48}$ ]] || die HR_PERIOD_CI_RANDOM_HOLD
printf '::add-mask::%s\n' "$password"
name="erp-ci-hr-period-$identity"
db="erp_hr_payroll_r15_$identity"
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
  if [[ "$rc" == 0 ]]; then printf 'HR_PERIOD_AFFECTED_NATIVE_CI_PASS; cleanup=owned; productionAuthorized=false\n'; fi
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
[[ "$cid" =~ ^[a-f0-9]{64}$ && "$(docker inspect --format '{{index .Config.Labels "erp.ci.owner"}}' "$cid")" == "$identity" ]] || die HR_PERIOD_CI_OWNERSHIP_HOLD
sql(){ docker exec -e PGPASSWORD="$password" "$cid" psql -X -w -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$port" -U erp_ci -d "$db" -Atc "$1"; }
ready=false
for i in $(seq 1 90); do
  if sql 'SELECT 1' >/dev/null 2>&1; then ready=true; break; fi
  sleep 1
done
[[ "$ready" == true ]] || die HR_PERIOD_CI_START_TIMEOUT
[[ "$(sql "SELECT current_database()||'|'||current_user||'|'||current_setting('server_version_num')||'|'||host(inet_server_addr())||'|'||inet_server_port()")" == "$db|erp_ci|170011|127.0.0.1|$port" ]] || die HR_PERIOD_CI_IDENTITY_HOLD
sql "ALTER DATABASE \"$db\" SET erp_ci.identity TO '$identity'" >/dev/null
[[ "$(sql "SELECT current_setting('erp_ci.identity',true)")" == "$identity" ]] || die HR_PERIOD_CI_MARKER_HOLD
unset DIRECT_URL XP_MIGRATION_DATABASE_URL SHADOW_DATABASE_URL ERP_LEGACY_FIXTURE
export DATABASE_URL="postgresql://erp_ci:$password@127.0.0.1:$port/$db?schema=public"
printf '::add-mask::%s\n' "$DATABASE_URL"
export HR_PAYROLL_FIXTURE_IDENTITY="$identity" HR_PAYROLL_NATIVE_TEST=YES HR_PAYROLL_FIXTURE_DATABASE_URL="$DATABASE_URL" ERP_PG_EXPECTED_DB="$db" ERP_PG_EXPECTED_ID="$identity" NODE_ENV=test STORAGE_ROOT="$tmp/docs" DOCUMENT_UPLOAD_TEMP_ROOT="$tmp/uploads"
mkdir -p "$STORAGE_ROOT" "$DOCUMENT_UPLOAD_TEMP_ROOT"
# Verify the actual application client's target before migrating anything.
(
 cd apps/api
 node --input-type=commonjs <<'NODE'
const {PrismaClient}=require('@prisma/client');
const db=new PrismaClient();
(async()=>{
 const rows=await db.$queryRaw`SELECT current_database() AS db, current_user AS role, current_setting('erp_ci.identity',true) AS identity, current_setting('server_version_num') AS version, host(inet_server_addr()) AS address, inet_server_port() AS port`;
 const r=rows[0],id=process.env.HR_PAYROLL_FIXTURE_IDENTITY;
 if(rows.length!==1||!r||r.db!=='erp_hr_payroll_r15_'+id||r.role!=='erp_ci'||r.identity!==id||r.version!=='170011'||r.address!=='127.0.0.1'||r.port!==55432)throw Error('HR_PERIOD_CI_PRISMA_IDENTITY_HOLD');
})().catch(()=>{console.error('HR_PERIOD_CI_PRISMA_IDENTITY_HOLD');process.exitCode=1;}).finally(()=>db.$disconnect());
NODE
)
# Prove the exact source delta before installing the predecessor schema.
node --test deploy/release-candidate/hr-allowance-release-contract.test.mjs
node --input-type=module -e "import {verifyAllowanceCandidateSource} from './deploy/release-candidate/hr-allowance-release-contract.mjs'; verifyAllowanceCandidateSource()"
mkdir -p "$tmp/predecessor"
git archive 1e2d03519020226aa3b28cc56ede1545df47f36a apps/api/prisma | tar -x -C "$tmp/predecessor"
pnpm --filter @construction-erp/api exec prisma migrate deploy --schema "$tmp/predecessor/apps/api/prisma/schema.prisma"
export HR_ALLOWANCE_UPGRADE_PROOF=YES HR_ALLOWANCE_CI_CONTAINER="$cid"
[[ "$(sql "SELECT (SELECT count(*) FROM public.companies)||'|'||(SELECT count(*) FROM public.users)")" == '0|0' ]] || die HR_PERIOD_CI_NONEMPTY
[[ "$(sql 'SELECT count(*) FROM public.employees')" == 0 ]] || die HR_PERIOD_CI_NONEMPTY
node --test deploy/uat/hr-allowance-upgrade-evidence.test.mjs
node --test apps/api/src/hr/hr-payroll-confirmed-monthly-allowances.test.mjs
node --test --test-reporter=tap apps/api/src/hr/hr-payroll-period-native-r15.test.mjs | tee "$tmp/test.log"
grep -Fq 'HR_DEC049_POPULATED_UPGRADE_NATIVE_PASS' "$tmp/test.log" &&
grep -Fq 'HR_DEC049_ENCRYPTED_RECOVERY_NATIVE_PASS' "$tmp/test.log" &&
grep -Fxq '# HR_DEC049_OWNED_AUTHORING_NATIVE_PASS' "$tmp/test.log" &&
grep -Fxq '# ACC07_PERSISTED_UNMAPPED_COST_NATIVE_DENIAL_PASS' "$tmp/test.log" &&
grep -Fxq '# ACC07_UNPOSTED_CORRECTION_COMPARISON_NATIVE_PASS' "$tmp/test.log" &&
grep -Fq 'HR_DEC049_RETAINED_ALLOWANCE_NATIVE_PASS' "$tmp/test.log" &&
grep -Fq 'HR_PAYROLL_R15_OWNED_PERIOD_NATIVE_PASS' "$tmp/test.log" &&
grep -Fxq '# pass 1' "$tmp/test.log" && grep -Fxq '# fail 0' "$tmp/test.log" &&
grep -Fxq '# skipped 0' "$tmp/test.log" && grep -Fxq '# todo 0' "$tmp/test.log" || die HR_PERIOD_CI_TEST_RECEIPT_HOLD

if [[ "${1:-}" == --bank-series ]]; then
  grep -Fxq '# HR_D13_COST_SOURCE_REHEARSAL_NATIVE_PASS' "$tmp/test.log" || die HR_PERIOD_CI_COST_REHEARSAL_HOLD
  bank_db="data_intake_$identity"
  sql "CREATE DATABASE \"$bank_db\" TEMPLATE template0"
  db="$bank_db"
  sql "ALTER DATABASE \"$db\" SET data_intake_fixture.identity TO '$identity'"
  [[ "$(sql "SELECT current_database()||'|'||current_user||'|'||current_setting('server_version_num')||'|'||host(inet_server_addr())||'|'||inet_server_port()||'|'||current_setting('data_intake_fixture.identity',true)")" == "$db|erp_ci|170011|127.0.0.1|$port|$identity" ]] || die HR_PERIOD_CI_BANK_TARGET_HOLD
  unset DATA_INTAKE_PODMAN_SERVER_ADDR
  export DATA_INTAKE_FIXTURE_DATABASE_URL="postgresql://erp_ci:$password@127.0.0.1:$port/$db?schema=public"
  export DATA_INTAKE_FIXTURE_IDENTITY="$identity"
  printf '::add-mask::%s\n' "$DATA_INTAKE_FIXTURE_DATABASE_URL"
  DATABASE_URL="$DATA_INTAKE_FIXTURE_DATABASE_URL" pnpm prisma:migrate:deploy
  node --test --test-reporter=tap deploy/uat/bank-disposable-native.test.mjs | tee "$tmp/bank-test.log"
  grep -Fxq '# ACC04_SELECTED_PAYMENT_SERIES_NATIVE_PASS' "$tmp/bank-test.log" &&
  grep -Fxq '# pass 1' "$tmp/bank-test.log" && grep -Fxq '# fail 0' "$tmp/bank-test.log" &&
  grep -Fxq '# skipped 0' "$tmp/bank-test.log" && grep -Fxq '# todo 0' "$tmp/bank-test.log" || die HR_PERIOD_CI_BANK_RECEIPT_HOLD
fi
