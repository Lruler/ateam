#!/usr/bin/env bash
# One-shot release packager for Ateam (macOS-only).
#
# Builds only Desktop, CLI/daemon resources and the self-contained Rust sidecar.
# No TS server build or Electron SQLite ABI mutation is needed.
#
# Usage: ./scripts/package.sh [--dir] [--remote-only --server-url <origin>] [--allow-insecure-remote] [--minify|--no-minify]
#   --dir                    skip dmg creation, only produce the .app (faster iteration)
#   --remote-only            package a Desktop build without embedded backend/server code
#   --server-url             bake a default backend origin into the remote-only variant
#   --allow-insecure-remote  bake acceptance for non-loopback http:// remote URLs
#   --minify                 minify shipped JS bundles (default for release packages)
#   --no-minify              keep shipped JS readable (default with --dir)
#   --output-dir <name>      separate artifact directory under apps/desktop

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"


PACKAGE_ARGUMENTS=("$@")
DIR_ONLY=0
REMOTE_ONLY=0
ALLOW_INSECURE_REMOTE="${ATEAM_ALLOW_INSECURE_REMOTE:-0}"
SERVER_URL=""
OUTPUT_DIR=""

parse_minify_flag() {
  local raw="$1"
  case "$(printf '%s' "$raw" | tr '[:upper:]' '[:lower:]')" in
    1|true|yes|on) echo "true" ;;
    0|false|no|off) echo "false" ;;
    *)
      echo "[package] ATEAM_MINIFY must be true or false (got: $raw)" >&2
      exit 2
      ;;
  esac
}

MINIFY="${ATEAM_MINIFY:-}"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dir)
      DIR_ONLY=1
      shift
      ;;
    --remote-only)
      REMOTE_ONLY=1
      shift
      ;;
    --output-dir)
      if [[ $# -lt 2 || ! "$2" =~ ^[A-Za-z0-9][A-Za-z0-9_-]*$ ]]; then
        echo "[package] --output-dir requires a simple directory name" >&2
        exit 2
      fi
      OUTPUT_DIR="$2"
      shift 2
      ;;
    --allow-insecure-remote)
      ALLOW_INSECURE_REMOTE=1
      shift
      ;;
    --server-url)
      if [[ $# -lt 2 ]]; then
        echo "[package] --server-url requires a value" >&2
        exit 2
      fi
      SERVER_URL="$2"
      shift 2
      ;;
    --server-url=*)
      SERVER_URL="${1#--server-url=}"
      shift
      ;;
    --minify)
      MINIFY="true"
      shift
      ;;
    --no-minify)
      MINIFY="false"
      shift
      ;;
    -h|--help)
      echo "Usage: $0 [--dir] [--output-dir <name>] [--remote-only --server-url <origin>] [--allow-insecure-remote] [--minify|--no-minify]"
      exit 0
      ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done
if [[ -z "$MINIFY" ]]; then
  if [[ "$DIR_ONLY" == "1" ]]; then
    MINIFY="false"
  else
    MINIFY="true"
  fi
fi
MINIFY="$(parse_minify_flag "$MINIFY")"
if [[ "$ALLOW_INSECURE_REMOTE" != "1" ]]; then
  ALLOW_INSECURE_REMOTE=0
fi
if [[ "$REMOTE_ONLY" == "0" ]]; then
  if [[ -n "$SERVER_URL" ]]; then
    echo "[package] --server-url requires --remote-only" >&2
    exit 2
  fi
  ALLOW_INSECURE_REMOTE=0
fi

# Pin the same Developer ID across local rebuilds and Git worktrees. Release
# jobs continue to supply their identity explicitly and never inherit a local pin.
SIGNED_UPDATE="${ATEAM_SIGNED_UPDATE:-0}"
MAC_SIGN_IDENTITY="${ATEAM_MAC_SIGN_IDENTITY:-}"
if [[ "$SIGNED_UPDATE" == 0 && -z "$MAC_SIGN_IDENTITY" && -e .git ]]; then
  MAC_SIGN_IDENTITY="$(git config --local --get ateam.macSignIdentity)" || {
    if [[ $? != 1 ]]; then
      echo "[package] Cannot read the local signing configuration" >&2
      exit 2
    fi
  }
fi
export ATEAM_MAC_SIGN_IDENTITY="$MAC_SIGN_IDENTITY"
if [[ "$SIGNED_UPDATE" != "0" && "$SIGNED_UPDATE" != "1" ]]; then
  echo "[package] ATEAM_SIGNED_UPDATE must be 0 or 1" >&2
  exit 2
fi
if [[ "$SIGNED_UPDATE" == "1" ]]; then
  if [[ "$REMOTE_ONLY" == "1" || "$DIR_ONLY" == "1" || -z "$MAC_SIGN_IDENTITY" ]]; then
    echo "[package] the update feed requires the standard desktop with a Developer ID Application identity" >&2
    exit 2
  fi
  : "${APPLE_API_KEY:?set APPLE_API_KEY to the notarization key file}"
  : "${APPLE_API_KEY_ID:?set APPLE_API_KEY_ID}"
  : "${APPLE_API_ISSUER:?set APPLE_API_ISSUER}"
  test -s "$APPLE_API_KEY"
fi
if [[ -n "$MAC_SIGN_IDENTITY" ]]; then
  if ! security find-identity -v -p codesigning | grep -F -- "\"Developer ID Application: $MAC_SIGN_IDENTITY\"" >/dev/null; then
    echo "[package] Configured Developer ID Application signing identity is unavailable. Check ATEAM_MAC_SIGN_IDENTITY or ateam.macSignIdentity." >&2
    exit 2
  fi
else
  echo "[package] Ad-hoc signature. macOS may prompt for Keychain access again after updates." >&2
fi

if ! command -v pnpm >/dev/null 2>&1; then
  echo "[package] pnpm not found" >&2
  exit 1
fi

validate_server_url() {
  local raw="$1"
  local remote_only="$2"
  local allow_insecure_remote="$3"
  node - "$raw" "$remote_only" "$allow_insecure_remote" <<'NODE'
const raw = process.argv[2].trim();
const remoteOnly = process.argv[3] === '1';
const allowInsecureRemote = process.argv[4] === '1';

function fail(message) {
  console.error(`[package] invalid --server-url: ${message}`);
  process.exit(2);
}

function isLoopback(hostname) {
  const h = hostname.toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
}

if (!raw) fail('value is empty');

let url;
try {
  url = new URL(raw);
} catch (err) {
  fail(err instanceof Error ? err.message : String(err));
}

if (url.protocol !== 'https:' && url.protocol !== 'http:') {
  fail('only http:// and https:// origins are supported');
}
if (url.pathname !== '/' || url.search !== '' || url.hash !== '') {
  fail('value must be an origin, for example https://backend.example.com');
}

const loopback = isLoopback(url.hostname);
if (remoteOnly && loopback) {
  fail('remote-only packages require a non-loopback remote URL');
}
if (url.protocol === 'http:' && !loopback && !allowInsecureRemote) {
  fail('non-loopback http requires ATEAM_ALLOW_INSECURE_REMOTE=1');
}

process.stdout.write(url.origin);
NODE
}

if [[ -n "$SERVER_URL" ]]; then
  SERVER_URL="$(validate_server_url "$SERVER_URL" "$REMOTE_ONLY" "$ALLOW_INSECURE_REMOTE")"
fi
if [[ "$REMOTE_ONLY" == "1" && -z "$SERVER_URL" ]]; then
  echo "[package] --remote-only requires --server-url <origin>" >&2
  exit 2
fi

# Invalid CLI requests must have no filesystem or build side effects.
# Apply the publication boundary to local package commands as well as CI.
if [[ "${ATEAM_DISTRIBUTION:-community}" == community && -f "$ROOT_DIR/scripts/export-community.py" ]]; then
  exec "$ROOT_DIR/scripts/build-community.sh" desktop "${PACKAGE_ARGUMENTS[@]}"
fi

export ATEAM_DESKTOP_REMOTE_ONLY="$REMOTE_ONLY"
export ATEAM_DESKTOP_LOCAL_ONLY="$((1 - REMOTE_ONLY))"
export ATEAM_DESKTOP_ALLOW_INSECURE_REMOTE="$ALLOW_INSECURE_REMOTE"
export ATEAM_DESKTOP_DEFAULT_SERVER_URL="$SERVER_URL"
export ATEAM_MINIFY="$MINIFY"

if [[ "$(node -p 'process.platform + ":" + process.arch')" != "darwin:arm64" ]]; then
  echo "[package] this Desktop package requires a darwin arm64 host" >&2
  exit 2
fi
if [[ -n "${ATEAM_RUST_TARGET:-}" && "$ATEAM_RUST_TARGET" != "aarch64-apple-darwin" ]]; then
  echo "[package] ATEAM_RUST_TARGET must match the Desktop host aarch64-apple-darwin" >&2
  exit 2
fi

# Prefer the canonical public release repositories. Callers can configure a
# mirror for their own network via the Electron environment variables.
export ELECTRON_MIRROR="${ELECTRON_MIRROR:-https://github.com/electron/electron/releases/download/}"
export ELECTRON_BUILDER_BINARIES_MIRROR="${ELECTRON_BUILDER_BINARIES_MIRROR:-https://github.com/electron-userland/electron-builder-binaries/releases/download/}"
# Electron installs its runtime on first use. The builder downloads a separate
# bundle, so materialize the workspace copy before it reads the license files.
( cd "$ROOT_DIR/apps/desktop" && node -e 'require("electron")' )
test -s "$ROOT_DIR/apps/desktop/node_modules/electron/dist/LICENSE"
test -s "$ROOT_DIR/apps/desktop/node_modules/electron/dist/LICENSES.chromium.html"
echo "[package] ELECTRON_MIRROR=$ELECTRON_MIRROR"
echo "[package] minify JS bundles: $ATEAM_MINIFY"
if [[ "$REMOTE_ONLY" == "1" ]]; then
  echo "[package] remote-only Desktop enabled"
else
  echo "[package] local-only Desktop enabled"
fi
if [[ "$ALLOW_INSECURE_REMOTE" == "1" ]]; then
  echo "[package] insecure remote HTTP enabled for packaged Desktop"
fi
if [[ -n "$SERVER_URL" ]]; then
  echo "[package] packaged default server URL: $SERVER_URL"
fi

# electron-builder 26's dmg-builder fetches a self-contained `dmgbuild` bundle
# (Python + tooling) from electron-userland/electron-builder-binaries via
# @electron/get. @electron/get reads ELECTRON_MIRROR with *higher* precedence
# than the mirror dmg-builder passes (see @electron/get artifact-utils.js
# `mirrorVar`), so our ELECTRON_MIRROR above (the *electron* binaries path)
# hijacks the bundle URL to `.../mirrors/electron/dmg-builder@.../...` → 404.
# Rather than fight the precedence, pre-stage the bundle from the
# electron-builder-binaries mirror and point CUSTOM_DMGBUILD_PATH at it;
# dmg-builder checks that env first and skips the network entirely. Version /
# arch / checksum are read from the installed dmg-builder so this survives
# electron-builder upgrades. (--dir builds skip the dmg, so skip staging too.)
stage_dmgbuild_bundle() {
  # Pull releaseName / filename / sha256 straight out of the installed
  # dmg-builder source so this survives electron-builder upgrades. dmg-builder
  # is a transitive dep (pnpm strict layout), so resolve it *through*
  # electron-builder rather than from apps/desktop directly.
  local meta
  meta="$(cd "$ROOT_DIR/apps/desktop" && node -e '
    const { createRequire } = require("module");
    const path = require("path");
    let dmgutil;
    try {
      const reqDesktop = createRequire(path.join(process.cwd(), "package.json"));
      const reqEb = createRequire(reqDesktop.resolve("electron-builder/package.json"));
      dmgutil = reqEb.resolve("dmg-builder/out/dmgUtil.js");
    } catch (e) { process.exit(2); }
    const fs = require("fs");
    const t = fs.readFileSync(dmgutil, "utf8");
    const rel = (t.match(/releaseName:\s*"([^"]+)"/) || [])[1];
    const ver = (t.match(/releaseVersion\s*=\s*"([^"]+)"/) || [])[1];
    const arch = process.arch === "arm64" ? "arm64" : "x86_64";
    if (!rel || !ver) process.exit(3);
    const file = `dmgbuild-bundle-${arch}-${ver}.tar.gz`;
    const sha = (t.match(new RegExp(`"${file.replace(/[.@]/g, "\\$&")}":\\s*"([0-9a-f]+)"`)) || [])[1] || "";
    process.stdout.write([rel, file, sha].join("\n"));
  ')" || { echo "[package] could not resolve/parse dmg-builder — skipping dmgbuild staging" >&2; return 0; }

  local release file sha
  release="$(printf '%s\n' "$meta" | sed -n 1p)"
  file="$(printf '%s\n' "$meta" | sed -n 2p)"
  sha="$(printf '%s\n' "$meta" | sed -n 3p)"

  local stage_root="$HOME/Library/Caches/ateam-build/dmgbuild"
  local stage_dir="$stage_root/${file%.tar.gz}"
  local dmgbuild_path="$stage_dir/dmgbuild"

  if [[ -x "$dmgbuild_path" || -f "$dmgbuild_path" ]] && [[ -f "$stage_dir/.complete" ]]; then
    echo "[package] dmgbuild bundle cached: $dmgbuild_path"
    export CUSTOM_DMGBUILD_PATH="$dmgbuild_path"
    return 0
  fi

  local mirror_base="${ELECTRON_BUILDER_BINARIES_MIRROR%/}"
  local urls=(
    "$mirror_base/$release/$file"
    "https://github.com/electron-userland/electron-builder-binaries/releases/download/$release/$file"
  )

  local tmp="$stage_root/.dl-$file"
  rm -rf "$stage_dir" "$tmp"
  mkdir -p "$stage_root"

  local ok=0 url
  for url in "${urls[@]}"; do
    echo "[package] fetching dmgbuild bundle: $url"
    if curl -fsSL --max-time 180 -o "$tmp" "$url"; then ok=1; break; fi
    echo "[package] fetch failed, trying next source" >&2
  done
  if [[ "$ok" != "1" ]]; then
    echo "[package] could not download dmgbuild bundle from any source" >&2
    rm -f "$tmp"; return 1
  fi

  if [[ -n "$sha" ]]; then
    local got
    got="$(shasum -a 256 "$tmp" | awk '{print $1}')"
    if [[ "$got" != "$sha" ]]; then
      echo "[package] dmgbuild bundle checksum mismatch (want $sha got $got)" >&2
      rm -f "$tmp"; return 1
    fi
  fi

  mkdir -p "$stage_dir"
  tar xzf "$tmp" -C "$stage_dir"
  rm -f "$tmp"
  if [[ ! -e "$dmgbuild_path" ]]; then
    echo "[package] extracted bundle missing 'dmgbuild' launcher" >&2
    return 1
  fi
  touch "$stage_dir/.complete"
  echo "[package] staged dmgbuild bundle → $dmgbuild_path"
  export CUSTOM_DMGBUILD_PATH="$dmgbuild_path"
}

echo "[package] building workspace packages"

# Desktop release version and build metadata for local diagnostics.
# `apps/desktop/package.json.version` is the SOLE desktop release-version source.
# The remote-only variant ships a build-generated manifest (see the remote-only
# config block below) rather than a second hand-maintained version. The commit
# sha + dirty flag are exported BEFORE the build so the electron-vite `main`
# define bakes them into the bundle for local diagnostics.
CANONICAL_VERSION="$(node -p "require('./apps/desktop/package.json').version")"
ATEAM_BUILD_COMMIT=dev
ATEAM_BUILD_DIRTY=0
if [[ "$(git -C "$ROOT_DIR" rev-parse --show-toplevel 2>/dev/null || true)" == "$ROOT_DIR" ]]; then
  ATEAM_BUILD_COMMIT="$(git -C "$ROOT_DIR" rev-parse HEAD 2>/dev/null || echo dev)"
  if [[ -n "$(git -C "$ROOT_DIR" status --porcelain)" ]]; then ATEAM_BUILD_DIRTY=1; fi
elif [[ -f "$ROOT_DIR/SOURCE-SHA256" ]]; then
  ATEAM_BUILD_COMMIT="$(shasum -a 256 "$ROOT_DIR/SOURCE-SHA256" | cut -d ' ' -f1)"
  if ! shasum -a 256 -c SOURCE-SHA256 >/dev/null; then ATEAM_BUILD_DIRTY=1; fi
fi
export ATEAM_BUILD_COMMIT ATEAM_BUILD_DIRTY
echo "[package] desktop release $CANONICAL_VERSION @ ${ATEAM_BUILD_COMMIT:0:12} (dirty=$ATEAM_BUILD_DIRTY)"

node scripts/generate-rust-migrations.mjs --check
pnpm --filter @ateam/shared --filter @ateam/cli --filter @ateam/host build
node scripts/stage-agent-browser.mjs
case "${ATEAM_DISTRIBUTION:-community}" in
  community) pnpm --filter ateam-daemon pack:community ;;
  internal) echo "Only community resources are included in this source." >&2; exit 2 ;;
  *) echo "Unknown ATEAM_DISTRIBUTION (expected community or internal)" >&2; exit 2 ;;
esac
pnpm --filter @ateam/desktop build

BUILDER_CONFIG="electron-builder.yml"
ARTIFACT_OUTPUT_DIR="release"
BUILDER_SIGN_ARGS=()
if [[ "$SIGNED_UPDATE" == "1" ]]; then
  BUILDER_CONFIG="electron-builder.update.yml"
fi
if [[ -n "$MAC_SIGN_IDENTITY" ]]; then
  # electron-builder signs with hardened runtime, then notarizes when the
  # APPLE_API_KEY / APPLE_API_KEY_ID / APPLE_API_ISSUER env vars are present.
  BUILDER_SIGN_ARGS=(--config.mac.identity="$MAC_SIGN_IDENTITY" --config.mac.hardenedRuntime=true)
fi
if [[ "$REMOTE_ONLY" == "1" ]]; then
  BUILDER_CONFIG="electron-builder.remote-only.yml"
  ARTIFACT_OUTPUT_DIR="release-remote-server"

  # #task:2343 — a remote-only build ships NO embedded Rust backend sidecar. The
  # remote-only electron-builder config excludes it; we also skip building it here.
  echo "[package] remote-only: skipping embedded Rust backend sidecar build"
else
  # #task:2343 — build the PREBUILT Rust backend sidecar + its manifest for the embedded
  # build. Cargo is invoked HERE at package time only — NEVER at app runtime. The manifest
  # pins the executable + target + SHA-256 the launcher verifies before spawn (the
  # artifact-identity gate; the launcher matches manifest.target against the Electron
  # platform+arch, not merely arch). electron-builder ships the staged sidecar + manifest
  # to `resources/ateam-backend/` via extraResources.
  #
  # This task builds+verifies ONLY the current Desktop HOST target (shiki: no cross-compile
  # / ECS in #2343 — a Linux/ECS target comes later, separately). The manifest.target is
  # the host desktop target derived from the Electron platform+arch (the SAME value the
  # launcher's verifySidecar requires), so the manifest is not a recomputed host triple but
  # the declared desktop target; the launcher rejects any other.
  DESKTOP_ARCH="$(node -p 'process.arch')"
  BACKEND_TARGET="aarch64-apple-darwin"
  CARGO_OUTPUT_DIR="${CARGO_TARGET_DIR:-$ROOT_DIR/rust/target}"
  if [[ "$CARGO_OUTPUT_DIR" != /* ]]; then
    CARGO_OUTPUT_DIR="$ROOT_DIR/rust/$CARGO_OUTPUT_DIR"
  fi
  echo "[package] building embedded Rust backend sidecar (cargo build --release, host target $BACKEND_TARGET)"
  (
    cd "$ROOT_DIR/rust"
    if [[ "${ATEAM_DISTRIBUTION:-community}" == community ]]; then
      # Rust's file!() and panic sites in dependencies can embed the build
      # machine's checkout and registry paths. Encode flags to preserve spaces.
      if [[ -n "${CARGO_ENCODED_RUSTFLAGS+x}" ]]; then
        IFS=$'\x1f' read -r -a release_rust_flags <<< "$CARGO_ENCODED_RUSTFLAGS"
      else
        read -r -a release_rust_flags <<< "${RUSTFLAGS:-}"
      fi
      release_rust_flags+=(
        "--remap-path-prefix=$HOME=/build/home"
        "--remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/build/cargo"
        "--remap-path-prefix=$ROOT_DIR=/build/ateam"
        "--remap-path-prefix=$(cd "$ROOT_DIR" && pwd -P)=/build/ateam"
        "--remap-path-prefix=$CARGO_OUTPUT_DIR=/build/target"
      )
      printf -v encoded_release_rust_flags '%s\x1f' "${release_rust_flags[@]}"
      export CARGO_ENCODED_RUSTFLAGS="${encoded_release_rust_flags%$'\x1f'}"
    fi
    # Offline license collection inspects the locked workspace dependency graph.
    cargo fetch --locked --target "$BACKEND_TARGET"
    cargo build --locked --release --bin ateam-backend --target "$BACKEND_TARGET"
  )
  SIDECAR_SRC="$CARGO_OUTPUT_DIR/$BACKEND_TARGET/release/ateam-backend"
  if [[ ! -x "$SIDECAR_SRC" ]]; then
    echo "[package] embedded Rust backend sidecar not found at $SIDECAR_SRC" >&2
    exit 1
  fi
  SIDECAR_STAGE="${ATEAM_BACKEND_STAGE:-$ROOT_DIR/rust/target/desktop-package}"
  # electron-builder prefixes its project directory before expanding env macros.
  # Keep filesystem operations absolute and give its resource selector a relative path.
  export ATEAM_BACKEND_STAGE="$(node -e 'console.log(require("node:path").relative(process.argv[1], process.argv[2]))' "$ROOT_DIR/apps/desktop" "$SIDECAR_STAGE")"
  mkdir -p "$SIDECAR_STAGE"
  node "$ROOT_DIR/scripts/rust-notices.mjs" "$BACKEND_TARGET" "$SIDECAR_STAGE/rust-notices.txt"
  SIDECAR_BIN="$SIDECAR_STAGE/ateam-backend"
  cp "$SIDECAR_SRC" "$SIDECAR_BIN"
  if [[ -n "$MAC_SIGN_IDENTITY" ]]; then
    codesign --force --sign "Developer ID Application: $MAC_SIGN_IDENTITY" --options runtime --timestamp "$SIDECAR_BIN"
  else
    codesign --force --sign - "$SIDECAR_BIN"
  fi
  SIDECAR_SHA256="$(shasum -a 256 "$SIDECAR_BIN" | awk '{print $1}')"
  cat > "$SIDECAR_STAGE/ateam-backend.manifest.json" <<MANIFEST
{
  "executable": "ateam-backend",
  "target": "$BACKEND_TARGET",
  "arch": "$DESKTOP_ARCH",
  "sha256": "$SIDECAR_SHA256"
}
MANIFEST
  echo "[package] embedded Rust backend sidecar target=$BACKEND_TARGET sha256=${SIDECAR_SHA256:0:12} manifest written"


fi

if [[ "$REMOTE_ONLY" == "1" ]]; then
  # #task:1530 — the remote-only manifest ships via a `from: package.json` rename-
  # copy that electron-builder's extraMetadata does NOT rewrite (it only touches
  # the main apps/desktop/package.json). So the ONLY way the remote-only runtime
  # app.getVersion() reads the canonical release version is to inject it here, at
  # build time, into a generated manifest. The tracked template carries no version
  # (single SoT); the generated file is git-ignored.
  node -e '
    const fs = require("fs");
    const template = JSON.parse(fs.readFileSync("apps/desktop/package.remote-only.json", "utf8"));
    if ("version" in template) {
      console.error("[package] package.remote-only.json must NOT carry a version (single SoT)");
      process.exit(1);
    }
    const generated = { ...template, version: process.argv[1] };
    fs.writeFileSync(
      "apps/desktop/package.remote-only.generated.json",
      JSON.stringify(generated, null, 2) + "\n",
    );
  ' "$CANONICAL_VERSION"
  echo "[package] generated remote-only manifest @ version $CANONICAL_VERSION"
fi

if [[ -n "$OUTPUT_DIR" ]]; then
  ARTIFACT_OUTPUT_DIR="$OUTPUT_DIR"
fi

if [[ "$DIR_ONLY" == "1" ]]; then
  echo "[package] running electron-builder --dir"
  ( cd "$ROOT_DIR/apps/desktop" && pnpm exec electron-builder --publish never --mac --dir --config "$BUILDER_CONFIG" --config.directories.output="$ARTIFACT_OUTPUT_DIR" ${BUILDER_SIGN_ARGS[@]+"${BUILDER_SIGN_ARGS[@]}"} )
else
  stage_dmgbuild_bundle
  echo "[package] running electron-builder"
  ( cd "$ROOT_DIR/apps/desktop" && pnpm exec electron-builder --publish never --mac --config "$BUILDER_CONFIG" --config.directories.output="$ARTIFACT_OUTPUT_DIR" ${BUILDER_SIGN_ARGS[@]+"${BUILDER_SIGN_ARGS[@]}"} )
fi

verify_packaged_daemon() {
  local app_path="$1"
  local expected="$2"
  local expected_version="$3"
  local packaged="$app_path/Contents/Resources/ateam-daemon/daemon.mjs"

  if [[ ! -f "$packaged" || ! -f "$expected" ]]; then
    echo "[package] packaged or release daemon bundle missing" >&2
    return 1
  fi
  if ! cmp -s "$packaged" "$expected"; then
    echo "[package] packaged daemon differs from the release daemon bundle" >&2
    return 1
  fi
  if ! grep -aFq "$expected_version" "$packaged"; then
    echo "[package] packaged daemon does not contain version $expected_version" >&2
    return 1
  fi
  echo "[package] packaged daemon matches ateam-daemon@$expected_version"
}

# #task:1530 — prove the shipped artifact carries the canonical release version
# (embedded AND remote-only must agree, since each is asserted == CANONICAL) and
# that the build_commit was baked into the main bundle for local diagnostics. We check
# TWO independent version surfaces:
#   1. Info.plist CFBundleShortVersionString — the OS-facing app version.
#   2. app.asar/package.json version — what `app.getVersion()` reads at RUNTIME,
#      including the version shown in Settings. For the
#      remote-only variant this is the generated rename-copy, so it is the real
#      guard that the single-SoT injection reached the shipped app.
verify_packaged_app_version() {
  local app_path="$1"
  local expected="$2"
  local expected_product="$3"
  local info_plist="$app_path/Contents/Info.plist"
  if [[ ! -f "$info_plist" ]]; then
    echo "[package] packaged Info.plist missing for version smoke: $info_plist" >&2
    return 1
  fi
  local packaged_version
  packaged_version="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$info_plist" 2>/dev/null || true)"
  if [[ "$packaged_version" != "$expected" ]]; then
    echo "[package] packaged Info.plist version '$packaged_version' != release SoT '$expected' (embedded/remote-only must not drift)" >&2
    return 1
  fi
  echo "[package] packaged Info.plist version matches release SoT $expected"

  # app.getVersion() reads app.asar/package.json.version at runtime — extract it
  # via @electron/asar (resolved through electron-builder, a transitive dep under
  # pnpm's strict layout) and assert it equals the canonical release version.
  local app_asar="$app_path/Contents/Resources/app.asar"
  if [[ ! -f "$app_asar" ]]; then
    echo "[package] packaged app.asar missing for runtime-version smoke: $app_asar" >&2
    return 1
  fi
  local asar_identity
  asar_identity="$(cd "$ROOT_DIR/apps/desktop" && node -e '
    const { createRequire } = require("module");
    const path = require("path");
    const reqDesktop = createRequire(path.join(process.cwd(), "package.json"));
    const reqEb = createRequire(reqDesktop.resolve("electron-builder/package.json"));
    const asar = reqEb("@electron/asar");
    const pkg = JSON.parse(asar.extractFile(process.argv[1], "package.json").toString("utf8"));
    process.stdout.write(`${pkg.productName ?? ""}@${pkg.version ?? ""}`);
  ' "$app_asar" 2>/dev/null || true)"
  if [[ "$asar_identity" != "$expected_product@$expected" ]]; then
    echo "[package] packaged app.asar identity '$asar_identity' != '$expected_product@$expected'" >&2
    return 1
  fi
  echo "[package] packaged Electron application identity matches $asar_identity"

  if [[ "$ATEAM_BUILD_COMMIT" != "dev" ]]; then
    if grep -aFq "$ATEAM_BUILD_COMMIT" "$app_asar"; then
      echo "[package] packaged main bundle carries build_commit ${ATEAM_BUILD_COMMIT:0:12}"
    else
      echo "[package] packaged main bundle missing build_commit $ATEAM_BUILD_COMMIT" >&2
      return 1
    fi
  fi
}

verify_packaged_code_signature() {
  local app_path="$1"
  if [[ ! -d "$app_path" ]]; then
    echo "[package] packaged app missing for code-signature smoke: $app_path" >&2
    return 1
  fi

  echo "[package] verifying final packaged app code signature"
  if ! codesign --verify --deep --strict --verbose=2 "$app_path"; then
    echo "[package] final packaged app code signature is invalid: $app_path" >&2
    return 1
  fi
  echo "[package] final packaged app code signature is valid"
}

PACKAGED_APP_NAME="Ateam.app"
EXPECTED_DAEMON_BUNDLE="$ROOT_DIR/packages/host/dist/daemon.js"
EXPECTED_DAEMON_VERSION="0.0.0-dev"
if [[ "$REMOTE_ONLY" == "1" ]]; then
  PACKAGED_APP_NAME="Ateam-remote-server.app"
  EXPECTED_DAEMON_BUNDLE="$ROOT_DIR/packages/ateam-daemon/dist/daemon.js"
  EXPECTED_DAEMON_VERSION="$(node -p "require('./packages/ateam-daemon/package.json').version")"
fi
PACKAGED_APP_PATH="$ROOT_DIR/apps/desktop/$ARTIFACT_OUTPUT_DIR/mac-arm64/$PACKAGED_APP_NAME"
verify_packaged_daemon \
  "$PACKAGED_APP_PATH" \
  "$EXPECTED_DAEMON_BUNDLE" \
  "$EXPECTED_DAEMON_VERSION"

verify_packaged_app_version "$PACKAGED_APP_PATH" "$CANONICAL_VERSION" "${PACKAGED_APP_NAME%.app}"
if [[ "$REMOTE_ONLY" != "1" ]]; then
  cmp "$SIDECAR_STAGE/rust-notices.txt" "$PACKAGED_APP_PATH/Contents/Resources/third-party/rust.txt"
fi
cmp "$ROOT_DIR/apps/desktop/node_modules/electron/dist/LICENSE" "$PACKAGED_APP_PATH/Contents/Resources/third-party/electron-LICENSE.txt"
cmp "$ROOT_DIR/apps/desktop/node_modules/electron/dist/LICENSES.chromium.html" "$PACKAGED_APP_PATH/Contents/Resources/third-party/LICENSES.chromium.html"
cmp "$ROOT_DIR/LICENSE" "$PACKAGED_APP_PATH/Contents/Resources/LICENSE"
cmp "$ROOT_DIR/NOTICE" "$PACKAGED_APP_PATH/Contents/Resources/NOTICE"
cmp "$ROOT_DIR/COMMUNITY.md" "$PACKAGED_APP_PATH/Contents/Resources/COMMUNITY.md"
cmp "$ROOT_DIR/website/assets/portraits/credits.json" "$PACKAGED_APP_PATH/Contents/Resources/portrait-credits.json"
for part in main preload renderer; do
  cmp "$ROOT_DIR/apps/desktop/out/$part/THIRD-PARTY-NOTICES.txt" "$PACKAGED_APP_PATH/Contents/Resources/third-party/$part.txt"
done
cmp "$ROOT_DIR/packages/ateam-daemon/THIRD-PARTY-NOTICES.txt" "$PACKAGED_APP_PATH/Contents/Resources/third-party/daemon.txt"
cmp "$ROOT_DIR/packages/ateam-daemon/artifacts/ateam-daemon.tgz" "$PACKAGED_APP_PATH/Contents/Resources/ateam-daemon.tgz"
node "$ROOT_DIR/scripts/agent-capability-tree.mjs" \
  "$ROOT_DIR/packages/ateam-daemon/dist/agent-capabilities" \
  "$PACKAGED_APP_PATH/Contents/Resources/agent-capabilities"

if [[ -n "$MAC_SIGN_IDENTITY" ]]; then
  codesign -dv --verbose=4 "$PACKAGED_APP_PATH" 2>&1 |
    grep -Fx "Authority=Developer ID Application: $MAC_SIGN_IDENTITY" >/dev/null || {
      echo "[package] Packaged app does not match the configured signing identity" >&2
      exit 1
    }
fi
if [[ "$SIGNED_UPDATE" == "1" ]]; then
  test -s "$PACKAGED_APP_PATH/Contents/Resources/app-update.yml"
  xcrun stapler validate "$PACKAGED_APP_PATH"
elif [[ -e "$PACKAGED_APP_PATH/Contents/Resources/app-update.yml" ]]; then
  echo "[package] unexpected update feed in the Ateam package" >&2
  exit 1
fi

if [[ "${ATEAM_DISTRIBUTION:-community}" == community ]]; then
  browser_binary="$PACKAGED_APP_PATH/Contents/Resources/ateam-cli/agent-browser/agent-browser"
  test -x "$browser_binary"
  "$browser_binary" --version | grep -Fx 'agent-browser 0.45.1'
  release_payload=(app.asar ateam-daemon/daemon.mjs ateam-cli/cli.mjs ateam-cli/agent-browser/agent-browser ateam-cli/agent-browser/LICENSE)
  if [[ "$REMOTE_ONLY" != 1 ]]; then release_payload+=(ateam-backend/ateam-backend); fi
  for member in "${release_payload[@]}"; do
    payload_file="$PACKAGED_APP_PATH/Contents/Resources/$member"
    test -s "$payload_file"
    if grep -aFq -e "$HOME/" -e "$ROOT_DIR/" -e "${CARGO_HOME:-$HOME/.cargo}/" -- "$payload_file" ||
       grep -aiEq 'bytedance\.net|byted\.org|bytescm\.com|byteintl\.|@byte[d]-|larkoffice\.com' -- "$payload_file"; then
      echo "[package] private build path or internal host detected in $member" >&2
      exit 1
    fi
  done
  echo '[package] community payloads passed the private build path and internal host scan'
fi

# This must remain the final static package verification. afterPack verifies the signature at
# signing time; this second gate proves no later builder step changed a
# sealed bundle byte before the artifact is handed off.
verify_packaged_code_signature "$PACKAGED_APP_PATH"

# #task:1761 — desktop↔server API epoch release reminder (shared helper,
# fail-loud on a dangling runbook path; also wired into the standalone server
# build). Correctness is owned by the admission gates and tests, not this line.
node "$ROOT_DIR/scripts/epoch-runbook-reminder.mjs"

echo "[package] artifacts in apps/desktop/$ARTIFACT_OUTPUT_DIR/"
