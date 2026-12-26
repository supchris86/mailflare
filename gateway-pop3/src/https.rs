//! A tiny HTTPS client for form POSTs (Microsoft's sign-in endpoints). HTTP/1.0, so the answer is never chunked.

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

pub fn form(pairs: &[(&str, &str)]) -> String {
    pairs.iter().map(|(k, v)| format!("{}={}", enc(k), enc(v))).collect::<Vec<_>>().join("&")
}

fn enc(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// POSTs a form and returns (status, body).
pub async fn post_form(host: &str, path: &str, body: &str) -> Result<(u16, String), String> {
    let work = async {
        let tcp = TcpStream::connect((host, 443)).await.map_err(|e| format!("connect {host}: {e}"))?;
        let mut io = crate::pop3::tls(host, tcp).await.map_err(|e| e.to_string())?;
        let req = format!(
            "POST {path} HTTP/1.0\r\nHost: {host}\r\nUser-Agent: Post\r\nAccept: application/json\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        io.write_all(req.as_bytes()).await.map_err(|e| e.to_string())?;
        io.flush().await.map_err(|e| e.to_string())?;
        let mut raw = Vec::new();
        // A TLS close without close_notify still leaves a full answer.
        let _ = io.read_to_end(&mut raw).await;
        let text = String::from_utf8_lossy(&raw).into_owned();
        let (head, body) = text.split_once("\r\n\r\n").ok_or("no answer from the server")?;
        let status = head.split_whitespace().nth(1).and_then(|s| s.parse().ok()).ok_or("bad answer from the server")?;
        Ok::<_, String>((status, body.to_owned()))
    };
    tokio::time::timeout(std::time::Duration::from_secs(30), work).await.map_err(|_| "Microsoft's sign-in didn't answer".to_owned())?
}
