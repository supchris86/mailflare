//! Post: drag an email out of the list onto the desktop or into a folder in Explorer and it lands as an .eml file.
//!
//! The list's drag carries Chromium's `DownloadURL` (WebView2 then writes the file where it's dropped). That URL
//! points at a tiny HTTP listener on 127.0.0.1 that only answers tokens the page registered for the drag it just
//! started (random, single message, gone after a few minutes), with that message's original source.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex, PoisonError, Weak},
    time::{Duration, Instant},
};

use serde_json::Value;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::OnceCell,
};

use super::{App, Args, args::reply, attachment_local::safe_filename};
use crate::{AppError, AppResult};

pub(super) const ASYNC_METHODS: &[&str] = &["EmlDragPort", "RegisterEmlDrag"];
const TOKEN_LIFE: Duration = Duration::from_secs(300);

static PORT: OnceCell<u16> = OnceCell::const_new();
/// token → (account, email id, when)
static TOKENS: Mutex<Option<HashMap<String, (String, String, Instant)>>> = Mutex::new(None);

pub(super) async fn dispatch(app: &Arc<App>, method: &str, args: &Args) -> Option<AppResult<Value>> {
    if !ASYNC_METHODS.contains(&method) {
        return None;
    }
    Some(
        async {
            match method {
                "EmlDragPort" => reply(port(app).await?),
                "RegisterEmlDrag" => {
                    let (token, account, id): (String, String, String) = (args.get(0)?, args.get(1)?, args.get(2)?);
                    if token.len() < 32 || !token.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
                        return Err(AppError::new(2264, "bad drag token"));
                    }
                    let mut g = TOKENS.lock().unwrap_or_else(PoisonError::into_inner);
                    let map = g.get_or_insert_with(HashMap::new);
                    map.retain(|_, v| v.2.elapsed() < TOKEN_LIFE);
                    map.insert(token, (account, id, Instant::now()));
                    Ok(Value::Null)
                }
                _ => Err(AppError::not_implemented(method)),
            }
        }
        .await,
    )
}

async fn port(app: &Arc<App>) -> AppResult<u16> {
    let weak = Arc::downgrade(app);
    PORT.get_or_try_init(|| async move {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| AppError::new(2264, format!("couldn't start the drag helper: {e}")))?;
        let port = listener.local_addr().map_err(|_| AppError::new(2264, "drag helper"))?.port();
        tokio::spawn(serve(listener, weak));
        Ok(port)
    })
    .await
    .copied()
}

async fn serve(listener: TcpListener, app: Weak<App>) {
    loop {
        let Ok((stream, _)) = listener.accept().await else { continue };
        let Some(app) = app.upgrade() else { return };
        tokio::spawn(async move {
            let _ = tokio::time::timeout(Duration::from_secs(120), answer(stream, app)).await;
        });
    }
}

fn lookup(token: &str) -> Option<(String, String)> {
    let g = TOKENS.lock().unwrap_or_else(PoisonError::into_inner);
    g.as_ref()?.get(token).filter(|v| v.2.elapsed() < TOKEN_LIFE).map(|v| (v.0.clone(), v.1.clone()))
}

/// The token from a request's first line: `GET /eml/<token> HTTP/1.1`.
fn token_of(head: &str) -> Option<&str> {
    let line = head.lines().next()?;
    let mut parts = line.split(' ');
    let (method, target) = (parts.next()?, parts.next()?);
    if method != "GET" && method != "HEAD" {
        return None;
    }
    let token = target.strip_prefix("/eml/")?;
    let token = token.split(['?', '/']).next()?;
    (!token.is_empty()).then_some(token)
}

async fn answer(mut stream: TcpStream, app: Arc<App>) -> std::io::Result<()> {
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    while !buf.windows(4).any(|w| w == b"\r\n\r\n") {
        let n = stream.read(&mut chunk).await?;
        if n == 0 || buf.len() > 8192 {
            return Ok(());
        }
        buf.extend_from_slice(&chunk[..n]);
    }
    let head = String::from_utf8_lossy(&buf).into_owned();
    let found = token_of(&head).and_then(lookup);
    let Some((account, id)) = found else {
        stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await?;
        return Ok(());
    };
    let raw = match app.raw_message(&account, &id).await {
        Ok(r) => r,
        Err(err) => {
            tracing::warn!(code = err.code, "drag out: couldn't read the message");
            stream.write_all(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await?;
            return Ok(());
        }
    };
    let subject = app.email_subject(&account, &id).await.unwrap_or_default();
    let name = format!("{}.eml", safe_filename(if subject.trim().is_empty() { "Message" } else { &subject }));
    let ascii: String = name.chars().map(|c| if c.is_ascii_graphic() && c != '"' || c == ' ' { c } else { '_' }).collect();
    let encoded = url::form_urlencoded::byte_serialize(name.as_bytes()).collect::<String>().replace('+', "%20");
    let header = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: message/rfc822\r\nContent-Length: {}\r\nContent-Disposition: attachment; filename=\"{ascii}\"; filename*=UTF-8''{encoded}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        raw.len()
    );
    stream.write_all(header.as_bytes()).await?;
    if !head.starts_with("HEAD ") {
        stream.write_all(&raw).await?;
    }
    stream.flush().await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_from_requests() {
        assert_eq!(token_of("GET /eml/abc-123 HTTP/1.1\r\nHost: x\r\n\r\n"), Some("abc-123"));
        assert_eq!(token_of("HEAD /eml/abc?x=1 HTTP/1.1\r\n\r\n"), Some("abc"));
        assert_eq!(token_of("POST /eml/abc HTTP/1.1\r\n\r\n"), None);
        assert_eq!(token_of("GET /other HTTP/1.1\r\n\r\n"), None);
        assert_eq!(token_of("GET /eml/ HTTP/1.1\r\n\r\n"), None);
    }
}
