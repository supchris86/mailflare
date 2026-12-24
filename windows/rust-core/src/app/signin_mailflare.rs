//! Post for Windows: signing in to Mailflare the way Post for Android does.
//!
//! `POST /api/auth/device` takes the email and password, then the 2-factor code when the account has
//! one, and answers with a JMAP device key. Post keeps that key in the Windows credential store and sends
//! it as a Bearer token; the person can see and revoke it under Settings → Devices in Mailflare. The
//! password only ever goes to the Mailflare server being signed in to, and is never stored.

use std::{sync::Arc, time::Duration};

use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE};
use serde_json::{Value, json};

use super::{App, signin_connect::Accept, state::not_signed_in};
use crate::{
    AppError, AppResult, auth,
    config::{AUTH_MAILFLARE, Config},
};

const TIMEOUT: Duration = Duration::from_secs(30);

/// What the sign-in page needs to know after a step.
fn needs_code(challenge: &str) -> Value {
    json!({ "needsCode": true, "challengeToken": challenge })
}

fn signed_in() -> Value {
    json!({ "signedIn": true })
}

/// `https://host` for whatever the person typed ("mail.example.com", a full URL, …).
pub(super) fn origin(server: &str) -> AppResult<String> {
    let endpoint = auth::session_endpoint(server)?;
    let origin = endpoint.trim_end_matches("/.well-known/jmap").to_owned();
    if !origin.starts_with("https://") {
        return Err(AppError::new(2070, "Mailflare needs an https:// address"));
    }
    Ok(origin)
}

fn device_name() -> String {
    let host = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_default();
    let host = host.trim();
    let base = if host.is_empty() { "Windows PC".to_owned() } else { host.to_owned() };
    format!("{base} (Post for Windows)").chars().take(100).collect()
}

fn client() -> AppResult<reqwest::Client> {
    reqwest::Client::builder()
        .timeout(TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| AppError::new(2071, format!("couldn't start a connection: {e}")))
}

enum Step {
    Key { key: String, email: String },
    Code(String),
}

/// One call to Mailflare's device sign-in.
async fn device_call(origin: &str, body: Value) -> AppResult<Step> {
    let host = origin.trim_start_matches("https://").to_owned();
    let resp = client()?
        .post(format!("{origin}/api/auth/device"))
        .header(ACCEPT, "application/json")
        .header(CONTENT_TYPE, "application/json")
        .body(body.to_string())
        .send()
        .await
        .map_err(|_| AppError::new(2072, format!("Couldn't reach {host}. Check the address and your connection.")))?;
    let status = resp.status().as_u16();
    let text = resp.text().await.unwrap_or_default();
    let j: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    let s = |k: &str| j.get(k).and_then(Value::as_str).map(str::to_owned);
    if (200..300).contains(&status) {
        if j.get("mfaRequired").and_then(Value::as_bool) == Some(true) {
            if let Some(c) = s("challengeToken") {
                return Ok(Step::Code(c));
            }
        }
        if let Some(key) = s("key") {
            return Ok(Step::Key { key, email: s("email").unwrap_or_default() });
        }
        return Err(AppError::new(2073, format!("{host} doesn't look like a Mailflare server.")));
    }
    let msg = match status {
        401 if body.get("code").is_some() => {
            s("error").unwrap_or_else(|| "That code didn't work. Try the newest one.".into())
        }
        401 => "Wrong email or password.".into(),
        404 | 405 => format!("{host} doesn't look like a Mailflare server."),
        429 => s("error").unwrap_or_else(|| "Too many attempts. Wait a minute and try again.".into()),
        _ => s("error").unwrap_or_else(|| format!("Mailflare didn't sign you in ({status}).")),
    };
    Err(AppError::new(2074, msg))
}

/// Best effort: revoke a device key (signing out). Mailflare drops its push registration too.
pub(crate) async fn revoke(origin: &str, key: &str) {
    if let Ok(c) = client() {
        let _ = c
            .delete(format!("{origin}/api/auth/device"))
            .header(AUTHORIZATION, format!("Bearer {key}"))
            .send()
            .await;
    }
}

impl App {
    /// Step one: email and password. Signs in (mail, Tasks & Notes and the plugins at once, no browser),
    /// or asks for the 2-factor code.
    ///
    /// Mailflare's own sign-in gives a session; that session then asks Sign in with Mailflare for this device's
    /// key (the same grant the browser approval makes), so one password covers everything. A Mailflare without
    /// Sign in with Mailflare falls back to the device-key sign-in alone (challenges then start with `d:`).
    pub(super) async fn mailflare_sign_in(
        self: &Arc<Self>,
        id: &str,
        server: &str,
        email: &str,
        password: &str,
    ) -> AppResult<Value> {
        if server.trim().is_empty() || email.trim().is_empty() || password.is_empty() {
            return Err(AppError::new(2051, "Server, email and password are all required."));
        }
        let origin = origin(server)?;
        let email_l = email.trim().to_lowercase();
        let (status, j) = Self::auth_json(&origin, "/api/auth/login", None, json!({ "email": email_l, "password": password })).await?;
        if status == 200 && j.get("mfaRequired").and_then(Value::as_bool) == Some(true) {
            let can_code = j
                .get("methods")
                .and_then(Value::as_array)
                .is_none_or(|m| m.iter().any(|x| matches!(x.as_str(), Some("totp" | "recovery"))));
            if !can_code {
                return Err(AppError::new(2084, "This account signs in with a passkey only. Use \"Sign in with a passkey\" below."));
            }
            let challenge = j.get("challengeToken").and_then(Value::as_str).unwrap_or_default();
            return Ok(needs_code(challenge));
        }
        if status == 200 {
            if let Some(session) = j.get("token").and_then(Value::as_str) {
                return self.finish_with_session(id, server, &origin, &email_l, session, Some(password)).await;
            }
        }
        if status == 401 || status == 400 || status == 403 || status == 429 {
            let msg = j.get("error").and_then(Value::as_str).unwrap_or("Wrong email or password.");
            return Err(AppError::new(2073, msg.to_owned()));
        }
        // Couldn't use Mailflare's own sign-in: the device-key sign-in alone.
        let step = match device_call(&origin, json!({ "email": email_l, "password": password, "deviceName": device_name() })).await? {
            Step::Code(c) => Step::Code(format!("d:{c}")),
            other => other,
        };
        self.finish_mailflare_step(id, server, email, step).await
    }

    /// Step two: the 2-factor code, with the challenge from step one.
    pub(super) async fn mailflare_verify_code(
        self: &Arc<Self>,
        id: &str,
        server: &str,
        email: &str,
        challenge: &str,
        code: &str,
    ) -> AppResult<Value> {
        let code: String = code.chars().filter(|c| !c.is_whitespace()).collect();
        if code.is_empty() {
            return Err(AppError::new(2051, "Enter the code from your authenticator app."));
        }
        let origin = origin(server)?;
        if let Some(device_challenge) = challenge.strip_prefix("d:") {
            let step = device_call(&origin, json!({ "challengeToken": device_challenge, "code": code, "deviceName": device_name() })).await?;
            return self.finish_mailflare_step(id, server, email, step).await;
        }
        let (status, j) = Self::auth_json(&origin, "/api/auth/mfa/verify", None, json!({ "challengeToken": challenge, "code": code })).await?;
        match j.get("token").and_then(Value::as_str) {
            Some(session) if status == 200 => {
                self.finish_with_session(id, server, &origin, &email.trim().to_lowercase(), session, None).await
            }
            _ => Err(AppError::new(
                2073,
                j.get("error").and_then(Value::as_str).unwrap_or("That code didn't work. Try the newest one.").to_owned(),
            )),
        }
    }

    /// With a Mailflare session: this device's key (for mail) and a session of its own (Tasks & Notes, plugins).
    async fn finish_with_session(
        self: &Arc<Self>,
        id: &str,
        server: &str,
        origin: &str,
        email: &str,
        session: &str,
        password: Option<&str>,
    ) -> AppResult<Value> {
        use base64::Engine as _;
        use sha2::{Digest as _, Sha256};
        let verifier = random_b64(48);
        let challenge = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
        let redirect = "http://127.0.0.1/sso";
        let (status, grant) = Self::auth_json(
            origin,
            "/api/auth/sso/grant",
            Some(session),
            json!({ "clientId": "post-windows", "redirectUri": redirect, "codeChallenge": challenge, "deviceName": device_name() }),
        )
        .await?;
        let code = grant.get("code").and_then(Value::as_str).unwrap_or_default().to_owned();
        if status == 404 || code.is_empty() {
            // No Sign in with Mailflare on this server: keep the session for Drive and get the key the old way.
            let _ = self.save_drive_session(session).await;
            return match password {
                Some(p) => {
                    let step = device_call(origin, json!({ "email": email, "password": p, "deviceName": device_name() })).await?;
                    let step = match step {
                        Step::Code(c) => Step::Code(format!("d:{c}")),
                        other => other,
                    };
                    self.finish_mailflare_step(id, server, email, step).await
                }
                None => Err(AppError::new(2077, "Update this Mailflare to sign in here, or sign in again with your password.")),
            };
        }
        let (status, tok) = Self::auth_json(
            origin,
            "/api/auth/sso/token",
            None,
            json!({ "code": code, "codeVerifier": verifier, "clientId": "post-windows", "redirectUri": redirect }),
        )
        .await?;
        let s = |k: &str| tok.get(k).and_then(Value::as_str).unwrap_or_default().to_owned();
        if !(200..300).contains(&status) || s("key").is_empty() {
            return Err(AppError::new(2074, if s("error").is_empty() { format!("Mailflare didn't sign you in ({status}).") } else { s("error") }));
        }
        let account = if s("email").is_empty() { email.to_owned() } else { s("email") };
        self.device_key_sign_in(id, server, &account, &s("key")).await?;
        if !s("session").is_empty() {
            let _ = self.save_drive_session(&s("session")).await;
        }
        // The sign-in session did its job; the app keeps its own.
        let _ = Self::auth_json(origin, "/api/auth/logout", Some(session), json!({})).await;
        Ok(signed_in())
    }

    async fn auth_json(origin: &str, path: &str, bearer: Option<&str>, body: Value) -> AppResult<(u16, Value)> {
        let mut req = client()?
            .post(format!("{origin}{path}"))
            .header(ACCEPT, "application/json")
            .header(CONTENT_TYPE, "application/json");
        if let Some(b) = bearer {
            req = req.header(AUTHORIZATION, format!("Bearer {b}"));
        }
        let resp = req.body(body.to_string()).send().await.map_err(|_| AppError::new(2072, "Couldn't reach Mailflare. Check your connection."))?;
        let status = resp.status().as_u16();
        let j = serde_json::from_str(&resp.text().await.unwrap_or_default()).unwrap_or(Value::Null);
        Ok((status, j))
    }

    async fn finish_mailflare_step(
        self: &Arc<Self>,
        id: &str,
        server: &str,
        typed_email: &str,
        step: Step,
    ) -> AppResult<Value> {
        match step {
            Step::Code(challenge) => Ok(needs_code(&challenge)),
            Step::Key { key, email } => {
                let email = if email.is_empty() { typed_email.trim().to_lowercase() } else { email };
                self.device_key_sign_in(id, server, &email, &key).await?;
                Ok(signed_in())
            }
        }
    }

    /// Connects with the device key, then keeps it in the credential store (never the password).
    async fn device_key_sign_in(self: &Arc<Self>, id: &str, server: &str, username: &str, key: &str) -> AppResult<()> {
        let session_endpoint = auth::session_endpoint(server)?;
        let cfg = Config {
            server_host: server.trim().to_owned(),
            auth_method: AUTH_MAILFLARE.to_owned(),
            session_endpoint: session_endpoint.clone(),
            username: username.to_owned(),
            ..Config::default()
        };
        self.check_sign_in_target(id, false, &session_endpoint, username)?;
        let credentials = auth::Credentials::DeviceKey { token: key.to_owned() };
        let accept = Accept { is_new: false, typed: username.to_owned() };
        if let Err(e) = self.connect(id, cfg, credentials, Some(accept)).await {
            // Don't leave an unused device behind in Mailflare's Settings → Devices.
            if let Ok(o) = origin(server) {
                revoke(&o, key).await;
            }
            return Err(e.into());
        }
        let saved = {
            let mut st = self.write_state();
            let si = st.sign_in_mut(id).ok_or_else(not_signed_in)?;
            username.clone_into(&mut si.cfg.username);
            si.cfg.clone()
        };
        self.finish_sign_in(id, false, saved)?;
        let (username, key) = (username.to_owned(), key.to_owned());
        self.blocking(move |a| Ok(a.credentials.save_password(&session_endpoint, &username, &key)?))
            .await
    }
}

// ── "Sign in with Mailflare": one approval in the browser gives both the JMAP device key and a session ──

const SSO_PORTS: [u16; 4] = [47831, 47832, 47833, 47834];
const SSO_TIMEOUT: Duration = Duration::from_secs(300);

fn random_b64(len: usize) -> String {
    use base64::Engine as _;
    let mut buf = vec![0u8; len];
    let _ = getrandom::fill(&mut buf);
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(buf)
}

/// Waits for the browser to come back to `http://127.0.0.1:<port>/sso?code=…&state=…`.
async fn wait_for_code(listener: tokio::net::TcpListener, state: &str) -> AppResult<String> {
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
    loop {
        let (mut stream, _) = listener
            .accept()
            .await
            .map_err(|e| AppError::new(2075, format!("sign-in listener failed: {e}")))?;
        let mut buf = vec![0u8; 8192];
        let n = stream.read(&mut buf).await.unwrap_or(0);
        let head = String::from_utf8_lossy(&buf[..n]);
        let target = head.lines().next().and_then(|l| l.split_whitespace().nth(1)).unwrap_or("");
        let Ok(url) = url::Url::parse(&format!("http://127.0.0.1{target}")) else { continue };
        if url.path() != "/sso" {
            let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
            continue;
        }
        let q = |k: &str| url.query_pairs().find(|(n, _)| n == k).map(|(_, v)| v.into_owned()).unwrap_or_default();
        let ok = q("state") == state && !q("code").is_empty();
        let (title, text) = if ok {
            ("Signed in to Post", "You're signed in. You can close this tab and go back to Post.")
        } else {
            ("Not signed in", "Post didn't get a sign-in from Mailflare. Go back to Post and try again.")
        };
        let html = format!(
            "<!doctype html><meta charset=utf-8><title>{title}</title><style>body{{font:16px/1.5 Geist,'Segoe UI',system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;background:#f6f8fc;color:#202124}}@media(prefers-color-scheme:dark){{body{{background:#202124;color:#e8eaed}}}}</style><main><h2>{title}</h2><p>{text}</p></main>"
        );
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{html}",
            html.len()
        );
        let _ = stream.write_all(resp.as_bytes()).await;
        if q("state") != state {
            continue;
        }
        if !q("error").is_empty() {
            return Err(AppError::new(3021, "Sign-in was cancelled."));
        }
        if ok {
            return Ok(q("code"));
        }
    }
}

impl App {
    /// "Sign in with Mailflare": opens Mailflare's approval page in the browser and waits for it.
    pub(super) async fn mailflare_sso(self: &Arc<Self>, id: &str, server: &str) -> AppResult<Value> {
        use sha2::{Digest as _, Sha256};
        use base64::Engine as _;
        let origin = origin(server)?;
        let mut bound = None;
        for port in SSO_PORTS {
            if let Ok(l) = tokio::net::TcpListener::bind(("127.0.0.1", port)).await {
                bound = Some((l, port));
                break;
            }
        }
        let (listener, port) = match bound {
            Some(b) => b,
            None => {
                let l = tokio::net::TcpListener::bind(("127.0.0.1", 0))
                    .await
                    .map_err(|e| AppError::new(2075, format!("couldn't listen for the sign-in: {e}")))?;
                let p = l.local_addr().map(|a| a.port()).unwrap_or(0);
                (l, p)
            }
        };
        let redirect = format!("http://127.0.0.1:{port}/sso");
        let state = random_b64(16);
        let verifier = random_b64(48);
        let challenge = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
        let mut url = url::Url::parse(&format!("{origin}/api/auth/sso/approve")).map_err(|_| AppError::new(2070, "bad server address"))?;
        url.query_pairs_mut()
            .append_pair("client_id", "post-windows")
            .append_pair("redirect_uri", &redirect)
            .append_pair("state", &state)
            .append_pair("code_challenge", &challenge)
            .append_pair("code_challenge_method", "S256")
            .append_pair("device_name", &device_name());

        let (generation, mut cancel) = self.sessions.begin_flow(id);
        let sessions = &self.sessions;
        struct End<'a>(&'a super::signin_runtime::Runtime, &'a str, u64);
        impl Drop for End<'_> {
            fn drop(&mut self) {
                self.0.end_flow(self.1, self.2);
            }
        }
        let _end = End(sessions, id, generation);

        let browser = self
            .sessions
            .browser(self.desktop_host())
            .ok_or_else(|| AppError::new(2076, "Couldn't open the browser."))?;
        browser
            .open(url.as_str())
            .map_err(|e| AppError::new(2076, format!("Couldn't open the browser: {e}")))?;
        let code = tokio::select! {
            r = wait_for_code(listener, &state) => r?,
            () = tokio::time::sleep(SSO_TIMEOUT) => return Err(AppError::new(3021, "Sign-in timed out.")),
            _ = cancel.wait_for(|c| *c) => return Err(AppError::new(3021, "Sign-in was cancelled.")),
        };

        let resp = client()?
            .post(format!("{origin}/api/auth/sso/token"))
            .header(ACCEPT, "application/json")
            .header(CONTENT_TYPE, "application/json")
            .body(json!({ "code": code, "codeVerifier": verifier, "clientId": "post-windows", "redirectUri": redirect }).to_string())
            .send()
            .await
            .map_err(|_| AppError::new(2072, "Couldn't reach Mailflare."))?;
        let status = resp.status().as_u16();
        let j: Value = serde_json::from_str(&resp.text().await.unwrap_or_default()).unwrap_or(Value::Null);
        let s = |k: &str| j.get(k).and_then(Value::as_str).unwrap_or_default().to_owned();
        if status == 404 {
            return Err(AppError::new(2077, "This Mailflare doesn't have Sign in with Mailflare yet. Use your password instead."));
        }
        if !(200..300).contains(&status) || s("key").is_empty() {
            return Err(AppError::new(2074, if s("error").is_empty() { format!("Mailflare didn't sign you in ({status}).") } else { s("error") }));
        }
        self.device_key_sign_in(id, server, &s("email"), &s("key")).await?;
        // The same approval also signs in Drive (Tasks & Notes) and the plugins.
        if !s("session").is_empty() {
            let _ = self.save_drive_session(&s("session")).await;
        }
        Ok(signed_in())
    }
}
