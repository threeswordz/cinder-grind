#!/usr/bin/env bash
# Owns the cluster and storage for this test. Existing database URLs are ignored.
set -euo pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd)
pgbin=${XP_PG_BIN:-$(pg_config --bindir)}
if [[ $("$pgbin/postgres" --version) != "postgres (PostgreSQL) 17.11"* ]]; then
  echo "PostgreSQL 17.11 is required for the XP fixture" >&2
  exit 1
fi
tmp=$(mktemp -d "${TMPDIR:-/tmp}/erp-xp-positive.XXXXXX")
cleanup() {
  if [[ -n ${server_pid:-} ]]; then
    kill "$server_pid" 2>/dev/null || true
    wait "$server_pid" 2>/dev/null || true
  fi
  rm -rf -- "$tmp"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

unset PGSERVICE PGSERVICEFILE PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER PGPASSWORD PGOPTIONS
identity=$(node -e 'process.stdout.write(require("node:crypto").randomBytes(16).toString("hex"))')
port=$(node -e 'const s=require("node:net").createServer();s.listen(0,"127.0.0.1",()=>{process.stdout.write(String(s.address().port));s.close()})')
database=receiving_$identity
password=$(node -e 'process.stdout.write(require("node:crypto").randomBytes(24).toString("hex"))')
printf '%s\n' "$password" > "$tmp/password"
"$pgbin/initdb" -D "$tmp/pg" --no-locale -E UTF8 -U postgres --pwfile="$tmp/password" --auth=scram-sha-256 >/dev/null
"$pgbin/postgres" -D "$tmp/pg" -h 127.0.0.1 -p "$port" -c unix_socket_directories= >"$tmp/service.log" 2>&1 &
server_pid=$!
ready=false
for _ in {1..60}; do
  if ! kill -0 "$server_pid" 2>/dev/null; then break; fi
  if "$pgbin/pg_isready" -q -h 127.0.0.1 -p "$port"; then ready=true; break; fi
  sleep .25
done
if [[ $ready != true ]]; then cat "$tmp/service.log" >&2; exit 1; fi

export PGHOST=127.0.0.1 PGPORT="$port" PGUSER=postgres PGPASSWORD="$password"
"$pgbin/createdb" "$database"
"$pgbin/psql" -Xq -v ON_ERROR_STOP=1 -d "$database" -c "ALTER DATABASE \"$database\" SET xp_fixture.identity = '$identity'"
export DATABASE_URL="postgresql://postgres:$password@127.0.0.1:$port/$database?schema=public"
export NODE_ENV=test XP_TEST_IDENTITY="$identity" STORAGE_ROOT="$tmp/documents"
unset XP_MIGRATION_DATABASE_URL DIRECT_URL XP_TEST_READER_DATABASE_URL
cd "$repo/apps/api"
./node_modules/.bin/prisma generate
./node_modules/.bin/tsc -p tsconfig.build.json
./node_modules/.bin/prisma migrate deploy >"$tmp/migrations.log" 2>&1 || { cat "$tmp/migrations.log" >&2; exit 1; }
# Reader credentials and ACL exist only in this freshly owned cluster.
# Do not grant the internal CHECK-origin helper, protected root DML or DDL.
reader_password=$(node -e 'process.stdout.write(require("node:crypto").randomBytes(24).toString("hex"))')
"$pgbin/psql" -Xq -v ON_ERROR_STOP=1 -d "$database" <<SQL
CREATE ROLE xp_fixture_reader LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '$reader_password';
GRANT CONNECT ON DATABASE "$database" TO xp_fixture_reader;
GRANT USAGE ON SCHEMA public TO xp_fixture_reader;
GRANT SELECT ON public.companies, public.users, public.user_sessions, public.roles, public.user_roles, public.role_permissions, public.permissions, public.employees, public.projects, public.project_members, public.purchase_orders, public.purchase_order_lines, public.purchase_request_lines, public.purchase_requests, public.rfqs, public.supplier_quotations, public.approval_instances, public.goods_receipts, public.goods_receipt_items TO xp_fixture_reader;
GRANT EXECUTE ON FUNCTION public.xp_authority_epoch_shared(uuid) TO xp_fixture_reader;
SQL
export XP_TEST_READER_DATABASE_URL="postgresql://xp_fixture_reader:$reader_password@127.0.0.1:$port/$database?schema=public"
unset reader_password
node --test dist/inventory/xp-disposable-positive.integration.spec.js || { tail -n 30 "$tmp/service.log" >&2; exit 1; }
node --test dist/inventory/receiving.integration.spec.js || { tail -n 30 "$tmp/service.log" >&2; exit 1; }
