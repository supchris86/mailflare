//! Post: "Ask" on Post's home page: Mailflare's own assistant (`/api/agent/chat`, the one in Mail and the web Clock),
//! with Post's Mailflare session. The answer streams back to the page as `agent:event` events, one per line Mailflare
//! sends (`{ reqId, ev }`), then `{ reqId, done, conversationId }`.

use std::{
    collections::HashSet,
    sync::{Arc, Mutex, PoisonError},
    time::Duration,
};

use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE};
use serde_json::{Value, json};

use super::{App, Args};
use crate::{AppError, AppResult};

pub(super) const ASYNC_METHODS: &[&str] = &["AgentAsk", "AgentStop"];
const EVENT: &str = "agent:event";
static STOPPED: Mutex<Option<HashSet<String>>> = Mutex::new(None);

fn stopped(id: &str) -> bool {
    STOPPED.lock().unwrap_or_else(PoisonError::into_inner).as_ref().is_some_and(|s| s.contains(id))
}

pub(super) async fn dispatch(app: &Arc<App>, method: &str, args: &Args) -> Option<AppResult<Value>> {
    if !ASYNC_METHODS.contains(&method) {
        return None;
    }
    let s = |i: usize| args.get::<Option<String>>(i).map(Option::unwrap_or_default);
    Some(
        async {
            match method {
                "AgentAsk" => {
                    let (id, text, conversation, tz) = (s(0)?, s(1)?, s(2)?, s(3)?);
                    if id.is_empty() || text.trim().is_empty() {
                        return Err(AppError::bad_arguments(method));
                    }
                    let app2 = Arc::clone(app);
                    tokio::spawn(async move {
                        let r = app2.agent_stream(&id, &text, &conversation, &tz).await;
                        let mut done = json!({ "reqId": id, "done": true });
                        match r {
                            Ok(cid) => done["conversationId"] = json!(cid),
                            Err(e) => done["error"] = json!(e.message),
                        }
                        app2.emit(EVENT, vec![done]);
                        if let Some(s) = STOPPED.lock().unwrap_or_else(PoisonError::into_inner).as_mut() {
                            s.remove(&id);
                        }
                    });
                    Ok(json!({ "started": true }))
                }
                "AgentStop" => {
                    STOPPED.lock().unwrap_or_else(PoisonError::into_inner).get_or_insert_with(HashSet::new).insert(s(0)?);
                    Ok(Value::Null)
                }
                _ => Err(AppError::not_implemented(method)),
            }
        }
        .await,
    )
}

impl App {
    async fn agent_stream(&self, id: &str, text: &str, conversation: &str, tz: &str) -> AppResult<String> {
        let (origin, _) = self.drive_target().ok_or_else(|| AppError::new(2300, "Sign in to Mailflare first."))?;
        let token = self
            .drive_token_for_dav()
            .await
            .ok_or_else(|| AppError::new(2301, "Sign in to Mailflare in Post (Drive or Tasks & Notes) to use the assistant."))?;
        let mailbox = Self::mailbox_id(&self.mailflare_mailbox().await?)?;
        let mut body = json!({ "mailboxId": mailbox, "text": text, "timeZone": if tz.is_empty() { "UTC" } else { tz } });
        if !conversation.is_empty() {
            body["conversationId"] = json!(conversation);
        }
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(20))
            .build()
            .map_err(|e| AppError::new(2302, format!("couldn't start a connection: {e}")))?;
        let mut resp = client
            .post(format!("{origin}/api/agent/chat"))
            .header(AUTHORIZATION, format!("Bearer {token}"))
            .header(ACCEPT, "application/x-ndjson, application/json")
            .header(CONTENT_TYPE, "application/json")
            .body(body.to_string())
            .send()
            .await
            .map_err(|_| AppError::new(2302, "Couldn't reach Mailflare's assistant."))?;
        let status = resp.status().as_u16();
        if status == 401 {
            self.forget_drive_token().await;
            return Err(AppError::new(2301, "Sign in to Mailflare in Post (Drive or Tasks & Notes) to use the assistant."));
        }
        if !(200..300).contains(&status) {
            let v: Value = resp.json().await.unwrap_or(Value::Null);
            let msg = v.get("error").and_then(Value::as_str).map(str::to_owned).unwrap_or_else(|| format!("The assistant answered {status}."));
            return Err(AppError::new(2303, msg));
        }
        let mut cid = resp.headers().get("X-Conversation-Id").and_then(|v| v.to_str().ok()).unwrap_or(conversation).to_owned();
        let mut buf: Vec<u8> = Vec::new();
        let mut line = |raw: &[u8], cid: &mut String| {
            let Ok(ev) = serde_json::from_slice::<Value>(raw) else { return };
            if let Some(c) = ev.get("conversationId").and_then(Value::as_str) {
                *cid = c.to_owned();
            }
            self.emit(EVENT, vec![json!({ "reqId": id, "ev": ev })]);
        };
        loop {
            if stopped(id) {
                break;
            }
            let chunk = tokio::time::timeout(Duration::from_secs(180), resp.chunk())
                .await
                .map_err(|_| AppError::new(2302, "The assistant stopped answering."))?
                .map_err(|_| AppError::new(2302, "The assistant's answer was cut off."))?;
            let Some(chunk) = chunk else { break };
            buf.extend_from_slice(&chunk);
            while let Some(pos) = buf.iter().position(|&b| b == b'\n') {
                let raw: Vec<u8> = buf.drain(..=pos).collect();
                if raw.iter().any(|b| !b.is_ascii_whitespace()) {
                    line(&raw, &mut cid);
                }
            }
        }
        if buf.iter().any(|b| !b.is_ascii_whitespace()) {
            line(&buf, &mut cid);
        }
        Ok(cid)
    }
}
