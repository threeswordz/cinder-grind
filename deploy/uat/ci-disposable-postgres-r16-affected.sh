#!/usr/bin/env bash
# Focused-only: no retained database, host deployment or release admission.
set -euo pipefail
umask 077
cd "$(git rev-parse --show-toplevel)"
die() { printf '%s\n' "$1" >&2; exit 1; }
[[ ( $# == 1 || $# == 2 ) && "$1" == ../candidate ]] || die ERP_PG_CI_ARGUMENT_HOLD
node deploy/uat/ci-disposable-admission-r16-affected.mjs verify "$1"
if [[ $# == 1 ]]; then
  # Command substitution must succeed before splitting. No process substitution hiding failures.
  selected="$(node deploy/uat/ci-disposable-admission-r16-affected.mjs stages "$1")"
  mapfile -t stages <<< "$selected"
  failed=0
  for stage in "${stages[@]}"; do
    if bash deploy/uat/ci-disposable-postgres-r16-affected.sh "$1" "$stage"; then
      printf "ERP_R16_AFFECTED_STAGE_RESULT=%s:PASS\n" "$stage"
    else
      printf "ERP_R16_AFFECTED_STAGE_RESULT=%s:HOLD\n" "$stage"
      failed=1
    fi
  done
  [[ "$failed" == 0 ]] || die ERP_R16_AFFECTED_BATCH_HOLD
  node deploy/uat/ci-disposable-admission-r16-affected.mjs verify "$1"
  printf 'ERP_PG_CI_BATCH_PASS=%s; fullSuiteExecuted=false; releaseAdmission=false\n' "$(IFS=,; echo "${stages[*]}")"
  exit 0
fi
stage="$2"
kind="$(node deploy/uat/ci-disposable-admission-r16-affected.mjs kind "$1" "$stage")"
cd "$1"
if [[ "$kind" == component ]]; then
  # Only exact registry commands; no DB, arbitrary test path or implicit suite.
  tmp="$(mktemp -d)"
  trap 'rm -rf -- "$tmp"' EXIT
  case "$stage" in
    components) node --test --test-reporter=tap --experimental-strip-types apps/web/src/finance/payment-recovery-read-r16.test.mjs deploy/uat/data-owned-receipt-recovery-r16.test.mjs deploy/uat/data-owned-receipt-readback-r8.test.mjs apps/api/dist/equipment/equipment-custody-authority.spec.js deploy/uat/acc-expansion-r13-source-audit.test.cjs deploy/uat/acc-expansion-r13-audited-service.test.mjs deploy/uat/acc-expansion-r14-approval-action-service.test.mjs deploy/infra/r14-restore-clock.test.mjs apps/api/src/finance/client-billing-receivable-contract.test.mjs;;
    *) die ERP_PG_CI_UNKNOWN_STAGE;;
  esac | tee "$tmp/component.log"
  grep -Eq '^# pass [1-9][0-9]*$' "$tmp/component.log" && grep -Fxq '# fail 0' "$tmp/component.log" && grep -Fxq '# skipped 0' "$tmp/component.log" && grep -Fxq '# todo 0' "$tmp/component.log" || die ERP_PG_CI_COMPONENT_RECEIPT_HOLD
  rm -rf -- "$tmp"
  trap - EXIT
  printf 'ERP_PG_CI_COMPONENT_PASS=%s; fullSuiteExecuted=false; releaseAdmission=false\n' "$stage"
  exit 0
fi
if [[ "$kind" == browser ]]; then
  tmp="$(mktemp -d)"
  trap 'rm -rf -- "$tmp"' EXIT
  case "$stage" in
    browser-hr06) marker=HR06_R16_OFFICE_SOURCE_BROWSER_PASS; node deploy/uat/hr06-r16-office-source-browser.mjs | tee "$tmp/browser.log";;
    browser-payment) marker=PAYMENT_R15_CREATE_BROWSER_PASS; node deploy/uat/payment-r15-create-browser.mjs | tee "$tmp/browser.log";;
    *) die ERP_PG_CI_UNKNOWN_STAGE;;
  esac
  grep -Fq "$marker" "$tmp/browser.log" || die ERP_PG_CI_FIXTURE_MARKER_HOLD
  rm -rf -- "$tmp"
  trap - EXIT
  printf 'ERP_PG_CI_BROWSER_PASS=%s; syntheticTransport=true; fullSuiteExecuted=false; releaseAdmission=false\n' "$stage"
  exit 0
fi
[[ "$kind" == pg ]] || die ERP_PG_CI_UNKNOWN_STAGE
identity="$(openssl rand -hex 16)"
password="$(openssl rand -hex 24)"
[[ "$identity" =~ ^[0-9a-f]{32}$ && "$password" =~ ^[0-9a-f]{48}$ ]] || die ERP_PG_CI_RANDOM_HOLD
printf '::add-mask::%s\n' "$password"
case "$stage" in
 equipment) db=erp_m4_jai_asset;;
 role-pm09) db="role_uat_$identity";;
 data-cutover) db="data_intake_$identity";;
 accounting) db="erp_acc_expansion_$identity";;
 billing-consumer) db="erp_billing_r16_$identity";;
 *) die ERP_PG_CI_UNKNOWN_STAGE;;
esac
port=55432
name="erp-ci-r16-$identity"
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
      if docker inspect "$cid" >/dev/null 2>&1; then rc=1; fi
    else
      rc=1
    fi
  fi
  rm -rf -- "$tmp" || rc=1
  [[ ! -e "$tmp" && ! -L "$tmp" ]] || rc=1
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
 role-pm09) sql "ALTER DATABASE \"$db\" SET role_uat_fixture.identity TO '$identity'" >/dev/null;;
 data-cutover) sql "ALTER DATABASE \"$db\" SET data_intake_fixture.identity TO '$identity'" >/dev/null;;
 billing-consumer) sql "ALTER DATABASE \"$db\" SET acc03_fixture.identity TO '$identity'" >/dev/null;;
esac
[[ "$(sql "SELECT current_setting('erp_ci.identity',true)")" == "$identity" ]] || die ERP_PG_CI_MARKER_HOLD
export DATABASE_URL="postgresql://erp_ci:$password@127.0.0.1:$port/$db?schema=public"
printf '::add-mask::%s\n' "$DATABASE_URL"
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
   M4_NON_PRODUCTION_CONFIRMED=YES node --test --test-reporter=tap apps/api/dist/equipment/equipment-asset-register.native.integration.spec.js | tee "$tmp/test.log"
   markers=(JAI_ASSET_CI_OWNER_DISPOSABLE_IDENTITY_PASS JAI_ASSET_NATIVE_CG_CONCURRENT_VERSION_AUDIT_SCOPE_PASS EQUIPMENT_CUSTODY_POST_LOCK_SESSION_REVOCATION_NO_EFFECTS_PASS EQUIPMENT_CUSTODY_COMPANY_SCOPED_HISTORY_CONFIDENTIALITY_PASS)
   ;;
 role-pm09)
   ROLE_UAT_NATIVE_CONFIRMED=YES ROLE_UAT_FIXTURE_IDENTITY="$identity" node deploy/uat/role-r16-urgent-documents-native.mjs | tee "$tmp/test.log"
   markers=(ROLE_R16_PM09_URGENT_DOCUMENTS_NATIVE_JOURNEY_PASS)
   ;;
 data-cutover)
   DATA_INTAKE_CUTOVER_SOURCE_TEST=YES DATA_INTAKE_COMPLETE_ONBOARDING_TEST=YES DATA_INTAKE_CANONICAL_IMPORT_TEST=YES DATA_INTAKE_FIXTURE_IDENTITY="$identity" DATA_INTAKE_FIXTURE_DATABASE_URL="$DATABASE_URL" node --test --test-reporter=tap deploy/uat/data-onboarding-complete-native-r14.test.mjs | tee "$tmp/test.log"
   markers=(DATA_R15_CUTOVER_SOURCE_NATIVE_PASS)
   ;;
 accounting)
   ACC_EXPANSION_NATIVE_TEST=YES ACC_EXPANSION_FIXTURE_DATABASE_URL="$DATABASE_URL" node deploy/uat/acc-expansion-r15-native.mjs | tee "$tmp/test.log"
   markers=(ACC_R15_OWNED_PG_IDENTITY_PASS ACC_R15_AP_CANONICAL_SOURCE_READ_PASS ACC_R15_ASSET_CANONICAL_SOURCE_READ_PASS ACC_R15_READ_ONLY_SCOPE_REVOCATION_PASS ACC_R16_FOREIGN_AUDIT_ACTOR_DENIAL_PASS ACC_EXPANSION_R15_NATIVE_PASS)
   ;;
 billing-consumer)
   ACC03_R16_CONSUMER_TEST=YES ACC03_NATIVE_TEST=YES ACC03_FIXTURE_IDENTITY="$identity" ACC03_FIXTURE_DATABASE_URL="$DATABASE_URL" node --test --test-reporter=tap deploy/uat/acc03-billing-r15-callsite-native.test.mjs | tee "$tmp/test.log"
   markers=(ACC03_R16_CONSUMER_NATIVE_PASS)
   ;;
 *) die ERP_PG_CI_UNKNOWN_STAGE;;
esac
for marker in "${markers[@]}"; do
  grep -Fq "$marker" "$tmp/test.log" || die ERP_PG_CI_FIXTURE_MARKER_HOLD
done
case "$stage" in
  equipment|data-cutover|billing-consumer)
    grep -Eq '^# pass [1-9][0-9]*$' "$tmp/test.log" && grep -Fxq '# fail 0' "$tmp/test.log" && grep -Fxq '# skipped 0' "$tmp/test.log" && grep -Fxq '# todo 0' "$tmp/test.log" || die ERP_PG_CI_NATIVE_RECEIPT_HOLD
    ;;
esac
