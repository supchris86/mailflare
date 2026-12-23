# Post for Windows

A native Windows client for Mailflare, in Post's Geist design. It's a Tauri app (Rust core, system
WebView2) built from [CZL Mail](https://github.com/woodchen-ink/czlmail) by woodchen-ink, which is
licensed under the **GNU AGPL-3.0**; this folder keeps that license (see `LICENSE`).

## What Post adds to CZL Mail

- **Mailflare sign-in**: email and password, then the 2-factor code. Mailflare hands back a device key,
  kept in the Windows credential store and sent as a Bearer token. It shows up (and can be revoked) under
  Settings → Devices in Mailflare, and signing out of Post revokes it. The password is never stored.
  Other JMAP servers still work through "Use another JMAP server" (app password or OAuth).
- **Post's look**: Geist typeface, Post's blue (#155DFC) and Mailflare's light and dark palettes, the
  Post envelope icon, English by default.
- **Mailflare apps** in the account menu: Calendar, Contacts, Drive and the full apps launcher.
- Its own data folder (`post-windows`), install folder (`%LOCALAPPDATA%\Mailflare\Post`) and file
  associations, so it can sit next to CZL Mail.
- **Updates** come from this repo's releases tagged `post-windows-v<version>`.

Everything else is CZL Mail's: local SQLite cache with JMAP push, conversations, rich compose, search,
calendar, contacts, files and notes where the server offers them, notifications from the tray, MCP
server and AI tools.

## Building

GitHub Actions builds it (`.github/workflows/post-windows.yml`) on every push to `windows/` and puts
`post-windows-amd64-installer.exe` on a draft release. Publish the draft to ship it to everyone.

Locally on Windows: Rust (the toolchain in `rust-toolchain.toml`), Node 22 and pnpm, then
`./build.ps1 v0.1.0`. The installer lands in `build\bin`.

Bump `VERSION` for each release.
