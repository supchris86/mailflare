//! Post: Mailflare's calendar inside Post (CalDAV).
//!
//! Mailflare serves calendars over CalDAV, which takes an app password with the `dav` scope. Post gets one
//! with the Mailflare session it already holds (Sign in with Mailflare's `post-windows-dav` client: no
//! password, no browser), keeps it in the credential store, and hands the sync engine a CalDAV calendar for
//! the primary account (`syncer::dav`). The calendar is read again every few minutes; CalDAV has no push.

use std::{sync::Arc, time::Duration};

use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE};
use serde_json::{Value, json};

use super::App;
use crate::{accountid, config::AUTH_MAILFLARE, syncer::Syncer};

const DAV_KEY: &str = "post.mailflare-dav.key";

/// Whether Mailflare's calendar and contacts are connected (the interface shows a "Connect" card until they are).
pub(crate) static DAV_ATTACHED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// Wakes the calendar loop at once (after signing in to Mailflare again), instead of in up to five minutes.
pub(crate) static DAV_WAKE: tokio::sync::Notify = tokio::sync::Notify::const_new();
const DAV_INTERVAL: Duration = Duration::from_secs(5 * 60);
const CLIENT_ID: &str = "post-windows-dav";
const REDIRECT: &str = "http://127.0.0.1/sso";

impl App {
    /// Starts Mailflare's calendar for the primary sign-in (no-op for other servers).
    pub(super) async fn run_mailflare_dav(self: Arc<Self>, syncer: Arc<Syncer>) {
        let Some((origin, username, account)) = self.dav_target() else {
            return;
        };
        // Post: automatic replies and signatures of this account go through Mailflare's API (mailflare_settings).
        crate::davreg::set_mailflare(&account, true);
        self.emit(super::sync_events::EVENT_ACCOUNTS_CHANGED, vec![]);
        // One template sync loop per run, however often the Mailflare session reconnects.
        static TEMPLATE_LOOP: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
        let templates = Arc::clone(&self);
        if !TEMPLATE_LOOP.swap(true, std::sync::atomic::Ordering::AcqRel) {
        tokio::spawn(async move {
            loop {
                if let Err(err) = templates.mailflare_sync_templates().await {
                    tracing::warn!(error = %err, "mailflare templates");
                }
                tokio::time::sleep(DAV_INTERVAL).await;
            }
        });
        }
        // Post: Clock rings on this PC (a Windows alarm notification) while Post is running.
        self.clock_ringer();
        // Post: new bookings show as Windows notifications too.
        self.booking_watch();
        // Post: packages going out for delivery, delivered or delayed show as Windows notifications too.
        self.packages_watch();
        // Post: tells the Worker whether this computer is in use, for Gmail-style notifications (see presence.rs).
        self.presence_watch();
        // Post: new texts (Messages) show as notifications the moment they arrive, whether or not Messages is open.
        self.messages_watch();
        let mut attached = false;
        // Imported contacts reach CardDAV through Mailflare's copying; restart it once per run (patched server).
        if let Some(session) = self.drive_token_for_dav().await {
            if let Ok(c) = reqwest::Client::builder().timeout(Duration::from_secs(20)).build() {
                let _ = c
                    .post(format!("{origin}/api/post/contacts-reseed"))
                    .header(AUTHORIZATION, format!("Bearer {session}"))
                    .header(CONTENT_TYPE, "application/json")
                    .body("{}")
                    .send()
                    .await;
            }
        }
        loop {
            if !attached {
                match self.dav_key(&origin).await {
                    Some(key) => match crate::syncer::dav::Dav::new(&account, &origin, &username, &key) {
                        Ok(d) => {
                            let d = Arc::new(d);
                            syncer.set_dav(Some(Arc::clone(&d)));
                            attached = true;
                            DAV_ATTACHED.store(true, std::sync::atomic::Ordering::Release);
                            self.emit(super::sync_events::EVENT_ACCOUNTS_CHANGED, vec![]);
                            // Mailflare copies contacts into CardDAV a batch per read: read until the count settles,
                            // so the whole list is there right after sign-in rather than over the next half hour.
                            // (A batch can be all skips, so it stops only after two reads in a row add nothing.)
                            let (mut last, mut still) = (usize::MAX, 0);
                            for _ in 0..80 {
                                let Ok(items) = d.cards().await else { break };
                                still = if items.len() == last { still + 1 } else { 0 };
                                last = items.len();
                                if still >= 2 {
                                    break;
                                }
                            }
                            tracing::info!(contacts = last, "carddav copy settled");
                        }
                        Err(e) => tracing::warn!(error = %e, "caldav client"),
                    },
                    None => tracing::info!("mailflare calendar not available yet (no Mailflare session: sign in again)"),
                }
            }
            if attached {
                syncer.resync_pim(&account, "Calendar").await;
                syncer.resync_pim(&account, "CalendarEvent").await;
                syncer.resync_pim(&account, "AddressBook").await;
                syncer.resync_pim(&account, "ContactCard").await;
            }
            tokio::select! {
                () = tokio::time::sleep(DAV_INTERVAL) => {}
                () = DAV_WAKE.notified() => {}
            }
        }
    }

    /// (origin, username, local account id) for a Mailflare primary sign-in.
    fn dav_target(&self) -> Option<(String, String, String)> {
        let (origin, username) = {
            let st = self.read_state();
            let si = st.sign_in(accountid::PRIMARY)?;
            if si.cfg.auth_method != AUTH_MAILFLARE {
                return None;
            }
            (super::signin_mailflare::origin(&si.cfg.server_host).ok()?, si.cfg.username.clone())
        };
        // Only the Mailflare sign-in's own accounts (no `s2~`-style prefix): other sign-ins (a Gmail account through
        // the built-in gateway) have a "primary personal" account of their own, and Mailflare's calendar and contacts
        // must not be kept under it (its session would then clear them as "not offered here").
        let accounts: Vec<_> = self
            .store()
            .ok()?
            .accounts()
            .ok()?
            .into_iter()
            .filter(|a| accountid::split(&a.account.id).0 == accountid::PRIMARY)
            .collect();
        let account = accounts
            .iter()
            .find(|a| a.account.primary && a.account.is_personal)
            .or_else(|| accounts.iter().find(|a| a.account.is_personal))?
            .account
            .id
            .clone();
        Some((origin, username, account))
    }

    /// The calendar app password: kept, or made now with the Mailflare session.
    async fn dav_key(&self, origin: &str) -> Option<String> {
        let kc = self.credentials.keychain().clone();
        let kept = {
            let kc = kc.clone();
            tokio::task::spawn_blocking(move || kc.get(DAV_KEY).ok()).await.ok().flatten().filter(|k| !k.is_empty())
        };
        if kept.is_some() {
            return kept;
        }
        let session = self.drive_token_for_dav().await?;
        let key = mint_dav_key(origin, &session).await?;
        let k = key.clone();
        let _ = tokio::task::spawn_blocking(move || kc.set(DAV_KEY, &k)).await;
        Some(key)
    }

    /// Forgets the calendar app password (sign-out).
    pub(super) async fn forget_dav_key(&self) {
        let kc = self.credentials.keychain().clone();
        let _ = tokio::task::spawn_blocking(move || kc.delete(DAV_KEY)).await;
    }
}

/// Sign in with Mailflare's grant + token exchange for the `post-windows-dav` client, with the session as proof.
async fn mint_dav_key(origin: &str, session: &str) -> Option<String> {
    use base64::Engine as _;
    use sha2::{Digest as _, Sha256};
    let client = reqwest::Client::builder().timeout(Duration::from_secs(30)).build().ok()?;
    let verifier = {
        let mut b = [0u8; 48];
        for (i, x) in crate::syncer::dav::new_name().bytes().chain(crate::syncer::dav::new_name().bytes()).take(48).enumerate() {
            b[i] = x;
        }
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b)
    };
    let challenge = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let device = format!("Post for Windows on {}", std::env::var("COMPUTERNAME").unwrap_or_else(|_| "this PC".into()));
    let post = |path: &str, bearer: Option<&str>, body: Value| {
        let mut r = client
            .post(format!("{origin}{path}"))
            .header(ACCEPT, "application/json")
            .header(CONTENT_TYPE, "application/json");
        if let Some(b) = bearer {
            r = r.header(AUTHORIZATION, format!("Bearer {b}"));
        }
        r.body(body.to_string()).send()
    };
    let grant: Value = post(
        "/api/auth/sso/grant",
        Some(session),
        json!({ "clientId": CLIENT_ID, "redirectUri": REDIRECT, "codeChallenge": challenge, "deviceName": device }),
    )
    .await
    .ok()?
    .json()
    .await
    .ok()?;
    let code = grant.get("code")?.as_str()?.to_owned();
    let tok: Value = post(
        "/api/auth/sso/token",
        None,
        json!({ "code": code, "codeVerifier": verifier, "clientId": CLIENT_ID, "redirectUri": REDIRECT }),
    )
    .await
    .ok()?
    .json()
    .await
    .ok()?;
    // The exchange also made a session this doesn't need.
    if let Some(s) = tok.get("session").and_then(Value::as_str) {
        let _ = post("/api/auth/logout", Some(s), json!({})).await;
    }
    tok.get("key").and_then(Value::as_str).filter(|k| !k.is_empty()).map(str::to_owned)
}
