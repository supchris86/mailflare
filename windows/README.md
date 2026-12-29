Post Desktop (Windows & macOS)

A fast, lightweight, native desktop email client for Windows and macOS built with Tauri, Rust, and TypeScript/React. Designed as the desktop companion to Post for Android and Mailflare, Post Desktop combines native OS integration, local offline SQLite storage, and a privacy-first architecture with zero telemetry or tracking.
Shared Codebase Note: Both Post for Windows and Post for Mac are built from this directory (windows/) and share the build assets in windows/build/ (windows, darwin, tray, and appicon.png), while macOS-specific release versioning and packaging live in mac/VERSION, windows/src-tauri/tauri.macos.conf.json, and windows/build-mac.sh.

Core Features


Multi-Protocol & Account Support

• Native JMAP & IMAP/SMTP: Full support for modern JMAP servers (with automatic /.well-known/jmap discovery) alongside standard IMAP/SMTP providers.
• Unified Inbox & Multi-Account: Manage multiple personal and work accounts side by side with a unified view or isolated workspaces.
• Offline-First SQLite Cache: Messages, folders, and search indexes are stored locally in an SQLite database for instant search and full offline reading and drafting.

Smart Inbox & Triage Tools

• Focused Inbox: Automatically separates high-priority personal correspondence from newsletters, receipts, and bulk notifications.
• Sweep: One-click cleanup rules to quickly archive, delete, or move all existing and future messages from a specific sender.
• Quick Steps: Build custom multi-action macros (such as Mark Read + Apply Label + Archive) triggered by a single button or keyboard shortcut.
• Ignore Conversation: Mute noisy threads so all current and future replies bypass your inbox and move straight to Archive.
• Snooze & Scheduled Send: Temporarily clear emails from your inbox until a chosen date/time, or queue outgoing emails to send later.

Productivity, Compose & Collaboration

• Mail Merge: Send personalized bulk emails using CSV data imports and dynamic template variables directly from your desktop.
• RSVP & Calendar Tracking: Native .ics calendar invite parsing with one-click Accept, Tentative, and Decline responses plus automatic event status tracking.
• Focus Time & Quiet Hours: Suppress desktop banners, sounds, and badge counts during scheduled deep-work sessions.
• Rich Compose & Templates: Support for multiple sender identities, HTML/plain-text signatures, undo send, and reusable canned responses.

AI & Automation Integration

• MCP (Model Context Protocol) Integration: Built-in local MCP server bridge allowing compatible desktop AI assistants to search mail, summarize threads, triage folders, and draft replies locally without exposing credentials to third-party cloud services.

Privacy & Native OS Integration

• Zero Tracking: Blocks remote tracking pixels and external images by default, with zero analytics or external telemetry.
• OS Keychain Security: Passwords, OAuth tokens, and app secrets are stored securely using Windows Credential Manager on Windows and Apple Keychain on macOS.
• Native Desktop Experience: System tray / menu bar integration (windows/build/tray), background sync, native OS notifications, built-in auto-updater, and full keyboard-first navigation.

Directory & Build Structure

Show Code
Download diagram SVG

Automated CI/CD & Releases (GitHub Actions)

Desktop releases are built automatically via GitHub Actions whenever code changes are pushed to windows/** or mac/** (excluding *.md files), or when triggered manually via workflow_dispatch:
• Post for Mac (.github/workflows/post-mac.yml):
	• Runs on macos-15 (Apple Silicon aarch64-apple-darwin) using Node 22 (pnpm) and Rust.
	• Reads the version from workflow input or mac/VERSION and executes ./build-mac.sh.
	• Outputs three release artifacts in windows/build/bin-mac/:
		• Post-for-Mac-<version>.dmg — Drag-and-drop disk image for initial installation.
		• post-mac-arm64.zip — ditto-archived .app bundle downloaded by Post's built-in macOS updater.
		• SHA256SUMS — SHA-256 checksums for both release artifacts.
	• Uploads the artifacts to a draft GitHub release tagged post-mac-v<version>. Publishing the draft release makes the update live for Post's built-in updater on macOS.

Getting Started


Prerequisites

• Windows: Windows 10 (version 1803+) or Windows 11 (64-bit) with Microsoft Edge WebView2 Runtime (pre-installed on Windows 11).
• macOS: macOS 12 Monterey or newer (Apple Silicon arm64).

Installation

1. Download the latest installer for your platform from the Releases page on github.com:
	• Windows: .msi or .exe installer
	• macOS: Post-for-Mac-<version>.dmg (open the disk image and drag Post to your Applications folder)
2. Launch Post and sign in using your email address for automatic JMAP/IMAP discovery, or enter your server details manually.

Building Locally from Source


Build Requirements

• Rust toolchain (rustup)
• Node.js (v22+) and pnpm
• Platform Tools:
	• Windows: Visual Studio C++ Build Tools (Desktop development with C++ workload)
	• macOS: Apple Silicon Mac (arm64), Xcode Command Line Tools (xcode-select --install), and aarch64-apple-darwin target (rustup target add aarch64-apple-darwin)

Development & Build Commands

bash
# Navigate to the shared desktop directory
cd windows

# Install frontend dependencies
pnpm --dir frontend install

# Run in development mode
pnpm --dir frontend tauri dev

# Build Post for Mac (reads version from ../mac/VERSION by default)
./build-mac.sh

# Or build Post for Mac with an explicit version
./build-mac.sh 0.2.0
Use code with caution.
Compiled macOS artifacts (Post-for-Mac-<ver>.dmg, post-mac-arm64.zip, and SHA256SUMS) are written to windows/build/bin-mac/.

Keyboard Shortcuts


Action	Windows	macOS
Compose New Email
	Ctrl + N	Cmd + N
Reply / Reply All
	Ctrl + R / Ctrl + Shift + R	Cmd + R / Cmd + Shift + R
Forward
	Ctrl + F	Cmd + F
Send Email
	Ctrl + Enter	Cmd + Enter
Archive Thread
	E	E
Delete Thread
	Delete or #	Backspace or #
Sweep Sender
	Ctrl + Shift + S	Cmd + Shift + S
Ignore Conversation
	Ctrl + Shift + I	Cmd + Shift + I
Toggle Focus Time
	Ctrl + Shift + F	Cmd + Shift + F
Global Search
	Ctrl + K or /	Cmd + K or /


License

Licensed under the GNU General Public License v3.0 (GPLv3). See the root LICENSE file for full details.
