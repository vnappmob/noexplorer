//! `nxr://` — streams remote files to the webview for previews when a provider has no presigned
//! URLs (WebDAV needs an auth header that `<img>`/`<video>` can't send). ADR-026.
//!
//! URL: `nxr://localhost/<account>/<container>/<key>` (`http://nxr.localhost/…` on Windows, where
//! WebView2 serves custom schemes over http). Honors `Range` so video can seek: ranged answers are
//! capped at [`RANGE_CAP`] (the player asks for the rest, and the next piece of a remote file is
//! already on its way: [`Ahead`]), whole-file answers at [`WHOLE_CAP`].
//!
//! Local files come through here too (`nxr://localhost/~local/f/<path>`, built in `files.ts`),
//! instead of Tauri's asset protocol: that one answers from a worker thread, see [`respond`].
//! Grid thumbnails are `nxr://localhost/~thumb/…` (thumbs.rs), and pictures the webview may not know
//! (HEIC, TIFF, AVIF, camera RAW) are `nxr://localhost/~img/<account|~local>/<container>/<key>?<size>-<modified>`:
//! the whole picture as a JPEG, or a PNG when it has transparency. What an HTML page shows from its own
//! folder is `nxr://localhost/~page/<id>/<path>` (webpage.rs).

use std::sync::Mutex;

use percent_encoding::percent_decode_str;
use tauri::http::{Request, Response, StatusCode, header};
use tauri::{AppHandle, Manager};

use crate::state::AppState;

const RANGE_CAP: u64 = 4 * 1024 * 1024;
const WHOLE_CAP: u64 = 512 * 1024 * 1024;
/// The next piece of the remote file a player is streaming, fetched while it plays this one. Without
/// it each piece waits for a whole round of downloading, so a slower server (a NAS at home) stalls
/// the video where a presigned S3 link streams. One preview plays at a time, so one slot is enough.
/// A read of up to `RANGE_CAP` bytes and the file's size, running in the background.
type Piece = tauri::async_runtime::JoinHandle<Result<(Vec<u8>, Option<u64>), String>>;

struct Ahead {
    file: String,
    start: u64,
    task: Piece,
}
static AHEAD: Mutex<Option<Ahead>> = Mutex::new(None);

/// The read-ahead for `file` from `start`, if that's what is waiting; anything else is stopped.
fn ahead(file: &str, start: u64) -> Option<Piece> {
    let a = AHEAD.lock().unwrap().take()?;
    if a.file == file && a.start == start {
        return Some(a.task);
    }
    a.task.abort();
    None
}

/// The account segment of local-file URLs (account ids are UUIDs, so it can't collide).
pub const LOCAL: &str = "~local";

/// Answers a request on the main thread. WebKit stops a request there when its `<img>`/`<video>`
/// goes away (the grid drops tiles as it scrolls), and wry only checks "still running?" right
/// before it answers. Answered from a worker, a request stopped in between makes WebKit throw an
/// Objective-C exception, and with `panic = "abort"` that kills the app (crash in 0.4.12). On the
/// main thread the check and the answer can't be split by a stop.
pub fn respond(app: &AppHandle, responder: tauri::UriSchemeResponder, res: Response<Vec<u8>>) {
    let t = std::time::Instant::now();
    let bytes = res.body().len();
    let _ = app.run_on_main_thread(move || {
        // How long answers wait for the main thread (busy = scrolling, a drag, a dialog…).
        crate::perf::span("nxr_main_wait", "", t, serde_json::json!({ "bytes": bytes }));
        responder.respond(res)
    });
}

/// Where `nxr://` URLs start (WebView2 serves custom schemes over http).
pub fn base() -> &'static str {
    if cfg!(windows) { "http://nxr.localhost" } else { "nxr://localhost" }
}

/// The preview URL for a remote file.
pub fn url(account: &str, container: &str, key: &str) -> String {
    let base = base();
    let enc = crate::webdav::enc;
    let key = key.split('/').map(enc).collect::<Vec<_>>().join("/");
    format!("{base}/{}/{}/{key}", enc(account), enc(container))
}

/// `bytes=a-b` / `bytes=a-` → (a, Some(b) / None).
pub(crate) fn parse_range(v: &str) -> Option<(u64, Option<u64>)> {
    let (a, b) = v.strip_prefix("bytes=")?.split_once('-')?;
    Some((a.trim().parse().ok()?, b.trim().parse().ok()))
}

pub async fn handle(app: AppHandle, req: Request<Vec<u8>>) -> Response<Vec<u8>> {
    // The page's origin differs from nxr://, so fetch() needs CORS (a Range header preflights).
    if req.method() == tauri::http::Method::OPTIONS {
        return Response::builder()
            .status(StatusCode::NO_CONTENT)
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS")
            .header(header::ACCESS_CONTROL_ALLOW_HEADERS, "Range")
            .body(vec![])
            .unwrap();
    }
    let t = std::time::Instant::now();
    let r = serve(&app, &req).await;
    let path = req.uri().path();
    let what = match path {
        p if p.starts_with("/~thumb/") => "nxr_thumb",
        p if p.starts_with("/~img/") => "nxr_img",
        _ => "nxr_file",
    };
    let account = path.trim_start_matches('/').split('/').nth(usize::from(what != "nxr_file")).unwrap_or("");
    let account = percent_decode_str(account).decode_utf8_lossy();
    crate::perf::span(
        what,
        &account,
        t,
        serde_json::json!({ "ok": r.is_ok(), "range": req.headers().contains_key(header::RANGE) }),
    );
    match r {
        Ok(r) => r,
        Err(e) => Response::builder()
            .status(StatusCode::BAD_GATEWAY)
            // The page may read why (fetch() hides the body of an answer without this).
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
            .body(e.into_bytes())
            .unwrap(),
    }
}

async fn serve(app: &AppHandle, req: &Request<Vec<u8>>) -> Result<Response<Vec<u8>>, String> {
    let path = req.uri().path().trim_start_matches('/');
    let dec = |s: Option<&str>| percent_decode_str(s.unwrap_or("")).decode_utf8_lossy().into_owned();
    if let Some(rest) = path.strip_prefix("~thumb/") {
        let mut parts = rest.splitn(3, '/');
        let (account, container, key) = (dec(parts.next()), dec(parts.next()), dec(parts.next()));
        let stamp = req.uri().query().unwrap_or("");
        let b = crate::thumbs::get(app, &account, &container, &key, stamp).await?;
        // The URL carries the file's size and modified time, so a cached answer never goes stale.
        return Response::builder()
            .header(header::CONTENT_TYPE, crate::thumbs::mime(&b))
            .header(header::CACHE_CONTROL, "max-age=31536000, immutable")
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .body(b.to_vec())
            .map_err(|e| e.to_string());
    }
    if let Some(rest) = path.strip_prefix("~img/") {
        let mut parts = rest.splitn(3, '/');
        let (account, container, key) = (dec(parts.next()), dec(parts.next()), dec(parts.next()));
        let stamp = req.uri().query().unwrap_or("");
        let b = crate::thumbs::full(app, &account, &container, &key, stamp).await?;
        let mut res = Response::builder()
            .header(header::CONTENT_TYPE, crate::thumbs::mime(&b))
            .header(header::CACHE_CONTROL, "no-store")
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(header::ACCESS_CONTROL_EXPOSE_HEADERS, "X-Picture");
        if crate::media::is_raw(&key) {
            // Not the RAW developed: what the camera stored in it, often smaller than the photo.
            res = res.header("X-Picture", "stored-preview");
        }
        return res.body(b.to_vec()).map_err(|e| e.to_string());
    }
    if let Some(rest) = path.strip_prefix("~epub/") {
        let (id, part) = rest.split_once('/').ok_or("Not a part of a book")?;
        let (b, mime) = crate::epub::part(id.parse().map_err(|_| "Not a book")?, dec(Some(part))).await?;
        // Never a page of its own: epubpage.ts reads chapters as text and cleans them first.
        let mime = if mime.contains("html") || mime.contains("xml") && !mime.starts_with("image/") {
            "text/plain; charset=utf-8".into()
        } else {
            mime
        };
        return Response::builder()
            .header(header::CONTENT_TYPE, mime)
            .header(header::CACHE_CONTROL, "no-store")
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header("X-Content-Type-Options", "nosniff")
            .body(b)
            .map_err(|e| e.to_string());
    }
    // A picture, style or font of a page being read (webpage.rs).
    let page = path.strip_prefix("~page/");
    let (account, container, key) = if let Some(rest) = page {
        let (id, part) = rest.split_once('/').ok_or("Not a part of a page")?;
        crate::webpage::part(id.parse().map_err(|_| "Not a page")?, &dec(Some(part)))?
    } else {
        let mut parts = path.splitn(3, '/');
        (dec(parts.next()), dec(parts.next()), dec(parts.next()))
    };
    if page.is_some() && !crate::webpage::allowed(&crate::util::view_mime(&key)) {
        return Err("A page can't read this kind of file".into());
    }
    let range = req.headers().get(header::RANGE).and_then(|v| v.to_str().ok()).and_then(parse_range);
    let (start, end, cap) = match range {
        Some((a, b)) => (a, b, RANGE_CAP),
        None => (0, None, WHOLE_CAP),
    };
    let (bytes, total) = if account == LOCAL {
        read_local(&key, start, end, cap).await?
    } else {
        let remote = app.state::<AppState>().remote(Some(&account))?;
        let file = format!("{account}/{container}/{key}");
        let early = match ahead(&file, start) {
            Some(t) => t.await.ok().and_then(Result::ok), // a failed read-ahead is simply read again
            None => None,
        };
        let (mut bytes, total) = match early {
            Some(got) => got,
            None => remote.read_range(&container, &key, start, end, cap).await?,
        };
        if let Some(e) = end {
            bytes.truncate((e + 1).saturating_sub(start) as usize); // read ahead as a full piece
        }
        let next = start + bytes.len() as u64;
        if range.is_some() && bytes.len() as u64 == cap && total.is_none_or(|t| next < t) {
            let (container, key) = (container.clone(), key.clone());
            let task =
                tauri::async_runtime::spawn(async move { remote.read_range(&container, &key, next, None, cap).await });
            if let Some(old) = AHEAD.lock().unwrap().replace(Ahead { file, start: next, task }) {
                old.task.abort();
            }
        }
        (bytes, total)
    };
    let mime = crate::util::view_mime(&key);
    let mime = if mime.starts_with("text/") || crate::util::is_text_like(&key) {
        format!("{}; charset=utf-8", if mime.starts_with("text/") { mime.as_str() } else { "text/plain" })
    } else {
        mime
    };
    // No Content-Length here: the webview adds it from the body, and a duplicate breaks media loading.
    let mut res = Response::builder()
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes")
        // Previews aren't kept by the webview's disk cache (thumbnails have their own, thumbs.rs).
        .header(header::CACHE_CONTROL, "no-store");
    if page.is_some() {
        res = res.header("X-Content-Type-Options", "nosniff");
    }
    // A page's own scripts may show what's beside it, not read it; a font isn't drawn without this.
    if page.is_none() || crate::util::view_mime(&key).contains("font") {
        res = res
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(header::ACCESS_CONTROL_EXPOSE_HEADERS, "Content-Range, Content-Length, Accept-Ranges");
    }
    res = if range.is_some() && !bytes.is_empty() {
        let last = start + bytes.len() as u64 - 1;
        let total = total.map(|t| t.to_string()).unwrap_or_else(|| "*".into());
        res.status(StatusCode::PARTIAL_CONTENT).header(header::CONTENT_RANGE, format!("bytes {start}-{last}/{total}"))
    } else {
        res.status(StatusCode::OK)
    };
    res.body(bytes).map_err(|e| e.to_string())
}

/// Up to `cap` bytes of a local file from `start` (to `end` inclusive), plus its size.
pub(crate) async fn read_local(
    path: &str,
    start: u64,
    end: Option<u64>,
    cap: u64,
) -> Result<(Vec<u8>, Option<u64>), String> {
    use tokio::io::{AsyncReadExt, AsyncSeekExt};
    let mut f = tokio::fs::File::open(path).await.map_err(|e| e.to_string())?;
    let total = f.metadata().await.map_err(|e| e.to_string())?.len();
    let last = end.unwrap_or(u64::MAX).min(start.saturating_add(cap) - 1).min(total.saturating_sub(1));
    if start >= total {
        return Ok((vec![], Some(total)));
    }
    f.seek(std::io::SeekFrom::Start(start)).await.map_err(|e| e.to_string())?;
    let mut buf = Vec::with_capacity((last - start + 1) as usize);
    f.take(last - start + 1).read_to_end(&mut buf).await.map_err(|e| e.to_string())?;
    Ok((buf, Some(total)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn urls_and_ranges() {
        let u = url("id-1", "Files", "a b/c&d.mp4");
        assert!(u.ends_with("/id-1/Files/a%20b/c&d.mp4"), "{u}");
        assert_eq!(parse_range("bytes=0-"), Some((0, None)));
        assert_eq!(parse_range("bytes=100-199"), Some((100, Some(199))));
        assert_eq!(parse_range("items=1-2"), None);
    }

    #[test]
    fn local_ranges() {
        let dir = std::env::temp_dir().join(format!("noexplorer-ut-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("a.bin");
        std::fs::write(&p, b"0123456789").unwrap();
        let p = p.to_string_lossy().to_string();
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        assert_eq!(rt.block_on(read_local(&p, 0, None, 100)).unwrap(), (b"0123456789".to_vec(), Some(10)));
        assert_eq!(rt.block_on(read_local(&p, 2, Some(4), 100)).unwrap().0, b"234");
        assert_eq!(rt.block_on(read_local(&p, 8, Some(99), 100)).unwrap().0, b"89");
        assert_eq!(rt.block_on(read_local(&p, 3, None, 2)).unwrap().0, b"34");
        assert!(rt.block_on(read_local(&p, 10, None, 100)).unwrap().0.is_empty());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
