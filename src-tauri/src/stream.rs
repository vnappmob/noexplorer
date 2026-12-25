//! Loopback streaming for video and audio previews of providers without presigned URLs (WebDAV,
//! OneDrive, SFTP), ADR-052.
//!
//! `nxr://` (proxy.rs) must answer with a whole body, so a player waits for every piece to
//! download before it gets a byte of it, and a video from a NAS took seconds to start where an S3
//! link plays at once. Here the player gets a plain `http://127.0.0.1:<port>/<token>/…` URL, as it
//! does from S3, and bytes are passed on as they arrive, with the account's login added by the app.
//!
//! The server starts with the first media preview and listens on 127.0.0.1 only. The path carries
//! a random token made at start, so other programs on this computer can't read through it. It
//! serves GET and HEAD with `Range`, one request per connection.
//!
//! Big files (S3 and Azure too) are read ahead over several connections: ahead.rs, ADR-090.

use std::net::Ipv4Addr;

use percent_encoding::percent_decode_str;
use std::sync::Arc;

use tauri::{AppHandle, Manager};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::OnceCell;

use crate::ahead::{self, Film};
use crate::provider::Remote;
use crate::state::AppState;

/// An account's `Remote` by id (the app's accounts; a stand-in in tests).
type Lookup = Arc<dyn Fn(&str) -> Result<Arc<Remote>, String> + Send + Sync>;

/// Pieces read from providers without an open ranged GET (SFTP).
const PIECE: u64 = 1024 * 1024;

static SERVER: OnceCell<(u16, String)> = OnceCell::const_new();

/// Files from this size on are read ahead (ahead.rs): 4K, long, or both. Smaller ones play as they arrive.
const BIG: u64 = 64 << 20;
/// Marks such a URL, with the file's size: another size is another film. Keys are percent-encoded, so it
/// can't be part of one.
const AHEAD: &str = "?ahead=";

/// Whether a video or sound of `size` bytes is read ahead: from providers that take several ranged
/// requests at once.
pub fn reads_ahead(remote: &Remote, size: u64) -> bool {
    size >= BIG && !matches!(remote, Remote::Sftp(_) | Remote::IPhone(_))
}

/// How reading ahead is going for a URL from [`url`], `at` a share of the video (0 to 1); `None` for one that isn't read ahead.
#[tauri::command]
pub fn media_flow(url: String, at: f64) -> Option<ahead::Flow> {
    let path = url.strip_prefix("http://127.0.0.1:").filter(|p| p.contains(AHEAD))?;
    ahead::current(path.splitn(3, '/').nth(2)?).map(|f| f.flow(at))
}

/// The streaming URL for a preview URL from `proxy::url` (same account/container/key path).
pub async fn url(app: &AppHandle, proxy_url: &str, ahead: Option<u64>) -> Result<String, String> {
    let path = proxy_url.strip_prefix(crate::proxy::base()).ok_or("Not a preview URL")?;
    let (port, token) = SERVER
        .get_or_try_init(|| {
            let app = app.clone();
            start(Arc::new(move |account: &str| app.state::<AppState>().remote(Some(account))))
        })
        .await?;
    Ok(format!("http://127.0.0.1:{port}/{token}{path}{}", ahead.map(|n| format!("{AHEAD}{n}")).unwrap_or_default()))
}

/// A video or sound on this computer, for Linux's player: GStreamer fetches http, file and blob links, so
/// `nxr://` never reached the app and nothing local played.
#[tauri::command]
pub async fn local_media_url(app: AppHandle, path: String) -> Result<String, String> {
    url(&app, &crate::proxy::url(crate::proxy::LOCAL, "f", &path), None).await
}

async fn start(lookup: Lookup) -> Result<(u16, String), String> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let token = uuid::Uuid::new_v4().simple().to_string();
    let t = token.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            let Ok((sock, _)) = listener.accept().await else { continue };
            let (lookup, t) = (lookup.clone(), t.clone());
            tauri::async_runtime::spawn(async move {
                let _ = serve(&lookup, sock, &t).await; // a player that hangs up mid-file is normal
            });
        }
    });
    Ok((port, token))
}

/// The request line and `Range` of one request.
struct Req {
    head: bool,
    path: String,
    range: Option<(u64, Option<u64>)>,
}

async fn read_req(sock: &mut BufReader<TcpStream>) -> Option<Req> {
    let mut line = String::new();
    sock.read_line(&mut line).await.ok()?;
    let mut parts = line.split_whitespace();
    let (method, path) = (parts.next()?.to_string(), parts.next()?.to_string());
    let mut range = None;
    for _ in 0..100 {
        let mut h = String::new();
        if sock.read_line(&mut h).await.ok()? == 0 || h.trim().is_empty() {
            break;
        }
        if let Some((name, value)) = h.split_once(':')
            && name.trim().eq_ignore_ascii_case("range")
        {
            range = crate::proxy::parse_range(value.trim());
        }
    }
    matches!(method.as_str(), "GET" | "HEAD").then_some(Req { head: method == "HEAD", path, range })
}

/// Same-length comparison that doesn't stop at the first difference.
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |d, (x, y)| d | (x ^ y)) == 0
}

/// What goes back to the player: status, `Content-Range`, length, and how much of the upstream
/// body to skip first (a server that ignored `Range` sends from byte 0).
#[derive(Debug, PartialEq)]
struct Plan {
    partial: bool,
    first: u64,
    last: Option<u64>,
    total: Option<u64>,
    skip: u64,
}

impl Plan {
    /// From the upstream answer: 206 with `Content-Range`, or 200 with the whole file.
    fn of(asked: Option<(u64, Option<u64>)>, status: u16, content_range: Option<&str>, len: Option<u64>) -> Plan {
        if status == 206 {
            // "bytes 100-199/1000"
            let cr = content_range.and_then(|s| s.strip_prefix("bytes ")).unwrap_or("");
            let (span, total) = cr.split_once('/').unwrap_or(("", "*"));
            let (a, b) = span.split_once('-').unwrap_or(("", ""));
            let first = a.parse().unwrap_or(asked.map_or(0, |r| r.0));
            let last = b.parse().ok().or_else(|| len.map(|l| first + l - 1));
            return Plan { partial: true, first, last, total: total.parse().ok(), skip: 0 };
        }
        match (asked, len) {
            (Some((start, end)), Some(total)) if total > 0 => {
                let last = end.unwrap_or(total - 1).min(total - 1);
                Plan { partial: true, first: start, last: Some(last), total: Some(total), skip: start }
            }
            _ => Plan { partial: false, first: 0, last: len.and_then(|l| l.checked_sub(1)), total: len, skip: 0 },
        }
    }

    fn len(&self) -> Option<u64> {
        self.last.map(|l| (l + 1).saturating_sub(self.first))
    }

    fn head(&self, mime: &str) -> String {
        let mut h = format!(
            "HTTP/1.1 {}\r\nContent-Type: {mime}\r\nAccept-Ranges: bytes\r\nCache-Control: no-store\r\nConnection: close\r\n",
            if self.partial { "206 Partial Content" } else { "200 OK" }
        );
        if let Some(n) = self.len() {
            h += &format!("Content-Length: {n}\r\n");
        }
        if self.partial {
            let total = self.total.map_or("*".into(), |t| t.to_string());
            let last = self.last.map_or("*".into(), |l| l.to_string());
            h += &format!("Content-Range: bytes {}-{last}/{total}\r\n", self.first);
        }
        h + "\r\n"
    }
}

async fn serve(lookup: &Lookup, sock: TcpStream, token: &str) -> std::io::Result<()> {
    let mut sock = BufReader::new(sock);
    let req = tokio::time::timeout(std::time::Duration::from_secs(10), read_req(&mut sock)).await.ok().flatten();
    let mut sock = sock.into_inner();
    let Some(req) = req else {
        return sock.write_all(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n").await;
    };
    let (path, big) = match req.path.split_once(AHEAD) {
        Some((p, _)) => (p, true),
        None => (req.path.as_str(), false),
    };
    let id = req.path.trim_start_matches('/').split_once('/').map_or("", |p| p.1);
    let mut parts = path.trim_start_matches('/').splitn(4, '/');
    let dec = |s: Option<&str>| percent_decode_str(s.unwrap_or("")).decode_utf8_lossy().into_owned();
    if !same(parts.next().unwrap_or(""), token) {
        return sock.write_all(b"HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n").await;
    }
    let (account, container, key) = (dec(parts.next()), dec(parts.next()), dec(parts.next()));
    let mime = crate::util::view_mime(&key);
    if account == crate::proxy::LOCAL {
        return local(&mut sock, &req, &key, &mime).await;
    }
    if big && let Some(film) = film(lookup, id, &account, &container, &key).await {
        return play(&film, &mut sock, &req, &mime).await;
    }
    if let Err(e) = relay(lookup, &mut sock, &req, &account, &container, &key, &mime).await {
        // Only reached before the head went out: errors after it are the player hanging up.
        let msg = e.replace(['\r', '\n'], " ");
        let res = format!(
            "HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\n\r\n{msg}",
            msg.len()
        );
        let _ = sock.write_all(res.as_bytes()).await;
    }
    Ok(())
}

/// The film behind `id`, opened if it isn't the current one. `None` when the server doesn't do ranged
/// requests (each piece would send the whole file): it's relayed as it comes, then.
async fn film(lookup: &Lookup, id: &str, account: &str, container: &str, key: &str) -> Option<Arc<Film>> {
    static OPENING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _one = OPENING.lock().await; // a player's first two requests come together
    if let Some(f) = ahead::current(id) {
        return Some(f);
    }
    let remote = lookup(account).ok()?;
    let total = match remote.get_range(key, 0, Some(0)).await {
        Ok(Some(r)) => {
            let total = r.headers().get(reqwest::header::CONTENT_RANGE)?.to_str().ok()?.rsplit('/').next()?.parse();
            (r.status() == reqwest::StatusCode::PARTIAL_CONTENT).then_some(total.ok()?)?
        }
        Ok(None) => remote.read_range(container, key, 0, Some(0), 1).await.ok()?.1?,
        Err(_) => return None,
    };
    let (container, key) = (container.to_string(), key.to_string());
    let fetch: ahead::Fetch = Arc::new(move |first, last| {
        let (remote, container, key) = (remote.clone(), container.clone(), key.clone());
        Box::pin(
            async move { remote.read_range(&container, &key, first, Some(last), last - first + 1).await.map(|r| r.0) },
        )
    });
    let film = Film::new(total, fetch);
    ahead::keep(id, &film);
    Some(film)
}

/// What a connection gets at once, and bytes a second after that (400 Mbps: more than any video needs).
const BURST: u64 = 8 << 20;
const PLAYER_BPS: f64 = 50e6;

/// Answers the player from the film's pieces.
async fn play(film: &Arc<Film>, sock: &mut TcpStream, req: &Req, mime: &str) -> std::io::Result<()> {
    let start = req.range.map_or(0, |r| r.0);
    if start >= film.total {
        let h = format!(
            "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
            film.total
        );
        return sock.write_all(h.as_bytes()).await;
    }
    let plan = Plan::of(req.range, 200, None, Some(film.total));
    sock.write_all(plan.head(mime).as_bytes()).await?;
    let (Some(last), false) = (plan.last, req.head) else { return Ok(()) };
    let reader = film.reader(start);
    let mut at = start;
    let opened = std::time::Instant::now();
    while at <= last {
        // Given everything at once, WebKit takes 130 MB in a fifth of a second, hangs up and keeps 5 of them.
        let due = (at - start).saturating_sub(BURST) as f64 / PLAYER_BPS;
        if let Some(early) = std::time::Duration::from_secs_f64(due).checked_sub(opened.elapsed()) {
            tokio::time::sleep(early).await;
        }
        // The head is out: on an error the player sees a short body and asks again.
        let Ok(mut b) = reader.read(at).await else { break };
        b.truncate((last + 1 - at) as usize);
        sock.write_all(&b).await?;
        at += b.len() as u64;
    }
    Ok(())
}

/// A file on this computer. Videos and sounds only: nothing else is asked for here, so nothing else is given.
async fn local(sock: &mut TcpStream, req: &Req, path: &str, mime: &str) -> std::io::Result<()> {
    use tokio::io::{AsyncReadExt, AsyncSeekExt};
    let refuse = |status: &str, more: String| {
        format!("HTTP/1.1 {status}\r\n{more}Connection: close\r\nContent-Length: 0\r\n\r\n")
    };
    if !mime.starts_with("video/") && !mime.starts_with("audio/") {
        return sock.write_all(refuse("403 Forbidden", String::new()).as_bytes()).await;
    }
    let opened = async {
        let f = tokio::fs::File::open(path).await?;
        let m = f.metadata().await?;
        if m.is_file() { Ok((f, m.len())) } else { Err(std::io::ErrorKind::InvalidInput.into()) }
    };
    let Ok::<_, std::io::Error>((mut f, total)) = opened.await else {
        return sock.write_all(refuse("404 Not Found", String::new()).as_bytes()).await;
    };
    let start = req.range.map_or(0, |r| r.0);
    if req.range.is_some_and(|(a, b)| a >= total || b.is_some_and(|b| b < a)) {
        let size = format!("Content-Range: bytes */{total}\r\n");
        return sock.write_all(refuse("416 Range Not Satisfiable", size).as_bytes()).await;
    }
    let plan = Plan::of(req.range, 200, None, Some(total));
    let len = plan.len().unwrap_or(0);
    f.seek(std::io::SeekFrom::Start(start)).await?;
    let mut head = plan.head(mime);
    if plan.len().is_none() {
        head = head.replacen("\r\n\r\n", "\r\nContent-Length: 0\r\n\r\n", 1); // an empty file
    }
    sock.write_all(head.as_bytes()).await?;
    if !req.head {
        tokio::io::copy_buf(&mut BufReader::with_capacity(256 * 1024, f.take(len)), sock).await?;
    }
    Ok(())
}

/// Reads from the provider and writes to the player. `Err` only before anything was written.
async fn relay(
    lookup: &Lookup,
    sock: &mut TcpStream,
    req: &Req,
    account: &str,
    container: &str,
    key: &str,
    mime: &str,
) -> Result<(), String> {
    let remote = lookup(account)?;
    let (start, end) = req.range.unwrap_or((0, None));
    if let Some(mut r) = remote.get_range(key, start, end).await? {
        let cr = r.headers().get(reqwest::header::CONTENT_RANGE).and_then(|v| v.to_str().ok()).map(str::to_string);
        let plan = Plan::of(req.range, r.status().as_u16(), cr.as_deref(), r.content_length());
        if sock.write_all(plan.head(mime).as_bytes()).await.is_err() || req.head {
            return Ok(());
        }
        let (mut skip, mut left) = (plan.skip, plan.len());
        while let Ok(Some(chunk)) = r.chunk().await {
            let from = skip.min(chunk.len() as u64) as usize;
            skip -= from as u64;
            let take = left.map_or(chunk.len() - from, |l| (chunk.len() - from).min(l as usize));
            if take > 0 && sock.write_all(&chunk[from..from + take]).await.is_err() {
                break;
            }
            left = left.map(|l| l - take as u64);
            if left == Some(0) {
                break;
            }
        }
        return Ok(());
    }
    // No open GET (SFTP): read pieces in turn.
    let (first, total) = remote.read_range(container, key, start, end.map(|e| e.min(start + PIECE - 1)), PIECE).await?;
    let total = total.ok_or("The server didn't say how big the file is")?;
    let plan = Plan::of(req.range.or(Some((0, None))), 200, None, Some(total));
    let plan = Plan { partial: req.range.is_some(), skip: 0, ..plan };
    if sock.write_all(plan.head(mime).as_bytes()).await.is_err() || req.head {
        return Ok(());
    }
    let Some(last) = plan.last else { return Ok(()) }; // an empty file
    let (mut at, mut piece) = (start, first);
    loop {
        let keep = piece.len().min((last + 1).saturating_sub(at) as usize);
        if keep == 0 || sock.write_all(&piece[..keep]).await.is_err() {
            return Ok(());
        }
        at += keep as u64;
        if at > last {
            return Ok(());
        }
        piece = match remote.read_range(container, key, at, Some(last.min(at + PIECE - 1)), PIECE).await {
            Ok((p, _)) => p,
            Err(_) => return Ok(()), // the head is out; the player sees a short body and asks again
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plans_follow_the_upstream_answer() {
        // 206 passes through.
        let p = Plan::of(Some((100, None)), 206, Some("bytes 100-999/1000"), Some(900));
        assert_eq!(p, Plan { partial: true, first: 100, last: Some(999), total: Some(1000), skip: 0 });
        let h = p.head("video/mp4");
        assert!(h.starts_with("HTTP/1.1 206") && h.contains("Content-Range: bytes 100-999/1000\r\n"));
        assert!(h.contains("Content-Length: 900\r\n"));
        // A server that ignored Range: skip to the start, stop at the end asked for.
        let p = Plan::of(Some((100, Some(199))), 200, None, Some(1000));
        assert_eq!(p, Plan { partial: true, first: 100, last: Some(199), total: Some(1000), skip: 100 });
        assert_eq!(p.len(), Some(100));
        // No Range asked: the whole file.
        let p = Plan::of(None, 200, None, Some(1000));
        assert_eq!(p, Plan { partial: false, first: 0, last: Some(999), total: Some(1000), skip: 0 });
        assert!(p.head("video/mp4").starts_with("HTTP/1.1 200 OK"));
    }

    #[test]
    fn tokens_compare_whole() {
        assert!(same("abc", "abc"));
        assert!(!same("abc", "abd"));
        assert!(!same("abc", "ab"));
    }

    /// What Linux's player gets for a file on this computer.
    #[tokio::test]
    async fn local_media_streams_in_ranges() {
        let dir = std::env::temp_dir().join(format!("noexplorer-ut-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let body: Vec<u8> = (0..700_000u32).map(|i| (i % 251) as u8).collect();
        let make = |name: &str, b: &[u8]| {
            let p = dir.join(name);
            std::fs::write(&p, b).unwrap();
            p.to_str().unwrap().to_string()
        };
        let (film, secret) = (make("Kỳ nghỉ 100% #1?.mp4", &body), make("id_rsa.txt", b"secret"));
        let empty = make("empty.mp4", b"");
        let (port, token) = start(Arc::new(|_: &str| Err("no account".into()))).await.unwrap();
        let at = |token: &str, path: &str| {
            let u = crate::proxy::url(crate::proxy::LOCAL, "f", path);
            format!("http://127.0.0.1:{port}/{token}{}", u.strip_prefix(crate::proxy::base()).unwrap())
        };
        let http = crate::webdav::http();
        let get = |url: String, range: &'static str| {
            let r = http.get(url);
            if range.is_empty() { r } else { r.header("Range", range) }.send()
        };
        let r = get(at(&token, &film), "").await.unwrap();
        assert_eq!((r.status().as_u16(), r.headers()["content-type"].to_str().unwrap()), (200, "video/mp4"));
        assert_eq!(r.bytes().await.unwrap(), body);
        let r = get(at(&token, &film), "bytes=699990-").await.unwrap();
        assert_eq!(r.status(), 206);
        assert_eq!(r.headers()["content-range"], "bytes 699990-699999/700000");
        assert_eq!(r.bytes().await.unwrap(), body[699_990..]);
        assert_eq!(get(at(&token, &film), "bytes=5-9").await.unwrap().bytes().await.unwrap(), body[5..10]);
        assert_eq!(get(at(&token, &film), "bytes=700000-").await.unwrap().status(), 416);
        assert_eq!(get(at(&token, &film), "bytes=9-5").await.unwrap().status(), 416);
        assert_eq!(get(at(&token, &empty), "").await.unwrap().bytes().await.unwrap().len(), 0);
        assert_eq!(http.head(at(&token, &film)).send().await.unwrap().headers()["content-length"], "700000");
        // Only media, only with the token, only files that are there.
        assert_eq!(get(at(&token, &secret), "").await.unwrap().status(), 403);
        assert_eq!(get(at("wrong", &film), "").await.unwrap().status(), 403);
        assert_eq!(get(at(&token, &format!("{film}.mp4")), "").await.unwrap().status(), 404);
        for ext in [
            "mp4", "m4v", "mov", "webm", "ogv", "mp3", "wav", "m4a", "aac", "ogg", "oga", "flac", "opus", "m4b",
            "aiff", "3gp",
        ] {
            let r = get(at(&token, &make(&format!("a.{ext}"), b"x")), "").await.unwrap();
            assert_eq!(r.status(), 200, "{ext}");
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    async fn r_total(http: &reqwest::Client, url: &str) -> u64 {
        let r = http.get(url).header("Range", "bytes=0-0").send().await.unwrap();
        r.headers()["content-range"].to_str().unwrap().rsplit('/').next().unwrap().parse().unwrap()
    }

    /// End to end against a WebDAV server: `NOEXPLORER_TEST_DAV_URL=http://127.0.0.1:8090
    /// NOEXPLORER_TEST_DAV_USER=… NOEXPLORER_TEST_DAV_PASS=… NOEXPLORER_TEST_DAV_KEY=videos/test.mov
    /// cargo test stream_webdav -- --ignored --nocapture`. Prints the URL for players to try.
    #[tokio::test]
    #[ignore]
    async fn stream_webdav() {
        use crate::config::{Profile, ProviderKind};
        let env = |k: &str| std::env::var(k).unwrap();
        // With NOEXPLORER_TEST_DAV_BUCKET it's an S3 server instead.
        let bucket = std::env::var("NOEXPLORER_TEST_DAV_BUCKET").ok();
        let p = Profile {
            id: "dav".into(),
            kind: if bucket.is_some() { ProviderKind::S3 } else { ProviderKind::Webdav },
            endpoint: env("NOEXPLORER_TEST_DAV_URL"),
            access_key: env("NOEXPLORER_TEST_DAV_USER"),
            secret_key: env("NOEXPLORER_TEST_DAV_PASS"),
            ..Default::default()
        };
        let remote = Arc::new(Remote::new(&p));
        let (port, token) = start(Arc::new(move |_: &str| Ok(remote.clone()))).await.unwrap();
        let key = env("NOEXPLORER_TEST_DAV_KEY");
        let box_ = bucket.as_deref().unwrap_or("Files");
        let url = format!("http://127.0.0.1:{port}/{token}/dav/{box_}/{key}");
        println!("STREAM {url}");
        let http = crate::webdav::http();
        let r = http.get(&url).header("Range", "bytes=0-1").send().await.unwrap();
        assert_eq!(r.status(), 206);
        assert_eq!(r.bytes().await.unwrap().len(), 2);
        let bad = format!("http://127.0.0.1:{port}/wrong/dav/{box_}/{key}");
        assert_eq!(http.get(&bad).send().await.unwrap().status(), 403);
        // The same file read ahead, whole and in order; its flow as JSON for a page that tests pace.ts.
        let size = r_total(&http, &url).await;
        let big = format!("{url}{AHEAD}{size}");
        println!("AHEAD {big}");
        let secs: u64 = std::env::var("NOEXPLORER_TEST_STREAM_SECS").ok().and_then(|s| s.parse().ok()).unwrap_or(0);
        if secs == 0 {
            let mut both = vec![];
            for (name, url) in [("one connection", &url), ("read ahead", &big)] {
                let t = std::time::Instant::now();
                let b = http.get(url).send().await.unwrap().bytes().await.unwrap();
                println!("{name}: {:.0} Mbps", b.len() as f64 * 8e-6 / t.elapsed().as_secs_f64());
                both.push(b);
            }
            assert!(both[0] == both[1], "the same bytes");
        }
        let flows = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        println!("FLOW http://127.0.0.1:{}/", flows.local_addr().unwrap().port());
        tokio::spawn(async move {
            loop {
                let (sock, _) = flows.accept().await.unwrap();
                let mut sock = BufReader::new(sock);
                let path = read_req(&mut sock).await.map(|r| r.path).unwrap_or_default();
                let at = path.rsplit('=').next().and_then(|s| s.parse().ok()).unwrap_or(0.0);
                let body = serde_json::to_string(&media_flow(big.clone(), at)).unwrap();
                let head = "HTTP/1.1 200 OK\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n";
                let res = format!("{head}Content-Length: {}\r\n\r\n{body}", body.len());
                let _ = sock.into_inner().write_all(res.as_bytes()).await;
            }
        });
        tokio::time::sleep(std::time::Duration::from_secs(secs)).await; // time for an outside player
    }
}
