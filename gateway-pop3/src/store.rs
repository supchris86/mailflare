//! One POP3 account's mail on the device: folders with IMAP UIDs, flags and the received messages as files.
//!
//! POP3 has only the inbox, so every folder (and every flag) lives here. The state is a small JSON file written
//! atomically; messages are `msgs/<name>.eml`. Changes bump a counter that open IMAP sessions watch (IDLE).

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};
use tokio::sync::watch;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Msg {
    pub uid: u32,
    pub file: String,
    #[serde(default)]
    pub flags: Vec<String>,
    /// Received (INTERNALDATE), Unix seconds.
    pub date: i64,
    pub size: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Folder {
    pub name: String,
    /// "" or a SPECIAL-USE attribute such as "\\Sent".
    #[serde(default)]
    pub role: String,
    pub uid_next: u32,
    #[serde(default)]
    pub msgs: Vec<Msg>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct State {
    pub uid_validity: u32,
    pub folders: Vec<Folder>,
    /// POP3 UIDLs already downloaded (only those still on the server are kept).
    #[serde(default)]
    pub seen_uidls: Vec<String>,
    #[serde(default)]
    pub file_seq: u64,
}

pub struct Store {
    dir: PathBuf,
    state: Mutex<State>,
    changes: watch::Sender<u64>,
}

/// How STORE changes flags.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FlagMode {
    Set,
    Add,
    Remove,
}

const DEFAULT_FOLDERS: &[(&str, &str)] = &[
    ("INBOX", ""),
    ("Sent", "\\Sent"),
    ("Drafts", "\\Drafts"),
    ("Archive", "\\Archive"),
    ("Junk", "\\Junk"),
    ("Trash", "\\Trash"),
];

pub fn is_inbox(name: &str) -> bool {
    name.eq_ignore_ascii_case("INBOX")
}

impl Store {
    pub fn open(dir: &Path) -> std::io::Result<Arc<Store>> {
        std::fs::create_dir_all(dir.join("msgs"))?;
        let path = dir.join("state.json");
        let mut state: State = match std::fs::read(&path) {
            Ok(b) => serde_json::from_slice(&b).unwrap_or_default(),
            Err(_) => State::default(),
        };
        if state.uid_validity == 0 {
            state.uid_validity = (chrono::Utc::now().timestamp() as u64 & 0x7fff_ffff) as u32 | 1;
        }
        for (name, role) in DEFAULT_FOLDERS {
            if !state.folders.iter().any(|f| f.name.eq_ignore_ascii_case(name)) {
                state.folders.push(Folder { name: (*name).to_owned(), role: (*role).to_owned(), uid_next: 1, msgs: Vec::new() });
            }
        }
        let (changes, _) = watch::channel(0);
        let s = Arc::new(Store { dir: dir.to_owned(), state: Mutex::new(state), changes });
        s.save(&s.lock());
        Ok(s)
    }

    pub fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn subscribe(&self) -> watch::Receiver<u64> {
        self.changes.subscribe()
    }

    fn changed(&self) {
        self.changes.send_modify(|n| *n += 1);
    }

    /// Writes the state (atomically: a temporary file, then a rename).
    pub fn save(&self, st: &State) {
        let tmp = self.dir.join("state.json.tmp");
        if let Ok(b) = serde_json::to_vec(st) {
            if std::fs::write(&tmp, b).is_ok() {
                let _ = std::fs::rename(&tmp, self.dir.join("state.json"));
            }
        }
    }

    pub fn read(&self, m: &Msg) -> Vec<u8> {
        std::fs::read(self.dir.join("msgs").join(&m.file)).unwrap_or_default()
    }

    fn write_file(&self, st: &mut State, bytes: &[u8]) -> std::io::Result<String> {
        st.file_seq += 1;
        let name = format!("{}-{}.eml", chrono::Utc::now().timestamp_millis(), st.file_seq);
        std::fs::write(self.dir.join("msgs").join(&name), bytes)?;
        Ok(name)
    }

    /// Adds a message; returns (UIDVALIDITY, UID). `save` false batches the state write (POP3 import).
    pub fn append(&self, folder: &str, bytes: &[u8], flags: Vec<String>, date: i64, save: bool) -> Result<(u32, u32), String> {
        let mut st = self.lock();
        let validity = st.uid_validity;
        let file = self.write_file(&mut st, bytes).map_err(|e| e.to_string())?;
        let f = find_mut(&mut st, folder).ok_or("[TRYCREATE] no such mailbox")?;
        let uid = f.uid_next;
        f.uid_next += 1;
        f.msgs.push(Msg { uid, file, flags: clean_flags(flags), date, size: bytes.len() as u64 });
        if save {
            self.save(&st);
        }
        drop(st);
        self.changed();
        Ok((validity, uid))
    }

    pub fn flush(&self) {
        let st = self.lock();
        self.save(&st);
    }

    pub fn store_flags(&self, folder: &str, uids: &HashSet<u32>, mode: FlagMode, flags: &[String]) -> Vec<(u32, Vec<String>)> {
        let mut st = self.lock();
        let mut out = Vec::new();
        if let Some(f) = find_mut(&mut st, folder) {
            for m in f.msgs.iter_mut().filter(|m| uids.contains(&m.uid)) {
                match mode {
                    FlagMode::Set => m.flags = clean_flags(flags.to_vec()),
                    FlagMode::Add => {
                        for fl in flags {
                            if !m.flags.iter().any(|x| x.eq_ignore_ascii_case(fl)) {
                                m.flags.push(fl.clone());
                            }
                        }
                    }
                    FlagMode::Remove => m.flags.retain(|x| !flags.iter().any(|fl| fl.eq_ignore_ascii_case(x))),
                }
                m.flags = clean_flags(std::mem::take(&mut m.flags));
                out.push((m.uid, m.flags.clone()));
            }
        }
        self.save(&st);
        drop(st);
        self.changed();
        out
    }

    /// Copies messages; returns (source UIDs, new UIDs) in order, and the target's UIDVALIDITY.
    pub fn copy(&self, folder: &str, uids: &HashSet<u32>, dest: &str) -> Result<(u32, Vec<u32>, Vec<u32>), String> {
        let mut st = self.lock();
        let validity = st.uid_validity;
        let src: Vec<Msg> = find(&st, folder).ok_or("no such mailbox")?.msgs.iter().filter(|m| uids.contains(&m.uid)).cloned().collect();
        if find(&st, dest).is_none() {
            return Err("[TRYCREATE] no such mailbox".into());
        }
        let mut news = Vec::new();
        for m in &src {
            let bytes = std::fs::read(self.dir.join("msgs").join(&m.file)).map_err(|e| e.to_string())?;
            let file = self.write_file(&mut st, &bytes).map_err(|e| e.to_string())?;
            let d = find_mut(&mut st, dest).ok_or("no such mailbox")?;
            let uid = d.uid_next;
            d.uid_next += 1;
            let mut flags = m.flags.clone();
            flags.retain(|f| !f.eq_ignore_ascii_case("\\Deleted"));
            d.msgs.push(Msg { uid, file, flags, date: m.date, size: m.size });
            news.push(uid);
        }
        self.save(&st);
        drop(st);
        self.changed();
        Ok((validity, src.iter().map(|m| m.uid).collect(), news))
    }

    /// Removes messages: `only` the given UIDs, or every message flagged \Deleted. Returns the removed UIDs.
    pub fn expunge(&self, folder: &str, only: Option<&HashSet<u32>>, require_deleted: bool) -> Vec<u32> {
        let mut st = self.lock();
        let mut gone = Vec::new();
        if let Some(f) = find_mut(&mut st, folder) {
            let mut keep = Vec::with_capacity(f.msgs.len());
            for m in std::mem::take(&mut f.msgs) {
                let picked = only.is_none_or(|s| s.contains(&m.uid));
                let deleted = m.flags.iter().any(|x| x.eq_ignore_ascii_case("\\Deleted"));
                if picked && (deleted || !require_deleted) {
                    let _ = std::fs::remove_file(self.dir.join("msgs").join(&m.file));
                    gone.push(m.uid);
                } else {
                    keep.push(m);
                }
            }
            f.msgs = keep;
        }
        if !gone.is_empty() {
            self.save(&st);
        }
        drop(st);
        if !gone.is_empty() {
            self.changed();
        }
        gone
    }

    pub fn create(&self, name: &str) -> Result<(), String> {
        let name = name.trim_end_matches('/');
        if name.is_empty() {
            return Err("empty name".into());
        }
        let mut st = self.lock();
        if find(&st, name).is_some() {
            return Err("[ALREADYEXISTS] mailbox exists".into());
        }
        st.folders.push(Folder { name: name.to_owned(), role: String::new(), uid_next: 1, msgs: Vec::new() });
        self.save(&st);
        drop(st);
        self.changed();
        Ok(())
    }

    pub fn delete(&self, name: &str) -> Result<(), String> {
        if is_inbox(name) {
            return Err("can't delete INBOX".into());
        }
        let mut st = self.lock();
        let i = st.folders.iter().position(|f| f.name == name).ok_or("[NONEXISTENT] no such mailbox")?;
        let f = st.folders.remove(i);
        for m in &f.msgs {
            let _ = std::fs::remove_file(self.dir.join("msgs").join(&m.file));
        }
        self.save(&st);
        drop(st);
        self.changed();
        Ok(())
    }

    pub fn rename(&self, from: &str, to: &str) -> Result<(), String> {
        if is_inbox(from) {
            return Err("can't rename INBOX".into());
        }
        let mut st = self.lock();
        if find(&st, to).is_some() {
            return Err("[ALREADYEXISTS] mailbox exists".into());
        }
        let prefix = format!("{from}/");
        let mut found = false;
        for f in st.folders.iter_mut() {
            if f.name == from {
                f.name = to.to_owned();
                found = true;
            } else if let Some(rest) = f.name.strip_prefix(&prefix) {
                f.name = format!("{to}/{rest}");
            }
        }
        if !found {
            return Err("[NONEXISTENT] no such mailbox".into());
        }
        self.save(&st);
        drop(st);
        self.changed();
        Ok(())
    }
}

pub fn find<'a>(st: &'a State, name: &str) -> Option<&'a Folder> {
    st.folders.iter().find(|f| if is_inbox(name) { is_inbox(&f.name) } else { f.name == name })
}

pub fn find_mut<'a>(st: &'a mut State, name: &str) -> Option<&'a mut Folder> {
    st.folders.iter_mut().find(|f| if is_inbox(name) { is_inbox(&f.name) } else { f.name == name })
}

/// Drops \Recent (the server's own) and duplicates.
fn clean_flags(flags: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for f in flags {
        if f.eq_ignore_ascii_case("\\Recent") || f.is_empty() {
            continue;
        }
        if !out.iter().any(|x| x.eq_ignore_ascii_case(&f)) {
            out.push(f);
        }
    }
    out
}
