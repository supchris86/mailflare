//! Post: other email accounts (Gmail, Outlook.com, iCloud, Yahoo, work IMAP…) directly in Post for Windows.
//!
//! Post speaks JMAP only. The czlmail gateway (github.com/woodchen-ink/czlmail-gateway, AGPL-3.0 like Post) turns IMAP,
//! Gmail and Microsoft mailboxes into JMAP; here it runs inside Post, listening on this PC only (127.0.0.1:47823), with
//! its database under Post's data folder. Nothing goes through a server of ours: Post talks to the mail providers
//! directly.
//!
//! - First use creates the gateway's owner (a random address and password, kept in the Windows credential store with
//!   the gateway's master key) and an app password for Post.
//! - The interface adds, tests and removes mailboxes through the gateway's admin API (a session cookie + CSRF token).
//! - The first mailbox adds one more Post sign-in to the gateway; every mailbox is an account of that sign-in.
//! - At start, the sign-in's restore starts the gateway first (see `restore_with_retry`).

use std::{
    sync::Arc,
    time::Duration,
};

use base64::Engine as _;
use czlmail_gateway::config::{Config as GatewayConfig, ENV_BASE_URL, ENV_DATA_DIR, ENV_LISTEN, ENV_MASTER_KEY, ENV_WEB_DIR};
use reqwest::header::{CONTENT_TYPE, COOKIE, SET_COOKIE};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::OnceCell;

use super::{App, signin::NewSignIn};
use crate::{AppError, AppResult};

/// Where Post reaches the gateway. `localhost` because Microsoft accepts plain-http sign-in callbacks only there.
pub(crate) const BASE: &str = "http://localhost:47823";
const LISTEN: &str = "127.0.0.1:47823";
/// The address Post's sign-in records (compared without the scheme).
const HOST_MATCH: &str = "localhost:47823";

const MASTER_KEY_ITEM: &str = "post.gateway.master-key";
const OWNER_ITEM: &str = "post.gateway.owner";

/// The gateway's owner and Post's app password, kept in the credential store.
#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Owner {
    email: String,
    password: String,
    app_password: String,
}

static STARTED: OnceCell<Owner> = OnceCell::const_new();

pub(super) const ASYNC_METHODS: &[&str] = &[
    "OtherAccountsList",
    "OtherAccountDetect",
    "OtherAccountTest",
    "OtherAccountAdd",
    "OtherAccountRemove",
    "OtherAccountOAuthApps",
    "OtherAccountSetOAuthApp",
    "OtherAccountOAuthStart",
    "OtherAccountMicrosoftStart",
    "OtherAccountMicrosoftPoll",
];

pub(super) async fn dispatch(app: &Arc<App>, method: &str, args: &super::Args) -> Option<AppResult<Value>> {
    if !ASYNC_METHODS.contains(&method) {
        return None;
    }
    let s = |i: usize| args.get::<Option<String>>(i).map(Option::unwrap_or_default);
    Some(
        async {
            match method {
                "OtherAccountsList" => app.other_accounts().await,
                "OtherAccountDetect" => Ok(serde_json::to_value(detect(&s(0)?).await).unwrap_or(Value::Null)),
                "OtherAccountTest" => {
                    let body = parse_body(&s(0)?)?;
                    app.allow_pop3_store(&body).await?;
                    app.other_account_call("POST", "/api/admin/upstreams/test", Some(body)).await
                }
                "OtherAccountAdd" => {
                    let body = parse_body(&s(0)?)?;
                    app.allow_pop3_store(&body).await?;
                    app.other_account_add(body).await
                }
                "OtherAccountRemove" => {
                    let id = s(0)?;
                    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
                        return Err(AppError::new(2030, "invalid account id"));
                    }
                    let r = app.other_account_call("DELETE", &format!("/api/admin/upstreams/{id}"), None).await?;
                    app.refresh_gateway_sign_in();
                    Ok(r)
                }
                "OtherAccountOAuthApps" => app.other_account_call("GET", "/api/admin/oauth-apps", None).await,
                "OtherAccountSetOAuthApp" => {
                    let provider = oauth_provider(&s(0)?)?;
                    app.other_account_call("PUT", &format!("/api/admin/oauth-apps/{provider}"), Some(parse_body(&s(1)?)?)).await
                }
                "OtherAccountOAuthStart" => app.other_account_oauth_start(oauth_provider(&s(0)?)?, &s(1)?).await,
                // POP3 and SMTP with Microsoft's sign-in (Microsoft 365 mailboxes with IMAP turned off): the device code
                // flow, with the sign-in app set up for Sign in with Microsoft, or a client ID typed for it.
                "OtherAccountMicrosoftStart" => {
                    let apps = app.other_account_call("GET", "/api/admin/oauth-apps", None).await.unwrap_or(Value::Null);
                    let list = apps.as_array().cloned().or_else(|| apps.get("items").and_then(Value::as_array).cloned()).unwrap_or_default();
                    let ms = list.iter().find(|a| a.get("provider").and_then(Value::as_str) == Some("microsoft"));
                    let stored = ms.and_then(|a| a.get("clientId")).and_then(Value::as_str).unwrap_or_default().to_owned();
                    let tenant = ms.and_then(|a| a.get("tenant")).and_then(Value::as_str).unwrap_or_default().to_owned();
                    let typed = s(0)?;
                    let client_id = if typed.trim().is_empty() { stored } else { typed };
                    post_pop3::microsoft_start(&client_id, &tenant)
                        .await
                        .map(|d| serde_json::to_value(d).unwrap_or(Value::Null))
                        .map_err(|e| AppError::new(2093, e))
                }
                "OtherAccountMicrosoftPoll" => post_pop3::microsoft_poll(&s(0)?)
                    .await
                    .map(|p| serde_json::to_value(p).unwrap_or(Value::Null))
                    .map_err(|e| AppError::new(2093, e)),
                _ => Ok(Value::Null),
            }
        }
        .await,
    )
}

fn oauth_provider(p: &str) -> AppResult<&'static str> {
    match p {
        "google" => Ok("google"),
        "microsoft" => Ok("microsoft"),
        _ => Err(AppError::new(2030, "unknown sign-in provider")),
    }
}

fn parse_body(raw: &str) -> AppResult<Value> {
    serde_json::from_str(raw).map_err(|_| AppError::new(2030, "invalid account settings"))
}

/// Whether a Post sign-in's server address is the embedded gateway.
pub(crate) fn is_gateway_host(host: &str) -> bool {
    host.trim_end_matches('/').to_ascii_lowercase().ends_with(HOST_MATCH)
}

impl App {
    /// Starts the gateway once per run (it keeps running until Post exits) and returns its owner.
    pub(crate) async fn ensure_local_gateway(self: &Arc<Self>) -> AppResult<Owner> {
        let app = Arc::clone(self);
        STARTED
            .get_or_try_init(|| async move { app.start_local_gateway().await })
            .await
            .cloned()
    }

    async fn start_local_gateway(self: &Arc<Self>) -> AppResult<Owner> {
        let kc = self.credentials.keychain().clone();
        let fail = |what: &str, err: &dyn std::fmt::Display| {
            tracing::warn!(error = %err, "local gateway: {what}");
            AppError::new(2090, format!("Couldn't start the accounts service ({what})"))
        };
        let dir = crate::paths::data_dir()?.join("gateway");
        std::fs::create_dir_all(&dir).map_err(|e| fail("create its folder", &e))?;
        let fresh = !dir.join(czlmail_gateway::database::MAIN_FILE).exists() && std::fs::read_dir(&dir).map(|mut d| d.next().is_none()).unwrap_or(true);

        // The master key encrypts the mailbox passwords and tokens in the gateway's database.
        let kc2 = kc.clone();
        let stored = tokio::task::spawn_blocking(move || kc2.get(MASTER_KEY_ITEM).ok()).await.ok().flatten().filter(|k| !k.is_empty());
        let master = match stored {
            Some(k) => k,
            None => {
                if !fresh {
                    return Err(AppError::new(2091, "The accounts service's key is missing from Windows. Remove the other accounts' data (in Settings) and add them again."));
                }
                let mut key = [0u8; 32];
                getrandom::fill(&mut key).map_err(|e| fail("make its key", &e))?;
                let k = base64::engine::general_purpose::STANDARD.encode(key);
                let (kc3, k3) = (kc.clone(), k.clone());
                tokio::task::spawn_blocking(move || kc3.set(MASTER_KEY_ITEM, &k3))
                    .await
                    .map_err(|e| fail("save its key", &e))?
                    .map_err(|e| fail("save its key", &e))?;
                k
            }
        };
        let data_dir = dir.to_string_lossy().into_owned();
        let cfg = GatewayConfig::load_from(|k| match k {
            ENV_MASTER_KEY => Some(master.clone()),
            ENV_BASE_URL => Some(BASE.to_owned()),
            ENV_LISTEN => Some(LISTEN.to_owned()),
            ENV_DATA_DIR => Some(data_dir.clone()),
            // No admin web: Post is the interface.
            ENV_WEB_DIR => Some(dir.join("web").to_string_lossy().into_owned()),
            _ => None,
        })
        .map_err(|e| fail("settings", &e))?;

        czlmail_gateway::initapp::install_crypto_provider();
        let db = czlmail_gateway::database::open(&cfg.data_dir).await.map_err(|e| fail("open its database", &e))?;
        let gateway = czlmail_gateway::initapp::new_app(&cfg, db, env!("CARGO_PKG_VERSION"))
            .await
            .map_err(|e| fail("load", &e))?;
        let setup_token = gateway.auth.accounts.issue_setup_token().await.map_err(|e| fail("check its owner", &e))?;
        let mut gateway = gateway;
        gateway.router = post_routes(Arc::downgrade(self), gateway.router.clone());
        let listener = czlmail_gateway::initapp::bind(LISTEN).await.map_err(|e| fail("listen on 127.0.0.1:47823", &e))?;
        tokio::spawn(async move {
            if let Err(err) = gateway.serve(listener, tokio_util::sync::CancellationToken::new()).await {
                tracing::error!(error = %err, "local gateway stopped");
            }
            gateway.close().await;
        });
        tracing::info!(base = BASE, "local gateway started");
        // POP3 mailboxes: Post's POP3 store serves them to the gateway as IMAP on 127.0.0.1:47824.
        if let Err(err) = post_pop3::start(dir.clone()) {
            tracing::warn!(error = %err, "POP3 store");
        }

        if setup_token.is_empty() {
            let kc4 = kc.clone();
            let raw = tokio::task::spawn_blocking(move || kc4.get(OWNER_ITEM).ok()).await.ok().flatten();
            return raw
                .and_then(|r| serde_json::from_str::<Owner>(&r).ok())
                .ok_or_else(|| AppError::new(2091, "The accounts service's sign-in is missing from Windows. Remove the other accounts' data (in Settings) and add them again."));
        }

        // First run: the owner and Post's app password.
        let owner_email = format!("post-{}@post.localhost", &random_text(10).to_ascii_lowercase());
        let owner_password = random_text(40);
        let client = admin_client()?;
        let res = client
            .post(format!("{BASE}/api/admin/setup"))
            .header(CONTENT_TYPE, "application/json")
            .body(json!({ "token": setup_token, "email": owner_email, "name": "Post", "password": owner_password }).to_string())
            .send()
            .await
            .map_err(|e| fail("create its owner", &e))?;
        let session = Session::from_response(&res);
        envelope(res).await.map_err(|e| fail("create its owner", &e))?;
        let ap = session
            .call(&client, "POST", "/api/admin/app-passwords", Some(json!({ "name": "Post for Windows" })))
            .await?;
        let app_password = find_str(&ap, "password").ok_or_else(|| AppError::new(2090, "the accounts service gave no app password"))?;
        let owner = Owner { email: owner_email, password: owner_password, app_password };
        let (kc5, saved) = (kc, serde_json::to_string(&owner).unwrap_or_default());
        tokio::task::spawn_blocking(move || kc5.set(OWNER_ITEM, &saved))
            .await
            .map_err(|e| fail("save its sign-in", &e))?
            .map_err(|e| fail("save its sign-in", &e))?;
        Ok(owner)
    }

    /// One admin API call as the owner (signs in each time: the calls are rare and the session would expire anyway).
    async fn other_account_call(self: &Arc<Self>, method: &str, path: &str, body: Option<Value>) -> AppResult<Value> {
        let (client, session) = self.gateway_session().await?;
        session.call(&client, method, path, body).await
    }

    /// Signs in to the gateway's admin as the owner.
    async fn gateway_session(self: &Arc<Self>) -> AppResult<(reqwest::Client, Session)> {
        let owner = self.ensure_local_gateway().await?;
        let client = admin_client()?;
        let res = client
            .post(format!("{BASE}/api/admin/login"))
            .header(CONTENT_TYPE, "application/json")
            .body(json!({ "email": owner.email, "password": owner.password }).to_string())
            .send()
            .await
            .map_err(|e| AppError::new(2090, format!("Couldn't reach the accounts service: {e}")))?;
        let session = Session::from_response(&res);
        envelope(res).await?;
        Ok((client, session))
    }

    /// Sign in with Google or Microsoft: the gateway makes the provider's sign-in address for its admin session, and the
    /// browser gets that session through Post's handoff route (the provider sends the browser back to the gateway, which
    /// checks the session cookie). The finish page then tells Post to pick up the new account.
    async fn other_account_oauth_start(self: &Arc<Self>, provider: &str, email: &str) -> AppResult<Value> {
        let (client, session) = self.gateway_session().await?;
        let body = if email.trim().is_empty() { json!({}) } else { json!({ "email": email.trim() }) };
        let r = session.call(&client, "POST", &format!("/api/admin/upstreams/oauth/{provider}/start"), Some(body)).await?;
        let url = r.get("url").and_then(Value::as_str).unwrap_or_default().to_owned();
        if !(url.starts_with("https://accounts.google.com/") || url.starts_with("https://login.microsoftonline.com/")) {
            return Err(AppError::new(2092, "the accounts service gave an unexpected sign-in address"));
        }
        let cookie = session.cookie_value(czlmail_gateway::middleware::admin::SESSION_COOKIE).unwrap_or_default();
        let ticket = random_text(32);
        if let Ok(mut t) = TICKETS.lock() {
            t.retain(|_, v| v.2.elapsed() < TICKET_TTL);
            t.insert(ticket.clone(), (cookie, url, std::time::Instant::now()));
        }
        self.open_url(&format!("{BASE}/post/oauth?t={ticket}"));
        Ok(Value::Null)
    }

    /// After a Google or Microsoft mailbox was added in the browser: Post's sign-in to the gateway, as after a password one.
    async fn after_oauth_added(self: Arc<Self>) {
        if self.has_gateway_sign_in() {
            self.refresh_gateway_sign_in();
            return;
        }
        match self.ensure_local_gateway().await {
            Ok(owner) => {
                if let Err(err) = self
                    .add_sign_in(NewSignIn::Password { host: BASE.to_owned(), user: owner.email, pass: owner.app_password })
                    .await
                {
                    tracing::warn!(error = %err, "add sign-in after provider sign-in");
                }
            }
            Err(err) => tracing::warn!(error = %err, "accounts service after provider sign-in"),
        }
    }

    async fn other_accounts(self: &Arc<Self>) -> AppResult<Value> {
        // Nothing to list (and no reason to start the service) before the first account.
        if !self.has_gateway_sign_in() && !crate::paths::data_dir()?.join("gateway").join(czlmail_gateway::database::MAIN_FILE).exists() {
            return Ok(json!([]));
        }
        self.other_account_call("GET", "/api/admin/upstreams", None).await
    }

    /// Adds a mailbox, then makes sure Post has its sign-in to the gateway (the first mailbox adds it).
    async fn other_account_add(self: &Arc<Self>, body: Value) -> AppResult<Value> {
        let added = self.other_account_call("POST", "/api/admin/upstreams", Some(body)).await?;
        if self.has_gateway_sign_in() {
            self.refresh_gateway_sign_in();
        } else {
            let owner = self.ensure_local_gateway().await?;
            // The gateway answers mail methods with "syncing" until the first sync is done; the session itself is
            // ready at once, so the sign-in can be added now.
            self.add_sign_in(NewSignIn::Password { host: BASE.to_owned(), user: owner.email, pass: owner.app_password })
                .await?;
        }
        Ok(added)
    }

    /// A POP3 mailbox points the gateway at Post's POP3 store on this PC (127.0.0.1): let the gateway connect there.
    async fn allow_pop3_store(self: &Arc<Self>, body: &Value) -> AppResult<()> {
        let imap = body.get("imap");
        let host = imap.and_then(|i| i.get("host")).and_then(Value::as_str).unwrap_or_default();
        let port = imap.and_then(|i| i.get("port")).and_then(Value::as_u64).unwrap_or_default();
        if host == post_pop3::HOST && port == u64::from(post_pop3::PORT) {
            self.other_account_call("PATCH", "/api/admin/settings", Some(json!({ "security.allow_private_networks": true }))).await?;
        }
        Ok(())
    }

    fn has_gateway_sign_in(&self) -> bool {
        self.read_state().sign_ins().any(|s| is_gateway_host(&s.cfg.server_host))
    }

    /// The gateway sign-in rereads its session, so an added or removed mailbox shows up as an account at once.
    fn refresh_gateway_sign_in(&self) {
        let st = self.read_state();
        for si in st.sign_ins().filter(|s| is_gateway_host(&s.cfg.server_host)) {
            if let Some(syncer) = si.session.as_ref().and_then(|s| s.syncer()) {
                syncer.request_session_refresh();
            }
        }
    }
}

/// One-time handoffs from Post to the browser: ticket → (gateway session cookie, provider sign-in address, made at).
static TICKETS: std::sync::Mutex<std::collections::BTreeMap<String, (String, String, std::time::Instant)>> =
    std::sync::Mutex::new(std::collections::BTreeMap::new());
const TICKET_TTL: Duration = Duration::from_secs(120);

/// Post's own routes in front of the gateway's:
/// - `/post/oauth?t=<ticket>` gives the browser Post's gateway session (once, within two minutes) and goes on to
///   Google's or Microsoft's sign-in;
/// - `/admin/mailboxes/` is where the gateway sends the browser after it (its own admin isn't part of Post): a page
///   that says how it went, and Post picks up the new account.
fn post_routes(app: std::sync::Weak<App>, gateway: axum::Router) -> axum::Router {
    use axum::{extract::Query, http::{StatusCode, header}, response::{Html, IntoResponse}, routing::get};
    use std::collections::HashMap;
    let handoff = |Query(q): Query<HashMap<String, String>>| async move {
        let found = q.get("t").and_then(|t| TICKETS.lock().ok().and_then(|mut m| m.remove(t)));
        match found {
            Some((cookie, url, at)) if at.elapsed() < TICKET_TTL => (
                StatusCode::FOUND,
                [
                    (header::LOCATION, url),
                    (header::SET_COOKIE, format!("{}={cookie}; Path=/; HttpOnly; SameSite=Lax", czlmail_gateway::middleware::admin::SESSION_COOKIE)),
                    (header::CACHE_CONTROL, "no-store".to_owned()),
                ],
            )
                .into_response(),
            _ => (StatusCode::GONE, Html(page("This sign-in link has expired", "Go back to Post and start again."))).into_response(),
        }
    };
    let done = move |Query(q): Query<HashMap<String, String>>| {
        let app = app.clone();
        async move {
            if q.contains_key("added") || q.contains_key("reauthorized") {
                if let Some(app) = app.upgrade() {
                    tokio::spawn(app.after_oauth_added());
                }
                Html(page("Account added", "You can close this window and go back to Post. Its mail appears as it syncs."))
            } else {
                let why = match q.get("code").map(String::as_str) {
                    Some("40330") => "The sign-in was cancelled or declined.",
                    Some("40331") => "Post needs permission to read and send mail: try again and leave every box ticked.",
                    Some("40934") => "Sign-in with this provider isn't set up in Post yet.",
                    _ => "Something went wrong. Go back to Post and try again.",
                };
                Html(page("The account wasn't added", why))
            }
        }
    };
    axum::Router::new()
        .route("/post/oauth", get(handoff))
        .route("/admin/mailboxes/", get(done))
        .fallback_service(gateway)
}

fn page(title: &str, text: &str) -> String {
    format!(
        "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'><title>{title} · Post</title>\
         <body style='margin:0;min-height:100vh;display:grid;place-items:center;background:#1f2023;color:#e8eaed;font:16px system-ui,Segoe UI,sans-serif'>\
         <div style='max-width:28rem;padding:2rem;text-align:center'><h1 style='font-size:1.4rem;margin:0 0 .5rem'>{title}</h1><p style='color:#aeb0b4;margin:0'>{text}</p></div>"
    )
}

fn admin_client() -> AppResult<reqwest::Client> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(60))
        .no_proxy()
        .build()
        .map_err(|e| AppError::new(2090, format!("http client: {e}")))
}

/// The gateway's admin session: its cookies and the CSRF token writes repeat in a header.
struct Session {
    cookie: String,
    csrf: String,
}

impl Session {
    fn from_response(res: &reqwest::Response) -> Self {
        let mut pairs = Vec::new();
        let mut csrf = String::new();
        for v in res.headers().get_all(SET_COOKIE) {
            let Ok(v) = v.to_str() else { continue };
            let pair = v.split(';').next().unwrap_or_default().trim();
            if let Some(token) = pair.strip_prefix("csrf_token=") {
                csrf = token.to_owned();
            }
            if !pair.is_empty() {
                pairs.push(pair.to_owned());
            }
        }
        Self { cookie: pairs.join("; "), csrf }
    }

    fn cookie_value(&self, name: &str) -> Option<String> {
        self.cookie.split("; ").find_map(|p| p.strip_prefix(&format!("{name}=")).map(str::to_owned))
    }

    async fn call(&self, client: &reqwest::Client, method: &str, path: &str, body: Option<Value>) -> AppResult<Value> {
        let m = reqwest::Method::from_bytes(method.as_bytes()).map_err(|_| AppError::new(2030, "bad method"))?;
        let mut req = client
            .request(m, format!("{BASE}{path}"))
            .header(COOKIE, &self.cookie)
            .header("X-CSRF-Token", &self.csrf);
        if let Some(b) = body {
            req = req.header(CONTENT_TYPE, "application/json").body(b.to_string());
        } else if method != "GET" {
            req = req.header(CONTENT_TYPE, "application/json").body("{}");
        }
        let res = req.send().await.map_err(|e| AppError::new(2090, format!("Couldn't reach the accounts service: {e}")))?;
        envelope(res).await
    }
}

/// The admin API answers `{code, data, msg}`; a code other than success becomes an error with the gateway's message.
async fn envelope(res: reqwest::Response) -> AppResult<Value> {
    let status = res.status();
    let body: Value = res.json().await.unwrap_or(Value::Null);
    let code = body.get("code").and_then(Value::as_i64).unwrap_or(if status.is_success() { 0 } else { i64::from(status.as_u16()) });
    // Success is code 200 (0 in older versions).
    if !(code == 0 || (200..300).contains(&code)) || !status.is_success() {
        let msg = body.get("msg").and_then(Value::as_str).unwrap_or("request failed");
        let detail = body.pointer("/data/detail").and_then(Value::as_str).unwrap_or_default();
        return Err(AppError::new(2092, if detail.is_empty() { format!("{msg} ({code})") } else { format!("{msg} ({code}): {detail}") }));
    }
    Ok(body.get("data").cloned().unwrap_or(Value::Null))
}

fn find_str(v: &Value, key: &str) -> Option<String> {
    match v {
        Value::Object(m) => m
            .get(key)
            .and_then(Value::as_str)
            .map(str::to_owned)
            .or_else(|| m.values().find_map(|x| find_str(x, key))),
        _ => None,
    }
}

fn random_text(len: usize) -> String {
    const CHARS: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
    let mut buf = vec![0u8; len];
    let _ = getrandom::fill(&mut buf);
    buf.iter().map(|b| char::from(CHARS[usize::from(*b) % CHARS.len()])).collect()
}

// ---------------------------------------------------------------------------------------------------------------------
// Server detection: built-in settings for the big providers, then Thunderbird's database (autoconfig.thunderbird.net),
// then the usual names (imap.<domain>, smtp.<domain>).
// ---------------------------------------------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Endpoint {
    pub(crate) host: String,
    pub(crate) port: u16,
    /// `tls` (implicit) or `starttls`.
    pub(crate) tls: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Detected {
    pub(crate) imap: Endpoint,
    pub(crate) smtp: Endpoint,
    /// `preset`, `ispdb` or `guess`.
    pub(crate) source: String,
    /// A note for the person, e.g. that the provider wants an app password.
    pub(crate) note: String,
}

fn ep(host: &str, port: u16, tls: &str) -> Endpoint {
    Endpoint { host: host.to_owned(), port, tls: tls.to_owned() }
}

/// Built-in settings for well-known providers.
pub(crate) fn preset(domain: &str) -> Option<Detected> {
    let d = |imap: Endpoint, smtp: Endpoint, note: &str| Detected { imap, smtp, source: "preset".into(), note: note.into() };
    Some(match domain {
        "gmail.com" | "googlemail.com" => d(
            ep("imap.gmail.com", 993, "tls"),
            ep("smtp.gmail.com", 465, "tls"),
            "Gmail needs an app password: turn on 2-Step Verification, then create one at myaccount.google.com/apppasswords.",
        ),
        "outlook.com" | "hotmail.com" | "live.com" | "msn.com" => d(
            ep("outlook.office365.com", 993, "tls"),
            ep("smtp-mail.outlook.com", 587, "starttls"),
            "Outlook.com no longer accepts passwords from other apps; use Sign in with Microsoft instead.",
        ),
        "icloud.com" | "me.com" | "mac.com" => d(
            ep("imap.mail.me.com", 993, "tls"),
            ep("smtp.mail.me.com", 587, "starttls"),
            "iCloud needs an app-specific password from account.apple.com (Sign-In and Security).",
        ),
        "yahoo.com" | "ymail.com" | "rocketmail.com" => d(
            ep("imap.mail.yahoo.com", 993, "tls"),
            ep("smtp.mail.yahoo.com", 465, "tls"),
            "Yahoo needs an app password from Account security in your Yahoo account.",
        ),
        "aol.com" => d(
            ep("imap.aol.com", 993, "tls"),
            ep("smtp.aol.com", 465, "tls"),
            "AOL needs an app password from Account security in your AOL account.",
        ),
        "fastmail.com" | "fastmail.fm" => d(
            ep("imap.fastmail.com", 993, "tls"),
            ep("smtp.fastmail.com", 465, "tls"),
            "Fastmail needs an app password from Settings → Privacy & Security.",
        ),
        "zoho.com" | "zohomail.com" => d(ep("imap.zoho.com", 993, "tls"), ep("smtp.zoho.com", 465, "tls"), ""),
        "gmx.com" | "gmx.net" | "gmx.de" => d(ep("imap.gmx.com", 993, "tls"), ep("mail.gmx.com", 587, "starttls"), ""),
        "mail.com" => d(ep("imap.mail.com", 993, "tls"), ep("smtp.mail.com", 587, "starttls"), ""),
        _ => return None,
    })
}

/// Finds the mail servers for an address.
pub(crate) async fn detect(email: &str) -> Detected {
    let domain = email.rsplit_once('@').map(|(_, d)| d.trim().to_ascii_lowercase()).unwrap_or_default();
    if let Some(p) = preset(&domain) {
        return p;
    }
    if !domain.is_empty()
        && domain.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
        && let Some(found) = ispdb(&domain).await
    {
        return found;
    }
    Detected {
        imap: ep(&format!("imap.{domain}"), 993, "tls"),
        smtp: ep(&format!("smtp.{domain}"), 465, "tls"),
        source: "guess".into(),
        note: "These are the usual names; check them with your provider if the test fails.".into(),
    }
}

/// Thunderbird's database of mail providers (the same one Thunderbird uses when adding an account).
async fn ispdb(domain: &str) -> Option<Detected> {
    let client = reqwest::Client::builder().timeout(Duration::from_secs(10)).build().ok()?;
    let xml = client
        .get(format!("https://autoconfig.thunderbird.net/v1.1/{domain}"))
        .send()
        .await
        .ok()
        .filter(|r| r.status().is_success())?
        .text()
        .await
        .ok()?;
    parse_ispdb(&xml)
}

/// The first IMAP incoming and SMTP outgoing server with TLS or STARTTLS in an autoconfig document.
pub(crate) fn parse_ispdb(xml: &str) -> Option<Detected> {
    let server = |tag: &str, kind: &str| -> Option<Endpoint> {
        let mut rest = xml;
        while let Some(start) = rest.find(&format!("<{tag}")) {
            let block_start = &rest[start..];
            let end = block_start.find(&format!("</{tag}>"))?;
            let block = &block_start[..end];
            rest = &block_start[end..];
            if !block.contains(&format!("type=\"{kind}\"")) {
                continue;
            }
            let field = |name: &str| {
                let open = format!("<{name}>");
                let s = block.find(&open)? + open.len();
                let e = block[s..].find(&format!("</{name}>"))?;
                Some(block[s..s + e].trim().to_owned())
            };
            let tls = match field("socketType")?.to_ascii_uppercase().as_str() {
                "SSL" => "tls",
                "STARTTLS" => "starttls",
                _ => continue,
            };
            let host = field("hostname")?;
            let port = field("port")?.parse().ok()?;
            if host.contains('%') {
                continue;
            }
            return Some(ep(&host, port, tls));
        }
        None
    };
    Some(Detected {
        imap: server("incomingServer", "imap")?,
        smtp: server("outgoingServer", "smtp")?,
        source: "ispdb".into(),
        note: String::new(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn presets_and_hosts() {
        assert_eq!(preset("gmail.com").map(|d| d.imap.host), Some("imap.gmail.com".to_owned()));
        assert!(preset("example.org").is_none());
        assert!(is_gateway_host("http://localhost:47823"));
        assert!(is_gateway_host("localhost:47823/"));
        assert!(!is_gateway_host("https://mail.williamsfyi.com"));
    }

    /// Starts a real gateway on 127.0.0.1:47823 in a temporary folder and goes through Post's first-run steps.
    /// Binds the port, so it only runs when asked: `cargo test -p czlmail-core --features local-gateway -- --ignored`.
    #[tokio::test]
    #[ignore]
    async fn embedded_gateway_first_run() {
        let dir = std::env::temp_dir().join(format!("post-gw-test-{}", random_text(6)));
        std::fs::create_dir_all(&dir).unwrap();
        let data_dir = dir.to_string_lossy().into_owned();
        let master = base64::engine::general_purpose::STANDARD.encode([7u8; 32]);
        let cfg = GatewayConfig::load_from(|k| match k {
            ENV_MASTER_KEY => Some(master.clone()),
            ENV_BASE_URL => Some(BASE.to_owned()),
            ENV_LISTEN => Some(LISTEN.to_owned()),
            ENV_DATA_DIR => Some(data_dir.clone()),
            ENV_WEB_DIR => Some(dir.join("web").to_string_lossy().into_owned()),
            _ => None,
        })
        .unwrap();
        czlmail_gateway::initapp::install_crypto_provider();
        let db = czlmail_gateway::database::open(&cfg.data_dir).await.unwrap();
        let mut gateway = czlmail_gateway::initapp::new_app(&cfg, db, "test").await.unwrap();
        gateway.router = post_routes(std::sync::Weak::new(), gateway.router.clone());
        let token = gateway.auth.accounts.issue_setup_token().await.unwrap();
        assert!(!token.is_empty());
        let listener = czlmail_gateway::initapp::bind(LISTEN).await.unwrap();
        tokio::spawn(async move {
            let _ = gateway.serve(listener, tokio_util::sync::CancellationToken::new()).await;
        });
        let client = admin_client().unwrap();
        let res = client
            .post(format!("{BASE}/api/admin/setup"))
            .header(CONTENT_TYPE, "application/json")
            .body(json!({ "token": token, "email": "post-test@post.localhost", "name": "Post", "password": "a-long-test-password-123" }).to_string())
            .send()
            .await
            .unwrap();
        let session = Session::from_response(&res);
        envelope(res).await.unwrap();
        assert!(!session.csrf.is_empty(), "cookie: {}", session.cookie);
        let ap = session.call(&client, "POST", "/api/admin/app-passwords", Some(json!({ "name": "Post for Windows" }))).await.unwrap();
        let pass = find_str(&ap, "password").unwrap();
        assert!(pass.starts_with("czl_"), "{ap}");
        let list = session.call(&client, "GET", "/api/admin/upstreams", None).await.unwrap();
        assert!(list.is_array() || list.get("items").is_some(), "{list}");
        // Post's JMAP sign-in: Basic auth with the owner address and the app password.
        let jmap = client
            .get(format!("{BASE}/.well-known/jmap"))
            .basic_auth("post-test@post.localhost", Some(&pass))
            .send()
            .await
            .unwrap();
        let status = jmap.status();
        let body = jmap.text().await.unwrap();
        // Signed in, but no mailbox yet: the gateway says so (Post adds its sign-in only after the first mailbox).
        assert!(status == reqwest::StatusCode::FORBIDDEN && body.contains("no-upstream"), "{status} {body}");
        // Post's routes sit in front: an unknown handoff ticket has expired; the finish page answers.
        let gone = client.get(format!("{BASE}/post/oauth?t=nope")).send().await.unwrap();
        assert_eq!(gone.status(), reqwest::StatusCode::GONE);
        let done = client.get(format!("{BASE}/admin/mailboxes/?oauthError=oauth_denied&code=40330")).send().await.unwrap();
        assert!(done.text().await.unwrap().contains("cancelled"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn reads_autoconfig() {
        let xml = r#"<clientConfig version="1.1"><emailProvider id="x">
          <incomingServer type="pop3"><hostname>pop.x.org</hostname><port>995</port><socketType>SSL</socketType></incomingServer>
          <incomingServer type="imap"><hostname>imap.x.org</hostname><port>993</port><socketType>SSL</socketType></incomingServer>
          <outgoingServer type="smtp"><hostname>smtp.x.org</hostname><port>587</port><socketType>STARTTLS</socketType></outgoingServer>
        </emailProvider></clientConfig>"#;
        let d = parse_ispdb(xml).unwrap();
        assert_eq!(d.imap, ep("imap.x.org", 993, "tls"));
        assert_eq!(d.smtp, ep("smtp.x.org", 587, "starttls"));
    }
}
