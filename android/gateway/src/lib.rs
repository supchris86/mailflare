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
    let gateway = czlmail_gateway::initapp::new_app(&cfg, db, env!("CARGO_PKG_VERSION")).await.map_err(|e| format!("load: {e}"))?;
    let setup_token = gateway.auth.accounts.issue_setup_token().await.map_err(|e| format!("check its owner: {e}"))?;
    let listener = czlmail_gateway::initapp::bind(LISTEN).await.map_err(|e| format!("listen on {LISTEN}: {e}"))?;
    tokio::spawn(async move {
        let _ = gateway.serve(listener, tokio_util::sync::CancellationToken::new()).await;
        gateway.close().await;
    });
    Ok(setup_token)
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
