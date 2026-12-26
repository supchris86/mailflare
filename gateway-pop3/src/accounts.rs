//! POP3 accounts, as the gateway signs in to them. The IMAP user name carries the POP3 server
//! (`user|host|port|tls`, see [`login_name`]) and the password is the POP3 password, which the gateway keeps
//! encrypted like any mailbox password. Post stores no copy: it's held in memory while the gateway is connected.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use tokio::sync::Notify;

use crate::imapd::strip_comment;
use crate::pop3::{Pop3Error, Server, Session};
use crate::store::Store;

/// How often new mail is checked for.
const POLL: Duration = Duration::from_secs(3 * 60);
/// A password the server accepted is trusted this long before it's checked again at sign-in.
const VERIFIED_FOR: Duration = Duration::from_secs(60 * 60);
/// Messages downloaded per round (newest first); the next round follows at once.
const BATCH: usize = 50;

pub struct Account {
    pub server: Server,
    pub store: Arc<Store>,
    password: Mutex<Option<String>>,
    verified: Mutex<Option<(u64, Instant)>>,
    kick: Notify,
    last_kick: Mutex<Option<Instant>>,
    started: std::sync::atomic::AtomicBool,
    pub last_error: Mutex<Option<String>>,
}

impl Account {
    /// Checks for new mail now (at most once a minute: opening the inbox asks for it).
    pub fn kick_soon(&self) {
        let mut last = self.last_kick.lock().unwrap_or_else(PoisonError::into_inner);
        if last.is_some_and(|t| t.elapsed() < Duration::from_secs(60)) {
            return;
        }
        *last = Some(Instant::now());
        self.kick.notify_one();
    }

    fn password(&self) -> Option<String> {
        self.password.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }
}

static DATA_DIR: OnceLock<PathBuf> = OnceLock::new();
static ACCOUNTS: OnceLock<Mutex<HashMap<String, Arc<Account>>>> = OnceLock::new();

pub(crate) fn data_dir() -> PathBuf {
    DATA_DIR.get().cloned().unwrap_or_else(std::env::temp_dir)
}

pub fn init(data_dir: PathBuf) {
    let _ = DATA_DIR.set(data_dir);
}

/// The IMAP user name the gateway uses for a POP3 mailbox.
pub fn login_name(user: &str, host: &str, port: u16, tls: &str) -> String {
    format!("{user}|{host}|{port}|{tls}")
}

pub fn parse_login(name: &str) -> Option<Server> {
    let mut it = name.rsplitn(4, '|');
    let tls = it.next()?.to_ascii_lowercase();
    let port: u16 = it.next()?.parse().ok()?;
    let host = it.next()?.trim().to_owned();
    let user = it.next()?.to_owned();
    if host.is_empty() || user.is_empty() || !matches!(tls.as_str(), "tls" | "ssl" | "starttls" | "none" | "plain") {
        return None;
    }
    Some(Server { host, port, tls, user })
}

/// FNV-1a: a stable folder name for an account (not a secret).
fn fnv(s: &str) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in s.bytes() {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    h
}

pub enum LoginError {
    Auth(String),
    Unavailable(String),
}

/// IMAP LOGIN: the POP3 server must accept the password (checked again after an hour), then the account's store opens
/// and its mail checks start.
pub async fn login(name: &str, password: &str) -> Result<Arc<Account>, LoginError> {
    let server = parse_login(name).ok_or_else(|| LoginError::Auth("not a POP3 mailbox name".into()))?;
    let key = format!("{}|{}|{}", server.user.to_lowercase(), server.host.to_lowercase(), server.port);
    let acct = {
        let mut map = ACCOUNTS.get_or_init(Default::default).lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(a) = map.get(&key) {
            a.clone()
        } else {
            let dir = DATA_DIR.get().cloned().unwrap_or_else(std::env::temp_dir).join("pop3").join(format!("{:016x}", fnv(&key)));
            let store = Store::open(&dir).map_err(|e| LoginError::Unavailable(format!("open the mail store: {e}")))?;
            let a = Arc::new(Account {
                server: server.clone(),
                store,
                password: Mutex::new(None),
                verified: Mutex::new(None),
                kick: Notify::new(),
                last_kick: Mutex::new(None),
                started: std::sync::atomic::AtomicBool::new(false),
                last_error: Mutex::new(None),
            });
            map.insert(key, a.clone());
            a
        }
    };
    let ph = fnv(&format!("{password}\u{1}{name}"));
    let trusted = acct.verified.lock().unwrap_or_else(PoisonError::into_inner).is_some_and(|(h, t)| h == ph && t.elapsed() < VERIFIED_FOR);
    if !trusted {
        match Session::open(&server, password).await {
            Ok(s) => s.quit().await,
            Err(Pop3Error::Auth(m)) => return Err(LoginError::Auth(m)),
            Err(Pop3Error::Other(m)) => return Err(LoginError::Unavailable(m)),
        }
        *acct.verified.lock().unwrap_or_else(PoisonError::into_inner) = Some((ph, Instant::now()));
    }
    *acct.password.lock().unwrap_or_else(PoisonError::into_inner) = Some(password.to_owned());
    if !acct.started.swap(true, std::sync::atomic::Ordering::SeqCst) {
        let a = acct.clone();
        tokio::spawn(async move { run(a).await });
    } else {
        acct.kick_soon();
    }
    Ok(acct)
}

/// Checks for mail every few minutes (and when asked), for as long as Post runs.
async fn run(acct: Arc<Account>) {
    loop {
        let mut more = false;
        if let Some(p) = acct.password() {
            match sync_once(&acct, &p).await {
                Ok(m) => {
                    more = m;
                    *acct.last_error.lock().unwrap_or_else(PoisonError::into_inner) = None;
                }
                Err(e) => {
                    if matches!(e, Pop3Error::Auth(_)) {
                        // The password changed: the next sign-in checks it again.
                        *acct.verified.lock().unwrap_or_else(PoisonError::into_inner) = None;
                    }
                    *acct.last_error.lock().unwrap_or_else(PoisonError::into_inner) = Some(e.to_string());
                }
            }
        }
        if more {
            continue;
        }
        tokio::select! {
            _ = tokio::time::sleep(POLL) => {}
            _ = acct.kick.notified() => {}
        }
    }
}

/// One round: downloads up to [`BATCH`] new messages, newest first, into INBOX (they stay on the server, so other
/// devices get them too). Returns whether more are waiting.
async fn sync_once(acct: &Account, password: &str) -> Result<bool, Pop3Error> {
    let mut s = Session::open(&acct.server, password).await?;
    let list = s.uidl().await?;
    let seen: HashSet<String> = acct.store.lock().seen_uidls.iter().cloned().collect();
    let mut new: Vec<(u32, String)> = list.iter().filter(|(_, u)| !seen.contains(u)).cloned().collect();
    new.sort_by_key(|(n, _)| std::cmp::Reverse(*n));
    let more = new.len() > BATCH;
    for (n, uidl) in new.into_iter().take(BATCH) {
        let bytes = match s.retr(n).await {
            Ok(b) => b,
            Err(e) => {
                acct.store.flush();
                return Err(e);
            }
        };
        let date = received_date(&bytes);
        if let Err(e) = acct.store.append("INBOX", &bytes, Vec::new(), date, false) {
            acct.store.flush();
            return Err(Pop3Error::Other(e));
        }
        acct.store.lock().seen_uidls.push(uidl);
    }
    if !more {
        // Forget messages the server no longer has.
        let on_server: HashSet<&String> = list.iter().map(|(_, u)| u).collect();
        acct.store.lock().seen_uidls.retain(|u| on_server.contains(u));
    }
    acct.store.flush();
    s.quit().await;
    Ok(more)
}

/// When the message arrived: the newest Received: date, else Date:, else now.
fn received_date(raw: &[u8]) -> i64 {
    let e = crate::mime::parse(raw);
    let fields = crate::mime::header_fields(&raw[e.header.clone()]);
    let parse = |v: &str| chrono::DateTime::parse_from_rfc2822(&strip_comment(v)).ok().map(|d| d.timestamp());
    if let Some(r) = crate::mime::field(&fields, "Received") {
        if let Some(d) = r.rsplit(';').next().and_then(parse) {
            return d;
        }
    }
    crate::mime::field(&fields, "Date").and_then(parse).unwrap_or_else(|| chrono::Utc::now().timestamp())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names() {
        let n = login_name("sarah@work.org", "pop.work.org", 995, "tls");
        let s = parse_login(&n).unwrap();
        assert_eq!(s.user, "sarah@work.org");
        assert_eq!(s.host, "pop.work.org");
        assert_eq!(s.port, 995);
        let s = parse_login("odd|user|mail.x|110|starttls").unwrap();
        assert_eq!(s.user, "odd|user");
    }
}
