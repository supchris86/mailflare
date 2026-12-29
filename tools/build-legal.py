#!/usr/bin/env python3
"""Builds Post's Privacy Policy and Terms of Service (worker/legal/privacy.html, terms.html).

The pages are served by worker/legal.js at mail.williamsfyi.com/privacy and /terms. Edit the text here and run
`python3 tools/build-legal.py`; the style lives in worker/legal/style.txt (inlined by legal.js).
"""
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "worker" / "legal"
EFFECTIVE = "December 28, 2026"

# Material-style icons (24px paths).
I = {
    "shield": "M12 1 3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4zm-2 16-4-4 1.41-1.41L10 14.17l6.59-6.59L18 9l-8 8z",
    "block": "M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zM4 12c0-4.42 3.58-8 8-8 1.85 0 3.55.63 4.9 1.69L5.69 16.9A7.9 7.9 0 0 1 4 12zm8 8c-1.85 0-3.55-.63-4.9-1.69L18.31 7.1A7.9 7.9 0 0 1 20 12c0 4.42-3.58 8-8 8z",
    "devices": "M4 6h18V4H4c-1.1 0-2 .9-2 2v11H0v3h14v-3H4V6zm19 2h-6c-.55 0-1 .45-1 1v10c0 .55.45 1 1 1h6c.55 0 1-.45 1-1V9c0-.55-.45-1-1-1zm-1 9h-4v-7h4v7z",
    "key": "M12.65 10A5.99 5.99 0 0 0 7 6c-3.31 0-6 2.69-6 6s2.69 6 6 6a5.99 5.99 0 0 0 5.65-4H17v4h4v-4h2v-4H12.65zM7 14c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2z",
    "database": "M12 3C7.58 3 4 4.79 4 7v10c0 2.21 3.59 4 8 4s8-1.79 8-4V7c0-2.21-3.58-4-8-4zm6 14c0 .5-2.13 2-6 2s-6-1.5-6-2v-2.23c1.61.78 3.72 1.23 6 1.23s4.39-.45 6-1.23V17zm0-4.55c-1.3.95-3.63 1.55-6 1.55s-4.7-.6-6-1.55V9.64c1.47.83 3.61 1.36 6 1.36s4.53-.53 6-1.36v2.81zM12 9C8.13 9 6 7.5 6 7s2.13-2 6-2 6 1.5 6 2-2.13 2-6 2z",
    "chat": "M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zM6 9h12v2H6V9zm8 5H6v-2h8v2zm4-6H6V6h12v2z",
    "bell": "M12 22c1.1 0 2-.9 2-2h-4c0 1.1.9 2 2 2zm6-6v-5c0-3.07-1.63-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68C7.64 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2z",
    "sparkle": "M19 9l1.25-2.75L23 5l-2.75-1.25L19 1l-1.25 2.75L15 5l2.75 1.25L19 9zm-7.5.5L9 4 6.5 9.5 1 12l5.5 2.5L9 20l2.5-5.5L17 12l-5.5-2.5zM19 15l-1.25 2.75L15 19l2.75 1.25L19 23l1.25-2.75L23 19l-2.75-1.25L19 15z",
    "image": "M21 19V5c0-1.1-.9-2-2-2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2zM8.5 13.5l2.5 3.01L14.5 12l4.5 6H5l3.5-4.5z",
    "share": "M18 16.08c-.76 0-1.44.3-1.96.77L8.91 12.7c.05-.23.09-.46.09-.7s-.04-.47-.09-.7l7.05-4.11c.54.5 1.25.81 2.04.81 1.66 0 3-1.34 3-3s-1.34-3-3-3-3 1.34-3 3c0 .24.04.47.09.7L8.04 9.81C7.5 9.31 6.79 9 6 9c-1.66 0-3 1.34-3 3s1.34 3 3 3c.79 0 1.5-.31 2.04-.81l7.12 4.16c-.05.21-.08.43-.08.65 0 1.61 1.31 2.92 2.92 2.92s2.92-1.31 2.92-2.92-1.31-2.92-2.92-2.92z",
    "lock": "M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm-6 9c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2zm3.1-9H8.9V6c0-1.71 1.39-3.1 3.1-3.1s3.1 1.39 3.1 3.1v2z",
    "delete": "M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z",
    "child": "M12 2a3 3 0 1 1 0 6 3 3 0 0 1 0-6zm9 7h-6v13h-2v-6h-2v6H9V9H3V7h18v2z",
    "history": "M13 3a9 9 0 0 0-9 9H1l3.89 3.89.07.14L9 12H6c0-3.87 3.13-7 7-7s7 3.13 7 7-3.13 7-7 7c-1.93 0-3.68-.79-4.94-2.06l-1.42 1.42A8.95 8.95 0 0 0 13 21a9 9 0 0 0 0-18zm-1 5v5l4.28 2.54.72-1.21-3.5-2.08V8H12z",
    "help": "M20 2H4c-1.1 0-1.99.9-1.99 2L2 22l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm-7 12h-2v-2h2v2zm0-4h-2V6h2v4z",
    "check": "M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z",
    "close": "M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z",
    "person": "M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z",
    "gavel": "M1 21h12v2H1v-2zM5.24 8.07l2.83-2.83 14.14 14.14-2.83 2.83L5.24 8.07zM12.32 1l5.66 5.66-2.83 2.83-5.66-5.66L12.32 1zM3.83 9.48l5.66 5.66-2.83 2.83L1 12.31l2.83-2.83z",
    "link": "M3.9 12c0-1.71 1.39-3.1 3.1-3.1h4V7H7c-2.76 0-5 2.24-5 5s2.24 5 5 5h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1zM8 13h8v-2H8v2zm9-6h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1s-1.39 3.1-3.1 3.1h-4V17h4c2.76 0 5-2.24 5-5s-2.24-5-5-5z",
    "folder": "M10 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z",
    "code": "M9.4 16.6 4.8 12l4.6-4.6L8 6l-6 6 6 6 1.4-1.4zm5.2 0 4.6-4.6-4.6-4.6L16 6l6 6-6 6-1.4-1.4z",
    "cloud": "M19.35 10.04A7.49 7.49 0 0 0 12 4C9.11 4 6.6 5.64 5.35 8.04A5.99 5.99 0 0 0 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96z",
    "warning": "M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z",
    "mail": "M20 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 4-8 5-8-5V6l8 5 8-5v2z",
    "brain": "M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 17.93V18h-2v1.93A8 8 0 0 1 4.07 13H6v-2H4.07A8 8 0 0 1 11 4.07V6h2V4.07A8 8 0 0 1 19.93 11H18v2h1.93A8 8 0 0 1 13 19.93zM12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z",
    "handshake": "M16.48 10.41c-.39.39-1.04.39-1.43 0l-4.47-4.46-7.05 7.04-.66-.63a3 3 0 0 1 0-4.24l4.24-4.24a3 3 0 0 1 4.24 0L16.48 9c.39.39.39 1.02 0 1.41zm.7-2.12c.78.78.78 2.05 0 2.83-1.27 1.27-2.61.22-2.83 0l-3.76-3.76-5.57 5.57a.996.996 0 0 0 0 1.41c.39.39 1.02.39 1.42 0l4.62-4.62.71.71-4.62 4.62a.996.996 0 0 0 0 1.41c.39.39 1.02.39 1.42 0l4.62-4.62.71.71-4.62 4.62a.996.996 0 0 0 0 1.41c.39.39 1.02.39 1.41 0l4.62-4.62.71.71-4.62 4.62a.996.996 0 0 0 0 1.41c.39.39 1.02.39 1.41 0l8.32-8.34a3 3 0 0 0 0-4.24l-4.24-4.24a3 3 0 0 0-4.18-.06l4.47 4.47z",
}


def svg(name, cls=""):
    return f'<svg class="{cls}" viewBox="0 0 24 24" aria-hidden="true"><path d="{I[name]}"/></svg>'


def items(kind, lines):
    icon = {"yes": "check", "no": "close"}[kind]
    return f'<ul class="ticks {kind}">' + "".join(f"<li>{svg(icon)}<span>{l}</span></li>" for l in lines) + "</ul>"


def bullets(lines):
    return "<ul>" + "".join(f"<li>{l}</li>" for l in lines) + "</ul>"


def page(kind, title, desc, eyebrow, headline, lede, highlights, sections):
    nav = "".join(
        f'<a href="#{sid}">{svg(icon)}<span>{name}</span></a>' for sid, icon, tone, name, _ in sections
    )
    hl = "".join(
        f'<div class="hl tone-{tone}"><div class="tile">{svg(icon)}</div><h3>{h}</h3><p>{p}</p></div>'
        for icon, tone, h, p in highlights
    )
    body = "".join(
        f'<section class="sec" id="{sid}"><div class="sec-head"><div class="tile tone-{tone}">{svg(icon)}</div>'
        f'<h2>{name}</h2></div><div class="sec-body">{html}</div></section>'
        for sid, icon, tone, name, html in sections
    )
    on = lambda k: ' class="on" aria-current="page"' if k == kind else ""
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>{title} · Post</title>
<meta name="description" content="{desc}">
<meta name="referrer" content="no-referrer">
<meta name="theme-color" content="#0e0f12" media="(prefers-color-scheme: dark)">
<meta name="theme-color" content="#f7f8fb" media="(prefers-color-scheme: light)">
<link rel="icon" href="/legal/icon.png?v=2">
<link rel="preload" href="/legal/geist.woff2" as="font" type="font/woff2" crossorigin>
<style>/*STYLE*/</style>
</head>
<body>
<div class="glow" aria-hidden="true"></div>
<header class="top"><div class="wrap bar">
  <a class="brand" href="/privacy"><img src="/legal/icon.png?v=2" alt="" width="36" height="36"><span>Post</span></a>
  <nav class="tabs" aria-label="Pages">
    <a href="/privacy"{on("privacy")}>{svg("shield")}<span>Privacy</span></a>
    <a href="/terms"{on("terms")}>{svg("gavel")}<span>Terms</span></a>
    <a class="open" href="/">{svg("mail")}<span>Open Mailflare</span></a>
  </nav>
</div></header>

<section class="hero wrap">
  <span class="eyebrow">{svg("shield" if kind == "privacy" else "gavel")}{eyebrow}</span>
  <h1>{headline}</h1>
  <p class="lede">{lede}</p>
  <p class="updated">{svg("history")}Effective {EFFECTIVE}</p>
  <div class="hls">{hl}</div>
</section>

<div class="wrap layout">
  <aside class="toc"><nav aria-label="On this page"><p class="toc-title">On this page</p>{nav}</nav></aside>
  <main>{body}</main>
</div>

<footer class="foot"><div class="wrap">
  <a class="brand small" href="/privacy"><img src="/legal/icon.png?v=2" alt="" width="26" height="26"><span>Post</span></a>
  <span class="muted">Email for Windows, Mac and Android · williamsfyi.com</span>
  <span class="links"><a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="https://github.com/supchris86/mailflare" rel="noopener">Source</a></span>
</div></footer>
</body>
</html>
"""


GH = '<a href="https://github.com/supchris86/mailflare/issues" rel="noopener">github.com/supchris86/mailflare/issues</a>'

privacy = page(
    "privacy",
    "Privacy Policy",
    "How Post (for Windows, Mac and Android) and Mailflare at mail.williamsfyi.com handle your email, texts and Google account data.",
    "Privacy Policy",
    'Your mail stays between you and <em>your mail server</em>.',
    "Post is an email app for Windows, Mac and Android. Mailflare is the family's own mail service at mail.williamsfyi.com that Post and its web apps connect to. Here's what they handle, where it goes, and how to remove it.",
    [
        ("block", "rose", "No ads, no tracking", "No advertising, analytics or tracking pixels. Your data is never sold or shared."),
        ("devices", "blue", "Your accounts, directly", "Gmail and other mailboxes you add to Post are reached straight from your own device."),
        ("brain", "violet", "Never trains AI", "None of your mail, texts or Google data is used to train AI models."),
    ],
    [
        ("covers", "devices", "blue", "What this covers", bullets([
            "<strong>Post for Windows</strong> and <strong>Post for Mac</strong>, the desktop apps.",
            "<strong>Post for Android</strong>, with Post Calendar and Post Contacts.",
            "<strong>Mailflare at mail.williamsfyi.com</strong> and the apps inside it: Mail, Calendar, Drive, Contacts, Messages, Packages, Clock and Tasks &amp; Notes, in a browser or installed as a web app.",
        ]) + "<p>Other mail servers you connect Post to (such as Gmail, Outlook.com or iCloud) keep your mail under their own privacy policies.</p>"),
        ("never", "block", "rose", "What we never do", items("no", [
            "Show ads, or use analytics, trackers or fingerprinting.",
            "Sell, rent or share your data with data brokers, advertisers or anyone else.",
            "Use your mail, texts, contacts or Google data to train AI or machine-learning models.",
            "Let anyone read your mail, except as described under Sharing below.",
        ])),
        ("google", "key", "amber", "Google account data", """
<p>Post for Windows and Post for Mac can add a Gmail account with <strong>Sign in with Google</strong>. Google then asks you to allow Post full access to Gmail (the <code>https://mail.google.com/</code> permission). Post asks for this because it's a full email app: it needs it to read, search, organize, send and delete your Gmail mail the way you tell it to.</p>
<div class="split">
  <div class="panel"><h3>How Post uses it</h3>""" + bullets([
            "Shows your Gmail messages, folders and labels, and lets you read, reply, send, move, archive and delete them.",
            "Downloads mail to your computer so you can read it offline and get notified of new mail.",
            "Does nothing with your Gmail data that you didn't ask for by using the app.",
        ]) + """</div>
  <div class="panel"><h3>Where it's kept</h3>""" + bullets([
            "Post talks to Google directly from your computer. Your Gmail data and the tokens Google gives Post are kept <strong>only on your computer</strong>, protected by Windows Credential Manager or the macOS Keychain.",
            "Your Google password is entered on Google's own page. Post never sees or stores it.",
            "Gmail data is never sent to Mailflare, the developer, or any other server.",
        ]) + """</div>
</div>
<div class="callout"><div class="tile tone-green">""" + svg("shield") + """</div><div>
<h3>Limited Use</h3>
<p>Post's use and transfer of information received from Google APIs adheres to the <a href="https://developers.google.com/terms/api-services-user-data-policy" rel="noopener">Google API Services User Data Policy</a>, including the Limited Use requirements.</p>""" + items("yes", [
            "Google data is used only to provide and improve the email features you use in Post.",
            "It isn't transferred to anyone, except as needed for those features (such as sending your email to its recipients), to comply with the law, or with your explicit permission.",
            "It's never used or transferred for advertising, never sold, and never used to build profiles or for credit decisions.",
            "No person reads it, unless you ask for help with a specific message and agree, it's needed for security, or the law requires it.",
            "It's never used to train AI or machine-learning models.",
        ]) + """</div></div>
<h3>Removing access</h3>
<p>Remove the account in Post (Settings → Account) to delete its mail and tokens from your computer. You can also take away Post's access at any time at <a href="https://myaccount.google.com/permissions" rel="noopener">myaccount.google.com/permissions</a>.</p>"""),
        ("data", "database", "blue", "Data we handle", """
<div class="rows">
  <div class="row"><div class="tile sm tone-blue">""" + svg("mail") + """</div><div><h3>Email, folders and attachments</h3><p>To show, search, send and organize your mail. Kept on your mail server (Mailflare, or the provider you added), with a copy on your device for offline use.</p></div></div>
  <div class="row"><div class="tile sm tone-amber">""" + svg("lock") + """</div><div><h3>Sign-in details</h3><p>To keep you signed in. Kept on your device in the system's secure store. Passwords for other mailboxes never leave your device.</p></div></div>
  <div class="row"><div class="tile sm tone-violet">""" + svg("folder") + """</div><div><h3>Calendar, contacts, files, tasks and notes</h3><p>For Calendar, Contacts, Drive and Tasks &amp; Notes. Kept on Mailflare, with copies on your devices.</p></div></div>
  <div class="row"><div class="tile sm tone-green">""" + svg("chat") + """</div><div><h3>Text messages</h3><p>To show your Google Messages texts on a computer. Kept on Mailflare's own server, linked to your phone (see Messages).</p></div></div>
  <div class="row"><div class="tile sm tone-rose">""" + svg("cloud") + """</div><div><h3>Shipping emails</h3><p>For Packages, to track deliveries. Kept on Mailflare; tracking numbers may be checked with the carrier.</p></div></div>
  <div class="row"><div class="tile sm tone-slate">""" + svg("person") + """</div><div><h3>Settings and preferences</h3><p>To remember how you like the apps. Kept on your device, and on Mailflare for settings shared between devices.</p></div></div>
</div>"""),
        ("messages", "chat", "green", "Messages", "<p>Messages shows the texts from your Android phone's Google Messages on your computer, much like Google's own Messages for web. Pairing links your phone's Google Messages to a bridge running on Mailflare's own server. Your texts, the people you text with and their pictures pass through that server so Post and the web app can show them, and aren't shared with anyone else.</p><p>Unpair in Messages, or in Google Messages on your phone under Device pairing, to end the link.</p>"),
        ("notifications", "bell", "amber", "Notifications", bullets([
            "Post for Windows and Mac show notifications on your computer itself.",
            "The web apps can notify you through your browser's push service (Google's, in Chrome). These are encrypted so the push service can't read them.",
            "Mail notifications on Android and Pebble come from the family's own notification server, or wake Post through Google's push service without any email content.",
        ])),
        ("assistant", "sparkle", "violet", "AI Assistant", "<p>If you use the AI Assistant in Mail or Messages, the message or conversation you ask about is sent to the AI service Mailflare is set up to use, only to answer that request, and isn't kept for training. If you don't use the Assistant, nothing is sent.</p>"),
        ("images", "image", "slate", "Images in email", "<p>Remote images can tell a sender when and roughly where you opened their email, so Post blocks them until you choose to show them.</p>"),
        ("sharing", "share", "blue", "Sharing", "<p>Your data goes only where it has to for what you asked: to your mail servers, to the people you write to, to push services for notifications (without readable content), to delivery carriers for tracking numbers, and to the AI service when you use the Assistant. It may also be disclosed if the law requires it. Nothing else.</p>"),
        ("security", "lock", "green", "Security", items("yes", [
            "All connections use HTTPS or TLS.",
            "Data on your devices stays in the apps' private storage; sign-in secrets are in the system's secure store.",
            "Mailflare requires your own sign-in, with two-step verification available.",
        ])),
        ("deleting", "delete", "rose", "Keeping and deleting your data", bullets([
            "Data on a device stays until you remove the account, sign out, or uninstall the app.",
            "Data on Mailflare stays until you delete it there, or ask for your account to be removed.",
            "Mail in other providers' mailboxes stays with them; delete it in Post or with that provider.",
        ])),
        ("children", "child", "slate", "Children", "<p>Post and Mailflare aren't directed at children under 13, and don't knowingly collect data from them.</p>"),
        ("changes", "history", "slate", "Changes", "<p>If this policy changes, the new version is posted here with a new effective date. Changes to how data is handled are also mentioned in the apps' release notes.</p>"),
        ("contact", "help", "blue", "Contact", f"<p>Questions about this policy or your data? Open an issue at {GH}.</p>"),
    ],
)

terms = page(
    "terms",
    "Terms of Service",
    "Terms for using Post (for Windows, Mac and Android) and Mailflare at mail.williamsfyi.com.",
    "Terms of Service",
    'Use it kindly, and <em>it\'s yours to use</em>.',
    "These terms cover Post for Windows, Post for Mac, Post for Android (with Post Calendar and Post Contacts), and Mailflare at mail.williamsfyi.com with the apps inside it. By using them, you agree to these terms.",
    [
        ("handshake", "green", "Free to use", "Post is free, with no ads and no subscription."),
        ("code", "blue", "Open source", "The code is public under the GNU GPL v3."),
        ("folder", "violet", "Your content is yours", "Your mail, files and texts stay yours."),
    ],
    [
        ("what", "mail", "blue", "What Post and Mailflare are", "<p>Post is a free email app. Mailflare at mail.williamsfyi.com is a private mail service run for the Williams family and the people they invite. Post can also connect to other mail providers you choose, such as Gmail.</p>"),
        ("account", "person", "amber", "Your account", bullets([
            "Keep your sign-in details to yourself, and turn on two-step verification where you can.",
            "You're responsible for what's sent from your accounts.",
            "Mailflare accounts are by invitation. An account may be suspended or removed if these terms are broken, or if the service shuts down (with notice whenever possible).",
        ])),
        ("use", "block", "rose", "Acceptable use", "<p>Don't use Post or Mailflare to:</p>" + items("no", [
            "Send spam, scams, phishing, or bulk mail people didn't ask for.",
            "Harass, threaten or impersonate anyone.",
            "Send or store anything illegal, or that infringes someone else's rights.",
            "Spread malware, or try to break into, overload or get around the security of Mailflare or anyone else's systems.",
        ])),
        ("services", "link", "violet", "Other services", "<p>When you connect Post to Gmail, Outlook.com, iCloud or another provider, or pair Messages with Google Messages, those services' own terms and policies also apply. Post isn't made or endorsed by Google, Microsoft, Apple or any other provider; their names are used only to say which accounts Post works with.</p>"),
        ("content", "folder", "green", "Your content", '<p>Your mail, files, texts and other content stay yours. Post and Mailflare use them only to provide the features you use, as explained in the <a href="/privacy">Privacy Policy</a>.</p>'),
        ("source", "code", "blue", "Open source", '<p>The source code is published at <a href="https://github.com/supchris86/mailflare" rel="noopener">github.com/supchris86/mailflare</a> under the GNU General Public License, version 3, together with the licenses of the open-source projects it builds on. These terms don\'t limit any rights those licenses give you.</p>'),
        ("availability", "cloud", "slate", "Availability and changes", "<p>Post and Mailflare are free, and may change, gain or lose features, or be unavailable at times, such as during updates or outages. Keep your own copies of anything important.</p>"),
        ("warranty", "warning", "amber", "No warranty", "<p>Post and Mailflare are provided <strong>\u201cas is\u201d and \u201cas available\u201d</strong>, without warranties of any kind, express or implied, including fitness for a particular purpose, reliability, or that mail and messages will always arrive on time or at all. Don't rely on them alone for emergencies.</p>"),
        ("liability", "gavel", "rose", "Limitation of liability", "<p>To the extent the law allows, the developer isn't liable for any indirect, incidental or consequential damages, or for lost data, lost messages or lost profits, arising from your use of Post or Mailflare.</p>"),
        ("changes", "history", "slate", "Changes to these terms", "<p>If these terms change, the new version is posted here with a new effective date. Using Post or Mailflare after a change means you accept the new terms.</p>"),
        ("contact", "help", "blue", "Contact", f"<p>Questions about these terms? Open an issue at {GH}.</p>"),
    ],
)

(OUT / "privacy.html").write_text(privacy)
(OUT / "terms.html").write_text(terms)
print("wrote", OUT / "privacy.html", OUT / "terms.html")
