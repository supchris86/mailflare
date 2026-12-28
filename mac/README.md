# Post for Mac

Post, the Mailflare mail client, for Macs with Apple Silicon (M1 and newer, macOS 11 Big Sur or later).

It's the **same app as Post for Windows**: the code lives in [`windows/`](../windows), and every Post feature
(mail, calendar, contacts, Tasks & Notes, Mailflare's plugins, Sweep, Quick Steps, Undo send, Focus time and
the rest; see [`windows/README.md`](../windows/README.md)) works on both. Post's core (Rust) is compiled for Apple
Silicon and its screens draw in the Mac's own WebKit, so it's a real Mac app, not an emulator.

## What's different on the Mac

- **Mac window**: the red, yellow and green buttons sit on top of the rail; the title bar is part of the page.
- **Mac sidebar material**: the rail and folder pane are frosted, like Mail and Finder (Windows uses Mica).
- **San Francisco**, Apple's system typeface, instead of Segoe UI.
- **Menu bar**: Post, File, Edit, View, Window and Help. File has New Email (⌘N), New Event (⇧⌘E) and
  New Contact (⇧⌘K). ⌘C / ⌘V / ⌘Z and the other Mac shortcuts work everywhere.
- **Menu bar icon** with the unread count (Windows has a tray icon), and the **unread count on the Dock icon**.
  Closing the window keeps Post running; click the Dock icon to bring it back.
- **Passwords in the Keychain** and **Mac notifications** (click one to go to the email).
- **Default mail app**: "Set as default" in Post's settings lets it handle `mailto:` links and `.ics` files; it also appears
  in Mail → Settings → Default email reader. `.eml` files open in Post from Finder's Open With.
- **Dictation**: press Fn twice (or the 🎤 key). Windows' Win+H isn't available on a Mac.

## Installing

1. Download `Post-for-Mac-<version>.dmg` from the
   [Post for Mac release](https://github.com/supchris86/mailflare/releases?q=post-mac) and open it.
2. Drag **Post** to **Applications**.
3. The first time, macOS may say Post "can't be opened" because it isn't notarized by Apple yet. Open
   **System Settings → Privacy & Security**, scroll down and click **Open Anyway** (or right-click Post in
   Applications → Open). After that it opens normally.

Post updates itself: when a newer Post for Mac is published it offers it in Settings → About and updates, then replaces
the app in place and reopens it.

## Building

Releases are built by `.github/workflows/post-mac.yml` on GitHub's Apple Silicon runners whenever `windows/`
or `mac/` changes. It puts a **draft** release `post-mac-v<version>` on GitHub with:

| File | What it is |
| --- | --- |
| `Post-for-Mac-<version>.dmg` | First install |
| `post-mac-arm64.zip` | The app zipped with `ditto`; what Post's updater downloads |
| `SHA256SUMS` | Checksums the updater checks |

Publishing the draft is what makes Macs' updater offer it. The version is in `mac/VERSION` (Post for Mac has its
own version numbers, separate from Post for Windows).

To build on a Mac yourself: `pnpm` and Rust installed, then `windows/build-mac.sh` (output in
`windows/build/bin-mac`).

The Mac settings are in `windows/src-tauri/tauri.macos.conf.json` (bundle id `com.post.mac`, .app and .dmg)
and `windows/src-tauri/Info.plist` (mail and calendar links, file types).

## Signing

For now the app has an **ad-hoc signature** (enough to run on Apple Silicon), which is why the first launch
needs Open Anyway. With an Apple Developer account it can be signed with a Developer ID and notarized, and the
warning goes away: add the certificate and an app-specific password as GitHub secrets and the workflow can sign
and notarize. Nothing else changes.

## License

Like Post for Windows, built from [CZL Mail](https://github.com/woodchen-ink/czlmail) by woodchen-ink under the
**GNU AGPL-3.0** (see `windows/LICENSE`).
