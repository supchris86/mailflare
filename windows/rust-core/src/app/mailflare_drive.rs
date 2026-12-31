//! Post for Windows: Mailflare Drive, for the native Tasks & Notes.
//!
//! Drive takes only a signed-in Mailflare session (not the JMAP device key), exactly as on the phone, where
//! Post Calendar signs in once and keeps the session for its 30 days. Post asks for the password (and the
//! 2-factor code) once, keeps the session token in the Windows credential store, and passes the frontend's Drive
//! calls through to `/api/drive/…` on the signed-in Mailflare server. Nothing else can be reached this way.

use std::{sync::Arc, time::Duration};

use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE};
use serde_json::{Value, json};

use super::App;
use crate::{AppError, AppResult, accountid, config::AUTH_MAILFLARE};

const TOKEN_KEY: &str = "post.mailflare-drive.session";
const TIMEOUT: Duration = Duration::from_secs(40);

pub(super) const ASYNC_METHODS: &[&str] = &[
    "MailflareDriveStatus",
    "MailflareDriveSignIn",
    "MailflareDriveVerify",
    "MailflareDriveSignOut",
    "MailflareDriveCall",
    "MailflareWebSignInUrl",
    "MailflareDavStatus",
    "SearchAddresses",
];

pub(super) async fn dispatch(app: &Arc<App>, method: &str, args: &super::Args) -> Option<AppResult<Value>> {
    if !ASYNC_METHODS.contains(&method) {
        return None;
    }
    let s = |i: usize| args.get::<Option<String>>(i).map(Option::unwrap_or_default);
    Some(
        async {
            match method {
                "MailflareDriveStatus" => app.drive_status().await,
                "MailflareDriveSignIn" => app.drive_sign_in(&s(0)?).await,
                "MailflareDriveVerify" => app.drive_verify(&s(0)?, &s(1)?).await,
                "MailflareDriveSignOut" => app.drive_sign_out().await,
                "MailflareDriveCall" => app.drive_call(&s(0)?, &s(1)?, &s(2)?, &s(3)?).await,
                "MailflareWebSignInUrl" => app.web_sign_in_url(&s(0)?).await,
                "MailflareDavStatus" => Ok(serde_json::json!({
                    "attached": super::mailflare_dav::DAV_ATTACHED.load(std::sync::atomic::Ordering::Acquire),
                })),
                "SearchAddresses" => search_addresses(app, &s(0)?).await,
                _ => Err(AppError::not_implemented(method)),
            }
        }
        .await,
    )
}

fn client() -> AppResult<reqwest::Client> {
    reqwest::Client::builder()
        .timeout(TIMEOUT)
        .build()
        .map_err(|e| AppError::new(2080, format!("couldn't start a connection: {e}")))
}

fn explain(status: u16, j: &Value) -> String {
    let code = j.get("code").and_then(Value::as_str).unwrap_or_default();
    match code {
        "invalid_credentials" | "password_incorrect" => "That password didn't match.".into(),
        "code_mismatch" => "That code didn't match. Wait for the next one and try again.".into(),
        "rate_limited" => "Too many tries. Wait a minute and try again.".into(),
        "verification_required" => "This account signs in with a passkey, which Post can't use here.".into(),
        "passkey_expired" | "session_expired" => "The sign-in took too long. Start again.".into(),
        _ => j
            .get("error")
            .and_then(Value::as_str)
            .map(|e| format!("Mailflare: {e}"))
            .unwrap_or_else(|| format!("Mailflare didn't sign you in ({status}).")),
    }
}

impl App {
    /// The primary sign-in's Mailflare origin and email, when it is a Mailflare sign-in.
    pub(super) fn drive_target(&self) -> Option<(String, String)> {
        let st = self.read_state();
        let si = st.sign_in(accountid::PRIMARY)?;
        if si.cfg.auth_method != AUTH_MAILFLARE {
            return None;
        }
        let origin = super::signin_mailflare::origin(&si.cfg.server_host).ok()?;
        Some((origin, si.cfg.username.clone()))
    }

    pub(super) async fn drive_token_for_dav(&self) -> Option<String> {
        self.drive_token().await
    }

    async fn drive_token(&self) -> Option<String> {
        let kc = self.credentials.keychain().clone();
        let kept = tokio::task::spawn_blocking(move || kc.get(TOKEN_KEY).ok()).await.ok().flatten().filter(|t| !t.is_empty());
        if kept.is_some() {
            return kept;
        }
        // Post: signed in to Mailflare mail, signed in to everything. With no session (never had one, or it ran
        // out), Post asks Mailflare for a fresh one with the mail sign-in's device key, so Tasks & Notes, Contacts,
        // Drive, Clock and Packages never ask for the password again.
        self.renew_drive_session().await
    }

    /// A new Mailflare session from the primary sign-in's device key (`/api/auth/sso/renew`, our server image).
    /// Not asked again for 10 minutes after a refusal, so a Mailflare without it isn't asked on every call.
    async fn renew_drive_session(&self) -> Option<String> {
        static REFUSED_AT: std::sync::Mutex<Option<std::time::Instant>> = std::sync::Mutex::new(None);
        static RENEWING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
        if REFUSED_AT.lock().ok()?.is_some_and(|t| t.elapsed() < Duration::from_secs(600)) {
            return None;
        }
        let _one = RENEWING.lock().await;
        // Another call may have just renewed it.
        let kc = self.credentials.keychain().clone();
        if let Some(t) = tokio::task::spawn_blocking(move || kc.get(TOKEN_KEY).ok()).await.ok().flatten().filter(|t| !t.is_empty()) {
            return Some(t);
        }
        let (origin, _) = self.drive_target()?;
        let (endpoint, username) = {
            let st = self.read_state();
            let si = st.sign_in(accountid::PRIMARY)?;
            (si.cfg.session_endpoint.clone(), si.cfg.username.clone())
        };
        let creds = self.credentials.clone();
        let key = tokio::task::spawn_blocking(move || creds.load_password(&endpoint, &username).ok().flatten())
            .await
            .ok()
            .flatten()
            .filter(|k| !k.is_empty())?;
        let refused = || {
            if let Ok(mut r) = REFUSED_AT.lock() {
                *r = Some(std::time::Instant::now());
            }
            None
        };
        let Ok(resp) = client()
            .ok()?
            .post(format!("{origin}/api/auth/sso/renew"))
            .header(AUTHORIZATION, format!("Bearer {key}"))
            .header(ACCEPT, "application/json")
            .header(CONTENT_TYPE, "application/json")
            .body("{}")
            .send()
            .await
        else {
            return None; // offline: try again on the next call
        };
        if !resp.status().is_success() {
            return refused();
        }
        let j: Value = serde_json::from_str(&resp.text().await.unwrap_or_default()).unwrap_or(Value::Null);
        let Some(session) = j.get("session").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_owned) else {
            return refused();
        };
        if let Err(err) = self.save_drive_token(&session).await {
            tracing::warn!(error = %err, "keep renewed Mailflare session");
        }
        Some(session)
    }

    async fn save_drive_token(&self, token: &str) -> AppResult<()> {
        let kc = self.credentials.keychain().clone();
        let token = token.to_owned();
        tokio::task::spawn_blocking(move || kc.set(TOKEN_KEY, &token))
            .await
            .map_err(|_| AppError::new(2996, "internal task failed"))?
            .map_err(|e| AppError::new(2081, format!("couldn't keep the Drive sign-in: {e}")))?;
        // Signed in to Mailflare again: Calendar and Contacts can connect now, not in up to five minutes.
        super::mailflare_dav::DAV_WAKE.notify_one();
        Ok(())
    }

    /// The session from "Sign in with Mailflare" (the same approval that gave the device key).
    pub(super) async fn save_drive_session(&self, token: &str) -> AppResult<()> {
        self.save_drive_token(token).await
    }

    /// A one-time address that signs a built-in browser view in to Mailflare and opens `next` there.
    async fn web_sign_in_url(&self, next: &str) -> AppResult<Value> {
        let (origin, _) = self.drive_target().ok_or_else(|| AppError::new(2083, "Sign in to Mailflare first."))?;
        let Some(token) = self.drive_token().await else { return Ok(Value::Null) };
        let resp = client()?
            .post(format!("{origin}/api/auth/sso/web"))
            .header(AUTHORIZATION, format!("Bearer {token}"))
            .header(CONTENT_TYPE, "application/json")
            .body("{}")
            .send()
            .await
            .map_err(|_| AppError::new(2082, "Couldn't reach Mailflare."))?;
        if !resp.status().is_success() {
            return Ok(Value::Null);
        }
        let j: Value = serde_json::from_str(&resp.text().await.unwrap_or_default()).unwrap_or(Value::Null);
        let Some(ticket) = j.get("ticket").and_then(Value::as_str) else { return Ok(Value::Null) };
        let mut url = url::Url::parse(&format!("{origin}/api/auth/sso/web")).map_err(|_| AppError::new(2070, "bad server address"))?;
        url.query_pairs_mut().append_pair("ticket", ticket).append_pair("next", next);
        Ok(Value::String(url.into()))
    }

    pub(super) async fn forget_drive_token(&self) {
        let kc = self.credentials.keychain().clone();
        let _ = tokio::task::spawn_blocking(move || kc.delete_if_exists(TOKEN_KEY)).await;
    }

    async fn drive_status(self: &Arc<Self>) -> AppResult<Value> {
        let Some((origin, email)) = self.drive_target() else {
            return Ok(json!({ "available": false }));
        };
        let signed_in = self.drive_token().await.is_some();
        Ok(json!({ "available": true, "signedIn": signed_in, "origin": origin, "email": email }))
    }

    async fn auth_post(origin: &str, path: &str, body: Value) -> AppResult<(u16, Value)> {
        let resp = client()?
            .post(format!("{origin}{path}"))
            .header(ACCEPT, "application/json")
            .header(CONTENT_TYPE, "application/json")
            .body(body.to_string())
            .send()
            .await
            .map_err(|_| AppError::new(2082, "Couldn't reach Mailflare. Check your connection."))?;
        let status = resp.status().as_u16();
        let j = serde_json::from_str(&resp.text().await.unwrap_or_default()).unwrap_or(Value::Null);
        Ok((status, j))
    }

    /// Step one: the password (the email is the signed-in one).
    async fn drive_sign_in(self: &Arc<Self>, password: &str) -> AppResult<Value> {
        let (origin, email) = self.drive_target().ok_or_else(|| AppError::new(2083, "Sign in to Mailflare first."))?;
        if password.is_empty() {
            return Err(AppError::new(2051, "Enter your Mailflare password."));
        }
        let (status, j) = Self::auth_post(&origin, "/api/auth/login", json!({ "email": email, "password": password })).await?;
        if status == 200 && j.get("mfaRequired").and_then(Value::as_bool) == Some(true) {
            let can_code = j
                .get("methods")
                .and_then(Value::as_array)
                .is_none_or(|m| m.iter().any(|x| matches!(x.as_str(), Some("totp" | "recovery"))));
            if !can_code {
                return Err(AppError::new(2084, "This account signs in with a passkey, which Post can't use here."));
            }
            let challenge = j.get("challengeToken").and_then(Value::as_str).unwrap_or_default();
            return Ok(json!({ "needsCode": true, "challengeToken": challenge }));
        }
        if status == 200 {
            if let Some(token) = j.get("token").and_then(Value::as_str) {
                self.save_drive_token(token).await?;
                return Ok(json!({ "signedIn": true }));
            }
        }
        Err(AppError::new(2085, explain(status, &j)))
    }

    /// Step two: the 2-factor code.
    async fn drive_verify(self: &Arc<Self>, challenge: &str, code: &str) -> AppResult<Value> {
        let (origin, _) = self.drive_target().ok_or_else(|| AppError::new(2083, "Sign in to Mailflare first."))?;
        let code: String = code.chars().filter(|c| !c.is_whitespace()).collect();
        let (status, j) =
            Self::auth_post(&origin, "/api/auth/mfa/verify", json!({ "challengeToken": challenge, "code": code })).await?;
        if status == 200 {
            if let Some(token) = j.get("token").and_then(Value::as_str) {
                self.save_drive_token(token).await?;
                return Ok(json!({ "signedIn": true }));
            }
        }
        Err(AppError::new(2085, explain(status, &j)))
    }

    async fn drive_sign_out(self: &Arc<Self>) -> AppResult<Value> {
        if let (Some((origin, _)), Some(token)) = (self.drive_target(), self.drive_token().await) {
            if let Ok(c) = client() {
                let _ = c
                    .post(format!("{origin}/api/auth/logout"))
                    .header(AUTHORIZATION, format!("Bearer {token}"))
                    .header(CONTENT_TYPE, "application/json")
                    .body("{}")
                    .send()
                    .await;
            }
        }
        self.forget_drive_token().await;
        Ok(Value::Null)
    }

    /// One Drive call: `method`, a path under `/api/drive/`, an optional body (JSON or text) and its type.
    /// Answers `{ status, body }`; a 401 also forgets the session so the frontend asks to sign in again.
    async fn drive_call(self: &Arc<Self>, method: &str, path: &str, body: &str, content_type: &str) -> AppResult<Value> {
        let (origin, _) = self.drive_target().ok_or_else(|| AppError::new(2083, "Sign in to Mailflare first."))?;
        if !path.starts_with("/api/drive/") || path.contains("..") || path.contains("://") {
            return Err(AppError::new(2086, "only Mailflare Drive can be reached this way"));
        }
        let Some(mut token) = self.drive_token().await else {
            return Ok(json!({ "status": 401, "body": "" }));
        };
        let m = reqwest::Method::from_bytes(method.to_ascii_uppercase().as_bytes())
            .map_err(|_| AppError::new(2086, "unknown method"))?;
        // A session that ran out is replaced from the mail sign-in once (see `drive_token`), and the call made again.
        for attempt in 0..2 {
            let mut req = client()?
                .request(m.clone(), format!("{origin}{path}"))
                .header(AUTHORIZATION, format!("Bearer {token}"))
                .header(ACCEPT, "application/json");
            if let Ok(tz) = iana_time_zone() {
                req = req.header("X-Time-Zone", tz);
            }
            if !body.is_empty() || matches!(method, "POST" | "PUT" | "PATCH") {
                let ct = if content_type.is_empty() { "application/json" } else { content_type };
                req = req.header(CONTENT_TYPE, ct).body(body.to_owned());
            }
            let resp = req
                .send()
                .await
                .map_err(|_| AppError::new(2082, "Couldn't reach Mailflare Drive. Changes are kept on this PC."))?;
            let status = resp.status().as_u16();
            let text = resp.text().await.unwrap_or_default();
            if status == 401 {
                self.forget_drive_token().await;
                if attempt == 0 {
                    if let Some(t) = self.renew_drive_session().await {
                        token = t;
                        continue;
                    }
                }
            }
            return Ok(json!({ "status": status, "body": text }));
        }
        Ok(json!({ "status": 401, "body": "" }))
    }
}

/// The PC's time zone name for Mailflare (it dates things in the person's zone); best effort.
fn iana_time_zone() -> Result<String, ()> {
    std::env::var("TZ").map_err(|_| ())
}

/// Post: real addresses for an event's location, as you type (Photon: OpenStreetMap data, no key needed).
/// Answers `[{ label, name, lat, lon }]`, at most six.
async fn search_addresses(app: &Arc<App>, query: &str) -> AppResult<Value> {
    let q = query.trim();
    if q.chars().count() < 2 {
        return Ok(Value::Array(Vec::new()));
    }
    // Contacts' own addresses first ("David" → David's home), then real places.
    let mut out = contact_addresses(app, q);
    if q.chars().count() < 3 {
        return Ok(Value::Array(out));
    }
    let mut url = url::Url::parse("https://photon.komoot.io/api/").map_err(|_| AppError::new(2090, "bad address service"))?;
    url.query_pairs_mut().append_pair("q", q).append_pair("limit", "6").append_pair("lang", "en");
    let resp = client()?
        .get(url)
        .header(reqwest::header::USER_AGENT, "Post for Windows (Mailflare)")
        .timeout(std::time::Duration::from_secs(8))
        .send()
        .await
        .map_err(|_| AppError::new(2091, "Couldn't look up addresses."))?;
    let j: Value = resp.json().await.unwrap_or(Value::Null);
    for f in j.get("features").and_then(Value::as_array).into_iter().flatten() {
        let p = &f["properties"];
        let get = |k: &str| p.get(k).and_then(Value::as_str).unwrap_or_default().trim().to_owned();
        let name = get("name");
        let street = match (get("housenumber"), get("street")) {
            (n, st) if !n.is_empty() && !st.is_empty() => format!("{n} {st}"),
            (_, st) => st,
        };
        let city = if get("city").is_empty() { get("county") } else { get("city") };
        let region = [get("state"), get("postcode")].into_iter().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(" ");
        let mut parts: Vec<String> = Vec::new();
        if !name.is_empty() && name != street {
            parts.push(name.clone());
        }
        for x in [street, city, region, get("country")] {
            if !x.is_empty() && !parts.contains(&x) {
                parts.push(x);
            }
        }
        if parts.is_empty() {
            continue;
        }
        let c = f["geometry"]["coordinates"].as_array().cloned().unwrap_or_default();
        out.push(json!({
            "label": parts.join(", "),
            "name": if name.is_empty() { parts[0].clone() } else { name },
            "lon": c.first().and_then(Value::as_f64),
            "lat": c.get(1).and_then(Value::as_f64),
        }));
    }
    Ok(Value::Array(out))
}

/// Addresses of contacts whose name or address matches (JSContact `addresses`), as `{ label, name, contact }`.
fn contact_addresses(app: &Arc<App>, q: &str) -> Vec<Value> {
    let Ok(store) = app.store() else { return Vec::new() };
    let Ok(objects) = store.all_contact_objects() else { return Vec::new() };
    let needle = q.to_lowercase();
    let mut out = Vec::new();
    for o in objects {
        let Ok(card) = serde_json::from_str::<Value>(&o.raw) else { continue };
        let name = card
            .pointer("/name/full")
            .and_then(Value::as_str)
            .map(str::to_owned)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| {
                card.pointer("/name/components")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter(|c| matches!(c.get("kind").and_then(Value::as_str), Some("given" | "surname")))
                    .filter_map(|c| c.get("value").and_then(Value::as_str))
                    .collect::<Vec<_>>()
                    .join(" ")
            });
        let Some(addresses) = card.get("addresses").and_then(Value::as_object) else { continue };
        for a in addresses.values() {
            let full = a.get("full").and_then(Value::as_str).map(str::to_owned).filter(|s| !s.trim().is_empty()).unwrap_or_else(|| {
                a.get("components")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter(|c| c.get("kind").and_then(Value::as_str) != Some("separator"))
                    .filter_map(|c| c.get("value").and_then(Value::as_str))
                    .collect::<Vec<_>>()
                    .join(" ")
            });
            let full = full.split_whitespace().collect::<Vec<_>>().join(" ");
            if full.is_empty() || !(name.to_lowercase().contains(&needle) || full.to_lowercase().contains(&needle)) {
                continue;
            }
            let ctx = a.get("contexts").and_then(Value::as_object);
            let kind = if ctx.is_some_and(|c| c.contains_key("work")) { "Work" } else if ctx.is_some_and(|c| c.contains_key("private")) { "Home" } else { "Address" };
            out.push(json!({ "label": full, "name": format!("{name} · {kind}"), "contact": true }));
            if out.len() >= 4 {
                return out;
            }
        }
    }
    out
}
