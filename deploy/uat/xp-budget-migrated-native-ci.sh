#!/usr/bin/env bash
# Affected XP_BUDGET_MIGRATED native proof within the existing consolidated CI job only.
# No retained database, external host, production activation or deployment.
set -euo pipefail
umask 077
die(){ printf '%s\n' "$1" >&2; exit 1; }
[[ ( "$#" == 0 || ( "$#" == 1 && ( "$1" == --direct-po-rejection || "$1" == --mapped-certification || "$1" == --reviewed-budget-revision || "$1" == --consolidated-submission || "$1" == --consolidated-decisions || "$1" == --certification-decisions ) ) ) && "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted && "$(uname -s)" == Linux ]] || die XP_BUDGET_MIGRATED_CI_HOST_HOLD
[[ "$(node -v)" == v24.21.0 && "$(pnpm -v)" == 12.10.1 ]] || die XP_BUDGET_MIGRATED_CI_TOOLCHAIN_HOLD
cd "$(git rev-parse --show-toplevel)"
[[ "$(pwd -P)" == "$(cd "${GITHUB_WORKSPACE:?}" && pwd -P)" ]] || die XP_BUDGET_MIGRATED_CI_WORKSPACE_HOLD
mode=full
if [[ "$#" == 1 ]]; then
  mode="${1#--}"
  NODE_ENV=test node --test apps/api/src/procurement/xp-budget-decision-transition.test.mjs
else
  NODE_ENV=test node --test apps/api/src/procurement/xp-budget-charge-allocation.test.mjs apps/api/src/procurement/xp-budget-retained-allocation.test.mjs apps/api/src/procurement/xp-budget-d02-reservation.test.mjs apps/api/src/procurement/xp-budget-terminal-reservation.test.mjs apps/api/src/procurement/xp-budget-decision-transition.test.mjs
fi
identity="$(openssl rand -hex 16)"
password="$(openssl rand -hex 24)"
executor_password="$(openssl rand -hex 24)"
ordinary_password="$(openssl rand -hex 24)"
rejector_password="$(openssl rand -hex 24)"
amender_password="$(openssl rand -hex 24)"
canceller_password="$(openssl rand -hex 24)"
po_rejector_password="$(openssl rand -hex 24)"
certification_password="$(openssl rand -hex 24)"
revision_password="$(openssl rand -hex 24)"
consolidated_password="$(openssl rand -hex 24)"
certification_approval_password="$(openssl rand -hex 24)"
certification_rejection_password="$(openssl rand -hex 24)"
release_password="$(openssl rand -hex 24)"
[[ "$identity" =~ ^[a-f0-9]{32}$ && "$password" =~ ^[a-f0-9]{48}$ ]] || die XP_BUDGET_MIGRATED_CI_RANDOM_HOLD
[[ "$executor_password" =~ ^[a-f0-9]{48}$ && "$ordinary_password" =~ ^[a-f0-9]{48}$ && "$rejector_password" =~ ^[a-f0-9]{48}$ && "$amender_password" =~ ^[a-f0-9]{48}$ && "$canceller_password" =~ ^[a-f0-9]{48}$ && "$po_rejector_password" =~ ^[a-f0-9]{48}$ && "$certification_password" =~ ^[a-f0-9]{48}$ && "$revision_password" =~ ^[a-f0-9]{48}$ && "$consolidated_password" =~ ^[a-f0-9]{48}$ && "$certification_approval_password" =~ ^[a-f0-9]{48}$ && "$certification_rejection_password" =~ ^[a-f0-9]{48}$ && "$release_password" =~ ^[a-f0-9]{48}$ ]] || die XP_BUDGET_MIGRATED_RANDOM_HOLD
printf '::add-mask::%s\n' "$password" "$executor_password" "$ordinary_password" "$rejector_password" "$amender_password" "$canceller_password" "$po_rejector_password" "$certification_password" "$revision_password" "$consolidated_password" "$certification_approval_password" "$certification_rejection_password" "$release_password"
name="erp-ci-xp-budget-$identity"
db="erp_xp_budget_$identity"
port=55436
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
  if [[ "$rc" == 0 ]]; then
    if [[ "$mode" == full ]]; then printf 'XP_BUDGET_MIGRATED_AFFECTED_NATIVE_CI_PASS; cleanup=owned; productionAuthorized=false\n'
    elif [[ "$mode" == direct-po-rejection ]]; then printf 'XP_BUDGET_D03_FOCUSED_NATIVE_CI_PASS; cleanup=owned; fullSuiteExecuted=false; productionAuthorized=false\n'
    elif [[ "$mode" == mapped-certification ]]; then printf 'XP_BUDGET_D04_CERTIFICATION_FOCUSED_NATIVE_CI_PASS; cleanup=owned; fullSuiteExecuted=false; productionAuthorized=false\n'
    elif [[ "$mode" == reviewed-budget-revision ]]; then printf 'XP_BUDGET_D06_REVISION_FOCUSED_NATIVE_CI_PASS; cleanup=owned; fullSuiteExecuted=false; productionAuthorized=false\n'
    elif [[ "$mode" == consolidated-submission ]]; then printf 'XP_BUDGET_D05_CONSOLIDATED_FOCUSED_NATIVE_CI_PASS; cleanup=owned; fullSuiteExecuted=false; productionAuthorized=false\n'
    elif [[ "$mode" == consolidated-decisions ]]; then printf 'XP_BUDGET_D05_DECISIONS_FOCUSED_NATIVE_CI_PASS; cleanup=owned; fullSuiteExecuted=false; productionAuthorized=false\n'
    else printf 'XP_BUDGET_D04_DECISIONS_FOCUSED_NATIVE_CI_PASS; cleanup=owned; fullSuiteExecuted=false; productionAuthorized=false\n'; fi
  fi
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
[[ "$cid" =~ ^[a-f0-9]{64}$ && "$(docker inspect --format '{{index .Config.Labels "erp.ci.owner"}}' "$cid")" == "$identity" ]] || die XP_BUDGET_MIGRATED_CI_OWNERSHIP_HOLD
sql(){ docker exec -e PGPASSWORD="$password" "$cid" psql -X -w -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$port" -U erp_ci -d "$db" -Atc "$1"; }
ready=false
for i in $(seq 1 90); do
  if sql 'SELECT 1' >/dev/null 2>&1; then ready=true; break; fi
  sleep 1
done
[[ "$ready" == true ]] || die XP_BUDGET_MIGRATED_CI_START_TIMEOUT
[[ "$(sql "SELECT current_database()||'|'||current_user||'|'||current_setting('server_version_num')||'|'||host(inet_server_addr())||'|'||inet_server_port()")" == "$db|erp_ci|170011|127.0.0.1|$port" ]] || die XP_BUDGET_MIGRATED_CI_IDENTITY_HOLD
sql "ALTER DATABASE \"$db\" SET xp_budget_fixture.identity TO '$identity'" >/dev/null
[[ "$(sql "SELECT current_setting('xp_budget_fixture.identity',true)")" == "$identity" ]] || die XP_BUDGET_MIGRATED_CI_MARKER_HOLD
unset DIRECT_URL XP_MIGRATION_DATABASE_URL SHADOW_DATABASE_URL ERP_LEGACY_FIXTURE
export DATABASE_URL="postgresql://erp_ci:$password@127.0.0.1:$port/$db?schema=public"
printf '::add-mask::%s\n' "$DATABASE_URL"
export ERP_XP_BUDGET_TEST_ID="$identity" NODE_ENV=test ERP_XP_BUDGET_FIXTURE_FILE="$tmp/fixture.json" STORAGE_ROOT="$tmp/docs" DOCUMENT_UPLOAD_TEMP_ROOT="$tmp/uploads"
mkdir -p "$STORAGE_ROOT" "$DOCUMENT_UPLOAD_TEMP_ROOT"
# Verify the actual application client's target before migrating anything.
(
 cd apps/api
 node --input-type=commonjs <<'NODE'
const {PrismaClient}=require('@prisma/client');
const db=new PrismaClient();
(async()=>{
 const rows=await db.$queryRaw`SELECT current_database() AS db, current_user AS role, current_setting('xp_budget_fixture.identity',true) AS identity, current_setting('server_version_num') AS version, host(inet_server_addr()) AS address, inet_server_port() AS port`;
 const r=rows[0],id=process.env.ERP_XP_BUDGET_TEST_ID;
 if(rows.length!==1||!r||r.db!=='erp_xp_budget_'+id||r.role!=='erp_ci'||r.identity!==id||r.version!=='170011'||r.address!=='127.0.0.1'||r.port!==55436)throw Error('XP_BUDGET_MIGRATED_CI_PRISMA_IDENTITY_HOLD');
})().catch(()=>{console.error('XP_BUDGET_MIGRATED_CI_PRISMA_IDENTITY_HOLD');process.exitCode=1;}).finally(()=>db.$disconnect());
NODE
)
pnpm prisma:migrate:deploy
[[ "$(sql "SELECT (SELECT count(*) FROM public.companies)||'|'||(SELECT count(*) FROM public.users)")" == '0|0' ]] || die XP_BUDGET_MIGRATED_CI_NONEMPTY
# Only the owned empty fixture may replace the dormant consolidated stage
# checks for the D05 proof. Retained migrations/ordinary admissions unchanged.
if [[ "$mode" == full || "$mode" == consolidated-submission || "$mode" == consolidated-decisions ]]; then
  docker exec -i -e PGPASSWORD="$password" "$cid" psql -X -w -v ON_ERROR_STOP=1 -v fixture_identity="$identity" -h 127.0.0.1 -p "$port" -U erp_ci -d "$db" < deploy/uat/xp-budget-consolidated-stage-fixture.sql >/dev/null
fi
# Seed via actual services BEFORE installing rollback-only held SQL in this
# verified isolated DB. The only durable effects live inside the owned fixture.
if [[ "$mode" == direct-po-rejection ]]; then
  node deploy/uat/xp-budget-migrated-native.mjs seed-direct-po-rejection
elif [[ "$mode" == mapped-certification ]]; then
  node deploy/uat/xp-budget-migrated-native.mjs seed-certification
elif [[ "$mode" == certification-decisions ]]; then
  node deploy/uat/xp-budget-migrated-native.mjs seed-certification-decisions
elif [[ "$mode" == reviewed-budget-revision ]]; then
  node deploy/uat/xp-budget-migrated-native.mjs seed-budget-revision
elif [[ "$mode" == consolidated-submission ]]; then
  node deploy/uat/xp-budget-migrated-native.mjs seed-consolidated
elif [[ "$mode" == consolidated-decisions ]]; then
  node deploy/uat/xp-budget-migrated-native.mjs seed-consolidated-decisions
else
  node deploy/uat/xp-budget-migrated-native.mjs seed
fi
install_candidate(){
  local file="$1" expected="$2"
  [[ "$(git hash-object "$file")" == "$expected" && "$(tail -n 1 "$file")" == 'ROLLBACK;' ]] || die XP_BUDGET_CANDIDATE_BLOB_HOLD
  sed '$s/^ROLLBACK;$/COMMIT;/' "$file" | docker exec -i -e PGPASSWORD="$password" "$cid" psql -X -w -v ON_ERROR_STOP=1 -v fixture_identity="$identity" -h 127.0.0.1 -p "$port" -U erp_ci -d "$db" >/dev/null
}
install_candidate deploy/uat/xp-budget-version-store-candidate.sql b1da083fdb802874666ef97e11b8cdad37b33b87
install_candidate deploy/uat/xp-budget-writer-guard-candidate.sql 35715855f88fcfcc78c3cfc3926696bfab441939
docker exec -i -e PGPASSWORD="$password" "$cid" psql -X -w -v ON_ERROR_STOP=1 -v fixture_identity="$identity" -v fixture_database="$db" -v executor_password="$executor_password" -v ordinary_password="$ordinary_password" -v rejector_password="$rejector_password" -v amender_password="$amender_password" -v canceller_password="$canceller_password" -v po_rejector_password="$po_rejector_password" -h 127.0.0.1 -p "$port" -U erp_ci -d "$db" < deploy/uat/xp-budget-migrated-executor.sql >/dev/null
if [[ "$mode" == full || "$mode" == mapped-certification || "$mode" == certification-decisions ]]; then
  docker exec -i -e PGPASSWORD="$password" "$cid" psql -X -w -v ON_ERROR_STOP=1 -v fixture_identity="$identity" -v fixture_database="$db" -v certification_password="$certification_password" -h 127.0.0.1 -p "$port" -U erp_ci -d "$db" < deploy/uat/xp-budget-certification-fixture.sql >/dev/null
  export ERP_XP_BUDGET_CERTIFICATION_URL="postgresql://xp_budget_certification_submitter:$certification_password@127.0.0.1:$port/$db?schema=public"
  printf '::add-mask::%s\n' "$ERP_XP_BUDGET_CERTIFICATION_URL"
fi
if [[ "$mode" == full || "$mode" == reviewed-budget-revision ]]; then
  docker exec -i -e PGPASSWORD="$password" "$cid" psql -X -w -v ON_ERROR_STOP=1 -v fixture_identity="$identity" -v fixture_database="$db" -v revision_password="$revision_password" -h 127.0.0.1 -p "$port" -U erp_ci -d "$db" < deploy/uat/xp-budget-revision-fixture.sql >/dev/null
  export ERP_XP_BUDGET_REVISION_URL="postgresql://xp_budget_revision_approver:$revision_password@127.0.0.1:$port/$db?schema=public"
  printf '::add-mask::%s\n' "$ERP_XP_BUDGET_REVISION_URL"
fi
if [[ "$mode" == full || "$mode" == consolidated-submission || "$mode" == consolidated-decisions ]]; then
  docker exec -i -e PGPASSWORD="$password" "$cid" psql -X -w -v ON_ERROR_STOP=1 -v fixture_identity="$identity" -v fixture_database="$db" -v consolidated_password="$consolidated_password" -h 127.0.0.1 -p "$port" -U erp_ci -d "$db" < deploy/uat/xp-budget-consolidated-submit-fixture.sql >/dev/null
  export ERP_XP_BUDGET_CONSOLIDATED_URL="postgresql://xp_budget_consolidated_submitter:$consolidated_password@127.0.0.1:$port/$db?schema=public"
  printf '::add-mask::%s\n' "$ERP_XP_BUDGET_CONSOLIDATED_URL"
fi
if [[ "$mode" == full || "$mode" == certification-decisions ]]; then
  docker exec -i -e PGPASSWORD="$password" "$cid" psql -X -w -v ON_ERROR_STOP=1 -v fixture_identity="$identity" -v fixture_database="$db" -v certification_approval_password="$certification_approval_password" -v certification_rejection_password="$certification_rejection_password" -h 127.0.0.1 -p "$port" -U erp_ci -d "$db" < deploy/uat/xp-budget-certification-decision-fixture.sql >/dev/null
  export ERP_XP_BUDGET_CERTIFICATION_APPROVAL_URL="postgresql://xp_budget_certification_approver:$certification_approval_password@127.0.0.1:$port/$db?schema=public"
  export ERP_XP_BUDGET_CERTIFICATION_REJECTION_URL="postgresql://xp_budget_certification_rejector:$certification_rejection_password@127.0.0.1:$port/$db?schema=public"
  printf '::add-mask::%s\n' "$ERP_XP_BUDGET_CERTIFICATION_APPROVAL_URL" "$ERP_XP_BUDGET_CERTIFICATION_REJECTION_URL"
  docker exec -i -e PGPASSWORD="$password" "$cid" psql -X -w -v ON_ERROR_STOP=1 -v fixture_identity="$identity" -v fixture_database="$db" -v release_password="$release_password" -h 127.0.0.1 -p "$port" -U erp_ci -d "$db" < deploy/uat/xp-budget-subcontract-release-fixture.sql >/dev/null
  export ERP_XP_BUDGET_CERTIFICATION_REVERSAL_URL="postgresql://xp_budget_certification_reverser:$release_password@127.0.0.1:$port/$db?schema=public"
  export ERP_XP_BUDGET_VARIATION_REVERSAL_URL="postgresql://xp_budget_variation_reverser:$release_password@127.0.0.1:$port/$db?schema=public"
  export ERP_XP_BUDGET_AGREEMENT_CANCELLATION_URL="postgresql://xp_budget_agreement_canceller:$release_password@127.0.0.1:$port/$db?schema=public"
  printf '::add-mask::%s\n' "$ERP_XP_BUDGET_CERTIFICATION_REVERSAL_URL" "$ERP_XP_BUDGET_VARIATION_REVERSAL_URL" "$ERP_XP_BUDGET_AGREEMENT_CANCELLATION_URL"
fi
[[ "$(sql "SELECT count(*) FROM pg_trigger WHERE tgname='xp_budget_domain_writer_guard' AND NOT tgisinternal")" == 23 ]] || die XP_BUDGET_MIGRATED_INSTALL_HOLD
export ERP_XP_BUDGET_EXECUTOR_URL="postgresql://xp_budget_executor:$executor_password@127.0.0.1:$port/$db?schema=public"
export ERP_XP_BUDGET_ORDINARY_URL="postgresql://xp_budget_ordinary:$ordinary_password@127.0.0.1:$port/$db?schema=public"
export ERP_XP_BUDGET_REJECTOR_URL="postgresql://xp_budget_rejector:$rejector_password@127.0.0.1:$port/$db?schema=public"
export ERP_XP_BUDGET_AMENDER_URL="postgresql://xp_budget_po_amender:$amender_password@127.0.0.1:$port/$db?schema=public"
export ERP_XP_BUDGET_CANCELLER_URL="postgresql://xp_budget_po_canceller:$canceller_password@127.0.0.1:$port/$db?schema=public"
export ERP_XP_BUDGET_PO_REJECTOR_URL="postgresql://xp_budget_po_rejector:$po_rejector_password@127.0.0.1:$port/$db?schema=public"
printf '::add-mask::%s\n' "$ERP_XP_BUDGET_PO_REJECTOR_URL" "$ERP_XP_BUDGET_EXECUTOR_URL" "$ERP_XP_BUDGET_ORDINARY_URL" "$ERP_XP_BUDGET_REJECTOR_URL" "$ERP_XP_BUDGET_AMENDER_URL" "$ERP_XP_BUDGET_CANCELLER_URL"
if [[ "$mode" == direct-po-rejection ]]; then
  node deploy/uat/xp-budget-migrated-native.mjs exercise-direct-po-rejection | tee "$tmp/test.log"
  grep -Fq '"status":"XP_BUDGET_DIRECT_PO_REJECTION_NATIVE_PASS"' "$tmp/test.log" || die XP_BUDGET_DIRECT_PO_REJECTION_RECEIPT_HOLD
  printf '%s\n' 'XP_BUDGET_D03_FOCUSED_ONLY; fullSuiteExecuted=false; releaseAdmission=false'
  exit 0
fi
if [[ "$mode" == mapped-certification ]]; then
  node deploy/uat/xp-budget-migrated-native.mjs exercise-certification | tee "$tmp/test.log"
  grep -Fq '"status":"XP_BUDGET_MAPPED_CERTIFICATION_SUBMISSION_NATIVE_PASS"' "$tmp/test.log" || die XP_BUDGET_CERTIFICATION_RECEIPT_HOLD
  printf '%s\n' 'XP_BUDGET_D04_CERTIFICATION_FOCUSED_ONLY; fullSuiteExecuted=false; releaseAdmission=false'
  exit 0
fi
if [[ "$mode" == reviewed-budget-revision ]]; then
  node deploy/uat/xp-budget-migrated-native.mjs exercise-budget-revision | tee "$tmp/test.log"
  grep -Fq '"status":"XP_BUDGET_PROTECTED_REVIEWED_REVISION_NATIVE_PASS"' "$tmp/test.log" || die XP_BUDGET_REVIEWED_REVISION_RECEIPT_HOLD
  printf '%s\n' 'XP_BUDGET_D06_REVISION_FOCUSED_ONLY; fullSuiteExecuted=false; releaseAdmission=false'
  exit 0
fi
if [[ "$mode" == consolidated-submission ]]; then
  NODE_ENV=test node --test apps/api/src/procurement/xp-budget-consolidated-scope.test.mjs
  node deploy/uat/xp-budget-migrated-native.mjs exercise-consolidated | tee "$tmp/test.log"
  grep -Fq '"status":"XP_BUDGET_CONSOLIDATED_SUBMISSION_NATIVE_PASS"' "$tmp/test.log" || die XP_BUDGET_CONSOLIDATED_SUBMISSION_RECEIPT_HOLD
  printf '%s\n' 'XP_BUDGET_D05_CONSOLIDATED_FOCUSED_ONLY; fullSuiteExecuted=false; releaseAdmission=false'
  exit 0
fi
if [[ "$mode" == consolidated-decisions ]]; then
  node deploy/uat/xp-budget-migrated-native.mjs exercise-consolidated-decisions | tee "$tmp/test.log"
  grep -Fq '"status":"XP_BUDGET_CONSOLIDATED_DECISIONS_NATIVE_PASS"' "$tmp/test.log" || die XP_BUDGET_CONSOLIDATED_DECISIONS_RECEIPT_HOLD
  printf '%s\n' 'XP_BUDGET_D05_DECISIONS_FOCUSED_ONLY; fullSuiteExecuted=false; releaseAdmission=false'
  exit 0
fi
if [[ "$mode" == certification-decisions ]]; then
  node deploy/uat/xp-budget-migrated-native.mjs exercise-certification-decisions | tee "$tmp/test.log"
  grep -Fq '"status":"XP_BUDGET_MAPPED_CERTIFICATION_DECISIONS_NATIVE_PASS"' "$tmp/test.log" || die XP_BUDGET_CERTIFICATION_DECISIONS_RECEIPT_HOLD
  grep -Fq '"status":"XP_BUDGET_PROTECTED_SUBCONTRACT_RELEASES_NATIVE_PASS"' "$tmp/test.log" || die XP_BUDGET_SUBCONTRACT_RELEASES_RECEIPT_HOLD
  printf '%s\n' 'XP_BUDGET_D04_DECISIONS_FOCUSED_ONLY; fullSuiteExecuted=false; releaseAdmission=false'
  exit 0
fi
NODE_ENV=test node --test apps/api/src/procurement/xp-budget-consolidated-scope.test.mjs
node deploy/uat/xp-budget-migrated-native.mjs exercise | tee "$tmp/test.log"
grep -Fqx 'XP_BUDGET_FULL_COST_ALLOCATION_NATIVE_PASS' "$tmp/test.log" || die XP_BUDGET_FULL_COST_ALLOCATION_RECEIPT_HOLD
grep -Fq '"status":"XP_BUDGET_CONSOLIDATED_DECISIONS_NATIVE_PASS"' "$tmp/test.log" || die XP_BUDGET_CONSOLIDATED_DECISIONS_RECEIPT_HOLD
grep -Fq '"status":"XP_BUDGET_MAPPED_CERTIFICATION_DECISIONS_NATIVE_PASS"' "$tmp/test.log" || die XP_BUDGET_CERTIFICATION_DECISIONS_RECEIPT_HOLD
grep -Fq '"status":"XP_BUDGET_PROTECTED_SUBCONTRACT_RELEASES_NATIVE_PASS"' "$tmp/test.log" || die XP_BUDGET_SUBCONTRACT_RELEASES_RECEIPT_HOLD
grep -Fq '"status":"XP_BUDGET_CONSOLIDATED_SUBMISSION_NATIVE_PASS"' "$tmp/test.log" || die XP_BUDGET_CONSOLIDATED_SUBMISSION_RECEIPT_HOLD
grep -Fq '"status":"XP_BUDGET_PROTECTED_REVIEWED_REVISION_NATIVE_PASS"' "$tmp/test.log" || die XP_BUDGET_REVIEWED_REVISION_RECEIPT_HOLD
grep -Fq '"status":"XP_BUDGET_MAPPED_CERTIFICATION_SUBMISSION_NATIVE_PASS"' "$tmp/test.log" || die XP_BUDGET_CERTIFICATION_RECEIPT_HOLD
grep -Fq '"status":"XP_BUDGET_MAPPED_SUBCONTRACT_REVISED_LIMIT_NATIVE_PASS"' "$tmp/test.log" || die XP_BUDGET_MAPPED_SUBCONTRACT_RECEIPT_HOLD
grep -Fq '"status":"XP_BUDGET_MIGRATED_SUBMISSION_PASS"' "$tmp/test.log" || die XP_BUDGET_MIGRATED_TEST_RECEIPT_HOLD


grep -Fq '"supplierRejectionRelease":true' "$tmp/test.log" || die XP_BUDGET_MIGRATED_REJECTION_RECEIPT_HOLD

grep -Fq '"atomicAmendmentReplacement":true' "$tmp/test.log" || die XP_BUDGET_MIGRATED_AMENDMENT_RECEIPT_HOLD
grep -Fq '"amendmentConcurrency":true' "$tmp/test.log" || die XP_BUDGET_MIGRATED_AMENDMENT_CONCURRENCY_HOLD

grep -Fq '"protectedCancellationRelease":true' "$tmp/test.log" || die XP_BUDGET_MIGRATED_CANCELLATION_RECEIPT_HOLD
grep -Fq '"cancellationConcurrency":true' "$tmp/test.log" || die XP_BUDGET_MIGRATED_CANCELLATION_CONCURRENCY_HOLD
grep -Fq '"cancellationRollback":true' "$tmp/test.log" || die XP_BUDGET_MIGRATED_CANCELLATION_ROLLBACK_HOLD

grep -Fq '"status":"XP_BUDGET_DIRECT_PO_REJECTION_NATIVE_PASS"' "$tmp/test.log" || die XP_BUDGET_DIRECT_PO_REJECTION_RECEIPT_HOLD
