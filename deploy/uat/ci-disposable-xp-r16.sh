#!/usr/bin/env bash
# XP prerequisite recovery only. Never substitutes an owner DB or systemd signer.
set -euo pipefail
umask 077
cd "$(git rev-parse --show-toplevel)"
die() { printf '%s\n' "$1" >&2; exit 1; }
[[ $# == 2 && "$1" == ../candidate && ( "$2" == prepare || "$2" == run ) ]] || die ERP_R16_XP_ARGUMENT_HOLD
node deploy/uat/ci-disposable-admission-r16.mjs verify "$1"
mode="$2"
cd "$1"
image=docker.io/library/postgres:17.11-alpine
command -v podman >/dev/null || die ERP_R16_XP_PODMAN_BINARY_HOLD
# The unchanged launcher calls podman without flags; require that default CLI
# resolves to the same local engine, rather than silently using a remote one.
local_engine="$(podman --remote=false info --format '{{.Host.Hostname}}|{{.Store.GraphRoot}}' 2>/dev/null)" || die ERP_R16_XP_PODMAN_ENGINE_HOLD
default_engine="$(podman info --format '{{.Host.Hostname}}|{{.Store.GraphRoot}}' 2>/dev/null)" || die ERP_R16_XP_PODMAN_ENGINE_HOLD
[[ "$local_engine" == "$(hostname)"'|'/* && "$local_engine" == "$default_engine" ]] || die ERP_R16_XP_PODMAN_LOCALITY_HOLD
before="$(podman --remote=false ps -aq --filter label=erp.xp.fixture 2>/dev/null)" || die ERP_R16_XP_PODMAN_CENSUS_HOLD
[[ -z "$before" ]] || die ERP_R16_XP_EXISTING_FIXTURE_HOLD
rc=0
podman --remote=false image exists "$image" >/dev/null 2>&1 || rc=$?
case "$rc" in
  0) ;;
  1) [[ "$mode" == prepare ]] || die ERP_R16_XP_IMAGE_MISSING_HOLD
     podman --remote=false pull --quiet "$image" >/dev/null 2>&1 || die ERP_R16_XP_IMAGE_PULL_HOLD ;;
  *) die ERP_R16_XP_IMAGE_LOOKUP_HOLD ;;
esac
podman --remote=false image exists "$image" >/dev/null 2>&1 && podman image exists "$image" >/dev/null 2>&1 || die ERP_R16_XP_IMAGE_MISSING_HOLD
image_id="$(podman --remote=false image inspect --format '{{.Id}}' "$image" 2>/dev/null)" || die ERP_R16_XP_IMAGE_INSPECT_HOLD
[[ "$image_id" =~ ^(sha256:)?[0-9a-f]{64}$ ]] || die ERP_R16_XP_IMAGE_INSPECT_HOLD
printf 'ERP_R16_XP_IMAGE_READY=%s; postgresVersionVerified=false\n' "$image_id"
[[ "$mode" == run ]] || exit 0
# Keep all raw fixture output private; the existing launcher validates actual
# server version, bridge address, restricted CHECK role and private keys.
tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
mkdir -m 700 "$tmp/fixture"
rc=0
TMPDIR="$tmp/fixture" bash deploy/uat/xp-disposable-positive-native.sh --signed-check >"$tmp/xp.log" 2>&1 || rc=$?
after="$(podman --remote=false ps -aq --filter label=erp.xp.fixture 2>/dev/null)" || die ERP_R16_XP_PODMAN_CENSUS_HOLD
# Report only fixed classifications/counts, never paths, IDs, credentials or raw logs.
# The actual cleanup acceptance rule remains unchanged.
residual="$(find "$tmp/fixture" -mindepth 1 -print -quit)" || die ERP_R16_XP_TEMP_CENSUS_HOLD
containers=0
files=0
fixture_dirs=0
[[ -z "$after" ]] || containers=1
[[ -z "$residual" ]] || files=1
if [[ "$files" == 1 ]]; then
  fixture_dirs="$(find "$tmp/fixture" -mindepth 1 -maxdepth 1 -type d -name 'erp-xp-positive.*' -printf '.' | wc -c | tr -d ' ')" || die ERP_R16_XP_TEMP_CENSUS_HOLD
fi
printf 'ERP_R16_XP_DIAGNOSTIC launcherExit=%d containerResidue=%d tempResidue=%d fixtureDirectories=%d\n' "$rc" "$containers" "$files" "$fixture_dirs"
# No raw test output; count only known stage/error patterns.
awk '
 /^# pass [0-9]+$/ {p++; pass+=$3}
 /^# fail [0-9]+$/ {f++; fail+=$3}
 /^# skipped [0-9]+$/ {s++; skip+=$3}
 /error TS[0-9]+:/ {ts++}
 /Error: P[0-9][0-9][0-9][0-9]/ {prisma++}
 END {printf "ERP_R16_XP_DIAGNOSTIC passSummaries=%d passed=%d failSummaries=%d failed=%d skipSummaries=%d skipped=%d typescriptErrors=%d prismaErrors=%d\n",p,pass,f,fail,s,skip,ts,prisma}
' "$tmp/xp.log"
# Only allowlisted codes/names from Prisma output, never raw error text or values.
awk '/Error: P[0-9][0-9][0-9][0-9]/ {if(match($0,/P[0-9][0-9][0-9][0-9]/))print "ERP_R16_XP_PRISMA_CODE=" substr($0,RSTART,RLENGTH)} /Migration name: [0-9][0-9]/ {if(match($0,/[0-9]{14}_[a-zA-Z0-9_]+/))print "ERP_R16_XP_MIGRATION_NAME=" substr($0,RSTART,RLENGTH)} /Database error code: [0-9A-Z]+/ {if(match($0,/Database error code: [0-9A-Z]{5}/))print "ERP_R16_XP_SQLSTATE=" substr($0,RSTART+21,5)}' "$tmp/xp.log"
[[ "$containers" == 0 && "$files" == 0 ]] || die ERP_R16_XP_CLEANUP_HOLD
[[ "$rc" == 0 ]] || die ERP_R16_XP_EXECUTION_HOLD
markers=(XP_ROOT_FRESH_CAPTURE_READBACK_NATIVE_PASS XP_ROOT_RETURN_READBACK_NATIVE_PASS XP_SIGNED_CHECK_RESTRICTED_NATIVE_PASS XP_SIGNED_CHECK_DELTA_CONSOLIDATED_PASS)
for marker in "${markers[@]}"; do grep -Eq "^(# )?$marker$" "$tmp/xp.log" || die ERP_R16_XP_FIXTURE_MARKER_HOLD; done
awk '/^# pass / {p++; if ($3<1) bad=1} /^# fail / {f++; if ($3!=0) bad=1} /^# cancelled / {c++; if ($3!=0) bad=1} /^# skipped / {s++; if ($3!=0) bad=1} /^# todo / {t++; if ($3!=0) bad=1} END {exit !(p==2&&f==2&&c==2&&s==2&&t==2&&!bad)}' "$tmp/xp.log" || die ERP_R16_XP_RECEIPT_HOLD
rm -rf -- "$tmp"
trap - EXIT
cd ../transport
node deploy/uat/ci-disposable-admission-r16.mjs verify ../candidate
printf '%s\n' "${markers[@]}"
printf 'ERP_R16_XP_SIGNED_CHECK_PASS; cleanup=owned; restrictedApiRuntimeVerified=false; systemdSignerVerified=false; fullSuiteExecuted=false; releaseAdmission=false\n'
