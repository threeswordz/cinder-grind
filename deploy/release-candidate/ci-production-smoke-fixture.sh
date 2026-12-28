#!/usr/bin/env bash
# CI-only transport fixture. No real server, credentials, deployment or build claim.
set -euo pipefail
umask 077
root="$(git rev-parse --show-toplevel)"
commit="$(git -C "$root" rev-parse HEAD)"
[[ "${RELEASE_COMMIT:-}" == "$commit" ]]
tree="$(git -C "$root" rev-parse 'HEAD^{tree}')"
scratch="$(mktemp -d)"
checkout="$scratch/checkout"
owned=false
cleanup() {
  if [[ "$owned" == true ]]; then
    git -C "$root" worktree remove --force "$checkout"
  fi
  rm -rf -- "$scratch"
}
trap cleanup EXIT
git -C "$root" worktree add --detach "$checkout" "$commit"
owned=true
cd "$checkout"
envfile="$scratch/production-smoke.env"
cp deploy/production/.env.example "$envfile"
sed -i "s/^RELEASE_COMMIT=.*/RELEASE_COMMIT=$commit/" "$envfile"
sed -i 's/^RECOVERY_POINT_VERIFIED=.*/RECOVERY_POINT_VERIFIED=YES/' "$envfile"
sed -i 's/^RECOVERY_POINT_REFERENCE=.*/RECOVERY_POINT_REFERENCE=ci-verified-fresh-empty-state/' "$envfile"
mkdir "$scratch/bin"
cat > "$scratch/bin/curl" <<'MOCK_CURL'
#!/usr/bin/env bash
set -euo pipefail
output_file=""
url=""
while [[ "$#" -gt 0 ]]; do
  case "$1" in
    --output) output_file="$2"; shift 2 ;;
    --write-out|--proto|--connect-timeout|--max-time|--max-filesize) shift 2 ;;
    --disable|--silent|--show-error) shift ;;
    https://*) [[ -z "$url" ]]; url="$1"; shift ;;
    *) exit 2 ;;
  esac
done
[[ -n "$output_file" && -n "$url" ]]
printf '%s\n' "$url" >> "$MOCK_CURL_LOG"
mode="${MOCK_SMOKE_MODE:-ok}"
if [[ "$mode" == redirect ]]; then
  printf '%s' redirect > "$output_file"
  printf '302'
  exit 0
fi
case "$url" in
  https://erp.example.com/api/v1/health)
    if [[ "$mode" == bad-health ]]; then
      printf '%s' '{"status":"degraded","database":"ok","documentStorage":"ok"}' > "$output_file"
    elif [[ "$mode" == bad-storage ]]; then
      printf '%s' '{"status":"ok","database":"ok","documentStorage":"degraded"}' > "$output_file"
    elif [[ "$mode" == bad-api-release ]]; then
      printf '%s' '{"status":"ok","database":"ok","documentStorage":"ok","release":{"commit":"wrong","tree":"wrong"}}' > "$output_file"
    else
      printf '{"status":"ok","database":"ok","documentStorage":"ok","release":{"commit":"%s","tree":"%s"}}' "$MOCK_COMMIT" "$MOCK_TREE" > "$output_file"
    fi ;;
  https://erp.example.com/)
    if [[ "$mode" == bad-web ]]; then
      printf '%s' '<!doctype html><title>Default Server</title><div>Welcome</div>' > "$output_file"
    else
      cat "$MOCK_WEB_DIST/index.html" > "$output_file"
    fi ;;
  https://erp.example.com/release.json)
    if [[ "$mode" == bad-web-release ]]; then
      printf '%s\n' '{"commit":"wrong","tree":"wrong"}' > "$output_file"
    else
      cat "$MOCK_WEB_DIST/release.json" > "$output_file"
    fi ;;
  https://erp.example.com/assets/index-A.js|https://erp.example.com/assets/index-B.css|https://erp.example.com/assets/lazy/chunk-C.js)
    if [[ "$mode" == bad-asset && "$url" == */chunk-C.js ]]; then
      printf '%s' 'stale' > "$output_file"
    else
      cat "$MOCK_WEB_DIST/${url#https://erp.example.com/}" > "$output_file"
    fi ;;
  *) exit 2 ;;
esac
printf '200'
MOCK_CURL
chmod +x "$scratch/bin/curl"
export MOCK_COMMIT="$commit" MOCK_TREE="$tree"
export MOCK_WEB_DIST="$checkout/apps/web/dist"
export MOCK_CURL_LOG="$scratch/urls"
export PATH="$scratch/bin:$PATH"
smoke() { PRODUCTION_ENV_FILE="$1" MOCK_SMOKE_MODE="${2:-ok}" bash deploy/production/smoke.sh; }
deny() {
  local mode="$1" diagnostic="$2"
  if smoke "$envfile" "$mode" > "$scratch/denial" 2>&1; then
    echo "Production smoke fixture unexpectedly passed: $mode" >&2
    exit 1
  fi
  grep -Fq "$diagnostic" "$scratch/denial" || { cat "$scratch/denial" >&2; exit 1; }
}
: > "$MOCK_CURL_LOG"
deny ok 'Prepared web release identity is missing or does not match the approved checkout.'
[[ ! -s "$MOCK_CURL_LOG" ]]
mkdir -p "$MOCK_WEB_DIST"
[[ ! -e "$MOCK_WEB_DIST/index.html" && ! -e "$MOCK_WEB_DIST/release.json" ]]
# Deliberately synthetic index, not an actual prepared production build.
printf '%s' '<!doctype html><title>Construction ERP</title><div id="root"></div><script type="module" src="/assets/index-A.js"></script><link rel="stylesheet" href="/assets/index-B.css">' > "$MOCK_WEB_DIST/index.html"
mkdir -p "$MOCK_WEB_DIST/assets/lazy"
printf '%s' 'import("./lazy/chunk-C.js");' > "$MOCK_WEB_DIST/assets/index-A.js"
printf '%s' 'body{color:#222}' > "$MOCK_WEB_DIST/assets/index-B.css"
printf '%s' 'export const loaded=true;' > "$MOCK_WEB_DIST/assets/lazy/chunk-C.js"
bash deploy/production/write-web-release.sh "$MOCK_WEB_DIST" "$commit" "$tree"
smoke "$envfile"
absolute="$scratch/production-absolute-api.env"
cp "$envfile" "$absolute"
sed -i 's|^VITE_API_BASE_URL=.*|VITE_API_BASE_URL=https://erp.example.com/api/v1|' "$absolute"
: > "$MOCK_CURL_LOG"
smoke "$absolute"
printf '%s\n' 'https://erp.example.com/api/v1/health' 'https://erp.example.com/' 'https://erp.example.com/release.json' 'https://erp.example.com/assets/index-A.js' 'https://erp.example.com/assets/index-B.css' 'https://erp.example.com/assets/lazy/chunk-C.js' > "$scratch/expected-urls"
cmp "$scratch/expected-urls" "$MOCK_CURL_LOG"
deny redirect 'Health endpoint returned unexpected HTTP status: 302'
deny bad-health 'Health endpoint did not report status=ok, database=ok and documentStorage=ok.'
deny bad-storage 'Health endpoint did not report status=ok, database=ok and documentStorage=ok.'
deny bad-api-release 'Running API release identity is missing or does not match the approved checkout.'
deny bad-web 'Web root does not match the prepared release index.'
deny bad-web-release 'Served web release identity does not match the approved checkout.'
deny bad-asset 'Served web asset does not match the prepared release bundle.'
echo CI_PRODUCTION_SMOKE_FIXTURE_PASS
