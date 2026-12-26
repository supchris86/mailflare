//! Post: POP3 mailboxes for the accounts gateway (czlmail-gateway), on Windows and Android.
//!
//! The gateway speaks IMAP to mailboxes. For a POP3-only mailbox (some work and ISP mail), Post runs this: it
//! downloads the mail over POP3 into a store on the device (folders, flags and all), and serves that store over IMAP
//! on localhost ([`ADDR`]). The gateway adds the mailbox as an IMAP one pointing here, with the POP3 server in the user
//! name ([`login_name`]) and the POP3 password as the password, so it keeps the password encrypted with the rest and
//! everything else (sync, search, sending, push) works as for IMAP. Mail stays on the POP3 server, so each device
//! downloads its own copy.

mod accounts;
mod b64;
mod https;
mod imapd;
pub mod mime;
mod msauth;
mod pop3;
mod smtpd;
mod store;

use std::path::PathBuf;
use std::sync::OnceLock;

pub use accounts::{login_name, parse_login};

/// Where the local IMAP side listens (the phone or PC only).
pub const HOST: &str = "127.0.0.1";
pub const PORT: u16 = 47824;
pub const ADDR: &str = "127.0.0.1:47824";
/// Where the sending relay for Microsoft-signed-in mailboxes listens.
pub const SMTP_PORT: u16 = 47825;
pub const SMTP_ADDR: &str = "127.0.0.1:47825";

pub use msauth::{DeviceStart, Poll as MicrosoftPoll, is_key as is_microsoft_key, poll as microsoft_poll, start as microsoft_start};

/// POP3's ports (plain and TLS); IMAP never uses them, so the add-account forms can tell the two apart.
pub fn is_pop3_port(port: u16) -> bool {
    port == 110 || port == 995
}

static STARTED: OnceLock<Result<(), String>> = OnceLock::new();

/// Starts the local IMAP side (once per process). Must be called from inside a Tokio runtime. Mail is kept under
/// `data_dir/pop3/`.
pub fn start(data_dir: PathBuf) -> Result<(), String> {
    STARTED
        .get_or_init(|| {
            accounts::init(data_dir);
            listen(ADDR, |s| { tokio::spawn(imapd::serve(s)); })?;
            // The sending relay is a nicety: without it only Microsoft-signed-in mailboxes can't send.
            let _ = listen(SMTP_ADDR, |s| { tokio::spawn(smtpd::serve(s)); });
            Ok(())
        })
        .clone()
}

fn listen(addr: &'static str, serve: fn(tokio::net::TcpStream)) -> Result<(), String> {
    let std_listener = std::net::TcpListener::bind(addr).map_err(|e| format!("listen on {addr}: {e}"))?;
    std_listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let listener = tokio::net::TcpListener::from_std(std_listener).map_err(|e| e.to_string())?;
    tokio::spawn(async move {
        loop {
            match listener.accept().await {
                Ok((stream, peer)) => {
                    // Localhost only (the listener is on 127.0.0.1; this is belt and braces).
                    if !peer.ip().is_loopback() {
                        continue;
                    }
                    let _ = stream.set_nodelay(true);
                    serve(stream);
                }
                Err(_) => tokio::time::sleep(std::time::Duration::from_millis(200)).await,
            }
        }
    });
    Ok(())
}

/// Checks a POP3 server and sign-in, for the add-account forms' "Test connection".
pub async fn test(user: &str, password: &str, host: &str, port: u16, tls: &str) -> Result<(), String> {
    let s = pop3::Server { host: host.to_owned(), port, tls: tls.to_owned(), user: user.to_owned() };
    match pop3::Session::open(&s, password).await {
        Ok(sess) => {
            sess.quit().await;
            Ok(())
        }
        Err(e) => Err(e.to_string()),
    }
}
