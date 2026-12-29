//! Messages: Google account sign-in for pairing Google Messages (Google removed QR pairing in the US).
//!
//! Opens Google's own sign-in page in a private window of its own (no Post code runs in it, and it has no access to
//! Post's commands). Once Google lands on Messages for web, the sign-in cookies the bridge needs are read from that
//! window's cookie store and the window closes; Post hands them to messages-api, which hands them to the bridge.
//! Nothing is kept here: the private window's cookies go with it.

use std::{collections::HashMap, time::Duration};

use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder, Wry};

const LABEL: &str = "google-signin";
const START: &str = "https://accounts.google.com/AccountChooser?continue=https://messages.google.com/web/config";
const COOKIE_URL: &str = "https://messages.google.com/web/config";
/// The cookies mautrix-gmessages asks for (pkg/connector/login.go).
const WANTED: [&str; 7] = ["SID", "HSID", "SSID", "OSID", "APISID", "SAPISID", "__Secure-1PSIDTS"];
/// Long enough to type a password and pass 2-step verification.
const LIMIT_SECS: u32 = 15 * 60;

fn close(app: &AppHandle<Wry>) {
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.close();
    }
}

async fn pause() {
    let _ = tauri::async_runtime::spawn_blocking(|| std::thread::sleep(Duration::from_millis(800))).await;
}

/// Signs in to Google in a private window and answers with the sign-in cookies (name → value).
#[tauri::command]
pub(crate) async fn czl_google_signin(app: AppHandle<Wry>) -> Result<HashMap<String, String>, String> {
    close(&app);
    let start: Url = START.parse().map_err(|_| "2990 bad sign-in address".to_owned())?;
    let cookie_url: Url = COOKIE_URL.parse().map_err(|_| "2990 bad sign-in address".to_owned())?;
    let builder = WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::External(start))
        .title("Sign in with Google")
        .inner_size(500.0, 720.0)
        .min_inner_size(400.0, 560.0)
        .center()
        .incognito(true);
    // Windows: WebView2 is Chromium, and Chromium can bind Google's sign-in to this PC (Device Bound Session
    // Credentials: a TPM key the sign-in cookies need to be renewed). Cookies bound that way stop working within hours
    // on the server, where that key isn't, and Google then ends Messages' sign-in. With the feature off, Google gives
    // the plain cookies the bridge can keep renewing, as a sign-in in Firefox would. Browser flags only apply to a
    // WebView2 environment of their own, hence a data folder just for this window (it's private anyway).
    #[cfg(windows)]
    let builder = {
        let mut b = builder.additional_browser_args(concat!(
            // Tauri's own defaults, which these flags replace.
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,",
            "DeviceBoundSessions,DeviceBoundSessionCredentials,EnableBoundSessionCredentials,",
            "DeviceBoundSessionsRefreshQuota,EnableBoundSessionCredentialsSoftwareKeysForManualTesting"
        ));
        if let Ok(dir) = app.path().app_local_data_dir() {
            let dir = dir.join("google-signin");
            let _ = std::fs::remove_dir_all(&dir);
            b = b.data_directory(dir);
        }
        b
    };
    // WKWebView's own user agent names no browser, and Google's sign-in turns such pages away.
    #[cfg(target_os = "macos")]
    let builder = builder.user_agent(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15",
    );
    builder.build().map_err(|err| {
        tracing::warn!(%err, "google sign-in window");
        "2990 couldn't open the Google sign-in window".to_owned()
    })?;
    tracing::info!("opened google sign-in window");

    let mut waited = 0.0_f32;
    while waited < LIMIT_SECS as f32 {
        pause().await;
        waited += 0.8;
        let Some(window) = app.get_webview_window(LABEL) else {
            return Err("2989 The Google sign-in window was closed before signing in".to_owned());
        };
        let on_messages = window.url().ok().and_then(|u| u.host_str().map(str::to_owned)).as_deref() == Some("messages.google.com");
        if !on_messages {
            continue;
        }
        let Ok(list) = window.cookies_for_url(cookie_url.clone()) else {
            continue;
        };
        let found: HashMap<String, String> = list
            .iter()
            .filter(|c| WANTED.contains(&c.name()))
            .map(|c| (c.name().to_owned(), c.value().to_owned()))
            .collect();
        if found.contains_key("SID") && found.contains_key("OSID") {
            // Kept open for Google's security check, which has to run in this signed-in page (a hidden page's timers
            // can be slowed down); closed by czl_google_botguard or czl_google_close.
            let _ = window.set_title("Finishing sign-in…");
            tracing::info!(count = found.len(), "google sign-in done");
            return Ok(found);
        }
    }
    close(&app);
    Err("2988 Google sign-in took too long. Try again.".to_owned())
}

/**
 * Google's security check (BotGuard): runs the bridge's own script (it comes from mautrix-gmessages through
 * messages-api) in the signed-in Messages for web page, and answers with the token it makes. The script's answer comes
 * back through the page address's #fragment, since a page's script can't answer Post directly.
 */
#[tauri::command]
pub(crate) async fn czl_google_botguard(app: AppHandle<Wry>, script: String) -> Result<String, String> {
    let Some(window) = app.get_webview_window(LABEL) else {
        return Err("2987 The Google sign-in window is gone: sign in again".to_owned());
    };
    if script.len() > 200_000 {
        return Err("2987 unexpected security check".to_owned());
    }
    let wrapped = format!(
        "(async () => {{ let r; try {{ r = await ({script}); }} catch (e) {{ r = {{ botguard_token: JSON.stringify({{ error: String(e) }}) }}; }} location.hash = 'mfbg=' + encodeURIComponent((r && r.botguard_token) || ''); }})();"
    );
    window.eval(&wrapped).map_err(|err| {
        tracing::warn!(%err, "botguard eval");
        "2987 couldn't run Google's security check".to_owned()
    })?;
    let mut waited = 0.0_f32;
    while waited < 40.0 {
        pause().await;
        waited += 0.8;
        let Some(window) = app.get_webview_window(LABEL) else {
            return Err("2987 The Google sign-in window was closed".to_owned());
        };
        let Some(fragment) = window.url().ok().and_then(|u| u.fragment().map(str::to_owned)) else {
            continue;
        };
        if let Some(value) = fragment.strip_prefix("mfbg=") {
            close(&app);
            let token = percent_encoding::percent_decode_str(value).decode_utf8_lossy().into_owned();
            if token.is_empty() {
                return Err("2987 Google's security check gave nothing back. Try again.".to_owned());
            }
            tracing::info!("google security check done");
            return Ok(token);
        }
    }
    close(&app);
    Err("2987 Google's security check took too long. Try again.".to_owned())
}

/// Closes the Google sign-in window once it isn't needed.
#[tauri::command]
pub(crate) fn czl_google_close(app: AppHandle<Wry>) {
    close(&app);
}
