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
        if !(path.starts_with("/api/mailboxes") || path.starts_with("/api/routing-rules") || path.starts_with("/api/templates") || path.starts_with("/api/folders")) || path.contains("..") || path.contains("://") {
            return Err(AppError::new(2086, "only Mailflare's mailbox settings and rules can be reached this way"));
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
    pub(super) async fn mailflare_mailbox(&self) -> AppResult<Value> {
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

    pub(super) fn mailbox_id(m: &Value) -> AppResult<String> {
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

/// Rules: Post's filter editor ↔ Mailflare's inbox rules (`/api/routing-rules`, scope `mailbox`). A Mailflare rule is one
/// condition (sender, subject or body; contains or is) and one action (into a folder, Inbox, Junk, Trash, or forward);
/// Post's rules that fit that shape are saved as such, others are refused with a reason. Mailflare rules Post can't show
/// (on the mail type) are left as they are.
impl App {
    /// The account's folders as Post's filter editor names them ("Parent/Child"), by JMAP mailbox id.
    async fn folder_paths(self: &std::sync::Arc<Self>, account: &str) -> AppResult<Vec<(String, String, String)>> {
        let acc = account.to_owned();
        let list = self.blocking(move |a| Ok(a.store()?.mailboxes(&acc)?)).await?;
        let by_id: std::collections::HashMap<&str, &crate::store::Mailbox> = list.iter().map(|m| (m.id.as_str(), m)).collect();
        Ok(list
            .iter()
            .map(|m| {
                let mut parts = vec![m.name.clone()];
                let mut cur = m;
                for _ in 0..16 {
                    match by_id.get(cur.parent_id.as_str()) {
                        Some(p) if !cur.parent_id.is_empty() => {
                            parts.insert(0, p.name.clone());
                            cur = p;
                        }
                        _ => break,
                    }
                }
                (m.id.clone(), parts.join("/"), m.role.clone())
            })
            .collect())
    }

    pub(super) async fn mailflare_get_filters(self: &std::sync::Arc<Self>, account: &str) -> AppResult<Value> {
        let mailbox = Self::mailbox_id(&self.mailflare_mailbox().await?)?;
        let paths = self.folder_paths(account).await?;
        let list = self.mailflare_api("GET", &format!("/api/routing-rules?mailboxId={mailbox}"), None).await?;
        let mut rules: Vec<Value> = list
            .get("rules")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|r| rule_to_post(r, &paths))
            .collect();
        rules.sort_by_key(|r| std::cmp::Reverse(r.get("_priority").and_then(Value::as_i64).unwrap_or(0)));
        for r in &mut rules {
            if let Some(o) = r.as_object_mut() {
                o.remove("_priority");
            }
        }
        Ok(json!({ "managed": true, "rules": rules, "script": "" }))
    }

    pub(super) async fn mailflare_save_filters(self: &std::sync::Arc<Self>, account: &str, rules: &[crate::sieve::Rule]) -> AppResult<()> {
        let mailbox = Self::mailbox_id(&self.mailflare_mailbox().await?)?;
        let paths = self.folder_paths(account).await?;
        // Everything is checked before anything changes.
        let wanted: Vec<(String, Value)> = rules
            .iter()
            .filter(|r| r.enabled)
            .enumerate()
            .map(|(i, r)| {
                let priority = i64::try_from(rules.len() - i).unwrap_or(0);
                post_to_rule(r, &paths, &mailbox, priority).map(|body| (r.id.clone(), body))
            })
            .collect::<AppResult<_>>()?;
        let list = self.mailflare_api("GET", &format!("/api/routing-rules?mailboxId={mailbox}"), None).await?;
        let existing: Vec<Value> = list.get("rules").and_then(Value::as_array).cloned().unwrap_or_default();
        // Rules Post shows (and can therefore have changed or removed); unchanged ones stay as they are.
        for old in existing.iter().filter(|r| rule_to_post(r, &paths).is_some()) {
            let id = old.get("id").and_then(Value::as_str).unwrap_or_default();
            let same = wanted.iter().any(|(wid, body)| wid == id && same_rule(old, body));
            if !same && !id.is_empty() {
                self.mailflare_api("DELETE", &format!("/api/routing-rules/{id}"), None).await?;
            }
        }
        for (wid, body) in &wanted {
            let kept = existing.iter().any(|old| old.get("id").and_then(Value::as_str) == Some(wid.as_str()) && same_rule(old, body));
            if kept {
                continue;
            }
            match self.mailflare_api("POST", "/api/routing-rules", Some(body.clone())).await {
                Ok(_) => {}
                Err(err) if err.to_string().contains("verification") => {
                    return Err(AppError::new(2188, "Mailflare asks you to confirm a new forward to an outside address: add that rule in the Mailflare web app (Settings → Rules)."));
                }
                Err(err) => return Err(err),
            }
        }
        Ok(())
    }
}

/// A Mailflare inbox rule as a Post rule, or `None` when Post's editor can't show it.
fn rule_to_post(r: &Value, paths: &[(String, String, String)]) -> Option<Value> {
    let s = |k: &str| r.get(k).and_then(Value::as_str).unwrap_or_default();
    let field = match s("matchField") {
        "email" => "from",
        "title" => "subject",
        "content" => "body",
        _ => return None,
    };
    let comparator = if s("matchOperator") == "exact" { "is" } else { "contains" };
    let by_role = |role: &str| paths.iter().find(|(_, _, r)| r == role).map(|(_, p, _)| p.clone());
    let action = match s("action") {
        "forward" => json!({ "type": "forward", "value": s("forwardTo") }),
        "spam" => json!({ "type": "move", "value": by_role("junk")? }),
        "trash" => json!({ "type": "move", "value": by_role("trash")? }),
        "store" => {
            let folder = s("folderId");
            let path = if folder.is_empty() {
                by_role("inbox")?
            } else {
                paths.iter().find(|(id, _, _)| id.ends_with(&format!("~f~{folder}"))).map(|(_, p, _)| p.clone())?
            };
            json!({ "type": "move", "value": path })
        }
        _ => return None,
    };
    let label = match field {
        "from" => "Sender",
        "subject" => "Subject",
        _ => "Body",
    };
    Some(json!({
        "id": s("id"),
        "name": format!("{label} {} {}", if comparator == "is" { "is" } else { "contains" }, s("matchValue")),
        "enabled": true,
        "matchType": "all",
        "conditions": [{ "field": field, "comparator": comparator, "value": s("matchValue") }],
        "actions": [action],
        "stopProcessing": true,
        "_priority": r.get("priority").and_then(Value::as_i64).unwrap_or(0),
    }))
}

/// A Post rule as the body of a new Mailflare inbox rule, or why it can't be one.
fn post_to_rule(r: &crate::sieve::Rule, paths: &[(String, String, String)], mailbox: &str, priority: i64) -> AppResult<Value> {
    let name = if r.name.trim().is_empty() { "A rule".to_owned() } else { format!("\"{}\"", r.name.trim()) };
    let refuse = |why: &str| AppError::new(2187, format!("{name} can't be a Mailflare rule: {why}"));
    let [cond] = r.conditions.as_slice() else {
        return Err(refuse("Mailflare's rules check one thing (sender, subject or body)."));
    };
    let [action] = r.actions.iter().filter(|a| a.kind != "stop").collect::<Vec<_>>()[..] else {
        return Err(refuse("Mailflare's rules do one thing (move, delete or forward)."));
    };
    let field = match cond.field.as_str() {
        "from" => "email",
        "subject" => "title",
        "body" => "content",
        _ => return Err(refuse("Mailflare's rules can check the sender, the subject or the body.")),
    };
    let operator = match cond.comparator.as_str() {
        "contains" => "contains",
        "is" => "exact",
        _ => return Err(refuse("Mailflare's rules match with \"contains\" or \"is\".")),
    };
    let values = cond.value.values();
    let [value] = values else {
        return Err(refuse("Mailflare's rules match one value."));
    };
    let mut body = json!({
        "mailboxId": mailbox,
        "matchField": field,
        "matchOperator": operator,
        "matchValue": value.trim(),
        "priority": priority,
    });
    match action.kind.as_str() {
        "move" => {
            let (id, _, role) = paths
                .iter()
                .find(|(_, p, _)| p == &action.value)
                .ok_or_else(|| refuse("its folder no longer exists."))?;
            match role.as_str() {
                "junk" => body["action"] = json!("spam"),
                "trash" => body["action"] = json!("trash"),
                "inbox" => body["action"] = json!("store"),
                _ => {
                    let folder = id.split_once("~f~").map(|(_, f)| f).ok_or_else(|| refuse("Mailflare's rules can move mail into Inbox, Junk, Trash or your own folders."))?;
                    body["action"] = json!("store");
                    body["folderId"] = json!(folder);
                }
            }
        }
        "discard" => body["action"] = json!("trash"),
        "forward" => {
            body["action"] = json!("forward");
            body["forwardTo"] = json!(action.value.trim());
            body["keepCopy"] = json!(true);
        }
        _ => return Err(refuse("Mailflare's rules can move, delete or forward mail.")),
    }
    Ok(body)
}

/// Whether an existing Mailflare rule already is what a body would create (so it needn't be redone).
fn same_rule(old: &Value, body: &Value) -> bool {
    let s = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).unwrap_or_default().to_owned();
    ["matchField", "matchOperator", "matchValue", "action", "folderId", "forwardTo"].iter().all(|k| s(old, k) == s(body, k))
        && old.get("priority").and_then(Value::as_i64) == body.get("priority").and_then(Value::as_i64)
}

/// Templates: Post's templates (synced between Post installs through Drive) and the Mailflare web app's template list
/// kept the same. Mailflare's templates are a title and a body, made and deleted but never edited, so a changed template
/// is replaced there; a template's subject line stays in Post. Which Post template is which Mailflare one, and what it
/// looked like when last matched, is kept in `mailflare-templates.json` in Post's data folder.
#[derive(Default, serde::Serialize, serde::Deserialize)]
struct TemplateLinks {
    /// Post template id → (Mailflare template id, fingerprint of name and body when last matched).
    links: std::collections::BTreeMap<String, (String, String)>,
}

static TEMPLATE_SYNC: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn template_links_path() -> AppResult<std::path::PathBuf> {
    Ok(crate::paths::data_dir()?.join("mailflare-templates.json"))
}

fn fingerprint(name: &str, body: &str) -> String {
    use sha2::{Digest as _, Sha256};
    Sha256::digest(format!("{name}\u{1}{body}").as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

impl App {
    /// After a template is saved or deleted in Post: sync with Mailflare in the background (if there is a runtime and a
    /// Mailflare account; the 5-minute sync catches up otherwise).
    pub(super) fn mailflare_templates_soon(&self) {
        let (Ok(rt), Some(app)) = (tokio::runtime::Handle::try_current(), self.arc()) else { return };
        if app.drive_target().is_none() {
            return;
        }
        rt.spawn(async move {
            if let Err(err) = app.mailflare_sync_templates().await {
                tracing::warn!(error = %err, "mailflare templates");
            }
        });
    }

    pub(super) async fn mailflare_sync_templates(self: &std::sync::Arc<Self>) -> AppResult<()> {
        let _one = TEMPLATE_SYNC.lock().await;
        let remote = self.mailflare_api("GET", "/api/templates", None).await?;
        let remote: Vec<Value> = remote.get("templates").and_then(Value::as_array).cloned().unwrap_or_default();
        let remote_ids: std::collections::HashSet<String> =
            remote.iter().filter_map(|t| t.get("id").and_then(Value::as_str).map(str::to_owned)).collect();
        let local = self.blocking(|a| Ok(a.store()?.templates()?)).await?;
        let path = template_links_path()?;
        let mut links: TemplateLinks = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        let mut changed = false;

        // Templates deleted in Post: delete them on Mailflare.
        let local_ids: std::collections::HashSet<&str> = local.iter().map(|t| t.id.as_str()).collect();
        let gone: Vec<String> = links.links.keys().filter(|k| !local_ids.contains(k.as_str())).cloned().collect();
        for pid in gone {
            if let Some((mid, _)) = links.links.remove(&pid) {
                if remote_ids.contains(&mid) {
                    let _ = self.mailflare_api("DELETE", &format!("/api/templates/{mid}"), None).await;
                }
                changed = true;
            }
        }

        for t in &local {
            let fp = fingerprint(&t.name, &t.body);
            match links.links.get(&t.id).cloned() {
                // Deleted in the web app: delete it in Post too.
                Some((mid, _)) if !remote_ids.contains(&mid) => {
                    let (a, id) = (std::sync::Arc::clone(self), t.id.clone());
                    links.links.remove(&t.id);
                    changed = true;
                    self.blocking(move |_| super::templates::delete(&a, &id)).await?;
                }
                Some((_, old)) if old == fp => {}
                // New in Post, or changed since: (re)create it on Mailflare.
                link => {
                    let (html, text) = if t.is_html { (t.body.clone(), String::new()) } else { (String::new(), t.body.clone()) };
                    if t.body.trim().is_empty() {
                        continue;
                    }
                    let made = self
                        .mailflare_api("POST", "/api/templates", Some(json!({ "title": t.name, "html": html, "text": text })))
                        .await?;
                    let Some(mid) = made.pointer("/template/id").and_then(Value::as_str).map(str::to_owned) else { continue };
                    if let Some((old_mid, _)) = link
                        && remote_ids.contains(&old_mid)
                    {
                        let _ = self.mailflare_api("DELETE", &format!("/api/templates/{old_mid}"), None).await;
                    }
                    links.links.insert(t.id.clone(), (mid, fp));
                    changed = true;
                }
            }
        }

        // New in the web app: add them to Post.
        let linked: std::collections::HashSet<String> = links.links.values().map(|(m, _)| m.clone()).collect();
        for r in remote.iter().filter(|r| r.get("id").and_then(Value::as_str).is_some_and(|id| !linked.contains(id))) {
            let s = |k: &str| r.get(k).and_then(Value::as_str).unwrap_or_default().to_owned();
            let (html, text) = (s("htmlBody"), s("textBody"));
            let is_html = !html.trim().is_empty();
            let body = if is_html { html } else { text };
            let name = if s("subject").trim().is_empty() { "Template".to_owned() } else { s("subject") };
            let fp = fingerprint(&name, &body);
            let t = crate::store::Template { name, body, is_html, ..Default::default() };
            let a = std::sync::Arc::clone(self);
            let pid = self.blocking(move |_| super::templates::save(&a, t)).await?;
            links.links.insert(pid, (s("id"), fp));
            changed = true;
        }

        if changed {
            let _ = std::fs::write(&path, serde_json::to_vec(&links).unwrap_or_default());
            self.emit("templates:changed", vec![]);
        }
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
    use serde_json::json;

    fn paths() -> Vec<(String, String, String)> {
        vec![
            ("mbx1".into(), "Chris <c@x>".into(), String::new()),
            ("mbx1~inbox".into(), "Chris <c@x>/Inbox".into(), "inbox".into()),
            ("mbx1~junk".into(), "Chris <c@x>/Junk".into(), "junk".into()),
            ("mbx1~trash".into(), "Chris <c@x>/Trash".into(), "trash".into()),
            ("mbx1~f~fld9".into(), "Chris <c@x>/Receipts".into(), String::new()),
        ]
    }

    #[test]
    fn rules_both_ways() {
        let mf = json!({"id":"rule1","matchField":"email","matchOperator":"contains","matchValue":"ebay.com","action":"store","folderId":"fld9","priority":3});
        let post = super::rule_to_post(&mf, &paths()).unwrap();
        assert_eq!(post["actions"][0]["value"], "Chris <c@x>/Receipts");
        let rule: crate::sieve::Rule = serde_json::from_value(post).unwrap();
        let body = super::post_to_rule(&rule, &paths(), "mbx1", 3).unwrap();
        assert!(super::same_rule(&mf, &body), "{body}");
        // Junk by role; unknown fields are left alone (None).
        let spam = json!({"id":"r2","matchField":"title","matchOperator":"exact","matchValue":"WIN","action":"spam","priority":1});
        assert_eq!(super::rule_to_post(&spam, &paths()).unwrap()["actions"][0]["value"], "Chris <c@x>/Junk");
        assert!(super::rule_to_post(&json!({"matchField":"mail_type","action":"store"}), &paths()).is_none());
    }

    #[test]
    fn refuses_what_mailflare_cannot_do() {
        let rule: crate::sieve::Rule = serde_json::from_value(json!({
            "name": "Star boss", "enabled": true, "matchType": "all",
            "conditions": [{"field": "from", "comparator": "contains", "value": "boss"}],
            "actions": [{"type": "star"}]
        }))
        .unwrap();
        let err = super::post_to_rule(&rule, &paths(), "mbx1", 1).unwrap_err().to_string();
        assert!(err.contains("move, delete or forward"), "{err}");
    }

    #[test]
    fn dates() {
        assert_eq!(super::iso_utc("2026-12-24T18:00:00.000Z"), "2026-12-24T18:00:00Z");
        assert_eq!(super::iso_utc(""), "");
    }
}
