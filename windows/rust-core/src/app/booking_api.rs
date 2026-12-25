//! Post: Mailflare's Booking, natively. The Booking screen reads and changes your booking pages and bookings through
//! `/api/booking/…` with Post's Mailflare session, and a small loop here tells you about new bookings with a Windows
//! notification (clicking it opens Booking).

use std::{
    collections::HashSet,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE};
use serde_json::Value;

use super::{App, Args};
use crate::{AppError, AppResult, notify::Notification};

pub(super) const ASYNC_METHODS: &[&str] = &["BookingCall"];
/// The bookings already seen on this PC (so each new one is announced once, also across restarts).
const SETTING_SEEN: &str = "post.bookingsSeen";
const WATCH_EVERY: Duration = Duration::from_secs(120);
static WATCHING: AtomicBool = AtomicBool::new(false);

pub(super) async fn dispatch(app: &Arc<App>, method: &str, args: &Args) -> Option<AppResult<Value>> {
    if !ASYNC_METHODS.contains(&method) {
        return None;
    }
    let s = |i: usize| args.get::<Option<String>>(i).map(Option::unwrap_or_default);
    Some(
        async {
            let m = reqwest::Method::from_bytes(s(0)?.to_ascii_uppercase().as_bytes()).map_err(|_| AppError::bad_arguments(method))?;
            let path = s(1)?;
            let body = s(2)?;
            let body = if body.is_empty() { None } else { Some(serde_json::from_str::<Value>(&body).map_err(|_| AppError::bad_arguments(method))?) };
            let v = app.booking_call(m, &path, body).await?;
            app.booking_watch();
            Ok(v)
        }
        .await,
    )
}

/// Only Booking's own endpoints: `/api/booking`, `/api/booking/<event id>`, `/api/booking/bookings[?id=]`,
/// `/api/booking/settings`.
fn allowed(path: &str) -> bool {
    let Some(rest) = path.strip_prefix("/api/booking") else { return false };
    if path.contains("..") || path.contains("://") {
        return false;
    }
    let rest = rest.split('?').next().unwrap_or_default();
    rest.is_empty()
        || rest == "/bookings"
        || rest == "/settings"
        || rest.strip_prefix('/').is_some_and(|id| !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'))
}

impl App {
    async fn booking_call(&self, m: reqwest::Method, path: &str, body: Option<Value>) -> AppResult<Value> {
        if !allowed(path) {
            return Err(AppError::new(2290, "only Mailflare's Booking can be reached this way"));
        }
        let (origin, _) = self.drive_target().ok_or_else(|| AppError::new(2291, "Sign in to Mailflare first."))?;
        let token = self
            .drive_token_for_dav()
            .await
            .ok_or_else(|| AppError::new(2292, "Sign in to Mailflare in Post (Drive or Tasks & Notes) to use Booking."))?;
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|e| AppError::new(2293, format!("couldn't start a connection: {e}")))?;
        let mut req = client
            .request(m, format!("{origin}{path}"))
            .header(AUTHORIZATION, format!("Bearer {token}"))
            .header(ACCEPT, "application/json");
        if let Some(b) = body {
            req = req.header(CONTENT_TYPE, "application/json").body(b.to_string());
        }
        let resp = req.send().await.map_err(|_| AppError::new(2293, "Couldn't reach Mailflare's Booking."))?;
        let status = resp.status().as_u16();
        if status == 401 {
            self.forget_drive_token().await;
            return Err(AppError::new(2292, "Sign in to Mailflare in Post (Drive or Tasks & Notes) to use Booking."));
        }
        let v: Value = resp.json().await.unwrap_or(Value::Null);
        if !(200..300).contains(&status) {
            let msg = v
                .get("error")
                .and_then(Value::as_str)
                .map(str::to_owned)
                .unwrap_or_else(|| if status == 404 { "Booking isn't switched on for this Mailflare.".into() } else { format!("Booking answered {status}.") });
            return Err(AppError::new(2294, msg));
        }
        Ok(v)
    }

    /// Starts watching for new bookings once (signed in to Mailflare).
    pub(super) fn booking_watch(&self) {
        if self.drive_target().is_none() || WATCHING.swap(true, Ordering::AcqRel) {
            return;
        }
        let (Ok(rt), Some(app)) = (tokio::runtime::Handle::try_current(), self.arc()) else {
            WATCHING.store(false, Ordering::Release);
            return;
        };
        rt.spawn(async move {
            loop {
                if let Ok(v) = app.booking_call(reqwest::Method::GET, "/api/booking/bookings", None).await {
                    app.booking_announce(&v);
                }
                tokio::time::sleep(WATCH_EVERY).await;
            }
        });
    }

    fn booking_announce(&self, v: &Value) {
        let Ok(store) = self.store() else { return };
        let raw = store.string_setting(SETTING_SEEN).ok();
        let first = raw.as_deref().is_none_or(str::is_empty);
        let mut seen: HashSet<String> = raw.and_then(|r| serde_json::from_str::<Vec<String>>(&r).ok()).unwrap_or_default().into_iter().collect();
        let list = v.get("bookings").and_then(Value::as_array).cloned().unwrap_or_default();
        let now = jiff::Timestamp::now();
        let mut changed = false;
        for b in &list {
            let id = b.get("id").and_then(Value::as_str).unwrap_or_default();
            if id.is_empty() || !seen.insert(id.to_owned()) {
                continue;
            }
            changed = true;
            if first || b.get("status").and_then(Value::as_str) == Some("cancelled") {
                continue;
            }
            let starts = b.get("startsAt").and_then(Value::as_str).and_then(|t| t.parse::<jiff::Timestamp>().ok());
            if starts.is_some_and(|t| t < now) {
                continue;
            }
            let guest = b.get("guestName").and_then(Value::as_str).unwrap_or("Someone");
            let event = b.get("eventName").and_then(Value::as_str).unwrap_or("a meeting");
            let when = starts
                .map(|t| t.to_zoned_datetime(jiff::tz::TimeZone::system()).strftime("%a, %b %-d at %-I:%M %p").to_string())
                .unwrap_or_default();
            self.send_notification(&Notification {
                title: format!("New booking: {event}"),
                body: if when.is_empty() { format!("{guest} booked a time.") } else { format!("{guest} · {when}") },
                action_id: "booking:".to_owned(),
            });
        }
        if changed || first {
            // Keep the list from growing without end: the ids Mailflare still lists are enough.
            let live: HashSet<&str> = list.iter().filter_map(|b| b.get("id").and_then(Value::as_str)).collect();
            let keep: Vec<&String> = seen.iter().filter(|id| live.contains(id.as_str())).collect();
            let _ = store.set_string_setting(SETTING_SEEN, &serde_json::to_string(&keep).unwrap_or_else(|_| "[]".into()));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::allowed;

    #[test]
    fn only_booking_paths() {
        assert!(allowed("/api/booking"));
        assert!(allowed("/api/booking/bookings"));
        assert!(allowed("/api/booking/bookings?id=res_1"));
        assert!(allowed("/api/booking/settings"));
        assert!(allowed("/api/booking/book_abc123"));
        assert!(!allowed("/api/bookingx"));
        assert!(!allowed("/api/booking/../auth/me"));
        assert!(!allowed("/api/booking/a/b"));
        assert!(!allowed("/api/drive/items"));
    }
}
