#!/usr/bin/env bash
# Focused offline regression only. No database, dependency install or deployment.
set -euo pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd)
cd "$repo"
node --experimental-strip-types --test \
  apps/api/src/finance/accounts-receivable-csv.test.mjs \
  apps/api/src/finance/invoice-export-integrity.test.mjs \
  apps/api/src/finance/allocated-payment-draft.test.mjs \
  deploy/uat/bank-reconciliation.test.mjs \
  deploy/uat/bank-statement-intake.test.mjs \
  deploy/uat/bank-disposable-snapshot.test.mjs \
  apps/api/src/finance/cash-flow-csv.test.mjs \
  apps/api/src/finance/cash-flow-export-integrity.test.mjs \
  apps/web/src/finance/finance-balance-summary.test.mjs \
  apps/web/src/finance/finance-balance-filter.test.mjs \
  apps/web/src/finance/retention-summary.test.mjs \
  apps/web/src/finance/cash-flow-reconcile.test.mjs \
  deploy/uat/data-opening-balance-source.test.mjs \
  deploy/uat/data-opening-balance-pin.test.mjs \
  deploy/uat/data-master-reconciliation-pin.test.mjs \
  deploy/recovery/encrypted-copy-evidence.test.mjs \
  deploy/recovery/encrypted-copy-publish.test.mjs \
  deploy/recovery/encrypted-copy-freshness.test.mjs \
  deploy/recovery/recovery-capture-lock.test.mjs \
  deploy/recovery/recovery-capture-lifecycle.test.mjs
printf '%s\n' ERP_FINANCE_DATA_RECOVERY_OFFLINE_PASS
