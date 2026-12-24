//! Post: calendars over CalDAV, for servers whose JMAP has no calendars (Mailflare).
//!
//! Mailflare gives each user one calendar collection, `/dav/calendars/<user>/default/`. Its events come back as
//! iCalendar; `calcard` turns them into JSCalendar, the same objects a JMAP server would send, so they go into the
//! cache unchanged and every screen, reminder and search above works as with JMAP. Writes go the other way:
//! the (patched) JSCalendar object becomes iCalendar and is PUT; deleting is a DELETE.
//!
//! The collection is small (a personal calendar), so every sync reads it whole.

use std::sync::Mutex;

use calcard::{icalendar::ICalendar, jscalendar::JSCalendar};
use quick_xml::{Reader, events::Event as Xml};
use serde_json::{Map, Value, json};

/// The id Mailflare's single calendar has (its collection name).
pub const DAV_CALENDAR_ID: &str = "default";

/// JMAP-only properties a CalendarEvent carries that aren't part of the JSCalendar object itself.
const JMAP_ONLY: &[&str] = &[
    "id", "calendarIds", "isDraft", "isOrigin", "mayInviteSelf", "mayInviteOthers", "hideAttendees",
    "utcStart", "utcEnd", "blobId", "baseEventId", "useDefaultAlerts",
];

/// A signed-in CalDAV account (credentials from an app password with the `dav` scope).
pub struct Dav {
    /// The local account id whose calendars this serves.
    pub account: String,
    origin: String,
    username: String,
    key: String,
    principal: Mutex<Option<String>>,
    http: reqwest::Client,
}

#[derive(Debug)]
pub struct DavError(pub String);

impl std::fmt::Display for DavError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

type DavResult<T> = Result<T, DavError>;

fn err(s: impl Into<String>) -> DavError {
    DavError(s.into())
}

/// One calendar object from the server.
pub struct DavItem {
    pub name: String,
    pub etag: String,
    pub data: String,
}

impl Dav {
    pub fn new(account: &str, origin: &str, username: &str, key: &str) -> DavResult<Self> {
        let http = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(60))
            .build()
            .map_err(|e| err(e.to_string()))?;
        Ok(Self {
            account: account.to_owned(),
            origin: origin.trim_end_matches('/').to_owned(),
            username: username.to_owned(),
            key: key.to_owned(),
            principal: Mutex::new(None),
            http,
        })
    }

    fn request(&self, method: &str, url: &str) -> DavResult<reqwest::RequestBuilder> {
        let m = reqwest::Method::from_bytes(method.as_bytes()).map_err(|e| err(e.to_string()))?;
        Ok(self.http.request(m, url).basic_auth(&self.username, Some(&self.key)))
    }

    async fn send(&self, req: reqwest::RequestBuilder) -> DavResult<(u16, String)> {
        let resp = req.send().await.map_err(|_| err("couldn't reach the calendar server"))?;
        let status = resp.status().as_u16();
        let body = resp.text().await.unwrap_or_default();
        if status == 401 {
            return Err(err("calendar server refused the sign-in (401)"));
        }
        Ok((status, body))
    }

    /// `/dav/calendars/<user>/default/`, finding `<user>` once from the principal.
    async fn collection(&self) -> DavResult<String> {
        self.collection_in("calendars").await
    }

    /// `/dav/<area>/<user>/default/` (`calendars` or `addressbooks`).
    async fn collection_in(&self, area: &str) -> DavResult<String> {
        if let Some(p) = self.principal.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clone() {
            return Ok(format!("{}/dav/{area}/{p}/{DAV_CALENDAR_ID}/", self.origin));
        }
        let body = r#"<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>"#;
        let req = self
            .request("PROPFIND", &format!("{}/dav/", self.origin))?
            .header("Depth", "0")
            .header("Content-Type", "application/xml; charset=utf-8")
            .body(body);
        let (status, text) = self.send(req).await?;
        if status == 404 {
            return Err(err("this server has no calendars (CalDAV is turned off)"));
        }
        let id = text
            .split("/dav/principals/")
            .nth(1)
            .and_then(|rest| rest.split(['/', '<']).next())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| err(format!("couldn't find the calendar ({status})")))?
            .to_owned();
        *self.principal.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = Some(id.clone());
        Ok(format!("{}/dav/{area}/{id}/{DAV_CALENDAR_ID}/", self.origin))
    }

    /// The calendar's name and colour.
    pub async fn calendar(&self) -> DavResult<Value> {
        let url = self.collection().await?;
        let body = r#"<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:a="http://apple.com/ns/ical/"><d:prop><d:displayname/><a:calendar-color/></d:prop></d:propfind>"#;
        let req = self
            .request("PROPFIND", &url)?
            .header("Depth", "0")
            .header("Content-Type", "application/xml; charset=utf-8")
            .body(body);
        let (_, text) = self.send(req).await?;
        let name = xml_text(&text, "displayname").filter(|s| !s.trim().is_empty()).unwrap_or_else(|| "Calendar".to_owned());
        let color = xml_text(&text, "calendar-color").map(|c| c.chars().take(7).collect::<String>()).unwrap_or_default();
        Ok(json!({
            "id": DAV_CALENDAR_ID,
            "name": name,
            "color": color,
            "isDefault": true,
            "isVisible": true,
            "isSubscribed": true,
            "sortOrder": 0,
            "myRights": {
                "mayReadFreeBusy": true, "mayReadItems": true, "mayWriteAll": true, "mayWriteOwn": true,
                "mayUpdatePrivate": true, "mayRSVP": true, "mayAdmin": false, "mayDelete": false
            }
        }))
    }

    /// Every event in the calendar.
    pub async fn items(&self) -> DavResult<Vec<DavItem>> {
        let url = self.collection().await?;
        let body = r#"<?xml version="1.0"?><c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"/></c:filter></c:calendar-query>"#;
        let req = self
            .request("REPORT", &url)?
            .header("Depth", "1")
            .header("Content-Type", "application/xml; charset=utf-8")
            .body(body);
        let (status, text) = self.send(req).await?;
        if status != 207 {
            return Err(err(format!("calendar server answered {status}")));
        }
        Ok(parse_multistatus(&text, "calendar-data"))
    }

    /// The address book (Mailflare has one, `default`).
    pub async fn address_book(&self) -> DavResult<Value> {
        let url = self.collection_in("addressbooks").await?;
        let body = r#"<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:displayname/></d:prop></d:propfind>"#;
        let req = self
            .request("PROPFIND", &url)?
            .header("Depth", "0")
            .header("Content-Type", "application/xml; charset=utf-8")
            .body(body);
        let (status, text) = self.send(req).await?;
        if status != 207 {
            return Err(err(format!("contacts server answered {status}")));
        }
        let name = xml_text(&text, "displayname").filter(|s| !s.trim().is_empty()).unwrap_or_else(|| "Contacts".to_owned());
        Ok(json!({
            "id": DAV_CALENDAR_ID, "name": name, "isDefault": true, "isSubscribed": true, "sortOrder": 0,
            "myRights": { "mayRead": true, "mayWrite": true, "mayDelete": false, "mayShare": false }
        }))
    }

    /// Every contact in the address book.
    pub async fn cards(&self) -> DavResult<Vec<DavItem>> {
        let url = self.collection_in("addressbooks").await?;
        let body = r#"<?xml version="1.0"?><c:addressbook-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:carddav"><d:prop><d:getetag/><c:address-data/></d:prop></c:addressbook-query>"#;
        let req = self
            .request("REPORT", &url)?
            .header("Depth", "1")
            .header("Content-Type", "application/xml; charset=utf-8")
            .body(body);
        let (status, text) = self.send(req).await?;
        if status != 207 {
            return Err(err(format!("contacts server answered {status}")));
        }
        Ok(parse_multistatus(&text, "address-data"))
    }

    pub async fn put_card(&self, name: &str, vcf: &str, create: bool) -> DavResult<()> {
        let url = format!("{}{name}.vcf", self.collection_in("addressbooks").await?);
        let mut req = self.request("PUT", &url)?.header("Content-Type", "text/vcard; charset=utf-8");
        if create {
            req = req.header("If-None-Match", "*");
        }
        let (status, text) = self.send(req.body(vcf.to_owned())).await?;
        if !(200..300).contains(&status) {
            return Err(err(format!("couldn't save the contact ({status}): {}", text.trim())));
        }
        Ok(())
    }

    pub async fn delete_card(&self, name: &str) -> DavResult<()> {
        let url = format!("{}{name}.vcf", self.collection_in("addressbooks").await?);
        let (status, _) = self.send(self.request("DELETE", &url)?).await?;
        if !(200..300).contains(&status) && status != 404 {
            return Err(err(format!("couldn't delete the contact ({status})")));
        }
        Ok(())
    }

    pub async fn put(&self, name: &str, ics: &str, create: bool) -> DavResult<()> {
        let url = format!("{}{name}.ics", self.collection().await?);
        let mut req = self.request("PUT", &url)?.header("Content-Type", "text/calendar; charset=utf-8");
        if create {
            req = req.header("If-None-Match", "*");
        }
        let (status, text) = self.send(req.body(ics.to_owned())).await?;
        if !(200..300).contains(&status) {
            return Err(err(format!("couldn't save the event ({status}): {}", text.trim())));
        }
        Ok(())
    }

    pub async fn delete(&self, name: &str) -> DavResult<()> {
        let url = format!("{}{name}.ics", self.collection().await?);
        let (status, _) = self.send(self.request("DELETE", &url)?).await?;
        if !(200..300).contains(&status) && status != 404 {
            return Err(err(format!("couldn't delete the event ({status})")));
        }
        Ok(())
    }
}

/// The text of the first element with this local name.
fn xml_text(xml: &str, local: &str) -> Option<String> {
    let mut r = Reader::from_str(xml);
    let mut inside = false;
    let mut out = String::new();
    loop {
        match r.read_event() {
            Ok(Xml::Start(e)) if e.local_name().as_ref() == local => inside = true,
            Ok(Xml::End(e)) if inside && e.local_name().as_ref() == local => return Some(out),
            Ok(Xml::Text(t)) if inside => out.push_str(&t.into_inner()),
            Ok(Xml::GeneralRef(g)) if inside => out.push_str(&entity(&g.into_inner())),
            Ok(Xml::CData(t)) if inside => out.push_str(&t.into_inner()),
            Ok(Xml::Eof) | Err(_) => return None,
            _ => {}
        }
    }
}

fn entity(name: &str) -> String {
    match name {
        "lt" => "<".into(),
        "gt" => ">".into(),
        "amp" => "&".into(),
        "quot" => "\"".into(),
        "apos" => "'".into(),
        n if n.starts_with("#x") => u32::from_str_radix(&n[2..], 16).ok().and_then(char::from_u32).map(String::from).unwrap_or_default(),
        n if n.starts_with('#') => n[1..].parse::<u32>().ok().and_then(char::from_u32).map(String::from).unwrap_or_default(),
        _ => String::new(),
    }
}

/// `<response>` entries: the member name (last path segment, extension removed), etag and data.
pub fn parse_multistatus(xml: &str, data_name: &str) -> Vec<DavItem> {
    let mut r = Reader::from_str(xml);
    let mut items = Vec::new();
    let (mut href, mut etag, mut data) = (String::new(), String::new(), String::new());
    let mut field: Option<&str> = None;
    loop {
        match r.read_event() {
            Ok(Xml::Start(e)) => {
                let n = e.local_name();
                let n = n.as_ref();
                if n == "response" {
                    href.clear();
                    etag.clear();
                    data.clear();
                } else if n == "href" {
                    field = Some("href");
                } else if n == "getetag" {
                    field = Some("etag");
                } else if n == data_name {
                    field = Some("data");
                }
            }
            Ok(Xml::End(e)) => {
                let n = e.local_name();
                if n.as_ref() == "response" && !data.trim().is_empty() {
                    let last = href.trim_end_matches('/').rsplit('/').next().unwrap_or_default();
                    let last = percent_decode(last);
                    let name = last.rsplit_once('.').map_or(last.as_str(), |(a, _)| a).to_owned();
                    items.push(DavItem { name, etag: etag.trim_matches('"').to_owned(), data: data.clone() });
                } else if matches!(n.as_ref(), "href" | "getetag") || n.as_ref() == data_name {
                    field = None;
                }
            }
            Ok(Xml::Text(t)) => {
                if let Some(f) = field {
                    target(f, &mut href, &mut etag, &mut data).push_str(&t.into_inner());
                }
            }
            Ok(Xml::GeneralRef(g)) => {
                if let Some(f) = field {
                    target(f, &mut href, &mut etag, &mut data).push_str(&entity(&g.into_inner()));
                }
            }
            Ok(Xml::CData(t)) => {
                if let Some(f) = field {
                    target(f, &mut href, &mut etag, &mut data).push_str(&t.into_inner());
                }
            }
            Ok(Xml::Eof) | Err(_) => break,
            _ => {}
        }
    }
    items
}

fn target<'a>(f: &str, href: &'a mut String, etag: &'a mut String, data: &'a mut String) -> &'a mut String {
    match f {
        "href" => href,
        "etag" => etag,
        _ => data,
    }
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// iCalendar text → the JSCalendar Event a JMAP server would send (with `id` and `calendarIds`).
pub fn ics_to_event(name: &str, ics: &str) -> Option<Value> {
    let ical = ICalendar::parse(ics).ok()?;
    let js = ical.into_jscalendar::<String, String>().to_string_pretty();
    let v: Value = serde_json::from_str(&js).ok()?;
    let event = match v.get("@type").and_then(Value::as_str) {
        Some("Event") => v,
        _ => v
            .get("entries")
            .and_then(Value::as_array)?
            .iter()
            .find(|e| e.get("@type").and_then(Value::as_str) == Some("Event"))?
            .clone(),
    };
    let mut obj = event.as_object()?.clone();
    obj.insert("id".into(), Value::String(name.to_owned()));
    obj.insert("calendarIds".into(), json!({ DAV_CALENDAR_ID: true }));
    Some(Value::Object(obj))
}

/// vCard text → the JSContact Card a JMAP server would send (with `id` and `addressBookIds`).
pub fn vcf_to_card(name: &str, vcf: &str) -> Option<Value> {
    let converted = calcard::vcard::VCard::parse(vcf.trim_start_matches('\u{feff}').trim())
        .ok()
        .and_then(|card| serde_json::from_str::<Value>(&card.into_jscontact::<String, String>().to_string_pretty()).ok())
        .and_then(|v| v.as_object().cloned())
        .filter(|o| o.contains_key("name") || o.contains_key("emails") || o.contains_key("phones"));
    let mut obj = match converted {
        Some(o) => o,
        None => simple_vcard(vcf)?,
    };
    // vCard leftovers the converter keeps (shown as raw JSON otherwise).
    obj.retain(|k, _| !k.starts_with("vCard"));
    clean_notes(&mut obj);
    obj.insert("id".into(), Value::String(name.to_owned()));
    obj.insert("addressBookIds".into(), json!({ DAV_CALENDAR_ID: true }));
    Some(Value::Object(obj))
}

/// Post: old phones wrote their own data into a contact's notes (HTC Sense's `<HTCData>…</HTCData>` with Facebook
/// ids). It means nothing to a person, so it is left out of the notes shown; a note with nothing else goes entirely.
fn clean_notes(obj: &mut Map<String, Value>) {
    let Some(Value::Object(notes)) = obj.get_mut("notes") else { return };
    notes.retain(|_, note| {
        let Some(text) = note.get("note").and_then(Value::as_str) else { return true };
        let cleaned = strip_phone_junk(text);
        if cleaned.is_empty() {
            return false;
        }
        if cleaned != text {
            note["note"] = Value::String(cleaned);
        }
        true
    });
    if notes.is_empty() {
        obj.remove("notes");
    }
}

/// Removes every `<HTCData>…</HTCData>` block (any letter case) and trims what is left.
fn strip_phone_junk(text: &str) -> String {
    const OPEN: &str = "<htcdata>";
    const CLOSE: &str = "</htcdata>";
    let mut out = String::new();
    let mut rest = text;
    loop {
        let lower = rest.to_ascii_lowercase();
        let Some(start) = lower.find(OPEN) else {
            out.push_str(rest);
            break;
        };
        out.push_str(&rest[..start]);
        match lower[start..].find(CLOSE) {
            Some(end) => rest = &rest[start + end + CLOSE.len()..],
            None => break,
        }
    }
    out.trim().to_owned()
}

/// A plain reading of a vCard (name, emails, phones, addresses, birthday, organization, notes), for cards the full
/// converter can't take.
fn simple_vcard(vcf: &str) -> Option<Map<String, Value>> {
    // Unfold continuation lines first.
    let text = vcf.replace("\r\n ", "").replace("\r\n\t", "").replace("\n ", "").replace("\n\t", "");
    let unescape = |v: &str| v.replace("\\n", "\n").replace("\\N", "\n").replace("\\,", ",").replace("\\;", ";").replace("\\\\", "\\");
    let mut card = Map::new();
    card.insert("@type".into(), json!("Card"));
    card.insert("version".into(), json!("1.0"));
    let (mut emails, mut phones, mut addresses) = (Map::new(), Map::new(), Map::new());
    let mut saw_card = false;
    for line in text.lines() {
        let Some((head, value)) = line.split_once(':') else { continue };
        let mut parts = head.split(';');
        let prop = parts.next().unwrap_or_default().rsplit('.').next().unwrap_or_default().to_ascii_uppercase();
        let params = parts.map(|p| p.to_ascii_lowercase()).collect::<Vec<_>>().join(";");
        let context = if params.contains("work") { json!({ "work": true }) } else if params.contains("home") { json!({ "private": true }) } else { json!({}) };
        match prop.as_str() {
            "BEGIN" if value.eq_ignore_ascii_case("VCARD") => saw_card = true,
            "UID" => { card.insert("uid".into(), json!(value.trim())); }
            "FN" => {
                let n = card.entry("name").or_insert_with(|| json!({}));
                n["full"] = json!(unescape(value).trim());
            }
            "N" => {
                let f: Vec<String> = value.split(';').map(|x| unescape(x).trim().to_owned()).collect();
                let mut comps = Vec::new();
                if let Some(g) = f.get(1).filter(|x| !x.is_empty()) { comps.push(json!({ "kind": "given", "value": g })); }
                if let Some(s) = f.first().filter(|x| !x.is_empty()) { comps.push(json!({ "kind": "surname", "value": s })); }
                if !comps.is_empty() {
                    let n = card.entry("name").or_insert_with(|| json!({}));
                    n["components"] = Value::Array(comps);
                }
            }
            "EMAIL" if !value.trim().is_empty() => {
                emails.insert(format!("e{}", emails.len() + 1), json!({ "address": value.trim(), "contexts": context }));
            }
            "TEL" if !value.trim().is_empty() => {
                let mut feats = Map::new();
                if params.contains("cell") { feats.insert("mobile".into(), json!(true)); }
                phones.insert(format!("p{}", phones.len() + 1), json!({ "number": value.trim().trim_start_matches("tel:"), "contexts": context, "features": feats }));
            }
            "ADR" => {
                let f: Vec<String> = value.split(';').map(|x| unescape(x).trim().to_owned()).collect();
                let full = [f.get(2), f.get(3), f.get(4), f.get(5), f.get(6)].into_iter().flatten().filter(|x| !x.is_empty()).cloned().collect::<Vec<_>>().join(", ");
                if !full.is_empty() {
                    addresses.insert(format!("a{}", addresses.len() + 1), json!({ "full": full, "contexts": context }));
                }
            }
            "BDAY" => {
                let v = value.trim().replace('-', "");
                let (y, rest) = if v.len() >= 8 && !v.starts_with("--") { (v[..4].parse::<i64>().ok(), &v[4..]) } else { (None, v.trim_start_matches("--")) };
                if let (Some(m), Some(d)) = (rest.get(..2).and_then(|x| x.parse::<i64>().ok()), rest.get(2..4).and_then(|x| x.parse::<i64>().ok())) {
                    let mut date = json!({ "@type": "PartialDate", "month": m, "day": d });
                    if let Some(y) = y { date["year"] = json!(y); }
                    card.insert("anniversaries".into(), json!({ "b": { "kind": "birth", "date": date } }));
                }
            }
            "ORG" if !value.trim().is_empty() => {
                card.insert("organizations".into(), json!({ "o": { "name": unescape(value.split(';').next().unwrap_or_default()).trim() } }));
            }
            "NOTE" if !value.trim().is_empty() => {
                card.insert("notes".into(), json!({ "n": { "note": unescape(value) } }));
            }
            _ => {}
        }
    }
    if !saw_card {
        return None;
    }
    if !emails.is_empty() { card.insert("emails".into(), Value::Object(emails)); }
    if !phones.is_empty() { card.insert("phones".into(), Value::Object(phones)); }
    if !addresses.is_empty() { card.insert("addresses".into(), Value::Object(addresses)); }
    Some(card)
}

/// A JSContact Card (from the app: JMAP-shaped) → vCard text.
pub fn card_to_vcf(card: &Map<String, Value>) -> Option<String> {
    let mut obj = card.clone();
    for k in ["id", "addressBookIds", "blobId"] {
        obj.remove(k);
    }
    obj.insert("@type".into(), Value::String("Card".into()));
    obj.entry("version").or_insert_with(|| Value::String("1.0".into()));
    let text = Value::Object(obj).to_string();
    let js = calcard::jscontact::JSContact::<String, String>::parse(&text).ok()?;
    Some(js.into_vcard()?.to_string())
}

/// A JSCalendar Event (from the app: JMAP-shaped) → iCalendar text.
pub fn event_to_ics(event: &Map<String, Value>) -> Option<String> {
    let mut obj = event.clone();
    for k in JMAP_ONLY {
        obj.remove(*k);
    }
    obj.insert("@type".into(), Value::String("Event".into()));
    // calcard turns a Group into a whole VCALENDAR (with DTSTART and time zones); a bare Event loses them.
    let text = json!({ "@type": "Group", "entries": [Value::Object(obj)] }).to_string();
    let js = JSCalendar::<String, String>::parse(&text).ok()?;
    Some(js.into_icalendar()?.to_string())
}

/// Applies a JMAP PatchObject (`"a/b/c": value`, null removes) to an object.
pub fn apply_patch(base: &mut Map<String, Value>, patch: &Map<String, Value>) {
    for (path, value) in patch {
        let parts: Vec<String> = path.split('/').map(|p| p.replace("~1", "/").replace("~0", "~")).collect();
        set_path(base, &parts, value);
    }
}

fn set_path(obj: &mut Map<String, Value>, parts: &[String], value: &Value) {
    match parts {
        [] => {}
        [last] => {
            if value.is_null() {
                obj.remove(last);
            } else {
                obj.insert(last.clone(), value.clone());
            }
        }
        [first, rest @ ..] => {
            let next = obj.entry(first.clone()).or_insert_with(|| Value::Object(Map::new()));
            if !next.is_object() {
                *next = Value::Object(Map::new());
            }
            if let Some(m) = next.as_object_mut() {
                set_path(m, rest, value);
            }
        }
    }
}

/// A new member name: lowercase hex, which Mailflare's member-name check accepts.
pub fn new_name() -> String {
    use std::fmt::Write as _;
    let mut b = [0u8; 16];
    getrandom_fill(&mut b);
    let mut s = String::with_capacity(32);
    for x in b {
        let _ = write!(s, "{x:02x}");
    }
    s
}

fn getrandom_fill(buf: &mut [u8]) {
    use std::hash::{BuildHasher, Hasher};
    // No extra dependency: mix the time and the process's random hasher keys.
    let mut seed = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0) as u64;
    for chunk in buf.chunks_mut(8) {
        let mut h = std::collections::hash_map::RandomState::new().build_hasher();
        h.write_u64(seed);
        seed = h.finish();
        for (i, byte) in chunk.iter_mut().enumerate() {
            *byte = (seed >> (i * 8)) as u8;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip() {
        let ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:x\r\nBEGIN:VEVENT\r\nUID:abc\r\nDTSTAMP:20261201T000000Z\r\nDTSTART;TZID=America/Chicago:20261224T170000\r\nDTEND;TZID=America/Chicago:20261224T180000\r\nSUMMARY:Playing Dress Up\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        let ev = ics_to_event("abc", ics).expect("event");
        assert_eq!(ev["title"], "Playing Dress Up");
        assert_eq!(ev["calendarIds"]["default"], true);
        let row = crate::syncer::pim::event_row_from(&ev.to_string()).expect("row");
        assert!(row.start_at > 0);
        let back = event_to_ics(ev.as_object().unwrap()).expect("ics");
        assert!(back.contains("SUMMARY:Playing Dress Up"), "{back}");
    }

    #[test]
    fn multistatus() {
        let xml = r#"<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:response><d:href>/dav/calendars/u1/default/ab%2Dc.ics</d:href><d:propstat><d:prop><d:getetag>"e1"</d:getetag><c:calendar-data>BEGIN:VCALENDAR&#13;
SUMMARY:A &amp; B
END:VCALENDAR</c:calendar-data></d:prop></d:propstat></d:response></d:multistatus>"#;
        let items = parse_multistatus(xml, "calendar-data");
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].name, "ab-c");
        assert_eq!(items[0].etag, "e1");
        assert!(items[0].data.contains("A & B"));
    }

    #[test]
    fn contact_round_trip() {
        let vcf = "BEGIN:VCARD\r\nVERSION:4.0\r\nUID:c1\r\nFN:David Smith\r\nN:Smith;David;;;\r\nEMAIL:david@example.com\r\nTEL;TYPE=cell:+1 555 0100\r\nEND:VCARD\r\n";
        let card = vcf_to_card("c1", vcf).expect("card");
        assert_eq!(card["addressBookIds"]["default"], true);
        let row = crate::syncer::pim::contact_row_from(&card.to_string()).expect("row");
        assert!(format!("{row:?}").contains("david@example.com"), "{row:?}");
        let back = card_to_vcf(card.as_object().unwrap()).expect("vcf");
        assert!(back.contains("BEGIN:VCARD") && back.contains("David"), "{back}");
        // Mailflare's CardDAV takes VERSION 3.0 or 4.0 and needs a UID.
        assert!(back.contains("VERSION:4.0") || back.contains("VERSION:3.0"), "{back}");
        assert!(back.contains("UID:c1"), "{back}");
    }

    #[test]
    fn simple_reader() {
        let vcf = "BEGIN:VCARD\r\nVERSION:3.0\r\nUID:x9\r\nFN:Sarah Williams\r\nN:Williams;Sarah;;;\r\nTEL;TYPE=CELL:+1 417 555 0199\r\nADR;TYPE=HOME:;;12 Oak St;Neosho;MO;64850;USA\r\nBDAY:1988-03-14\r\nEND:VCARD\r\n";
        let card = simple_vcard(vcf).expect("card");
        assert_eq!(card["name"]["full"], "Sarah Williams");
        assert_eq!(card["anniversaries"]["b"]["date"]["month"], 3);
        let mut obj = card.clone();
        obj.insert("id".into(), json!("x9"));
        let row = crate::syncer::pim::contact_row_from(&Value::Object(obj).to_string()).expect("row");
        assert!(format!("{row:?}").contains("Sarah"), "{row:?}");
    }

    #[test]
    fn patch() {
        let mut base = json!({"title": "a", "locations": {"x": {"name": "old"}}}).as_object().unwrap().clone();
        let p = json!({"title": "b", "locations/x/name": "new", "description": null}).as_object().unwrap().clone();
        apply_patch(&mut base, &p);
        assert_eq!(base["title"], "b");
        assert_eq!(base["locations"]["x"]["name"], "new");
    }
}

#[cfg(test)]
mod phone_junk {
    #[test]
    fn htc_data_is_left_out_of_notes() {
        let vcf = "BEGIN:VCARD\r\nVERSION:3.0\r\nUID:r1\r\nFN:Ryan\r\nTEL:+1-636-346-4164\r\nNOTE:<HTCData>\\n<Facebook>id:1/friendof:2</Facebook>\\n</HTCData>\r\nEND:VCARD\r\n";
        let card = super::vcf_to_card("r1.vcf", vcf).unwrap();
        assert!(card.get("notes").is_none(), "{card}");
        assert_eq!(super::strip_phone_junk("Call after 5 <HTCData>x</HTCData>"), "Call after 5");
        assert_eq!(super::strip_phone_junk("plain"), "plain");
    }
}

#[cfg(test)]
mod app_events {
    #[test]
    fn new_event_is_a_whole_calendar() {
        let obj = serde_json::json!({"@type":"Event","calendarIds":{"default":true},"title":"Drums with David","description":"Playing with the Group","start":"2026-12-24T09:30:00","timeZone":"America/Chicago","duration":"PT1H","showWithoutTime":false,"locations":{"1":{"@type":"Location","name":"123 Main St"}},"alerts":{"a1":{"@type":"Alert","trigger":{"@type":"OffsetTrigger","offset":"-PT15M","relativeTo":"start"},"action":"display"}},"useDefaultAlerts":false,"uid":"x@post","status":"confirmed","freeBusyStatus":"busy","privacy":"public"});
        let ics = super::event_to_ics(obj.as_object().unwrap()).unwrap();
        // Mailflare refuses a resource without VCALENDAR or DTSTART (403 valid-calendar-object-resource).
        assert!(ics.starts_with("BEGIN:VCALENDAR"), "{ics}");
        assert!(ics.contains("DTSTART;TZID=America/Chicago:20261224T093000"), "{ics}");
        // The reminder goes as a VALARM, which the Post server image turns into the Mailflare reminder.
        assert!(ics.contains("BEGIN:VALARM") && ics.contains("-PT15M"), "{ics}");
    }
}
