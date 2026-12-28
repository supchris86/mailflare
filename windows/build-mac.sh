#!/usr/bin/env bash
# Post for Mac: builds the same app as Post for Windows (this folder) for Apple Silicon.
#   ./build-mac.sh            version from ../mac/VERSION
#   ./build-mac.sh 0.2.0      a given version
# Output in build/bin-mac: Post-for-Mac-<ver>.dmg (first install), post-mac-arm64.zip (what Post's
# updater downloads) and SHA256SUMS. tauri.macos.conf.json holds the Mac settings (bundle id com.post.mac,
# .app + .dmg, ad-hoc signature until there's a Developer ID).
set -euo pipefail
TAURI_CLI_VERSION=2.13.1
here="$(cd "$(dirname "$0")" && pwd)"
ver="${1:-$(tr -d '[:space:]' < "$here/../mac/VERSION")}"
ver="${ver#v}"
[[ "$ver" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "bad version: $ver" >&2; exit 1; }
[[ "$(uname -m)" == arm64 ]] || { echo "build on an Apple Silicon Mac" >&2; exit 1; }

(cd "$here/frontend" && pnpm install --frozen-lockfile && pnpm build)

overrides="$(mktemp -t post-tauri).json"
printf '{"version":"%s"}' "$ver" > "$overrides"
export CZLMAIL_VERSION="v$ver"
(cd "$here/src-tauri" && npx --yes "@tauri-apps/cli@$TAURI_CLI_VERSION" build --ci \
  --target aarch64-apple-darwin --bundles app,dmg --config "$overrides")
rm -f "$overrides"

bundle="$here/target/aarch64-apple-darwin/release/bundle"
app="$(ls -d "$bundle"/macos/*.app | head -1)"
dmg="$(ls "$bundle"/dmg/*.dmg | head -1)"
out="$here/build/bin-mac"
rm -rf "$out"; mkdir -p "$out"
cp "$dmg" "$out/Post-for-Mac-$ver.dmg"
# ditto keeps the .app's symlinks, permissions and signature (the updater unpacks it with ditto too).
ditto -c -k --keepParent "$app" "$out/post-mac-arm64.zip"
(cd "$out" && shasum -a 256 post-mac-arm64.zip "Post-for-Mac-$ver.dmg" > SHA256SUMS)
codesign --verify --deep --strict "$app" && echo "signature ok (ad-hoc)"
ls -la "$out"
