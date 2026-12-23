//! Grid thumbnails: small JPEGs (PNG when the image has transparency) made
//! from the file itself, so the grid shows 20 KB pictures instead of decoding whole photos, and
//! scrolling back doesn't download anything again. Served by `proxy.rs` as
//! `nxr://localhost/~thumb/<account | ~local>/<container>/<key>?<size>-<modified>`.
//!
//! Two least-recently-used caches: memory ([`MEM_CAP`]) and disk (Settings → General, 512 MB by
//! default, in the OS cache folder under `thumbs/`, which the OS may also clear). Reading a
//! thumbnail from disk marks it used, so the disk cache rolls: what you look at stays, folders you
//! haven't opened in a while make room. Requests for one thumbnail while it's being made wait for
//! that one instead of making it again (`MAKING`). The key includes the file's size and
//! modified time, so an edited file gets a new thumbnail and the old one ages out. Videos keep
//! their live frame in the grid (decoding video would need a codec library).
//!
//! The webview's own disk cache is kept small too: previews are sent `no-store` (presigned links
//! and `nxr://`), and [`web_cache_plugin`] deletes what WebKit kept anyway when it's over
//! [`WEB_CACHE_MAX`] at launch. Together that's at most ~70 MB on disk.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex, OnceLock};
use std::time::SystemTime;

use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};

use crate::state::AppState;

/// Longest side in pixels: a grid tile is ~120 CSS px, so 256 stays sharp on Retina screens.
pub const SIZE: u32 = 256;
/// A video's still for the gallery's big picture and the preview (`?<stamp>~big`): the 256 px one
/// scaled up to the stage looked blurred before ▶ (maintainer, 2026-12-12). One frame from
/// AVFoundation, as cheap to grab as the small one, about 150–400 KB, in the same caches.
const POSTER: u32 = 1920;
#[cfg(target_os = "macos")]
const POSTER_QUALITY: f64 = 0.82;
/// A server's thumbnail bigger than this is scaled down to `SIZE` before it's kept.
const SERVER_THUMB_MAX: usize = 96 << 10;
const QUALITY: u8 = 80;
const MEM_CAP: usize = 16 << 20;
pub const DEFAULT_CACHE_MB: u64 = 512;
/// Disk cache size in bytes (Settings → General).
static DISK_CAP: AtomicU64 = AtomicU64::new(DEFAULT_CACHE_MB << 20);
/// Trimming goes this far below the cap, so not every new thumbnail triggers a trim.
const TRIM_TO: f64 = 0.85;
/// WebKit's disk caches (macOS) bigger than this are deleted at launch.
const WEB_CACHE_MAX: u64 = 16 << 20;
/// Biggest original read: remote (it's downloaded once per thumbnail) and local.
pub const REMOTE_MAX: u64 = 25 << 20;
const LOCAL_MAX: u64 = 64 << 20;
/// Remote originals downloaded at once: network-bound, so more than the cores (a cloud round trip
/// dominates on a fast line).
const DOWNLOADS: usize = 8;

static DIR: OnceLock<PathBuf> = OnceLock::new();
static MEM: LazyLock<Mutex<Lru>> = LazyLock::new(|| Mutex::new(Lru::new(MEM_CAP)));
/// Bytes in the disk cache; `None` until first measured.
static DISK_USED: Mutex<Option<u64>> = Mutex::new(None);
/// Thumbnails being made, so a second request for one waits for it instead of making it again.
static MAKING: LazyLock<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> = LazyLock::new(Default::default);
static NET: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(DOWNLOADS);
/// Video frames grabbed at once. Their own gate: a grab takes ~1 s on a remote, and taking download
/// turns made the pictures on screen wait behind the videos (p90 0.26 → 2.3 s).
#[cfg(target_os = "macos")]
static VIDEOS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(3);
/// Originals in memory at once, in MB (each holds its size, rounded up, from its read until its
/// thumbnail is made). Downloads finish faster than decodes, so without this, originals waiting
/// for a decode turn piled up (part of the 1.46 GB peak measured on a big photo folder).
const ORIGINALS_MB: u32 = 128;
static ORIGINALS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(ORIGINALS_MB as usize);
/// Decodes at once: CPU-bound, so about half the cores (the UI and transfers keep the rest).
static CPU: LazyLock<tokio::sync::Semaphore> = LazyLock::new(|| {
    let n = std::thread::available_parallelism().map_or(2, |n| n.get() / 2);
    tokio::sync::Semaphore::new(n.clamp(2, 6))
});

/// Trims the webview's disk caches at launch. Plugins are set up before the window (and its
/// webview) is created; registered right after single-instance, so a second launch, which hands
/// over and exits there, never touches the running app's cache.
pub fn web_cache_plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("web-cache")
        .setup(|app, _| {
            for dir in web_cache_dirs(&app.config().identifier) {
                if dir_size(&dir) > WEB_CACHE_MAX {
                    let _ = std::fs::remove_dir_all(&dir);
                }
            }
            Ok(())
        })
        .build()
}

/// Where WebKit keeps HTTP responses and media for this app. WebView2 (Windows) and WebKitGTK
/// size their caches themselves.
fn web_cache_dirs(identifier: &str) -> Vec<PathBuf> {
    let mut v = vec![];
    if cfg!(target_os = "macos") {
        if let Some(c) = dirs::cache_dir() {
            v.push(c.join(identifier).join("WebKit").join("NetworkCache"));
        }
        v.push(std::env::temp_dir().join(identifier).join("WebKit").join("MediaCache"));
    }
    v
}

fn dir_size(dir: &Path) -> u64 {
    walkdir::WalkDir::new(dir)
        .into_iter()
        .filter_map(Result::ok)
        .filter_map(|e| e.metadata().ok())
        .filter(|m| m.is_file())
        .map(|m| m.len())
        .sum()
}

pub fn init(app: &AppHandle) {
    if let Ok(d) = app.path().app_cache_dir() {
        let _ = DIR.set(d.join("thumbs"));
    }
}

/// The thumbnail of a file (`account` = [`crate::proxy::LOCAL`] for this computer).
pub async fn get(
    app: &AppHandle,
    account: &str,
    container: &str,
    key: &str,
    stamp: &str,
) -> Result<Arc<Vec<u8>>, String> {
    let t0 = std::time::Instant::now();
    let id = cache_key(account, container, key, stamp);
    if let Some(b) = MEM.lock().unwrap().get(&id) {
        crate::perf::span("thumb", account, t0, serde_json::json!({ "from": "mem" }));
        return Ok(b);
    }
    let file = DIR.get().map(|d| d.join(&id));
    if let Some(b) = from_disk(file.as_deref()).await {
        crate::perf::span("thumb", account, t0, serde_json::json!({ "from": "disk" }));
        return Ok(MEM.lock().unwrap().put(id, b));
    }
    // One maker per thumbnail: later requests wait here, then find it made.
    let gate = MAKING.lock().unwrap().entry(id.clone()).or_default().clone();
    let _making = gate.lock().await;
    // The stamp is `<size>-<modified>`: the size reserves the original's memory before it's read.
    let size = stamp.split('-').next().and_then(|n| n.parse::<u64>().ok()).unwrap_or(0);
    let r = if stamp.ends_with("~big") {
        if is_video(key) {
            video_thumb(app, account, container, key, &id, file, t0, POSTER).await
        } else {
            Err("Only videos have a big still".into())
        }
    } else {
        make_new(app, account, container, key, size, &id, file, t0).await
    };
    MAKING.lock().unwrap().remove(&id);
    r
}

#[allow(clippy::too_many_arguments)]
async fn make_new(
    app: &AppHandle,
    account: &str,
    container: &str,
    key: &str,
    size: u64,
    id: &str,
    file: Option<PathBuf>,
    t0: std::time::Instant,
) -> Result<Arc<Vec<u8>>, String> {
    if let Some(b) = MEM.lock().unwrap().get(id) {
        return Ok(b);
    }
    let office = crate::office::is_office(key);
    if office {
        office_allowed(app, account, size)?;
    }
    if account != crate::proxy::LOCAL {
        // OneDrive and Nextcloud make thumbnails themselves: a few KB instead of the original.
        let _turn = NET.acquire().await.map_err(|e| e.to_string())?;
        let remote = app.state::<AppState>().remote(Some(account))?;
        if let Ok(Some(b)) = remote.server_thumb(key, SIZE).await {
            // A bigger one than asked for (OneDrive's standard sizes) is made small here.
            let b = if b.len() > SERVER_THUMB_MAX {
                let _cpu = CPU.acquire().await.map_err(|e| e.to_string())?;
                tokio::task::spawn_blocking(move || make(&b).unwrap_or(b)).await.map_err(|e| e.to_string())?
            } else {
                b
            };
            if let Some(f) = &file {
                save(f, &b);
            }
            crate::perf::span("thumb", account, t0, serde_json::json!({ "from": "server", "out": b.len() }));
            return Ok(MEM.lock().unwrap().put(id.to_owned(), Arc::new(b)));
        }
    }
    if office {
        return office_thumb(app, account, container, key, size, id, file, t0).await;
    }
    if is_video(key) {
        return video_thumb(app, account, container, key, id, file, t0, SIZE).await;
    }
    // A picture too big to read whole, or a camera RAW (not decodable here, and many MB a tile on a
    // remote): the preview JPEG the camera stored in it, from a ranged read (design F12).
    let big = if account == crate::proxy::LOCAL {
        size > LOCAL_MAX || (!cfg!(target_os = "macos") && crate::media::is_raw(key))
    } else {
        size > REMOTE_MAX || crate::media::is_raw(key)
    };
    if big {
        let _turn = NET.acquire().await.map_err(|e| e.to_string())?;
        let (jpg, o) = crate::media::embedded_preview(app, account, container, key).await?;
        let _cpu = CPU.acquire().await.map_err(|e| e.to_string())?;
        let thumb = tokio::task::spawn_blocking(move || {
            let t = make_turned(&jpg, o)?;
            if let Some(f) = file {
                save(&f, &t);
            }
            Ok::<_, String>(t)
        })
        .await
        .map_err(|e| e.to_string())??;
        crate::perf::span("thumb", account, t0, serde_json::json!({ "from": "embedded", "out": thumb.len() }));
        return Ok(MEM.lock().unwrap().put(id.to_owned(), Arc::new(thumb)));
    }
    // Local originals are read under the decode turn (a disk read is quick, and this bounds how
    // many whole files sit in memory); remote ones download under their own, wider gate.
    let mb = u32::try_from(size.div_ceil(1 << 20)).unwrap_or(ORIGINALS_MB).clamp(1, ORIGINALS_MB);
    let _memory = ORIGINALS.acquire_many(mb).await.map_err(|e| e.to_string())?;
    let mut cpu = None;
    let src = if account == crate::proxy::LOCAL {
        cpu = Some(CPU.acquire().await.map_err(|e| e.to_string())?);
        let (b, total) = crate::proxy::read_local(key, 0, None, LOCAL_MAX).await?;
        too_big(total, LOCAL_MAX)?;
        b
    } else {
        let name = key.to_ascii_lowercase();
        if name.ends_with(".heic") || name.ends_with(".heif") {
            // Not downloaded for nothing where nothing can read it.
            tokio::task::spawn_blocking(crate::pictures::heic_ready).await.map_err(|e| e.to_string())??;
        }
        let _turn = NET.acquire().await.map_err(|e| e.to_string())?;
        let remote = app.state::<AppState>().remote(Some(account))?;
        let (b, total) = remote.read_range(container, key, 0, None, REMOTE_MAX).await?;
        too_big(total, REMOTE_MAX)?;
        b
    };
    let got = t0.elapsed().as_secs_f64() * 1000.0;
    let src_len = src.len();
    let _turn = match cpu {
        Some(t) => t,
        None => CPU.acquire().await.map_err(|e| e.to_string())?,
    };
    let thumb = tokio::task::spawn_blocking(move || {
        let t = make(&src)?;
        if let Some(f) = file {
            save(&f, &t);
        }
        Ok::<_, String>(t)
    })
    .await
    .map_err(|e| e.to_string())??;
    crate::perf::span(
        "thumb",
        account,
        t0,
        serde_json::json!({ "from": "made", "read_ms": got, "bytes": src_len, "out": thumb.len() }),
    );
    Ok(MEM.lock().unwrap().put(id.to_owned(), Arc::new(thumb)))
}

/// Office thumbnails follow Settings (design O1): the Experimental switch, then one switch for this
/// computer and one, with a size cap, for remotes. The grid asks only when they're on; this is the
/// backstop.
fn office_allowed(app: &AppHandle, account: &str, size: u64) -> Result<u64, String> {
    let g = app.state::<AppState>().settings().general;
    let o = g.office_thumbs;
    let (on, max) = if account == crate::proxy::LOCAL {
        (o.local, crate::office::LOCAL_MAX)
    } else {
        (o.remote, o.remote_max_mb.clamp(1, 100) << 20)
    };
    if !g.experimental.office || !on {
        return Err("Office thumbnails are off".into());
    }
    if size > max {
        return Err("Too big for a thumbnail".into());
    }
    Ok(max)
}

/// A Word / PowerPoint / Excel file's first page (office.rs). OOXML is a zip whose table of
/// contents is at the end, so the whole file is read.
#[allow(clippy::too_many_arguments)]
async fn office_thumb(
    app: &AppHandle,
    account: &str,
    container: &str,
    key: &str,
    size: u64,
    id: &str,
    file: Option<PathBuf>,
    t0: std::time::Instant,
) -> Result<Arc<Vec<u8>>, String> {
    if crate::office::failed(id) {
        return Err("No thumbnail for this file".into());
    }
    let max = office_allowed(app, account, size)?;
    let mb = u32::try_from(size.div_ceil(1 << 20)).unwrap_or(ORIGINALS_MB).clamp(1, ORIGINALS_MB);
    let _memory = ORIGINALS.acquire_many(mb).await.map_err(|e| e.to_string())?;
    let src = if account == crate::proxy::LOCAL {
        let (b, total) = crate::proxy::read_local(key, 0, None, max).await?;
        too_big(total, max)?;
        b
    } else {
        let _turn = NET.acquire().await.map_err(|e| e.to_string())?;
        let remote = app.state::<AppState>().remote(Some(account))?;
        let (b, total) = remote.read_range(container, key, 0, None, max).await?;
        too_big(total, max)?;
        b
    };
    let got = t0.elapsed().as_secs_f64() * 1000.0;
    let src_len = src.len();
    let name = key.rsplit(['/', '\\']).next().unwrap_or(key).to_owned();
    let thumb = crate::office::thumbnail(id, src, &name, SIZE).await?;
    if let Some(f) = file {
        save(&f, &thumb);
    }
    crate::perf::span(
        "thumb",
        account,
        t0,
        serde_json::json!({ "from": "office", "read_ms": got, "bytes": src_len, "out": thumb.len() }),
    );
    Ok(MEM.lock().unwrap().put(id.to_owned(), Arc::new(thumb)))
}

fn is_video(key: &str) -> bool {
    mime_guess::from_path(key).first().is_some_and(|m| m.type_() == "video")
}

/// A video's frame one second in, as a thumbnail. macOS: AVFoundation reads only what that frame
/// needs (the index and one keyframe) straight from the file, the provider's link or the app's
/// loopback stream (ADR-052). Before, each grid tile was a live `<video>` streaming through the
/// preview proxy: 23 tiles made ~10,000 server reads. Elsewhere: an error, and the tile keeps that
/// live frame. `max`: the longest side ([`SIZE`] for tiles, [`POSTER`] for the stage).
#[allow(clippy::too_many_arguments)]
async fn video_thumb(
    app: &AppHandle,
    account: &str,
    container: &str,
    key: &str,
    id: &str,
    file: Option<PathBuf>,
    t0: std::time::Instant,
    max: u32,
) -> Result<Arc<Vec<u8>>, String> {
    #[cfg(target_os = "macos")]
    {
        let local = account == crate::proxy::LOCAL;
        let _turn = VIDEOS.acquire().await.map_err(|e| e.to_string())?;
        let url = if local {
            key.to_owned()
        } else {
            let link = app.state::<AppState>().remote(Some(account))?.link(container, key, 3600, true).await?;
            if link.starts_with(crate::proxy::base()) { crate::stream::url(app, &link).await? } else { link }
        };
        let grab = tokio::task::spawn_blocking(move || {
            let q = if max > SIZE { POSTER_QUALITY } else { f64::from(QUALITY) / 100.0 };
            let t = avframe::frame(&url, f64::from(max))
                .and_then(|img| imageio::encode(&img, q))
                .ok_or("No frame in this video")?;
            if let Some(f) = file {
                save(&f, &t);
            }
            Ok::<_, String>(t)
        });
        // A server that stops answering mustn't hold a download turn for good (the grab itself
        // can't be stopped; it ends with AVFoundation's own timeout).
        let thumb = tokio::time::timeout(std::time::Duration::from_secs(30), grab)
            .await
            .map_err(|_| "The video took too long to answer")?
            .map_err(|e| e.to_string())??;
        crate::perf::span("thumb", account, t0, serde_json::json!({ "from": "video", "max": max, "out": thumb.len() }));
        Ok(MEM.lock().unwrap().put(id.to_owned(), Arc::new(thumb)))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, account, container, key, id, file, t0, max);
        Err("Video thumbnails come from the video itself here".into())
    }
}

/// Grabs one frame with AVFoundation, through the Objective-C runtime (a handful of calls; the
/// AVFoundation bindings crate is large).
#[cfg(target_os = "macos")]
mod avframe {
    use std::ptr::NonNull;

    use objc2::encode::{Encode, Encoding, RefEncode};
    use objc2::msg_send;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject};
    use objc2_core_foundation::CFRetained;
    use objc2_core_graphics::CGImage;
    use objc2_foundation::{NSError, NSSize, NSString, NSURL};

    #[link(name = "AVFoundation", kind = "framework")]
    unsafe extern "C" {}
    #[link(name = "CoreMedia", kind = "framework")]
    unsafe extern "C" {}

    /// CoreMedia's `CMTime`.
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CMTime {
        value: i64,
        timescale: i32,
        flags: u32,
        epoch: i64,
    }
    // SAFETY: the layout above is CMTime's, and this is how the runtime spells it.
    unsafe impl Encode for CMTime {
        const ENCODING: Encoding = Encoding::Struct("?", &[i64::ENCODING, i32::ENCODING, u32::ENCODING, i64::ENCODING]);
    }
    // SAFETY: a pointer to the struct above.
    unsafe impl RefEncode for CMTime {
        const ENCODING_REF: Encoding = Encoding::Pointer(&Self::ENCODING);
    }
    /// `CGImageRef` as the runtime spells it (objc2-core-graphics' type doesn't say).
    #[repr(C)]
    struct CGImageRef {
        _p: [u8; 0],
    }
    // SAFETY: an opaque struct named like CoreGraphics' own.
    unsafe impl RefEncode for CGImageRef {
        const ENCODING_REF: Encoding = Encoding::Pointer(&Encoding::Struct("CGImage", &[]));
    }
    const VALID: u32 = 1;
    const fn secs(s: i64) -> CMTime {
        CMTime { value: s, timescale: 1, flags: VALID, epoch: 0 }
    }

    /// The frame about one second in (any keyframe within two seconds of it: no exact decoding),
    /// upright, its longest side at most `max`. `url`: a local path or an http(s) URL.
    pub fn frame(url: &str, max: f64) -> Option<CFRetained<CGImage>> {
        let s = NSString::from_str(url);
        let url = if url.starts_with('/') { NSURL::fileURLWithPath(&s) } else { NSURL::URLWithString(&s)? };
        let asset_cls = AnyClass::get(c"AVURLAsset")?;
        let gen_cls = AnyClass::get(c"AVAssetImageGenerator")?;
        // SAFETY: documented class methods and setters, called with the types they take.
        unsafe {
            let asset: Option<Retained<AnyObject>> =
                msg_send![asset_cls, URLAssetWithURL: &*url, options: None::<&AnyObject>];
            let generator: Option<Retained<AnyObject>> = msg_send![gen_cls, assetImageGeneratorWithAsset: &*asset?];
            let generator = generator?;
            let _: () = msg_send![&*generator, setAppliesPreferredTrackTransform: true];
            let _: () = msg_send![&*generator, setMaximumSize: NSSize::new(max, max)];
            let _: () = msg_send![&*generator, setRequestedTimeToleranceBefore: secs(1)];
            let _: () = msg_send![&*generator, setRequestedTimeToleranceAfter: secs(2)];
            for at in [secs(1), secs(0)] {
                let mut err: *mut NSError = std::ptr::null_mut();
                let img: *mut CGImageRef = msg_send![
                    &*generator,
                    copyCGImageAtTime: at,
                    actualTime: std::ptr::null_mut::<CMTime>(),
                    error: &mut err
                ];
                if let Some(img) = NonNull::new(img.cast::<CGImage>()) {
                    return Some(CFRetained::from_raw(img));
                }
            }
            None
        }
    }
}

/// Settings → General: the disk cache's size. A smaller one is trimmed at the next save.
pub fn set_cache_mb(mb: u64) {
    DISK_CAP.store(mb.clamp(64, 16 << 10) << 20, Ordering::Relaxed);
}

/// What the thumbnail cache holds on disk: `(bytes, files)`.
#[tauri::command]
pub async fn thumb_cache_info() -> (u64, u64) {
    let Some(dir) = DIR.get().cloned() else { return (0, 0) };
    tokio::task::spawn_blocking(move || {
        let Ok(rd) = std::fs::read_dir(&dir) else { return (0, 0) };
        rd.filter_map(Result::ok)
            .filter_map(|e| e.metadata().ok())
            .filter(|m| m.is_file())
            .fold((0, 0), |(b, n), m| (b + m.len(), n + 1))
    })
    .await
    .unwrap_or((0, 0))
}

/// Settings → General → Clear: empties both caches (thumbnails are made again when shown).
#[tauri::command]
pub async fn clear_thumb_cache() -> Result<(), String> {
    *MEM.lock().unwrap() = Lru::new(MEM_CAP);
    let Some(dir) = DIR.get().cloned() else { return Ok(()) };
    let mut used = DISK_USED.lock().unwrap();
    trim(&dir, 0);
    *used = Some(0);
    Ok(())
}

fn too_big(total: Option<u64>, max: u64) -> Result<(), String> {
    match total {
        Some(t) if t > max => Err("Too big for a thumbnail".into()),
        _ => Ok(()),
    }
}

/// `image/png` or `image/jpeg`, from the thumbnail's first bytes.
pub fn mime(b: &[u8]) -> &'static str {
    if b.starts_with(b"\x89PNG") { "image/png" } else { "image/jpeg" }
}

fn cache_key(account: &str, container: &str, key: &str, stamp: &str) -> String {
    let h = Sha256::digest(format!("v1\0{SIZE}\0{account}\0{container}\0{key}\0{stamp}"));
    h.iter().map(|b| format!("{b:02x}")).collect()
}

/// Decodes, turns the way the camera says (EXIF), shrinks and encodes the thumbnail. On macOS
/// through ImageIO first: it reads HEIC, RAW and the rest the system knows, decodes JPEG straight to
/// the small size, and is the system's optimized code even in a dev build.
fn make(src: &[u8]) -> Result<Vec<u8>, String> {
    #[cfg(target_os = "macos")]
    if let Some(t) = imageio::make(src, SIZE, f64::from(QUALITY) / 100.0) {
        return Ok(t);
    }
    make_portable(src)
}

/// A camera's stored preview (a JPEG with no orientation of its own) turned by the main picture's
/// EXIF orientation `o` (1–8), then made small.
fn make_turned(jpg: &[u8], o: u32) -> Result<Vec<u8>, String> {
    use image::metadata::Orientation;
    let e = |e: image::ImageError| e.to_string();
    let mut img = image::load_from_memory_with_format(jpg, image::ImageFormat::Jpeg).map_err(e)?;
    img.apply_orientation(Orientation::from_exif(o as u8).unwrap_or(Orientation::NoTransforms));
    let t = img.thumbnail(SIZE, SIZE);
    let mut out = vec![];
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, QUALITY).encode_image(&t.into_rgb8()).map_err(e)?;
    Ok(out)
}

/// Our own decoders (pictures.rs: Windows, Linux, and what ImageIO refused).
fn make_portable(src: &[u8]) -> Result<Vec<u8>, String> {
    crate::pictures::encode(crate::pictures::small(src, SIZE)?, QUALITY)
}

/// The last full pictures made: the page asks again to print or edit what it shows.
const FULL_CAP: usize = 64 << 20;
const FULL_QUALITY: u8 = 92;
static FULL: LazyLock<Mutex<Lru>> = LazyLock::new(|| Mutex::new(Lru::new(FULL_CAP)));

/// A whole picture as a JPEG (PNG with transparency), upright, for formats the webview may not show
/// (`nxr://localhost/~img/…`). A camera RAW answers with the biggest preview stored in it.
pub async fn full(
    app: &AppHandle,
    account: &str,
    container: &str,
    key: &str,
    stamp: &str,
) -> Result<Arc<Vec<u8>>, String> {
    let t0 = std::time::Instant::now();
    let id = format!("full-{}", cache_key(account, container, key, stamp));
    if let Some(b) = FULL.lock().unwrap().get(&id) {
        return Ok(b);
    }
    // One maker per picture, as for thumbnails.
    let gate = MAKING.lock().unwrap().entry(id.clone()).or_default().clone();
    let _making = gate.lock().await;
    let r = make_full(app, account, container, key, stamp, &id).await;
    MAKING.lock().unwrap().remove(&id);
    if let Ok(b) = &r {
        crate::perf::span("picture", account, t0, serde_json::json!({ "out": b.len() }));
    }
    r
}

async fn make_full(
    app: &AppHandle,
    account: &str,
    container: &str,
    key: &str,
    stamp: &str,
    id: &str,
) -> Result<Arc<Vec<u8>>, String> {
    use crate::pictures::MAX_BYTES;
    if let Some(b) = FULL.lock().unwrap().get(id) {
        return Ok(b);
    }
    let too_big = || format!("This picture is too big to show here (the limit is {} MB)", MAX_BYTES >> 20);
    let made = if crate::media::is_raw(key) {
        let (jpg, o) = crate::media::stored_preview(app, account, container, key).await?;
        let _cpu = CPU.acquire().await.map_err(|e| e.to_string())?;
        tokio::task::spawn_blocking(move || crate::pictures::turned(jpg, o, FULL_QUALITY)).await
    } else {
        let size = stamp.split('-').next().and_then(|n| n.parse::<u64>().ok()).unwrap_or(0);
        if size > MAX_BYTES {
            return Err(too_big());
        }
        let mb = u32::try_from(size.div_ceil(1 << 20)).unwrap_or(ORIGINALS_MB).clamp(1, ORIGINALS_MB);
        let _memory = ORIGINALS.acquire_many(mb).await.map_err(|e| e.to_string())?;
        let (src, total) = crate::media::Src::new(app, account, container, key)?.read(0, MAX_BYTES).await?;
        if total.is_some_and(|t| t > MAX_BYTES) {
            return Err(too_big());
        }
        let _cpu = CPU.acquire().await.map_err(|e| e.to_string())?;
        tokio::task::spawn_blocking(move || make_whole(&src)).await
    };
    let made = made.map_err(|e| e.to_string())??;
    Ok(FULL.lock().unwrap().put(id.to_owned(), Arc::new(made)))
}

fn make_whole(src: &[u8]) -> Result<Vec<u8>, String> {
    #[cfg(target_os = "macos")]
    {
        crate::pictures::check_size(src)?;
        // Never scaled up: this only has to be more than any side within the size limit's reach.
        if let Some(b) = imageio::make(src, 1 << 20, f64::from(FULL_QUALITY) / 100.0) {
            return Ok(b);
        }
    }
    crate::pictures::encode(crate::pictures::decode(src)?, FULL_QUALITY)
}

#[cfg(target_os = "macos")]
mod imageio {
    use objc2_core_foundation::{CFBoolean, CFData, CFDictionary, CFMutableData, CFNumber, CFString, CFType};
    use objc2_core_graphics::{CGImage, CGImageAlphaInfo};
    use objc2_image_io::{
        CGImageDestination, CGImageSource, kCGImageDestinationLossyCompressionQuality,
        kCGImageSourceCreateThumbnailFromImageAlways, kCGImageSourceCreateThumbnailWithTransform,
        kCGImageSourceThumbnailMaxPixelSize,
    };

    /// A JPEG (PNG when the picture has transparency) whose longest side is `size`, upright.
    pub fn make(src: &[u8], size: u32, quality: f64) -> Option<Vec<u8>> {
        let data = CFData::from_bytes(src);
        // SAFETY: no options; the data outlives the source.
        let source = unsafe { CGImageSource::with_data(&data, None) }?;
        let yes: &CFType = CFBoolean::new(true);
        let max = CFNumber::new_i32(i32::try_from(size).ok()?);
        // SAFETY: ImageIO's constant keys, linked from the framework.
        let keys: [&CFString; 3] = unsafe {
            [
                kCGImageSourceCreateThumbnailFromImageAlways,
                kCGImageSourceThumbnailMaxPixelSize,
                kCGImageSourceCreateThumbnailWithTransform,
            ]
        };
        let opts = CFDictionary::<CFString, CFType>::from_slices(&keys, &[yes, &max, yes]);
        // SAFETY: the options are the documented CFString → CFBoolean/CFNumber pairs.
        let img = unsafe { source.thumbnail_at_index(0, Some(opts.as_opaque())) }?;
        encode(&img, quality)
    }

    /// A JPEG of `img` (PNG when it has transparency).
    pub fn encode(img: &CGImage, quality: f64) -> Option<Vec<u8>> {
        let alpha = !matches!(
            CGImage::alpha_info(Some(img)),
            CGImageAlphaInfo::None | CGImageAlphaInfo::NoneSkipFirst | CGImageAlphaInfo::NoneSkipLast
        );
        let out = CFMutableData::new(None, 0)?;
        let ty = CFString::from_static_str(if alpha { "public.png" } else { "public.jpeg" });
        // SAFETY: one image into a fresh data object, no options.
        let dest = unsafe { CGImageDestination::with_data(&out, &ty, 1, None) }?;
        let q = CFNumber::new_f64(quality);
        // SAFETY: the documented quality key with a CFNumber in 0..=1.
        let props = unsafe {
            CFDictionary::<CFString, CFType>::from_slices(&[kCGImageDestinationLossyCompressionQuality], &[&q])
        };
        // SAFETY: as above.
        unsafe { dest.add_image(img, Some(props.as_opaque())) };
        // SAFETY: finalizing the destination made above.
        unsafe { dest.finalize() }.then(|| out.to_vec())
    }
}

async fn from_disk(file: Option<&Path>) -> Option<Arc<Vec<u8>>> {
    let file = file?;
    let b = tokio::fs::read(file).await.ok()?;
    // Recently used = recently modified: that's what trimming goes by.
    let _ = std::fs::File::options().write(true).open(file).and_then(|f| f.set_modified(SystemTime::now()));
    Some(Arc::new(b))
}

fn save(file: &Path, b: &[u8]) {
    let Some(dir) = file.parent() else { return };
    let tmp = file.with_extension("part");
    if std::fs::create_dir_all(dir).is_err() || std::fs::write(&tmp, b).is_err() || std::fs::rename(&tmp, file).is_err()
    {
        let _ = std::fs::remove_file(&tmp);
        return;
    }
    let mut used = DISK_USED.lock().unwrap();
    let u = used.get_or_insert_with(|| trim(dir, u64::MAX));
    *u += b.len() as u64;
    let cap = DISK_CAP.load(Ordering::Relaxed);
    if *u > cap {
        *u = trim(dir, (cap as f64 * TRIM_TO) as u64);
    }
}

/// Deletes the least recently used thumbnails until the folder holds at most `target` bytes.
/// Returns what's left. Only this module writes in the folder.
fn trim(dir: &Path, target: u64) -> u64 {
    let Ok(rd) = std::fs::read_dir(dir) else { return 0 };
    let mut files: Vec<(SystemTime, u64, PathBuf)> = rd
        .filter_map(Result::ok)
        .filter_map(|e| {
            let m = e.metadata().ok()?;
            m.is_file().then(|| (m.modified().unwrap_or(SystemTime::UNIX_EPOCH), m.len(), e.path()))
        })
        .collect();
    let mut total: u64 = files.iter().map(|f| f.1).sum();
    files.sort();
    for (_, len, path) in files {
        if total <= target {
            break;
        }
        if std::fs::remove_file(&path).is_ok() {
            total -= len;
        }
    }
    total
}

/// Least-recently-used map of thumbnails, bounded by total bytes.
struct Lru {
    map: HashMap<String, (Arc<Vec<u8>>, u64)>,
    tick: u64,
    bytes: usize,
    cap: usize,
}

impl Lru {
    fn new(cap: usize) -> Self {
        Self { map: HashMap::new(), tick: 0, bytes: 0, cap }
    }

    fn get(&mut self, k: &str) -> Option<Arc<Vec<u8>>> {
        self.tick += 1;
        let t = self.tick;
        self.map.get_mut(k).map(|e| {
            e.1 = t;
            e.0.clone()
        })
    }

    /// Stores `v` (evicting the least recently used) and hands it back.
    fn put(&mut self, k: String, v: Arc<Vec<u8>>) -> Arc<Vec<u8>> {
        if v.len() > self.cap {
            return v;
        }
        self.tick += 1;
        self.bytes += v.len();
        if let Some((old, _)) = self.map.insert(k, (v.clone(), self.tick)) {
            self.bytes -= old.len();
        }
        while self.bytes > self.cap {
            // A linear scan: the map holds a few hundred thumbnails.
            let Some(oldest) = self.map.iter().min_by_key(|(_, e)| e.1).map(|(k, _)| k.clone()) else { break };
            if let Some((gone, _)) = self.map.remove(&oldest) {
                self.bytes -= gone.len();
            }
        }
        v
    }
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use super::*;

    #[test]
    fn lru_keeps_recent_within_cap() {
        let mut l = Lru::new(30);
        let b = |n: usize| Arc::new(vec![0u8; n]);
        l.put("a".into(), b(10));
        l.put("b".into(), b(10));
        l.put("c".into(), b(10));
        assert!(l.get("a").is_some()); // a is now the most recent
        l.put("d".into(), b(10)); // evicts b
        assert!(l.get("b").is_none());
        assert!(l.get("a").is_some() && l.get("c").is_some() && l.get("d").is_some());
        assert_eq!(l.bytes, 30);
        l.put("a".into(), b(5)); // replacing counts the new size only
        assert_eq!(l.bytes, 25);
        l.put("huge".into(), b(100)); // bigger than the cap: not kept
        assert!(l.get("huge").is_none());
    }

    #[test]
    fn thumbnails_are_small_and_upright() {
        // 800×400 JPEG tagged "rotate 90°" (EXIF orientation 6) → 128×256 after turning.
        let img = image::RgbImage::from_fn(800, 400, |x, y| image::Rgb([(x % 256) as u8, (y % 256) as u8, 90]));
        let mut jpg = vec![];
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpg, 90).encode_image(&img).unwrap();
        let t = make(&jpg).unwrap();
        assert_eq!(mime(&t), "image/jpeg");
        let back = image::load_from_memory(&t).unwrap();
        assert_eq!((back.width(), back.height()), (256, 128));
        let rotated = with_exif_orientation(&jpg, 6);
        let back = image::load_from_memory(&make(&rotated).unwrap()).unwrap();
        assert_eq!((back.width(), back.height()), (128, 256));
        // Transparency stays: PNG.
        let rgba = image::RgbaImage::from_pixel(300, 300, image::Rgba([0, 0, 0, 0]));
        let mut png = vec![];
        rgba.write_to(&mut Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
        assert_eq!(mime(&make(&png).unwrap()), "image/png");
        assert!(make(b"not an image").is_err());
    }

    #[cfg(feature = "bundled-hevc")]
    #[test]
    fn heic_thumbnails_without_imageio() {
        let t = image::load_from_memory(&make_portable(include_bytes!("../testdata/grid6.heic")).unwrap()).unwrap();
        assert_eq!(t.height(), SIZE);
        assert!(t.width() < SIZE);
    }

    /// The system's way and ours answer the same picture, the same way up.
    #[cfg(target_os = "macos")]
    #[test]
    fn whole_pictures_match_imageio() {
        let same = |src: &[u8]| {
            let a = image::load_from_memory(&imageio::make(src, 1 << 20, 0.92).unwrap()).unwrap().into_rgb8();
            assert_eq!(image::load_from_memory(&make_whole(src).unwrap()).unwrap().into_rgb8(), a);
            let b = crate::pictures::encode(crate::pictures::decode(src).unwrap(), FULL_QUALITY).unwrap();
            let b = image::load_from_memory(&b).unwrap().into_rgb8();
            assert_eq!(a.dimensions(), b.dimensions());
            let off: u64 = a.as_raw().iter().zip(b.as_raw()).map(|(a, b)| u64::from(a.abs_diff(*b))).sum();
            assert!(off / (a.as_raw().len() as u64) < 4, "differs by {off}");
        };
        same(include_bytes!("../testdata/small.avif"));
        let heic = include_bytes!("../testdata/grid6.heic");
        #[cfg(feature = "bundled-hevc")]
        same(heic);
        // HEIC is ImageIO's alone in the builds we release: whole and small, upright.
        let whole = image::load_from_memory(&make_whole(heic).unwrap()).unwrap();
        assert_eq!((whole.width(), whole.height()), (601, 1100));
        assert_eq!(image::load_from_memory(&make(heic).unwrap()).unwrap().height(), SIZE);
    }

    /// Inserts a minimal EXIF APP1 segment with an orientation tag after the JPEG's SOI marker.
    fn with_exif_orientation(jpg: &[u8], o: u16) -> Vec<u8> {
        let mut tiff = b"MM\0\x2a\0\0\0\x08\0\x01".to_vec(); // big-endian, IFD at 8, 1 entry
        tiff.extend([0x01, 0x12, 0, 3, 0, 0, 0, 1]); // tag 0x0112, SHORT, count 1
        tiff.extend(o.to_be_bytes());
        tiff.extend([0, 0, 0, 0, 0, 0]); // value padding + next IFD = 0
        let mut app1 = b"Exif\0\0".to_vec();
        app1.extend(tiff);
        let mut out = jpg[..2].to_vec();
        out.extend([0xFF, 0xE1]);
        out.extend(((app1.len() + 2) as u16).to_be_bytes());
        out.extend(app1);
        out.extend(&jpg[2..]);
        out
    }

    #[test]
    fn trim_drops_oldest_first() {
        let dir = std::env::temp_dir().join(format!("noexplorer-ut-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let t0 = SystemTime::now() - std::time::Duration::from_secs(100);
        for (i, name) in ["old", "mid", "new"].iter().enumerate() {
            let p = dir.join(name);
            std::fs::write(&p, vec![0u8; 10]).unwrap();
            let f = std::fs::File::options().write(true).open(&p).unwrap();
            f.set_modified(t0 + std::time::Duration::from_secs(i as u64 * 10)).unwrap();
        }
        assert_eq!(trim(&dir, u64::MAX), 30);
        assert_eq!(trim(&dir, 20), 20);
        assert!(!dir.join("old").exists() && dir.join("mid").exists() && dir.join("new").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// ImageIO against the `image` crate on a 12 MP photo, and a HEIC (made with `sips`).
    /// `cargo test thumbs_speed -- --ignored --nocapture`
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore]
    fn thumbs_speed() {
        let img = image::RgbImage::from_fn(4032, 3024, |x, y| {
            image::Rgb([(x % 251) as u8, (y % 241) as u8, ((x ^ y) % 256) as u8])
        });
        let mut jpg = vec![];
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpg, 85).encode_image(&img).unwrap();
        let t = std::time::Instant::now();
        let a = imageio::make(&jpg, SIZE, 0.8).unwrap();
        let io = t.elapsed();
        let t = std::time::Instant::now();
        let b = make_portable(&jpg).unwrap();
        let portable = t.elapsed();
        println!(
            "12 MP JPEG ({} KB): ImageIO {io:?} ({} KB), image crate {portable:?} ({} KB)",
            jpg.len() >> 10,
            a.len() >> 10,
            b.len() >> 10
        );
        let dir = std::env::temp_dir().join(format!("nx-heic-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.jpg"), &jpg).unwrap();
        let ok = std::process::Command::new("sips")
            .args(["-s", "format", "heic", "a.jpg", "--out", "a.heic"])
            .current_dir(&dir)
            .output()
            .is_ok_and(|o| o.status.success());
        if ok {
            let heic = std::fs::read(dir.join("a.heic")).unwrap();
            let t = std::time::Instant::now();
            let h = make(&heic).unwrap();
            println!(
                "12 MP HEIC ({} KB): {:?} ({} KB); image crate: {}",
                heic.len() >> 10,
                t.elapsed(),
                h.len() >> 10,
                make_portable(&heic).err().unwrap_or_default()
            );
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A frame from a 4K, 10 s video (made with ffmpeg, rotated 90° in its metadata), from the file.
    /// `cargo test video_frame -- --ignored --nocapture`
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore]
    fn video_frame() {
        let dir = std::env::temp_dir().join(format!("nx-video-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let ok = std::process::Command::new("ffmpeg")
            .args(["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=3840x2160:rate=30:duration=10"])
            .args(["-c:v", "libx264", "-pix_fmt", "yuv420p", "-metadata:s:v", "rotate=90", "a.mp4"])
            .current_dir(&dir)
            .status()
            .is_ok_and(|s| s.success());
        if ok {
            let path = dir.join("a.mp4");
            let t = std::time::Instant::now();
            let img = avframe::frame(path.to_str().unwrap(), f64::from(SIZE)).expect("a frame");
            let jpg = imageio::encode(&img, 0.8).unwrap();
            let (w, h) =
                (objc2_core_graphics::CGImage::width(Some(&img)), objc2_core_graphics::CGImage::height(Some(&img)));
            println!(
                "4K video ({} KB): {:?}, {w}x{h}, {} KB",
                std::fs::metadata(&path).unwrap().len() >> 10,
                t.elapsed(),
                jpg.len() >> 10
            );
            assert!(w.max(h) <= SIZE as usize);
            // The stage's big still (POSTER).
            let t = std::time::Instant::now();
            let img = avframe::frame(path.to_str().unwrap(), f64::from(POSTER)).expect("a big frame");
            let jpg = imageio::encode(&img, POSTER_QUALITY).unwrap();
            let (w, h) =
                (objc2_core_graphics::CGImage::width(Some(&img)), objc2_core_graphics::CGImage::height(Some(&img)));
            println!("  big still: {:?}, {w}x{h}, {} KB", t.elapsed(), jpg.len() >> 10);
            assert!(w.max(h) <= POSTER as usize && w.max(h) > SIZE as usize);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
