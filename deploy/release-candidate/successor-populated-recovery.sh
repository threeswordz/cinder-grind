#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ "${GITHUB_ACTIONS:-}" == true && "${NODE_ENV:-}" == test && "${SUCCESSOR_DISPOSABLE_CONFIRMED:-}" == YES ]]
[[ "${PG_CONTAINER:-}" =~ ^[a-f0-9]{12,64}$ ]]
[[ "$(git rev-parse HEAD)" == "$EXACT_CANDIDATE" ]]
[[ "$FROZEN_MAIN" == d517b88c9eff001fd829599eb638214896164f0f ]]
tmp="$(mktemp -d /tmp/erp-successor-recovery.XXXXXX)"
suffix="$(node -e "process.stdout.write(require('node:crypto').randomBytes(6).toString('hex'))")"
source_db="construction_erp_successor_source_$suffix"
restore_db="construction_erp_successor_restore_$suffix"
[[ "$source_db" != "$restore_db" ]]
mkdir -p "$tmp/predecessor" "$tmp/source-docs" "$tmp/restored-docs"
cleanup(){ rm -rf "$tmp"; }
trap cleanup EXIT
pg(){ docker exec -i "$PG_CONTAINER" "$@"; }
pg createdb -U construction_erp "$source_db"
pg createdb -U construction_erp "$restore_db"
export DATABASE_URL="postgresql://construction_erp:construction_erp_dev_only@localhost:5432/$source_db?schema=public"
export STORAGE_ROOT="$tmp/source-docs"
git archive "$FROZEN_MAIN" apps/api/prisma | tar -x -C "$tmp/predecessor"
test "$(find "$tmp/predecessor/apps/api/prisma/migrations" -name migration.sql | wc -l)" -eq 184
pnpm --filter @construction-erp/api exec prisma migrate deploy --schema "$tmp/predecessor/apps/api/prisma/schema.prisma"
node deploy/release-candidate/successor-populated-recovery.mjs seed "$tmp/manifest.json" "$STORAGE_ROOT"
node deploy/release-candidate/successor-populated-recovery.mjs before "$tmp/manifest.json" "$STORAGE_ROOT"
DOCUMENT_STORAGE_ROOT="$STORAGE_ROOT" node apps/api/scripts/verify-restored-documents.mjs
pnpm prisma:migrate:deploy
node deploy/release-candidate/successor-populated-recovery.mjs after "$tmp/manifest.json" "$STORAGE_ROOT"
# Execute only the newly added concurrency/denial cases on the upgraded target.
node --test --test-concurrency=1 apps/api/dist/successor/successor-concurrency.integration.spec.js
node deploy/release-candidate/successor-populated-recovery.mjs protected "$tmp/manifest.json" "$STORAGE_ROOT"
DOCUMENT_STORAGE_ROOT="$STORAGE_ROOT" node apps/api/scripts/verify-restored-documents.mjs
pg pg_dump -U construction_erp --format=custom --no-owner --no-privileges -d "$source_db" > "$tmp/database.dump"
tar -czf "$tmp/documents.tar.gz" -C "$STORAGE_ROOT" .
(cd "$tmp" && sha256sum database.dump documents.tar.gz > SHA256SUMS && sha256sum -c SHA256SUMS)
test "$(pg psql -U construction_erp -d "$restore_db" -At -c "SELECT count(*) FROM pg_tables WHERE schemaname='public'")" = 0
pg pg_restore -U construction_erp --exit-on-error --no-owner --no-privileges -d "$restore_db" < "$tmp/database.dump"
tar -xzf "$tmp/documents.tar.gz" -C "$tmp/restored-docs"
export DATABASE_URL="postgresql://construction_erp:construction_erp_dev_only@localhost:5432/$restore_db?schema=public"
export STORAGE_ROOT="$tmp/restored-docs"
pnpm --filter @construction-erp/api exec prisma migrate status
node deploy/release-candidate/successor-populated-recovery.mjs restored "$tmp/manifest.json" "$STORAGE_ROOT"
DOCUMENT_STORAGE_ROOT="$STORAGE_ROOT" node apps/api/scripts/verify-restored-documents.mjs
diff -r "$tmp/source-docs" "$tmp/restored-docs"
printf '%s\n' "SUCCESSOR_PAIRED_RECOVERY_PASS candidate=$EXACT_CANDIDATE populatedUpgrade=true distinctDatabase=true nonemptyDocuments=true fullSuiteExecuted=false"
