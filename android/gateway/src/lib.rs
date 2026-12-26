//! Post for Android: other email accounts (iCloud, Yahoo, Fastmail, work IMAP; later Gmail and Outlook.com sign-in).
//!
//! Post speaks JMAP only. The czlmail gateway (github.com/woodchen-ink/czlmail-gateway, AGPL-3.0 like Post) turns IMAP
//! mailboxes into JMAP; here it runs inside Post on the phone, listening on the phone only (127.0.0.1:47823), with its
//! database in Post's private storage. Post signs in to it like to any JMAP server, so every Post feature works for
//! those mailboxes. Nothing goes through a server of ours: the phone talks to the mail providers directly.
//!
//! Kotlin (com.williamsfyi.post.gateway.Gateway) calls `start` once per process; the gateway then runs until Post's
//! process ends. Mailboxes are added, tested and removed through the gateway's admin API, from Kotlin.

use std::sync::OnceLock;

use czlmail_gateway::config::{Config, ENV_BASE_URL, ENV_DATA_DIR, ENV_LISTEN, ENV_MASTER_KEY, ENV_WEB_DIR};
use jni::JNIEnv;
use jni::objects::{JClass, JString};
use jni::sys::jstring;

/// Where Post reaches the gateway (`localhost`, as on Windows: Microsoft accepts plain-http sign-in callbacks only there).
pub const BASE: &str = "http://localhost:47823";
const LISTEN: &str = "127.0.0.1:47823";

static RUNTIME: OnceLock<tokio::runtime::Runtime> = OnceLock::new();
/// The result of the one start: the setup token ("" once the owner exists), or "error: …".
static STARTED: OnceLock<String> = OnceLock::new();

/// Starts the gateway (once per process). Returns the setup token on first use, "" after, or "error: <why>".
pub fn start(data_dir: &str, master_key: &str) -> String {
    STARTED
        .get_or_init(|| {
            let rt = RUNTIME.get_or_init(|| {
                tokio::runtime::Builder::new_multi_thread()
                    .worker_threads(2)
                    .thread_name("post-gateway")
                    .enable_all()
                    .build()
                    .expect("gateway runtime")
            });
            rt.block_on(start_inner(data_dir.to_owned(), master_key.to_owned())).unwrap_or_else(|e| format!("error: {e}"))
        })
        .clone()
}

async fn start_inner(data_dir: String, master: String) -> Result<String, String> {
    std::fs::create_dir_all(&data_dir).map_err(|e| format!("create its folder: {e}"))?;
    let web = format!("{data_dir}/web");
    let cfg = Config::load_from(|k| match k {
        ENV_MASTER_KEY => Some(master.clone()),
        ENV_BASE_URL => Some(BASE.to_owned()),
        ENV_LISTEN => Some(LISTEN.to_owned()),
        ENV_DATA_DIR => Some(data_dir.clone()),
        // No admin web: Post is the interface.
        ENV_WEB_DIR => Some(web.clone()),
        _ => None,
    })
    .map_err(|e| format!("settings: {e}"))?;
    czlmail_gateway::initapp::install_crypto_provider();
    let db = czlmail_gateway::database::open(&cfg.data_dir).await.map_err(|e| format!("open its database: {e}"))?;
    let mut gateway = czlmail_gateway::initapp::new_app(&cfg, db, env!("CARGO_PKG_VERSION")).await.map_err(|e| format!("load: {e}"))?;
    // Post's own routes in front (Gmail and Outlook sign-in in the browser).
    gateway.router = post_routes(gateway.router.clone());
    let setup_token = gateway.auth.accounts.issue_setup_token().await.map_err(|e| format!("check its owner: {e}"))?;
    let listener = czlmail_gateway::initapp::bind(LISTEN).await.map_err(|e| format!("listen on {LISTEN}: {e}"))?;
    // POP3 mailboxes: served to the gateway as IMAP on 127.0.0.1:47824 (a failure here leaves IMAP accounts working).
    let _ = post_pop3::start(std::path::PathBuf::from(&data_dir));
    tokio::spawn(async move {
        let _ = gateway.serve(listener, tokio_util::sync::CancellationToken::new()).await;
        gateway.close().await;
    });
    Ok(setup_token)
}

/// One-time handoffs from Post to the browser: ticket → (gateway session cookie, provider sign-in address, made at).
static TICKETS: std::sync::Mutex<std::collections::BTreeMap<String, (String, String, std::time::Instant)>> =
    std::sync::Mutex::new(std::collections::BTreeMap::new());
const TICKET_TTL: std::time::Duration = std::time::Duration::from_secs(120);

/// Makes a ticket for [cookie] and the provider's sign-in [url]; the browser opens `BASE/post/oauth?t=<ticket>`.
pub fn ticket(cookie: &str, url: &str) -> String {
    let ticket = random_text(32);
    if let Ok(mut t) = TICKETS.lock() {
        t.retain(|_, v| v.2.elapsed() < TICKET_TTL);
        t.insert(ticket.clone(), (cookie.to_owned(), url.to_owned(), std::time::Instant::now()));
    }
    ticket
}

fn random_text(n: usize) -> String {
    use std::hash::{BuildHasher, Hasher};
    const ABC: &[u8] = b"abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let mut out = String::with_capacity(n);
    let mut buf = [0u8; 64];
    if getrandom_fill(&mut buf[..n.min(64)]) {
        for b in &buf[..n.min(64)] { out.push(ABC[*b as usize % ABC.len()] as char); }
        return out;
    }
    // Fallback: the standard library's per-process random hasher keys.
    while out.len() < n {
        let mut h = std::collections::hash_map::RandomState::new().build_hasher();
        h.write_usize(out.len());
        h.write_u128(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
        out.push(ABC[(h.finish() % ABC.len() as u64) as usize] as char);
    }
    out
}

fn getrandom_fill(buf: &mut [u8]) -> bool {
    use std::io::Read;
    std::fs::File::open("/dev/urandom").and_then(|mut f| f.read_exact(buf)).is_ok()
}

/// Post's routes in front of the gateway's:
/// - `/post/oauth?t=<ticket>` gives the browser Post's gateway session (once, within two minutes) and goes on to
///   Google's or Microsoft's sign-in;
/// - `/admin/mailboxes/` is where the gateway sends the browser afterwards: a page that says how it went, with a
///   button back to Post (which then picks up the new account).
fn post_routes(gateway: axum::Router) -> axum::Router {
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
            _ => (StatusCode::GONE, Html(page("This sign-in link has expired", "Go back to Post and start again.", false))).into_response(),
        }
    };
    let done = |Query(q): Query<HashMap<String, String>>| async move {
        if q.contains_key("added") || q.contains_key("reauthorized") {
            Html(page("Account added", "Go back to Post: its mail appears as it syncs.", true))
        } else {
            let why = match q.get("code").map(String::as_str) {
                Some("40330") => "The sign-in was cancelled or declined.",
                Some("40331") => "Post needs permission to read and send mail: try again and leave every box ticked.",
                Some("40934") => "Sign-in with this provider isn't set up in Post yet.",
                _ => "Something went wrong. Go back to Post and try again.",
            };
            Html(page("The account wasn't added", why, true))
        }
    };
    axum::Router::new().route("/post/oauth", get(handoff)).route("/admin/mailboxes/", get(done)).fallback_service(gateway)
}

fn page(title: &str, text: &str, back: bool) -> String {
    let button = if back {
        "<p style='margin-top:1.5rem'><a href='intent://gateway-done#Intent;scheme=postgateway;package=com.post.email;end' \
         style='display:inline-block;padding:.8rem 1.6rem;border-radius:999px;background:#f28b2c;color:#1f1300;text-decoration:none;font-weight:600'>Back to Post</a></p>"
    } else {
        ""
    };
    format!(
        "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'><title>{title} · Post</title>\
         <body style='margin:0;min-height:100vh;display:grid;place-items:center;background:#1f2023;color:#e8eaed;font:16px system-ui,sans-serif'>\
         <div style='max-width:28rem;padding:2rem;text-align:center'><h1 style='font-size:1.4rem;margin:0 0 .5rem'>{title}</h1><p style='color:#aeb0b4;margin:0'>{text}</p>{button}</div>"
    )
}

/// `Gateway.ticket(cookie, url)` from Kotlin.
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_williamsfyi_post_gateway_Gateway_nativeTicket<'l>(
    mut env: JNIEnv<'l>,
    _class: JClass<'l>,
    cookie: JString<'l>,
    url: JString<'l>,
) -> jstring {
    let c: String = env.get_string(&cookie).map(Into::into).unwrap_or_default();
    let u: String = env.get_string(&url).map(Into::into).unwrap_or_default();
    env.new_string(ticket(&c, &u)).map(|s| s.into_raw()).unwrap_or(std::ptr::null_mut())
}

/// `Gateway.microsoftStart(clientId, tenant)` from Kotlin: POP3 and SMTP with Microsoft's sign-in (device code). JSON:
/// the code to show, or `{"error": …}`.
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_williamsfyi_post_gateway_Gateway_nativeMicrosoftStart<'l>(
    mut env: JNIEnv<'l>,
    _class: JClass<'l>,
    client_id: JString<'l>,
    tenant: JString<'l>,
) -> jstring {
    let id: String = env.get_string(&client_id).map(Into::into).unwrap_or_default();
    let t: String = env.get_string(&tenant).map(Into::into).unwrap_or_default();
    let out = match RUNTIME.get() {
        Some(rt) => match rt.block_on(post_pop3::microsoft_start(&id, &t)) {
            Ok(d) => serde_json::to_string(&d).unwrap_or_default(),
            Err(e) => serde_json::json!({ "error": e }).to_string(),
        },
        None => serde_json::json!({ "error": "the accounts service isn't running" }).to_string(),
    };
    env.new_string(out).map(|s| s.into_raw()).unwrap_or(std::ptr::null_mut())
}

/// `Gateway.microsoftPoll(flow)` from Kotlin: `{"done": …, "password": …, "email": …}` or `{"error": …}`.
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_williamsfyi_post_gateway_Gateway_nativeMicrosoftPoll<'l>(
    mut env: JNIEnv<'l>,
    _class: JClass<'l>,
    flow: JString<'l>,
) -> jstring {
    let f: String = env.get_string(&flow).map(Into::into).unwrap_or_default();
    let out = match RUNTIME.get() {
        Some(rt) => match rt.block_on(post_pop3::microsoft_poll(&f)) {
            Ok(p) => serde_json::to_string(&p).unwrap_or_default(),
            Err(e) => serde_json::json!({ "error": e }).to_string(),
        },
        None => serde_json::json!({ "error": "the accounts service isn't running" }).to_string(),
    };
    env.new_string(out).map(|s| s.into_raw()).unwrap_or(std::ptr::null_mut())
}

/// `Gateway.start(dataDir, masterKey)` from Kotlin.
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_williamsfyi_post_gateway_Gateway_nativeStart<'l>(
    mut env: JNIEnv<'l>,
    _class: JClass<'l>,
    data_dir: JString<'l>,
    master_key: JString<'l>,
) -> jstring {
    let dir: String = env.get_string(&data_dir).map(Into::into).unwrap_or_default();
    let key: String = env.get_string(&master_key).map(Into::into).unwrap_or_default();
    let out = std::panic::catch_unwind(|| start(&dir, &key)).unwrap_or_else(|_| "error: the gateway stopped unexpectedly".to_owned());
    env.new_string(out).map(|s| s.into_raw()).unwrap_or(std::ptr::null_mut())
}
