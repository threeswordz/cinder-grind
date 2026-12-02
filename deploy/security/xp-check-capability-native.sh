#!/usr/bin/env bash
# New private-verifier delta only: never use a retained database or existing URL.
set -euo pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd)
cd "$repo"
podman info >/dev/null
tmp=$(mktemp -d "${TMPDIR:-/tmp}/erp-xp-capability.XXXXXX")
container_id=
cleanup() {
  if [[ $container_id =~ ^[0-9a-f]{64}$ ]]; then
    podman rm -fv "$container_id" >/dev/null 2>&1 || true
  fi
  rm -rf -- "$tmp"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
unset PGSERVICE PGSERVICEFILE PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER PGPASSWORD PGOPTIONS DATABASE_URL DIRECT_URL XP_MIGRATION_DATABASE_URL
identity=$(node -e 'process.stdout.write(require("node:crypto").randomBytes(16).toString("hex"))')
database=xp_capability_$identity
password=$(node -e 'process.stdout.write(require("node:crypto").randomBytes(24).toString("hex"))')
container_id=$(podman run -d --pull=never --name "erp-xp-capability-$identity" --label "erp.xp.capability=$identity" \
  --network bridge -p 127.0.0.1::5432 --env "POSTGRES_PASSWORD=$password" --env "POSTGRES_DB=$database" \
  docker.io/library/postgres:17.11-alpine)
[[ $container_id =~ ^[0-9a-f]{64}$ ]]
[[ $(podman inspect --format '{{index .Config.Labels "erp.xp.capability"}}' "$container_id") == "$identity" ]]
[[ $(podman exec "$container_id" postgres --version) == "postgres (PostgreSQL) 17.11"* ]]
ready=false
for _ in {1..120}; do
  if podman exec "$container_id" pg_isready -q -h 127.0.0.1 -U postgres -d "$database"; then ready=true; break; fi
  sleep 1
done
[[ $ready == true ]]
published=$(podman port "$container_id" 5432/tcp)
[[ $published =~ ^127\.0\.0\.1:([0-9]+)$ ]]
port=${BASH_REMATCH[1]}
podman exec -i "$container_id" psql -Xq -v ON_ERROR_STOP=1 -U postgres -d "$database" \
  -c "ALTER DATABASE \"$database\" SET xp_fixture.identity = '$identity'"
export DATABASE_URL="postgresql://postgres:$password@127.0.0.1:$port/$database?schema=public"
export NODE_ENV=test XP_CAP_CONTAINER="$container_id" XP_CAP_DATABASE="$database" XP_CAP_IDENTITY="$identity" XP_CAP_PORT="$port"
unset password
cd "$repo/apps/api"
./node_modules/.bin/prisma generate
./node_modules/.bin/prisma migrate deploy >"$tmp/migrate.log" 2>&1 || { cat "$tmp/migrate.log" >&2; exit 1; }
./node_modules/.bin/tsc -p tsconfig.build.json
node --test dist/authorization/xp-runtime-role-preflight.spec.js
cd "$repo"
node deploy/security/xp-check-capability-native.mjs
