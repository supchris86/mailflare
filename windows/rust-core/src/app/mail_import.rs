//! Post: Import from Outlook and Thunderbird: old mail into an account, folders kept.
//!
//! Sources are read by [`crate::mailimport`] (Outlook `.pst`, Thunderbird profiles, `.mbox`, `.eml`). Where it goes:
//! - the Mailflare account: Mailflare's own import (`/api/import/messages`, background jobs), in batches of up to
//!   20 MB / 400 messages, each `.eml` with its read and starred flag; Mailflare's JMAP would file everything as drafts;
//! - other accounts (Gmail, IMAP through the built-in gateway): JMAP `Email/import` one message at a time.
//!
//! Inbox → Inbox, Sent → Sent, Archive → Archive, other folders → a folder of the same name (made when missing);
//! Deleted, Junk and Drafts are left out. One import runs at a time; progress goes to the window as `mailimport:progress`.

use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{App, Args, args::reply};
use crate::{
    AppError, AppResult,
    mailimport::{self, Item, Role},
    shell::{FileDialog, FileFilter},
};

const EVENT_PROGRESS: &str = "mailimport:progress";
const BATCH_BYTES: usize = 20 * 1024 * 1024;
const BATCH_COUNT: usize = 400;
/// Mailflare takes requests up to 25 MB; a single larger message can't go.
const MAX_MESSAGE: usize = 24 * 1024 * 1024;

static RUNNING: AtomicBool = AtomicBool::new(false);
static CANCEL: AtomicBool = AtomicBool::new(false);

pub(super) const ASYNC_METHODS: &[&str] = &["MailImportSources", "MailImportPickFiles", "MailImportStart", "MailImportCancel"];

/// What to import: a `.pst`, an `.mbox` or Thunderbird folder file, or an `.eml`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Source {
    kind: String,
    path: String,
    /// The folder an mbox / eml goes to (Thunderbird's folder path); a .pst brings its own.
    #[serde(default)]
    folder: String,
}

#[derive(Debug, Default, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress {
    imported: usize,
    skipped: usize,
    failed: usize,
    current: String,
    done: bool,
    error: String,
    /// The Mailflare account files the uploads in the background after Post has sent them.
    filing_on_server: bool,
}

pub(super) async fn dispatch(app: &Arc<App>, method: &str, args: &Args) -> Option<AppResult<Value>> {
    if !ASYNC_METHODS.contains(&method) {
        return None;
    }
    Some(
        async {
            match method {
                "MailImportSources" => {
                    let tb = tokio::task::spawn_blocking(mailimport::thunderbird_folders).await.unwrap_or_default();
                    Ok(json!({ "thunderbird": tb, "running": RUNNING.load(Ordering::Acquire) }))
                }
                "MailImportPickFiles" => pick_files(app).await,
                "MailImportStart" => {
                    let account: String = args.get(0)?;
                    let raw: String = args.get(1)?;
                    let sources: Vec<Source> = serde_json::from_str(&raw).map_err(|_| AppError::new(2030, "invalid import sources"))?;
                    start(app, account, sources)
                }
                "MailImportCancel" => {
                    CANCEL.store(true, Ordering::Release);
                    Ok(Value::Null)
                }
                _ => Ok(Value::Null),
            }
        }
        .await,
    )
}

async fn pick_files(app: &Arc<App>) -> AppResult<Value> {
    let host = app.desktop_host().ok_or_else(|| AppError::new(2039, "open file dialog failed"))?;
    let paths = host
        .open_files_dialog(FileDialog {
            title: "Choose mail to import".into(),
            default_filename: String::new(),
            filters: vec![
                FileFilter { name: "Outlook data files, mailboxes and emails (*.pst, *.mbox, *.eml)".into(), pattern: "*.pst;*.mbox;*.mbx;*.eml".into() },
                FileFilter { name: "All files".into(), pattern: "*.*".into() },
            ],
        })
        .await
        .map_err(|_| AppError::new(2039, "open file dialog failed"))?;
    let list: Vec<Value> = paths
        .into_iter()
        .map(|p| {
            let ext = p.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
            let kind = match ext.as_str() {
                "pst" => "pst",
                "eml" => "eml",
                _ => "mbox",
            };
            let name = p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
            let bytes = std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
            json!({ "kind": kind, "path": p.to_string_lossy(), "folder": if kind == "pst" { String::new() } else { name.clone() }, "name": name, "bytes": bytes })
        })
        .collect();
    reply(list)
}

fn start(app: &Arc<App>, account: String, sources: Vec<Source>) -> AppResult<Value> {
    if sources.is_empty() {
        return Err(AppError::new(2030, "nothing chosen to import"));
    }
    if RUNNING.swap(true, Ordering::AcqRel) {
        return Err(AppError::new(2043, "An import is already running."));
    }
    CANCEL.store(false, Ordering::Release);
    let app = Arc::clone(app);
    tokio::spawn(async move {
        let mut progress = Progress::default();
        let result = run(&app, &account, sources, &mut progress).await;
        if let Err(err) = result {
            progress.error = err.to_string();
        }
        progress.done = true;
        progress.current.clear();
        app.emit(EVENT_PROGRESS, vec![serde_json::to_value(&progress).unwrap_or(Value::Null)]);
        RUNNING.store(false, Ordering::Release);
        if let Ok(s) = app.mail_syncer(&account).await {
            let _ = s.sync_account(&account).await;
        }
    });
    Ok(Value::Null)
}

async fn run(app: &Arc<App>, account: &str, sources: Vec<Source>, progress: &mut Progress) -> AppResult<()> {
    let mut target = if crate::davreg::mailflare(account) {
        Target::Mailflare(MailflareTarget::new(app).await?)
    } else {
        Target::Jmap(JmapTarget { account: account.to_owned(), folders: HashMap::new() })
    };
    progress.filing_on_server = matches!(target, Target::Mailflare(_));
    for source in sources {
        if CANCEL.load(Ordering::Acquire) {
            break;
        }
        // Reading happens on a blocking thread (the .pst reader isn't thread-safe), handing messages over one by one.
        let (tx, mut rx) = tokio::sync::mpsc::channel::<Item>(8);
        let src = source.clone();
        let reader = tokio::task::spawn_blocking(move || -> std::io::Result<()> {
            let path = PathBuf::from(&src.path);
            let mut send = |item: Item| !CANCEL.load(Ordering::Acquire) && tx.blocking_send(item).is_ok();
            match src.kind.as_str() {
                "pst" => mailimport::read_pst(&path, &mut send).map(|_| ()),
                "eml" => {
                    let item = mailimport::read_eml(&path, &src.folder)?;
                    send(item);
                    Ok(())
                }
                _ => mailimport::read_mbox(&path, &src.folder, &mut send),
            }
        });
        let mut last_emit = std::time::Instant::now();
        while let Some(item) = rx.recv().await {
            if item.role.skipped() {
                progress.skipped += 1;
                continue;
            }
            if item.eml.len() > MAX_MESSAGE && matches!(target, Target::Mailflare(_)) {
                progress.skipped += 1;
                continue;
            }
            progress.current = item.folder.clone();
            match target.add(app, item).await {
                Ok(n) => progress.imported += n,
                Err(err) => {
                    progress.failed += 1;
                    tracing::warn!(error = %err, "import message");
                }
            }
            if last_emit.elapsed() > std::time::Duration::from_millis(400) {
                app.emit(EVENT_PROGRESS, vec![serde_json::to_value(&*progress).unwrap_or(Value::Null)]);
                last_emit = std::time::Instant::now();
            }
        }
        match reader.await {
            Ok(Ok(())) => {}
            Ok(Err(err)) => {
                progress.error = format!("Couldn't read {}: {err}", source.path);
            }
            Err(_) => progress.error = format!("Couldn't read {}", source.path),
        }
    }
    progress.imported += target.flush(app).await?;
    Ok(())
}

enum Target {
    Mailflare(MailflareTarget),
    Jmap(JmapTarget),
}

impl Target {
    /// Adds a message; answers how many were sent off (batched targets send several at once).
    async fn add(&mut self, app: &Arc<App>, item: Item) -> AppResult<usize> {
        match self {
            Target::Mailflare(t) => t.add(app, item).await,
            Target::Jmap(t) => t.add(app, item).await.map(|()| 1),
        }
    }

    async fn flush(&mut self, app: &Arc<App>) -> AppResult<usize> {
        match self {
            Target::Mailflare(t) => t.flush_all(app).await,
            Target::Jmap(_) => Ok(0),
        }
    }
}

/// The last folder name of a source path, the name a folder gets on the account.
fn folder_name(path: &str) -> String {
    let name = path.rsplit('/').next().unwrap_or(path).trim();
    if name.is_empty() { "Imported".into() } else { name.chars().take(100).collect() }
}

// ---- Mailflare ----

struct MailflareTarget {
    mailbox: String,
    /// Folder name (lowercase) → Mailflare folder id.
    folders: HashMap<String, String>,
    /// Destination → messages waiting to be sent: (eml, read, flagged).
    batches: HashMap<String, Vec<(Vec<u8>, bool, bool)>>,
    sizes: HashMap<String, usize>,
}

impl MailflareTarget {
    async fn new(app: &Arc<App>) -> AppResult<Self> {
        let mailbox = App::mailbox_id(&app.mailflare_mailbox().await?)?;
        let list = app.mailflare_api("GET", &format!("/api/folders?mailboxId={mailbox}"), None).await?;
        let folders = list
            .get("folders")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|f| Some((f.get("name")?.as_str()?.to_lowercase(), f.get("id")?.as_str()?.to_owned())))
            .collect();
        Ok(Self { mailbox, folders, batches: HashMap::new(), sizes: HashMap::new() })
    }

    async fn destination(&mut self, app: &Arc<App>, item: &Item) -> AppResult<String> {
        Ok(match item.role {
            Role::Inbox => "system:inbox".into(),
            Role::Sent => "system:sent".into(),
            Role::Archive => "system:archived".into(),
            _ => {
                let name = folder_name(&item.folder);
                let key = name.to_lowercase();
                if let Some(id) = self.folders.get(&key) {
                    format!("folder:{id}")
                } else {
                    let made = app
                        .mailflare_api("POST", "/api/folders", Some(json!({ "mailboxId": self.mailbox, "name": name })))
                        .await?;
                    let id = made.get("id").and_then(Value::as_str).unwrap_or_default().to_owned();
                    if id.is_empty() {
                        return Err(AppError::new(2085, format!("Couldn't make the folder {name} on Mailflare")));
                    }
                    self.folders.insert(key, id.clone());
                    format!("folder:{id}")
                }
            }
        })
    }

    async fn add(&mut self, app: &Arc<App>, item: Item) -> AppResult<usize> {
        let dest = self.destination(app, &item).await?;
        let size = self.sizes.entry(dest.clone()).or_default();
        let full = *size + item.eml.len() > BATCH_BYTES || self.batches.get(&dest).is_some_and(|b| b.len() >= BATCH_COUNT);
        let mut sent = 0;
        if full {
            sent = self.flush(app, &dest).await?;
        }
        *self.sizes.entry(dest.clone()).or_default() += item.eml.len();
        self.batches.entry(dest).or_default().push((item.eml, item.read, item.flagged));
        Ok(sent)
    }

    async fn flush_all(&mut self, app: &Arc<App>) -> AppResult<usize> {
        let keys: Vec<String> = self.batches.keys().cloned().collect();
        let mut n = 0;
        for k in keys {
            n += self.flush(app, &k).await?;
        }
        Ok(n)
    }

    /// Sends one destination's waiting messages as one background import job.
    async fn flush(&mut self, app: &Arc<App>, dest: &str) -> AppResult<usize> {
        let batch = self.batches.remove(dest).unwrap_or_default();
        self.sizes.remove(dest);
        if batch.is_empty() {
            return Ok(0);
        }
        let boundary = format!("----PostImport{}", crate::syncer::dav::new_name());
        let mut body: Vec<u8> = Vec::new();
        let mut field = |name: &str, value: &str, body: &mut Vec<u8>| {
            body.extend_from_slice(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n").as_bytes());
        };
        field("mailboxId", &self.mailbox, &mut body);
        field("destination", dest, &mut body);
        field("background", "1", &mut body);
        let flags: serde_json::Map<String, Value> = batch
            .iter()
            .enumerate()
            .map(|(i, (_, read, flagged))| (format!("m{i}.eml"), json!({ "read": read, "starred": flagged })))
            .collect();
        field("flags", &Value::Object(flags).to_string(), &mut body);
        for (i, (eml, _, _)) in batch.iter().enumerate() {
            body.extend_from_slice(
                format!("--{boundary}\r\nContent-Disposition: form-data; name=\"files\"; filename=\"m{i}.eml\"\r\nContent-Type: message/rfc822\r\n\r\n").as_bytes(),
            );
            body.extend_from_slice(eml);
            body.extend_from_slice(b"\r\n");
        }
        body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
        app.mailflare_upload("/api/import/messages", &format!("multipart/form-data; boundary={boundary}"), body).await?;
        Ok(batch.len())
    }
}

// ---- Other accounts (JMAP) ----

struct JmapTarget {
    account: String,
    /// Folder name (lowercase) or role → mailbox id.
    folders: HashMap<String, String>,
}

impl JmapTarget {
    async fn mailbox_for(&mut self, app: &Arc<App>, item: &Item) -> AppResult<String> {
        let (key, role) = match item.role {
            Role::Inbox => ("role:inbox".to_owned(), "inbox"),
            Role::Sent => ("role:sent".to_owned(), "sent"),
            Role::Archive => ("role:archive".to_owned(), "archive"),
            _ => (folder_name(&item.folder).to_lowercase(), ""),
        };
        if let Some(id) = self.folders.get(&key) {
            return Ok(id.clone());
        }
        let name = folder_name(&item.folder);
        let mut id = find_mailbox(app, self.account.clone(), role, name.clone()).await?;
        if id.is_none() {
            // Archive missing, or a folder of its own: make it.
            let made_name = if role == "archive" { "Archive".to_owned() } else { name.clone() };
            app.set_mailbox(&self.account, |call| call.create("new", json!({ "name": made_name, "isSubscribed": true }))).await?;
            if let Ok(s) = app.mail_syncer(&self.account).await {
                let _ = s.sync_account(&self.account).await;
            }
            id = find_mailbox(app, self.account.clone(), "", made_name).await?;
        }
        let id = id.ok_or_else(|| AppError::new(2044, format!("Couldn't find or make the folder {name}")))?;
        self.folders.insert(key, id.clone());
        Ok(id)
    }

    async fn add(&mut self, app: &Arc<App>, item: Item) -> AppResult<()> {
        let mailbox = self.mailbox_for(app, &item).await?;
        let s = app.mail_syncer(&self.account).await?;
        s.import_message_as(&self.account, &mailbox, item.eml, item.read, item.flagged).await?;
        Ok(())
    }
}

/// A cached mailbox of the account by role (`inbox`, `sent`, `archive`) or, with no role, by name.
async fn find_mailbox(app: &Arc<App>, account: String, role: &'static str, name: String) -> AppResult<Option<String>> {
    app.blocking(move |a| {
        let list = a.store()?.mailboxes(&account)?;
        Ok(list
            .iter()
            .find(|m| if role.is_empty() { m.name.eq_ignore_ascii_case(&name) } else { m.role == role })
            .map(|m| m.id.clone()))
    })
    .await
}

impl App {
    /// A file upload to Mailflare's own API with the signed-in session (only the import endpoint).
    pub(super) async fn mailflare_upload(&self, path: &str, content_type: &str, body: Vec<u8>) -> AppResult<Value> {
        if path != "/api/import/messages" {
            return Err(AppError::new(2086, "only Mailflare's import can be reached this way"));
        }
        let (origin, _) = self.drive_target().ok_or_else(|| AppError::new(2083, "Sign in to Mailflare first."))?;
        let token = self
            .drive_token_for_dav()
            .await
            .ok_or_else(|| AppError::new(2084, "Post's Mailflare session has ended: open Drive in Post once to sign in again."))?;
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(300))
            .build()
            .map_err(|e| AppError::new(2082, format!("http client: {e}")))?;
        let resp = client
            .post(format!("{origin}{path}"))
            .header(reqwest::header::AUTHORIZATION, format!("Bearer {token}"))
            .header(reqwest::header::CONTENT_TYPE, content_type)
            .body(body)
            .send()
            .await
            .map_err(|_| AppError::new(2082, "Couldn't reach Mailflare."))?;
        let status = resp.status();
        let value: Value = resp.json().await.unwrap_or(Value::Null);
        if !status.is_success() {
            let msg = value.get("error").and_then(Value::as_str).map(str::to_owned).unwrap_or_else(|| format!("Mailflare answered {status}"));
            return Err(AppError::new(2085, msg));
        }
        Ok(value)
    }
}
