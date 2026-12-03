//! Nextcloud Client Push (notify_push): the server tells signed-in clients over a WebSocket when one
//! of their files changed, so sync can fetch server changes at once instead of on its timer
//! (ADR-059). The WebSocket is a minimal RFC 6455 client over the account's own reqwest connection
//! (`Response::upgrade`), so pinned certificates and proxies apply and no WebSocket crate is needed:
//! notify_push only sends short text frames and pings.
//!
//! Protocol: after connecting, the client sends the user name and the (app) password as two text
//! messages; the server answers "authenticated" (or "err: …"), then sends "notify_file" whenever a
//! file the user can see changed, plus "notify_activity" / "notify_notification", ignored here.

use std::hash::{BuildHasher, Hasher};
use std::time::Duration;

use base64::Engine as _;
use sha1::{Digest, Sha1};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};

/// No frame for this long: send a ping. No answer by the next one: the connection is dead (a laptop
/// that slept, a changed network), so it's dropped and made again.
const IDLE: Duration = Duration::from_secs(120);
/// Frames bigger than this aren't something notify_push sends.
const MAX_FRAME: u64 = 1 << 20;

const TEXT: u8 = 0x1;
const CLOSE: u8 = 0x8;
const PING: u8 = 0x9;
const PONG: u8 = 0xA;

/// Random bytes for the handshake key and frame masks, seeded by the OS (no extra crate).
fn random<const N: usize>() -> [u8; N] {
    let mut out = [0u8; N];
    for chunk in out.chunks_mut(8) {
        let mut h = std::collections::hash_map::RandomState::new().build_hasher();
        h.write_u64(0);
        chunk.copy_from_slice(&h.finish().to_le_bytes()[..chunk.len()]);
    }
    out
}

/// The value the server must answer for `key` (RFC 6455 §4.2.2).
fn accept_for(key: &str) -> String {
    let mut h = Sha1::new();
    h.update(key.as_bytes());
    h.update(b"258EAFA5-E914-47DA-95CA-C5AB0DC85B11");
    base64::engine::general_purpose::STANDARD.encode(h.finalize())
}

/// Is the push endpoint on the account's own server (credentials are sent to it)? Same host, and
/// TLS whenever the account uses it. The port may differ (notify_push can listen on its own).
pub fn same_server(ws: &str, server: &str) -> bool {
    let (Ok(w), Ok(s)) = (reqwest::Url::parse(ws), reqwest::Url::parse(server)) else { return false };
    let scheme_ok = match s.scheme() {
        "https" => w.scheme() == "wss",
        "http" => w.scheme() == "ws" || w.scheme() == "wss",
        _ => false,
    };
    scheme_ok && w.host_str().is_some() && w.host_str() == s.host_str()
}

/// One client frame: final, masked (clients must mask).
fn frame(op: u8, payload: &[u8]) -> Vec<u8> {
    let mut out = vec![0x80 | op];
    let n = payload.len();
    match n {
        0..=125 => out.push(0x80 | n as u8),
        126..=0xFFFF => {
            out.push(0x80 | 126);
            out.extend_from_slice(&(n as u16).to_be_bytes());
        }
        _ => {
            out.push(0x80 | 127);
            out.extend_from_slice(&(n as u64).to_be_bytes());
        }
    }
    let mask: [u8; 4] = random();
    out.extend_from_slice(&mask);
    out.extend(payload.iter().enumerate().map(|(i, b)| b ^ mask[i % 4]));
    out
}

/// Reads one frame: (opcode, payload). Fragments of a message come as frames of their own; text
/// continuation (opcode 0) is returned as is and treated like text by the caller.
async fn read_frame<R: AsyncRead + Unpin>(r: &mut R) -> std::io::Result<(u8, Vec<u8>)> {
    let mut head = [0u8; 2];
    r.read_exact(&mut head).await?;
    let op = head[0] & 0x0F;
    let masked = head[1] & 0x80 != 0;
    let mut n = u64::from(head[1] & 0x7F);
    if n == 126 {
        let mut b = [0u8; 2];
        r.read_exact(&mut b).await?;
        n = u64::from(u16::from_be_bytes(b));
    } else if n == 127 {
        let mut b = [0u8; 8];
        r.read_exact(&mut b).await?;
        n = u64::from_be_bytes(b);
    }
    if n > MAX_FRAME {
        return Err(std::io::Error::other("frame too big"));
    }
    let mut mask = [0u8; 4];
    if masked {
        r.read_exact(&mut mask).await?;
    }
    let mut payload = vec![0u8; n as usize];
    r.read_exact(&mut payload).await?;
    if masked {
        payload.iter_mut().enumerate().for_each(|(i, b)| *b ^= mask[i % 4]);
    }
    Ok((op, payload))
}

/// What a text message from notify_push means.
#[derive(Debug, PartialEq)]
pub enum Said {
    Authenticated,
    /// A file the user can see changed ("notify_file", or "notify_file_id [..]").
    FileChanged,
    Refused(String),
    Other,
}

pub fn parse(text: &str) -> Said {
    let t = text.trim();
    if t == "authenticated" {
        Said::Authenticated
    } else if t == "notify_file" || t.starts_with("notify_file_id") {
        Said::FileChanged
    } else if let Some(e) = t.strip_prefix("err:") {
        Said::Refused(e.trim().chars().take(200).collect())
    } else {
        Said::Other
    }
}

/// Connects to `ws_url`, signs in as `user`, and calls `changed` for each file change until the
/// connection ends. `ready` is called once signed in (to catch up with what happened before).
/// Returns why it ended; it never returns Ok while the connection lives.
pub async fn listen(
    http: &reqwest::Client,
    ws_url: &str,
    user: &str,
    password: &str,
    mut ready: impl FnMut(),
    mut changed: impl FnMut(),
) -> Result<(), String> {
    let url = ws_url.replacen("wss://", "https://", 1).replacen("ws://", "http://", 1);
    let key = base64::engine::general_purpose::STANDARD.encode(random::<16>());
    let r = http
        .get(&url)
        .header("Connection", "Upgrade")
        .header("Upgrade", "websocket")
        .header("Sec-WebSocket-Version", "13")
        .header("Sec-WebSocket-Key", &key)
        .send()
        .await
        .map_err(|e| format!("push: {e}"))?;
    if r.status() != reqwest::StatusCode::SWITCHING_PROTOCOLS {
        return Err(format!("push: HTTP {}", r.status().as_u16()));
    }
    let accepted = r.headers().get("sec-websocket-accept").and_then(|v| v.to_str().ok()) == Some(&accept_for(&key));
    if !accepted {
        return Err("push: not a WebSocket answer".into());
    }
    let mut io = r.upgrade().await.map_err(|e| format!("push: {e}"))?;
    io.write_all(&frame(TEXT, user.as_bytes())).await.map_err(|e| e.to_string())?;
    io.write_all(&frame(TEXT, password.as_bytes())).await.map_err(|e| e.to_string())?;
    io.flush().await.map_err(|e| e.to_string())?;
    let mut pinged = false;
    loop {
        let (op, payload) = match tokio::time::timeout(IDLE, read_frame(&mut io)).await {
            Ok(r) => r.map_err(|e| format!("push: {e}"))?,
            Err(_) if pinged => return Err("push: no answer".into()),
            Err(_) => {
                io.write_all(&frame(PING, b"")).await.map_err(|e| e.to_string())?;
                pinged = true;
                continue;
            }
        };
        pinged = false;
        match op {
            PING => io.write_all(&frame(PONG, &payload)).await.map_err(|e| e.to_string())?,
            CLOSE => return Err("push: closed by the server".into()),
            TEXT | 0 => match parse(&String::from_utf8_lossy(&payload)) {
                Said::Authenticated => ready(),
                Said::FileChanged => changed(),
                Said::Refused(e) => return Err(format!("push: {e}")),
                Said::Other => {}
            },
            _ => {} // pong, binary
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn handshake_accept_matches_the_rfc_example() {
        assert_eq!(accept_for("dGhlIHNhbXBsZSBub25jZQ=="), "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
    }

    #[tokio::test]
    async fn frames_round_trip_masked_and_long() {
        for n in [0usize, 5, 125, 126, 70_000] {
            let payload: Vec<u8> = (0..n).map(|i| (i % 251) as u8).collect();
            let f = frame(TEXT, &payload);
            let (op, got) = read_frame(&mut f.as_slice()).await.unwrap();
            assert_eq!((op, got), (TEXT, payload));
        }
    }

    /// A tiny notify_push: handshake, checks the sign-in, says "authenticated", reports one change,
    /// then closes.
    #[tokio::test]
    async fn listens_to_a_push_server() {
        use tokio::io::AsyncBufReadExt;
        let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = server.local_addr().unwrap().port();
        let serve = tokio::spawn(async move {
            let (sock, _) = server.accept().await.unwrap();
            let mut sock = tokio::io::BufReader::new(sock);
            let mut key = String::new();
            loop {
                let mut line = String::new();
                sock.read_line(&mut line).await.unwrap();
                if let Some(k) = line.to_ascii_lowercase().strip_prefix("sec-websocket-key:") {
                    key = line[line.len() - k.len()..].trim().to_string();
                }
                if line == "\r\n" {
                    break;
                }
            }
            let answer = format!(
                "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {}\r\n\r\n",
                accept_for(&key)
            );
            sock.write_all(answer.as_bytes()).await.unwrap();
            let (_, user) = read_frame(&mut sock).await.unwrap();
            let (_, pass) = read_frame(&mut sock).await.unwrap();
            assert_eq!((user.as_slice(), pass.as_slice()), (&b"dev"[..], &b"app-password"[..]));
            // Server frames aren't masked.
            for msg in ["authenticated", "notify_activity", "notify_file"] {
                let mut f = vec![0x80 | TEXT, msg.len() as u8];
                f.extend_from_slice(msg.as_bytes());
                sock.write_all(&f).await.unwrap();
            }
            sock.write_all(&[0x80 | CLOSE, 0]).await.unwrap();
        });
        let (mut ready, mut changed) = (0, 0);
        let r = listen(
            &crate::webdav::http(),
            &format!("ws://127.0.0.1:{port}/push/ws"),
            "dev",
            "app-password",
            || ready += 1,
            || changed += 1,
        )
        .await;
        serve.await.unwrap();
        assert_eq!(r.unwrap_err(), "push: closed by the server");
        assert_eq!((ready, changed), (1, 1));
    }

    #[test]
    fn messages_and_servers() {
        assert_eq!(parse("authenticated"), Said::Authenticated);
        assert_eq!(parse("notify_file"), Said::FileChanged);
        assert_eq!(parse("notify_file_id [12,13]"), Said::FileChanged);
        assert_eq!(parse("err: Invalid credentials"), Said::Refused("Invalid credentials".into()));
        assert_eq!(parse("notify_activity"), Said::Other);
        assert!(same_server("wss://cloud.example.com/push/ws", "https://cloud.example.com/nc"));
        assert!(same_server("wss://cloud.example.com:7867/ws", "https://cloud.example.com"));
        assert!(!same_server("ws://cloud.example.com/push/ws", "https://cloud.example.com"), "never drop TLS");
        assert!(!same_server("wss://evil.example.net/ws", "https://cloud.example.com"));
        assert!(same_server("ws://localhost:8080/push/ws", "http://localhost:8080"));
        assert_ne!(random::<16>(), random::<16>());
    }
}
