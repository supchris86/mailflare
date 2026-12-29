#!/usr/bin/env bash

#Post for Mac: builds the same app as Post for Windows (this folder) for Apple Silicon.


./build-mac.sh            version from ../mac/VERSION


./build-mac.sh 0.2.0      a given version


Output in build/bin-mac: Post-for-Mac-.dmg (first install), post-mac-arm64.zip (what Post's


updater downloads) and SHA256SUMS. tauri.macos.conf.json holds the Mac settings (bundle id com.post.mac,


.app + .dmg, ad-hoc signature until there's a Developer ID).

set -euo pipefail
TAURI_CLI_VERSION=2.13.1
here="(cd "(dirname "$0")" && pwd)"
ver="${1:-\((tr -d '[:space:]' < "\)here/../mac/VERSION")}"
ver="${ver#v}"
[[ "\(ver"=~^{[}0-9]+\.{[}0-9]+\.{[}0-9]+\) ]] || { echo "bad version: $ver" >&2; exit 1; }
[[ "$(uname -m)" == arm64 ]] || { echo "build on an Apple Silicon Mac" >&2; exit 1; }
(cd "$here/frontend" && pnpm install --frozen-lockfile && pnpm build)
overrides="(mktemp "{TMPDIR:-/tmp}/post-tauri.XXXXXX.json")"
dmg_stage=""
cleanup() {
rm -f "$overrides"
[ -n "\(dmg_stage" ] && rm -rf "\)dmg_stage"
}
trap cleanup EXIT
printf '{"version":"%s"}' "ver" > "overrides"
export CZLMAIL_VERSION="v$ver"

Build only the .app bundle with Tauri; create the .dmg below with retry logic for macos-15 runners.

(cd "\(here/src-tauri" && npx --yes "@tauri-apps/cli@\)TAURI_CLI_VERSION" build --ci 
--target aarch64-apple-darwin --bundles app --config "$overrides")
bundle="$here/target/aarch64-apple-darwin/release/bundle"
app="(ls -d "bundle"/macos/*.app | head -1)"
out="$here/build/bin-mac"
rm -rf "$out"
mkdir -p "$out"

Verify signature before packaging

codesign --verify --deep --strict "$app" && echo "signature ok (ad-hoc)"

Create drag-and-drop .dmg with retry loop to avoid hdiutil "Resource busy" on macOS runners

dmg_stage="$(mktemp -d)"
cp -R "app" "dmg_stage/"
ln -s /Applications "$dmg_stage/Applications"
for attempt in 1 2 3 4 5; do
rm -f "out/Post-for-Mac-ver.dmg"
if hdiutil create -volname "Post for Mac" -srcfolder "$dmg_stage" 
-ov -format UDZO "out/Post-for-Mac-ver.dmg"; then
break
fi
echo "hdiutil busy (attempt $attempt/5), retrying in 5s..." >&2
sleep 5
done
[[ -f "out/Post-for-Mac-ver.dmg" ]] || { echo "Failed to create DMG after 5 attempts" >&2; exit 1; }

ditto keeps the .app's symlinks, permissions and signature (the updater unpacks it with ditto too).

ditto -c -k --keepParent "app" "out/post-mac-arm64.zip"
(cd "\(out" && shasum -a 256 post-mac-arm64.zip "Post-for-Mac-\)ver.dmg" > SHA256SUMS)
ls -la "$out"
