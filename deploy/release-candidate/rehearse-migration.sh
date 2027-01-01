#!/usr/bin/env bash
set -euo pipefail

RC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$RC_DIR/../.." && pwd)"
cd "$REPO_ROOT"

fail() {
  echo "V1.0-E migration-aware rehearsal failed: $*" >&2
  exit 1
}

: "${RC_NON_PRODUCTION_CONFIRMED:=}"
: "${RC_PREVIOUS_RELEASE_COMMIT:=}"
: "${RC_BASE_DATABASE_URL:=${DATABASE_URL:-}}"
: "${RELEASE_COMMIT:=${GITHUB_SHA:-}}"
: "${RC_ENVIRONMENT:=ci}"
: "${RC_EVIDENCE_FILE:=/tmp/v1-0-e-rehearsal.json}"
: "${RC_POSTGRES_TOOL_MODE:=docker}"

printf '%s\n' '{"version":1,"rehearsalStatus":"INCOMPLETE"}' > "$RC_EVIDENCE_FILE"
chmod 600 "$RC_EVIDENCE_FILE"

[[ "$RC_NON_PRODUCTION_CONFIRMED" == "YES" ]] || fail "RC_NON_PRODUCTION_CONFIRMED must equal YES"
[[ "$RELEASE_COMMIT" =~ ^[0-9a-fA-F]{40}$ ]] || fail "RELEASE_COMMIT must be a full Git SHA"
[[ "$RC_PREVIOUS_RELEASE_COMMIT" =~ ^[0-9a-fA-F]{40}$ ]] || fail "RC_PREVIOUS_RELEASE_COMMIT must be a full Git SHA"
[[ -n "$RC_BASE_DATABASE_URL" ]] || fail "RC_BASE_DATABASE_URL or DATABASE_URL is required"

normalized_environment="${RC_ENVIRONMENT,,}"
normalized_environment="${normalized_environment#"${normalized_environment%%[![:space:]]*}"}"
normalized_environment="${normalized_environment%"${normalized_environment##*[![:space:]]}"}"
[[ -n "$normalized_environment" && "$normalized_environment" != "production" ]] || fail "rehearsal must use a non-Production environment"
RC_ENVIRONMENT="$normalized_environment"

actual_commit="$(git rev-parse HEAD)"
[[ "$actual_commit" == "$RELEASE_COMMIT" ]] || fail "exact checkout mismatch: expected $RELEASE_COMMIT, got $actual_commit"
[[ -z "$(git status --porcelain)" ]] || fail "rehearsal requires a clean Git working tree"
git cat-file -e "$RC_PREVIOUS_RELEASE_COMMIT^{commit}" 2>/dev/null || fail "previous release commit is unavailable"
git merge-base --is-ancestor "$RC_PREVIOUS_RELEASE_COMMIT" "$RELEASE_COMMIT" || fail "previous release is not an ancestor of candidate"

if git diff --quiet "$RC_PREVIOUS_RELEASE_COMMIT" "$RELEASE_COMMIT" -- apps/api/prisma/migrations; then
  fail "migration-aware rehearsal requires at least one forward migration"
fi
schema_mode="migration-aware-sql-only"
if ! git diff --quiet "$RC_PREVIOUS_RELEASE_COMMIT" "$RELEASE_COMMIT" -- apps/api/prisma/schema.prisma; then
  previous_schema_check="$(mktemp)"
  git show "$RC_PREVIOUS_RELEASE_COMMIT:apps/api/prisma/schema.prisma" > "$previous_schema_check"
  if ! schema_mode="$(node "$RC_DIR/schema-contract.mjs" "$previous_schema_check" apps/api/prisma/schema.prisma)"; then
    rm -f "$previous_schema_check"
    fail "schema evolution is outside the bounded reviewed contracts"
  fi
  rm -f "$previous_schema_check"
fi

business_functions=false
business_functions_historical=NOT_APPLICABLE
business_functions_rollback=NOT_APPLICABLE
export BUSINESS_FUNCTIONS_UPGRADE=NO
if [[ "$schema_mode" == migration-aware-business-functions-* ]]; then
  [[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted && "$RC_ENVIRONMENT" == ci ]] ||
    fail "business function historical rehearsal requires an owned GitHub-hosted CI service"
  business_functions=true
  if [[ "$schema_mode" == migration-aware-business-functions-schema ]]; then
    fail "business function-only predecessor requires its dedicated populated rehearsal"
  fi
  schema_mode="migration-aware-${schema_mode#migration-aware-business-functions-}"
fi

hr_allowance=false
hr_allowance_historical=NOT_APPLICABLE
hr_allowance_rollback=NOT_APPLICABLE
export HR_ALLOWANCE_SCHEMA_UPGRADE=NO
if [[ "$schema_mode" == migration-aware-hr-allowance-* ]]; then
  [[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted && "$RC_ENVIRONMENT" == ci ]] ||
    fail "HR allowance historical rehearsal requires an owned GitHub-hosted CI service"
  hr_allowance=true
  if [[ "$schema_mode" == migration-aware-hr-allowance-schema ]]; then
    fail "HR allowance-only predecessor requires its dedicated populated rehearsal"
  fi
  schema_mode="migration-aware-${schema_mode#migration-aware-hr-allowance-}"
fi

# Set from the exact migration delta below; the held GL layer has no Prisma schema mode.
gl_operational=false
gl_operational_historical=NOT_APPLICABLE
gl_operational_rollback=NOT_APPLICABLE
export GL_OPERATIONAL_UPGRADE=NO
project_access=false
project_access_historical=NOT_APPLICABLE
project_access_rollback=NOT_APPLICABLE
export PROJECT_ACCESS_UPGRADE=NO
site_change=false
site_change_historical=NOT_APPLICABLE
site_change_rollback=NOT_APPLICABLE
export SITE_CHANGE_UPGRADE=NO

xp_billing=false
xp_billing_historical=NOT_APPLICABLE
xp_billing_rollback=NOT_APPLICABLE
xp_billing_runtime=NOT_APPLICABLE
export XP_BILLING_SCHEMA_UPGRADE=NO
if [[ "$schema_mode" == migration-aware-xp-billing-* ]]; then
  [[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted && "$RC_ENVIRONMENT" == ci ]] ||
    fail "XP/billing historical rehearsal requires an owned GitHub-hosted CI service"
  xp_billing=true
  if [[ "$schema_mode" == migration-aware-xp-billing-schema ]]; then
    fail "XP/billing-only predecessor requires its dedicated populated rehearsal"
  fi
  schema_mode="migration-aware-${schema_mode#migration-aware-xp-billing-}"
fi
hr_accounting_successor=false
hr_accounting_source=NOT_APPLICABLE
hr_accounting_history=NOT_APPLICABLE
hr_accounting_rollback=NOT_APPLICABLE
export HR_ACCOUNTING_SUCCESSOR_UPGRADE=NO
if [[ "$schema_mode" == migration-aware-hr-accounting-successor-* ]]; then
  hr_accounting_successor=true
  export HR_ACCOUNTING_SUCCESSOR_UPGRADE=YES
  if [[ "$schema_mode" == migration-aware-hr-accounting-successor-schema ]]; then
    fail "successor-only predecessor requires the dedicated populated successor rehearsal"
  fi
  schema_mode="migration-aware-${schema_mode#migration-aware-hr-accounting-successor-}"
fi

pur07_schema=false
pur12_schema=false
pur01_schema=false
pur04_schema=false
pm02_schema=false
fm02_schema=false
material_uom_stage_c_schema=false
material_uom_effect_schema=false
material_uom_schema=false
physical_schema=false
transfer_schema=false
receiving_schema=false
site_issue_schema=false
plan_issue_schema=false
material_plan_schema=false
material_request_schema=false
stock_count_schema=false
hr_schema=false
hr_document_schema=false
hr_proof=false
customer_schema=false
successor_mode="$schema_mode"
ss16_schema=false
export SS16_SCHEMA_UPGRADE=NO
if [[ "$successor_mode" == "migration-aware-ss16-schema" ]]; then
  ss16_schema=true
  successor_mode="migration-aware-sql-only"
elif [[ "$successor_mode" == migration-aware-ss16-* ]]; then
  ss16_schema=true
  successor_mode="migration-aware-${successor_mode#migration-aware-ss16-}"
fi
if [[ "$ss16_schema" == true ]]; then export SS16_SCHEMA_UPGRADE=YES; fi
export PUR07_SCHEMA_UPGRADE=NO PUR12_SCHEMA_UPGRADE=NO
export PUR01_SCHEMA_UPGRADE=NO PUR04_SCHEMA_UPGRADE=NO
export PM02_SCHEMA_UPGRADE=NO
export FM02_SCHEMA_UPGRADE=NO
export MATERIAL_UOM_STAGE_C_SCHEMA_UPGRADE=NO
export MATERIAL_UOM_EFFECT_SCHEMA_UPGRADE=NO
export MATERIAL_UOM_SCHEMA_UPGRADE=NO
export SUBCONTRACT_PHYSICAL_SCHEMA_UPGRADE=NO
export TRANSFER_SCHEMA_UPGRADE=NO
export RECEIVING_SCHEMA_UPGRADE=NO
export SITE_ISSUE_SCHEMA_UPGRADE=NO
export MATERIAL_PLAN_ISSUE_SCHEMA_UPGRADE=NO
export MATERIAL_PLAN_SCHEMA_UPGRADE=NO
export MATERIAL_REQUEST_SCHEMA_UPGRADE=NO
export STOCK_COUNT_SCHEMA_UPGRADE=NO
export HR_SCHEMA_UPGRADE=NO
export HR_DOCUMENT_SCHEMA_UPGRADE=NO
if [[ "$successor_mode" == "migration-aware-pur07-schema" ]]; then
  pur07_schema=true
  successor_mode="migration-aware-sql-only"
elif [[ "$successor_mode" == migration-aware-pur07-* ]]; then
  pur07_schema=true
  successor_mode="migration-aware-${successor_mode#migration-aware-pur07-}"
fi
if [[ "$successor_mode" == "migration-aware-pur12-schema" ]]; then
  pur12_schema=true
  successor_mode="migration-aware-sql-only"
elif [[ "$successor_mode" == migration-aware-pur12-* ]]; then
  pur12_schema=true
  successor_mode="migration-aware-${successor_mode#migration-aware-pur12-}"
fi
if [[ "$pur07_schema" == true ]]; then export PUR07_SCHEMA_UPGRADE=YES; fi
if [[ "$pur12_schema" == true ]]; then export PUR12_SCHEMA_UPGRADE=YES; fi
if [[ "$successor_mode" == "migration-aware-pur01-schema" ]]; then
  pur01_schema=true
  successor_mode="migration-aware-sql-only"
elif [[ "$successor_mode" == migration-aware-pur01-* ]]; then
  pur01_schema=true
  successor_mode="migration-aware-${successor_mode#migration-aware-pur01-}"
fi
if [[ "$successor_mode" == "migration-aware-pur04-schema" ]]; then
  pur04_schema=true
  successor_mode="migration-aware-sql-only"
elif [[ "$successor_mode" == migration-aware-pur04-* ]]; then
  pur04_schema=true
  successor_mode="migration-aware-${successor_mode#migration-aware-pur04-}"
fi
if [[ "$pur01_schema" == true ]]; then export PUR01_SCHEMA_UPGRADE=YES; fi
if [[ "$pur04_schema" == true ]]; then export PUR04_SCHEMA_UPGRADE=YES; fi
if [[ "$successor_mode" == "migration-aware-pm02-schema" ]]; then
  pm02_schema=true
  successor_mode="migration-aware-sql-only"
elif [[ "$successor_mode" == migration-aware-pm02-* ]]; then
  pm02_schema=true
  successor_mode="migration-aware-${successor_mode#migration-aware-pm02-}"
fi
if [[ "$pm02_schema" == true ]]; then export PM02_SCHEMA_UPGRADE=YES; fi
if [[ "$successor_mode" == "migration-aware-fm02-schema" ]]; then
  fm02_schema=true
  successor_mode="migration-aware-sql-only"
elif [[ "$successor_mode" == migration-aware-fm02-* ]]; then
  fm02_schema=true
  successor_mode="migration-aware-${successor_mode#migration-aware-fm02-}"
fi
if [[ "$fm02_schema" == true ]]; then export FM02_SCHEMA_UPGRADE=YES; fi
if [[ "$successor_mode" == "migration-aware-material-uom-stage-c-schema" ]]; then
  material_uom_stage_c_schema=true
  successor_mode="migration-aware-sql-only"
elif [[ "$successor_mode" == migration-aware-material-uom-stage-c-* ]]; then
  material_uom_stage_c_schema=true
  successor_mode="migration-aware-${successor_mode#migration-aware-material-uom-stage-c-}"
fi
if [[ "$material_uom_stage_c_schema" == true ]]; then export MATERIAL_UOM_STAGE_C_SCHEMA_UPGRADE=YES; fi
if [[ "$successor_mode" == "migration-aware-material-uom-effect-schema" ]]; then
  material_uom_effect_schema=true
  successor_mode="migration-aware-sql-only"
elif [[ "$successor_mode" == migration-aware-material-uom-effect-* ]]; then
  material_uom_effect_schema=true
  successor_mode="migration-aware-${successor_mode#migration-aware-material-uom-effect-}"
fi
if [[ "$material_uom_effect_schema" == true ]]; then export MATERIAL_UOM_EFFECT_SCHEMA_UPGRADE=YES; fi
if [[ "$successor_mode" == "migration-aware-material-uom-schema" ]]; then
  material_uom_schema=true
  successor_mode="migration-aware-sql-only"
elif [[ "$successor_mode" == migration-aware-material-uom-* ]]; then
  material_uom_schema=true
  successor_mode="migration-aware-${successor_mode#migration-aware-material-uom-}"
fi
if [[ "$material_uom_schema" == true ]]; then export MATERIAL_UOM_SCHEMA_UPGRADE=YES; fi
if [[ "$successor_mode" == "migration-aware-subcontract-physical-schema" ]]; then
  physical_schema=true
  successor_mode="migration-aware-sql-only"
elif [[ "$successor_mode" == migration-aware-subcontract-physical-* ]]; then
  physical_schema=true
  successor_mode="migration-aware-${successor_mode#migration-aware-subcontract-physical-}"
fi
if [[ "$physical_schema" == true ]]; then export SUBCONTRACT_PHYSICAL_SCHEMA_UPGRADE=YES; fi
if [[ "$successor_mode" == "migration-aware-transfer-schema" ]]; then
  transfer_schema=true
  successor_mode="migration-aware-sql-only"
elif [[ "$successor_mode" == migration-aware-transfer-* ]]; then
  transfer_schema=true
  successor_mode="migration-aware-${successor_mode#migration-aware-transfer-}"
fi
if [[ "$transfer_schema" == true ]]; then export TRANSFER_SCHEMA_UPGRADE=YES; fi
if [[ "$successor_mode" == "migration-aware-receiving-schema" ]]; then
  receiving_schema=true
  successor_mode="migration-aware-sql-only"
elif [[ "$successor_mode" == migration-aware-receiving-* ]]; then
  receiving_schema=true
  successor_mode="migration-aware-${successor_mode#migration-aware-receiving-}"
fi
if [[ "$receiving_schema" == true ]]; then export RECEIVING_SCHEMA_UPGRADE=YES; fi
if [[ "$successor_mode" == "migration-aware-site-issue-schema" ]]; then
  site_issue_schema=true
  successor_mode="migration-aware-sql-only"
elif [[ "$successor_mode" == migration-aware-site-issue-* ]]; then
  site_issue_schema=true
  successor_mode="migration-aware-${successor_mode#migration-aware-site-issue-}"
fi
if [[ "$site_issue_schema" == true ]]; then export SITE_ISSUE_SCHEMA_UPGRADE=YES; fi
if [[ "$successor_mode" == "migration-aware-plan-issue-schema" ]]; then
  plan_issue_schema=true
  successor_mode="migration-aware-sql-only"
elif [[ "$successor_mode" == migration-aware-plan-issue-* ]]; then
  plan_issue_schema=true
  successor_mode="migration-aware-${successor_mode#migration-aware-plan-issue-}"
fi
if [[ "$plan_issue_schema" == true ]]; then export MATERIAL_PLAN_ISSUE_SCHEMA_UPGRADE=YES; fi
if [[ "$successor_mode" == "migration-aware-material-plan-schema" ]]; then
  material_plan_schema=true
  successor_mode="migration-aware-sql-only"
elif [[ "$successor_mode" == migration-aware-material-plan-* ]]; then
  material_plan_schema=true
  successor_mode="migration-aware-${successor_mode#migration-aware-material-plan-}"
fi
if [[ "$material_plan_schema" == true ]]; then export MATERIAL_PLAN_SCHEMA_UPGRADE=YES; fi
if [[ "$successor_mode" == "migration-aware-material-request-schema" ]]; then
  material_request_schema=true
  successor_mode="migration-aware-sql-only"
elif [[ "$successor_mode" == migration-aware-material-request-* ]]; then
  material_request_schema=true
  successor_mode="migration-aware-${successor_mode#migration-aware-material-request-}"
fi
if [[ "$material_request_schema" == true ]]; then export MATERIAL_REQUEST_SCHEMA_UPGRADE=YES; fi
if [[ "$successor_mode" == "migration-aware-stock-count-schema" ]]; then
  stock_count_schema=true
  successor_mode="migration-aware-sql-only"
elif [[ "$successor_mode" == migration-aware-stock-count-* ]]; then
  stock_count_schema=true
  successor_mode="migration-aware-${successor_mode#migration-aware-stock-count-}"
fi
if [[ "$stock_count_schema" == true ]]; then export STOCK_COUNT_SCHEMA_UPGRADE=YES; fi
historical_mode="$successor_mode"
if [[ "$successor_mode" == "migration-aware-hr-document-schema" ]]; then
  hr_document_schema=true
  historical_mode="migration-aware-sql-only"
elif [[ "$successor_mode" == migration-aware-hr-document-* ]]; then
  hr_document_schema=true
  historical_mode="migration-aware-${successor_mode#migration-aware-hr-document-}"
fi
if [[ "$hr_document_schema" == true ]]; then export HR_DOCUMENT_SCHEMA_UPGRADE=YES; fi
if [[ "$historical_mode" == "migration-aware-hr-schema" || "$historical_mode" == "migration-aware-hr-customer-boq-schema" ]]; then
  hr_schema=true
  export HR_SCHEMA_UPGRADE=YES
fi
if [[ "$historical_mode" == "migration-aware-customer-boq-schema" || "$historical_mode" == "migration-aware-hr-customer-boq-schema" ]]; then customer_schema=true; fi
if [[ "$pur07_schema" == true || "$pur12_schema" == true || "$pur01_schema" == true || "$pur04_schema" == true || "$pm02_schema" == true || "$fm02_schema" == true || "$material_uom_stage_c_schema" == true || "$material_uom_effect_schema" == true || "$material_uom_schema" == true || "$physical_schema" == true || "$transfer_schema" == true || "$hr_schema" == true || "$hr_document_schema" == true || "$material_request_schema" == true || "$material_plan_schema" == true || "$plan_issue_schema" == true || "$site_issue_schema" == true || "$receiving_schema" == true ]]; then hr_proof=true; fi

legacy_upgrade=false
if ! git cat-file -e "$RC_PREVIOUS_RELEASE_COMMIT:apps/api/prisma/migrations/20261025120000_v1_2_thb_monetary_policy/migration.sql" 2>/dev/null; then
  legacy_upgrade=true
fi

migration_change_lines=()
while IFS= read -r line; do
  [[ -n "$line" ]] && migration_change_lines+=("$line")
done < <(git diff --name-status "$RC_PREVIOUS_RELEASE_COMMIT" "$RELEASE_COMMIT" -- apps/api/prisma/migrations)

new_migrations=()
for migration_change in "${migration_change_lines[@]}"; do
  status="${migration_change%%$'\t'*}"
  path="${migration_change#*$'\t'}"
  [[ "$status" == "A" ]] || fail "only additive forward migrations are permitted; found $status for $path"
  [[ "$path" == apps/api/prisma/migrations/*/migration.sql ]] || fail "unexpected migration artifact changed: $path"
  migration_name="${path#apps/api/prisma/migrations/}"
  migration_name="${migration_name%%/*}"
  [[ "$migration_name" =~ ^[0-9]{14}_[A-Za-z0-9_]+$ ]] || fail "invalid migration directory: $migration_name"
  new_migrations+=("$migration_name")
done
mapfile -t new_migrations < <(printf '%s\n' "${new_migrations[@]}" | sort -u)
(( ${#new_migrations[@]} > 0 )) || fail "no new forward migrations detected"
migration_list="$(IFS=,; printf '%s' "${new_migrations[*]}")"
node --input-type=module - "$migration_list" "$hr_accounting_successor" "$xp_billing" "$hr_allowance" <<'NODE'
import {verifySuccessorSourcePins} from './deploy/release-candidate/successor-release-preflight.mjs';
import {verifyAllowanceMigrationSource,verifyAllowanceCandidateSource} from './deploy/release-candidate/hr-allowance-release-contract.mjs';
verifyAllowanceMigrationSource(process.argv[2].split(','),process.argv[5]==='true');
if(process.argv[5]==='true')verifyAllowanceCandidateSource();
import {verifyXpBillingCandidateSource,verifyXpBillingMigrationSource} from './deploy/release-candidate/xp-billing-release-contract.mjs';
verifySuccessorSourcePins(process.argv[2].split(','),process.argv[3]==='true');
verifyXpBillingMigrationSource(process.argv[2].split(','),process.argv[4]==='true');
if(process.argv[4]==='true')verifyXpBillingCandidateSource();
NODE
gl_operational="$(node --input-type=module - "$migration_list" <<'NODE'
import {verifyGlOperationalMigrationSource} from './deploy/release-candidate/gl-operational-release-contract.mjs';
console.log(verifyGlOperationalMigrationSource(process.argv[2].split(',')));
NODE
)" || fail "operational GL migration group is partial or changed"
[[ "$gl_operational" == true || "$gl_operational" == false ]] || fail "operational GL migration check returned no result"
if [[ "$gl_operational" == true && "$hr_proof" != true ]]; then
  fail "operational GL rehearsal requires the existing populated preservation path"
fi
business_group="$(node --input-type=module - "$migration_list" <<'NODE'
import {verifyBusinessMigrationSource} from './deploy/release-candidate/business-functions-release-contract.mjs';
console.log(verifyBusinessMigrationSource(process.argv[2].split(',')));
NODE
)" || fail "business function migration group is partial or changed"
[[ "$business_group" == "$business_functions" ]] || fail "business function schema and migrations do not match"
if [[ "$business_functions" == true && "$hr_proof" != true ]]; then
  fail "business function rehearsal requires the existing populated preservation path"
fi
project_access="$(node --input-type=module - "$migration_list" <<'NODE'
import {verifyProjectAccessMigrationSource} from './deploy/release-candidate/project-access-release-contract.mjs';
console.log(verifyProjectAccessMigrationSource(process.argv[2].split(',')));
NODE
)" || fail "Project access migration is changed or duplicated"
[[ "$project_access" == true || "$project_access" == false ]] || fail "Project access migration check returned no result"
if [[ "$project_access" == true && "$hr_proof" != true ]]; then
  fail "Project access rehearsal requires the existing populated preservation path"
fi
site_change="$(node --input-type=module - "$migration_list" <<'NODE'
import {verifySiteChangeMigrationSource} from './deploy/release-candidate/site-change-release-contract.mjs';
console.log(verifySiteChangeMigrationSource(process.argv[2].split(',')));
NODE
)" || fail "Site change migration is changed or duplicated"
[[ "$site_change" == true || "$site_change" == false ]] || fail "Site change migration check returned no result"
if [[ "$site_change" == true && "$hr_proof" != true ]]; then
  fail "Site change rehearsal requires the existing populated preservation path"
fi
if [[ "$hr_allowance" == true ]]; then
  [[ "$xp_billing" == true && "$hr_proof" == true ]] || fail "HR allowance historical rehearsal requires populated XP and HR preservation"
fi
if [[ "$xp_billing" == true && "$hr_proof" != true ]]; then
  fail "XP/billing historical rehearsal requires the existing populated preservation path"
fi
if [[ "$hr_accounting_successor" == true ]]; then
  [[ "${GITHUB_ACTIONS:-}" == true && "$hr_proof" == true ]] || fail "HR/accounting successor requires historical HR proof"
  hr_accounting_source=PASS
fi
ss16_source=NOT_APPLICABLE
ss16_history=NOT_APPLICABLE
ss16_recovery=NOT_APPLICABLE
ss16_rollback=NOT_APPLICABLE
ss16_runtime=NOT_APPLICABLE
if [[ "$ss16_schema" == true ]]; then
  [[ "${GITHUB_ACTIONS:-}" == true && "$hr_proof" == true && "$pur07_schema" == true ]] || fail "SS16 needs the existing combined disposable historical rehearsal"
  node "$RC_DIR/ss16-release-contract.mjs" "$RELEASE_COMMIT" "$RC_PREVIOUS_RELEASE_COMMIT"
  ss16_source=PASS
elif [[ "$migration_list" == *"_ss16_"* ]]; then
  fail "SS16 migrations require explicit successor mode"
fi
# The commercial-history guard is separate from the three equipment migrations.
# Pin its exact forward-only SQL before the populated rehearsal starts.
if [[ ",$migration_list," == *",20261126210000_po_commercial_history_guard,"* ]]; then
  [[ "$(git hash-object apps/api/prisma/migrations/20261126210000_po_commercial_history_guard/migration.sql)" == eded26ceeb8e65086e353956b02f1fb6a7d39a36 ]] || fail "PO commercial history guard migration differs"
fi
equipment_schema=false
equipment_migrations=(
  20261124023000_ss11_equipment_custody
  20261124221500_jai_asset_register
  20261125103100_ss11_thailand_custody_db_date
)
equipment_pins=(
  ce16f51eae3d597de431d5b890b70fc17fc63944
  8d730d5aebf75d98b9e47fd502a69242e951e56e
  738aa01e59d883ae4a6165bedc08e221ce340cc1
)
equipment_count=0
for name in "${equipment_migrations[@]}"; do
  if [[ ",$migration_list," == *",$name,"* ]]; then equipment_count=$((equipment_count+1)); fi
done
if (( equipment_count > 0 )); then
  (( equipment_count == 3 )) || fail "partial equipment successor requires separate admission"
  # This contract is deliberately restricted to the current combined purchasing
  # lineage, which already mandates the old runtime and nonempty HR key/file proof.
  [[ "$pur07_schema" == true && "$hr_proof" == true && "$schema_mode" != migration-aware-sql-only ]] || fail "equipment successor needs the bounded combined purchasing recovery contract"
  [[ "${GITHUB_ACTIONS:-}" == true ]] || fail "equipment recovery requires disposable CI"
  for i in "${!equipment_migrations[@]}"; do
    [[ "$(git hash-object "apps/api/prisma/migrations/${equipment_migrations[$i]}/migration.sql")" == "${equipment_pins[$i]}" ]] || fail "equipment migration differs from exact pinned source"
  done
  equipment_schema=true
fi
equipment_source_contract=NOT_APPLICABLE
equipment_historical=NOT_APPLICABLE
equipment_paired=NOT_APPLICABLE
equipment_hr_recovery=NOT_APPLICABLE
equipment_calendar=NOT_APPLICABLE
if [[ "$pur12_schema" == true ]]; then
  [[ ",$migration_list," == *",20261123190000_pur12_po_partner_short_names,"* ]] || fail "exact PUR12 migration missing"
  [[ "$(git hash-object apps/api/prisma/migrations/20261123190000_pur12_po_partner_short_names/migration.sql)" == 2342d5f965adaefa97fc72c3ee862c92c696f041 ]] || fail "PUR12 migration differs"
fi
if [[ "$pur07_schema" == true ]]; then
  [[ ",$migration_list," == *",20261123201500_pur07_po_manual_dispatch_events,"* ]] || fail "exact PUR07 migration missing"
  [[ "$(git hash-object apps/api/prisma/migrations/20261123201500_pur07_po_manual_dispatch_events/migration.sql)" == 82faa9d33f3573c6a332dec4b20047bfb5b42502 ]] || fail "PUR07 migration differs"
fi
if [[ "$pur04_schema" == true ]]; then
  [[ ",$migration_list," == *",20261123181000_pur04_po_commercial_header,"* ]] || fail "exact PUR04 migration missing"
  [[ "$(git hash-object apps/api/prisma/migrations/20261123181000_pur04_po_commercial_header/migration.sql)" == 072293acec77a8a9c911dc78d1b0a39175820412 ]] || fail "PUR04 migration differs"
fi
if [[ "$pur01_schema" == true ]]; then
  [[ ",$migration_list," == *",20261123185000_pur01_quote_exception_reason,"* ]] || fail "exact PUR01 migration missing"
  [[ "$(git hash-object apps/api/prisma/migrations/20261123185000_pur01_quote_exception_reason/migration.sql)" == 7825f4546a427a1bbe2afc793daac258ae5de08c ]] || fail "PUR01 migration differs"
fi
if [[ "$pm02_schema" == true ]]; then
  [[ ",$migration_list," == *",20261123143000_pm02_partial_pr_line_review,"* &&
     ",$migration_list," == *",20261123163500_pm02_review_trigger_scope,"* ]] ||
    fail "exact PM02 forward migrations missing"
  [[ "$(git hash-object apps/api/prisma/migrations/20261123143000_pm02_partial_pr_line_review/migration.sql)" == c7e904fea47fab743cb6af684fc55cb0363a4c85 &&
     "$(git hash-object apps/api/prisma/migrations/20261123163500_pm02_review_trigger_scope/migration.sql)" == 160d8c0debca75269b4a0f0497c8fdfc74378773 ]] ||
    fail "PM02 migration content differs from reviewed preparation"
fi
if [[ "$fm02_schema" == true ]]; then
  [[ ",$migration_list," == *",20261122140000_fm02_weighted_project_progress,"* ]] ||
    fail "exact FM02 forward migration missing"
fi

for command_name in git node pnpm tar curl openssl; do
  command -v "$command_name" >/dev/null || fail "required command not found: $command_name"
done

versioned_previous=""
rehearsal_current=""
current_link_owned=false
if [[ "$xp_billing" == true ]]; then
  releases_dir="$(dirname "$REPO_ROOT")"
  [[ "${releases_dir##*/}" == releases && "${REPO_ROOT##*/}" == "$RELEASE_COMMIT" ]] ||
    fail "XP/billing rehearsal requires an inactive versioned candidate checkout"
  versioned_previous="$releases_dir/$RC_PREVIOUS_RELEASE_COMMIT"
  rehearsal_current="$(dirname "$releases_dir")/current"
  [[ ! -e "$versioned_previous" && ! -L "$versioned_previous" && ! -e "$rehearsal_current" && ! -L "$rehearsal_current" ]] ||
    fail "XP/billing rehearsal predecessor checkout or current pointer is already occupied"
fi


tmp_root="$(mktemp -d /tmp/construction-erp-v10e-migration.XXXXXX)"
tool_dir="$tmp_root/pg-bin"
previous_root="${versioned_previous:-$tmp_root/previous-release}"
storage_root="$tmp_root/documents"
rollback_storage="$tmp_root/rollback-documents"
recovery_root="$tmp_root/recovery"
tls_dir="$tmp_root/tls"
production_env="$tmp_root/production.env"
recovery_env="$tmp_root/recovery.env"
mkdir -p "$tool_dir" "$previous_root" "$storage_root" "$rollback_storage" "$recovery_root" "$tls_dir"

api_pid=""
proxy_pid=""
admin_pgpass=""
upgrade_pgpass=""
rollback_pgpass=""
hr_pgpass=""
runtime_login=""
previous_worktree=false
created_databases=()

if [[ "$RC_POSTGRES_TOOL_MODE" == "docker" ]]; then
  command -v docker >/dev/null || fail "required command not found: docker"
  cat > "$tool_dir/psql" <<'PSQL'
#!/usr/bin/env bash
set -euo pipefail
args=(--rm -i --network host)
if [[ -n "${PGPASSFILE:-}" ]]; then
  args+=(--volume "$PGPASSFILE:/tmp/construction-erp-pgpass:ro" --env PGPASSFILE=/tmp/construction-erp-pgpass)
fi
exec docker run "${args[@]}" postgres:17.11-alpine psql "$@"
PSQL
  cat > "$tool_dir/pg_dump" <<'PG_DUMP'
#!/usr/bin/env bash
set -euo pipefail
args=(--rm --network host)
if [[ -n "${PGPASSFILE:-}" ]]; then
  args+=(--volume "$PGPASSFILE:/tmp/construction-erp-pgpass:ro" --env PGPASSFILE=/tmp/construction-erp-pgpass)
fi
exec docker run "${args[@]}" postgres:17.11-alpine pg_dump "$@"
PG_DUMP
  cat > "$tool_dir/pg_restore" <<'PG_RESTORE'
#!/usr/bin/env bash
set -euo pipefail
args=(--rm -i --network host)
if [[ -n "${PGPASSFILE:-}" ]]; then
  args+=(--volume "$PGPASSFILE:/tmp/construction-erp-pgpass:ro" --env PGPASSFILE=/tmp/construction-erp-pgpass)
fi
exec docker run "${args[@]}" postgres:17.11-alpine pg_restore "$@"
PG_RESTORE
  chmod +x "$tool_dir/psql" "$tool_dir/pg_dump" "$tool_dir/pg_restore"
  export PATH="$tool_dir:$PATH"
else
  for command_name in psql pg_dump pg_restore; do
    command -v "$command_name" >/dev/null || fail "native PostgreSQL command not found: $command_name"
  done
fi

git_version="$(git --version)"
node_version="$(node --version)"
pnpm_version="$(pnpm --version)"
postgresql_client_version="$(psql --version)"
openssl_version="$(openssl version)"

database_url() {
  RC_BASE_DATABASE_URL="$RC_BASE_DATABASE_URL" node "$RC_DIR/database-url.mjs" "$1"
}

run_token="$(node -e "process.stdout.write(require('node:crypto').randomBytes(6).toString('hex'))")"
read -r api_port proxy_port < <(
  RUN_TOKEN="$run_token" node <<'NODE'
const token = process.env.RUN_TOKEN;
const apiPort = 20000 + (Number.parseInt(token.slice(0, 8), 16) % 20000);
const proxyPort = 40000 + (Number.parseInt(token.slice(4, 12), 16) % 20000);
process.stdout.write(`${apiPort} ${proxyPort}\n`);
NODE
)

assert_loopback_port_available() {
  local port="$1"
  PORT="$port" node <<'NODE'
const net = require('node:net');
const port = Number(process.env.PORT);
const server = net.createServer();
server.unref();
server.once('error', () => process.exit(1));
server.listen({ host: '127.0.0.1', port, exclusive: true }, () => {
  server.close((error) => process.exit(error ? 1 : 0));
});
NODE
}

fresh_database="construction_erp_v10e_fresh_${run_token}"
upgrade_database="construction_erp_v10e_upgrade_${run_token}"
rollback_database="construction_erp_v10e_rollback_${run_token}"
hr_database="construction_erp_v10e_hrrestore_${run_token}"
fresh_url="$(database_url "$fresh_database")"
upgrade_url="$(database_url "$upgrade_database")"
rollback_url="$(database_url "$rollback_database")"
hr_url="$(database_url "$hr_database")"
admin_url="$(database_url postgres)"

admin_pgpass="$(mktemp)"
chmod 600 "$admin_pgpass"
native_admin_url="$(POSTGRES_RAW_URL="$admin_url" PGPASSFILE="$admin_pgpass" node deploy/recovery/postgres-url.mjs)"

create_database() {
  local name="$1"
  [[ "$name" =~ ^construction_erp_v10e_(fresh|upgrade|rollback|hrrestore)_[a-f0-9]{12}$ ]] || fail "invalid rehearsal database name"
  PGPASSFILE="$admin_pgpass" psql "$native_admin_url" --no-psqlrc --set=ON_ERROR_STOP=1 \
    --command="CREATE DATABASE \"$name\""
  created_databases+=("$name")
}

cleanup_resources() {
  local failed=0
  set +e
  if [[ -n "$proxy_pid" ]]; then
    kill "$proxy_pid" >/dev/null 2>&1 || true
    wait "$proxy_pid" 2>/dev/null || true
    proxy_pid=""
  fi
  if [[ -n "$api_pid" ]]; then
    kill "$api_pid" >/dev/null 2>&1 || true
    wait "$api_pid" 2>/dev/null || true
    api_pid=""
  fi
  for db in "${created_databases[@]}"; do
    if [[ "$db" =~ ^construction_erp_v10e_(fresh|upgrade|rollback|hrrestore)_[a-f0-9]{12}$ ]]; then
      PGPASSFILE="$admin_pgpass" psql "$native_admin_url" --no-psqlrc --set=ON_ERROR_STOP=1 \
        --command="DROP DATABASE IF EXISTS \"$db\" WITH (FORCE)" >/dev/null 2>&1 || failed=1
    else
      failed=1
    fi
  done
  if [[ -n "$runtime_login" ]]; then
    PGPASSFILE="$admin_pgpass" psql "$native_admin_url" --no-psqlrc --set=ON_ERROR_STOP=1 \
      --command="DROP ROLE \"$runtime_login\"" >/dev/null 2>&1 || failed=1
  fi
  [[ -n "$admin_pgpass" ]] && rm -f "$admin_pgpass"
  [[ -n "$upgrade_pgpass" ]] && rm -f "$upgrade_pgpass"
  [[ -n "$rollback_pgpass" ]] && rm -f "$rollback_pgpass"
  [[ -n "$hr_pgpass" ]] && rm -f "$hr_pgpass"
  if [[ "$current_link_owned" == true ]]; then
    if [[ -L "$rehearsal_current" && "$(readlink "$rehearsal_current")" == "$previous_root" ]]; then
      rm -- "$rehearsal_current" || failed=1
    else
      failed=1
    fi
  fi
  if [[ "$previous_worktree" == "true" ]]; then
    git worktree remove --force "$previous_root" >/dev/null 2>&1 || failed=1
  fi
  rm -rf "$tmp_root"
  set -e
  return "$failed"
}

on_exit() {
  local status=$?
  trap - EXIT
  cleanup_resources || true
  exit "$status"
}
trap on_exit EXIT

create_database "$fresh_database"
create_database "$upgrade_database"
create_database "$rollback_database"
if [[ "$physical_schema" == true || "$transfer_schema" == true || "$hr_proof" == true || "$material_request_schema" == true || "$material_plan_schema" == true || "$plan_issue_schema" == true || "$site_issue_schema" == true || "$receiving_schema" == true ]]; then create_database "$hr_database"; fi

echo "[V1.0-E migration-aware] Fresh candidate migration-from-zero"
DATABASE_URL="$fresh_url" DEPLOYMENT_MODE=fresh node apps/api/scripts/verify-production-target.mjs
DATABASE_URL="$fresh_url" pnpm prisma:migrate:deploy
DATABASE_URL="$fresh_url" pnpm --filter @construction-erp/api exec prisma migrate status

echo "[V1.0-E migration-aware] Build exact previous-release schema fixture"
if [[ "$schema_mode" != "migration-aware-sql-only" ]]; then
  git worktree add --detach "$previous_root" "$RC_PREVIOUS_RELEASE_COMMIT"
  previous_worktree=true
  (
    cd "$previous_root"
    [[ "$(git rev-parse HEAD)" == "$RC_PREVIOUS_RELEASE_COMMIT" ]] || fail "previous runtime checkout mismatch"
    pnpm install --frozen-lockfile --ignore-scripts
    pnpm prisma:generate
    pnpm build:api
  )
else
  git archive "$RC_PREVIOUS_RELEASE_COMMIT" apps/api/prisma | tar --extract --directory="$previous_root"
fi
previous_schema="$previous_root/apps/api/prisma/schema.prisma"
[[ -f "$previous_schema" ]] || fail "previous-release Prisma schema archive is missing"
DATABASE_URL="$upgrade_url" DEPLOYMENT_MODE=fresh node apps/api/scripts/verify-production-target.mjs
if [[ "$schema_mode" != "migration-aware-sql-only" && "$legacy_upgrade" == true ]]; then
  # Genuine unknown sources are created before the historical provenance
  # migration, then brought through the untouched previous migration chain.
  prefix_prisma="$tmp_root/historical-prisma"
  mkdir -p "$prefix_prisma/migrations"
  cp "$previous_schema" "$prefix_prisma/schema.prisma"
  cp "$previous_root/apps/api/prisma/migrations/migration_lock.toml" "$prefix_prisma/migrations/"
  for directory in "$previous_root"/apps/api/prisma/migrations/*/; do
    name="$(basename "$directory")"
    if [[ "$name" < "20261003083000_v0_7_a_source_currency_provenance" ]]; then
      cp -a "$directory" "$prefix_prisma/migrations/$name"
    fi
  done
  DATABASE_URL="$upgrade_url" pnpm --filter @construction-erp/api exec prisma migrate deploy --schema "$prefix_prisma/schema.prisma"
  DATABASE_URL="$upgrade_url" node "$RC_DIR/legacy-fixture.mjs" early "$previous_root" "$tmp_root/legacy.json"
fi
DATABASE_URL="$upgrade_url" pnpm --filter @construction-erp/api exec prisma migrate deploy --schema "$previous_schema"
DATABASE_URL="$upgrade_url" pnpm --filter @construction-erp/api exec prisma migrate status --schema "$previous_schema"

bootstrap_root="$REPO_ROOT"
if [[ "$schema_mode" != "migration-aware-sql-only" ]]; then bootstrap_root="$previous_root"; fi
if [[ ! -f "$bootstrap_root/apps/api/dist/scripts/bootstrap-admin.js" ]]; then pnpm --dir "$bootstrap_root" build:api; fi
DATABASE_URL="$upgrade_url" \
BOOTSTRAP_COMPANY_CODE=V10ERC \
BOOTSTRAP_COMPANY_NAME="V1.0-E RC Migration Rehearsal" \
BOOTSTRAP_ADMIN_EMAIL=rc-admin@example.invalid \
BOOTSTRAP_ADMIN_DISPLAY_NAME="RC System Administrator" \
BOOTSTRAP_ADMIN_PASSWORD='Rc-Admin-Password-2026!' \
pnpm --dir "$bootstrap_root" --filter @construction-erp/api bootstrap:admin

if [[ "$equipment_schema" == true ]]; then
  RC_NON_PRODUCTION_CONFIRMED=YES DATABASE_URL="$upgrade_url" node "$RC_DIR/equipment-integrated-recovery.mjs" seed "$previous_root" "$tmp_root/equipment-predecessor.json"
fi

storage_deployment_id="v10e-${GITHUB_RUN_ID:-local}"
printf 'construction-erp-production-storage-v1:%s\n' "$storage_deployment_id" > "$storage_root/.construction-erp-storage-ready"
chmod 600 "$storage_root/.construction-erp-storage-ready"

start_previous_runtime() {
  local database="$1" documents="$2"
  [[ "$(git -C "$previous_root" rev-parse HEAD)" == "$RC_PREVIOUS_RELEASE_COMMIT" ]] || fail "restored runtime checkout mismatch"
  assert_loopback_port_available "$api_port" || fail "previous runtime API port is occupied"
  DATABASE_URL="$database" STORAGE_ROOT="$documents" NODE_ENV=test \
    API_HOST=127.0.0.1 API_PORT="$api_port" WEB_ORIGIN=http://localhost:5173 \
    LOGIN_RATE_LIMIT_MAX=1000 LOGIN_RATE_LIMIT_WINDOW_MINUTES=15 \
    node "$previous_root/apps/api/dist/main.js" > "$tmp_root/previous-api.log" 2>&1 &
  api_pid=$!
  local ready=false
  for attempt in {1..30}; do
    if ! kill -0 "$api_pid" >/dev/null 2>&1; then cat "$tmp_root/previous-api.log"; fail "previous runtime exited"; fi
    if curl --fail --silent "http://127.0.0.1:$api_port/api/v1/health" >/dev/null; then ready=true; break; fi
    sleep 1
  done
  [[ "$ready" == "true" ]] || { cat "$tmp_root/previous-api.log"; fail "previous runtime not healthy"; }
}

historical_runtime_calendar_proof=""
if [[ "$schema_mode" != "migration-aware-sql-only" ]]; then
  # Reuse the predecessor's API-created Employee-linked project maker after
  # restore. The technical administrator must remain unlinked and denied scope.
  recovery_reader_email="rc-project-maker@example.invalid"
  recovery_reader_password="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))')"
  if [[ "${GITHUB_ACTIONS:-}" == "true" ]]; then echo "::add-mask::$recovery_reader_password"; fi
  if [[ "$legacy_upgrade" == true ]]; then
    DATABASE_URL="$upgrade_url" node "$RC_DIR/legacy-fixture.mjs" late "$previous_root" "$tmp_root/legacy.json"
  fi
  start_previous_runtime "$upgrade_url" "$storage_root"
  calendar_adapter="$(node "$RC_DIR/historical-runtime-calendar.mjs" registered "$RC_PREVIOUS_RELEASE_COMMIT")"
  if [[ "$calendar_adapter" == YES ]]; then
    UAT_API_BASE_URL="http://127.0.0.1:$api_port/api/v1" \
      UAT_PROJECT_MAKER_EMAIL="$recovery_reader_email" UAT_PROJECT_MAKER_PASSWORD="$recovery_reader_password" \
      BOOTSTRAP_ADMIN_EMAIL=rc-admin@example.invalid BOOTSTRAP_ADMIN_PASSWORD='Rc-Admin-Password-2026!' \
      node "$RC_DIR/historical-runtime-calendar.mjs" run "$previous_root" "$RC_PREVIOUS_RELEASE_COMMIT" "$RELEASE_COMMIT" "$tmp_root/historical-runtime-calendar.json"
    [[ -s "$tmp_root/historical-runtime-calendar.json" ]] || fail "historical calendar runtime provenance missing"
    historical_runtime_calendar_proof="$(cat "$tmp_root/historical-runtime-calendar.json")"
  elif [[ "$calendar_adapter" == NO ]]; then
    UAT_API_BASE_URL="http://127.0.0.1:$api_port/api/v1" \
      UAT_PROJECT_MAKER_EMAIL="$recovery_reader_email" UAT_PROJECT_MAKER_PASSWORD="$recovery_reader_password" \
      BOOTSTRAP_ADMIN_EMAIL=rc-admin@example.invalid BOOTSTRAP_ADMIN_PASSWORD='Rc-Admin-Password-2026!' \
      node "$previous_root/deploy/uat/runtime-acceptance.mjs"
  else
    fail "invalid historical calendar adapter disposition"
  fi
  kill "$api_pid"
  wait "$api_pid" 2>/dev/null || true
  api_pid=""
  DATABASE_URL="$upgrade_url" RESTORE_STORAGE_ROOT="$storage_root" node "$previous_root/apps/api/scripts/verify-restored-documents.mjs"
  if [[ "$legacy_upgrade" == true ]]; then
    DATABASE_URL="$upgrade_url" node "$RC_DIR/legacy-fixture.mjs" snapshot "$previous_root" "$tmp_root/legacy.json" "$tmp_root/legacy-snapshot.json"
  fi
fi

if [[ "$hr_proof" == true ]]; then
  DATABASE_URL="$upgrade_url" node "$RC_DIR/hr-upgrade.mjs" snapshot "$previous_root" "$tmp_root/hr-predecessor.json"
fi

recovery_tool_root="$REPO_ROOT"
recovery_release="$RELEASE_COMMIT"
if [[ "$schema_mode" != "migration-aware-sql-only" ]]; then
  recovery_tool_root="$previous_root"
  recovery_release="$RC_PREVIOUS_RELEASE_COMMIT"
fi
cat > "$recovery_env" <<EOF
NODE_ENV=production
RELEASE_COMMIT=$recovery_release
DATABASE_URL=$upgrade_url
STORAGE_ROOT=$storage_root
STORAGE_DEPLOYMENT_ID=$storage_deployment_id
EOF
chmod 600 "$recovery_env"

echo "[V1.0-E migration-aware] Create paired pre-upgrade recovery set"
RECOVERY_ROOT="$recovery_root" \
RECOVERY_SITE_OFFLINE_CONFIRMED=YES \
PRODUCTION_ENV_FILE="$recovery_env" \
bash "$recovery_tool_root/deploy/recovery/create-recovery-set.sh" | tee "$tmp_root/recovery-create.log"
recovery_set="$(tail -n 1 "$tmp_root/recovery-create.log")"
[[ -d "$recovery_set" ]] || fail "recovery set was not created"
EXPECTED_RECOVERY_RELEASE_COMMIT="$recovery_release" bash "$recovery_tool_root/deploy/recovery/verify-recovery-set.sh" "$recovery_set"
recovery_reference="$(basename "$recovery_set")"
if [[ "$xp_billing" == true ]]; then
  [[ "$(git -C "$previous_root" rev-parse HEAD)" == "$RC_PREVIOUS_RELEASE_COMMIT" ]] ||
    fail "Previous release checkout changed before production preparation"
  ln -sT -- "$previous_root" "$rehearsal_current"
  current_link_owned=true
fi


runtime_url="$upgrade_url"
if [[ "$xp_billing" == true ]]; then
  echo "[V1.0-E migration-aware] Bind distinct disposable migration and runtime connections"
  login="erp_rc_$run_token"
  runtime_password="$(openssl rand -hex 24)"
  [[ "$login" =~ ^erp_rc_[0-9a-f]{12}$ && "$runtime_password" =~ ^[0-9a-f]{48}$ ]] ||
    fail "invalid rehearsal login identity"
  printf '::add-mask::%s\n' "$runtime_password"
  upgrade_acl_pgpass="$tmp_root/upgrade-pgpass"
  native_acl_url="$(POSTGRES_RAW_URL="$upgrade_url" PGPASSFILE="$upgrade_acl_pgpass" node deploy/recovery/postgres-url.mjs)"
  # Runner loopback is forwarded to the service container, where PostgreSQL
  # sees its bridge address. Bind the actual connection to the runner-owned
  # service by matching the physical cluster and just-created database OID.
  service_id="${RC_POSTGRES_SERVICE_ID:-}"
  [[ "$service_id" =~ ^[a-f0-9]{64}$ &&
    "$(docker inspect --format '{{.Config.Image}}' "$service_id")" == postgres:17.11-alpine ]] ||
    fail "XP/billing rehearsal runtime ACL requires the exact PostgreSQL service container"
  acl_identity_query="
    SELECT current_database() || '|' || current_setting('server_version_num') || '|' ||
      (SELECT system_identifier FROM pg_control_system())::text || '|' || oid::text
    FROM pg_database
    WHERE datname=current_database() AND session_user=current_user AND pg_get_userbyid(datdba)=current_user"
  acl_target="$(PGPASSFILE="$upgrade_acl_pgpass" psql "$native_acl_url" -X -At --set=ON_ERROR_STOP=1 --command="$acl_identity_query")"
  service_target="$(docker exec -u postgres "$service_id" psql -X -w -At --set=ON_ERROR_STOP=1 \
    --username construction_erp --dbname "$upgrade_database" --command="$acl_identity_query")"
  [[ "$acl_target" =~ ^${upgrade_database}\|170011\|[0-9]+\|[0-9]+$ &&
    "$acl_target" == "$service_target" ]] ||
    fail "XP/billing rehearsal runtime ACL target differs from the owned PostgreSQL service"
  # PostgreSQL client variables quote the names and value. The private input
  # pipe avoids passing the password as a process argument.
  {
    printf '\\set runtime_password %s\n' "$runtime_password"
    cat <<'SQL'
BEGIN;
CREATE ROLE :"runtime_login" LOGIN PASSWORD :'runtime_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
REVOKE CONNECT, TEMPORARY ON DATABASE :"database_name" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"database_name" TO :"runtime_login";
COMMIT;
SQL
  } | PGPASSFILE="$upgrade_acl_pgpass" psql "$native_acl_url" -X -q --set=ON_ERROR_STOP=1 \
    --set="runtime_login=$login" --set="database_name=$upgrade_database"
  runtime_login="$login"
  runtime_url="$(DATABASE_URL="$upgrade_url" RUNTIME_LOGIN="$runtime_login" RUNTIME_PASSWORD="$runtime_password" node --input-type=module <<'NODE'
const url=new URL(process.env.DATABASE_URL);
url.username=process.env.RUNTIME_LOGIN;
url.password=process.env.RUNTIME_PASSWORD;
console.log(url.toString());
NODE
)"
  unset runtime_password
  printf '::add-mask::%s\n' "$runtime_url"

  # The ACL includes new relations and functions. Apply the reviewed migrations
  # offline after checking the genuine pair, then construct only the approved
  # synthetic ACL. The real prepare-release path independently repeats the
  # pair checks and verifies the migration status before API startup.
  pnpm build:api
  DATABASE_URL="$runtime_url" XP_MIGRATION_DATABASE_URL="$upgrade_url" node apps/api/scripts/verify-xp-database-pair.mjs before-migrate
  DATABASE_URL="$upgrade_url" DEPLOYMENT_MODE=upgrade node apps/api/scripts/verify-production-target.mjs
  DATABASE_URL="$upgrade_url" pnpm prisma:migrate:deploy
  PGPASSFILE="$upgrade_acl_pgpass" psql "$native_acl_url" -X -q --set=ON_ERROR_STOP=1 \
    --set="runtime_login=$runtime_login" < "$RC_DIR/xp-billing-rehearsal-runtime.sql"
  export XP_BILLING_SCHEMA_UPGRADE=YES
fi

cat > "$production_env" <<EOF
NODE_ENV=production
RELEASE_COMMIT=$RELEASE_COMMIT
DEPLOYMENT_MODE=upgrade
UPGRADE_SITE_OFFLINE_CONFIRMED=YES
RECOVERY_POINT_VERIFIED=YES
RECOVERY_POINT_REFERENCE=$recovery_reference
API_HOST=127.0.0.1
API_PORT=$api_port
WEB_ORIGIN=https://127.0.0.1:$proxy_port
VITE_API_BASE_URL=/api/v1
DATABASE_URL=$runtime_url
STORAGE_ROOT=$storage_root
STORAGE_DEPLOYMENT_ID=$storage_deployment_id
DOCUMENT_UPLOAD_TEMP_ROOT=$tmp_root/uploads
DOCUMENT_MAX_FILE_BYTES=26214400
DOCUMENT_ALLOWED_MIME_TYPES=application/pdf,image/jpeg,image/png,text/plain,text/csv
SESSION_TTL_HOURS=8
LOGIN_RATE_LIMIT_MAX=100
LOGIN_RATE_LIMIT_WINDOW_MINUTES=15
REQUEST_BODY_MAX_BYTES=1048576
TRUSTED_PROXY_ADDRESSES=127.0.0.1
OPENAPI_ENABLED=false
EOF
chmod 600 "$production_env"
mkdir -p "$tmp_root/uploads"

echo "[V1.0-E migration-aware] Execute actual Production preparation path"
if [[ "$xp_billing" == true ]]; then
  XP_MIGRATION_DATABASE_URL="$upgrade_url" PRODUCTION_ENV_FILE="$production_env" bash deploy/production/prepare-release.sh
else
  PRODUCTION_ENV_FILE="$production_env" bash deploy/production/prepare-release.sh
fi



if [[ "$hr_allowance" == true ]]; then export HR_ALLOWANCE_SCHEMA_UPGRADE=YES; fi
if [[ "$gl_operational" == true ]]; then export GL_OPERATIONAL_UPGRADE=YES; fi
if [[ "$business_functions" == true ]]; then export BUSINESS_FUNCTIONS_UPGRADE=YES; fi
if [[ "$project_access" == true ]]; then export PROJECT_ACCESS_UPGRADE=YES; fi
if [[ "$site_change" == true ]]; then export SITE_CHANGE_UPGRADE=YES; fi
candidate_admin_email=rc-admin@example.invalid
if [[ "$hr_proof" == true ]]; then
  DATABASE_URL="$upgrade_url" node "$RC_DIR/hr-upgrade.mjs" verify "$previous_root" "$tmp_root/hr-predecessor.json"
  if [[ "$ss16_schema" == true ]]; then ss16_history=PASS; fi
  if [[ "$hr_accounting_successor" == true ]]; then hr_accounting_history=PASS; fi
fi
if [[ "$schema_mode" != "migration-aware-sql-only" && "$legacy_upgrade" == true ]]; then
  DATABASE_URL="$upgrade_url" node "$RC_DIR/legacy-fixture.mjs" verify "$previous_root" "$tmp_root/legacy.json" "$tmp_root/legacy-snapshot.json"
  DATABASE_URL="$upgrade_url" ERP_LEGACY_FIXTURE="$tmp_root/legacy.json" node "$RC_DIR/verify-thb-upgrade.mjs"
fi
if [[ "$xp_billing" == true ]]; then xp_billing_historical=PASS; fi
if [[ "$hr_allowance" == true ]]; then hr_allowance_historical=PASS; fi
if [[ "$gl_operational" == true ]]; then gl_operational_historical=PASS; fi
if [[ "$business_functions" == true ]]; then business_functions_historical=PASS; fi
if [[ "$project_access" == true ]]; then project_access_historical=PASS; fi
if [[ "$site_change" == true ]]; then site_change_historical=PASS; fi
if [[ "$equipment_schema" == true ]]; then
  node --test "$RC_DIR/equipment-successor-preflight.test.mjs" "$RC_DIR/equipment-successor-historical.test.mjs" "$RC_DIR/historical-snapshot.test.mjs"
  equipment_source_contract=PASS
  RC_NON_PRODUCTION_CONFIRMED=YES DATABASE_URL="$upgrade_url" node "$RC_DIR/equipment-integrated-recovery.mjs" after "$previous_root" "$tmp_root/equipment-predecessor.json"
  equipment_historical=PASS
fi

# These source contract tests do not replace the separate native identity/PDF
# workflows (which deliberately require their own exact disposable DB names).
if [[ "$pur12_schema" == true || "$pur07_schema" == true ]]; then
  node --test "$RC_DIR/purchasing-successor-schema-preparation.test.mjs" "$RC_DIR/purchasing-successor-historical.test.mjs" "$RC_DIR/historical-snapshot.test.mjs"
fi
if [[ "$pur12_schema" == true ]]; then
  node --test apps/api/dist/procurement/purchase-order-identity.spec.js
fi
if [[ "$pur07_schema" == true ]]; then
  node --test apps/api/dist/procurement/purchase-order-pur07-document-link.spec.js apps/api/dist/procurement/purchase-order-pur07-source-approval.spec.js
fi
if [[ "$pur04_schema" == true ]]; then
  node --test "$RC_DIR/pur04-schema-preparation.test.mjs"
  DATABASE_URL="$upgrade_url" node --test --test-concurrency=1 \
    apps/api/dist/procurement/purchase-order.pur04.integration.spec.js \
    apps/api/dist/procurement/purchase-order.pur04-revision.integration.spec.js
fi
if [[ "$pur01_schema" == true ]]; then
  node --test "$RC_DIR/pur01-schema-preparation.test.mjs" "$RC_DIR/purchasing-historical-columns.test.mjs"
  DATABASE_URL="$upgrade_url" node --test --test-concurrency=1 \
    apps/api/dist/procurement/purchase-order-quote-policy.spec.js \
    apps/api/dist/procurement/purchase-order.pur01.integration.spec.js
fi
if [[ "$pm02_schema" == true || "$pur01_schema" == true ]]; then
  node --test "$RC_DIR/pm02-historical-columns.test.mjs"
  DATABASE_URL="$upgrade_url" node --test --test-concurrency=1 \
    apps/api/dist/procurement/purchase-order.pm02-source-guard.spec.js \
    apps/api/dist/procurement/procurement.pm02.integration.spec.js
fi
if [[ "$fm02_schema" == true ]]; then
  # New schema must be present on the actually upgraded, disposable DB.
  DATABASE_URL="$upgrade_url" pnpm --filter @construction-erp/api exec prisma db execute \
    --file ../../deploy/release-candidate/fm02-native-catalog-assert.sql \
    --schema prisma/schema.prisma
  DATABASE_URL="$upgrade_url" node --test --test-concurrency=1 \
    apps/api/dist/scheduling/project-progress-weighting.spec.js \
    apps/api/dist/scheduling/project-progress-plan-auth.spec.js \
    apps/api/dist/scheduling/project-progress-plan-readback.spec.js
fi
if [[ "$material_uom_stage_c_schema" == true ]]; then
  DATABASE_URL="$upgrade_url" node "$RC_DIR/material-uom-stage-c-upgrade.mjs" pristine "$tmp_root/material-uom-stage-c-pristine.json"
fi
if [[ "$material_uom_effect_schema" == true ]]; then
  # Assert all new B tables are empty immediately after migration, before any
  # intentional native fixture writes. Keep populated copied recovery distinct.
  DATABASE_URL="$upgrade_url" node "$RC_DIR/material-uom-effect-upgrade.mjs" pristine "$tmp_root/material-uom-effect-pristine.json"
fi
if [[ "$customer_schema" == true ]]; then
  # Exercise persisted source mappings/replay/approvals on the upgraded database,
  # using disposable records, before claiming the successor persistence contract.
  DATABASE_URL="$upgrade_url" node --test apps/api/dist/budget/customer-boq.integration.spec.js
fi

if [[ "$hr_proof" == true ]]; then
  DATABASE_URL="$upgrade_url" node --test apps/api/dist/hr/hr.integration.spec.js
fi
if [[ "$material_uom_stage_c_schema" == true ]]; then
  DATABASE_URL="$upgrade_url" node --test --test-concurrency=1 apps/api/dist/inventory/material-plan.integration.spec.js apps/api/dist/inventory/material-plan-issue.integration.spec.js apps/api/dist/inventory/material-request.integration.spec.js
fi
if [[ "$material_uom_effect_schema" == true ]]; then
  DATABASE_URL="$upgrade_url" node --test --test-concurrency=1 apps/api/dist/master-data/material-uom-effect-pin.spec.js apps/api/dist/master-data/material-uom-activation.integration.spec.js apps/api/dist/inventory/material-uom-receipt-source.integration.spec.js apps/api/dist/inventory/material-uom-operational-http.integration.spec.js
fi
if [[ "$material_uom_schema" == true ]]; then
  DATABASE_URL="$upgrade_url" node --test apps/api/dist/master-data/material-uom-contract.spec.js apps/api/dist/master-data/material-uom.integration.spec.js
fi
if [[ "$physical_schema" == true ]]; then
  DATABASE_URL="$upgrade_url" node --test apps/api/dist/subcontracts/subcontract-physical.integration.spec.js
fi
if [[ "$transfer_schema" == true ]]; then
  DATABASE_URL="$upgrade_url" node --test apps/api/dist/inventory/transfer-custody.integration.spec.js
fi
if [[ "$receiving_schema" == true ]]; then
  DATABASE_URL="$upgrade_url" node --test apps/api/dist/inventory/receiving.integration.spec.js
fi
if [[ "$site_issue_schema" == true ]]; then
  DATABASE_URL="$upgrade_url" node --test apps/api/dist/site-execution/site-issue.integration.spec.js
fi
if [[ "$plan_issue_schema" == true ]]; then
  DATABASE_URL="$upgrade_url" node --test apps/api/dist/inventory/material-plan-issue.integration.spec.js
fi
if [[ "$material_request_schema" == true ]]; then
  DATABASE_URL="$upgrade_url" node --test apps/api/dist/inventory/material-request.integration.spec.js
fi
if [[ "$hr_document_schema" == true ]]; then
  DATABASE_URL="$upgrade_url" node --test apps/api/dist/hr/hr-document-ownership.integration.spec.js
fi

if [[ "$schema_mode" != "migration-aware-sql-only" ]]; then
  # The acceptance runner deliberately creates Company-unique numbering and
  # approval configuration. Do not rerun it over the retained legacy Company,
  # clear its configuration, or rewrite historical SGD sources for new policy.
  candidate_admin_email=rc-candidate-admin@example.invalid
  DATABASE_URL="$upgrade_url" BOOTSTRAP_COMPANY_CODE=V12RCNEW \
    BOOTSTRAP_COMPANY_NAME="V1.2 Candidate Acceptance" \
    BOOTSTRAP_ADMIN_EMAIL="$candidate_admin_email" \
    BOOTSTRAP_ADMIN_DISPLAY_NAME="Candidate System Administrator" \
    BOOTSTRAP_ADMIN_PASSWORD='Rc-Admin-Password-2026!' \
    pnpm --filter @construction-erp/api bootstrap:admin
fi

upgrade_pgpass="$(mktemp)"
chmod 600 "$upgrade_pgpass"
native_upgrade_url="$(POSTGRES_RAW_URL="$upgrade_url" PGPASSFILE="$upgrade_pgpass" node deploy/recovery/postgres-url.mjs)"
if [[ "$physical_schema" == true || "$transfer_schema" == true || "$hr_proof" == true || "$material_request_schema" == true || "$material_plan_schema" == true || "$plan_issue_schema" == true || "$site_issue_schema" == true || "$receiving_schema" == true ]]; then
  if [[ "$hr_proof" == true ]]; then
  if [[ "$hr_document_schema" == true || "$pm02_schema" == true || "$pur04_schema" == true || "$pur01_schema" == true || "$pur12_schema" == true || "$pur07_schema" == true ]]; then
    mkdir -p "$tmp_root/hr-attachment-source" "$tmp_root/hr-attachment-restored"
    chmod 700 "$tmp_root/hr-attachment-source" "$tmp_root/hr-attachment-restored"
    HR_ATTACHMENT_RECOVERY_STORAGE_ROOT="$tmp_root/hr-attachment-source" DATABASE_URL="$upgrade_url" \
      node "$RC_DIR/hr-upgrade.mjs" protect "$previous_root" "$tmp_root/hr-protected.json" "$tmp_root/hr-external-keys.json"
    cp -a "$tmp_root/hr-attachment-source/." "$tmp_root/hr-attachment-restored/"
  else
    DATABASE_URL="$upgrade_url" node "$RC_DIR/hr-upgrade.mjs" protect "$previous_root" "$tmp_root/hr-protected.json" "$tmp_root/hr-external-keys.json"
  fi
  fi
  if [[ "$plan_issue_schema" == true ]]; then
    mkdir -p "$tmp_root/mpi-source" "$tmp_root/mpi-restored"
    chmod 700 "$tmp_root/mpi-source" "$tmp_root/mpi-restored"
    MATERIAL_PLAN_ISSUE_RECOVERY_STORAGE_ROOT="$tmp_root/mpi-source" DATABASE_URL="$upgrade_url" \
      node "$RC_DIR/material-plan-issue-upgrade.mjs" protect "$tmp_root/mpi-protected.json"
    tar -czf "$tmp_root/mpi-documents.tar.gz" -C "$tmp_root/mpi-source" .
    chmod 600 "$tmp_root/mpi-documents.tar.gz"
  fi
  # MATERIAL_PLAN_POPULATED_PROTECT_STEP
  if [[ "$material_plan_schema" == true ]]; then
    DATABASE_URL="$upgrade_url" node "$RC_DIR/material-plan-upgrade.mjs" protect "$tmp_root/mp-plan.json"
  fi
  if [[ "$material_request_schema" == true ]]; then
    mkdir -p "$tmp_root/mr-receipt-source" "$tmp_root/mr-receipt-restored"
    chmod 700 "$tmp_root/mr-receipt-source" "$tmp_root/mr-receipt-restored"
    MATERIAL_REQUEST_RECOVERY_STORAGE_ROOT="$tmp_root/mr-receipt-source" DATABASE_URL="$upgrade_url" \
      node "$RC_DIR/material-request-upgrade.mjs" protect "$tmp_root/mr-protected.json"
    tar -czf "$tmp_root/mr-documents.tar.gz" -C "$tmp_root/mr-receipt-source" .
    chmod 600 "$tmp_root/mr-documents.tar.gz"
  fi
  if [[ "$site_issue_schema" == true ]]; then
    DATABASE_URL="$upgrade_url" node "$RC_DIR/site-issue-upgrade.mjs" protect "$tmp_root/site-issue-protected.json"
  fi
  if [[ "$transfer_schema" == true ]]; then
    mkdir -p "$tmp_root/transfer-source" "$tmp_root/transfer-restored"
    chmod 700 "$tmp_root/transfer-source" "$tmp_root/transfer-restored"
    TRANSFER_RECOVERY_STORAGE_ROOT="$tmp_root/transfer-source" DATABASE_URL="$upgrade_url" node "$RC_DIR/transfer-upgrade.mjs" protect "$tmp_root/transfer-protected.json"
    tar -czf "$tmp_root/transfer-documents.tar.gz" -C "$tmp_root/transfer-source" .
    chmod 600 "$tmp_root/transfer-documents.tar.gz"
  fi
  if [[ "$receiving_schema" == true ]]; then
    mkdir -p "$tmp_root/receiving-source" "$tmp_root/receiving-restored"
    chmod 700 "$tmp_root/receiving-source" "$tmp_root/receiving-restored"
    RECEIVING_RECOVERY_STORAGE_ROOT="$tmp_root/receiving-source" DATABASE_URL="$upgrade_url" node "$RC_DIR/receiving-upgrade.mjs" protect "$tmp_root/receiving-protected.json"
    tar -czf "$tmp_root/receiving-documents.tar.gz" -C "$tmp_root/receiving-source" .
    chmod 600 "$tmp_root/receiving-documents.tar.gz"
  fi
  if [[ "$physical_schema" == true ]]; then
    mkdir -p "$tmp_root/physical-source" "$tmp_root/physical-restored"
    chmod 700 "$tmp_root/physical-source" "$tmp_root/physical-restored"
    SUBCONTRACT_PHYSICAL_RECOVERY_STORAGE_ROOT="$tmp_root/physical-source" DATABASE_URL="$upgrade_url" node "$RC_DIR/subcontract-physical-upgrade.mjs" protect "$tmp_root/physical-protected.json"
    tar -czf "$tmp_root/physical-documents.tar.gz" -C "$tmp_root/physical-source" .
    chmod 600 "$tmp_root/physical-documents.tar.gz"
  fi
  if [[ "$material_uom_schema" == true ]]; then
    DATABASE_URL="$upgrade_url" node "$RC_DIR/material-uom-upgrade.mjs" protect "$tmp_root/material-uom-protected.json"
  fi
   if [[ "$material_uom_effect_schema" == true ]]; then
     DATABASE_URL="$upgrade_url" node "$RC_DIR/material-uom-effect-upgrade.mjs" protect "$tmp_root/material-uom-effect-protected.json"
   fi
  if [[ "$material_uom_stage_c_schema" == true ]]; then
    DATABASE_URL="$upgrade_url" node "$RC_DIR/material-uom-stage-c-upgrade.mjs" protect "$tmp_root/material-uom-stage-c-protected.json"
  fi
  if [[ "$ss16_schema" == true ]]; then
    DATABASE_URL="$upgrade_url" node "$RC_DIR/ss16-recovery-witness.mjs" capture "$tmp_root/ss16-recovery-witness.json"
  fi
  PGPASSFILE="$upgrade_pgpass" pg_dump --format=custom --no-owner --no-privileges --dbname="$native_upgrade_url" > "$tmp_root/hr-protected.dump"
  chmod 600 "$tmp_root/hr-protected.dump"
  hr_pgpass="$(mktemp)"
  chmod 600 "$hr_pgpass"
  native_hr_url="$(POSTGRES_RAW_URL="$hr_url" PGPASSFILE="$hr_pgpass" node deploy/recovery/postgres-url.mjs)"
  PGPASSFILE="$hr_pgpass" pg_restore --exit-on-error --no-owner --no-privileges --dbname="$native_hr_url" < "$tmp_root/hr-protected.dump"
  if [[ "$ss16_schema" == true ]]; then
    DATABASE_URL="$hr_url" node "$RC_DIR/ss16-recovery-witness.mjs" restored "$tmp_root/ss16-recovery-witness.json"
    ss16_recovery=PASS
  fi
  if [[ "$material_uom_stage_c_schema" == true ]]; then
    DATABASE_URL="$hr_url" node "$RC_DIR/material-uom-stage-c-upgrade.mjs" restored "$tmp_root/material-uom-stage-c-protected.json"
  fi
  if [[ "$material_uom_schema" == true ]]; then
    DATABASE_URL="$hr_url" node "$RC_DIR/material-uom-upgrade.mjs" restored "$tmp_root/material-uom-protected.json"
  fi
   if [[ "$material_uom_effect_schema" == true ]]; then
     DATABASE_URL="$hr_url" node "$RC_DIR/material-uom-effect-upgrade.mjs" restored "$tmp_root/material-uom-effect-protected.json"
   fi
  if [[ "$physical_schema" == true ]]; then
    tar -xzf "$tmp_root/physical-documents.tar.gz" -C "$tmp_root/physical-restored" --no-same-owner
    SUBCONTRACT_PHYSICAL_RECOVERY_STORAGE_ROOT="$tmp_root/physical-restored" DATABASE_URL="$hr_url" node "$RC_DIR/subcontract-physical-upgrade.mjs" restored "$tmp_root/physical-protected.json"
  fi
  if [[ "$transfer_schema" == true ]]; then
    tar -xzf "$tmp_root/transfer-documents.tar.gz" -C "$tmp_root/transfer-restored" --no-same-owner
    TRANSFER_RECOVERY_STORAGE_ROOT="$tmp_root/transfer-restored" DATABASE_URL="$hr_url" node "$RC_DIR/transfer-upgrade.mjs" restored "$tmp_root/transfer-protected.json"
  fi
  if [[ "$receiving_schema" == true ]]; then
    tar -xzf "$tmp_root/receiving-documents.tar.gz" -C "$tmp_root/receiving-restored" --no-same-owner
    RECEIVING_RECOVERY_STORAGE_ROOT="$tmp_root/receiving-restored" DATABASE_URL="$hr_url" node "$RC_DIR/receiving-upgrade.mjs" restored "$tmp_root/receiving-protected.json"
  fi
  if [[ "$site_issue_schema" == true ]]; then
    DATABASE_URL="$hr_url" node "$RC_DIR/site-issue-upgrade.mjs" restored "$tmp_root/site-issue-protected.json"
  fi
  if [[ "$hr_proof" == true ]]; then
  if [[ "$hr_document_schema" == true || "$pm02_schema" == true || "$pur04_schema" == true || "$pur01_schema" == true || "$pur12_schema" == true || "$pur07_schema" == true ]]; then
    HR_ATTACHMENT_RECOVERY_STORAGE_ROOT="$tmp_root/hr-attachment-restored" DATABASE_URL="$hr_url" \
      node "$RC_DIR/hr-upgrade.mjs" restored "$previous_root" "$tmp_root/hr-protected.json" "$tmp_root/hr-external-keys.json"
    if [[ "$equipment_schema" == true ]]; then
      equipment_hr_recovery=PASS
      RC_NON_PRODUCTION_CONFIRMED=YES DATABASE_URL="$hr_url" node "$RC_DIR/equipment-integrated-recovery.mjs" restored "$previous_root" "$tmp_root/equipment-predecessor.json"
      equipment_calendar=PASS
    fi
  else
    DATABASE_URL="$hr_url" node "$RC_DIR/hr-upgrade.mjs" restored "$previous_root" "$tmp_root/hr-protected.json" "$tmp_root/hr-external-keys.json"
  fi
  fi
  if [[ "$plan_issue_schema" == true ]]; then
    tar -xzf "$tmp_root/mpi-documents.tar.gz" -C "$tmp_root/mpi-restored" --no-same-owner
    MATERIAL_PLAN_ISSUE_RECOVERY_STORAGE_ROOT="$tmp_root/mpi-restored" DATABASE_URL="$hr_url" \
      node "$RC_DIR/material-plan-issue-upgrade.mjs" restored "$tmp_root/mpi-protected.json"
  fi
  if [[ "$material_plan_schema" == true ]]; then
    DATABASE_URL="$hr_url" node "$RC_DIR/material-plan-upgrade.mjs" restored "$tmp_root/mp-plan.json"
  fi
  if [[ "$material_request_schema" == true ]]; then
    tar -xzf "$tmp_root/mr-documents.tar.gz" -C "$tmp_root/mr-receipt-restored" --no-same-owner
    MATERIAL_REQUEST_RECOVERY_STORAGE_ROOT="$tmp_root/mr-receipt-restored" DATABASE_URL="$hr_url" \
      node "$RC_DIR/material-request-upgrade.mjs" restored "$tmp_root/mr-protected.json"
  fi
fi
for migration_name in "${new_migrations[@]}"; do
  applied_count="$(PGPASSFILE="$upgrade_pgpass" psql "$native_upgrade_url" --no-psqlrc --tuples-only --no-align \
    --command="SELECT COUNT(*) FROM \"_prisma_migrations\" WHERE \"migration_name\" = '${migration_name}' AND \"finished_at\" IS NOT NULL AND \"rolled_back_at\" IS NULL" | tr -d '\r\n ')"
  [[ "$applied_count" == "1" ]] || fail "candidate migration was not applied exactly once: $migration_name"
done

echo "[V1.0-E migration-aware] Start exact candidate on upgraded previous-release data"
assert_loopback_port_available "$api_port" || fail "run-specific API port $api_port is already occupied"
PRODUCTION_ENV_FILE="$production_env" bash deploy/production/run-api.sh > "$tmp_root/api.log" 2>&1 &
api_pid=$!
api_ready=false
for attempt in {1..30}; do
  if ! kill -0 "$api_pid" >/dev/null 2>&1; then
    cat "$tmp_root/api.log"
    fail "Production-mode candidate API exited before becoming healthy on upgraded data"
  fi
  if curl --fail --silent --show-error "http://127.0.0.1:$api_port/api/v1/health" >/dev/null; then
    sleep 0.2
    if ! kill -0 "$api_pid" >/dev/null 2>&1; then
      cat "$tmp_root/api.log"
      fail "candidate API exited after upgraded-data readiness probe"
    fi
    api_ready=true
    break
  fi
  sleep 1
done
[[ "$api_ready" == "true" ]] || { cat "$tmp_root/api.log"; fail "candidate API did not become healthy on upgraded data"; }

echo "[V1.0-E migration-aware] Run authenticated acceptance against upgraded previous-release data"
UAT_API_BASE_URL="http://127.0.0.1:$api_port/api/v1" \
API_PORT="$api_port" \
BOOTSTRAP_ADMIN_EMAIL="$candidate_admin_email" \
BOOTSTRAP_ADMIN_PASSWORD='Rc-Admin-Password-2026!' \
bash deploy/uat/runtime-acceptance.sh
if [[ "$ss16_schema" == true ]]; then ss16_runtime=PASS; fi
if [[ "$xp_billing" == true ]]; then xp_billing_runtime=PASS; fi

echo "[V1.0-E migration-aware] Run Production-safe HTTPS smoke against upgraded previous-release data"
openssl req -x509 -newkey rsa:2048 -nodes \
  -keyout "$tls_dir/key.pem" -out "$tls_dir/cert.pem" -days 1 \
  -subj '/CN=127.0.0.1' -addext 'subjectAltName=IP:127.0.0.1' >/dev/null 2>&1
assert_loopback_port_available "$proxy_port" || fail "run-specific HTTPS proxy port $proxy_port is already occupied"
RC_PROXY_HOST=127.0.0.1 \
RC_PROXY_PORT="$proxy_port" \
RC_API_ORIGIN="http://127.0.0.1:$api_port" \
RC_WEB_ROOT="$REPO_ROOT/apps/web/dist" \
RC_TLS_KEY="$tls_dir/key.pem" \
RC_TLS_CERT="$tls_dir/cert.pem" \
node "$RC_DIR/https-proxy.mjs" > "$tmp_root/proxy.log" 2>&1 &
proxy_pid=$!
proxy_ready=false
for attempt in {1..30}; do
  if ! kill -0 "$proxy_pid" >/dev/null 2>&1; then
    cat "$tmp_root/proxy.log"
    fail "loopback HTTPS proxy exited before becoming healthy"
  fi
  if CURL_CA_BUNDLE="$tls_dir/cert.pem" curl --fail --silent --show-error "https://127.0.0.1:$proxy_port/" >/dev/null; then
    sleep 0.2
    if ! kill -0 "$proxy_pid" >/dev/null 2>&1; then
      cat "$tmp_root/proxy.log"
      fail "loopback HTTPS proxy exited after readiness probe"
    fi
    proxy_ready=true
    break
  fi
  sleep 1
done
[[ "$proxy_ready" == "true" ]] || { cat "$tmp_root/proxy.log"; fail "loopback HTTPS proxy did not become healthy"; }
CURL_CA_BUNDLE="$tls_dir/cert.pem" PRODUCTION_ENV_FILE="$production_env" bash deploy/production/smoke.sh

kill "$proxy_pid" >/dev/null 2>&1 || true
wait "$proxy_pid" 2>/dev/null || true
proxy_pid=""
kill "$api_pid" >/dev/null 2>&1 || true
wait "$api_pid" 2>/dev/null || true
api_pid=""

echo "[V1.0-E migration-aware] Restore paired pre-upgrade recovery into isolated rollback target"
rollback_pgpass="$(mktemp)"
chmod 600 "$rollback_pgpass"
native_rollback_url="$(POSTGRES_RAW_URL="$rollback_url" PGPASSFILE="$rollback_pgpass" node deploy/recovery/postgres-url.mjs)"
PGPASSFILE="$rollback_pgpass" pg_restore --exit-on-error --no-owner --no-privileges \
  --dbname="$native_rollback_url" < "$recovery_set/database.dump"
tar --extract --gzip --no-same-owner --directory="$rollback_storage" --file="$recovery_set/documents.tar.gz"

DATABASE_URL="$rollback_url" pnpm --filter @construction-erp/api exec prisma migrate status --schema "$previous_schema"
DATABASE_URL="$rollback_url" RESTORE_STORAGE_ROOT="$rollback_storage" node apps/api/scripts/verify-restored-documents.mjs
[[ -f "$rollback_storage/.construction-erp-storage-ready" ]] || fail "restored Documents sentinel is missing"
[[ "$(cat "$rollback_storage/.construction-erp-storage-ready")" == "construction-erp-production-storage-v1:$storage_deployment_id" ]] \
  || fail "restored Documents sentinel does not match pre-upgrade recovery"

restored_admin_count="$(PGPASSFILE="$rollback_pgpass" psql "$native_rollback_url" --no-psqlrc --tuples-only --no-align \
  --command="SELECT COUNT(*) FROM \"users\" WHERE \"email\" = 'rc-admin@example.invalid'" | tr -d '\r\n ')"
[[ "$restored_admin_count" == "1" ]] || fail "pre-upgrade application data was not restored"

for migration_name in "${new_migrations[@]}"; do
  rollback_count="$(PGPASSFILE="$rollback_pgpass" psql "$native_rollback_url" --no-psqlrc --tuples-only --no-align \
    --command="SELECT COUNT(*) FROM \"_prisma_migrations\" WHERE \"migration_name\" = '${migration_name}'" | tr -d '\r\n ')"
  [[ "$rollback_count" == "0" ]] || fail "rollback database still contains candidate migration: $migration_name"
done

set +e
DATABASE_URL="$rollback_url" pnpm --filter @construction-erp/api exec prisma migrate status \
  > "$tmp_root/candidate-status-on-rollback.log" 2>&1
candidate_status=$?
set -e
[[ "$candidate_status" -ne 0 ]] || fail "candidate migration status unexpectedly treats pre-upgrade restore as current"

export XP_BILLING_SCHEMA_UPGRADE=NO HR_ALLOWANCE_SCHEMA_UPGRADE=NO GL_OPERATIONAL_UPGRADE=NO BUSINESS_FUNCTIONS_UPGRADE=NO PROJECT_ACCESS_UPGRADE=NO SITE_CHANGE_UPGRADE=NO
if [[ "$schema_mode" != "migration-aware-sql-only" ]]; then
  if [[ "$legacy_upgrade" == true ]]; then
    HR_ACCOUNTING_SUCCESSOR_UPGRADE=NO SS16_SCHEMA_UPGRADE=NO PUR07_SCHEMA_UPGRADE=NO PUR01_SCHEMA_UPGRADE=NO PUR12_SCHEMA_UPGRADE=NO PUR04_SCHEMA_UPGRADE=NO PM02_SCHEMA_UPGRADE=NO FM02_SCHEMA_UPGRADE=NO MATERIAL_UOM_STAGE_C_SCHEMA_UPGRADE=NO MATERIAL_UOM_EFFECT_SCHEMA_UPGRADE=NO MATERIAL_UOM_SCHEMA_UPGRADE=NO SUBCONTRACT_PHYSICAL_SCHEMA_UPGRADE=NO TRANSFER_SCHEMA_UPGRADE=NO RECEIVING_SCHEMA_UPGRADE=NO SITE_ISSUE_SCHEMA_UPGRADE=NO MATERIAL_PLAN_ISSUE_SCHEMA_UPGRADE=NO MATERIAL_PLAN_SCHEMA_UPGRADE=NO MATERIAL_REQUEST_SCHEMA_UPGRADE=NO HR_SCHEMA_UPGRADE=NO HR_DOCUMENT_SCHEMA_UPGRADE=NO STOCK_COUNT_SCHEMA_UPGRADE=NO DATABASE_URL="$rollback_url" node "$RC_DIR/legacy-fixture.mjs" verify "$previous_root" "$tmp_root/legacy.json" "$tmp_root/legacy-snapshot.json"
  fi
  if [[ "$hr_proof" == true ]]; then
    HR_ACCOUNTING_SUCCESSOR_UPGRADE=NO PUR07_SCHEMA_UPGRADE=NO PUR12_SCHEMA_UPGRADE=NO PUR01_SCHEMA_UPGRADE=NO PUR04_SCHEMA_UPGRADE=NO PM02_SCHEMA_UPGRADE=NO FM02_SCHEMA_UPGRADE=NO MATERIAL_UOM_STAGE_C_SCHEMA_UPGRADE=NO MATERIAL_UOM_EFFECT_SCHEMA_UPGRADE=NO MATERIAL_UOM_SCHEMA_UPGRADE=NO SUBCONTRACT_PHYSICAL_SCHEMA_UPGRADE=NO TRANSFER_SCHEMA_UPGRADE=NO RECEIVING_SCHEMA_UPGRADE=NO SITE_ISSUE_SCHEMA_UPGRADE=NO MATERIAL_PLAN_ISSUE_SCHEMA_UPGRADE=NO MATERIAL_PLAN_SCHEMA_UPGRADE=NO MATERIAL_REQUEST_SCHEMA_UPGRADE=NO HR_DOCUMENT_SCHEMA_UPGRADE=NO DATABASE_URL="$rollback_url" node "$RC_DIR/hr-upgrade.mjs" rollback "$previous_root" "$tmp_root/hr-predecessor.json"
    if [[ "$hr_accounting_successor" == true ]]; then hr_accounting_rollback=PASS; fi
  fi
  if [[ "$ss16_schema" == true ]]; then
    DATABASE_URL="$rollback_url" node "$RC_DIR/ss16-recovery-witness.mjs" rollback "$tmp_root/ss16-recovery-witness.json"
    ss16_rollback=PASS
  fi
  start_previous_runtime "$rollback_url" "$rollback_storage"
  RESTORED_API_BASE_URL="http://127.0.0.1:$api_port/api/v1" DATABASE_URL="$rollback_url" \
    RESTORED_READER_EMAIL="$recovery_reader_email" RESTORED_READER_PASSWORD="$recovery_reader_password" \
    BOOTSTRAP_ADMIN_EMAIL=rc-admin@example.invalid BOOTSTRAP_ADMIN_PASSWORD='Rc-Admin-Password-2026!' \
    node "$previous_root/apps/api/scripts/verify-restored-runtime.mjs"
  kill "$api_pid"
  wait "$api_pid" 2>/dev/null || true
  api_pid=""
fi

if [[ "$hr_allowance" == true ]]; then
  [[ "$hr_allowance_historical" == PASS ]] || fail "Missing HR allowance historical proof"
  hr_allowance_rollback=PASS
fi
if [[ "$gl_operational" == true ]]; then
  [[ "$gl_operational_historical" == PASS ]] || fail "Missing operational GL historical proof"
  gl_operational_rollback=PASS
fi
if [[ "$business_functions" == true ]]; then
  [[ "$business_functions_historical" == PASS ]] || fail "Missing business function historical proof"
  business_functions_rollback=PASS
fi
if [[ "$project_access" == true ]]; then
  [[ "$project_access_historical" == PASS ]] || fail "Missing Project access historical proof"
  project_access_rollback=PASS
fi
if [[ "$site_change" == true ]]; then
  [[ "$site_change_historical" == PASS ]] || fail "Missing Site change historical proof"
  site_change_rollback=PASS
fi
if [[ "$xp_billing" == true ]]; then
  xp_billing_rollback=PASS
  [[ "$xp_billing_historical" == PASS && "$xp_billing_runtime" == PASS ]] ||
    fail "XP/billing historical preservation or restricted runtime evidence is incomplete"
fi
if [[ "$equipment_schema" == true ]]; then
  RC_NON_PRODUCTION_CONFIRMED=YES DATABASE_URL="$rollback_url" node "$RC_DIR/equipment-integrated-recovery.mjs" rollback "$previous_root" "$tmp_root/equipment-predecessor.json"
  equipment_paired=PASS
  [[ "$equipment_source_contract" == PASS && "$equipment_historical" == PASS && "$equipment_paired" == PASS && "$equipment_hr_recovery" == PASS && "$equipment_calendar" == PASS ]] || fail "equipment integrated evidence incomplete"
fi

if [[ "$ss16_schema" == true ]]; then
  [[ "$ss16_source" == PASS && "$ss16_history" == PASS && "$ss16_recovery" == PASS && "$ss16_rollback" == PASS && "$ss16_runtime" == PASS ]] || fail "SS16 release evidence incomplete"
fi

if [[ "$hr_accounting_successor" == true ]]; then
  [[ "$hr_accounting_source" == PASS && "$hr_accounting_history" == PASS && "$hr_accounting_rollback" == PASS ]] || fail "HR/accounting successor historical evidence incomplete"
fi
ci_provider="native"
ci_workflow=""
ci_workflow_ref=""
ci_run_id=""
ci_run_number=""
ci_run_attempt=""
ci_job=""
ci_repository=""
if [[ "${GITHUB_ACTIONS:-}" == "true" ]]; then
  ci_provider="github-actions"
  ci_workflow="${GITHUB_WORKFLOW:?}"
  ci_workflow_ref="${GITHUB_WORKFLOW_REF:?}"
  ci_run_id="${GITHUB_RUN_ID:?}"
  ci_run_number="${GITHUB_RUN_NUMBER:?}"
  ci_run_attempt="${GITHUB_RUN_ATTEMPT:?}"
  ci_job="${GITHUB_JOB:?}"
  ci_repository="${GITHUB_REPOSITORY:?}"
fi

if ! cleanup_resources; then
  fail "database cleanup was incomplete"
fi
trap - EXIT

node - "$RC_EVIDENCE_FILE" "$RELEASE_COMMIT" "$RC_PREVIOUS_RELEASE_COMMIT" "$RC_ENVIRONMENT" \
  "$recovery_reference" "$git_version" "$node_version" "$pnpm_version" "$postgresql_client_version" "$openssl_version" \
  "$ci_provider" "$ci_workflow" "$ci_workflow_ref" "$ci_run_id" "$ci_run_number" "$ci_run_attempt" \
  "$ci_job" "$ci_repository" "$migration_list" "$schema_mode" "$legacy_upgrade" \
  "$equipment_schema" "$equipment_source_contract" "$equipment_historical" "$equipment_paired" "$equipment_hr_recovery" "$equipment_calendar" \
  "$ss16_schema" "$ss16_source" "$ss16_history" "$ss16_recovery" "$ss16_rollback" "$ss16_runtime" \
  "$hr_accounting_successor" "$hr_accounting_source" "$hr_accounting_history" "$hr_accounting_rollback" \
  "$xp_billing" "$xp_billing_historical" "$xp_billing_rollback" "$xp_billing_runtime" "$(git rev-parse 'HEAD^{tree}')" \
  "$hr_allowance" "$hr_allowance_historical" "$hr_allowance_rollback" \
  "$gl_operational" "$gl_operational_historical" "$gl_operational_rollback" \
  "$business_functions" "$business_functions_historical" "$business_functions_rollback" \
  "$project_access" "$project_access_historical" "$project_access_rollback" \
  "$site_change" "$site_change_historical" "$site_change_rollback" \
  "$historical_runtime_calendar_proof" <<'NODE'
const { writeFileSync } = require('node:fs');
const [
  path, releaseCommit, previousReleaseCommit, environment, recoveryReference,
  gitVersion, nodeVersion, pnpmVersion, postgresqlClientVersion, opensslVersion,
  ciProvider, ciWorkflow, ciWorkflowRef, ciRunId, ciRunNumber, ciRunAttempt,
  ciJob, ciRepository, migrationList, schemaMode, legacyUpgrade,
  equipmentSchema, equipmentSourceContractTests, equipmentHistoricalPreservation,
  equipmentPairedRecovery, equipmentExternalHrKeyAndDocumentRecovery, equipmentInstalledCalendarProof,
  ss16Schema,ss16SourceContract,ss16HistoricalPreservation,ss16InstalledRecovery,ss16RollbackAbsence,ss16RuntimeAcceptance,
  hrAccounting,hrAccountingSource,hrAccountingHistory,hrAccountingRollback,
  xpBilling,xpBillingHistorical,xpBillingRollback,xpBillingRuntime,releaseTree,
  hrAllowance,hrAllowanceHistorical,hrAllowanceRollback,
  glOperational,glOperationalHistorical,glOperationalRollback,
  businessFunctions,businessHistorical,businessRollback,
  projectAccess,projectAccessHistorical,projectAccessRollback,
  siteChange,siteChangeHistorical,siteChangeRollback,
  historicalRuntimeCalendar,
] = process.argv.slice(2);
const nullable = (value) => value === '' ? null : value;
const peelPurchasing=(mode,layer)=>{
 const prefix='migration-aware-'+layer+'-';
 return mode.startsWith(prefix)?{present:true,prior:mode===prefix+'schema'?'migration-aware-sql-only':'migration-aware-'+mode.slice(prefix.length)}:{present:false,prior:mode};
};
const ss16=peelPurchasing(schemaMode,'ss16');
if(ss16.present!==(ss16Schema==='true'))throw Error('SS16 evidence mode mismatch');
const pur07=peelPurchasing(ss16.prior,'pur07'),pur12=peelPurchasing(pur07.prior,'pur12');
const pur01=peelPurchasing(pur12.prior,'pur01'),pur04=peelPurchasing(pur01.prior,'pur04');
const beforePurchasing=pur04.prior;
const pm02Schema=beforePurchasing.startsWith('migration-aware-pm02-');
const beforePm02=!pm02Schema?beforePurchasing:beforePurchasing==='migration-aware-pm02-schema'?'migration-aware-sql-only':'migration-aware-'+beforePurchasing.slice('migration-aware-pm02-'.length);
const fm02Schema=beforePm02.startsWith('migration-aware-fm02-');
const beforeFm02=!fm02Schema?beforePm02:beforePm02==='migration-aware-fm02-schema'?'migration-aware-sql-only':'migration-aware-'+beforePm02.slice('migration-aware-fm02-'.length);
const materialUomStageCSchema=beforeFm02.startsWith('migration-aware-material-uom-stage-c-');
const beforeStageC=!materialUomStageCSchema?beforeFm02:beforeFm02==='migration-aware-material-uom-stage-c-schema'?'migration-aware-sql-only':'migration-aware-'+beforeFm02.slice('migration-aware-material-uom-stage-c-'.length);
const materialUomEffectSchema=beforeStageC.startsWith('migration-aware-material-uom-effect-');
const beforeEffect=!materialUomEffectSchema?beforeStageC:beforeStageC==='migration-aware-material-uom-effect-schema'?'migration-aware-sql-only':'migration-aware-'+beforeStageC.slice('migration-aware-material-uom-effect-'.length);
const materialUomSchema=beforeEffect.startsWith('migration-aware-material-uom-');
const beforeUom=!materialUomSchema?beforeEffect:beforeEffect==='migration-aware-material-uom-schema'?'migration-aware-sql-only':'migration-aware-'+beforeEffect.slice('migration-aware-material-uom-'.length);
const physicalSchema=beforeUom.startsWith('migration-aware-subcontract-physical-');
const beforePhysical=!physicalSchema?beforeUom:beforeUom==='migration-aware-subcontract-physical-schema'?'migration-aware-sql-only':'migration-aware-'+beforeUom.slice('migration-aware-subcontract-physical-'.length);
const transferSchema=beforePhysical.startsWith('migration-aware-transfer-');
const beforeTransfer=!transferSchema?beforePhysical:beforePhysical==='migration-aware-transfer-schema'?'migration-aware-sql-only':'migration-aware-'+beforePhysical.slice('migration-aware-transfer-'.length);
const receivingSchema=beforeTransfer.startsWith('migration-aware-receiving-');
const beforeReceiving=!receivingSchema?beforeTransfer:beforeTransfer==='migration-aware-receiving-schema'?'migration-aware-sql-only':'migration-aware-'+beforeTransfer.slice('migration-aware-receiving-'.length);
const siteIssueSchema=beforeReceiving.startsWith('migration-aware-site-issue-');
const beforeSite=!siteIssueSchema?beforeReceiving:beforeReceiving==='migration-aware-site-issue-schema'?'migration-aware-sql-only':'migration-aware-'+beforeReceiving.slice('migration-aware-site-issue-'.length);
const planIssueSchema=beforeSite.startsWith('migration-aware-plan-issue-');
const beforePlan=!planIssueSchema?beforeSite:beforeSite==='migration-aware-plan-issue-schema'?'migration-aware-sql-only':'migration-aware-'+beforeSite.slice('migration-aware-plan-issue-'.length);
const materialPlanSchema=beforePlan.startsWith('migration-aware-material-plan-');
const beforeRequest=!materialPlanSchema?beforePlan:beforePlan==='migration-aware-material-plan-schema'?'migration-aware-sql-only':'migration-aware-'+beforePlan.slice('migration-aware-material-plan-'.length);
const materialRequestSchema = beforeRequest.startsWith('migration-aware-material-request-');
const afterRequest = !materialRequestSchema ? beforeRequest : beforeRequest === 'migration-aware-material-request-schema'
  ? 'migration-aware-sql-only' : 'migration-aware-' + beforeRequest.slice('migration-aware-material-request-'.length);
const stockCountSchema = afterRequest.startsWith('migration-aware-stock-count-');
const afterStock = !stockCountSchema ? afterRequest : afterRequest === 'migration-aware-stock-count-schema'
  ? 'migration-aware-sql-only' : 'migration-aware-' + afterRequest.slice('migration-aware-stock-count-'.length);
const hrDocumentSchema = afterStock.startsWith('migration-aware-hr-document-');
const priorMode = !hrDocumentSchema ? afterStock : afterStock === 'migration-aware-hr-document-schema'
  ? 'migration-aware-sql-only' : 'migration-aware-' + afterStock.slice('migration-aware-hr-document-'.length);
const hrSchema = ['migration-aware-hr-schema','migration-aware-hr-customer-boq-schema'].includes(priorMode);
const customerSchema = ['migration-aware-customer-boq-schema','migration-aware-hr-customer-boq-schema'].includes(priorMode);
writeFileSync(path, JSON.stringify({
  version: ss16.present ? 26 : pur07.present ? 25 : pur12.present ? 24 : pur01.present ? 23 : pur04.present ? 22 : pm02Schema ? 21 : fm02Schema ? 20 : materialUomStageCSchema ? 19 : materialUomEffectSchema ? 18 : materialUomSchema ? 17 : physicalSchema ? 16 : transferSchema ? 15 : receivingSchema ? 14 : siteIssueSchema ? 13 : planIssueSchema ? 12 : materialPlanSchema ? 11 : materialRequestSchema ? 10 : stockCountSchema ? 9 : hrDocumentSchema ? 8 : hrSchema ? (customerSchema ? 7 : 6) : customerSchema ? 5 : schemaMode === 'migration-aware-thb-schema' ? 4 : 3,
  releaseMode: schemaMode,
  releaseCommit,
  previousReleaseCommit,
  environment,
  toolVersions: {
    git: gitVersion,
    node: nodeVersion,
    pnpm: pnpmVersion,
    postgresqlClient: postgresqlClientVersion,
    openssl: opensslVersion,
  },
  ci: {
    provider: ciProvider,
    workflow: nullable(ciWorkflow),
    workflowRef: nullable(ciWorkflowRef),
    runId: nullable(ciRunId),
    runNumber: nullable(ciRunNumber),
    runAttempt: nullable(ciRunAttempt),
    job: nullable(ciJob),
    repository: nullable(ciRepository),
  },
  exactCheckout: 'PASS',
  cleanTree: 'PASS',
  ...(historicalRuntimeCalendar ? {historicalRuntimeCalendar:JSON.parse(historicalRuntimeCalendar)} : {}),
  migrationHistoryChanged: 'PASS',
  ...(schemaMode !== 'migration-aware-sql-only' ? {
    boundedSchemaContract: 'PASS',
    previousRuntimeCommit: previousReleaseCommit,
    previousRuntimeClientBuild: 'PASS',
    ...(legacyUpgrade === 'true' ? { genuineLegacySgdNullFixture: 'PASS', historicalRowsUnchanged: 'PASS', thbPolicyUpgrade: 'PASS' } : {}),
    restoredPreviousRuntimeAuthenticationDownload: 'PASS',
  } : { prismaSchemaUnchanged: 'PASS' }),
  ...(customerSchema ? { customerBoqPersistenceUpgrade: 'PASS' } : {}),
  ...(hrSchema || hrDocumentSchema ? { hrPredecessorPreservation: 'PASS', hrPredecessorRollback: 'PASS', hrEmployeeUpgradeTests: 'PASS', hrEncryptedRecordRecovery: 'PASS', hrPrivateAttachmentRecovery: hrDocumentSchema ? 'PASS' : 'NOT_IMPLEMENTED_THIS_INCREMENT' } : {}),
  ...(hrDocumentSchema ? { hrDocumentCustodyUpgrade: 'PASS', hrDocumentSchemaOnly: 'PASS' } : {}),
  ...(stockCountSchema ? { stockCountSchemaUpgrade: 'PASS', stockCountHistoricalPreservation: 'PASS' } : {}),
  ...(pur12.present ? {pur12SchemaUpgrade:'PASS',pur12SourceContractTests:'PASS',pur12HistoricalPreservation:'PASS',pur12PairedRecovery:'PASS',pur12ExternalHrKeyAndDocumentRecovery:'PASS'} : {}),
  ...(pur07.present ? {pur07SchemaUpgrade:'PASS',pur07SourceContractTests:'PASS',pur07HistoricalPreservation:'PASS',pur07PairedRecovery:'PASS',pur07ExternalHrKeyAndDocumentRecovery:'PASS'} : {}),
  ...(pur04.present ? {pur04SchemaUpgrade:'PASS',pur04SourceContractTests:'PASS',pur04HistoricalPreservation:'PASS',pur04PairedRecovery:'PASS',pur04ExternalHrKeyAndDocumentRecovery:'PASS'} : {}),
  ...(pur01.present ? {pur01SchemaUpgrade:'PASS',pur01SourceContractTests:'PASS',pur01HistoricalPreservation:'PASS',pur01PairedRecovery:'PASS',pur01ExternalHrKeyAndDocumentRecovery:'PASS'} : {}),
  ...(pm02Schema ? {pm02SchemaUpgrade:'PASS',pm02SourceContractTests:'PASS',
     pm02HistoricalPreservation:'PASS',pm02PairedRecovery:'PASS',pm02ExternalHrKeyAndDocumentRecovery:'PASS'} : {}),
  ...(fm02Schema ? {fm02SchemaUpgrade:'PASS',fm02SourceContractTests:'PASS',
     fm02HistoricalPreservation:'PASS',fm02PairedRecovery:'PASS'} : {}),
   ...(materialUomStageCSchema ? {materialUomStageCSchemaUpgrade:'PASS',materialUomStageCHistoricalPreservation:'PASS',materialUomStageCHttpUpgrade:'PASS',materialUomStageCPopulatedRecovery:'PASS'} : {}),
  ...(materialUomSchema ? {materialUomSchemaUpgrade:'PASS',materialUomHistoricalPreservation:'PASS',materialUomHttpUpgrade:'PASS',materialUomPopulatedRecovery:'PASS'} : {}),
   ...(materialUomEffectSchema ? {materialUomEffectSchemaUpgrade:'PASS',materialUomEffectHistoricalPreservation:'PASS',materialUomEffectPopulatedRecovery:'PASS'} : {}),
  ...(physicalSchema ? {physicalSchemaUpgrade:'PASS',physicalHistoricalPreservation:'PASS',physicalHttpUpgrade:'PASS',physicalPopulatedRecovery:'PASS',physicalEvidenceRecovery:'PASS'} : {}),
  ...(transferSchema ? {transferSchemaUpgrade:'PASS',transferHistoricalPreservation:'PASS',transferHttpUpgrade:'PASS',transferPopulatedRecovery:'PASS',transferEvidenceRecovery:'PASS'} : {}),
  ...(receivingSchema ? {receivingSchemaUpgrade:'PASS',receivingHistoricalPreservation:'PASS',receivingHttpUpgrade:'PASS',receivingPopulatedRecovery:'PASS',receivingEvidenceRecovery:'PASS'} : {}),
  ...(siteIssueSchema ? {siteIssueSchemaUpgrade:'PASS',siteIssueHistoricalPreservation:'PASS',siteIssueHttpUpgrade:'PASS',siteIssuePopulatedRecovery:'PASS'} : {}),
  ...(planIssueSchema ? {materialPlanIssueSchemaUpgrade:'PASS',materialPlanIssueHistoricalPreservation:'PASS',materialPlanIssueHttpUpgrade:'PASS',materialPlanIssuePopulatedRecovery:'PASS',materialPlanIssueSignedReceiptRecovery:'PASS'} : {}),
  ...(materialPlanSchema ? { materialPlanSchemaUpgrade:'PASS',materialPlanHistoricalPreservation:'PASS',materialPlanHttpUpgrade:'PASS',materialPlanPopulatedRecovery:'PASS' } : {}),
  ...(materialRequestSchema ? { materialRequestSchemaUpgrade:'PASS', materialRequestHistoricalPreservation:'PASS', materialRequestHttpUpgrade:'PASS', materialRequestSignedReceiptRecovery:'PASS' } : {}),
  ...(equipmentSchema === 'true' ? {equipmentSourceContractTests,equipmentHistoricalPreservation,equipmentPairedRecovery,equipmentExternalHrKeyAndDocumentRecovery,equipmentInstalledCalendarProof} : {}),
  ...(ss16.present ? {ss16SourceContract,ss16HistoricalPreservation,ss16InstalledRecovery,ss16RollbackAbsence,ss16RuntimeAcceptance} : {}),
  ...(hrAccounting==='true'?{hrAccountingSuccessor:{sourceContract:hrAccountingSource,historicalPreservation:hrAccountingHistory,rollbackAbsence:hrAccountingRollback,migrationBlobs:{"20261129050000_hr02_attendance_foundation":"a163ccc7ce292829b6ee3c5ac5daf483c8f15332","20261129060000_acc01_gl_foundation":"d5290371b6b82594509ad140b622c2ae7c4b84f3","20261129070000_hr03_request_foundation":"004646d5ef8a5d2a2d6286de77e5d5e320a9c7aa","20261129071000_hr03_return_resubmission":"59661e5dae1460e6fe3562e9876a62378c1936e2","20261129080000_acc01_draft_snapshots":"8d476063b4e2cf87ef83c47ba0238db798382b94","20261129090000_acc01_synthetic_mapping_registry":"21de33917d91192cbfd8e1926e5e65263c523816","20261129100000_hr03_actual_overtime_evidence":"377e38eec8a5432c295e5748bf767402a2d41a75"}}}:{}),
  ...(xpBilling==='true' ? {xpBilling:{
    releaseTree,historicalPreservation:xpBillingHistorical,rollbackPreservation:xpBillingRollback,
    restrictedRuntimeAcceptance:xpBillingRuntime,
  }} : {}),
  ...(hrAllowance==='true'?{hrAllowance:{releaseTree,migrationBlob:'35cbec6bcd7e96734ddbd79c8ea8bbb5e6d5e1b7',historicalPreservation:hrAllowanceHistorical,rollbackAbsence:hrAllowanceRollback}}:{}),
  ...(glOperational==='true'?{glOperational:{releaseTree,historicalPreservation:glOperationalHistorical,rollbackAbsence:glOperationalRollback}}:{}),
  ...(businessFunctions==='true'?{businessFunctions:{releaseTree,historicalPreservation:businessHistorical,rollbackAbsence:businessRollback}}:{}),
  ...(projectAccess==='true'?{projectAccess:{releaseTree,historicalPreservation:projectAccessHistorical,rollbackAbsence:projectAccessRollback}}:{}),
  ...(siteChange==='true'?{siteChange:{releaseTree,historicalPreservation:siteChangeHistorical,rollbackAbsence:siteChangeRollback}}:{}),
  forwardOnlyNewMigrations: 'PASS',
  migrationNames: migrationList.split(',').filter(Boolean),
  freshMigration: 'PASS',
  previousReleaseFixture: 'PASS',
  verifiedRecoveryPoint: 'PASS',
  recoveryReference,
  productionPreparation: 'PASS',
  migrationAwareUpgrade: 'PASS',
  authenticatedLiveAcceptance: 'PASS',
  productionSafeSmoke: 'PASS',
  rollbackRestore: 'PASS',
  rollbackPreviousMigrationStatus: 'PASS',
  rollbackCandidateMigrationsAbsent: 'PASS',
  rollbackDocuments: 'PASS',
  applicationOnlyRollbackProhibited: 'PASS',
  rollbackReadiness: 'PASS',
  rollbackDecision:
    'migration-bearing rollback requires the matching pre-upgrade database + Documents recovery set; application-only rollback is prohibited',
  humanReleaseGates: {
    'AC-V10-039': 'NOT_COMPLETED',
    'AC-V10-040': 'NOT_COMPLETED',
  },
}, null, 2) + '\n', { mode: 0o600 });
NODE

echo "V1.0-E migration-aware release-candidate rehearsal PASSED for $RELEASE_COMMIT"
echo "Evidence: $RC_EVIDENCE_FILE"
