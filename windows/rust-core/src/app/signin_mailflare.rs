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
    /// Step one: email and password. Signs in, or asks for the 2-factor code.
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
        let step = device_call(
            &origin,
            json!({ "email": email.trim().to_lowercase(), "password": password, "deviceName": device_name() }),
        )
        .await?;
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
        let step = device_call(
            &origin,
            json!({ "challengeToken": challenge, "code": code, "deviceName": device_name() }),
        )
        .await?;
        self.finish_mailflare_step(id, server, email, step).await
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
