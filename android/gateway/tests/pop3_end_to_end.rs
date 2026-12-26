//! POP3 mailboxes end to end: a fake POP3 server, Post's POP3 store, and the gateway's own IMAP upstream (probe,
//! sync into its index, fetch, flags, move) talking to the store.

use std::sync::Arc;
use std::time::Duration;

use czlmail_gateway::pkg::netx;
use czlmail_gateway::service::mailindex;
use czlmail_gateway::service::upstream::{self, Config, Endpoint, SyncRequest};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

const PLAIN: &str = "From: Boss <boss@work.org>\r\nTo: sarah@work.org\r\nSubject: Monday\r\nDate: Mon, 21 Dec 2026 09:00:00 -0600\r\nMessage-ID: <m1@work.org>\r\n\r\nSee you at 9.\r\n.. and a dot line\r\n";
const MULTI: &str = "From: \"HR\" <hr@work.org>\r\nTo: sarah@work.org\r\nSubject: =?utf-8?Q?Holiday_schedule?=\r\nDate: Tue, 22 Dec 2026 10:00:00 -0600\r\nMessage-ID: <m2@work.org>\r\nContent-Type: multipart/mixed; boundary=\"b1\"\r\n\r\n--b1\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>Office closed <b>Friday</b>.</p>\r\n--b1\r\nContent-Type: application/pdf; name=\"schedule.pdf\"\r\nContent-Disposition: attachment; filename=\"schedule.pdf\"\r\nContent-Transfer-Encoding: base64\r\n\r\nJVBERi0xLjQK\r\n--b1--\r\n";
const REPLY: &str = "From: Boss <boss@work.org>\r\nTo: sarah@work.org\r\nSubject: Re: Monday\r\nDate: Wed, 23 Dec 2026 08:00:00 -0600\r\nMessage-ID: <m3@work.org>\r\nIn-Reply-To: <m1@work.org>\r\nReferences: <m1@work.org>\r\n\r\nMoved to 10.\r\n";

/// A minimal POP3 server with three messages; password "pw".
async fn fake_pop3() -> u16 {
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = l.local_addr().unwrap().port();
    tokio::spawn(async move {
        loop {
            let (s, _) = l.accept().await.unwrap();
            tokio::spawn(async move {
                let (r, mut w) = s.into_split();
                let mut r = BufReader::new(r);
                let msgs = [PLAIN, MULTI, REPLY];
                w.write_all(b"+OK fake POP3\r\n").await.unwrap();
                let mut authed = false;
                let mut line = String::new();
                loop {
                    line.clear();
                    if r.read_line(&mut line).await.unwrap_or(0) == 0 {
                        return;
                    }
                    let l = line.trim_end().to_owned();
                    let up = l.to_ascii_uppercase();
                    let out = if up.starts_with("USER ") {
                        "+OK\r\n".to_owned()
                    } else if up.starts_with("PASS ") {
                        if &l[5..] == "pw" {
                            authed = true;
                            "+OK signed in\r\n".to_owned()
                        } else {
                            "-ERR [AUTH] wrong password\r\n".to_owned()
                        }
                    } else if up == "UIDL" && authed {
                        "+OK\r\n1 uid-a\r\n2 uid-b\r\n3 uid-c\r\n.\r\n".to_owned()
                    } else if up.starts_with("RETR ") && authed {
                        let n: usize = l[5..].trim().parse().unwrap();
                        let body = msgs[n - 1].replace("\r\n.", "\r\n..");
                        format!("+OK\r\n{body}.\r\n")
                    } else if up == "QUIT" {
                        let _ = w.write_all(b"+OK bye\r\n").await;
                        return;
                    } else {
                        "-ERR\r\n".to_owned()
                    };
                    w.write_all(out.as_bytes()).await.unwrap();
                }
            });
        }
    });
    port
}

fn config(pop3_port: u16, pass: &str) -> Config {
    let mut cfg = Config::new(Arc::new(netx::new(netx::Options { allow_private: true, proxy: None, timeout: Duration::from_secs(5) })));
    cfg.account_id = format!("a{}", std::process::id());
    cfg.kind = "imap".into();
    cfg.email = "sarah@work.org".into();
    cfg.imap = Endpoint {
        host: post_pop3::HOST.into(),
        port: post_pop3::PORT,
        tls: "plain".into(),
        username: post_pop3::login_name("sarah", "127.0.0.1", pop3_port, "none"),
        password: pass.into(),
    };
    cfg
}

fn full() -> SyncRequest {
    SyncRequest { mailboxes: Vec::new(), full: true, deep: false, idle: false, progress: None }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pop3_mailbox_through_the_gateway() {
    czlmail_gateway::initapp::install_crypto_provider();
    let dir = std::env::temp_dir().join(format!("post-pop3-e2e-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    post_pop3::start(dir.clone()).unwrap();
    let port = fake_pop3().await;

    // A wrong password is turned down at sign-in.
    let bad = upstream::probe(config(port, "nope")).await;
    assert!(bad.map(|r| !r.imap.ok).unwrap_or(true), "wrong password accepted");

    // The gateway's connection test.
    let report = upstream::probe(config(port, "pw")).await.expect("probe");
    assert!(report.imap.ok, "probe: {report:?}");

    // Sync into the gateway's index until the three messages are in.
    let cfg = config(port, "pw");
    let idx = Arc::new(mailindex::Store::open(&dir.join("index"), &cfg.account_id).await.expect("index"));
    let up = upstream::new(cfg, idx.clone()).expect("upstream");
    let mut count = 0i64;
    for _ in 0..40 {
        let (_, res) = up.sync(full()).await;
        res.expect("sync");
        count = sqlx::query_scalar("SELECT COUNT(*) FROM emails").fetch_one(idx.db()).await.unwrap();
        if count == 3 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    assert_eq!(count, 3, "emails in the index");

    // Threading, subjects, attachment and preview came through.
    let rows: Vec<(String, String, String, bool, String)> =
        sqlx::query_as("SELECT id, thread_id, subject, has_attachment, preview FROM emails ORDER BY received_at").fetch_all(idx.db()).await.unwrap();
    println!("{rows:#?}");
    assert_eq!(rows[0].2, "Monday");
    assert_eq!(rows[0].1, rows[2].1, "the reply is in the same thread");
    assert!(rows[1].3, "the PDF is an attachment");
    assert!(rows[1].4.contains("Office closed"), "preview: {}", rows[1].4);
    assert!(rows[0].4.contains("See you at 9"), "preview: {}", rows[0].4);

    // The whole message, dot-unstuffed.
    let mut raw = Vec::new();
    up.fetch_raw(&rows[0].0, &mut raw).await.expect("fetch raw");
    assert!(String::from_utf8_lossy(&raw).contains("\r\n.. and a dot line\r\n"));

    // Flags and moving to the archive.
    up.set_keywords(&[rows[0].0.clone()], &["$seen".to_owned()], &[]).await.expect("seen");
    let archive: String = sqlx::query_scalar("SELECT id FROM mailboxes WHERE role = 'archive'").fetch_one(idx.db()).await.expect("archive folder");
    up.move_emails(&[rows[1].0.clone()], &archive).await.expect("move");
    let (_, res) = up.sync(full()).await;
    res.expect("sync after move");
    let in_archive: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM memberships WHERE mailbox_id = ?").bind(&archive).fetch_one(idx.db()).await.unwrap();
    assert_eq!(in_archive, 1);
    up.close();
}
