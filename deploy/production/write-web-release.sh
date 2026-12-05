#!/usr/bin/env bash
set -euo pipefail
# Called only after a successful build in the inactive, approved checkout.
# This marker identifies the web release; it is not backend attestation.
[[ $# -eq 3 && "$2" =~ ^[0-9a-f]{40}$ && "$3" =~ ^[0-9a-f]{40}$ ]] || exit 1
dist="$1"
[[ -d "$dist" && ! -L "$dist" && -f "$dist/index.html" && ! -L "$dist/index.html" && -s "$dist/index.html" ]] || exit 1
marker_tmp="$(mktemp "$dist/.release-marker.XXXXXXXX")"
trap 'rm -f -- "$marker_tmp"' EXIT
printf '{"commit":"%s","tree":"%s"}\n' "$2" "$3" > "$marker_tmp"
# This contains only public release IDs and is served by the reverse proxy.
chmod 0644 "$marker_tmp"
# Do not overwrite a stale marker or follow a symlink. link creation is atomic.
node -e 'require("node:fs").linkSync(process.argv[1], process.argv[2])' "$marker_tmp" "$dist/release.json"
