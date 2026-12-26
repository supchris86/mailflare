//! A small POP3 client (RFC 1939, STLS from RFC 2595): sign in, list UIDLs, download messages.

use std::sync::Arc;
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;

/// Where and how to reach a POP3 server.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Server {
    pub host: String,
    pub port: u16,
    /// "tls" (implicit, port 995), "starttls" (STLS) or "none".
    pub tls: String,
    pub user: String,
}

#[derive(Debug)]
pub enum Pop3Error {
    /// The server turned down the user name or password.
    Auth(String),
    Other(String),
}

impl std::fmt::Display for Pop3Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Pop3Error::Auth(m) => write!(f, "sign-in refused: {m}"),
            Pop3Error::Other(m) => write!(f, "{m}"),
        }
    }
}

fn other(e: impl std::fmt::Display) -> Pop3Error {
    Pop3Error::Other(e.to_string())
}

pub(crate) trait Io: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Io for T {}

pub struct Session {
    io: BufReader<Box<dyn Io>>,
}

const TIMEOUT: Duration = Duration::from_secs(60);

/// TLS with the crypto provider the gateway installed for the process, and the public web roots.
pub(crate) fn tls_connector() -> Result<tokio_rustls::TlsConnector, Pop3Error> {
    let provider = rustls::crypto::CryptoProvider::get_default().cloned().ok_or_else(|| other("no TLS provider"))?;
    let mut roots = rustls::RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let cfg = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| other(format!("TLS: {e}")))?
        .with_root_certificates(roots)
        .with_no_client_auth();
    Ok(tokio_rustls::TlsConnector::from(Arc::new(cfg)))
}

pub(crate) async fn tls(host: &str, tcp: TcpStream) -> Result<Box<dyn Io>, Pop3Error> {
    let name = rustls_pki_types::ServerName::try_from(host.to_owned()).map_err(|_| other("bad server name"))?;
    let s = tokio::time::timeout(TIMEOUT, tls_connector()?.connect(name, tcp))
        .await
        .map_err(|_| other("TLS handshake timed out"))?
        .map_err(|e| other(format!("TLS: {e}")))?;
    Ok(Box::new(s))
}

/// Reads one CRLF line from a plain TCP stream byte by byte (before STLS, so nothing is buffered past it).
async fn raw_line(tcp: &mut TcpStream) -> Result<String, Pop3Error> {
    let mut out = Vec::new();
    let mut b = [0u8; 1];
    loop {
        let n = tokio::time::timeout(TIMEOUT, tcp.read(&mut b)).await.map_err(|_| other("timed out"))?.map_err(other)?;
        if n == 0 {
            return Err(other("connection closed"));
        }
        if b[0] == b'\n' {
            break;
        }
        out.push(b[0]);
        if out.len() > 8192 {
            return Err(other("line too long"));
        }
    }
    Ok(String::from_utf8_lossy(&out).trim_end_matches('\r').to_owned())
}

impl Session {
    /// Connects and signs in.
    pub async fn open(s: &Server, password: &str) -> Result<Session, Pop3Error> {
        let addr = format!("{}:{}", s.host, s.port);
        let mut tcp = tokio::time::timeout(TIMEOUT, TcpStream::connect(&addr)).await.map_err(|_| other("connection timed out"))?.map_err(|e| other(format!("connect {addr}: {e}")))?;
        let _ = tcp.set_nodelay(true);
        let io: Box<dyn Io> = match s.tls.as_str() {
            "tls" | "ssl" => tls(&s.host, tcp).await?,
            "starttls" => {
                let greet = raw_line(&mut tcp).await?;
                if !greet.starts_with("+OK") {
                    return Err(other(format!("greeting: {greet}")));
                }
                tcp.write_all(b"STLS\r\n").await.map_err(other)?;
                let r = raw_line(&mut tcp).await?;
                if !r.starts_with("+OK") {
                    return Err(other(format!("the server doesn't offer STLS: {r}")));
                }
                tls(&s.host, tcp).await?
            }
            _ => Box::new(tcp),
        };
        let mut sess = Session { io: BufReader::new(io) };
        if s.tls != "starttls" {
            let greet = sess.line().await?;
            if !greet.starts_with("+OK") {
                return Err(other(format!("greeting: {greet}")));
            }
        }
        // Microsoft 365 and Outlook.com: Microsoft's sign-in (OAuth), as SASL XOAUTH2 (RFC 5034 AUTH).
        if crate::msauth::is_key(password) {
            let (user, token) = crate::msauth::access_token(password).await.map_err(Pop3Error::Auth)?;
            let r = sess.cmd("AUTH XOAUTH2").await?;
            if !r.starts_with('+') {
                return Err(Pop3Error::Auth(format!("the server doesn't offer Microsoft sign-in: {r}")));
            }
            let r = sess.cmd(&crate::msauth::xoauth2(&user, &token)).await?;
            if !r.starts_with("+OK") {
                if r.starts_with('+') {
                    let _ = sess.cmd("").await;
                }
                return Err(Pop3Error::Auth(r));
            }
            return Ok(sess);
        }
        let r = sess.cmd(&format!("USER {}", s.user)).await?;
        if !r.starts_with("+OK") {
            return Err(Pop3Error::Auth(r));
        }
        let r = sess.cmd(&format!("PASS {password}")).await?;
        if !r.starts_with("+OK") {
            return Err(Pop3Error::Auth(r));
        }
        Ok(sess)
    }

    async fn line(&mut self) -> Result<String, Pop3Error> {
        let mut buf = Vec::new();
        let n = tokio::time::timeout(TIMEOUT, self.io.read_until(b'\n', &mut buf)).await.map_err(|_| other("timed out"))?.map_err(other)?;
        if n == 0 {
            return Err(other("connection closed"));
        }
        Ok(String::from_utf8_lossy(&buf).trim_end_matches(['\r', '\n']).to_owned())
    }

    async fn cmd(&mut self, c: &str) -> Result<String, Pop3Error> {
        self.io.get_mut().write_all(format!("{c}\r\n").as_bytes()).await.map_err(other)?;
        self.io.get_mut().flush().await.map_err(other)?;
        self.line().await
    }

    /// A multi-line answer, dot-unstuffed, lines ending in CRLF.
    async fn multi(&mut self) -> Result<Vec<u8>, Pop3Error> {
        let mut out = Vec::new();
        loop {
            let mut buf = Vec::new();
            let n = tokio::time::timeout(TIMEOUT, self.io.read_until(b'\n', &mut buf)).await.map_err(|_| other("timed out"))?.map_err(other)?;
            if n == 0 {
                return Err(other("connection closed"));
            }
            let content: &[u8] = buf.strip_suffix(b"\n").unwrap_or(&buf);
            let content = content.strip_suffix(b"\r").unwrap_or(content);
            if content == b"." {
                return Ok(out);
            }
            let content = if content.starts_with(b"..") { &content[1..] } else { content };
            out.extend_from_slice(content);
            out.extend_from_slice(b"\r\n");
        }
    }

    /// (message number, UIDL) for every message on the server.
    pub async fn uidl(&mut self) -> Result<Vec<(u32, String)>, Pop3Error> {
        let r = self.cmd("UIDL").await?;
        if !r.starts_with("+OK") {
            return Err(other(format!("the server doesn't support UIDL: {r}")));
        }
        let body = self.multi().await?;
        Ok(String::from_utf8_lossy(&body)
            .lines()
            .filter_map(|l| {
                let mut it = l.split_whitespace();
                Some((it.next()?.parse().ok()?, it.next()?.to_owned()))
            })
            .collect())
    }

    pub async fn retr(&mut self, n: u32) -> Result<Vec<u8>, Pop3Error> {
        let r = self.cmd(&format!("RETR {n}")).await?;
        if !r.starts_with("+OK") {
            return Err(other(format!("RETR {n}: {r}")));
        }
        self.multi().await
    }

    pub async fn quit(mut self) {
        let _ = self.cmd("QUIT").await;
    }
}
