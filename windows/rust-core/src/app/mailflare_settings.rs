//! Post: Mailflare's own mailbox settings behind Post's Settings screens, for the Mailflare account.
//!
//! Mailflare's JMAP has no VacationResponse and its identities are read-only, but each Mailflare mailbox keeps an
//! automatic reply and a signature (`/api/mailboxes/{id}`). For the primary Mailflare account Post reads and saves those
//! through the signed-in Mailflare session (the one Drive uses), so Settings → Automatic replies and Identities &
//! signatures work as on any other server, and the Mailflare web app shows the same values.

use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE};
use serde_json::{Value, json};

use super::App;
use crate::{AppError, AppResult};

impl App {
    /// One call to Mailflare's own API with the signed-in session. Only the mailbox settings are reachable this way.
    pub(super) async fn mailflare_api(&self, method: &str, path: &str, body: Option<Value>) -> AppResult<Value> {
        if !path.starts_with("/api/mailboxes") || path.contains("..") || path.contains("://") {
            return Err(AppError::new(2086, "only Mailflare's mailbox settings can be reached this way"));
        }
        let (origin, _) = self.drive_target().ok_or_else(|| AppError::new(2083, "Sign in to Mailflare first."))?;
        let token = self
            .drive_token_for_dav()
            .await
            .ok_or_else(|| AppError::new(2084, "Post's Mailflare session has ended: open Drive in Post once to sign in again."))?;
        let m = reqwest::Method::from_bytes(method.as_bytes()).map_err(|_| AppError::new(2086, "unknown method"))?;
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(30))
            .build()
            .map_err(|e| AppError::new(2082, format!("http client: {e}")))?;
        let mut req = client
            .request(m, format!("{origin}{path}"))
            .header(AUTHORIZATION, format!("Bearer {token}"))
            .header(ACCEPT, "application/json");
        if let Some(b) = body {
            req = req.header(CONTENT_TYPE, "application/json").body(b.to_string());
        }
        let resp = req
            .send()
            .await
            .map_err(|_| AppError::new(2082, "Couldn't reach Mailflare."))?;
        let status = resp.status();
        let value: Value = resp.json().await.unwrap_or(Value::Null);
        if !status.is_success() {
            let msg = value
                .get("error")
                .map(|e| e.as_str().map(str::to_owned).unwrap_or_else(|| e.to_string()))
                .unwrap_or_else(|| format!("Mailflare answered {status}"));
            return Err(AppError::new(2085, msg));
        }
        Ok(value)
    }

    /// The Mailflare mailbox behind an account: the personal one with the sign-in address, else the first personal one.
    async fn mailflare_mailbox(&self) -> AppResult<Value> {
        let username = self.drive_target().map(|(_, u)| u.to_ascii_lowercase()).unwrap_or_default();
        let list = self.mailflare_api("GET", "/api/mailboxes?view=selection", None).await?;
        let boxes = list.get("mailboxes").and_then(Value::as_array).cloned().unwrap_or_default();
        let personal = |m: &&Value| m.get("type").and_then(Value::as_str).is_none_or(|t| t == "personal");
        boxes
            .iter()
            .filter(personal)
            .find(|m| m.get("address").and_then(Value::as_str).is_some_and(|a| a.eq_ignore_ascii_case(&username)))
            .or_else(|| boxes.iter().find(personal))
            .cloned()
            .ok_or_else(|| AppError::new(2087, "No Mailflare mailbox found for this account."))
    }

    fn mailbox_id(m: &Value) -> AppResult<String> {
        m.get("id")
            .and_then(Value::as_str)
            .map(str::to_owned)
            .ok_or_else(|| AppError::new(2087, "No Mailflare mailbox found for this account."))
    }

    /// Settings → Automatic replies, for the Mailflare account: the mailbox's auto-reply, in Post's shape.
    pub(super) async fn mailflare_get_vacation(&self) -> AppResult<Value> {
        let m = self.mailflare_mailbox().await?;
        let s = |k: &str| m.get(k).and_then(Value::as_str).unwrap_or_default().to_owned();
        Ok(json!({
            "enabled": m.get("autoReplyEnabled").and_then(Value::as_bool).unwrap_or(false),
            "fromDate": iso_utc(&s("autoReplyStartAt")),
            "toDate": iso_utc(&s("autoReplyEndAt")),
            "subject": s("autoReplySubject"),
            "textBody": s("autoReplyBody"),
            "htmlBody": "",
        }))
    }

    pub(super) async fn mailflare_save_vacation(&self, v: &Value) -> AppResult<()> {
        let id = Self::mailbox_id(&self.mailflare_mailbox().await?)?;
        let text = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or_default().trim().to_owned();
        let date = |k: &str| {
            let d = text(k);
            if d.is_empty() { Value::Null } else { Value::String(d) }
        };
        let subject = text("subject");
        let body = json!({
            "autoReplyEnabled": v.get("enabled").and_then(Value::as_bool).unwrap_or(false),
            "autoReplySubject": if subject.is_empty() { "Out of office".to_owned() } else { subject },
            "autoReplyBody": v.get("textBody").and_then(Value::as_str).unwrap_or_default(),
            "autoReplyStartAt": date("fromDate"),
            "autoReplyEndAt": date("toDate"),
        });
        self.mailflare_api("PATCH", &format!("/api/mailboxes/{id}"), Some(body)).await?;
        Ok(())
    }

    /// The signature of the Mailflare mailbox an identity belongs to (Mailflare's identity ids are `<mailbox>~<address>`),
    /// as (text, html). An HTML signature is kept as markup there, a plain one as text.
    pub(super) async fn mailflare_signatures(&self) -> AppResult<Vec<(String, String, String)>> {
        let list = self.mailflare_api("GET", "/api/mailboxes?view=selection", None).await?;
        Ok(list
            .get("mailboxes")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|m| {
                let id = m.get("id")?.as_str()?.to_owned();
                let sig = m.get("signature").and_then(Value::as_str).unwrap_or_default().to_owned();
                let (text, html) = if sig.contains('<') { (crate::htmltext::convert(&sig), sig) } else { (sig, String::new()) };
                Some((id, text, html))
            })
            .collect())
    }

    pub(super) async fn mailflare_update_signature(&self, identity_id: &str, text: &str, html: &str) -> AppResult<()> {
        let mailbox = identity_id
            .split_once('~')
            .map(|(m, _)| m)
            .filter(|m| !m.is_empty() && m.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'))
            .ok_or_else(|| AppError::new(2087, "This identity isn't a Mailflare mailbox."))?;
        let signature = if html.trim().is_empty() { text.to_owned() } else { html.to_owned() };
        let body = json!({ "signature": if signature.trim().is_empty() { Value::Null } else { Value::String(signature) } });
        self.mailflare_api("PATCH", &format!("/api/mailboxes/{mailbox}"), Some(body)).await?;
        Ok(())
    }
}

/// Mailflare sends dates as ISO strings with milliseconds; Post's form takes `YYYY-MM-DDTHH:MM:SSZ`.
fn iso_utc(raw: &str) -> String {
    if raw.is_empty() {
        return String::new();
    }
    raw.parse::<jiff::Timestamp>()
        .map(|t| t.strftime("%Y-%m-%dT%H:%M:%SZ").to_string())
        .unwrap_or_else(|_| raw.to_owned())
}

#[cfg(test)]
mod tests {
    #[test]
    fn dates() {
        assert_eq!(super::iso_utc("2026-12-24T18:00:00.000Z"), "2026-12-24T18:00:00Z");
        assert_eq!(super::iso_utc(""), "");
    }
}
