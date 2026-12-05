#!/usr/bin/env bash
# Creates its own PostgreSQL cluster. No existing database is consumed.
set -euo pipefail
umask 077
repo=$(cd "$(dirname "$0")/../.." && pwd)
case "${1:-master}" in
  master) fixture_tests=(data-intake-disposable-target.test.mjs) ;;
  --encrypted-recovery) fixture_tests=(../recovery/synthetic-pg-recovery-native.test.mjs) ;;
  --canonical-master) fixture_tests=(data-master-canonical-native.test.mjs) ;;
  --staged-mapped) fixture_tests=(data-intake-staged-mapped-native.test.mjs) ;;
  --onboarding) fixture_tests=(data-onboarding-command-native.test.mjs) ;;
  --complete-onboarding|--cutover-source) fixture_tests=(data-onboarding-complete-native-r14.test.mjs) ;;
  --opening-balances) fixture_tests=(data-opening-balance-reconcile.test.mjs) ;;
  --all) fixture_tests=(data-intake-disposable-target.test.mjs data-opening-balance-reconcile.test.mjs) ;;
  *) exit 2 ;;
esac
pgbin=${DATA_INTAKE_PG_BIN:-$(pg_config --bindir)}
if [[ ! -x "$pgbin/postgres" || $("$pgbin/postgres" --version) != "postgres (PostgreSQL) 17.11"* ]]; then
  echo "DATA_INTAKE_PG17_11_UNAVAILABLE" >&2
  exit 1
fi
stage=$(mktemp -d "${TMPDIR:-/tmp}/erp-data-intake.XXXXXX")
server_pid=
cleanup() {
  if [[ -n $server_pid ]]; then
    kill "$server_pid" 2>/dev/null || true
    wait "$server_pid" 2>/dev/null || true
  fi
  rm -rf -- "$stage"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

unset PGSERVICE PGSERVICEFILE PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER PGPASSWORD PGOPTIONS PGPASSFILE
unset DATA_INTAKE_FIXTURE_DATABASE_URL DATA_INTAKE_FIXTURE_IDENTITY DATA_INTAKE_PODMAN_SERVER_ADDR DATA_INTAKE_CANONICAL_IMPORT_TEST DATA_INTAKE_ENCRYPTED_RECOVERY_TEST DATA_INTAKE_RESTORE_DATABASE_URL DATA_INTAKE_RECOVERY_PG_BIN DATA_INTAKE_ONBOARDING_TEST DATA_INTAKE_DOCUMENT_WORKSPACE DATA_INTAKE_COMPLETE_ONBOARDING_TEST DATA_INTAKE_CUTOVER_SOURCE_TEST DATA_INTAKE_RECEIPT_WORKSPACES XP_MIGRATION_DATABASE_URL DIRECT_URL
identity=$(node -p 'require("node:crypto").randomBytes(16).toString("hex")')
password=$(node -p 'require("node:crypto").randomBytes(24).toString("hex")')
database=data_intake_$identity
port=$(node -e 'const s = require("node:net").createServer(); s.listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close(); });')
printf '%s\n' "$password" > "$stage/password"
"$pgbin/initdb" -D "$stage/pg" --no-locale -E UTF8 -U postgres --pwfile="$stage/password" --auth=scram-sha-256 >/dev/null
"$pgbin/postgres" -D "$stage/pg" -h 127.0.0.1 -p "$port" -c unix_socket_directories= > "$stage/postgres.log" 2>&1 &
server_pid=$!

export PGHOST=127.0.0.1 PGPORT="$port" PGUSER=postgres PGPASSWORD="$password"
ready=false
for _ in {1..60}; do
  if ! kill -0 "$server_pid" 2>/dev/null; then break; fi
  if "$pgbin/pg_isready" -q; then ready=true; break; fi
  sleep .25
done
if [[ $ready != true ]]; then cat "$stage/postgres.log" >&2; exit 1; fi
"$pgbin/createdb" "$database"
"$pgbin/psql" -Xq -d "$database" -v ON_ERROR_STOP=1 -c "ALTER DATABASE \"$database\" SET data_intake_fixture.identity = '$identity'"
export DATA_INTAKE_FIXTURE_IDENTITY="$identity"
export DATA_INTAKE_FIXTURE_DATABASE_URL="postgresql://postgres:$password@127.0.0.1:$port/$database?schema=public"
export DATABASE_URL="$DATA_INTAKE_FIXTURE_DATABASE_URL"
if [[ "${1:-master}" == --encrypted-recovery ]]; then
  restore_database=data_restore_$identity
  "$pgbin/createdb" "$restore_database"
  "$pgbin/psql" -Xq -d "$restore_database" -v ON_ERROR_STOP=1 -c "ALTER DATABASE \"$restore_database\" SET data_intake_fixture.identity = '$identity'"
  export DATA_INTAKE_RESTORE_DATABASE_URL="postgresql://postgres:$password@127.0.0.1:$port/$restore_database?schema=public"
  export DATA_INTAKE_RECOVERY_PG_BIN="$(cd "$pgbin" && pwd -P)"
  export NODE_ENV=test DATA_INTAKE_ENCRYPTED_RECOVERY_TEST=YES
fi
unset password PGPASSWORD
cd "$repo/apps/api"
./node_modules/.bin/prisma generate
./node_modules/.bin/prisma migrate deploy > "$stage/migrations.log" 2>&1 || { cat "$stage/migrations.log" >&2; exit 1; }
if [[ "${1:-master}" == --canonical-master || "${1:-master}" == --encrypted-recovery || "${1:-master}" == --staged-mapped || "${1:-master}" == --complete-onboarding || "${1:-master}" == --cutover-source ]]; then
  ./node_modules/.bin/tsc -p tsconfig.build.json
  export NODE_ENV=test DATA_INTAKE_CANONICAL_IMPORT_TEST=YES
fi
if [[ "${1:-master}" == --onboarding ]]; then
  export NODE_ENV=test DATA_INTAKE_ONBOARDING_TEST=YES
fi
if [[ "${1:-master}" == --complete-onboarding || "${1:-master}" == --cutover-source ]]; then
  export NODE_ENV=test DATA_INTAKE_COMPLETE_ONBOARDING_TEST=YES
fi
if [[ "${1:-master}" == --cutover-source ]]; then
  export DATA_INTAKE_CUTOVER_SOURCE_TEST=YES
fi
cd "$repo"
for fixture_test in "${fixture_tests[@]}"; do
  node --test "deploy/uat/$fixture_test"
done
if [[ "${1:-master}" == --encrypted-recovery ]]; then printf '%s\n' DATA_ENCRYPTED_PG_RECOVERY_NATIVE_PASS; fi
if [[ "${1:-master}" == --canonical-master ]]; then printf '%s\n' DATA_CANONICAL_MASTER_NATIVE_PASS; fi
if [[ "${1:-master}" == --all ]]; then printf '%s\n' DATA_INTAKE_CONSOLIDATED_NATIVE_PASS; fi
if [[ "${1:-master}" == --staged-mapped ]]; then printf '%s\n' DATA_STAGED_MAPPED_NATIVE_PASS; fi
if [[ "${1:-master}" == --onboarding ]]; then printf '%s\n' DATA_ONBOARDING_COMMAND_NATIVE_PASS; fi
if [[ "${1:-master}" == --complete-onboarding ]]; then printf '%s\n' DATA_COMPLETE_ONBOARDING_NATIVE_PASS; fi
if [[ "${1:-master}" == --cutover-source ]]; then printf '%s\n' DATA_CUTOVER_SOURCE_NATIVE_PASS; fi
