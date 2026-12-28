//! Post: Messages (the Worker's app at mail.williamsfyi.com/messages), natively. Your Google Messages texts (SMS, RCS,
//! group chats, reactions, pictures) come from messages-api on the VPS through the Worker, with Post's Mailflare
//! session (`/messages/api/…`, Bearer). A small loop here shows a Windows/macOS notification for each new text while
//! Post runs (clicking it opens that chat).

use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE};
use serde_json::Value;

use super::{App, Args};
use crate::{AppError, AppResult, notify::Notification};

pub(super) const ASYNC_METHODS: &[&str] = &["MessagesCall", "MessagesMedia", "MessagesUpload"];
const WATCH_EVERY: Duration = Duration::from_secs(15);
const MAX_MEDIA: usize = 60 * 1024 * 1024;
static WATCHING: AtomicBool = AtomicBool::new(false);
/// Each chat's newest message time already seen (so a text is announced once).
static SEEN: Mutex<Option<HashMap<String, i64>>> = Mutex::new(None);
/// The chat on screen right now (no notification for it).
static OPEN_CHAT: Mutex<String> = Mutex::new(String::new());

/// A path under /messages/api/ the screen may ask for: letters, digits and the characters of Matrix room IDs.
fn safe_path(p: &str) -> bool {
    !p.is_empty()
        && p.len() <= 600
        && !p.contains("..")
        && !p.starts_with('/')
        && p.chars().all(|c| c.is_ascii_alphanumeric() || "!:._%/-?=&".contains(c))
}

pub(super) async fn dispatch(app: &Arc<App>, method: &str, args: &Args) -> Option<AppResult<Value>> {
    if !ASYNC_METHODS.contains(&method) {
        return None;
    }
    let s = |i: usize| args.get::<Option<String>>(i).map(Option::unwrap_or_default);
    Some(
        async {
            match method {
                "MessagesCall" => {
                    let verb = s(0)?;
                    let path = s(1)?;
                    let body = s(2)?;
                    if !safe_path(&path) || (verb != "GET" && verb != "POST") {
                        return Err(AppError::bad_arguments(method));
                    }
                    if let Some(rest) = path.strip_prefix("open/") {
                        // The screen tells which chat is open (no notifications for it). Nothing to send.
                        if let Ok(mut o) = OPEN_CHAT.lock() {
                            *o = rest.to_owned();
                        }
                        return Ok(Value::Null);
                    }
                    let v = app.messages_call(&verb, &path, if body.is_empty() { None } else { Some(body.into_bytes()) }, None).await?;
                    if path == "chats" {
                        app.messages_announce(&v, false);
                    }
                    app.messages_watch();
                    Ok(v)
                }
                "MessagesMedia" => {
                    let path = s(0)?;
                    let thumb = s(1)?;
                    if !path.starts_with("media/") || !safe_path(&path) || !thumb.chars().all(|c| c.is_ascii_digit()) {
                        return Err(AppError::bad_arguments(method));
                    }
                    let q = if thumb.is_empty() { String::new() } else { format!("?thumb={thumb}") };
                    app.messages_media(&format!("{path}{q}")).await.map(Value::from)
                }
                "MessagesUpload" => {
                    let chat = s(0)?;
                    let name = s(1)?;
                    let mime = s(2)?;
                    let data = STANDARD.decode(s(3)?.as_bytes()).map_err(|_| AppError::bad_arguments(method))?;
                    if !chat.starts_with('!') || !safe_path(&chat) || data.len() > 100 * 1024 * 1024 {
                        return Err(AppError::bad_arguments(method));
                    }
                    let q: String = url::form_urlencoded::Serializer::new(String::new()).append_pair("name", &name).append_pair("type", &mime).finish();
                    let path = format!("chats/{}/upload?{q}", urlencoding_room(&chat));
                    app.messages_call("POST", &path, Some(data), Some(&mime)).await
                }
                _ => Err(AppError::bad_arguments(method)),
            }
        }
        .await,
    )
}

/// A room ID in a URL path: `!abc:server` -> `!abc%3Aserver`.
fn urlencoding_room(id: &str) -> String {
    id.replace('%', "%25").replace(':', "%3A")
}

impl App {
    async fn messages_client(&self) -> AppResult<(String, String, reqwest::Client)> {
        let (origin, _) = self.drive_target().ok_or_else(|| AppError::new(2320, "Sign in to Mailflare first."))?;
        let token = self
            .drive_token_for_dav()
            .await
            .ok_or_else(|| AppError::new(2321, "Sign in to Mailflare in Post (Drive or Tasks & Notes) to see your texts."))?;
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(120))
            .build()
            .map_err(|e| AppError::new(2322, format!("couldn't start a connection: {e}")))?;
        Ok((origin, token, client))
    }

    async fn messages_call(&self, verb: &str, path: &str, body: Option<Vec<u8>>, mime: Option<&str>) -> AppResult<Value> {
        let (origin, token, client) = self.messages_client().await?;
        let url = format!("{origin}/messages/api/{path}");
        let mut req = if verb == "GET" { client.get(url) } else { client.post(url).header(CONTENT_TYPE, mime.unwrap_or("application/json")).body(body.unwrap_or_else(|| b"{}".to_vec())) };
        req = req.header(AUTHORIZATION, format!("Bearer {token}")).header(ACCEPT, "application/json").header("X-Post-Client", "windows");
        let resp = req.send().await.map_err(|_| AppError::new(2322, "Couldn't reach Messages."))?;
        let status = resp.status().as_u16();
        let v: Value = resp.json().await.unwrap_or(Value::Null);
        if status == 401 {
            return Err(AppError::new(2321, "Sign in to Mailflare in Post (Drive or Tasks & Notes) to see your texts."));
        }
        if !(200..300).contains(&status) {
            let msg = v.get("error").and_then(Value::as_str).map(str::to_owned).unwrap_or_else(|| format!("Messages answered {status}."));
            return Err(AppError::new(2323, msg));
        }
        Ok(v)
    }

    /// A picture, video or file as a data: URL the screen can show.
    async fn messages_media(&self, path: &str) -> AppResult<String> {
        let (origin, token, client) = self.messages_client().await?;
        let resp = client
            .get(format!("{origin}/messages/api/{path}"))
            .header(AUTHORIZATION, format!("Bearer {token}"))
            .send()
            .await
            .map_err(|_| AppError::new(2322, "Couldn't reach Messages."))?;
        if !resp.status().is_success() {
            return Err(AppError::new(2324, "That picture isn't available."));
        }
        let mime = resp.headers().get(CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("application/octet-stream").split(';').next().unwrap_or_default().trim().to_owned();
        let bytes = resp.bytes().await.map_err(|_| AppError::new(2322, "Couldn't reach Messages."))?;
        if bytes.len() > MAX_MEDIA {
            return Err(AppError::new(2325, "That file is too big to show here."));
        }
        Ok(format!("data:{mime};base64,{}", STANDARD.encode(&bytes)))
    }

    /// Starts watching for new texts once (signed in to Mailflare).
    pub(super) fn messages_watch(&self) {
        if self.drive_target().is_none() || WATCHING.swap(true, Ordering::AcqRel) {
            return;
        }
        let (Ok(rt), Some(app)) = (tokio::runtime::Handle::try_current(), self.arc()) else {
            WATCHING.store(false, Ordering::Release);
            return;
        };
        rt.spawn(async move {
            loop {
                if let Ok(v) = app.messages_call("GET", "chats", None, None).await {
                    app.messages_announce(&v, true);
                }
                tokio::time::sleep(WATCH_EVERY).await;
            }
        });
    }

    /// With `tell`, a notification for each chat with a new incoming text since the last look. The first look only
    /// remembers.
    fn messages_announce(&self, v: &Value, tell: bool) {
        let Some(list) = v.get("chats").and_then(Value::as_array) else { return };
        let open = OPEN_CHAT.lock().map(|o| o.clone()).unwrap_or_default();
        let Ok(mut guard) = SEEN.lock() else { return };
        let first = guard.is_none();
        let seen = guard.get_or_insert_with(HashMap::new);
        for chat in list {
            let id = chat.get("id").and_then(Value::as_str).unwrap_or_default();
            let Some(last) = chat.get("last") else { continue };
            let ts = last.get("ts").and_then(Value::as_i64).unwrap_or(0);
            let before = seen.insert(id.to_owned(), ts).unwrap_or(0);
            if first || !tell || ts <= before || id == open {
                continue;
            }
            if last.get("fromMe").and_then(Value::as_bool) == Some(true) || chat.get("unread").and_then(Value::as_i64).unwrap_or(0) == 0 {
                continue;
            }
            if let Some((title, body)) = notice(chat, last) {
                self.send_notification(&Notification { title, body, action_id: format!("messages:{id}") });
            }
        }
    }
}

/// The notification for a chat's newest text: (title, body).
fn notice(chat: &Value, last: &Value) -> Option<(String, String)> {
    let name = chat.get("name").and_then(Value::as_str).unwrap_or("Messages");
    let group = chat.get("group").and_then(Value::as_bool) == Some(true);
    let sender = last.get("sender").and_then(Value::as_str).unwrap_or_default();
    let text = last.get("text").and_then(Value::as_str).unwrap_or_default();
    if text.is_empty() {
        return None;
    }
    let title = if group && !sender.is_empty() { format!("{name} · {sender}") } else { name.to_owned() };
    Some((title, text.chars().take(200).collect()))
}

#[cfg(test)]
mod tests {
    use super::{notice, safe_path, urlencoding_room};
    use serde_json::json;

    #[test]
    fn message_notices() {
        let chat = json!({ "name": "Family", "group": true });
        assert_eq!(notice(&chat, &json!({ "sender": "Dom", "text": "Pizza tonight" })).unwrap(), ("Family · Dom".to_owned(), "Pizza tonight".to_owned()));
        assert_eq!(notice(&json!({ "name": "Sarah" }), &json!({ "text": "Milk?" })).unwrap().0, "Sarah");
        assert!(notice(&chat, &json!({ "text": "" })).is_none());
    }

    #[test]
    fn paths() {
        assert!(safe_path("chats/!abc%3Aserver/messages?from=t1"));
        assert!(!safe_path("../secret"));
        assert!(!safe_path("/chats"));
        assert_eq!(urlencoding_room("!a:b"), "!a%3Ab");
    }
}
