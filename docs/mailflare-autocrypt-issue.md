# Mailflare issue: let JMAP clients send and read end-to-end encrypted mail (Autocrypt / OpenPGP)

Ready to file at https://github.com/hieunc229/mailflare/issues/new. Everything below the line is the issue text.

---

**Title:** JMAP: support Autocrypt / OpenPGP (PGP/MIME) mail from clients

### What happens

JMAP clients that do end-to-end encryption on the device (Autocrypt, RFC 3156 PGP/MIME), such as Ltt.rs and apps built on it, can't use it with Mailflare 0.6.0. There are four separate gaps, all in `packages/plugin-app-email/src/jmap/`:

1. **Incoming headers aren't available.** `resolveHeaderProperty()` in `email-objects.ts` only answers `header:Subject/From/To/Cc/Bcc/Message-ID/In-Reply-To/References/Date` from columns and returns `null` for anything else. A client asking for `header:Autocrypt:asRaw` (the sender's public key) never gets it, so it can never learn anyone's key. Inbound mail is retained in R2 (`rawR2Key`, `inbound/…`), so the header is there to read.
2. **Incoming PGP/MIME isn't visible as such.** `buildEmailObject()` builds `bodyStructure` from the stored text/HTML and attachment rows. A `multipart/encrypted; protocol="application/pgp-encrypted"` message shows up as text plus two attachments, so clients can't recognise it and offer to decrypt it.
3. **Outgoing mail is rebuilt, not sent as written.** `createDraft()` (in `emails.ts`) accepts only text/HTML bodies plus attachments in `bodyStructure`, and rejects `multipart/encrypted` with "Unsupported or incomplete draft body structure". It also drops extra headers such as `header:Autocrypt:asRaw`. `Email/import` keeps the raw bytes (`storeRawDraftMime`), but `emailSubmissionSet` in `identities.ts` calls `sendEmail()` with the parsed text, HTML and attachments, so the PGP/MIME structure and the `Autocrypt:` header are lost on the way out.
4. **`Email/query` has no `header` filter** (RFC 8621 §4.4.1). Clients find their key backup (the Autocrypt Setup Message) with `{"header": ["Autocrypt-Setup-Message", "v1"]}`.

### Proposed change

- **Headers from raw mail.** In `resolveHeaderProperty()`, when a header isn't one of the column-backed ones and the row has `rawR2Key`, range-read the header block from R2 (as `routes/messages/[messageId]/authentication/route.ts` already does with `HEADER_SCAN_BYTES`) and return it in the requested form (`asRaw`, `asText`, `:all`). The function becomes async; its one call site in `emailGet` already runs per row. Caching the parsed header block per message for the request avoids repeated reads.
- **Faithful `bodyStructure` for raw mail.** When `bodyStructure` (or `bodyStructure` sub-properties) is requested and the row has `rawR2Key`, build it from the parsed MIME tree (`parseRawMime` in `src/lib/email/parse.ts` already parses the message) instead of the column summary, with `blobId`s that `blobs.ts` can serve (`<emailBlobId>/<partId>`).
- **Send imported drafts verbatim.** When the submitted draft has `rawR2Key` (it came from `Email/import`), send those bytes as-is through a new optional `sendRaw(message: ArrayBuffer, envelope)` on mail connectors. Cloudflare Email Sending (`EmailMessage` takes raw MIME) and Amazon SES (`SendRawEmail`) can do this directly; SMTP can (`raw` in nodemailer). For a connector without `sendRaw` (Resend's HTTP API), return `forbidden` with a clear message rather than silently sending a different message. Then clients can build PGP/MIME themselves and send with `Email/import` + `EmailSubmission/set`, which is RFC 8621's intended path for that.
- **`header` filter.** Support it for the column-backed headers in SQL, and for others by matching against the raw header block within the already-materialised candidate set (bounded like `MATERIALISED_QUERY_LIMIT`).
- **Advertise it.** Add a marker in the session's mail account capability (for example `"urn:mailflare:jmap:raw-mime": {}`) so clients know they can rely on raw send and full headers, and keep encryption off on older servers.

### Why it matters

With these, any standards-following JMAP client can offer end-to-end encryption on Mailflare: the server only ever stores and relays ciphertext, and keys stay on users' devices. Points 1 and 4 are read-only and low risk; point 3 is the one that touches sending and providers.
