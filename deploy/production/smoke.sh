#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/common.sh"

web_base="${WEB_ORIGIN%/}"
if [[ "$VITE_API_BASE_URL" == "/api/v1" ]]; then
  api_base="$web_base/api/v1"
else
  api_base="${VITE_API_BASE_URL%/}"
fi

# Do not inherit ~/.curlrc (which can silently enable insecure TLS or redirects).
# Limit connect and total time per request; no retries or redirects.
smoke_get() {
  curl --disable --silent --show-error --proto '=https' --connect-timeout 5 --max-time 15 \
    --max-filesize "$1" --output "$2" --write-out '%{http_code}' "$3"
}

scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT
health_body="$scratch/health.json"
web_body="$scratch/index.html"
release_body="$scratch/release.json"
expected_release="$scratch/expected-release.json"

# Bind the expected identities to the exact approved checkout, not to the
# remote server's own declaration. Check the API and web separately.
release_tree="$(git rev-parse 'HEAD^{tree}')"
printf '{"commit":"%s","tree":"%s"}\n' "$RELEASE_COMMIT" "$release_tree" > "$expected_release"
web_dist="$REPO_ROOT/apps/web/dist"
if [[ ! -f "$web_dist/index.html" || ! -s "$web_dist/index.html" || ! -f "$web_dist/release.json" ]] ||
   ! cmp -s "$expected_release" "$web_dist/release.json"; then
  echo "Prepared web release identity is missing or does not match the approved checkout." >&2
  exit 1
fi

echo "Checking HTTPS health endpoint: $api_base/health"
health_status="$(smoke_get 65536 "$health_body" "$api_base/health")"
if [[ ! "$health_status" =~ ^2[0-9][0-9]$ ]]; then
  echo "Health endpoint returned unexpected HTTP status: $health_status"
  exit 1
fi
node - "$health_body" "$expected_release" <<'NODE'
const fs = require('node:fs');
const path = process.argv[2];
let payload;
try {
  payload = JSON.parse(fs.readFileSync(path, 'utf8'));
} catch {
  process.stderr.write('Health endpoint did not return valid JSON.\n');
  process.exit(1);
}
if (payload?.status !== 'ok' || payload?.database !== 'ok' || payload?.documentStorage !== 'ok') {
  process.stderr.write('Health endpoint did not report status=ok, database=ok and documentStorage=ok.\n');
  process.exit(1);
}
const expected = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
const release = payload.release;
if (!release || typeof release !== 'object' || Array.isArray(release) ||
    Object.keys(release).sort().join(',') !== 'commit,tree' ||
    release.commit !== expected.commit || release.tree !== expected.tree) {
  process.stderr.write('Running API release identity is missing or does not match the approved checkout.\n');
  process.exit(1);
}
NODE

echo "Checking HTTPS web root: $web_base/"
web_status="$(smoke_get 2097152 "$web_body" "$web_base/")"
if [[ ! "$web_status" =~ ^2[0-9][0-9]$ ]]; then
  echo "Web root returned unexpected HTTP status: $web_status"
  exit 1
fi
if ! cmp -s "$web_body" "$web_dist/index.html"; then
  echo "Web root does not match the prepared release index." >&2
  exit 1
fi
node - "$web_body" <<'NODE'
const fs = require('node:fs');
const html = fs.readFileSync(process.argv[2], 'utf8');
if (!/<title[^>]*>\s*Construction ERP\s*<\/title>/i.test(html) || !/id=["']root["']/i.test(html)) {
  process.stderr.write('Web root did not contain the expected Construction ERP application markers.\n');
  process.exit(1);
}
NODE

release_status="$(smoke_get 4096 "$release_body" "$web_base/release.json")"
if [[ ! "$release_status" =~ ^2[0-9][0-9]$ ]] || ! cmp -s "$release_body" "$expected_release"; then
  echo "Served web release identity does not match the approved checkout." >&2
  exit 1
fi

echo "Production transport/process smoke checks passed."
echo "API reported the expected compiled release identity; served web index and marker match the prepared checkout."
