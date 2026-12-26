//! Post: Package Tracking (the Worker's app at mail.williamsfyi.com/packages), natively. The Packages screen and the
//! home page's card read and change the same packages as the web app, through the Worker's API with Post's Mailflare
//! session (`/packages/api/…`, Bearer). A small loop here also tells you, with a Windows notification, when a package
//! goes out for delivery, is delivered or is delayed (clicking it opens Packages).

use std::{
    collections::HashMap,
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

pub(super) const ASYNC_METHODS: &[&str] = &["PackagesCall"];
const OPS: &[&str] = &["list", "scan", "add", "update", "delete", "match"];
/// Each package's status last seen on this PC (so a change is announced once, also across restarts).
const SETTING_SEEN: &str = "post.packagesSeen";
const WATCH_EVERY: Duration = Duration::from_secs(180);
static WATCHING: AtomicBool = AtomicBool::new(false);
/// The newest whole list (from the screen or the 3-minute check), for the calendar's package days.
static LAST: std::sync::Mutex<Vec<Value>> = std::sync::Mutex::new(Vec::new());

/// The packages last seen, for the calendar (empty until the first check, or when signed out of Mailflare).
pub(crate) fn last_packages() -> Vec<Value> {
    LAST.lock().map(|l| l.clone()).unwrap_or_default()
}

pub(super) async fn dispatch(app: &Arc<App>, method: &str, args: &Args) -> Option<AppResult<Value>> {
    if !ASYNC_METHODS.contains(&method) {
        return None;
    }
    let s = |i: usize| args.get::<Option<String>>(i).map(Option::unwrap_or_default);
    Some(
        async {
            let op = s(0)?;
            if !OPS.contains(&op.as_str()) {
                return Err(AppError::bad_arguments(method));
            }
            let body = s(1)?;
            let v = app.packages_call(&op, if body.is_empty() { None } else { Some(body) }).await?;
            // What the screen just saw counts as seen: no notification for a change you're looking at. (`match`
            // answers with only an email's packages, so it isn't the whole list.)
            if op != "match" {
                app.packages_announce(&v, false);
            }
            app.packages_watch();
            Ok(v)
        }
        .await,
    )
}

impl App {
    async fn packages_call(&self, op: &str, body: Option<String>) -> AppResult<Value> {
        let (origin, _) = self.drive_target().ok_or_else(|| AppError::new(2310, "Sign in to Mailflare first."))?;
        let token = self
            .drive_token_for_dav()
            .await
            .ok_or_else(|| AppError::new(2311, "Sign in to Mailflare in Post (Drive or Tasks & Notes) to see your packages."))?;
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(if op == "scan" || op == "list" { 120 } else { 30 }))
            .build()
            .map_err(|e| AppError::new(2312, format!("couldn't start a connection: {e}")))?;
        let url = format!("{origin}/packages/api/{op}");
        let mut req = match &body {
            Some(b) => client.post(url).header(CONTENT_TYPE, "application/json").body(b.clone()),
            None if op == "list" => client.get(url),
            None => client.post(url).header(CONTENT_TYPE, "application/json").body("{}"),
        };
        // X-Post-Client: while Post looks, it notifies you itself, so the Worker's Chrome/ntfy alerts step aside.
        req = req.header(AUTHORIZATION, format!("Bearer {token}")).header(ACCEPT, "application/json").header("X-Post-Client", "windows");
        let resp = req.send().await.map_err(|_| AppError::new(2312, "Couldn't reach Package Tracking."))?;
        let status = resp.status().as_u16();
        let v: Value = resp.json().await.unwrap_or(Value::Null);
        if status == 401 {
            return Err(AppError::new(2311, "Sign in to Mailflare in Post (Drive or Tasks & Notes) to see your packages."));
        }
        if !(200..300).contains(&status) {
            let msg = v.get("error").and_then(Value::as_str).map(str::to_owned).unwrap_or_else(|| format!("Package Tracking answered {status}."));
            return Err(AppError::new(2313, msg));
        }
        Ok(v)
    }
}

/// The notification a status change calls for (title, body), or None.
fn alert(status: &str, title: &str, carrier: &str) -> Option<(String, String)> {
    let with = |s: &str| if carrier.is_empty() { s.to_owned() } else { format!("{s} · {carrier}") };
    match status {
        "out_for_delivery" => Some(("Out for delivery".into(), with(&format!("{title} · arriving today")))),
        "delivered" => Some(("Delivered".into(), with(&format!("{title} was delivered")))),
        "exception" => Some(("Package delayed".into(), with(&format!("{title} is delayed")))),
        _ => None,
    }
}

impl App {
    /// Starts watching packages once (signed in to Mailflare).
    pub(super) fn packages_watch(&self) {
        if self.drive_target().is_none() || WATCHING.swap(true, Ordering::AcqRel) {
            return;
        }
        let (Ok(rt), Some(app)) = (tokio::runtime::Handle::try_current(), self.arc()) else {
            WATCHING.store(false, Ordering::Release);
            return;
        };
        rt.spawn(async move {
            loop {
                if let Ok(v) = app.packages_call("list", None).await {
                    app.packages_announce(&v, true);
                }
                tokio::time::sleep(WATCH_EVERY).await;
            }
        });
    }

    /// Compares the packages with what this PC saw last; with `tell`, shows a notification for each that changed to
    /// out for delivery, delivered or delayed. The first look ever only remembers.
    fn packages_announce(&self, v: &Value, tell: bool) {
        let Some(list) = v.get("packages").and_then(Value::as_array) else { return };
        if let Ok(mut last) = LAST.lock() {
            *last = list.clone();
        }
        let Ok(store) = self.store() else { return };
        let raw = store.string_setting(SETTING_SEEN).ok();
        let first = raw.as_deref().is_none_or(str::is_empty);
        let mut seen: HashMap<String, String> = raw.and_then(|r| serde_json::from_str(&r).ok()).unwrap_or_default();
        let mut now: HashMap<String, String> = HashMap::new();
        let mut changed = false;
        for p in list {
            let id = p.get("id").and_then(Value::as_str).unwrap_or_default();
            let status = p.get("status").and_then(Value::as_str).unwrap_or_default();
            if id.is_empty() || status.is_empty() {
                continue;
            }
            now.insert(id.to_owned(), status.to_owned());
            let before = seen.remove(id);
            changed |= before.as_deref() != Some(status);
            if !tell || first || before.as_deref() == Some(status) || p.get("archived").and_then(Value::as_bool) == Some(true) {
                continue;
            }
            let title = p.get("title").and_then(Value::as_str).filter(|t| !t.is_empty()).unwrap_or("Your package");
            let carrier = p.get("carrierName").and_then(Value::as_str).unwrap_or_default();
            if let Some((title, body)) = alert(status, title, carrier) {
                self.send_notification(&Notification { title, body, action_id: "packages:".to_owned() });
            }
        }
        // Anything left in `seen` is gone from the list (deleted, or cleared after a month).
        if first || changed || !seen.is_empty() {
            let _ = store.set_string_setting(SETTING_SEEN, &serde_json::to_string(&now).unwrap_or_else(|_| "{}".into()));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::alert;

    #[test]
    fn package_alerts() {
        assert_eq!(alert("out_for_delivery", "Headphones", "UPS").unwrap().1, "Headphones · arriving today · UPS");
        assert_eq!(alert("delivered", "Book", "").unwrap().0, "Delivered");
        assert!(alert("in_transit", "Book", "USPS").is_none());
    }
}

