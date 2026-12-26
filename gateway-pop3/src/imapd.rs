//! The IMAP side of a POP3 account: a small IMAP4rev1 server on localhost that the accounts gateway signs in to like
//! any IMAP server. It covers what the gateway's client uses: LIST (SPECIAL-USE), STATUS, SELECT/EXAMINE, UID
//! FETCH/STORE/SEARCH/COPY/MOVE/EXPUNGE, APPEND (UIDPLUS), CREATE/RENAME/DELETE and IDLE.

use std::collections::HashSet;
use std::sync::Arc;

use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;

use crate::accounts::{self, Account};
use crate::mime;
use crate::store::{self, FlagMode, Msg};

const CAPS: &str = "IMAP4rev1 LITERAL+ UIDPLUS MOVE IDLE UNSELECT ENABLE ID NAMESPACE SPECIAL-USE";
const MAX_LINE: usize = 64 * 1024;
const MAX_LITERAL: usize = 64 * 1024 * 1024;

#[derive(Debug, Clone)]
enum Tok {
    Atom(String),
    Str(Vec<u8>),
    List(Vec<Tok>),
}

impl Tok {
    fn text(&self) -> String {
        match self {
            Tok::Atom(s) => s.clone(),
            Tok::Str(b) => String::from_utf8_lossy(b).into_owned(),
            Tok::List(_) => String::new(),
        }
    }
    fn upper(&self) -> String {
        self.text().to_ascii_uppercase()
    }
}

struct Selected {
    name: String,
    read_only: bool,
    /// UIDs in sequence order, as this session knows them.
    uids: Vec<u32>,
}

struct Session {
    out: tokio::io::WriteHalf<TcpStream>,
    acct: Option<Arc<Account>>,
    sel: Option<Selected>,
}

pub async fn serve(stream: TcpStream) {
    let (r, w) = tokio::io::split(stream);
    let mut reader = BufReader::new(r);
    let mut s = Session { out: w, acct: None, sel: None };
    if s.send(format!("* OK [CAPABILITY {CAPS}] Post POP3 store ready\r\n").as_bytes()).await.is_err() {
        return;
    }
    loop {
        let Some((line, lits)) = read_command(&mut reader, &mut s.out).await else { return };
        let toks = tokenize(&line, &lits);
        if toks.is_empty() {
            continue;
        }
        let tag = toks[0].text();
        if toks.len() < 2 {
            let _ = s.send(format!("{tag} BAD missing command\r\n").as_bytes()).await;
            continue;
        }
        let cmd = toks[1].upper();
        let args = &toks[2..];
        let res = s.dispatch(&tag, &cmd, args, &mut reader).await;
        match res {
            Ok(Flow::Continue) => {}
            Ok(Flow::Close) => return,
            Err(_) => return,
        }
    }
}

enum Flow {
    Continue,
    Close,
}

type R = std::io::Result<Flow>;

/// Reads a command line, with its literals ({n} and {n+}); literals become \0<index>\0 in the line.
async fn read_command<Rd: tokio::io::AsyncRead + Unpin>(reader: &mut BufReader<Rd>, out: &mut tokio::io::WriteHalf<TcpStream>) -> Option<(Vec<u8>, Vec<Vec<u8>>)> {
    let mut line = Vec::new();
    let mut lits = Vec::new();
    loop {
        let mut chunk = Vec::new();
        let n = reader.read_until(b'\n', &mut chunk).await.ok()?;
        if n == 0 {
            return None;
        }
        if chunk.len() > MAX_LINE {
            return None;
        }
        while chunk.last().is_some_and(|b| *b == b'\n' || *b == b'\r') {
            chunk.pop();
        }
        // A literal at the end: {n} or {n+}.
        if chunk.last() == Some(&b'}') {
            if let Some(open) = chunk.iter().rposition(|b| *b == b'{') {
                let spec = String::from_utf8_lossy(&chunk[open + 1..chunk.len() - 1]).to_string();
                let plus = spec.ends_with('+');
                if let Ok(size) = spec.trim_end_matches('+').parse::<usize>() {
                    if size > MAX_LITERAL {
                        return None;
                    }
                    if !plus {
                        out.write_all(b"+ Ready\r\n").await.ok()?;
                        out.flush().await.ok()?;
                    }
                    let mut buf = vec![0u8; size];
                    reader.read_exact(&mut buf).await.ok()?;
                    line.extend_from_slice(&chunk[..open]);
                    line.push(0);
                    line.extend_from_slice(lits.len().to_string().as_bytes());
                    line.push(0);
                    lits.push(buf);
                    continue;
                }
            }
        }
        line.extend_from_slice(&chunk);
        return Some((line, lits));
    }
}

fn tokenize(line: &[u8], lits: &[Vec<u8>]) -> Vec<Tok> {
    let mut i = 0;
    let mut stack: Vec<Vec<Tok>> = vec![Vec::new()];
    while i < line.len() {
        let c = line[i];
        match c {
            b' ' => i += 1,
            b'(' => {
                stack.push(Vec::new());
                i += 1;
            }
            b')' => {
                if stack.len() > 1 {
                    let l = stack.pop().unwrap_or_default();
                    if let Some(top) = stack.last_mut() {
                        top.push(Tok::List(l));
                    }
                }
                i += 1;
            }
            b'"' => {
                i += 1;
                let mut s = Vec::new();
                while i < line.len() && line[i] != b'"' {
                    if line[i] == b'\\' && i + 1 < line.len() {
                        i += 1;
                    }
                    s.push(line[i]);
                    i += 1;
                }
                i += 1;
                if let Some(top) = stack.last_mut() {
                    top.push(Tok::Str(s));
                }
            }
            0 => {
                i += 1;
                let start = i;
                while i < line.len() && line[i] != 0 {
                    i += 1;
                }
                let idx: usize = String::from_utf8_lossy(&line[start..i]).parse().unwrap_or(usize::MAX);
                i += 1;
                if let Some(top) = stack.last_mut() {
                    top.push(Tok::Str(lits.get(idx).cloned().unwrap_or_default()));
                }
            }
            _ => {
                let start = i;
                let mut depth = 0;
                while i < line.len() {
                    let b = line[i];
                    if b == b'[' {
                        depth += 1;
                    } else if b == b']' {
                        depth -= 1;
                    } else if depth <= 0 && (b == b' ' || b == b'(' || b == b')') {
                        break;
                    }
                    i += 1;
                }
                let a = String::from_utf8_lossy(&line[start..i]).into_owned();
                if let Some(top) = stack.last_mut() {
                    top.push(Tok::Atom(a));
                }
            }
        }
    }
    while stack.len() > 1 {
        let l = stack.pop().unwrap_or_default();
        if let Some(top) = stack.last_mut() {
            top.push(Tok::List(l));
        }
    }
    stack.pop().unwrap_or_default()
}

/// A sequence or UID set: ranges, with '*' as `max`.
fn parse_set(s: &str, max: u32) -> Vec<(u32, u32)> {
    let mut out = Vec::new();
    for part in s.split(',') {
        let val = |v: &str| if v == "*" { Some(max) } else { v.parse::<u32>().ok() };
        if let Some((a, b)) = part.split_once(':') {
            if let (Some(a), Some(b)) = (val(a), val(b)) {
                out.push((a.min(b), a.max(b)));
            }
        } else if let Some(a) = val(part) {
            out.push((a, a));
        }
    }
    out
}

fn in_set(set: &[(u32, u32)], n: u32) -> bool {
    set.iter().any(|(a, b)| n >= *a && n <= *b)
}

fn is_set_atom(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit() || b == b':' || b == b',' || b == b'*')
}

fn internal_date(ts: i64) -> String {
    let d = chrono::DateTime::from_timestamp(ts, 0).unwrap_or_default();
    d.format("%d-%b-%Y %H:%M:%S +0000").to_string()
}

fn flags_list(f: &[String]) -> String {
    format!("({})", f.join(" "))
}

fn list_strings(t: Option<&Tok>) -> Vec<String> {
    match t {
        Some(Tok::List(l)) => l.iter().map(Tok::text).collect(),
        Some(other) => vec![other.text()],
        None => Vec::new(),
    }
}

fn join_uids(v: &[u32]) -> String {
    v.iter().map(u32::to_string).collect::<Vec<_>>().join(",")
}

impl Session {
    async fn send(&mut self, b: &[u8]) -> std::io::Result<()> {
        self.out.write_all(b).await?;
        self.out.flush().await
    }

    async fn ok(&mut self, tag: &str, text: &str) -> R {
        self.send(format!("{tag} OK {text}\r\n").as_bytes()).await?;
        Ok(Flow::Continue)
    }
    async fn no(&mut self, tag: &str, text: &str) -> R {
        self.send(format!("{tag} NO {text}\r\n").as_bytes()).await?;
        Ok(Flow::Continue)
    }
    async fn bad(&mut self, tag: &str, text: &str) -> R {
        self.send(format!("{tag} BAD {text}\r\n").as_bytes()).await?;
        Ok(Flow::Continue)
    }

    /// Tells the client what changed in the selected folder since it last looked: removed messages (EXPUNGE, only
    /// where that's allowed) and new ones (EXISTS).
    async fn updates(&mut self, allow_expunge: bool) -> std::io::Result<()> {
        let (Some(acct), Some(sel)) = (self.acct.clone(), self.sel.as_mut()) else { return Ok(()) };
        let now: Vec<u32> = {
            let st = acct.store.lock();
            store::find(&st, &sel.name).map(|f| f.msgs.iter().map(|m| m.uid).collect()).unwrap_or_default()
        };
        let now_set: HashSet<u32> = now.iter().copied().collect();
        let mut out = String::new();
        if allow_expunge {
            let mut i = 0;
            while i < sel.uids.len() {
                if now_set.contains(&sel.uids[i]) {
                    i += 1;
                } else {
                    out.push_str(&format!("* {} EXPUNGE\r\n", i + 1));
                    sel.uids.remove(i);
                }
            }
        }
        let known: HashSet<u32> = sel.uids.iter().copied().collect();
        let max_known = sel.uids.iter().copied().max().unwrap_or(0);
        let added: Vec<u32> = now.iter().copied().filter(|u| !known.contains(u) && *u > max_known).collect();
        if !added.is_empty() {
            sel.uids.extend(added);
            out.push_str(&format!("* {} EXISTS\r\n", sel.uids.len()));
        }
        if !out.is_empty() {
            self.send(out.as_bytes()).await?;
        }
        Ok(())
    }

    async fn dispatch<Rd: tokio::io::AsyncRead + Unpin>(&mut self, tag: &str, cmd: &str, args: &[Tok], reader: &mut BufReader<Rd>) -> R {
        match cmd {
            "CAPABILITY" => {
                self.send(format!("* CAPABILITY {CAPS}\r\n").as_bytes()).await?;
                return self.ok(tag, "CAPABILITY completed").await;
            }
            "NOOP" | "CHECK" => {
                self.updates(true).await?;
                return self.ok(tag, "done").await;
            }
            "LOGOUT" => {
                self.send(b"* BYE logging out\r\n").await?;
                self.ok(tag, "LOGOUT completed").await?;
                return Ok(Flow::Close);
            }
            "ID" => {
                self.send(b"* ID (\"name\" \"Post POP3 store\")\r\n").await?;
                return self.ok(tag, "ID completed").await;
            }
            "ENABLE" => {
                self.send(b"* ENABLED\r\n").await?;
                return self.ok(tag, "ENABLE completed").await;
            }
            "LOGIN" => {
                let (Some(u), Some(p)) = (args.first(), args.get(1)) else { return self.bad(tag, "LOGIN needs a user and a password").await };
                return match accounts::login(&u.text(), &p.text()).await {
                    Ok(a) => {
                        self.acct = Some(a);
                        self.send(format!("{tag} OK [CAPABILITY {CAPS}] signed in\r\n").as_bytes()).await?;
                        Ok(Flow::Continue)
                    }
                    Err(accounts::LoginError::Auth(m)) => self.no(tag, &format!("[AUTHENTICATIONFAILED] {m}")).await,
                    Err(accounts::LoginError::Unavailable(m)) => self.no(tag, &format!("[UNAVAILABLE] {m}")).await,
                };
            }
            _ => {}
        }
        let Some(acct) = self.acct.clone() else { return self.bad(tag, "sign in first").await };
        match cmd {
            "NAMESPACE" => {
                self.send(b"* NAMESPACE ((\"\" \"/\")) NIL NIL\r\n").await?;
                self.ok(tag, "NAMESPACE completed").await
            }
            "LIST" | "LSUB" => self.list(tag, cmd, args, &acct).await,
            "STATUS" => self.status(tag, args, &acct).await,
            "SELECT" | "EXAMINE" => self.select(tag, cmd == "EXAMINE", args, &acct).await,
            "CREATE" => match acct.store.create(&args.first().map(Tok::text).unwrap_or_default()) {
                Ok(()) => self.ok(tag, "CREATE completed").await,
                Err(e) => self.no(tag, &e).await,
            },
            "DELETE" => match acct.store.delete(&args.first().map(Tok::text).unwrap_or_default()) {
                Ok(()) => self.ok(tag, "DELETE completed").await,
                Err(e) => self.no(tag, &e).await,
            },
            "RENAME" => {
                let (a, b) = (args.first().map(Tok::text).unwrap_or_default(), args.get(1).map(Tok::text).unwrap_or_default());
                match acct.store.rename(&a, &b) {
                    Ok(()) => self.ok(tag, "RENAME completed").await,
                    Err(e) => self.no(tag, &e).await,
                }
            }
            "SUBSCRIBE" | "UNSUBSCRIBE" => self.ok(tag, "done").await,
            "APPEND" => self.append(tag, args, &acct).await,
            "IDLE" => self.idle(tag, reader, &acct).await,
            _ => {
                if self.sel.is_none() {
                    return self.bad(tag, "select a mailbox first").await;
                }
                match cmd {
                    "UNSELECT" => {
                        self.sel = None;
                        self.ok(tag, "UNSELECT completed").await
                    }
                    "CLOSE" => {
                        if let Some(s) = &self.sel {
                            if !s.read_only {
                                acct.store.expunge(&s.name, None, true);
                            }
                        }
                        self.sel = None;
                        self.ok(tag, "CLOSE completed").await
                    }
                    "EXPUNGE" => {
                        let name = self.sel.as_ref().map(|s| s.name.clone()).unwrap_or_default();
                        acct.store.expunge(&name, None, true);
                        self.updates(true).await?;
                        self.ok(tag, "EXPUNGE completed").await
                    }
                    "FETCH" => self.fetch(tag, false, args, &acct).await,
                    "STORE" => self.store(tag, false, args, &acct).await,
                    "SEARCH" => self.search(tag, false, args, &acct).await,
                    "COPY" => self.copy(tag, false, false, args, &acct).await,
                    "MOVE" => self.copy(tag, false, true, args, &acct).await,
                    "UID" => {
                        let sub = args.first().map(Tok::upper).unwrap_or_default();
                        let rest = if args.is_empty() { args } else { &args[1..] };
                        match sub.as_str() {
                            "FETCH" => self.fetch(tag, true, rest, &acct).await,
                            "STORE" => self.store(tag, true, rest, &acct).await,
                            "SEARCH" => self.search(tag, true, rest, &acct).await,
                            "COPY" => self.copy(tag, true, false, rest, &acct).await,
                            "MOVE" => self.copy(tag, true, true, rest, &acct).await,
                            "EXPUNGE" => {
                                let name = self.sel.as_ref().map(|s| s.name.clone()).unwrap_or_default();
                                let set: HashSet<u32> = self.pick(true, &rest.first().map(Tok::text).unwrap_or_default(), &acct).into_iter().map(|(_, m)| m.uid).collect();
                                acct.store.expunge(&name, Some(&set), true);
                                self.updates(true).await?;
                                self.ok(tag, "UID EXPUNGE completed").await
                            }
                            _ => self.bad(tag, "unknown UID command").await,
                        }
                    }
                    _ => self.bad(tag, "unknown command").await,
                }
            }
        }
    }

    async fn list(&mut self, tag: &str, cmd: &str, args: &[Tok], acct: &Arc<Account>) -> R {
        let pattern = args.get(1).map(Tok::text).unwrap_or_default();
        if pattern.is_empty() {
            self.send(b"* LIST (\\Noselect) \"/\" \"\"\r\n").await?;
            return self.ok(tag, "LIST completed").await;
        }
        let folders: Vec<(String, String)> = acct.store.lock().folders.iter().map(|f| (f.name.clone(), f.role.clone())).collect();
        let mut out = String::new();
        for (name, role) in &folders {
            if !matches(&pattern, name) {
                continue;
            }
            let has_kids = folders.iter().any(|(n, _)| n.starts_with(&format!("{name}/")));
            let mut attrs = vec![if has_kids { "\\HasChildren" } else { "\\HasNoChildren" }.to_owned()];
            if !role.is_empty() && cmd == "LIST" {
                attrs.push(role.clone());
            }
            out.push_str(&format!("* {} ({}) \"/\" {}\r\n", cmd, attrs.join(" "), mime::istr(name)));
        }
        self.send(out.as_bytes()).await?;
        self.ok(tag, &format!("{cmd} completed")).await
    }

    async fn status(&mut self, tag: &str, args: &[Tok], acct: &Arc<Account>) -> R {
        let name = args.first().map(Tok::text).unwrap_or_default();
        let items = list_strings(args.get(1));
        let line = {
            let st = acct.store.lock();
            store::find(&st, &name).map(|f| {
                let mut parts = Vec::new();
                for it in &items {
                    match it.to_ascii_uppercase().as_str() {
                        "MESSAGES" => parts.push(format!("MESSAGES {}", f.msgs.len())),
                        "UIDNEXT" => parts.push(format!("UIDNEXT {}", f.uid_next)),
                        "UIDVALIDITY" => parts.push(format!("UIDVALIDITY {}", st.uid_validity)),
                        "UNSEEN" => parts.push(format!("UNSEEN {}", f.msgs.iter().filter(|m| !has_flag(m, "\\Seen")).count())),
                        "RECENT" => parts.push("RECENT 0".into()),
                        "SIZE" => parts.push(format!("SIZE {}", f.msgs.iter().map(|m| m.size).sum::<u64>())),
                        _ => {}
                    }
                }
                format!("* STATUS {} ({})\r\n", mime::istr(&f.name), parts.join(" "))
            })
        };
        let Some(line) = line else { return self.no(tag, "[NONEXISTENT] no such mailbox").await };
        self.send(line.as_bytes()).await?;
        self.ok(tag, "STATUS completed").await
    }

    async fn select(&mut self, tag: &str, read_only: bool, args: &[Tok], acct: &Arc<Account>) -> R {
        let name = args.first().map(Tok::text).unwrap_or_default();
        let found = {
            let st = acct.store.lock();
            store::find(&st, &name).map(|f| (f.msgs.iter().map(|m| m.uid).collect::<Vec<_>>(), st.uid_validity, f.uid_next, f.name.clone()))
        };
        let Some((uids, validity, next, real)) = found else {
            self.sel = None;
            return self.no(tag, "[NONEXISTENT] no such mailbox").await;
        };
        if store::is_inbox(&real) {
            acct.kick_soon();
        }
        let n = uids.len();
        self.sel = Some(Selected { name: real, read_only, uids });
        let text = format!(
            "* FLAGS (\\Answered \\Flagged \\Deleted \\Seen \\Draft $Forwarded $Junk $NotJunk)\r\n\
             * OK [PERMANENTFLAGS (\\Answered \\Flagged \\Deleted \\Seen \\Draft $Forwarded $Junk $NotJunk \\*)] flags\r\n\
             * {n} EXISTS\r\n* 0 RECENT\r\n* OK [UIDVALIDITY {validity}] UIDs valid\r\n* OK [UIDNEXT {next}] next UID\r\n"
        );
        self.send(text.as_bytes()).await?;
        self.ok(tag, if read_only { "[READ-ONLY] EXAMINE completed" } else { "[READ-WRITE] SELECT completed" }).await
    }

    async fn append(&mut self, tag: &str, args: &[Tok], acct: &Arc<Account>) -> R {
        let name = args.first().map(Tok::text).unwrap_or_default();
        let mut flags = Vec::new();
        let mut date = chrono::Utc::now().timestamp();
        let mut data: Option<Vec<u8>> = None;
        for t in &args[1.min(args.len())..] {
            match t {
                Tok::List(l) => flags = l.iter().map(Tok::text).collect(),
                Tok::Str(b) if data.is_none() && looks_like_date(b) => {
                    if let Some(d) = parse_internal_date(&String::from_utf8_lossy(b)) {
                        date = d;
                    }
                }
                Tok::Str(b) => data = Some(b.clone()),
                Tok::Atom(_) => {}
            }
        }
        let Some(data) = data else { return self.bad(tag, "APPEND needs a message").await };
        match acct.store.append(&name, &data, flags, date, true) {
            Ok((v, uid)) => {
                self.updates(false).await?;
                self.ok(tag, &format!("[APPENDUID {v} {uid}] APPEND completed")).await
            }
            Err(e) => self.no(tag, &e).await,
        }
    }

    async fn idle<Rd: tokio::io::AsyncRead + Unpin>(&mut self, tag: &str, reader: &mut BufReader<Rd>, acct: &Arc<Account>) -> R {
        let mut rx = acct.store.subscribe();
        self.send(b"+ idling\r\n").await?;
        self.updates(true).await?;
        let mut line = Vec::new();
        loop {
            tokio::select! {
                r = reader.read_until(b'\n', &mut line) => {
                    match r {
                        Ok(0) | Err(_) => return Ok(Flow::Close),
                        Ok(_) => {
                            let t = String::from_utf8_lossy(&line).trim().to_ascii_uppercase();
                            line.clear();
                            if t == "DONE" {
                                break;
                            }
                        }
                    }
                }
                c = rx.changed() => {
                    if c.is_err() {
                        return Ok(Flow::Close);
                    }
                    self.updates(true).await?;
                }
                _ = tokio::time::sleep(std::time::Duration::from_secs(25 * 60)) => {
                    self.send(b"* OK still here\r\n").await?;
                }
            }
        }
        self.ok(tag, "IDLE terminated").await
    }

    /// The selected messages a set names, with their sequence numbers.
    fn pick(&self, uid: bool, set: &str, acct: &Arc<Account>) -> Vec<(u32, Msg)> {
        let Some(sel) = &self.sel else { return Vec::new() };
        let st = acct.store.lock();
        let Some(f) = store::find(&st, &sel.name) else { return Vec::new() };
        let mut out = Vec::new();
        if uid {
            let max = sel.uids.last().copied().unwrap_or(0).max(f.msgs.last().map_or(0, |m| m.uid));
            let ranges = parse_set(set, max);
            for (i, u) in sel.uids.iter().enumerate() {
                if in_set(&ranges, *u) {
                    if let Some(m) = f.msgs.iter().find(|m| m.uid == *u) {
                        out.push(((i + 1) as u32, m.clone()));
                    }
                }
            }
        } else {
            let ranges = parse_set(set, sel.uids.len() as u32);
            for (i, u) in sel.uids.iter().enumerate() {
                if in_set(&ranges, (i + 1) as u32) {
                    if let Some(m) = f.msgs.iter().find(|m| m.uid == *u) {
                        out.push(((i + 1) as u32, m.clone()));
                    }
                }
            }
        }
        out
    }

    async fn fetch(&mut self, tag: &str, uid: bool, args: &[Tok], acct: &Arc<Account>) -> R {
        let set = args.first().map(Tok::text).unwrap_or_default();
        let mut items: Vec<String> = match args.get(1) {
            Some(Tok::List(l)) => l.iter().map(Tok::text).collect(),
            Some(t) => vec![t.text()],
            None => return self.bad(tag, "FETCH needs items").await,
        };
        // Macros.
        let expand = |i: &str| -> Option<Vec<&'static str>> {
            match i.to_ascii_uppercase().as_str() {
                "ALL" => Some(vec!["FLAGS", "INTERNALDATE", "RFC822.SIZE", "ENVELOPE"]),
                "FAST" => Some(vec!["FLAGS", "INTERNALDATE", "RFC822.SIZE"]),
                "FULL" => Some(vec!["FLAGS", "INTERNALDATE", "RFC822.SIZE", "ENVELOPE", "BODY"]),
                _ => None,
            }
        };
        if items.len() == 1 {
            if let Some(x) = expand(&items[0]) {
                items = x.into_iter().map(str::to_owned).collect();
            }
        }
        if uid && !items.iter().any(|i| i.eq_ignore_ascii_case("UID")) {
            items.insert(0, "UID".into());
        }
        let read_only = self.sel.as_ref().is_some_and(|s| s.read_only);
        let folder = self.sel.as_ref().map(|s| s.name.clone()).unwrap_or_default();
        let picked = self.pick(uid, &set, acct);
        for (seq, mut m) in picked {
            let mut out: Vec<u8> = format!("* {seq} FETCH (").into_bytes();
            let mut parts: Vec<Vec<u8>> = Vec::new();
            let needs_raw = items.iter().any(|i| {
                let u = i.to_ascii_uppercase();
                u.starts_with("BODY") || u.starts_with("RFC822") && u != "RFC822.SIZE" || u == "ENVELOPE"
            });
            let raw = if needs_raw { acct.store.read(&m) } else { Vec::new() };
            let tree = if needs_raw { Some(mime::parse(&raw)) } else { None };
            let mut set_seen = false;
            for it in &items {
                let u = it.to_ascii_uppercase();
                match u.as_str() {
                    "UID" => parts.push(format!("UID {}", m.uid).into_bytes()),
                    "FLAGS" => {}
                    "INTERNALDATE" => parts.push(format!("INTERNALDATE \"{}\"", internal_date(m.date)).into_bytes()),
                    "RFC822.SIZE" => parts.push(format!("RFC822.SIZE {}", m.size).into_bytes()),
                    "ENVELOPE" => parts.push(format!("ENVELOPE {}", mime::envelope(&raw, tree.as_ref().unwrap_or(&mime::parse(b"")))).into_bytes()),
                    "BODYSTRUCTURE" => parts.push(format!("BODYSTRUCTURE {}", mime::bodystructure(&raw, tree.as_ref().unwrap_or(&mime::parse(b"")), true)).into_bytes()),
                    "BODY" => parts.push(format!("BODY {}", mime::bodystructure(&raw, tree.as_ref().unwrap_or(&mime::parse(b"")), false)).into_bytes()),
                    "RFC822" => {
                        set_seen = true;
                        parts.push(literal("RFC822", &raw));
                    }
                    "RFC822.HEADER" => {
                        let h = tree.as_ref().map(|t| mime::section(&raw, t, "HEADER")).unwrap_or_default();
                        parts.push(literal("RFC822.HEADER", &h));
                    }
                    "RFC822.TEXT" => {
                        set_seen = true;
                        let h = tree.as_ref().map(|t| mime::section(&raw, t, "TEXT")).unwrap_or_default();
                        parts.push(literal("RFC822.TEXT", &h));
                    }
                    _ if u.starts_with("BODY[") || u.starts_with("BODY.PEEK[") => {
                        let peek = u.starts_with("BODY.PEEK[");
                        if !peek {
                            set_seen = true;
                        }
                        // The section exactly as asked, and any <offset.length>.
                        let open = it.find('[').unwrap_or(0);
                        let close = it.rfind(']').unwrap_or(it.len());
                        let sec = &it[open + 1..close];
                        let partial = &it[(close + 1).min(it.len())..];
                        let mut data = tree.as_ref().map(|t| mime::section(&raw, t, sec)).unwrap_or_default();
                        let mut origin = String::new();
                        if let Some(p) = partial.strip_prefix('<').and_then(|p| p.strip_suffix('>')) {
                            let (o, l) = match p.split_once('.') {
                                Some((o, l)) => (o.parse::<usize>().unwrap_or(0), l.parse::<usize>().unwrap_or(usize::MAX)),
                                None => (p.parse::<usize>().unwrap_or(0), usize::MAX),
                            };
                            let start = o.min(data.len());
                            let end = start.saturating_add(l).min(data.len());
                            data = data[start..end].to_vec();
                            origin = format!("<{o}>");
                        }
                        parts.push(literal(&format!("BODY[{sec}]{origin}"), &data));
                    }
                    _ => {}
                }
            }
            if set_seen && !read_only && !has_flag(&m, "\\Seen") {
                let set: HashSet<u32> = [m.uid].into();
                if let Some((_, f)) = acct.store.store_flags(&folder, &set, FlagMode::Add, &["\\Seen".into()]).into_iter().next() {
                    m.flags = f;
                }
            }
            if items.iter().any(|i| i.eq_ignore_ascii_case("FLAGS")) || set_seen {
                parts.insert(usize::from(uid), format!("FLAGS {}", flags_list(&m.flags)).into_bytes());
            }
            for (i, p) in parts.iter().enumerate() {
                if i > 0 {
                    out.push(b' ');
                }
                out.extend_from_slice(p);
            }
            out.extend_from_slice(b")\r\n");
            self.send(&out).await?;
        }
        if uid {
            self.updates(true).await?;
        }
        self.ok(tag, "FETCH completed").await
    }

    async fn store(&mut self, tag: &str, uid: bool, args: &[Tok], acct: &Arc<Account>) -> R {
        let set = args.first().map(Tok::text).unwrap_or_default();
        let item = args.get(1).map(Tok::upper).unwrap_or_default();
        let flags = list_strings(args.get(2));
        let silent = item.ends_with(".SILENT");
        let mode = match item.trim_end_matches(".SILENT") {
            "FLAGS" => FlagMode::Set,
            "+FLAGS" => FlagMode::Add,
            "-FLAGS" => FlagMode::Remove,
            _ => return self.bad(tag, "bad STORE item").await,
        };
        if self.sel.as_ref().is_some_and(|s| s.read_only) {
            return self.no(tag, "mailbox is read-only").await;
        }
        let folder = self.sel.as_ref().map(|s| s.name.clone()).unwrap_or_default();
        let picked = self.pick(uid, &set, acct);
        let seqs: std::collections::HashMap<u32, u32> = picked.iter().map(|(s, m)| (m.uid, *s)).collect();
        let uids: HashSet<u32> = picked.iter().map(|(_, m)| m.uid).collect();
        let changed = acct.store.store_flags(&folder, &uids, mode, &flags);
        if !silent {
            let mut out = String::new();
            for (u, f) in changed {
                let seq = seqs.get(&u).copied().unwrap_or(0);
                if uid {
                    out.push_str(&format!("* {seq} FETCH (UID {u} FLAGS {})\r\n", flags_list(&f)));
                } else {
                    out.push_str(&format!("* {seq} FETCH (FLAGS {})\r\n", flags_list(&f)));
                }
            }
            self.send(out.as_bytes()).await?;
        }
        if uid {
            self.updates(true).await?;
        }
        self.ok(tag, "STORE completed").await
    }

    async fn copy(&mut self, tag: &str, uid: bool, mv: bool, args: &[Tok], acct: &Arc<Account>) -> R {
        let set = args.first().map(Tok::text).unwrap_or_default();
        let dest = args.get(1).map(Tok::text).unwrap_or_default();
        let folder = self.sel.as_ref().map(|s| s.name.clone()).unwrap_or_default();
        let uids: HashSet<u32> = self.pick(uid, &set, acct).into_iter().map(|(_, m)| m.uid).collect();
        if uids.is_empty() {
            return self.ok(tag, "nothing to do").await;
        }
        match acct.store.copy(&folder, &uids, &dest) {
            Ok((v, src, dst)) => {
                let code = format!("[COPYUID {v} {} {}]", join_uids(&src), join_uids(&dst));
                if mv {
                    self.send(format!("* OK {code} moved\r\n").as_bytes()).await?;
                    acct.store.expunge(&folder, Some(&uids), false);
                    self.updates(true).await?;
                    self.ok(tag, "MOVE completed").await
                } else {
                    self.ok(tag, &format!("{code} COPY completed")).await
                }
            }
            Err(e) => self.no(tag, &e).await,
        }
    }

    async fn search(&mut self, tag: &str, uid: bool, args: &[Tok], acct: &Arc<Account>) -> R {
        let mut args: Vec<Tok> = args.to_vec();
        if args.first().is_some_and(|t| t.upper() == "RETURN") {
            args.drain(..2.min(args.len()));
        }
        if args.first().is_some_and(|t| t.upper() == "CHARSET") {
            args.drain(..2.min(args.len()));
        }
        let all = self.pick(false, "1:*", acct);
        let n = self.sel.as_ref().map_or(0, |s| s.uids.len() as u32);
        let max_uid = self.sel.as_ref().and_then(|s| s.uids.last().copied()).unwrap_or(0);
        let mut hits = Vec::new();
        for (seq, m) in &all {
            let mut cache: Option<Vec<u8>> = None;
            let mut i = 0;
            let mut ok = true;
            while i < args.len() {
                if !eval(&args, &mut i, *seq, m, n, max_uid, acct, &mut cache) {
                    ok = false;
                    break;
                }
            }
            if ok {
                hits.push(if uid { m.uid } else { *seq });
            }
        }
        let list: Vec<String> = hits.iter().map(u32::to_string).collect();
        self.send(format!("* SEARCH{}{}\r\n", if list.is_empty() { "" } else { " " }, list.join(" ")).as_bytes()).await?;
        if uid {
            self.updates(true).await?;
        }
        self.ok(tag, "SEARCH completed").await
    }
}

fn literal(name: &str, data: &[u8]) -> Vec<u8> {
    let mut v = format!("{name} {{{}}}\r\n", data.len()).into_bytes();
    v.extend_from_slice(data);
    v
}

fn has_flag(m: &Msg, f: &str) -> bool {
    m.flags.iter().any(|x| x.eq_ignore_ascii_case(f))
}

/// LIST patterns: '*' matches anything, '%' anything but the delimiter.
fn matches(pattern: &str, name: &str) -> bool {
    fn go(p: &[u8], n: &[u8]) -> bool {
        match p.first() {
            None => n.is_empty(),
            Some(b'*') => (0..=n.len()).any(|i| go(&p[1..], &n[i..])),
            Some(b'%') => (0..=n.len()).take_while(|i| *i == 0 || n[i - 1] != b'/').any(|i| go(&p[1..], &n[i..])),
            Some(c) => n.first().is_some_and(|d| d.eq_ignore_ascii_case(c)) && go(&p[1..], &n[1..]),
        }
    }
    if store::is_inbox(name) && store::is_inbox(pattern) {
        return true;
    }
    go(pattern.as_bytes(), name.as_bytes())
}

fn looks_like_date(b: &[u8]) -> bool {
    b.len() >= 20 && b.len() <= 32 && b.iter().filter(|c| **c == b':').count() == 2 && b.contains(&b'-')
}

fn parse_internal_date(s: &str) -> Option<i64> {
    chrono::DateTime::parse_from_str(s.trim(), "%d-%b-%Y %H:%M:%S %z").ok().map(|d| d.timestamp())
}

fn parse_search_date(s: &str) -> Option<chrono::NaiveDate> {
    chrono::NaiveDate::parse_from_str(s.trim(), "%d-%b-%Y").ok()
}

fn contains_ci(hay: &[u8], needle: &str) -> bool {
    if needle.is_empty() {
        return true;
    }
    String::from_utf8_lossy(hay).to_lowercase().contains(&needle.to_lowercase())
}

/// One search key at `args[*i]` (moves `i` past it).
#[allow(clippy::too_many_arguments)]
fn eval(args: &[Tok], i: &mut usize, seq: u32, m: &Msg, n: u32, max_uid: u32, acct: &Arc<Account>, cache: &mut Option<Vec<u8>>) -> bool {
    let Some(t) = args.get(*i) else { return true };
    *i += 1;
    if let Tok::List(l) = t {
        let mut j = 0;
        let mut ok = true;
        while j < l.len() {
            if !eval(l, &mut j, seq, m, n, max_uid, acct, cache) {
                ok = false;
                // Keep walking so nested keys stay aligned (not needed for the result).
                break;
            }
        }
        return ok;
    }
    let key = t.upper();
    let arg = |i: &mut usize| -> String {
        let v = args.get(*i).map(Tok::text).unwrap_or_default();
        *i += 1;
        v
    };
    let raw = |cache: &mut Option<Vec<u8>>| -> Vec<u8> {
        if cache.is_none() {
            *cache = Some(acct.store.read(m));
        }
        cache.clone().unwrap_or_default()
    };
    let header_value = |raw: &[u8], name: &str| -> String {
        let (h, _) = split_header(raw);
        mime::header_fields(h).into_iter().filter(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v).collect::<Vec<_>>().join(" ")
    };
    let day = chrono::DateTime::from_timestamp(m.date, 0).unwrap_or_default().date_naive();
    match key.as_str() {
        "ALL" => true,
        "ANSWERED" => has_flag(m, "\\Answered"),
        "UNANSWERED" => !has_flag(m, "\\Answered"),
        "DELETED" => has_flag(m, "\\Deleted"),
        "UNDELETED" => !has_flag(m, "\\Deleted"),
        "DRAFT" => has_flag(m, "\\Draft"),
        "UNDRAFT" => !has_flag(m, "\\Draft"),
        "FLAGGED" => has_flag(m, "\\Flagged"),
        "UNFLAGGED" => !has_flag(m, "\\Flagged"),
        "SEEN" | "OLD" => has_flag(m, "\\Seen"),
        "UNSEEN" | "NEW" => !has_flag(m, "\\Seen"),
        "RECENT" => false,
        "KEYWORD" => {
            let k = arg(i);
            has_flag(m, &k)
        }
        "UNKEYWORD" => {
            let k = arg(i);
            !has_flag(m, &k)
        }
        "LARGER" => arg(i).parse::<u64>().is_ok_and(|v| m.size > v),
        "SMALLER" => arg(i).parse::<u64>().is_ok_and(|v| m.size < v),
        "BEFORE" => parse_search_date(&arg(i)).is_some_and(|d| day < d),
        "ON" => parse_search_date(&arg(i)).is_some_and(|d| day == d),
        "SINCE" => parse_search_date(&arg(i)).is_some_and(|d| day >= d),
        "SENTBEFORE" | "SENTON" | "SENTSINCE" => {
            let d = parse_search_date(&arg(i));
            let r = raw(cache);
            let sent = chrono::DateTime::parse_from_rfc2822(&strip_comment(&header_value(&r, "Date"))).map(|x| x.date_naive()).unwrap_or(day);
            match (key.as_str(), d) {
                ("SENTBEFORE", Some(d)) => sent < d,
                ("SENTON", Some(d)) => sent == d,
                ("SENTSINCE", Some(d)) => sent >= d,
                _ => false,
            }
        }
        "FROM" | "TO" | "CC" | "BCC" | "SUBJECT" => {
            let s = arg(i);
            let r = raw(cache);
            let name = match key.as_str() {
                "FROM" => "From",
                "TO" => "To",
                "CC" => "Cc",
                "BCC" => "Bcc",
                _ => "Subject",
            };
            contains_ci(header_value(&r, name).as_bytes(), &s)
        }
        "HEADER" => {
            let name = arg(i);
            let s = arg(i);
            let r = raw(cache);
            let v = header_value(&r, &name);
            if s.is_empty() { !v.is_empty() } else { contains_ci(v.as_bytes(), &s) }
        }
        "BODY" => {
            let s = arg(i);
            let r = raw(cache);
            contains_ci(split_header(&r).1, &s)
        }
        "TEXT" => {
            let s = arg(i);
            contains_ci(&raw(cache), &s)
        }
        "UID" => {
            let s = arg(i);
            in_set(&parse_set(&s, max_uid), m.uid)
        }
        "NOT" => !eval(args, i, seq, m, n, max_uid, acct, cache),
        "OR" => {
            let a = eval(args, i, seq, m, n, max_uid, acct, cache);
            let b = eval(args, i, seq, m, n, max_uid, acct, cache);
            a || b
        }
        _ if is_set_atom(&key) => in_set(&parse_set(&key, n), seq),
        _ => false,
    }
}

fn split_header(raw: &[u8]) -> (&[u8], &[u8]) {
    let e = mime::parse(raw);
    (&raw[e.header.clone()], &raw[e.body.clone()])
}

pub fn strip_comment(s: &str) -> String {
    match s.find('(') {
        Some(i) => s[..i].trim().to_owned(),
        None => s.trim().to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens() {
        let t = tokenize(b"a1 UID FETCH 1:* (UID BODY.PEEK[HEADER.FIELDS (REFERENCES)] BODY.PEEK[1]<0.4096>)", &[]);
        assert_eq!(t.len(), 5);
        match &t[4] {
            Tok::List(l) => {
                assert_eq!(l.len(), 3);
                assert_eq!(l[1].text(), "BODY.PEEK[HEADER.FIELDS (REFERENCES)]");
                assert_eq!(l[2].text(), "BODY.PEEK[1]<0.4096>");
            }
            other => panic!("{other:?}"),
        }
        let t = tokenize(b"a2 LOGIN \"u|h|995|tls\" \x000\x00", &[b"pa ss".to_vec()]);
        assert_eq!(t[2].text(), "u|h|995|tls");
        assert_eq!(t[3].text(), "pa ss");
    }

    #[test]
    fn sets_and_patterns() {
        assert!(in_set(&parse_set("1:3,7:*", 9), 8));
        assert!(!in_set(&parse_set("1:3,7:*", 9), 5));
        assert!(matches("*", "Sent"));
        assert!(matches("%", "Sent"));
        assert!(!matches("%", "Work/Projects"));
        assert!(matches("INBOX", "INBOX"));
    }
}
