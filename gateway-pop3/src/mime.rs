//! Just enough MIME for an IMAP server: the part tree of a raw message (with byte ranges, so sections are served as
//! stored), ENVELOPE and BODYSTRUCTURE, and BODY[section] lookups.

use std::ops::Range;

#[derive(Debug, Clone)]
pub struct Entity {
    /// The header block, including the blank line that ends it (may be empty).
    pub header: Range<usize>,
    pub body: Range<usize>,
    pub typ: String,
    pub subtype: String,
    pub params: Vec<(String, String)>,
    pub children: Vec<Entity>,
    /// message/rfc822: the enclosed message.
    pub message: Option<Box<Entity>>,
}

/// The raw header fields of a block: (name, value with folding removed).
pub fn header_fields(block: &[u8]) -> Vec<(String, String)> {
    let text = String::from_utf8_lossy(block);
    let mut out: Vec<(String, String)> = Vec::new();
    for line in text.split('\n') {
        let line = line.strip_suffix('\r').unwrap_or(line);
        if line.is_empty() {
            break;
        }
        if line.starts_with(' ') || line.starts_with('\t') {
            if let Some(last) = out.last_mut() {
                last.1.push(' ');
                last.1.push_str(line.trim());
            }
            continue;
        }
        if let Some(i) = line.find(':') {
            out.push((line[..i].trim().to_owned(), line[i + 1..].trim().to_owned()));
        }
    }
    out
}

pub fn field<'a>(fields: &'a [(String, String)], name: &str) -> Option<&'a str> {
    fields.iter().find(|(n, _)| n.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
}

/// Where the header ends: the index after the blank line, and where the body starts.
fn split(raw: &[u8], start: usize, end: usize) -> (Range<usize>, Range<usize>) {
    let b = &raw[start..end];
    // A body with no header at all starts with a blank line.
    if b.starts_with(b"\r\n") {
        return (start..start + 2, start + 2..end);
    }
    if b.starts_with(b"\n") {
        return (start..start + 1, start + 1..end);
    }
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'\n' {
            let next = &b[i + 1..];
            if next.starts_with(b"\r\n") {
                return (start..start + i + 3, start + i + 3..end);
            }
            if next.starts_with(b"\n") {
                return (start..start + i + 2, start + i + 2..end);
            }
        }
        i += 1;
    }
    (start..end, end..end)
}

/// Content-Type: (type, subtype, params), lowercased type names.
pub fn content_type(v: Option<&str>, default_type: (&str, &str)) -> (String, String, Vec<(String, String)>) {
    let Some(v) = v else {
        let params = if default_type.0 == "text" { vec![("charset".to_owned(), "us-ascii".to_owned())] } else { Vec::new() };
        return (default_type.0.to_owned(), default_type.1.to_owned(), params);
    };
    let mut it = split_params(v).into_iter();
    let main = it.next().unwrap_or_default();
    let (t, s) = match main.split_once('/') {
        Some((t, s)) => (t.trim().to_ascii_lowercase(), s.trim().to_ascii_lowercase()),
        None => (default_type.0.to_owned(), default_type.1.to_owned()),
    };
    let params = it.filter_map(|p| p.split_once('=').map(|(k, v)| (k.trim().to_ascii_lowercase(), unquote(v.trim())))).collect();
    if t.is_empty() || s.is_empty() {
        return (default_type.0.to_owned(), default_type.1.to_owned(), params);
    }
    (t, s, params)
}

/// Splits "a; b=c; d=\"e;f\"" at semicolons outside quotes.
pub fn split_params(v: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quoted = false;
    let mut esc = false;
    for c in v.chars() {
        if esc {
            cur.push(c);
            esc = false;
            continue;
        }
        match c {
            '\\' if quoted => {
                cur.push(c);
                esc = true;
            }
            '"' => {
                quoted = !quoted;
                cur.push(c);
            }
            ';' if !quoted => out.push(std::mem::take(&mut cur).trim().to_owned()),
            _ => cur.push(c),
        }
    }
    if !cur.trim().is_empty() {
        out.push(cur.trim().to_owned());
    }
    out
}

fn unquote(v: &str) -> String {
    if v.len() >= 2 && v.starts_with('"') && v.ends_with('"') {
        let inner = &v[1..v.len() - 1];
        let mut out = String::new();
        let mut esc = false;
        for c in inner.chars() {
            if esc {
                out.push(c);
                esc = false;
            } else if c == '\\' {
                esc = true;
            } else {
                out.push(c);
            }
        }
        out
    } else {
        v.to_owned()
    }
}

pub fn parse(raw: &[u8]) -> Entity {
    parse_entity(raw, 0, raw.len(), ("text", "plain"), 0)
}

fn parse_entity(raw: &[u8], start: usize, end: usize, default_type: (&str, &str), depth: usize) -> Entity {
    let (header, body) = split(raw, start, end);
    let fields = header_fields(&raw[header.clone()]);
    let (typ, subtype, params) = content_type(field(&fields, "Content-Type"), default_type);
    let mut e = Entity { header, body: body.clone(), typ, subtype, params, children: Vec::new(), message: None };
    if depth > 20 {
        return e;
    }
    if e.typ == "multipart" {
        let boundary = e.params.iter().find(|(k, _)| k == "boundary").map(|(_, v)| v.clone()).unwrap_or_default();
        if !boundary.is_empty() {
            let child_default = if e.subtype == "digest" { ("message", "rfc822") } else { ("text", "plain") };
            for r in multipart_ranges(raw, body.start, body.end, &boundary) {
                e.children.push(parse_entity(raw, r.start, r.end, child_default, depth + 1));
            }
        }
        if e.children.is_empty() {
            // A broken multipart: treat it as one plain part so it still shows.
            e.typ = "text".into();
            e.subtype = "plain".into();
        }
    } else if e.typ == "message" && (e.subtype == "rfc822" || e.subtype == "global") {
        e.message = Some(Box::new(parse_entity(raw, body.start, body.end, ("text", "plain"), depth + 1)));
    }
    e
}

/// The byte ranges of a multipart body's parts (between the delimiter lines).
fn multipart_ranges(raw: &[u8], start: usize, end: usize, boundary: &str) -> Vec<Range<usize>> {
    let delim = format!("--{boundary}");
    let d = delim.as_bytes();
    let mut out = Vec::new();
    let mut pos = start;
    let mut part_start: Option<usize> = None;
    while pos < end {
        let line_end = raw[pos..end].iter().position(|&b| b == b'\n').map_or(end, |i| pos + i + 1);
        let line = &raw[pos..line_end];
        let content = trim_eol(line);
        if content.starts_with(d) {
            let rest = &content[d.len()..];
            let closing = rest.starts_with(b"--");
            if rest.iter().all(|b| *b == b' ' || *b == b'\t') || closing {
                if let Some(s) = part_start {
                    // The CRLF before the delimiter belongs to the delimiter.
                    let mut e = pos;
                    if e > s && raw[e - 1] == b'\n' {
                        e -= 1;
                        if e > s && raw[e - 1] == b'\r' {
                            e -= 1;
                        }
                    }
                    out.push(s..e.max(s));
                }
                if closing {
                    return out;
                }
                part_start = Some(line_end);
            }
        }
        pos = line_end;
    }
    if let Some(s) = part_start {
        if s < end {
            out.push(s..end);
        }
    }
    out
}

fn trim_eol(b: &[u8]) -> &[u8] {
    let mut e = b.len();
    while e > 0 && (b[e - 1] == b'\n' || b[e - 1] == b'\r') {
        e -= 1;
    }
    &b[..e]
}

// ---------- IMAP strings ----------

/// An IMAP string: quoted when it's plain ASCII, else a literal.
pub fn istr(s: &str) -> String {
    if s.bytes().all(|b| (0x20..0x7f).contains(&b)) {
        let mut out = String::with_capacity(s.len() + 2);
        out.push('"');
        for c in s.chars() {
            if c == '"' || c == '\\' {
                out.push('\\');
            }
            out.push(c);
        }
        out.push('"');
        out
    } else {
        format!("{{{}}}\r\n{}", s.len(), s)
    }
}

pub fn nstr(s: Option<&str>) -> String {
    match s {
        Some(v) if !v.is_empty() => istr(v),
        _ => "NIL".into(),
    }
}

fn params_list(params: &[(String, String)]) -> String {
    if params.is_empty() {
        return "NIL".into();
    }
    let inner: Vec<String> = params.iter().map(|(k, v)| format!("{} {}", istr(&k.to_ascii_uppercase()), istr(v))).collect();
    format!("({})", inner.join(" "))
}

// ---------- ENVELOPE ----------

/// One address: (display name, local part, domain).
fn addresses(v: Option<&str>) -> Vec<(String, String, String)> {
    let Some(v) = v else { return Vec::new() };
    let mut out = Vec::new();
    for item in split_top(v, ',') {
        let item = item.trim();
        if item.is_empty() {
            continue;
        }
        // A group ("Team: a@b, c@d;" or "Undisclosed recipients:;"): keep its members.
        let item = match (item.find(':'), item.find('<'), item.find('"')) {
            (Some(c), lt, q) if lt.is_none_or(|l| c < l) && q.is_none_or(|q| c < q) => item[c + 1..].trim_end_matches(';').trim(),
            _ => item,
        };
        if item.is_empty() {
            continue;
        }
        let (name, addr) = if let (Some(l), Some(r)) = (item.rfind('<'), item.rfind('>')) {
            if l < r { (item[..l].trim().trim_matches('"').trim().to_owned(), item[l + 1..r].trim().to_owned()) } else { (String::new(), item.to_owned()) }
        } else {
            // "a@b (Name)"
            match (item.find('('), item.rfind(')')) {
                (Some(l), Some(r)) if l < r => (item[l + 1..r].trim().to_owned(), item[..l].trim().to_owned()),
                _ => (String::new(), item.to_owned()),
            }
        };
        let addr = addr.trim_matches(|c: char| c == '<' || c == '>' || c.is_whitespace());
        let (local, domain) = match addr.rsplit_once('@') {
            Some((l, d)) => (l.to_owned(), d.to_owned()),
            None => (addr.to_owned(), String::new()),
        };
        if local.is_empty() && name.is_empty() {
            continue;
        }
        out.push((name, local, domain));
    }
    out
}

/// Splits at `sep` outside quotes, angle brackets and comments.
fn split_top(v: &str, sep: char) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let (mut quoted, mut angle, mut paren, mut esc) = (false, 0i32, 0i32, false);
    for c in v.chars() {
        if esc {
            cur.push(c);
            esc = false;
            continue;
        }
        match c {
            '\\' if quoted => {
                esc = true;
                cur.push(c);
            }
            '"' if paren == 0 => {
                quoted = !quoted;
                cur.push(c);
            }
            '<' if !quoted && paren == 0 => {
                angle += 1;
                cur.push(c);
            }
            '>' if !quoted && paren == 0 => {
                angle -= 1;
                cur.push(c);
            }
            '(' if !quoted => {
                paren += 1;
                cur.push(c);
            }
            ')' if !quoted => {
                paren -= 1;
                cur.push(c);
            }
            c if c == sep && !quoted && angle <= 0 && paren <= 0 => out.push(std::mem::take(&mut cur)),
            _ => cur.push(c),
        }
    }
    out.push(cur);
    out
}

fn address_list(v: Option<&str>) -> String {
    let list = addresses(v);
    if list.is_empty() {
        return "NIL".into();
    }
    let parts: Vec<String> = list
        .iter()
        .map(|(n, l, d)| format!("({} NIL {} {})", nstr(Some(n)), nstr(Some(l)), if d.is_empty() { "NIL".into() } else { istr(d) }))
        .collect();
    format!("({})", parts.join(""))
}

pub fn envelope(raw: &[u8], e: &Entity) -> String {
    let f = header_fields(&raw[e.header.clone()]);
    let from = field(&f, "From");
    let sender = field(&f, "Sender").or(from);
    let reply_to = field(&f, "Reply-To").or(from);
    format!(
        "({} {} {} {} {} {} {} {} {} {})",
        nstr(field(&f, "Date")),
        nstr(field(&f, "Subject")),
        address_list(from),
        address_list(sender),
        address_list(reply_to),
        address_list(field(&f, "To")),
        address_list(field(&f, "Cc")),
        address_list(field(&f, "Bcc")),
        nstr(field(&f, "In-Reply-To")),
        nstr(field(&f, "Message-ID")),
    )
}

// ---------- BODYSTRUCTURE ----------

fn disposition(f: &[(String, String)]) -> String {
    match field(f, "Content-Disposition") {
        Some(v) => {
            let mut it = split_params(v).into_iter();
            let kind = it.next().unwrap_or_default().to_ascii_uppercase();
            let params: Vec<(String, String)> = it.filter_map(|p| p.split_once('=').map(|(k, v)| (k.trim().to_ascii_lowercase(), unquote(v.trim())))).collect();
            if kind.is_empty() { "NIL".into() } else { format!("({} {})", istr(&kind), params_list(&params)) }
        }
        None => "NIL".into(),
    }
}

pub fn bodystructure(raw: &[u8], e: &Entity, extended: bool) -> String {
    let f = header_fields(&raw[e.header.clone()]);
    if e.typ == "multipart" {
        let kids: String = e.children.iter().map(|c| bodystructure(raw, c, extended)).collect();
        let mut s = format!("({} {}", kids, istr(&e.subtype.to_ascii_uppercase()));
        if extended {
            s.push_str(&format!(" {} {} {} {}", params_list(&e.params), disposition(&f), nstr(field(&f, "Content-Language")), nstr(field(&f, "Content-Location"))));
        }
        s.push(')');
        return s;
    }
    let body = &raw[e.body.clone()];
    let enc = field(&f, "Content-Transfer-Encoding").map(|v| v.trim().to_ascii_uppercase()).unwrap_or_else(|| "7BIT".into());
    let mut s = format!(
        "({} {} {} {} {} {} {}",
        istr(&e.typ.to_ascii_uppercase()),
        istr(&e.subtype.to_ascii_uppercase()),
        params_list(&e.params),
        nstr(field(&f, "Content-ID")),
        nstr(field(&f, "Content-Description")),
        istr(&enc),
        body.len()
    );
    let lines = body.iter().filter(|b| **b == b'\n').count() + usize::from(!body.is_empty() && !body.ends_with(b"\n"));
    if let Some(m) = &e.message {
        s.push_str(&format!(" {} {} {}", envelope(raw, m), bodystructure(raw, m, extended), lines));
    } else if e.typ == "text" {
        s.push_str(&format!(" {lines}"));
    }
    if extended {
        s.push_str(&format!(" {} {} {} {}", nstr(field(&f, "Content-MD5")), disposition(&f), nstr(field(&f, "Content-Language")), nstr(field(&f, "Content-Location"))));
    }
    s.push(')');
    s
}

// ---------- sections ----------

/// Part `k` (1-based) of an entity, IMAP numbering.
fn child(e: &Entity, k: usize) -> Option<&Entity> {
    if e.typ == "multipart" {
        return e.children.get(k.checked_sub(1)?);
    }
    if let Some(m) = &e.message {
        return child(m, k);
    }
    (k == 1).then_some(e)
}

/// The bytes of BODY[`section`] (section text as sent, e.g. "1.2", "HEADER.FIELDS (REFERENCES)", "TEXT", "").
pub fn section(raw: &[u8], root: &Entity, section: &str) -> Vec<u8> {
    let up = section.trim();
    if up.is_empty() {
        return raw.to_vec();
    }
    // Leading numbers.
    let mut e = root;
    let mut rest = up;
    let mut numbered = false;
    loop {
        let (head, tail) = match rest.find('.') {
            Some(i) => (&rest[..i], &rest[i + 1..]),
            None => (rest, ""),
        };
        match head.parse::<usize>() {
            Ok(k) => {
                let Some(c) = child(e, k) else { return Vec::new() };
                e = c;
                numbered = true;
                rest = tail;
                if rest.is_empty() {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    let spec = rest.to_ascii_uppercase();
    if spec.is_empty() {
        // A part's content as stored (for a message/rfc822 part, the whole enclosed message).
        return raw[e.body.clone()].to_vec();
    }
    if spec == "MIME" {
        return raw[e.header.clone()].to_vec();
    }
    // HEADER / TEXT / HEADER.FIELDS of a message: the root, or an enclosed message.
    let m: &Entity = if numbered { e.message.as_deref().unwrap_or(e) } else { e };
    if spec == "HEADER" {
        return raw[m.header.clone()].to_vec();
    }
    if spec == "TEXT" {
        return raw[m.body.clone()].to_vec();
    }
    if let Some(list) = spec.strip_prefix("HEADER.FIELDS.NOT") {
        return header_subset(&raw[m.header.clone()], &field_names(list), false);
    }
    if let Some(list) = spec.strip_prefix("HEADER.FIELDS") {
        return header_subset(&raw[m.header.clone()], &field_names(list), true);
    }
    Vec::new()
}

fn field_names(list: &str) -> Vec<String> {
    list.trim().trim_start_matches('(').trim_end_matches(')').split_whitespace().map(|s| s.trim_matches('"').to_ascii_lowercase()).collect()
}

/// The header lines (with their continuation lines) whose names are (or aren't) in `names`, then a blank line.
fn header_subset(block: &[u8], names: &[String], keep: bool) -> Vec<u8> {
    let mut out = Vec::new();
    let mut take = false;
    for line in block.split_inclusive(|b| *b == b'\n') {
        let t = trim_eol(line);
        if t.is_empty() {
            break;
        }
        if t[0] == b' ' || t[0] == b'\t' {
            if take {
                out.extend_from_slice(line);
            }
            continue;
        }
        let name = t.iter().position(|b| *b == b':').map(|i| String::from_utf8_lossy(&t[..i]).trim().to_ascii_lowercase()).unwrap_or_default();
        take = names.contains(&name) == keep;
        if take {
            out.extend_from_slice(line);
            if !line.ends_with(b"\n") {
                out.extend_from_slice(b"\r\n");
            }
        }
    }
    out.extend_from_slice(b"\r\n");
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const MSG: &[u8] = b"From: \"Ann Lee\" <ann@example.com>\r\nTo: bob@example.com, Carl <carl@x.org>\r\nSubject: Hi\r\nReferences: <a@b>\r\n <c@d>\r\nMessage-ID: <m1@example.com>\r\nContent-Type: multipart/mixed; boundary=\"XX\"\r\n\r\npreamble\r\n--XX\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nHello\r\nthere\r\n--XX\r\nContent-Type: application/pdf; name=\"a.pdf\"\r\nContent-Disposition: attachment; filename=\"a.pdf\"\r\nContent-Transfer-Encoding: base64\r\n\r\nQUJD\r\n--XX--\r\n";

    #[test]
    fn tree_and_sections() {
        let e = parse(MSG);
        assert_eq!(e.typ, "multipart");
        assert_eq!(e.children.len(), 2);
        assert_eq!(section(MSG, &e, "1"), b"Hello\r\nthere");
        assert_eq!(section(MSG, &e, "2"), b"QUJD");
        let refs = String::from_utf8(section(MSG, &e, "HEADER.FIELDS (REFERENCES)")).unwrap();
        assert_eq!(refs, "References: <a@b>\r\n <c@d>\r\n\r\n");
        assert!(String::from_utf8(section(MSG, &e, "2.MIME")).unwrap().contains("application/pdf"));
    }

    #[test]
    fn envelope_and_structure() {
        let e = parse(MSG);
        let env = envelope(MSG, &e);
        assert!(env.contains("((\"Ann Lee\" NIL \"ann\" \"example.com\"))"), "{env}");
        assert!(env.contains("((NIL NIL \"bob\" \"example.com\")(\"Carl\" NIL \"carl\" \"x.org\"))"), "{env}");
        let bs = bodystructure(MSG, &e, true);
        assert!(bs.starts_with("((\"TEXT\" \"PLAIN\" (\"CHARSET\" \"utf-8\") NIL NIL \"7BIT\" 12 2"), "{bs}");
        assert!(bs.contains("\"MIXED\" (\"BOUNDARY\" \"XX\")"), "{bs}");
    }

    #[test]
    fn simple_message() {
        let m = b"Subject: x\r\n\r\nbody text\r\n";
        let e = parse(m);
        assert_eq!(section(m, &e, "1"), b"body text\r\n");
        assert_eq!(section(m, &e, "TEXT"), b"body text\r\n");
        assert!(bodystructure(m, &e, false).starts_with("(\"TEXT\" \"PLAIN\" (\"CHARSET\" \"us-ascii\")"));
    }
}
