Post Desktop (Windows & macOS)

A fast, lightweight, native desktop email client for Windows and macOS built with Wails / Go and modern web technologies. Designed as the desktop companion to Post for Android and Mailflare, Post Desktop combines native OS integration, local offline storage, and a privacy-first architecture with zero telemetry or tracking.
Shared Directory Note: Both the Windows and macOS desktop builds live in this directory (windows/) and share the build configuration under windows/build/ (windows, darwin, tray, and appicon.png).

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
• Native Desktop Experience: System tray / menu bar integration (windows/build/tray), background sync, native OS notifications, and full keyboard-first navigation.

Directory & Build Structure

Show Code
Download diagram SVG

Automated Builds (GitHub Actions)

Desktop installers are built automatically via GitHub Actions workflows whenever changes are pushed to windows/** or triggered manually from the Actions tab:
• macOS Build: .github/workflows/post-mac.yml — Compiles the universal macOS app bundle (darwin/universal) and packages the .dmg installer using windows/build/darwin.
• Windows Build: Compiles the 64-bit Windows executable and installer (windows/amd64) using windows/build/windows.

Getting Started


Prerequisites

• Windows: Windows 10 (version 1803+) or Windows 11 (64-bit) with Microsoft Edge WebView2 Runtime (pre-installed on Windows 11).
• macOS: macOS 12 Monterey or newer (Apple Silicon arm64 and Intel amd64).

Installation

1. Download the latest installer for your platform from the Releases page on github.com:
	• Windows: .exe installer or portable .zip
	• macOS: .dmg disk image (drag Post to your Applications folder)
2. Launch Post and sign in using your email address for automatic JMAP/IMAP discovery, or enter your server details manually.

Building Locally from Source


Build Requirements

• Go (v1.22+)
• Node.js (v20+) and npm
• Wails CLI (go install github.com)
• Platform Compilers:
	• Windows: TDM-GCC / MinGW-w64 or MSVC build tools
	• macOS: Xcode Command Line Tools (xcode-select --install)

Development & Production Commands

bash
# Navigate to the shared desktop directory
cd windows

# Run in live development mode
wails dev

# Build production binary for Windows
wails build -platform windows/amd64

# Build universal production app & DMG for macOS
wails build -platform darwin/universal
Use code with caution.
Compiled binaries and bundles are output to windows/build/bin/.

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
