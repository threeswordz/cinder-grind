#!/usr/bin/env bash
set -euo pipefail

RECOVERY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
set_dir="${1:-}"
if [[ -z "$set_dir" ]]; then
  echo "Usage: $0 <recovery-set-dir>" >&2
  exit 1
fi

node "$RECOVERY_DIR/manifest.mjs" verify "$set_dir"
expected_count="$(node -e "const v=JSON.parse(require('fs').readFileSync(process.argv[1])).documentFileCount;if(!Number.isSafeInteger(v)||v<0)process.exit(1);process.stdout.write(String(v))" "$set_dir/manifest.json")"
bash "$RECOVERY_DIR/verify-documents-archive.sh" "$set_dir/documents.tar.gz" "$expected_count"

echo "Recovery set archive paths and file count verified."
