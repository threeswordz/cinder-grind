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

# The index and marker may be served correctly while a stale or incomplete
# asset directory makes the application unusable. Enumerate the prepared
# Vite bundle locally before any request; never follow links or accept paths
# supplied by a remote response. A synthetic test fixture is not a build.
asset_list="$scratch/assets.list"
node - "$web_dist" > "$asset_list" <<'NODE'
const fs = require('node:fs');
const path = require('node:path');
const dist = path.resolve(process.argv[2]);
const files = [];
let totalBytes = 0, visited = 0;
const fail = () => { throw Error('PREPARED_WEB_ASSETS_INVALID'); };
function walk(relative) {
  const directory = path.join(dist, relative);
  if (!fs.lstatSync(directory).isDirectory()) fail();
  for (const name of fs.readdirSync(directory).sort()) {
    if (++visited > 1024 || relative.split('/').length > 16) fail();
    // Vite's hashed filenames use safe path components. Restrict each
    // component so it cannot introduce escaping, query or fragment syntax.
    if (!/^[A-Za-z0-9._-]+$/.test(name) || name === '.' || name === '..') fail();
    const child = relative + '/' + name;
    const stat = fs.lstatSync(path.join(dist, child));
    if (stat.isDirectory()) walk(child);
    else {
      if (!stat.isFile() || !Number.isSafeInteger(stat.size) || stat.size < 0) fail();
      files.push({ child, size: stat.size });
      totalBytes += stat.size;
      // Keep a no-write smoke bounded. Fail visibly rather than silently
      // truncating the census or downloading unbounded bytes.
      if (files.length > 512 || totalBytes > 256 * 1024 * 1024) fail();
    }
  }
}
try {
  if (!fs.lstatSync(dist).isDirectory() ||
      !fs.lstatSync(path.join(dist, 'index.html')).isFile() ||
      !fs.lstatSync(path.join(dist, 'release.json')).isFile()) fail();
  walk('assets');
  const index = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
  const entry = [...index.matchAll(/<script\b[^>]*>/gi)].some(([tag]) => {
    const src = /(?:^|\s)src\s*=\s*(['"])(\/assets\/[A-Za-z0-9._/-]+)\1/i.exec(tag)?.[2];
    return src && /\.m?js$/.test(src) && files.some(f => '/' + f.child === src);
  });
  if (!entry) fail();
  files.sort((a, b) => a.child < b.child ? -1 : a.child > b.child ? 1 : 0);
  for (const { child, size } of files) {
    // NUL-delimited values preserve exact names without shell evaluation.
    process.stdout.write(child + '\0' + Math.max(1, size) + '\0');
  }
} catch {
  process.stderr.write('Prepared web asset inventory is missing, unsafe or outside smoke bounds.\n');
  process.exitCode = 1;
}
NODE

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

# Verify all built bundle bytes, including lazy chunks and styles, through
# HTTPS GET only. Exact local size bounds each response; cmp rejects a stale
# equal-sized response as well. The server must not redirect this request.
asset_body="$scratch/asset"
asset_count=0
while IFS= read -r -d '' asset_path && IFS= read -r -d '' asset_limit; do
  asset_status="$(smoke_get "$asset_limit" "$asset_body" "$web_base/$asset_path")"
  if [[ ! "$asset_status" =~ ^2[0-9][0-9]$ ]] || ! cmp -s "$asset_body" "$web_dist/$asset_path"; then
    echo "Served web asset does not match the prepared release bundle." >&2
    exit 1
  fi
  asset_count=$((asset_count + 1))
done < "$asset_list"
[[ "$asset_count" -gt 0 ]]
echo "Verified $asset_count prepared web bundle assets over HTTPS."

echo "Production transport/process smoke checks passed."
echo "API reported the expected compiled release identity; served web index, marker and bundle assets match the prepared checkout."
