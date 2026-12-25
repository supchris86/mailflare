//! Post: Package Tracking (the Worker's app at mail.williamsfyi.com/packages), natively. The Packages screen and the
//! home page's card read and change the same packages as the web app, through the Worker's API with Post's Mailflare
//! session (`/packages/api/…`, Bearer).

use std::{sync::Arc, time::Duration};

use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE};
use serde_json::Value;

use super::{App, Args};
use crate::{AppError, AppResult};

pub(super) const ASYNC_METHODS: &[&str] = &["PackagesCall"];
const OPS: &[&str] = &["list", "scan", "add", "update", "delete"];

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
            app.packages_call(&op, if body.is_empty() { None } else { Some(body) }).await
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
        req = req.header(AUTHORIZATION, format!("Bearer {token}")).header(ACCEPT, "application/json");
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
