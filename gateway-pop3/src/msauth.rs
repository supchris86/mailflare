//! Microsoft's sign-in (OAuth 2.0 device code flow) for POP3 and SMTP on Microsoft 365 and Outlook.com, which no
//! longer take passwords there. The person signs in on Microsoft's page with a short code; Post keeps the tokens in
//! its data folder on the device and gives the gateway only a key for them (`ms:…`) as the mailbox's password.
//! Access tokens are renewed with the refresh token as needed.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::https;

const PREFIX: &str = "ms:";
const LOGIN_HOST: &str = "login.microsoftonline.com";
/// Work and school accounts and personal ones, unless the sign-in app is limited to one directory.
const DEFAULT_TENANT: &str = "common";

fn tenant_of(t: &str) -> String {
    let t = t.trim();
    if t.is_empty() || !t.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.') { DEFAULT_TENANT.to_owned() } else { t.to_owned() }
}
pub const SCOPE: &str = "https://outlook.office.com/POP.AccessAsUser.All https://outlook.office.com/SMTP.Send offline_access openid email profile";
/// Where mail goes out for a Microsoft account (STARTTLS).
pub const SMTP_HOST: &str = "smtp.office365.com";
pub const SMTP_PORT: u16 = 587;

pub fn is_key(password: &str) -> bool {
    password.starts_with(PREFIX)
}

#[derive(Clone, Serialize, Deserialize)]
struct Tokens {
    email: String,
    client_id: String,
    #[serde(default)]
    tenant: String,
    refresh: String,
    #[serde(default)]
    access: String,
    #[serde(default)]
    expires_at: u64,
}

struct Flow {
    client_id: String,
    tenant: String,
    device_code: String,
    until: Instant,
}

static FLOWS: OnceLock<Mutex<HashMap<String, Flow>>> = OnceLock::new();
static STORE: OnceLock<Mutex<HashMap<String, Tokens>>> = OnceLock::new();
/// One renewal at a time.
static RENEW: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn file() -> std::path::PathBuf {
    crate::accounts::data_dir().join("pop3").join("microsoft.json")
}

fn store() -> &'static Mutex<HashMap<String, Tokens>> {
    STORE.get_or_init(|| {
        let m = std::fs::read(file()).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        Mutex::new(m)
    })
}

fn save(map: &HashMap<String, Tokens>) {
    let f = file();
    if let Some(d) = f.parent() {
        let _ = std::fs::create_dir_all(d);
    }
    if let Ok(b) = serde_json::to_vec(map) {
        let tmp = f.with_extension("json.tmp");
        if std::fs::write(&tmp, b).is_ok() {
            let _ = std::fs::rename(&tmp, &f);
        }
    }
}

/// An unguessable id from the OS-seeded hasher keys (no extra crates).
fn random_id() -> String {
    use std::hash::{BuildHasher, Hasher};
    let mut out = String::new();
    for i in 0..4u64 {
        let mut h = std::collections::hash_map::RandomState::new().build_hasher();
        h.write_u64(i);
        h.write_u128(SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
        out.push_str(&format!("{:016x}", h.finish()));
    }
    out
}

/// The SASL XOAUTH2 initial response.
pub fn xoauth2(user: &str, token: &str) -> String {
    crate::b64::encode(format!("user={user}\u{1}auth=Bearer {token}\u{1}\u{1}").as_bytes())
}

fn explain(v: &Value) -> String {
    let code = v.get("error").and_then(Value::as_str).unwrap_or("");
    let desc = v.get("error_description").and_then(Value::as_str).unwrap_or("").lines().next().unwrap_or("").to_owned();
    if desc.contains("AADSTS7000218") {
        return "Microsoft wants the sign-in app to allow this kind of sign-in: in Microsoft Entra, open the app → Authentication → turn on \"Allow public client flows\", then try again.".into();
    }
    if desc.contains("AADSTS65001") || desc.contains("AADSTS90094") {
        return "Your organization's admin needs to approve Post's sign-in app (Microsoft Entra → Enterprise applications → the app → Permissions → Grant admin consent).".into();
    }
    if desc.contains("AADSTS700016") {
        return "Microsoft doesn't know this sign-in app: check the application (client) ID.".into();
    }
    match code {
        "expired_token" => "The code expired before the sign-in finished. Start again.".into(),
        "authorization_declined" | "access_denied" => "The sign-in was cancelled or declined.".into(),
        "invalid_grant" => "Microsoft's sign-in for this mailbox has expired or was revoked. Sign in with Microsoft again.".into(),
        _ if !desc.is_empty() => desc,
        _ => format!("Microsoft's sign-in failed ({code})"),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceStart {
    pub flow: String,
    pub user_code: String,
    pub verification_uri: String,
    pub message: String,
    pub expires_in: u64,
    pub interval: u64,
}

/// Starts a sign-in: the person enters `user_code` at `verification_uri`.
pub async fn start(client_id: &str, tenant: &str) -> Result<DeviceStart, String> {
    let tenant = tenant_of(tenant);
    let client_id = client_id.trim();
    if client_id.is_empty() {
        return Err("Set up Sign in with Microsoft first (the sign-in app's client ID).".into());
    }
    let body = https::form(&[("client_id", client_id), ("scope", SCOPE)]);
    let (_, text) = https::post_form(LOGIN_HOST, &format!("/{tenant}/oauth2/v2.0/devicecode"), &body).await?;
    let v: Value = serde_json::from_str(&text).map_err(|_| "Microsoft's sign-in gave an answer Post doesn't understand".to_owned())?;
    let device_code = v.get("device_code").and_then(Value::as_str).ok_or_else(|| explain(&v))?.to_owned();
    let expires_in = v.get("expires_in").and_then(Value::as_u64).unwrap_or(900);
    let flow = random_id();
    FLOWS.get_or_init(Default::default).lock().unwrap_or_else(PoisonError::into_inner).insert(
        flow.clone(),
        Flow { client_id: client_id.to_owned(), tenant, device_code, until: Instant::now() + Duration::from_secs(expires_in) },
    );
    Ok(DeviceStart {
        flow,
        user_code: v.get("user_code").and_then(Value::as_str).unwrap_or_default().to_owned(),
        verification_uri: v.get("verification_uri").and_then(Value::as_str).unwrap_or("https://microsoft.com/devicelogin").to_owned(),
        message: v.get("message").and_then(Value::as_str).unwrap_or_default().to_owned(),
        expires_in,
        interval: v.get("interval").and_then(Value::as_u64).unwrap_or(5),
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Poll {
    pub done: bool,
    /// When done: the mailbox's password for the gateway (`ms:…`) and its address.
    pub password: Option<String>,
    pub email: Option<String>,
}

/// The address in an ID token (JWT payload, base64url).
fn id_email(id_token: &str) -> Option<String> {
    let payload = id_token.split('.').nth(1)?;
    let std = payload.replace('-', "+").replace('_', "/");
    let v: Value = serde_json::from_slice(&crate::b64::decode(&std)?).ok()?;
    ["email", "preferred_username", "upn"].iter().find_map(|k| v.get(*k).and_then(Value::as_str).filter(|s| s.contains('@')).map(str::to_owned))
}

/// Checks whether the person finished signing in (call every `interval` seconds).
pub async fn poll(flow: &str) -> Result<Poll, String> {
    let (client_id, tenant, device_code) = {
        let mut m = FLOWS.get_or_init(Default::default).lock().unwrap_or_else(PoisonError::into_inner);
        m.retain(|_, f| f.until > Instant::now());
        let f = m.get(flow).ok_or("The code expired before the sign-in finished. Start again.")?;
        (f.client_id.clone(), f.tenant.clone(), f.device_code.clone())
    };
    let body = https::form(&[
        ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
        ("client_id", &client_id),
        ("device_code", &device_code),
    ]);
    let (_, text) = https::post_form(LOGIN_HOST, &format!("/{tenant}/oauth2/v2.0/token"), &body).await?;
    let v: Value = serde_json::from_str(&text).map_err(|_| "Microsoft's sign-in gave an answer Post doesn't understand".to_owned())?;
    if let Some(err) = v.get("error").and_then(Value::as_str) {
        if matches!(err, "authorization_pending" | "slow_down") {
            return Ok(Poll { done: false, password: None, email: None });
        }
        FLOWS.get_or_init(Default::default).lock().unwrap_or_else(PoisonError::into_inner).remove(flow);
        return Err(explain(&v));
    }
    let access = v.get("access_token").and_then(Value::as_str).unwrap_or_default().to_owned();
    let refresh = v.get("refresh_token").and_then(Value::as_str).ok_or("Microsoft didn't allow staying signed in (offline_access)")?.to_owned();
    let email = v.get("id_token").and_then(Value::as_str).and_then(id_email).unwrap_or_default();
    let expires_at = now() + v.get("expires_in").and_then(Value::as_u64).unwrap_or(3600);
    FLOWS.get_or_init(Default::default).lock().unwrap_or_else(PoisonError::into_inner).remove(flow);
    let key = format!("{PREFIX}{}", random_id());
    {
        let mut m = store().lock().unwrap_or_else(PoisonError::into_inner);
        m.insert(key.clone(), Tokens { email: email.clone(), client_id, tenant, refresh, access, expires_at });
        save(&m);
    }
    Ok(Poll { done: true, password: Some(key), email: Some(email).filter(|e| !e.is_empty()) })
}

/// (address, current access token) for a key, renewing it when it's about to run out.
pub async fn access_token(key: &str) -> Result<(String, String), String> {
    let get = || store().lock().unwrap_or_else(PoisonError::into_inner).get(key).cloned();
    let t = get().ok_or("Post no longer has this mailbox's Microsoft sign-in. Remove the account and sign in with Microsoft again.")?;
    if !t.access.is_empty() && t.expires_at > now() + 120 {
        return Ok((t.email, t.access));
    }
    let _one = RENEW.lock().await;
    let t = get().ok_or("Post no longer has this mailbox's Microsoft sign-in.")?;
    if !t.access.is_empty() && t.expires_at > now() + 120 {
        return Ok((t.email, t.access));
    }
    let body = https::form(&[("grant_type", "refresh_token"), ("client_id", &t.client_id), ("refresh_token", &t.refresh), ("scope", SCOPE)]);
    let (_, text) = https::post_form(LOGIN_HOST, &format!("/{}/oauth2/v2.0/token", tenant_of(&t.tenant)), &body).await?;
    let v: Value = serde_json::from_str(&text).map_err(|_| "Microsoft's sign-in gave an answer Post doesn't understand".to_owned())?;
    let access = v.get("access_token").and_then(Value::as_str).ok_or_else(|| explain(&v))?.to_owned();
    let mut n = t.clone();
    n.access = access.clone();
    n.expires_at = now() + v.get("expires_in").and_then(Value::as_u64).unwrap_or(3600);
    if let Some(r) = v.get("refresh_token").and_then(Value::as_str) {
        n.refresh = r.to_owned();
    }
    let mut m = store().lock().unwrap_or_else(PoisonError::into_inner);
    m.insert(key.to_owned(), n.clone());
    save(&m);
    Ok((n.email, access))
}

#[cfg(test)]
mod tests {
    #[test]
    fn email_from_id_token() {
        let payload = crate::b64::encode(br#"{"preferred_username":"sarah@work.example","name":"S"}"#).replace('+', "-").replace('/', "_").trim_end_matches('=').to_owned();
        assert_eq!(super::id_email(&format!("x.{payload}.y")).as_deref(), Some("sarah@work.example"));
        assert!(super::is_key("ms:abc") && !super::is_key("hunter2"));
        assert_ne!(super::random_id(), super::random_id());
    }
}
