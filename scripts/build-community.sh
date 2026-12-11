#!/usr/bin/env bash
# Internal working copies may contain private assets. A public release is always
# built in a new source export. A contributor's public checkout needs no exporter.
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
mode="${1:-}"; shift || true
case "$mode" in desktop|daemon) ;; *) echo 'Expected desktop or daemon' >&2; exit 2 ;; esac
if [[ -f "$root/scripts/export-community.py" ]]; then
  mkdir -p "$root/.cache"
  stage="$(mktemp -d "$root/.cache/community-build.XXXXXX")"
  python3 "$root/scripts/export-community.py" "$stage/source"
  echo "[community] Source and build results will remain in $stage/source"
  root="$stage/source"
  (cd "$root" && pnpm install --frozen-lockfile)
fi
cd "$root"
export ATEAM_DISTRIBUTION=community
if [[ "$mode" == desktop ]]; then exec ./scripts/package.sh "$@"; fi
(cd packages/silverhand-daemon && SILVERHAND_MINIFY=true pnpm run build && node pack-release.mjs)
