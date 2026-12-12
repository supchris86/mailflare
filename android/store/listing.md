# Google Play listing — Post

**App name** (30 max): Post – JMAP Email

**Short description** (80 max):
Instant, private email for Mailflare and any JMAP server. No Google needed.

**Full description:**

Post is a modern email app for people who run their own mail, or use a provider that speaks JMAP, the fast open standard for email.

Sign in with your email and password. For Mailflare servers, 2-step verification is built in, and the app gets its own key that you can see and revoke from Mailflare's Settings → Devices. It also works with Fastmail, Stalwart, Cyrus, Apache James and other JMAP servers.

What you get
• A clean, colourful inbox in Material 3 Expressive, with dynamic colour and dark theme
• Conversations grouped together, stars, unread counts and folders
• Swipe to archive or delete, with Undo, and swipe actions you choose
• Search across your mail
• Compose, reply, reply all and forward, with attachments, drafts and Undo send
• Contact suggestions as you type
• Rich HTML email shown safely: no scripts, and images from the web stay hidden until you allow them (per message or per sender)
• Instant new-mail notifications straight from your own server, with no Google services: Post keeps a light connection open (or uses your server's push), and a battery saver mode checks every 15 minutes instead
• One notification per conversation, a sound per account, quiet hours, and up to three quick actions: Reply right from the notification, Archive, Delete or Mark read
• Several accounts, switch from the menu
• Signatures and the name people see, per address
• Vacation auto-reply (on servers that support it)
• Labels: add them to conversations, browse by label, and see them on each email (several per email on servers that allow it, like Fastmail and Stalwart; one on Mailflare)
• Create, rename and delete labels
• End-to-end encryption with Autocrypt (OpenPGP): encrypt to people who share their key, read encrypted mail, and back up your key to your mailbox (on servers that keep mail as written, like Fastmail and Stalwart; not yet on Mailflare)
• Works offline: read cached mail, and changes you make sync when you're back online
• Share files and links into a new email; opens mailto: links

Private by design
• No ads, no tracking, no analytics
• The app talks only to your mail server. There is no Post cloud in between
• Your password is sent only to your server, once, and is never stored for Mailflare sign-ins

Open source under the GNU GPL v3. Built on Ltt.rs by Daniel Gultsch; notifications modelled on Sterna Mail.

**Category:** Communication · **Tags:** Email
**Contact email:** (your support address)
**Privacy policy URL:** https://williamsfyi.com/post/privacy

## Graphics (in this folder)

| Asset | File |
| --- | --- |
| App icon, 512×512 | `icon-512.png` |
| Feature graphic, 1024×500 | `feature-graphic-1024x500.png` |
| Phone screenshots, 1080×1920 | `screenshots/1-inbox.png` … `8-notifications.png` |

## Data safety answers

| Question | Answer |
| --- | --- |
| Does the app collect or share user data? | Collects: Emails and email account (needed for the app to work). Shared: no. |
| Is data encrypted in transit? | Yes (HTTPS only). |
| Can users ask for data to be deleted? | Yes: signing out deletes it from the phone; mail lives on the user's own server. |
| Data types | Personal info → Email address; Messages → Emails. Purpose: App functionality. Not sold, not used for ads. |

The data goes only between the phone and the user's own mail server. Google counts that as "collected" because the app handles it, but no developer server receives it.

## Foreground service declaration (App content → Foreground services)

Type: **Special use**. Description: *"Instant mail: when the user turns on Instant for an account, Post keeps one JMAP EventSource connection open to the user's own mail server so new mail is announced immediately. Self-hosted JMAP servers have no Google push path to the app. The user starts it by adding an account, sees an ongoing notification while it runs, and can switch any account to Battery saver (checks every 15 minutes), which stops it."* Video: a screen recording of Settings → Notifications, switching Instant and Battery saver, and the ongoing notification.

## Content rating

Questionnaire: an email client; users can exchange content with others ("Users can interact"). No other flags.

## Target audience

18+ (general audience; not designed for children).
