# Post — Privacy policy

The published policy is at https://williamsfyi.com/post/privacy (source: `site/post-privacy.html`). This file is a short summary.

*Last updated: December 17, 2026*

Post is an email app. It connects your phone directly to the mail server you sign in to (a Mailflare server, or any other JMAP mail server).

## What the app handles

- **Your email address and password** — sent only to the server you sign in to. For Mailflare servers the app exchanges them for a device key and does not keep your password. For other servers, the password or API token you enter is stored on your phone so the app can stay signed in.
- **Your email** — messages, attachments, folders and contacts are downloaded from your server and kept on your phone so you can read them offline.

## What the app does not do

- No ads, analytics, crash reporting or tracking of any kind.
- No developer server: nothing about you or your mail is sent to the app's developer or any third party.
- No selling or sharing of data.

## Notifications

For instant mail, Post keeps a connection open from your phone to your own mail server; nothing passes through anyone else. When your server supports JMAP push instead, the app registers a push address: those messages go from your server through Google's push service (or a UnifiedPush distributor you choose), are encrypted end to end, and contain no message content.

## Calendar and contacts

Only if you connect them in Settings → Calendar and contacts: Post copies the calendars and contacts from your mail server onto your phone (Android's own calendar and contacts, so your calendar apps and your Pebble's app can show them) and sends changes you make on the phone back to your server. The app password you enter goes only to your mail server and is kept by Android's account manager on your phone. When the calendar or contacts change on a williamsfyi.com server, the service that runs it sends your phone an encrypted wake-up through Google's push service saying only which of the two changed. Disconnecting (or signing out) removes them from the phone; they stay on your server.

## App lock

If you turn on App lock in Settings, Post asks for your fingerprint, face or screen lock through Android's own prompt before it shows your mail. Post never receives your fingerprint, face or PIN: Android only tells it whether you were confirmed. Nothing about it leaves your phone.

## Starting with the phone

Post asks Android to start it when the phone starts, so new mail keeps arriving after a restart. You can turn this off in Settings → Start when the phone starts.

## Images in email

Images hosted on the web are blocked until you choose to show them, because loading them can tell a sender that you opened their email.

## Deleting your data

Sign out of an account in Settings to delete its mail and credentials from your phone. For Mailflare servers, signing out also revokes the app's device key. Uninstalling the app deletes everything it stored. Your mail itself lives on your server.

## Contact

Questions: open an issue at https://github.com/supchris86/mailflare/issues
