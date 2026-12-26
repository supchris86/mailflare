//! Post: Mailflare Drive in the native Files module.
//!
//! Signed in to Mailflare, Files shows Drive as an account of its own (`mailflare-drive`). The file methods
//! the Files module already calls (ListFiles, UploadPaths, OpenFile, ...) are answered here for that account,
//! straight from Mailflare's Drive API with Post's Drive session; every other account keeps the JMAP path.

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, PoisonError},
    time::Duration,
};

use reqwest::{
    Method,
    header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE},
};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};

use super::{
    App, Args,
    args::reply,
    attachment_local::{attachment_filename_of, safe_component, safe_filename},
    files::{attachment_type, base_name, nullable, unique_name, valid_file_name},
    files_local::{LocalFile, is_dangerous},
};
use crate::{AppError, AppResult, gostrings, platform, shell::FileDialog, store::FileNode};

/// The Files module's account id for Mailflare Drive.
pub(super) const DRIVE_ACCOUNT: &str = "mailflare-drive";
/// Drive items kept for Favorites (Drive isn't in the local file store).
pub(super) const SETTING_DRIVE_FAVORITES: &str = "post.driveFavorites";

const METHODS: &[&str] = &[
    "ListFiles",
    "SearchFiles",
    "FilePath",
    "CreateFolder",
    "CreateTextFile",
    "RenameFile",
    "MoveFiles",
    "DeleteFiles",
    "CopyFiles",
    "DuplicateFile",
    "UploadPaths",
    "OpenFile",
    "ReadFileBytes",
    "SaveFileAs",
    "UploadFiles",
    "UploadFolder",
    "SetFileFavorite",
];
/// Guards against dropping a whole disk onto Drive by mistake.
const MAX_UPLOAD_ENTRIES: usize = 5000;
const MAX_COPY_DEPTH: usize = 32;

/// Every Drive item Post has seen, by id: open, save, copy and the breadcrumb read it from here.
static NODES: Mutex<Option<HashMap<String, FileNode>>> = Mutex::new(None);

fn remember(nodes: &[FileNode]) {
    let mut g = NODES.lock().unwrap_or_else(PoisonError::into_inner);
    let map = g.get_or_insert_with(HashMap::new);
    for n in nodes {
        map.insert(n.id.clone(), n.clone());
    }
}

fn known(id: &str) -> AppResult<FileNode> {
    NODES
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .as_ref()
        .and_then(|m| m.get(id).cloned())
        .ok_or_else(|| AppError::new(2263, "That Drive item isn't loaded. Refresh Drive and try again."))
}

/// A Drive item by id: the ones listed this session, or a favorite (kept across restarts).
fn find(app: &App, id: &str) -> AppResult<FileNode> {
    known(id).or_else(|e| {
        let fav = drive_favorites(app).into_iter().find(|n| n.id == id).ok_or(e)?;
        remember(std::slice::from_ref(&fav));
        Ok(fav)
    })
}

pub(super) async fn dispatch(app: &Arc<App>, method: &str, args: &Args) -> Option<AppResult<Value>> {
    if method == "DriveAttach" {
        return Some(
            async {
                let account: String = args.get(0)?;
                let ids: Vec<String> = args.get::<Option<Vec<String>>>(1)?.unwrap_or_default();
                reply(app.drive_attach(&account, &ids).await?)
            }
            .await,
        );
    }
    if !METHODS.contains(&method) {
        return None;
    }
    if args.get::<Option<String>>(0).ok().flatten().as_deref() != Some(DRIVE_ACCOUNT) {
        return None;
    }
    let s = |i: usize| args.get::<Option<String>>(i).map(Option::unwrap_or_default);
    let ids = |i: usize| -> AppResult<Vec<String>> { Ok(args.get::<Option<Vec<String>>>(i)?.unwrap_or_default()) };
    Some(
        async {
            let d = Drive { app: app.clone() };
            match method {
                "ListFiles" => reply(Some(d.list(&s(1)?).await?.0)),
                "SearchFiles" => reply(Some(d.search(&s(1)?).await?)),
                "FilePath" => reply(d.path(&s(1)?).await?),
                "CreateFolder" => {
                    let parent = s(1)?;
                    let name = s(2)?;
                    valid_file_name(&name)?;
                    d.create_folder(&parent, &name).await?;
                    d.changed();
                    Ok(Value::Null)
                }
                "CreateTextFile" => {
                    let parent = s(1)?;
                    let name = s(2)?;
                    valid_file_name(&name)?;
                    d.upload(&parent, &name, Source::Bytes(Vec::new()), "text/plain").await?;
                    d.changed();
                    Ok(Value::Null)
                }
                "RenameFile" => {
                    let name = s(2)?;
                    valid_file_name(&name)?;
                    d.json(Method::PATCH, &format!("/api/drive/items/{}", enc(&s(1)?)), Some(json!({ "name": name })))
                        .await?;
                    d.changed();
                    Ok(Value::Null)
                }
                "MoveFiles" => {
                    let body = json!({ "action": "move", "ids": ids(1)?, "parentId": nullable(&s(2)?) });
                    d.json(Method::POST, "/api/drive/items/bulk", Some(body)).await?;
                    d.changed();
                    Ok(Value::Null)
                }
                "DeleteFiles" => {
                    // Into Drive's trash: it can be restored from Drive on the web for 30 days.
                    let body = json!({ "action": "trash", "ids": ids(1)? });
                    d.json(Method::POST, "/api/drive/items/bulk", Some(body)).await?;
                    d.changed();
                    Ok(Value::Null)
                }
                "CopyFiles" => {
                    let dest = s(2)?;
                    let mut used = d.names_in(&dest).await?;
                    for id in ids(1)? {
                        d.copy_tree(&find(app, &id)?, &dest, &mut used).await?;
                    }
                    d.changed();
                    Ok(Value::Null)
                }
                "DuplicateFile" => {
                    let n = find(app, &s(1)?)?;
                    let mut used = d.names_in(&n.parent_id).await?;
                    d.copy_tree(&n, &n.parent_id.clone(), &mut used).await?;
                    d.changed();
                    Ok(Value::Null)
                }
                "UploadPaths" => {
                    let paths: Vec<PathBuf> = ids(2)?.into_iter().map(PathBuf::from).collect();
                    let n = d.upload_paths(&s(1)?, &paths).await?;
                    d.changed();
                    reply(n)
                }
                "OpenFile" => reply(d.open(&s(1)?).await?),
                // Post's PDF viewer: the file's bytes (base64), from the same cache as Open.
                "ReadFileBytes" => {
                    let n = find(app, &s(1)?)?;
                    let path = d.local(&n, "files").await?;
                    reply(super::files_local::read_for_viewer(&path)?)
                }
                "SaveFileAs" => reply(d.save_as(&s(1)?).await?),
                "UploadFiles" => {
                    let dialog = FileDialog { title: app.t("上传文件", &[]), ..FileDialog::default() };
                    let paths = app.open_files_dialog(dialog).await.map_err(|_| AppError::new(2073, "open file dialog"))?;
                    let n = d.upload_paths(&s(1)?, &paths).await?;
                    d.changed();
                    reply(n)
                }
                "UploadFolder" => {
                    let dialog = FileDialog { title: app.t("上传文件夹", &[]), ..FileDialog::default() };
                    let picked = match app.desktop_host() {
                        Some(h) => h.open_directory_dialog(dialog).await,
                        None => Err(crate::shell::DialogError::failed()),
                    };
                    let Some(dir) = picked? else { return reply(0usize) };
                    let n = d.upload_paths(&s(1)?, &[dir]).await?;
                    d.changed();
                    reply(n)
                }
                "SetFileFavorite" => {
                    let id = s(1)?;
                    let on: bool = args.get(2)?;
                    let node = if on { Some(find(app, &id)?) } else { None };
                    let a = app.clone();
                    app.blocking(move |_| set_favorite(&a, &id, node)).await?;
                    Ok(Value::Null)
                }
                _ => Err(AppError::not_implemented(method)),
            }
        }
        .await,
    )
}

/// Favorites: the shared key list (as every account) plus the Drive item itself, kept for the Favorites view.
fn set_favorite(a: &App, id: &str, node: Option<FileNode>) -> AppResult<()> {
    super::pim_local::set_file_favorite(a, DRIVE_ACCOUNT, id, node.is_some())?;
    let store = a.store()?;
    let mut list = drive_favorites(a);
    list.retain(|n| n.id != id);
    if let Some(n) = node {
        list.push(n);
    }
    store.set_string_setting(SETTING_DRIVE_FAVORITES, &serde_json::to_string(&list).unwrap_or_default())?;
    Ok(())
}

pub(super) fn drive_favorites(a: &App) -> Vec<FileNode> {
    a.store()
        .ok()
        .and_then(|s| s.string_setting(SETTING_DRIVE_FAVORITES).ok())
        .and_then(|raw| serde_json::from_str::<Vec<FileNode>>(&raw).ok())
        .unwrap_or_default()
}

enum Source {
    File(PathBuf),
    Bytes(Vec<u8>),
}

struct Drive {
    app: Arc<App>,
}

fn enc(s: &str) -> String {
    url::form_urlencoded::byte_serialize(s.as_bytes()).collect::<String>().replace('+', "%20")
}

fn signed_out() -> AppError {
    AppError::new(2260, "Sign in to Mailflare Drive in Post (Tasks & Notes or Files) and try again.")
}

/// A Drive API item as a Files node.
fn node(o: &Value) -> FileNode {
    let s = |k: &str| o.get(k).and_then(Value::as_str).unwrap_or_default().to_owned();
    let folder = s("kind") == "folder";
    let modified = o
        .get("updatedAt")
        .and_then(Value::as_str)
        .and_then(|t| t.parse::<jiff::Timestamp>().ok())
        .map(|t| t.as_second())
        .unwrap_or(0);
    let mut rights = BTreeMap::new();
    let edit = s("role") != "view";
    for k in ["mayRead", "mayWrite", "mayRename", "mayDelete", "mayAddItems", "mayRemoveItems"] {
        rights.insert(k.to_owned(), k == "mayRead" || edit);
    }
    FileNode {
        account_id: DRIVE_ACCOUNT.to_owned(),
        id: s("id"),
        parent_id: s("parentId"),
        name: s("name"),
        is_directory: folder,
        content_type: if folder { String::new() } else { s("contentType") },
        blob_id: if folder { String::new() } else { format!("drive:{}", s("id")) },
        size: o.get("size").and_then(Value::as_i64).unwrap_or(0),
        created: modified,
        modified,
        role: String::new(),
        my_rights: Some(rights),
    }
}

fn items(v: &Value) -> Vec<FileNode> {
    let out: Vec<FileNode> = v
        .get("items")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|o| o.get("trashedAt").is_none_or(Value::is_null))
        .map(node)
        .collect();
    remember(&out);
    out
}

impl Drive {
    async fn http(&self, m: Method, path: &str, body: Option<(&str, Vec<u8>)>, secs: u64) -> AppResult<reqwest::Response> {
        let (origin, _) = self.app.drive_target().ok_or_else(|| AppError::new(2083, "Sign in to Mailflare first."))?;
        let token = self.app.drive_token_for_dav().await.ok_or_else(signed_out)?;
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(secs))
            .build()
            .map_err(|e| AppError::new(2261, format!("couldn't start a connection: {e}")))?;
        let mut req = client
            .request(m, format!("{origin}{path}"))
            .header(AUTHORIZATION, format!("Bearer {token}"))
            .header(ACCEPT, "application/json");
        if let Some((ct, b)) = body {
            req = req.header(CONTENT_TYPE, ct).body(b);
        }
        let resp = req.send().await.map_err(|_| AppError::new(2261, "Couldn't reach Mailflare Drive."))?;
        let status = resp.status();
        if status.as_u16() == 401 {
            self.app.forget_drive_token().await;
            return Err(signed_out());
        }
        if !status.is_success() {
            let v: Value = resp.json().await.unwrap_or(Value::Null);
            let msg = v
                .get("error")
                .and_then(Value::as_str)
                .map(|e| format!("Drive: {e}"))
                .unwrap_or_else(|| format!("Mailflare Drive answered {status}."));
            return Err(AppError::new(2262, msg));
        }
        Ok(resp)
    }

    async fn json(&self, m: Method, path: &str, body: Option<Value>) -> AppResult<Value> {
        let has_body = body.is_some() || matches!(m, Method::POST | Method::PUT | Method::PATCH);
        let body = has_body.then(|| ("application/json", body.unwrap_or(json!({})).to_string().into_bytes()));
        let resp = self.http(m, path, body, 60).await?;
        let text = resp.text().await.unwrap_or_default();
        Ok(if text.trim().is_empty() { Value::Null } else { serde_json::from_str(&text).unwrap_or(Value::Null) })
    }

    /// Drive changed: Files reloads.
    fn changed(&self) {
        self.app.emit(
            super::sync_events::EVENT_PIM_CHANGED,
            vec![json!({ "accountId": DRIVE_ACCOUNT, "type": "FileNode" })],
        );
    }

    /// A folder's items ("" is the top of My Drive) and its breadcrumb.
    async fn list(&self, parent: &str) -> AppResult<(Vec<FileNode>, Vec<FileNode>)> {
        let path = if parent.is_empty() {
            "/api/drive/items".to_owned()
        } else {
            format!("/api/drive/items?parent={}", enc(parent))
        };
        let v = self.json(Method::GET, &path, None).await?;
        let list = items(&v);
        let crumbs: Vec<FileNode> = v
            .get("path")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .map(|c| {
                let id = c.get("id").and_then(Value::as_str).unwrap_or_default();
                known(id).unwrap_or_else(|_| FileNode {
                    account_id: DRIVE_ACCOUNT.to_owned(),
                    id: id.to_owned(),
                    name: c.get("name").and_then(Value::as_str).unwrap_or_default().to_owned(),
                    is_directory: true,
                    ..FileNode::default()
                })
            })
            .collect();
        Ok((list, crumbs))
    }

    async fn search(&self, q: &str) -> AppResult<Vec<FileNode>> {
        let v = self.json(Method::GET, &format!("/api/drive/items?q={}", enc(q.trim())), None).await?;
        Ok(items(&v))
    }

    async fn path(&self, id: &str) -> AppResult<Option<Vec<FileNode>>> {
        if id.is_empty() {
            return Ok(None);
        }
        let (_, crumbs) = self.list(id).await?;
        Ok((!crumbs.is_empty()).then_some(crumbs))
    }

    async fn names_in(&self, parent: &str) -> AppResult<HashSet<String>> {
        Ok(self.list(parent).await?.0.iter().map(|n| gostrings::to_lower(&n.name)).collect())
    }

    async fn create_folder(&self, parent: &str, name: &str) -> AppResult<FileNode> {
        let v = self
            .json(Method::POST, "/api/drive/items", Some(json!({ "name": name, "parentId": nullable(parent) })))
            .await?;
        let n = node(&v["item"]);
        remember(std::slice::from_ref(&n));
        Ok(n)
    }

    /// Uploads one file in Drive's resumable parts.
    async fn upload(&self, parent: &str, name: &str, src: Source, content_type: &str) -> AppResult<FileNode> {
        let (size, stamp) = match &src {
            Source::File(p) => {
                let meta = tokio::fs::metadata(p)
                    .await
                    .map_err(|_| AppError::new(2074, format!("read {}", base_name(p))))?;
                let mtime = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map_or(0, |d| d.as_millis());
                (meta.len(), mtime)
            }
            Source::Bytes(b) => (b.len() as u64, 0),
        };
        let ct = if content_type.is_empty() { "application/octet-stream" } else { content_type };
        let start = json!({
            "name": name,
            "size": size,
            "contentType": ct,
            "parentId": nullable(parent),
            "fingerprint": format!("{stamp}-{size}-{}", enc(name)).chars().take(100).collect::<String>(),
        });
        let s = self.json(Method::POST, "/api/drive/upload", Some(start)).await?;
        if s.get("complete").and_then(Value::as_bool) == Some(true) {
            let n = node(&s["item"]);
            remember(std::slice::from_ref(&n));
            return Ok(n);
        }
        let id = s.get("id").and_then(Value::as_str).unwrap_or_default().to_owned();
        if id.is_empty() {
            return Err(AppError::new(2262, "Drive didn't start the upload."));
        }
        let part_size = s.get("partSize").and_then(Value::as_u64).unwrap_or(size.max(1));
        let parts = s.get("parts").and_then(Value::as_u64).unwrap_or(0);
        let stored: HashSet<u64> = s
            .get("uploaded")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_u64)
            .collect();
        let mut file = match &src {
            Source::File(p) => Some(
                tokio::fs::File::open(p)
                    .await
                    .map_err(|_| AppError::new(2074, format!("open {}", base_name(p))))?,
            ),
            Source::Bytes(_) => None,
        };
        for index in 0..parts {
            if stored.contains(&(index + 1)) {
                continue;
            }
            let offset = index * part_size;
            let len = part_size.min(size.saturating_sub(offset)) as usize;
            let chunk = match (&src, file.as_mut()) {
                (Source::Bytes(b), _) => b[offset as usize..offset as usize + len].to_vec(),
                (_, Some(f)) => {
                    let mut buf = vec![0u8; len];
                    f.seek(std::io::SeekFrom::Start(offset)).await.map_err(|_| AppError::new(2074, "read upload"))?;
                    f.read_exact(&mut buf).await.map_err(|_| AppError::new(2074, "read upload"))?;
                    buf
                }
                _ => Vec::new(),
            };
            let path = format!("/api/drive/upload/{}?part={}", enc(&id), index + 1);
            let mut attempt = 0;
            loop {
                match self.http(Method::PUT, &path, Some(("application/octet-stream", chunk.clone())), 300).await {
                    Ok(_) => break,
                    Err(e) if e.code == 2260 => return Err(e),
                    Err(e) => {
                        attempt += 1;
                        if attempt >= 4 {
                            return Err(e);
                        }
                        tokio::time::sleep(Duration::from_millis(1000 << (attempt - 1))).await;
                    }
                }
            }
        }
        let done = self.json(Method::POST, &format!("/api/drive/upload/{}", enc(&id)), None).await?;
        let n = node(&done["item"]);
        remember(std::slice::from_ref(&n));
        Ok(n)
    }

    /// Downloads a Drive file to `dest` (through a `.part` file, so a cut-off download never looks finished).
    async fn download(&self, id: &str, dest: &Path) -> AppResult<()> {
        if let Some(dir) = dest.parent() {
            tokio::fs::create_dir_all(dir).await.map_err(|_| AppError::new(2081, "create download folder"))?;
        }
        let mut resp = self.http(Method::GET, &format!("/api/drive/items/{}/content", enc(id)), None, 900).await?;
        let part = dest.with_extension(format!(
            "{}part",
            dest.extension().map(|e| format!("{}.", e.to_string_lossy())).unwrap_or_default()
        ));
        let mut f = tokio::fs::File::create(&part).await.map_err(|_| AppError::new(2081, "write download"))?;
        while let Some(chunk) = resp.chunk().await.map_err(|_| AppError::new(2261, "The download was cut off."))? {
            f.write_all(&chunk).await.map_err(|_| AppError::new(2081, "write download"))?;
        }
        f.flush().await.ok();
        drop(f);
        tokio::fs::rename(&part, dest).await.map_err(|_| AppError::new(2081, "write download"))?;
        Ok(())
    }

    /// The PC copy of a Drive file, downloaded again only after it changed.
    async fn local(&self, n: &FileNode, root_name: &str) -> AppResult<PathBuf> {
        if n.is_directory {
            return Err(AppError::new(2121, "folders cannot be opened"));
        }
        let app = self.app.clone();
        let name = root_name.to_owned();
        let root = app.blocking(move |a| a.local_data_dir(&name)).await?;
        let dir = root.join(format!("drive-{}-{}", safe_component(&n.id), n.modified));
        let path = dir.join(attachment_filename_of(&n.name));
        let fresh = tokio::fs::metadata(&path).await.map(|m| m.len() == n.size as u64).unwrap_or(false);
        if !fresh {
            self.download(&n.id, &path).await?;
        }
        Ok(path)
    }

    async fn open(&self, id: &str) -> AppResult<LocalFile> {
        let n = find(&self.app, id)?;
        let path = self.local(&n, "files").await?;
        let shown = path.to_string_lossy().into_owned();
        if is_dangerous(&path) {
            platform::reveal_path(&path).map_err(|_| AppError::new(2084, "open file"))?;
            return Ok(LocalFile { path: shown, revealed: true });
        }
        platform::open_path(&path).map_err(|_| AppError::new(2084, "open file"))?;
        Ok(LocalFile { path: shown, revealed: false })
    }

    async fn save_as(&self, id: &str) -> AppResult<String> {
        let n = find(&self.app, id)?;
        if n.is_directory {
            return Err(AppError::new(2121, "folders cannot be downloaded"));
        }
        let dialog = FileDialog {
            title: self.app.t("保存附件", &[]),
            default_filename: safe_filename(&n.name),
            filters: Vec::new(),
        };
        let Some(path) = self.app.save_file_dialog(dialog).await.map_err(|_| AppError::new(2070, "open save dialog"))? else {
            return Ok(String::new());
        };
        self.download(&n.id, &path).await?;
        Ok(path.to_string_lossy().into_owned())
    }

    /// Uploads files and whole folders from the PC, renaming when the name is taken ("Report (2).docx").
    async fn upload_paths(&self, parent: &str, paths: &[PathBuf]) -> AppResult<usize> {
        let mut count = 0;
        let mut seen = 0;
        let mut used = self.names_in(parent).await?;
        // (Drive folder, its taken names, PC paths to put there)
        let mut work: Vec<(String, HashSet<String>, Vec<PathBuf>)> = Vec::new();
        let mut top = Vec::new();
        for p in paths {
            let meta = tokio::fs::metadata(p).await.map_err(|_| AppError::new(2074, format!("read {}", base_name(p))))?;
            if meta.is_dir() {
                top.push(p.clone());
            } else {
                let name = unique_name(&base_name(p), &mut used);
                self.upload(parent, &name, Source::File(p.clone()), &attachment_type(p, "")).await?;
                count += 1;
            }
        }
        for dir in top {
            let name = unique_name(&base_name(&dir), &mut used);
            let folder = self.create_folder(parent, &name).await?;
            count += 1;
            work.push((folder.id, HashSet::new(), vec![dir]));
        }
        while let Some((folder, mut taken, dirs)) = work.pop() {
            for dir in dirs {
                let mut rd = tokio::fs::read_dir(&dir).await.map_err(|_| AppError::new(2074, format!("read {}", base_name(&dir))))?;
                while let Some(e) = rd.next_entry().await.map_err(|_| AppError::new(2074, "read folder"))? {
                    seen += 1;
                    if seen > MAX_UPLOAD_ENTRIES {
                        return Err(AppError::new(2076, format!("too many files (more than {MAX_UPLOAD_ENTRIES})")));
                    }
                    let p = e.path();
                    let Ok(ft) = e.file_type().await else { continue };
                    let name = unique_name(&base_name(&p), &mut taken);
                    if ft.is_dir() {
                        let sub = self.create_folder(&folder, &name).await?;
                        work.push((sub.id, HashSet::new(), vec![p]));
                    } else if ft.is_file() {
                        self.upload(&folder, &name, Source::File(p.clone()), &attachment_type(&p, "")).await?;
                    } else {
                        continue;
                    }
                    count += 1;
                }
            }
        }
        Ok(count)
    }

    /// Copies a file or a whole folder into `dest` (Drive has no copy: down to the PC and back up).
    async fn copy_tree(&self, src: &FileNode, dest: &str, used: &mut HashSet<String>) -> AppResult<()> {
        let app = self.app.clone();
        let tmp = app.blocking(|a| a.local_data_dir("drive-copy")).await?;
        let top = unique_name(&src.name, used);
        let mut stack: Vec<(FileNode, String, String, usize)> = vec![(src.clone(), dest.to_owned(), top, 0)];
        while let Some((n, into, name, depth)) = stack.pop() {
            if n.is_directory {
                if depth > MAX_COPY_DEPTH || n.id == into {
                    continue;
                }
                let folder = self.create_folder(&into, &name).await?;
                let (kids, _) = self.list(&n.id).await?;
                let mut taken = HashSet::new();
                for k in kids {
                    if k.id == folder.id {
                        continue;
                    }
                    let kn = unique_name(&k.name, &mut taken);
                    stack.push((k, folder.id.clone(), kn, depth + 1));
                }
            } else {
                let path = tmp.join(format!("{}-{}", safe_component(&n.id), attachment_filename_of(&n.name)));
                self.download(&n.id, &path).await?;
                let up = self.upload(&into, &name, Source::File(path.clone()), &n.content_type).await;
                let _ = tokio::fs::remove_file(&path).await;
                up?;
            }
        }
        Ok(())
    }
}

impl App {
    /// Compose "Attach from Drive": the Drive files, downloaded, attached like files dropped from Explorer.
    async fn drive_attach(self: &Arc<Self>, account: &str, ids: &[String]) -> AppResult<Value> {
        let d = Drive { app: self.clone() };
        let mut paths = Vec::new();
        for id in ids {
            let n = find(self, id)?;
            if n.is_directory {
                continue;
            }
            paths.push(d.local(&n, "drive-attach").await?.to_string_lossy().into_owned());
        }
        if paths.is_empty() {
            return Ok(Value::Array(Vec::new()));
        }
        reply(self.attach_paths(account, &paths).await?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drive_items_become_nodes() {
        let v = json!({ "items": [
            { "id": "drv_1", "kind": "folder", "name": "Taxes", "size": 0, "contentType": "application/x-directory", "parentId": null, "role": "owner", "trashedAt": null, "updatedAt": "2026-12-01T10:00:00.000Z" },
            { "id": "drv_2", "kind": "file", "name": "W-2.pdf", "size": 1234, "contentType": "application/pdf", "parentId": "drv_1", "role": "view", "trashedAt": null, "updatedAt": "2026-12-02T10:00:00.000Z" },
            { "id": "drv_3", "kind": "file", "name": "old.txt", "size": 1, "trashedAt": "2026-12-03T00:00:00.000Z", "updatedAt": "2026-12-02T10:00:00.000Z" }
        ]});
        let list = items(&v);
        assert_eq!(list.len(), 2);
        assert!(list[0].is_directory && list[0].parent_id.is_empty() && list[0].blob_id.is_empty());
        assert_eq!(list[1].parent_id, "drv_1");
        assert_eq!(list[1].size, 1234);
        assert_eq!(list[1].modified, 1_796_205_600);
        assert_eq!(list[1].my_rights.as_ref().unwrap()["mayWrite"], false);
        assert_eq!(known("drv_2").unwrap().name, "W-2.pdf");
        assert_eq!(enc("a b/c"), "a%20b%2Fc");
    }
}
