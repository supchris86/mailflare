//! Post: Mailflare's Calls (voice and video calls on Cloudflare RealtimeKit), natively: the list of rooms, starting a
//! call and deleting a room go to `/api/calls/meetings` with Post's Mailflare session; the call itself is Mailflare's
//! call page in a window of its own (the shell's `OpenCallWindow`), signed in through `MailflareWebSignInUrl`.

use std::{sync::Arc, time::Duration};

use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE};
use serde_json::{Value, json};

use super::{App, Args};
use crate::{AppError, AppResult};

pub(super) const ASYNC_METHODS: &[&str] = &["CallsList", "CallsStart", "CallsDelete", "CallsForEvent", "CallsForEventDelete"];
const MEETINGS: &str = "/api/calls/meetings";
/// Post's server route for an event's own room (vps/patches/web/meeting.route.ts).
const EVENT_MEETING: &str = "/api/post/meeting";

pub(super) async fn dispatch(app: &Arc<App>, method: &str, args: &Args) -> Option<AppResult<Value>> {
    if !ASYNC_METHODS.contains(&method) {
        return None;
    }
    Some(
        async {
            match method {
                "CallsList" => app.calls_call(reqwest::Method::GET, MEETINGS, None).await,
                "CallsStart" => {
                    let video: bool = args.get::<Option<bool>>(0)?.unwrap_or(true);
                    app.calls_call(reqwest::Method::POST, MEETINGS, Some(json!({ "video": video }))).await
                }
                "CallsDelete" => {
                    let id: String = args.get(0)?;
                    let q = format!("?id={}", url::form_urlencoded::byte_serialize(id.as_bytes()).collect::<String>());
                    app.calls_call(reqwest::Method::DELETE, &format!("{MEETINGS}{q}"), None).await
                }
                "CallsForEvent" => {
                    let (r, title): (String, String) = (args.get(0)?, args.get(1)?);
                    let (start, end): (i64, i64) = (args.get(2)?, args.get(3)?);
                    let body = json!({ "ref": r, "title": title, "startsAt": start, "endsAt": end, "video": true });
                    app.calls_call(reqwest::Method::POST, EVENT_MEETING, Some(body)).await
                }
                "CallsForEventDelete" => {
                    let r: String = args.get(0)?;
                    let q = format!("?ref={}", url::form_urlencoded::byte_serialize(r.as_bytes()).collect::<String>());
                    app.calls_call(reqwest::Method::DELETE, &format!("{EVENT_MEETING}{q}"), None).await
                }
                _ => Err(AppError::not_implemented(method)),
            }
        }
        .await,
    )
}

impl App {
    async fn calls_call(&self, m: reqwest::Method, path: &str, body: Option<Value>) -> AppResult<Value> {
        let (origin, _) = self.drive_target().ok_or_else(|| AppError::new(2280, "Sign in to Mailflare first."))?;
        let token = self
            .drive_token_for_dav()
            .await
            .ok_or_else(|| AppError::new(2281, "Sign in to Mailflare in Post (Drive or Tasks & Notes) to use Calls."))?;
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(45))
            .build()
            .map_err(|e| AppError::new(2282, format!("couldn't start a connection: {e}")))?;
        let mut req = client
            .request(m, format!("{origin}{path}"))
            .header(AUTHORIZATION, format!("Bearer {token}"))
            .header(ACCEPT, "application/json");
        if let Some(b) = body {
            req = req.header(CONTENT_TYPE, "application/json").body(b.to_string());
        }
        let resp = req.send().await.map_err(|_| AppError::new(2282, "Couldn't reach Mailflare's Calls."))?;
        let status = resp.status().as_u16();
        if status == 401 {
            self.forget_drive_token().await;
            return Err(AppError::new(2281, "Sign in to Mailflare in Post (Drive or Tasks & Notes) to use Calls."));
        }
        let v: Value = resp.json().await.unwrap_or(Value::Null);
        if !(200..300).contains(&status) {
            let msg = v
                .get("error")
                .and_then(Value::as_str)
                .map(str::to_owned)
                .unwrap_or_else(|| if status == 404 && path.starts_with(EVENT_MEETING) { "Mailflare needs its latest Post update for event calls.".into() } else if status == 404 { "Calls isn't switched on for this Mailflare.".into() } else { format!("Calls answered {status}.") });
            return Err(AppError::new(2283, msg));
        }
        Ok(v)
    }
}
