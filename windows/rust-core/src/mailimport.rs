//! Post: reading old mail for Import from Outlook and Thunderbird.
//!
//! - Outlook data files (`.pst`, through Microsoft's `outlook-pst` reader): every mail folder, each message rebuilt as a
//!   standard email (the internet headers Outlook kept for received mail, or headers made from its properties for mail
//!   written in Outlook; text and HTML bodies; attachments; attached emails), with read and flagged status.
//! - Thunderbird: the profiles in `%APPDATA%\Thunderbird`, each folder an mbox file (no extension; `X-Mozilla-Status`
//!   carries read, flagged and deleted).
//! - Plain `.mbox` and `.eml` files.
//!
//! Everything is read as a stream, one message at a time, so a several-gigabyte file never sits in memory. Where the
//! messages go is up to the caller (`app::mail_import`).

use std::{
    fs::File,
    io::{self, BufRead, BufReader, Read},
    path::{Path, PathBuf},
    rc::Rc,
};

use base64::Engine as _;

/// One message read from an old mailbox.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Item {
    /// The folder it was in, as a path of names ("Inbox", "Projects/2024").
    pub folder: String,
    pub role: Role,
    /// The whole message (RFC 5322).
    pub eml: Vec<u8>,
    pub read: bool,
    pub flagged: bool,
}

/// What kind of folder a message came from, which decides where it goes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    Inbox,
    Sent,
    Archive,
    Drafts,
    Trash,
    Junk,
    Other,
}

impl Role {
    /// Deleted, junk and draft mail is left out of an import.
    pub fn skipped(self) -> bool {
        matches!(self, Role::Trash | Role::Junk | Role::Drafts)
    }
}

/// The role of a folder by its name (Outlook's and Thunderbird's own names, in English and a few common languages).
pub fn role_for(path: &str) -> Role {
    let last = path.rsplit('/').next().unwrap_or(path).trim().to_lowercase();
    match last.as_str() {
        "inbox" | "posteingang" | "boîte de réception" | "bandeja de entrada" | "posta in arrivo" | "收件箱" => Role::Inbox,
        "sent" | "sent items" | "sent mail" | "sent messages" | "gesendete elemente" | "éléments envoyés" | "elementos enviados"
        | "posta inviata" | "已发送邮件" | "已发送" => Role::Sent,
        "archive" | "archives" | "archiv" => Role::Archive,
        "drafts" | "draft" | "entwürfe" | "brouillons" | "borradores" | "bozze" | "草稿" => Role::Drafts,
        "deleted items" | "trash" | "deleted messages" | "bin" | "gelöschte elemente" | "éléments supprimés"
        | "elementos eliminados" | "posta eliminata" | "已删除邮件" => Role::Trash,
        "junk" | "junk email" | "junk e-mail" | "spam" | "bulk mail" | "junk-e-mail" | "courrier indésirable"
        | "correo no deseado" | "垃圾邮件" => Role::Junk,
        _ => Role::Other,
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// mbox (Thunderbird, and .mbox files)
// ---------------------------------------------------------------------------------------------------------------------

/// Reads an mbox file message by message. `f` returns false to stop.
pub fn read_mbox(path: &Path, folder: &str, f: &mut dyn FnMut(Item) -> bool) -> io::Result<()> {
    read_mbox_from(BufReader::with_capacity(1 << 20, File::open(path)?), folder, f)
}

pub fn read_mbox_from(mut r: impl BufRead, folder: &str, f: &mut dyn FnMut(Item) -> bool) -> io::Result<()> {
    let role = role_for(folder);
    let mut cur: Option<Vec<u8>> = None;
    let mut line = Vec::new();
    let mut prev_blank = true;
    let finish = |msg: Vec<u8>, f: &mut dyn FnMut(Item) -> bool| -> bool {
        let (read, flagged, deleted) = mozilla_status(&msg);
        if deleted || msg.iter().all(u8::is_ascii_whitespace) {
            return true;
        }
        f(Item { folder: folder.to_owned(), role, eml: msg, read, flagged })
    };
    loop {
        line.clear();
        if r.read_until(b'\n', &mut line)? == 0 {
            break;
        }
        if prev_blank && line.starts_with(b"From ") {
            if let Some(msg) = cur.take()
                && !finish(trim_trailing_newline(msg), f)
            {
                return Ok(());
            }
            cur = Some(Vec::new());
            prev_blank = false;
            continue;
        }
        let blank = line == b"\n" || line == b"\r\n";
        if let Some(msg) = cur.as_mut() {
            // mboxrd: a body line ">From " (any number of ">") was escaped; take one ">" away.
            let gt = line.iter().take_while(|&&b| b == b'>').count();
            if gt > 0 && line[gt..].starts_with(b"From ") {
                msg.extend_from_slice(&line[1..]);
            } else {
                msg.extend_from_slice(&line);
            }
        }
        prev_blank = blank;
    }
    if let Some(msg) = cur.take() {
        finish(trim_trailing_newline(msg), f);
    }
    Ok(())
}

/// The blank line mbox puts before the next "From " belongs to the separator, not the message.
fn trim_trailing_newline(mut msg: Vec<u8>) -> Vec<u8> {
    if msg.ends_with(b"\r\n\r\n") {
        msg.truncate(msg.len() - 2);
    } else if msg.ends_with(b"\n\n") {
        msg.truncate(msg.len() - 1);
    }
    msg
}

/// Thunderbird's `X-Mozilla-Status` (hex): read 0x0001, flagged 0x0004, deleted (waiting for compaction) 0x0008.
fn mozilla_status(msg: &[u8]) -> (bool, bool, bool) {
    let head_end = find(msg, b"\r\n\r\n").or_else(|| find(msg, b"\n\n")).unwrap_or(msg.len());
    let head = String::from_utf8_lossy(&msg[..head_end]);
    let Some(v) = head
        .lines()
        .find_map(|l| l.strip_prefix("X-Mozilla-Status:").or_else(|| l.strip_prefix("X-Mozilla-Status :")))
        .and_then(|v| u32::from_str_radix(v.trim(), 16).ok())
    else {
        return (false, false, false);
    };
    (v & 0x1 != 0, v & 0x4 != 0, v & 0x8 != 0)
}

fn find(hay: &[u8], needle: &[u8]) -> Option<usize> {
    hay.windows(needle.len()).position(|w| w == needle)
}

/// A single `.eml` file.
pub fn read_eml(path: &Path, folder: &str) -> io::Result<Item> {
    let mut eml = Vec::new();
    File::open(path)?.read_to_end(&mut eml)?;
    Ok(Item { folder: folder.to_owned(), role: role_for(folder), eml, read: true, flagged: false })
}

// ---------------------------------------------------------------------------------------------------------------------
// Thunderbird profiles
// ---------------------------------------------------------------------------------------------------------------------

/// A mail folder found in a Thunderbird profile.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceFolder {
    /// The account (Thunderbird's folder for it, e.g. `imap.gmail.com` or `Local Folders`).
    pub account: String,
    /// The folder path inside the account ("Inbox", "Work/2024").
    pub folder: String,
    pub file: PathBuf,
    pub bytes: u64,
}

/// The mail folders of every Thunderbird profile on this PC (`%APPDATA%\Thunderbird\Profiles\*`).
pub fn thunderbird_folders() -> Vec<SourceFolder> {
    let Some(base) = dirs::config_dir().map(|d| d.join("Thunderbird")) else { return Vec::new() };
    let mut out = Vec::new();
    for profile in thunderbird_profiles(&base) {
        for (kind, dir) in [("Mail", profile.join("Mail")), ("ImapMail", profile.join("ImapMail"))] {
            let Ok(accounts) = std::fs::read_dir(&dir) else { continue };
            for acc in accounts.flatten() {
                if acc.path().is_dir() {
                    let name = acc.file_name().to_string_lossy().into_owned();
                    let account = if kind == "ImapMail" { name } else if name == "Local Folders" { name } else { format!("{name} (POP)") };
                    scan_mbox_dir(&acc.path(), &account, "", &mut out, 0);
                }
            }
        }
    }
    out.sort_by(|a, b| (a.account.as_str(), a.folder.as_str()).cmp(&(b.account.as_str(), b.folder.as_str())));
    out
}

fn thunderbird_profiles(base: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    if let Ok(ini) = std::fs::read_to_string(base.join("profiles.ini")) {
        let mut relative = true;
        let mut path: Option<String> = None;
        let mut flush = |path: &mut Option<String>, relative: bool| {
            if let Some(p) = path.take() {
                let p = p.replace('/', std::path::MAIN_SEPARATOR_STR);
                found.push(if relative { base.join(p) } else { PathBuf::from(p) });
            }
        };
        for line in ini.lines() {
            let line = line.trim();
            if line.starts_with('[') {
                flush(&mut path, relative);
                relative = true;
            } else if let Some(v) = line.strip_prefix("IsRelative=") {
                relative = v.trim() == "1";
            } else if let Some(v) = line.strip_prefix("Path=") {
                path = Some(v.trim().to_owned());
            }
        }
        flush(&mut path, relative);
    }
    if found.is_empty()
        && let Ok(dirs) = std::fs::read_dir(base.join("Profiles"))
    {
        found.extend(dirs.flatten().map(|d| d.path()).filter(|p| p.is_dir()));
    }
    found.sort();
    found.dedup();
    found.retain(|p| p.is_dir());
    found
}

/// Thunderbird keeps a folder as a file without extension next to its `.msf` index, and its subfolders in `<name>.sbd`.
fn scan_mbox_dir(dir: &Path, account: &str, prefix: &str, out: &mut Vec<SourceFolder>, depth: u8) {
    if depth > 8 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let path = e.path();
        let name = e.file_name().to_string_lossy().into_owned();
        if path.is_dir() {
            if let Some(stem) = name.strip_suffix(".sbd") {
                let sub = if prefix.is_empty() { stem.to_owned() } else { format!("{prefix}/{stem}") };
                scan_mbox_dir(&path, account, &sub, out, depth + 1);
            }
            continue;
        }
        if path.extension().is_some() || name.starts_with('.') || name.eq_ignore_ascii_case("filterlog.html") {
            continue;
        }
        let Ok(meta) = e.metadata() else { continue };
        if meta.len() == 0 {
            continue;
        }
        let folder = if prefix.is_empty() { name.clone() } else { format!("{prefix}/{name}") };
        out.push(SourceFolder { account: account.to_owned(), folder, file: path, bytes: meta.len() });
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Outlook data files (.pst)
// ---------------------------------------------------------------------------------------------------------------------

use outlook_pst::{
    ltp::{prop_context::PropertyValue, table_context::TableContext},
    messaging::{
        attachment::{Attachment as _, AttachmentData, UnicodeAttachment},
        folder::Folder,
        message::{Message, UnicodeMessage},
        store::{Store, UnicodeStore},
    },
    ndb::node_id::NodeId,
};

/// What reading a data file found.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, serde::Serialize)]
pub struct PstCounts {
    pub folders: usize,
    pub messages: usize,
    pub unreadable: usize,
}

/// Reads every mail message of an Outlook data file. `f` returns false to stop.
pub fn read_pst(path: &Path, f: &mut dyn FnMut(Item) -> bool) -> io::Result<PstCounts> {
    let mut counts = PstCounts::default();
    // Unicode files (Outlook 2003 and later) get attachments; old ANSI files are read through the generic store.
    let unicode = outlook_pst::UnicodePstFile::open(path).and_then(|p| UnicodeStore::read(Rc::new(p)));
    let (store, concrete): (Rc<dyn Store>, Option<Rc<UnicodeStore>>) = match unicode {
        Ok(s) => (s.clone() as Rc<dyn Store>, Some(s)),
        Err(_) => (outlook_pst::open_store(path)?, None),
    };
    let root = store.properties().ipm_sub_tree_entry_id()?;
    let root = store.open_folder(&root)?;
    let mut stop = false;
    walk(&store, concrete.as_ref(), &root, "", f, &mut counts, &mut stop, 0);
    Ok(counts)
}

#[allow(clippy::too_many_arguments)]
fn walk(
    store: &Rc<dyn Store>,
    concrete: Option<&Rc<UnicodeStore>>,
    folder: &Rc<dyn Folder>,
    path: &str,
    f: &mut dyn FnMut(Item) -> bool,
    counts: &mut PstCounts,
    stop: &mut bool,
    depth: u8,
) {
    if *stop || depth > 16 {
        return;
    }
    // Mail folders only: Calendar, Contacts, Tasks and Notes have their own container class.
    let class = folder.properties().get(0x3613).and_then(text).unwrap_or_default();
    let is_mail = class.is_empty() || class.starts_with("IPF.Note") || class.starts_with("IPF.Imap");
    if is_mail && !path.is_empty() {
        counts.folders += 1;
        if let Some(table) = folder.contents_table() {
            let role = role_for(path);
            for row in table.rows_matrix() {
                let node = NodeId::from(u32::from(row.id()));
                match message_item(store, concrete, node) {
                    Ok(Some((eml, read, flagged))) => {
                        counts.messages += 1;
                        if !f(Item { folder: path.to_owned(), role, eml, read, flagged }) {
                            *stop = true;
                            return;
                        }
                    }
                    Ok(None) => {}
                    Err(e) => {
                        if counts.unreadable == 0 {
                            tracing::warn!(error = %e, "pst message");
                            #[cfg(test)]
                            eprintln!("first unreadable message: {e:?}");
                        }
                        counts.unreadable += 1;
                    }
                }
            }
        }
    }
    let Some(sub) = folder.hierarchy_table() else { return };
    let ids: Vec<NodeId> = sub.rows_matrix().map(|row| NodeId::from(u32::from(row.id()))).collect();
    for node in ids {
        let Ok(entry) = store.properties().make_entry_id(node) else { continue };
        let Ok(child) = store.open_folder(&entry) else { continue };
        let name = child.properties().display_name().map(|n| n.to_string()).unwrap_or_default();
        let name = name.replace('/', "-");
        let child_path = if path.is_empty() { name } else { format!("{path}/{name}") };
        walk(store, concrete, &child, &child_path, f, counts, stop, depth + 1);
        if *stop {
            return;
        }
    }
}

/// A message as (email bytes, read, flagged), or `None` for items that aren't mail (meeting requests are kept).
fn message_item(store: &Rc<dyn Store>, concrete: Option<&Rc<UnicodeStore>>, node: NodeId) -> io::Result<Option<(Vec<u8>, bool, bool)>> {
    let entry = store.properties().make_entry_id(node)?;
    let (message, attachments): (Rc<dyn Message>, Vec<Part>) = match concrete {
        Some(s) => {
            let m = UnicodeMessage::read(s.clone(), &entry, None)?;
            let parts = unicode_attachments(&m);
            (m as Rc<dyn Message>, parts)
        }
        None => (store.open_message(&entry, None)?, Vec::new()),
    };
    let p = message.properties();
    let class = p.get(0x001A).and_then(text).unwrap_or_default();
    if !(class.is_empty() || class.starts_with("IPM.Note") || class.starts_with("IPM.Schedule.Meeting") || class.starts_with("REPORT.")) {
        return Ok(None);
    }
    let flags = match p.get(0x0E07) {
        Some(PropertyValue::Integer32(v)) => *v,
        _ => 0,
    };
    let read = flags & 0x1 != 0;
    let flagged = matches!(p.get(0x1090), Some(PropertyValue::Integer32(2)));
    let eml = build_eml(message.as_ref(), attachments);
    Ok(Some((eml, read, flagged)))
}

/// An attachment ready for MIME.
struct Part {
    name: String,
    mime: String,
    content_id: String,
    data: Vec<u8>,
    /// An attached email (written as message/rfc822).
    email: bool,
}

fn unicode_attachments(m: &Rc<UnicodeMessage>) -> Vec<Part> {
    let Some(table) = m.attachment_table() else { return Vec::new() };
    let nodes: Vec<NodeId> = table.rows_matrix().map(|row| NodeId::from(u32::from(row.id()))).collect();
    let mut parts = Vec::new();
    for node in nodes {
        let Ok(att) = UnicodeAttachment::read(m.clone(), node, None) else { continue };
        let p = att.properties();
        let name = p.get(0x3707).and_then(text).or_else(|| p.get(0x3704).and_then(text)).unwrap_or_default();
        let mime = p.get(0x370E).and_then(text).unwrap_or_default();
        let content_id = p.get(0x3712).and_then(text).unwrap_or_default();
        match att.data() {
            Some(AttachmentData::Binary(b)) => parts.push(Part {
                name: if name.is_empty() { "attachment".into() } else { name },
                mime: if mime.is_empty() { "application/octet-stream".into() } else { mime },
                content_id,
                data: b.buffer().to_vec(),
                email: false,
            }),
            Some(AttachmentData::Message(inner)) => {
                let title = inner.properties().get(0x0037).and_then(text).unwrap_or_else(|| "message".into());
                parts.push(Part {
                    name: format!("{}.eml", title.chars().filter(|c| !"\\/:*?\"<>|".contains(*c)).collect::<String>()),
                    mime: "message/rfc822".into(),
                    content_id: String::new(),
                    data: build_eml(inner.as_ref(), Vec::new()),
                    email: true,
                });
            }
            None => {}
        }
    }
    parts
}

/// A string property's text.
fn text(v: &PropertyValue) -> Option<String> {
    let s = match v {
        PropertyValue::String8(s) => s.to_string(),
        PropertyValue::Unicode(s) => s.to_string(),
        _ => return None,
    };
    let s = s.trim_end_matches('\0').to_owned();
    (!s.is_empty()).then_some(s)
}

/// FILETIME (100 ns since 1601) as an RFC 5322 date.
fn filetime_date(v: i64) -> Option<String> {
    let secs = v / 10_000_000 - 11_644_473_600;
    let t = jiff::Timestamp::from_second(secs).ok()?;
    Some(t.strftime("%a, %d %b %Y %H:%M:%S +0000").to_string())
}

/// Builds the email for an Outlook message.
fn build_eml(m: &dyn Message, attachments: Vec<Part>) -> Vec<u8> {
    let p = m.properties();
    let mut head = String::new();
    // Received mail keeps its original internet headers; the body parts are rebuilt, so their MIME headers go.
    if let Some(h) = p.get(0x007D).and_then(text) {
        head = strip_mime_headers(&h);
    }
    if head.trim().is_empty() {
        let from_name = p.get(0x0C1A).and_then(text).or_else(|| p.get(0x0042).and_then(text)).unwrap_or_default();
        let from_addr = p
            .get(0x5D01)
            .and_then(text)
            .or_else(|| p.get(0x0C1F).and_then(text))
            .or_else(|| p.get(0x0065).and_then(text))
            .filter(|a| a.contains('@'))
            .unwrap_or_default();
        if !from_addr.is_empty() || !from_name.is_empty() {
            head.push_str(&format!("From: {}\r\n", address(&from_name, &from_addr)));
        }
        let (mut to, mut cc) = (Vec::new(), Vec::new());
        if let Some(table) = m.recipient_table() {
            recipients(table.as_ref(), &mut to, &mut cc);
        }
        if !to.is_empty() {
            head.push_str(&format!("To: {}\r\n", to.join(", ")));
        }
        if !cc.is_empty() {
            head.push_str(&format!("Cc: {}\r\n", cc.join(", ")));
        }
        if let Some(s) = p.get(0x0037).and_then(text) {
            head.push_str(&format!("Subject: {}\r\n", encode_word(&s)));
        }
        let when = match p.get(0x0039).or_else(|| p.get(0x0E06)) {
            Some(PropertyValue::Time(t)) => filetime_date(*t),
            _ => None,
        };
        if let Some(d) = when {
            head.push_str(&format!("Date: {d}\r\n"));
        }
        if let Some(id) = p.get(0x1035).and_then(text) {
            head.push_str(&format!("Message-ID: {id}\r\n"));
        }
    }
    let plain = p.get(0x1000).and_then(text).unwrap_or_default();
    let html = match p.get(0x1013) {
        Some(PropertyValue::Binary(b)) => {
            let cp = match p.get(0x3FDE) {
                Some(PropertyValue::Integer32(c)) => u16::try_from(*c).unwrap_or(65001),
                _ => 65001,
            };
            decode_codepage(b.buffer(), cp)
        }
        Some(v) => text(v).unwrap_or_default(),
        None => String::new(),
    };

    let mut out = String::new();
    out.push_str(head.trim_end_matches(['\r', '\n']));
    out.push_str("\r\nMIME-Version: 1.0\r\n");
    let body = body_part(&plain, &html);
    if attachments.is_empty() {
        out.push_str(&body);
    } else {
        let boundary = "=_post_mixed_7c1f";
        out.push_str(&format!("Content-Type: multipart/mixed; boundary=\"{boundary}\"\r\n\r\n"));
        out.push_str(&format!("--{boundary}\r\n{body}\r\n"));
        for a in attachments {
            out.push_str(&format!("--{boundary}\r\n"));
            if a.email {
                out.push_str("Content-Type: message/rfc822\r\n");
                out.push_str(&format!("Content-Disposition: attachment; filename=\"{}\"\r\n\r\n", param(&a.name)));
                out.push_str(&String::from_utf8_lossy(&a.data));
                out.push_str("\r\n");
                continue;
            }
            out.push_str(&format!("Content-Type: {}; name=\"{}\"\r\n", a.mime, param(&a.name)));
            out.push_str("Content-Transfer-Encoding: base64\r\n");
            if !a.content_id.is_empty() {
                out.push_str(&format!("Content-ID: <{}>\r\n", a.content_id.trim_matches(['<', '>'])));
                out.push_str(&format!("Content-Disposition: inline; filename=\"{}\"\r\n\r\n", param(&a.name)));
            } else {
                out.push_str(&format!("Content-Disposition: attachment; filename=\"{}\"\r\n\r\n", param(&a.name)));
            }
            out.push_str(&wrap_base64(&a.data));
        }
        out.push_str(&format!("--{boundary}--\r\n"));
    }
    out.into_bytes()
}

/// The text and HTML bodies as one MIME part (with its headers).
fn body_part(plain: &str, html: &str) -> String {
    let part = |kind: &str, s: &str| {
        format!("Content-Type: text/{kind}; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n{}", wrap_base64(s.as_bytes()))
    };
    match (plain.trim().is_empty(), html.trim().is_empty()) {
        (_, true) => part("plain", plain),
        (true, false) => part("html", html),
        (false, false) => {
            let b = "=_post_alt_3e9a";
            format!(
                "Content-Type: multipart/alternative; boundary=\"{b}\"\r\n\r\n--{b}\r\n{}\r\n--{b}\r\n{}\r\n--{b}--\r\n",
                part("plain", plain),
                part("html", html)
            )
        }
    }
}

fn recipients(table: &dyn TableContext, to: &mut Vec<String>, cc: &mut Vec<String>) {
    let context = table.context();
    let cols = context.columns();
    for row in table.rows_matrix() {
        let Ok(values) = row.columns(context) else { continue };
        let get = |id: u16| -> Option<PropertyValue> {
            let i = cols.iter().position(|c| c.prop_id() == id)?;
            let v = values.get(i)?.as_ref()?;
            table.read_column(v, cols[i].prop_type()).ok()
        };
        let kind = match get(0x0C15) {
            Some(PropertyValue::Integer32(k)) => k,
            _ => 1,
        };
        let name = get(0x3001).as_ref().and_then(text).unwrap_or_default();
        let addr = get(0x39FE)
            .as_ref()
            .and_then(text)
            .or_else(|| get(0x3003).as_ref().and_then(text))
            .filter(|a| a.contains('@'))
            .unwrap_or_default();
        if name.is_empty() && addr.is_empty() {
            continue;
        }
        let a = address(&name, &addr);
        match kind {
            2 => cc.push(a),
            3 => {}
            _ => to.push(a),
        }
    }
}

/// `"Name" <addr>` with the name encoded when it isn't plain ASCII.
fn address(name: &str, addr: &str) -> String {
    match (name.trim().is_empty(), addr.is_empty()) {
        (_, true) => encode_word(name),
        (true, false) => format!("<{addr}>"),
        _ if name.is_ascii() => format!("\"{}\" <{addr}>", name.replace(['"', '\\'], "")),
        _ => format!("{} <{addr}>", encode_word(name)),
    }
}

/// RFC 2047 encoded word for non-ASCII header text.
fn encode_word(s: &str) -> String {
    if s.is_ascii() && !s.contains(['\r', '\n']) {
        return s.to_owned();
    }
    format!("=?utf-8?B?{}?=", base64::engine::general_purpose::STANDARD.encode(s.replace(['\r', '\n'], " ")))
}

fn param(s: &str) -> String {
    if s.is_ascii() { s.replace(['"', '\\', '\r', '\n'], "") } else { encode_word(s) }
}

fn wrap_base64(data: &[u8]) -> String {
    let b = base64::engine::general_purpose::STANDARD.encode(data);
    let mut out = String::with_capacity(b.len() + b.len() / 76 * 2 + 2);
    for chunk in b.as_bytes().chunks(76) {
        out.push_str(std::str::from_utf8(chunk).unwrap_or_default());
        out.push_str("\r\n");
    }
    out
}

/// Original headers without the MIME ones (the body is rebuilt) and with CRLF line ends.
pub fn strip_mime_headers(h: &str) -> String {
    let mut out = String::new();
    let mut skipping = false;
    for line in h.lines() {
        let folded = line.starts_with([' ', '\t']);
        if !folded {
            // Outlook puts "Microsoft Mail Internet Headers Version 2.0" first; that and any other line that isn't
            // "Name: value" (a name of printable characters without spaces) is not a header.
            let (name, has_colon) = match line.split_once(':') {
                Some((n, _)) => (n.trim().to_ascii_lowercase(), true),
                None => (String::new(), false),
            };
            let valid = has_colon && !name.is_empty() && name.bytes().all(|b| (b'!'..=b'~').contains(&b));
            skipping = !valid || name.starts_with("content-") || name == "mime-version";
        }
        if !skipping && !line.is_empty() {
            out.push_str(line);
            out.push_str("\r\n");
        }
    }
    out
}

/// HTML stored with a Windows code page (Outlook's PR_HTML), as text.
fn decode_codepage(bytes: &[u8], cp: u16) -> String {
    let enc = match cp {
        65001 => encoding_rs::UTF_8,
        1252 | 20127 | 28591 => encoding_rs::WINDOWS_1252,
        1250 => encoding_rs::WINDOWS_1250,
        1251 => encoding_rs::WINDOWS_1251,
        1253 => encoding_rs::WINDOWS_1253,
        1254 => encoding_rs::WINDOWS_1254,
        1255 => encoding_rs::WINDOWS_1255,
        1256 => encoding_rs::WINDOWS_1256,
        1257 => encoding_rs::WINDOWS_1257,
        1258 => encoding_rs::WINDOWS_1258,
        932 => encoding_rs::SHIFT_JIS,
        936 => encoding_rs::GBK,
        949 => encoding_rs::EUC_KR,
        950 => encoding_rs::BIG5,
        28592 => encoding_rs::ISO_8859_2,
        _ => encoding_rs::UTF_8,
    };
    enc.decode(bytes).0.into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mbox_messages_status_and_escapes() {
        let mbox = b"From - Mon Jan 1 00:00:00 2024\nX-Mozilla-Status: 0001\nSubject: one\n\nhello\n>From the start\n\nFrom - Tue\nX-Mozilla-Status: 0008\nSubject: gone\n\nbye\n\nFrom - Wed\nX-Mozilla-Status: 0004\nSubject: three\n\nlast\n";
        let mut got = Vec::new();
        read_mbox_from(&mbox[..], "Inbox", &mut |i| {
            got.push(i);
            true
        })
        .unwrap();
        assert_eq!(got.len(), 2, "deleted message skipped");
        assert!(got[0].read && !got[0].flagged);
        assert!(String::from_utf8_lossy(&got[0].eml).contains("\nFrom the start"));
        assert!(!got[1].read && got[1].flagged);
        assert_eq!(got[0].role, Role::Inbox);
    }

    #[test]
    fn roles() {
        assert_eq!(role_for("Sent Items"), Role::Sent);
        assert_eq!(role_for("Work/Deleted Items"), Role::Trash);
        assert_eq!(role_for("Projects"), Role::Other);
        assert!(role_for("Junk Email").skipped());
    }

    #[test]
    fn headers_lose_mime_parts() {
        let h = "Microsoft Mail Internet Headers Version 2.0\r\nReceived: from x\r\n by y\r\nContent-Type: multipart/mixed;\r\n boundary=\"z\"\r\nSubject: Hi\r\nMIME-Version: 1.0\r\n";
        assert_eq!(strip_mime_headers(h), "Received: from x\r\n by y\r\nSubject: Hi\r\n");
    }

    #[test]
    fn bodies_and_addresses() {
        assert!(body_part("hi", "<p>hi</p>").contains("multipart/alternative"));
        assert!(body_part("", "<p>hi</p>").starts_with("Content-Type: text/html"));
        assert_eq!(address("Ann", "a@x.org"), "\"Ann\" <a@x.org>");
        assert!(address("Zoë", "z@x.org").starts_with("=?utf-8?B?"));
        assert_eq!(filetime_date(133_485_408_000_000_000).unwrap(), "Mon, 01 Jan 2024 00:00:00 +0000");
    }

    /// `PST_SAMPLE=<file> cargo test -p czlmail-core sample_pst -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn sample_pst() {
        let path = std::env::var("PST_SAMPLE").expect("PST_SAMPLE");
        let mut items = Vec::new();
        let counts = read_pst(std::path::Path::new(&path), &mut |i| {
            items.push(i);
            true
        })
        .unwrap();
        println!("{counts:?}");
        let mut folders: Vec<_> = items.iter().map(|i| (i.folder.clone(), i.role)).collect();
        folders.dedup();
        println!("{folders:?}");
        for i in items.iter().take(2) {
            println!("---- {} read={} ----\n{}", i.folder, i.read, String::from_utf8_lossy(&i.eml).chars().take(1500).collect::<String>());
        }
        let with_att = items.iter().find(|i| String::from_utf8_lossy(&i.eml).contains("multipart/mixed"));
        println!("with attachment: {}", with_att.map(|i| String::from_utf8_lossy(&i.eml).lines().filter(|l| l.starts_with("Content-")).collect::<Vec<_>>().join(" | ")).unwrap_or_default());
        assert!(counts.messages > 0);
    }

    #[test]
    fn reads_an_empty_pst() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/data/Empty.pst");
        if path.exists() {
            let mut n = 0;
            let counts = read_pst(&path, &mut |_| {
                n += 1;
                true
            })
            .unwrap();
            assert_eq!(counts.messages, n);
        }
    }
}
