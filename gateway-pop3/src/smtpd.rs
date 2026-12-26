//! Sending for Microsoft-signed-in mailboxes: Microsoft refuses passwords for SMTP too, so the gateway sends to this
//! small relay on localhost with the mailbox's `ms:` key as the password, and the relay passes the message to
//! Microsoft's SMTP server (smtp.office365.com, STARTTLS) signed in with XOAUTH2.

use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;

use crate::msauth;
use crate::pop3::Io;

const MAX: usize = 60 * 1024 * 1024;
const T: std::time::Duration = std::time::Duration::from_secs(120);

pub async fn serve(stream: TcpStream) {
    let _ = session(stream).await;
}

async fn session(stream: TcpStream) -> std::io::Result<()> {
    let (r, mut w) = stream.into_split();
    let mut r = BufReader::new(r);
    w.write_all(b"220 Post SMTP relay ready\r\n").await?;
    let mut key: Option<String> = None;
    let mut from = String::new();
    let mut rcpts: Vec<String> = Vec::new();
    loop {
        let Some(line) = read_line(&mut r).await? else { return Ok(()) };
        let up = line.to_ascii_uppercase();
        let reply: String = if up.starts_with("EHLO") || up.starts_with("HELO") {
            from.clear();
            rcpts.clear();
            "250-Post\r\n250-AUTH PLAIN LOGIN\r\n250-8BITMIME\r\n250 SIZE 52428800".into()
        } else if up.starts_with("AUTH PLAIN") {
            let arg = line[10..].trim().to_owned();
            let arg = if arg.is_empty() {
                w.write_all(b"334 \r\n").await?;
                read_line(&mut r).await?.unwrap_or_default()
            } else {
                arg
            };
            let creds = crate::b64::decode(&arg).unwrap_or_default();
            let parts: Vec<&[u8]> = creds.split(|b| *b == 0).collect();
            let pass = parts.get(2).map(|p| String::from_utf8_lossy(p).into_owned()).unwrap_or_default();
            check(&pass, &mut key).await
        } else if up.starts_with("AUTH LOGIN") {
            w.write_all(b"334 VXNlcm5hbWU6\r\n").await?;
            let _user = read_line(&mut r).await?;
            w.write_all(b"334 UGFzc3dvcmQ6\r\n").await?;
            let pass = read_line(&mut r).await?.and_then(|p| crate::b64::decode(&p)).map(|p| String::from_utf8_lossy(&p).into_owned()).unwrap_or_default();
            check(&pass, &mut key).await
        } else if up.starts_with("MAIL FROM:") {
            if key.is_none() {
                "530 5.7.0 Authentication required".into()
            } else {
                from = addr(&line[10..]);
                rcpts.clear();
                "250 OK".into()
            }
        } else if up.starts_with("RCPT TO:") {
            if from.is_empty() && key.is_none() {
                "503 5.5.1 MAIL first".into()
            } else {
                rcpts.push(addr(&line[8..]));
                "250 OK".into()
            }
        } else if up == "DATA" {
            if rcpts.is_empty() || key.is_none() {
                "503 5.5.1 RCPT first".into()
            } else {
                w.write_all(b"354 Go ahead\r\n").await?;
                let data = read_data(&mut r).await?;
                let out = match data {
                    None => "552 5.3.4 Message too big".to_owned(),
                    Some(d) => match relay(key.as_deref().unwrap_or_default(), &from, &rcpts, &d).await {
                        Ok(r) => r,
                        Err(e) => format!("451 4.4.0 {}", e.replace(['\r', '\n'], " ")),
                    },
                };
                from.clear();
                rcpts.clear();
                out
            }
        } else if up == "RSET" {
            from.clear();
            rcpts.clear();
            "250 OK".into()
        } else if up == "NOOP" {
            "250 OK".into()
        } else if up == "QUIT" {
            w.write_all(b"221 Bye\r\n").await?;
            return Ok(());
        } else {
            "502 5.5.2 Not supported".into()
        };
        w.write_all(format!("{reply}\r\n").as_bytes()).await?;
    }
}

async fn check(pass: &str, key: &mut Option<String>) -> String {
    if !msauth::is_key(pass) {
        return "535 5.7.8 This relay is for Microsoft-signed-in mailboxes".into();
    }
    match msauth::access_token(pass).await {
        Ok(_) => {
            *key = Some(pass.to_owned());
            "235 2.7.0 OK".into()
        }
        Err(e) => format!("535 5.7.8 {}", e.replace(['\r', '\n'], " ")),
    }
}

/// The address inside `<…>` (parameters dropped).
fn addr(s: &str) -> String {
    let s = s.trim();
    match (s.find('<'), s.find('>')) {
        (Some(a), Some(b)) if b > a => s[a + 1..b].to_owned(),
        _ => s.split_whitespace().next().unwrap_or_default().to_owned(),
    }
}

async fn read_line<R: tokio::io::AsyncBufRead + Unpin>(r: &mut R) -> std::io::Result<Option<String>> {
    let mut buf = Vec::new();
    let n = tokio::time::timeout(T, r.read_until(b'\n', &mut buf)).await.map_err(|_| std::io::ErrorKind::TimedOut)??;
    if n == 0 {
        return Ok(None);
    }
    Ok(Some(String::from_utf8_lossy(&buf).trim_end_matches(['\r', '\n']).to_owned()))
}

/// The message as sent (still dot-stuffed, CRLF lines), without the final ".".
async fn read_data<R: tokio::io::AsyncBufRead + Unpin>(r: &mut R) -> std::io::Result<Option<Vec<u8>>> {
    let mut out = Vec::new();
    let mut too_big = false;
    loop {
        let mut buf = Vec::new();
        let n = tokio::time::timeout(T, r.read_until(b'\n', &mut buf)).await.map_err(|_| std::io::ErrorKind::TimedOut)??;
        if n == 0 {
            return Err(std::io::ErrorKind::UnexpectedEof.into());
        }
        let content = buf.strip_suffix(b"\n").unwrap_or(&buf);
        let content = content.strip_suffix(b"\r").unwrap_or(content);
        if content == b"." {
            return Ok(if too_big { None } else { Some(out) });
        }
        if out.len() + content.len() > MAX {
            too_big = true;
            continue;
        }
        out.extend_from_slice(content);
        out.extend_from_slice(b"\r\n");
    }
}

/// Reads an SMTP reply (all its lines); returns (code, text).
async fn reply<R: tokio::io::AsyncBufRead + Unpin>(r: &mut R) -> Result<(u16, String), String> {
    let mut text = String::new();
    loop {
        let line = read_line(r).await.map_err(|e| e.to_string())?.ok_or("Microsoft's mail server closed the connection")?;
        let code = line.get(..3).and_then(|c| c.parse().ok()).ok_or_else(|| format!("unexpected answer: {line}"))?;
        text.push_str(line.get(4..).unwrap_or(""));
        if line.as_bytes().get(3) != Some(&b'-') {
            return Ok((code, text));
        }
        text.push(' ');
    }
}

async fn raw_reply(tcp: &mut TcpStream) -> Result<(u16, String), String> {
    // Byte by byte, so nothing past the reply is read before TLS starts.
    let mut text = String::new();
    loop {
        let mut line = Vec::new();
        let mut b = [0u8; 1];
        loop {
            let n = tokio::time::timeout(T, tcp.read(&mut b)).await.map_err(|_| "timed out")?.map_err(|e| e.to_string())?;
            if n == 0 {
                return Err("Microsoft's mail server closed the connection".into());
            }
            if b[0] == b'\n' {
                break;
            }
            line.push(b[0]);
        }
        let line = String::from_utf8_lossy(&line).trim_end_matches('\r').to_owned();
        let code = line.get(..3).and_then(|c| c.parse().ok()).ok_or_else(|| format!("unexpected answer: {line}"))?;
        text.push_str(line.get(4..).unwrap_or(""));
        if line.as_bytes().get(3) != Some(&b'-') {
            return Ok((code, text));
        }
    }
}

async fn relay(key: &str, from: &str, rcpts: &[String], data: &[u8]) -> Result<String, String> {
    let (user, token) = msauth::access_token(key).await?;
    let host = msauth::SMTP_HOST;
    let mut tcp = tokio::time::timeout(T, TcpStream::connect((host, msauth::SMTP_PORT))).await.map_err(|_| "connection timed out")?.map_err(|e| format!("connect {host}: {e}"))?;
    let expect = |(c, t): (u16, String), want: u16, what: &str| if c == want { Ok(()) } else { Err(format!("{what}: {c} {t}")) };
    expect(raw_reply(&mut tcp).await?, 220, "greeting")?;
    tcp.write_all(b"EHLO post\r\n").await.map_err(|e| e.to_string())?;
    expect(raw_reply(&mut tcp).await?, 250, "EHLO")?;
    tcp.write_all(b"STARTTLS\r\n").await.map_err(|e| e.to_string())?;
    expect(raw_reply(&mut tcp).await?, 220, "STARTTLS")?;
    let io: Box<dyn Io> = crate::pop3::tls(host, tcp).await.map_err(|e| e.to_string())?;
    let mut io = BufReader::new(io);
    async fn send(io: &mut BufReader<Box<dyn Io>>, s: &[u8]) -> Result<(), String> {
        io.get_mut().write_all(s).await.map_err(|e| e.to_string())?;
        io.get_mut().flush().await.map_err(|e| e.to_string())
    }
    send(&mut io, b"EHLO post\r\n").await?;
    expect(reply(&mut io).await?, 250, "EHLO")?;
    send(&mut io, format!("AUTH XOAUTH2 {}\r\n", msauth::xoauth2(&user, &token)).as_bytes()).await?;
    let (c, t) = reply(&mut io).await?;
    if c != 235 {
        if c == 334 {
            let _ = send(&mut io, b"\r\n").await;
        }
        return Ok(format!("535 5.7.8 Microsoft refused the sign-in for sending: {t}"));
    }
    send(&mut io, format!("MAIL FROM:<{from}>\r\n").as_bytes()).await?;
    let (c, t) = reply(&mut io).await?;
    if c != 250 {
        return Ok(format!("{c} {t}"));
    }
    for r in rcpts {
        send(&mut io, format!("RCPT TO:<{r}>\r\n").as_bytes()).await?;
        let (c, t) = reply(&mut io).await?;
        if c != 250 && c != 251 {
            return Ok(format!("{c} {t}"));
        }
    }
    send(&mut io, b"DATA\r\n").await?;
    let (c, t) = reply(&mut io).await?;
    if c != 354 {
        return Ok(format!("{c} {t}"));
    }
    send(&mut io, data).await?;
    send(&mut io, b".\r\n").await?;
    let (c, t) = reply(&mut io).await?;
    let _ = send(&mut io, b"QUIT\r\n").await;
    Ok(format!("{c} {t}"))
}
