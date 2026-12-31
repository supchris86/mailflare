//! Post: Gmail-style "where are you" for new-mail notifications.
//!
//! While someone is using this computer (it isn't locked and was touched in the last 2 minutes), Post tells the
//! Worker so every 30 s (`/__presence`, with the Mailflare session). Then the Worker doesn't wake the phones or send
//! the ntfy copy, and the web app and the other computers keep quiet: new mail is announced here only. When this
//! computer is locked or left alone, it says so, and it doesn't announce new mail itself any more: the phone (or the
//! computer that is in use) does. So unlocking a PC no longer brings up mail already seen on another device.

use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE};
use serde_json::json;

use super::App;
use crate::{AppError, AppResult};

/// A computer not touched for this long counts as left alone.
const IDLE_LIMIT_SECS: u64 = 120;
/// How often the computer is looked at (so a lock is reported within seconds).
const LOOK_EVERY: Duration = Duration::from_secs(10);
/// How often "still in use" is repeated (the Worker forgets a device after 90 s).
const REPEAT_EVERY: Duration = Duration::from_secs(30);
/// This computer's id for the Worker (random, made once).
const SETTING_CLIENT: &str = "post.presenceClient";

static WATCHING: AtomicBool = AtomicBool::new(false);

/// Whether someone is using this computer right now: not locked, and touched in the last 2 minutes.
pub(crate) fn device_in_use() -> bool {
    #[cfg(any(windows, target_os = "macos"))]
    {
        if czlmail_platform_ffi::idle::locked() {
            return false;
        }
        czlmail_platform_ffi::idle::seconds().is_none_or(|s| s < IDLE_LIMIT_SECS)
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        true
    }
}

fn kind() -> &'static str {
    if cfg!(target_os = "macos") { "mac" } else { "windows" }
}

impl App {
    /// Starts telling the Worker whether this computer is in use (once per run, after the Mailflare sign-in).
    pub(super) fn presence_watch(&self) {
        if self.drive_target().is_none() || WATCHING.swap(true, Ordering::AcqRel) {
            return;
        }
        let (Ok(rt), Some(app)) = (tokio::runtime::Handle::try_current(), self.arc()) else {
            WATCHING.store(false, Ordering::Release);
            return;
        };
        rt.spawn(async move {
            let mut sent: Option<bool> = None;
            let mut last = Instant::now();
            loop {
                let active = device_in_use();
                let due = sent != Some(active) || (active && last.elapsed() >= REPEAT_EVERY);
                if due {
                    match app.presence_send(active).await {
                        Ok(()) => {
                            sent = Some(active);
                            last = Instant::now();
                        }
                        Err(err) => tracing::debug!(error = %err, "presence"),
                    }
                }
                tokio::time::sleep(LOOK_EVERY).await;
            }
        });
    }

    fn presence_client(&self) -> String {
        let Ok(store) = self.store() else { return String::new() };
        if let Ok(id) = store.string_setting(SETTING_CLIENT) {
            if id.len() >= 16 && id.bytes().all(|b| b.is_ascii_hexdigit()) {
                return id;
            }
        }
        let mut buf = [0u8; 16];
        if getrandom::fill(&mut buf).is_err() {
            return String::new();
        }
        let id: String = buf.iter().map(|b| format!("{b:02x}")).collect();
        let _ = store.set_string_setting(SETTING_CLIENT, &id);
        id
    }

    async fn presence_send(&self, active: bool) -> AppResult<()> {
        let (origin, _) = self.drive_target().ok_or_else(|| AppError::new(2320, "not signed in to Mailflare"))?;
        let token = self.drive_token_for_dav().await.ok_or_else(|| AppError::new(2321, "no Mailflare session"))?;
        let client = self.presence_client();
        if client.is_empty() {
            return Err(AppError::new(2322, "no device id"));
        }
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| AppError::new(2323, format!("couldn't start a connection: {e}")))?;
        let resp = http
            .post(format!("{origin}/__presence"))
            .header(AUTHORIZATION, format!("Bearer {token}"))
            .header(ACCEPT, "application/json")
            .header(CONTENT_TYPE, "application/json")
            .body(json!({ "client": client, "kind": kind(), "active": active }).to_string())
            .send()
            .await
            .map_err(|_| AppError::new(2324, "couldn't reach Mailflare"))?;
        if resp.status().is_success() { Ok(()) } else { Err(AppError::new(2325, format!("presence answered {}", resp.status()))) }
    }
}
