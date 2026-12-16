//! Office previews (experimental, design O, ADR-078): thumbnails of .docx / .pptx / .xlsx drawn by
//! amba-office's `preview` module. Pure Rust, no network, processes, file writes or threads of its
//! own; it reads the bytes we hand it. The system's fonts are loaded once, the first time a document
//! is drawn (not at launch), and shared by every document.
//!
//! Each file gets a deadline and the work runs at most two files at a time, so a slow machine keeps
//! showing icons longer instead of stalling. A file that failed (encrypted, broken, too slow) isn't
//! tried again until it changes: the thumbnail id carries its size and modified time.

use std::collections::HashSet;
use std::sync::{Arc, LazyLock, Mutex, OnceLock};
use std::time::Duration;

use amba_office::preview::{Document, Error, FontLibrary, Limits};
use tokio::sync::Semaphore;

/// The extensions drawn in this first version (OOXML only; the binary formats need amba's
/// "legacy" part, later).
const EXTS: [&str; 3] = ["docx", "pptx", "xlsx"];

/// Largest file this computer draws (the design's 100 MB; amba's own default cap is 128 MB).
pub const LOCAL_MAX: u64 = 100 << 20;

/// Time for one thumbnail. amba measured 1–250 ms on a Mac release build; a dev build and a small
/// Windows VM are many times slower, and past this the tile simply keeps its icon.
const DEADLINE: Duration = Duration::from_secs(6);

/// System families that stand in when a document's font is missing: macOS, Windows, Linux.
const SANS: &[&str] =
    &["Arial", "Helvetica Neue", "Helvetica", "Segoe UI", "Liberation Sans", "DejaVu Sans", "Noto Sans"];
/// amba's metric twins and class stand-ins → the system families closest to them.
const TWINS: [(&str, &[&str]); 5] = [
    ("Liberation Sans", &["Arial", "Helvetica"]),
    ("Liberation Serif", &["Times New Roman", "Times", "DejaVu Serif"]),
    ("Liberation Mono", &["Courier New", "Courier", "DejaVu Sans Mono"]),
    ("Carlito", &["Calibri", "Arial", "Helvetica"]),
    ("Caladea", &["Cambria", "Times New Roman", "Times"]),
];

/// Files drawn at once: layout and rasterizing are CPU-heavy and a 5 MB sheet can take a while.
static TURN: Semaphore = Semaphore::const_new(2);
static FONTS: OnceLock<Arc<FontLibrary>> = OnceLock::new();
/// Thumbnail ids that failed, so they aren't retried while their file stays the same.
static FAILED: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);

/// True for a file this version draws, by its name.
pub fn is_office(key: &str) -> bool {
    let ext = key.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    EXTS.contains(&ext.as_str())
}

fn fonts() -> Arc<FontLibrary> {
    FONTS
        .get_or_init(|| {
            let t0 = std::time::Instant::now();
            let mut lib = FontLibrary::new();
            lib.load_system_fonts();
            // We don't ship amba's fonts (Noto Sans and the metric twins, +5 MB), so its fallback
            // ("Noto Sans") and twins (Liberation, Carlito) are usually missing; without these it
            // falls to the first face loaded, often a symbol or LastResort font: every letter a box.
            // Families every desktop OS has, in order.
            lib.set_fallback(SANS);
            for (twin, system) in TWINS {
                if let Some(f) = system.iter().find(|f| lib.has_family(f)) {
                    lib.set_alias(twin, f);
                }
            }
            crate::perf::span("office-fonts", "", t0, serde_json::json!({ "faces": lib.len() }));
            Arc::new(lib)
        })
        .clone()
}

/// Whether `id` failed before (and so stays an icon).
pub fn failed(id: &str) -> bool {
    FAILED.lock().unwrap().contains(id)
}

fn remember_failed(id: &str) {
    let mut f = FAILED.lock().unwrap();
    // Ids are 64 hex chars; a few thousand is well under a MB.
    if f.len() >= 4096 {
        f.clear();
    }
    f.insert(id.to_owned());
}

/// A JPEG thumbnail of `bytes` whose long side is at most `size`, or why not.
pub async fn thumbnail(id: &str, bytes: Vec<u8>, name: &str, size: u32) -> Result<Vec<u8>, String> {
    if failed(id) {
        return Err("No thumbnail for this file".into());
    }
    let _turn = TURN.acquire().await.map_err(|e| e.to_string())?;
    let name = name.to_owned();
    let r =
        tokio::task::spawn_blocking(move || draw(&bytes, &name, size)).await.map_err(|e| e.to_string()).and_then(|r| r);
    if r.is_err() {
        remember_failed(id);
    }
    r
}

fn draw(bytes: &[u8], name: &str, size: u32) -> Result<Vec<u8>, String> {
    // The deadline starts here, after waiting for a turn, so a queue doesn't eat it.
    let limits = Limits::default().with_max_input_bytes(LOCAL_MAX).with_timeout(DEADLINE);
    let mut doc = Document::open_with_fonts(bytes, Some(name), &limits, fonts()).map_err(why)?;
    let t = doc.thumbnail(size).map_err(why)?;
    let img = image::RgbaImage::from_raw(t.width, t.height, t.rgba).ok_or("Bad thumbnail size")?;
    // amba draws pages on white; an embedded thumbnail may be a PNG with transparency.
    let mut rgb = image::RgbImage::new(img.width(), img.height());
    for (d, s) in rgb.pixels_mut().zip(img.pixels()) {
        let a = u16::from(s[3]);
        let mix = |c: u8| ((u16::from(c) * a + 255 * (255 - a)) / 255) as u8;
        *d = image::Rgb([mix(s[0]), mix(s[1]), mix(s[2])]);
    }
    let rgb = if rgb.width() > size || rgb.height() > size {
        image::DynamicImage::ImageRgb8(rgb).thumbnail(size, size).into_rgb8()
    } else {
        rgb
    };
    let mut out = vec![];
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 80).encode_image(&rgb).map_err(|e| e.to_string())?;
    Ok(out)
}

fn why(e: Error) -> String {
    match e {
        Error::Encrypted => "Protected with a password".into(),
        Error::Unsupported(_) => "Not a format NoExplorer can draw".into(),
        Error::Corrupt(_) => "The file is damaged".into(),
        Error::TooLarge(_) => "Too big to preview".into(),
        Error::Timeout => "Took too long to draw".into(),
        e => e.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn office_names() {
        assert!(is_office("a/Report.DOCX"));
        assert!(is_office("deck.pptx"));
        assert!(is_office("b.xlsx"));
        assert!(!is_office("old.doc"));
        assert!(!is_office("docx"));
    }

    /// A file that isn't an Office package fails with a reason, and only once.
    #[tokio::test]
    async fn broken_files_fail_once() {
        let id = "test-broken";
        let r = thumbnail(id, b"PK\x03\x04 not really a zip".to_vec(), "x.docx", 256).await;
        assert!(r.is_err());
        assert!(failed(id));
        assert_eq!(thumbnail(id, vec![], "x.docx", 256).await.unwrap_err(), "No thumbnail for this file");
    }

    /// Draws a real document: `NOEXPLORER_OFFICE_FILE=path cargo test office_real -- --ignored --nocapture`.
    #[tokio::test]
    #[ignore]
    async fn office_real() {
        let path = std::env::var("NOEXPLORER_OFFICE_FILE").expect("NOEXPLORER_OFFICE_FILE");
        let bytes = std::fs::read(&path).unwrap();
        for round in 0..2 {
            let t0 = std::time::Instant::now();
            let jpg = thumbnail(&format!("real-{round}"), bytes.clone(), &path, 256).await.unwrap();
            let img = image::load_from_memory(&jpg).unwrap();
            println!("round {round}: {}×{} {} B in {:?}", img.width(), img.height(), jpg.len(), t0.elapsed());
            if round == 0 {
                std::fs::write(std::env::temp_dir().join("office-thumb.jpg"), &jpg).unwrap();
            }
        }
    }
}
