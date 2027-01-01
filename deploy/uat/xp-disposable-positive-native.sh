#!/usr/bin/env bash
# Owns the cluster and storage for this test. Existing database URLs are ignored.
set -euo pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd)
mode=${1:-native}
signed_only=false
isolated_worker=false
restricted_runtime=false
procurement_only=false
unset XP_TEST_SIGNED_CHECK_ONLY XP_TEST_WRITER_DATABASE_URL XP_CHECK_KEY_FILE XP_CHECK_BAD_KEY_FILE XP_CHECK_KEY_ID XP_CHECK_TARGET_ID
unset XP_TEST_ISOLATED_CHECK_WORKER
unset XP_TEST_RUNTIME_DATABASE_URL XP_TEST_RESTRICTED_PROCUREMENT_ONLY
if [[ $mode == --signed-check ]]; then
  mode=--podman
  signed_only=true
  unset XP_BROWSER_BIN
elif [[ $mode == --isolated-worker-native || $mode == --restricted-runtime-native || $mode == --restricted-procurement-delta ]]; then
  if [[ $mode == --restricted-runtime-native || $mode == --restricted-procurement-delta ]]; then restricted_runtime=true; fi
  if [[ $mode == --restricted-procurement-delta ]]; then procurement_only=true; fi
  mode=native
  signed_only=true
  isolated_worker=true
  unset XP_BROWSER_BIN
fi
if [[ $# -gt 1 || ( $mode != native && $mode != --podman ) ]]; then
  echo "Usage: $0 [--podman|--signed-check|--isolated-worker-native|--restricted-runtime-native|--restricted-procurement-delta]" >&2; exit 2
fi
unset XP_TEST_PODMAN_SERVER_ADDR
if [[ $mode == native ]]; then
  if [[ $procurement_only == true ]]; then
    pgbin=$(node "$repo/deploy/uat/xp-native-pg-preflight.mjs")
  else
    pgbin=${XP_PG_BIN:-$(pg_config --bindir)}
    if [[ $("$pgbin/postgres" --version) != "postgres (PostgreSQL) 17.11"* ]]; then
      echo "PostgreSQL 17.11 is required for the XP fixture" >&2; exit 1
    fi
  fi
else
  if [[ $signed_only != true ]]; then
    test -x "${XP_BROWSER_BIN:-}" || { echo "Set XP_BROWSER_BIN to a local Chromium executable" >&2; exit 1; }
  fi
fi
tmp=$(mktemp -d "${TMPDIR:-/tmp}/erp-xp-positive.XXXXXX")
# macOS TMPDIR can traverse /var -> /private/var; pin the physical path.
tmp=$(cd "$tmp" && pwd -P)
container_id=
server_pid=
cleanup() {
  if [[ $container_id =~ ^[0-9a-f]{64}$ ]]; then
    podman rm -fv "$container_id" >/dev/null 2>&1 || true
  fi
  if [[ -n ${server_pid:-} ]]; then
    kill "$server_pid" 2>/dev/null || true
    wait "$server_pid" 2>/dev/null || true
  fi
  rm -rf -- "$tmp"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# In the signed Podman path, every child tool's scratch/cache directory is
# inside the launcher-owned directory. Its existing EXIT cleanup removes
# the whole owned tree, not arbitrary paths or other fixtures.
if [[ $mode == --podman && $signed_only == true ]]; then
  mkdir -m 700 "$tmp/tool-temp"
  export TMPDIR="$tmp/tool-temp"
fi
if [[ $mode == --podman ]]; then podman info >/dev/null; fi

unset PGSERVICE PGSERVICEFILE PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER PGPASSWORD PGOPTIONS
identity=$(node -e 'process.stdout.write(require("node:crypto").randomBytes(16).toString("hex"))')
database=receiving_$identity
password=$(node -e 'process.stdout.write(require("node:crypto").randomBytes(24).toString("hex"))')
if [[ $mode == --podman ]]; then
  # No existing DB, bind mount, external URL, named volume or published non-loopback port.
  # Capture only the newly created container's ID; cleanup never targets a name.
  container_id=$(podman run -d --pull=never \
    --name "erp-xp-$identity" --label "erp.xp.fixture=$identity" \
    --network bridge -p 127.0.0.1::5432 \
    --env "POSTGRES_PASSWORD=$password" --env "POSTGRES_DB=$database" \
    docker.io/library/postgres:17.11-alpine)
  [[ $container_id =~ ^[0-9a-f]{64}$ ]]
  [[ $(podman inspect --format '{{index .Config.Labels "erp.xp.fixture"}}' "$container_id") == "$identity" ]]
  [[ $(podman exec "$container_id" postgres --version) == "postgres (PostgreSQL) 17.11"* ]]
  ready=false
  for _ in {1..120}; do
    if podman exec "$container_id" pg_isready -q -h 127.0.0.1 -U postgres -d "$database"; then ready=true; break; fi
    sleep 1
  done
  [[ $ready == true ]] || { podman logs "$container_id" >&2; exit 1; }
  published=$(podman port "$container_id" 5432/tcp)
  [[ $published =~ ^127\.0\.0\.1:([0-9]+)$ ]]
  port=${BASH_REMATCH[1]}
  address=$(podman inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$container_id")
  node -e 'if(require("node:net").isIP(process.argv[1])!==4||process.argv[1]==="0.0.0.0")process.exit(1)' "$address"
  export XP_TEST_PODMAN_SERVER_ADDR="$address"
  fixture_psql() {
    podman exec -i "$container_id" psql -Xq -v ON_ERROR_STOP=1 -U postgres -d "$database" "$@"
  }
  fixture_logs() { podman logs --tail 30 "$container_id" >&2; }
else
  port=$(node -e 'const s=require("node:net").createServer();s.listen(0,"127.0.0.1",()=>{process.stdout.write(String(s.address().port));s.close()})')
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
  fixture_psql() { "$pgbin/psql" -Xq -v ON_ERROR_STOP=1 -d "$database" "$@"; }
  fixture_logs() { tail -n 30 "$tmp/service.log" >&2; }
fi
fixture_psql -c "ALTER DATABASE \"$database\" SET xp_fixture.identity = '$identity'"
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
fixture_psql <<SQL
CREATE ROLE xp_fixture_reader LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '$reader_password';
GRANT CONNECT ON DATABASE "$database" TO xp_fixture_reader;
GRANT USAGE ON SCHEMA public TO xp_fixture_reader;
GRANT SELECT ON public.companies, public.users, public.user_sessions, public.roles, public.user_roles, public.role_permissions, public.permissions, public.employees, public.projects, public.project_members, public.purchase_orders, public.purchase_order_lines, public.purchase_request_lines, public.purchase_requests, public.rfqs, public.supplier_quotations, public.approval_instances, public.goods_receipts, public.goods_receipt_items TO xp_fixture_reader;
GRANT EXECUTE ON FUNCTION public.xp_authority_epoch_shared(uuid),public.xp_session_effective_expiry(uuid,uuid,uuid) TO xp_fixture_reader;
SQL
export XP_TEST_READER_DATABASE_URL="postgresql://xp_fixture_reader:$reader_password@127.0.0.1:$port/$database?schema=public"
unset reader_password
if [[ $signed_only == true ]]; then
  # Dedicated login, private key files, and grants exist only in the new fixture.
  writer_password=$(node -e 'process.stdout.write(require("node:crypto").randomBytes(24).toString("hex"))')
  mkdir -m 700 "$tmp/signer" "$tmp/documents"
  export XP_CHECK_KEY_FILE="$tmp/signer/key" XP_CHECK_BAD_KEY_FILE="$tmp/signer/wrong-key"
  node -e 'const fs=require("node:fs"),crypto=require("node:crypto");for(const name of ["XP_CHECK_KEY_FILE","XP_CHECK_BAD_KEY_FILE"])fs.writeFileSync(process.env[name],crypto.randomBytes(32),{flag:"wx",mode:0o600})'
  export XP_CHECK_KEY_ID=$(node -e 'process.stdout.write(require("node:crypto").randomUUID())')
  export XP_CHECK_TARGET_ID=$(node -e 'process.stdout.write(require("node:crypto").randomUUID())')
  key_hex=$(node -e 'process.stdout.write(require("node:fs").readFileSync(process.env.XP_CHECK_KEY_FILE).toString("hex"))')
  fixture_psql <<SQL
CREATE ROLE xp_fixture_check_writer LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '$writer_password';
GRANT CONNECT ON DATABASE "$database" TO xp_fixture_check_writer;
GRANT USAGE ON SCHEMA public,xp_check_private TO xp_fixture_check_writer;
GRANT SELECT ON public.companies,public.users,public.user_sessions,public.roles,public.user_roles,public.role_permissions,public.permissions,public.employees,public.projects,public.project_members,public.purchase_orders,public.purchase_order_lines,public.approval_instances,public.approval_actions,public.purchase_request_lines,public.purchase_requests,public.rfqs,public.rfq_lines,public.supplier_quotations,public.supplier_quotation_lines,public.quotation_awards,public.materials,public.units_of_measure,public.suppliers,public.warehouses,public.receiving_project_policies,public.receiving_deliveries,public.receiving_delivery_lines,public.receiving_delivery_events,public.receiving_delivery_evidence,public.receiving_operations,public.documents,public.document_links,public.goods_receipts,public.goods_receipt_items,public.xp_delivery_roots,public.xp_delivery_root_lines,public.xp_root_document_owners,public.xp_delivery_root_evidence,public.xp_root_checks,public.xp_child_verified_bindings,public.xp_receiving_check_origins,public.xp_receiving_check_invalidations,public.audit_logs TO xp_fixture_check_writer;
-- Row-lock access requires one UPDATE column on locked PO/document rows.
GRANT UPDATE(updated_at) ON public.purchase_orders,public.documents TO xp_fixture_check_writer;
GRANT UPDATE(status,version) ON public.xp_delivery_roots TO xp_fixture_check_writer;
GRANT UPDATE(status,version,checked_by_user_id,checked_at,check_note,updated_at) ON public.receiving_deliveries TO xp_fixture_check_writer;
GRANT INSERT ON public.xp_root_checks,public.xp_child_verified_bindings,public.receiving_delivery_events,public.audit_logs TO xp_fixture_check_writer;
GRANT EXECUTE ON FUNCTION public.xp_authority_epoch_shared(uuid),public.xp_session_effective_expiry(uuid,uuid,uuid),xp_check_private.record_signed(uuid,uuid,uuid,uuid,uuid,text[],text[],uuid[],uuid,bigint,bigint,text) TO xp_fixture_check_writer;
INSERT INTO xp_check_private.signing_keys(key_id,target_id,writer_role,key_bytes,active) VALUES ('$XP_CHECK_KEY_ID','$XP_CHECK_TARGET_ID','xp_fixture_check_writer',decode('$key_hex','hex'),true);
SQL
  export XP_TEST_WRITER_DATABASE_URL="postgresql://xp_fixture_check_writer:$writer_password@127.0.0.1:$port/$database?schema=public"
  unset writer_password key_hex
  export XP_TEST_SIGNED_CHECK_ONLY=YES
  if [[ $isolated_worker == true ]]; then
    mkdir -m 700 "$tmp/worker-credentials" "$tmp/worker-key" "$tmp/worker-bad-key"
    printf '%s\n' "$XP_TEST_WRITER_DATABASE_URL" > "$tmp/worker-credentials/database-url"
    chmod 600 "$tmp/worker-credentials/database-url"
    printf '%s\n' "construction-erp-production-storage-v1:xp-fixture" > "$tmp/documents/.construction-erp-storage-ready"
    mv "$XP_CHECK_KEY_FILE" "$tmp/worker-key/$XP_CHECK_KEY_ID.key"
    mv "$XP_CHECK_BAD_KEY_FILE" "$tmp/worker-bad-key/$XP_CHECK_KEY_ID.key"
    export XP_TEST_ISOLATED_CHECK_WORKER="$tmp"
    if [[ $restricted_runtime == true ]]; then
      runtime_password=$(node -p 'require("node:crypto").randomBytes(24).toString("hex")')
      {
        printf "CREATE ROLE xp_fixture_runtime LOGIN NOINHERIT PASSWORD '%s';\n" "$runtime_password"
        cat "$repo/deploy/uat/xp-restricted-runtime-fixture.sql"
        if [[ $procurement_only == true ]]; then
          # Extra append-only PUR07 access in the newly owned fixture only.
          printf "%s\n" "GRANT SELECT, INSERT ON public.xp_po_dispatch_events, public.xp_po_dispatch_attachments TO xp_fixture_runtime;"
        fi
      } | fixture_psql
      export XP_TEST_RUNTIME_DATABASE_URL="postgresql://xp_fixture_runtime:$runtime_password@127.0.0.1:$port/$database?schema=public"
      unset runtime_password
    fi
    if [[ $procurement_only == true ]]; then export XP_TEST_RESTRICTED_PROCUREMENT_ONLY=YES; fi
    node --test dist/inventory/xp-disposable-positive.integration.spec.js
    if [[ $procurement_only == true ]]; then
      echo XP_RESTRICTED_PROCUREMENT_DELTA_PASS
    elif [[ $restricted_runtime == true ]]; then
      echo XP_RESTRICTED_RUNTIME_NATIVE_PASS
    else
      echo XP_ISOLATED_CHECK_WORKER_NATIVE_PASS
    fi
  else
    node --test --test-reporter=tap dist/authorization/xp-authority-transaction.spec.js dist/authorization/xp-root-binding.spec.js
    node --test --test-reporter=tap dist/inventory/xp-disposable-positive.integration.spec.js
    echo XP_SIGNED_CHECK_DELTA_CONSOLIDATED_PASS
  fi
else
  node --test dist/inventory/xp-disposable-positive.integration.spec.js || { fixture_logs; exit 1; }
  node --test dist/inventory/receiving.integration.spec.js || { fixture_logs; exit 1; }
fi
