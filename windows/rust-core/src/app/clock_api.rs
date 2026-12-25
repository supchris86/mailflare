//! Post: Mailflare's Clock, natively (the web Clock at /clock, Post Clock on Android and Clock for Pebble share it).
//!
//! The Clock screens talk to the Worker's Clock API (`/pebble/clock/api/…`) with Post's Mailflare session, the same
//! one Drive and Tasks & Notes use. The clock rings on this PC through a small loop here: it reads the clock now and
//! then (and right when something is due), shows a Windows alarm notification for whatever Mailflare says is
//! ringing, with Snooze and Stop, and takes it away again when it's stopped or snoozed anywhere else.

use std::{
    collections::{HashMap, HashSet},
    sync::{
        Arc, Mutex, PoisonError,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE};
use serde_json::{Value, json};

use super::{App, Args};
use crate::{AppError, AppResult, notify::Notification};

pub(super) const ASYNC_METHODS: &[&str] = &["ClockState", "ClockSave", "ClockAction"];
/// The event the Clock screen listens to: the clock changed (here or on another device).
pub(super) const EVENT_CLOCK: &str = "clock:changed";
const IDLE_POLL: Duration = Duration::from_secs(45);
const SIGNED_OUT_POLL: Duration = Duration::from_secs(300);
/// While something rings, look often: Stop or Snooze on the web, a phone or a Pebble should quiet this PC at once.
const RINGING_POLL: Duration = Duration::from_secs(3);

static RINGER: AtomicBool = AtomicBool::new(false);
/// Ringing keys shown on this PC (key → `at`), to show each ring once and take it away when it stops.
static SHOWN: Mutex<Option<HashMap<String, i64>>> = Mutex::new(None);

pub(super) async fn dispatch(app: &Arc<App>, method: &str, args: &Args) -> Option<AppResult<Value>> {
    if !ASYNC_METHODS.contains(&method) {
        return None;
    }
    let s = |i: usize| args.get::<Option<String>>(i).map(Option::unwrap_or_default);
    Some(
        async {
            app.clock_ringer();
            match method {
                "ClockState" => app.clock_call("GET", "state", None).await.map(|(_, v)| v),
                "ClockSave" => {
                    let state: Value = serde_json::from_str(&s(0)?).map_err(|_| AppError::bad_arguments(method))?;
                    let base: i64 = args.get(1)?;
                    let (status, mut v) = app.clock_call("PUT", "state", Some(json!({ "state": state, "baseRev": base }))).await?;
                    if let Some(o) = v.as_object_mut() {
                        o.insert("_status".into(), json!(status));
                    }
                    app.clock_wake();
                    Ok(v)
                }
                "ClockAction" => {
                    let body: Value = serde_json::from_str(&s(0)?).map_err(|_| AppError::bad_arguments(method))?;
                    let (_, v) = app.clock_call("POST", "action", Some(body)).await?;
                    app.clock_wake();
                    Ok(v)
                }
                _ => Err(AppError::not_implemented(method)),
            }
        }
        .await,
    )
}

/// Wakes the ringer early (a change here may have moved the next alarm).
static WAKE: tokio::sync::Notify = tokio::sync::Notify::const_new();

impl App {
    /// One Clock API call; answers (status, body). 409 (someone else saved first) is an answer, not an error.
    pub(super) async fn clock_call(&self, method: &str, path: &str, body: Option<Value>) -> AppResult<(u16, Value)> {
        let (origin, _) = self.drive_target().ok_or_else(|| AppError::new(2270, "Sign in to Mailflare first."))?;
        let token = self
            .drive_token_for_dav()
            .await
            .ok_or_else(|| AppError::new(2271, "Sign in to Mailflare in Post to use Clock."))?;
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(25))
            .build()
            .map_err(|e| AppError::new(2272, format!("couldn't start a connection: {e}")))?;
        let m = reqwest::Method::from_bytes(method.as_bytes()).map_err(|_| AppError::new(2272, "bad method"))?;
        let mut req = client
            .request(m, format!("{origin}/pebble/clock/api/{path}"))
            .header(AUTHORIZATION, format!("Bearer {token}"))
            .header(ACCEPT, "application/json");
        if let Some(b) = body {
            req = req.header(CONTENT_TYPE, "application/json").body(b.to_string());
        }
        let resp = req.send().await.map_err(|_| AppError::new(2272, "Couldn't reach Mailflare's Clock."))?;
        let status = resp.status().as_u16();
        if status == 401 {
            self.forget_drive_token().await;
            return Err(AppError::new(2271, "Sign in to Mailflare in Post to use Clock."));
        }
        let v: Value = resp.json().await.unwrap_or(Value::Null);
        if !(200..300).contains(&status) && status != 409 && !(path == "action" && matches!(status, 400 | 404)) {
            let msg = v.get("error").and_then(Value::as_str).map(str::to_owned).unwrap_or_else(|| format!("Clock answered {status}."));
            return Err(AppError::new(2273, msg));
        }
        Ok((status, v))
    }

    pub(super) fn clock_wake(&self) {
        WAKE.notify_one();
    }

    /// Starts the ringing loop once (signed in to Mailflare).
    pub(super) fn clock_ringer(&self) {
        if self.drive_target().is_none() || RINGER.swap(true, Ordering::AcqRel) {
            return;
        }
        let (Ok(rt), Some(app)) = (tokio::runtime::Handle::try_current(), self.arc()) else {
            RINGER.store(false, Ordering::Release);
            return;
        };
        rt.spawn(async move {
            loop {
                let wait = match app.clock_call("GET", "state", None).await {
                    Ok((_, v)) => {
                        app.clock_show(&v);
                        app.emit(EVENT_CLOCK, vec![v.clone()]);
                        next_wait(&v)
                    }
                    Err(e) if e.code == 2271 => SIGNED_OUT_POLL,
                    Err(_) => IDLE_POLL,
                };
                let _ = tokio::time::timeout(wait, WAKE.notified()).await;
            }
        });
    }

    /// Shows what newly rings, takes away what stopped.
    fn clock_show(&self, v: &Value) {
        let ringing: Vec<&Value> = v.pointer("/state/ringing").and_then(Value::as_array).map(|a| a.iter().collect()).unwrap_or_default();
        let mut g = SHOWN.lock().unwrap_or_else(PoisonError::into_inner);
        let shown = g.get_or_insert_with(HashMap::new);
        let mut now: HashSet<String> = HashSet::new();
        for r in ringing {
            let key = r.get("key").and_then(Value::as_str).unwrap_or_default().to_owned();
            if key.is_empty() {
                continue;
            }
            let at = r.get("at").and_then(Value::as_i64).unwrap_or(0);
            now.insert(key.clone());
            if shown.get(&key) == Some(&at) {
                continue;
            }
            shown.insert(key.clone(), at);
            let kind = r.get("kind").and_then(Value::as_str).unwrap_or("alarm");
            let label = r.get("label").and_then(Value::as_str).unwrap_or_default();
            let title = match kind {
                "timer" => "Timer".to_owned(),
                "bedtime" => "Good morning".to_owned(),
                _ => if label.is_empty() { "Alarm".to_owned() } else { label.to_owned() },
            };
            let body = match kind {
                "timer" => "Time's up.".to_owned(),
                "bedtime" => "Time to wake up.".to_owned(),
                _ => now_text(),
            };
            let snooze = r.get("snooze").and_then(Value::as_bool).unwrap_or(false);
            let sound = r.get("sound").and_then(Value::as_str).unwrap_or("Radar");
            self.send_notification(&Notification {
                title,
                body,
                action_id: clock_action_id(snooze, sound, &key),
            });
        }
        let gone: Vec<String> = shown.keys().filter(|k| !now.contains(*k)).cloned().collect();
        for k in gone {
            shown.remove(&k);
            self.withdraw_notification(&clock_tag(&k));
        }
    }

    /// Stop or Snooze pressed on a Windows alarm notification.
    pub(super) fn clock_button(&self, what: String, key: String) {
        let (Ok(rt), Some(app)) = (tokio::runtime::Handle::try_current(), self.arc()) else { return };
        rt.spawn(async move {
            // Started by the button itself: Post's sign-in may still be loading.
            for _ in 0..30 {
                if app.drive_target().is_some() {
                    break;
                }
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
            match app.clock_call("POST", "action", Some(json!({ "do": what, "id": key }))).await {
                Ok(_) => tracing::info!(what, "clock button done"),
                Err(err) => tracing::warn!(what, error = %err, "clock button failed"),
            }
            SHOWN.lock().unwrap_or_else(PoisonError::into_inner).get_or_insert_with(HashMap::new).remove(&key);
            app.clock_ringer();
            app.clock_wake();
        });
    }
}

fn now_text() -> String {
    jiff::Timestamp::now().to_zoned_datetime(jiff::tz::TimeZone::system()).strftime("%-I:%M %p").to_string()
}

/// How long to wait before looking again: right after the next thing that's due, else a while.
fn next_wait(v: &Value) -> Duration {
    if v.pointer("/state/ringing").and_then(Value::as_array).is_some_and(|r| !r.is_empty()) {
        return RINGING_POLL;
    }
    let server_now = v.get("now").and_then(Value::as_i64).unwrap_or(0);
    let next = v
        .get("upcoming")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|u| u.get("at").and_then(Value::as_i64))
        .filter(|&at| at > server_now)
        .min();
    match next {
        Some(at) if server_now > 0 => {
            let ms = (at - server_now + 1500).max(1000) as u64;
            Duration::from_millis(ms).min(IDLE_POLL)
        }
        _ => IDLE_POLL,
    }
}

/// The notification's ActionID for a ring: `clock:<s|n>:<sound>:<key>` (s: it can snooze).
pub(crate) fn clock_action_id(snooze: bool, sound: &str, key: &str) -> String {
    let sound: String = sound.chars().filter(|c| c.is_ascii_alphanumeric() || *c == ' ').collect();
    format!("clock:{}:{sound}:{key}", if snooze { "s" } else { "n" })
}

/// The notification tag for a ring (Windows keeps at most 64 characters).
pub(crate) fn clock_tag(key: &str) -> String {
    let t: String = key.chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | ':')).collect();
    format!("clock-{}", t.chars().take(56).collect::<String>())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waits_for_the_next_ring() {
        let v = json!({ "now": 1_000_000, "upcoming": [{ "at": 1_010_000 }, { "at": 999_000 }] });
        assert_eq!(next_wait(&v), Duration::from_millis(11_500));
        assert_eq!(next_wait(&json!({ "now": 1, "upcoming": [] })), IDLE_POLL);
        assert_eq!(next_wait(&json!({ "now": 1, "upcoming": [{ "at": 10_000_000 }] })), IDLE_POLL);
        assert_eq!(next_wait(&json!({ "now": 1, "state": { "ringing": [{ "key": "timer" }] } })), RINGING_POLL);
        assert_eq!(clock_action_id(true, "By the Seaside!", "alarm:a1"), "clock:s:By the Seaside:alarm:a1");
        assert_eq!(clock_tag("alarm:a/1"), "clock-alarm:a1");
    }
}
