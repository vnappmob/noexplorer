//! Reading Office files (design O, ADR-078): Word, Excel and PowerPoint files read with
//! amba-office's `preview` module. Pure Rust, no network, processes, file writes or threads of its
//! own; it reads the bytes we hand it. The system's fonts are loaded once, the first time a document
//! is opened (not at launch), and shared by every document. The grid shows an icon for these files:
//! their thumbnails were dropped (maintainer, 2026-12-24).

use std::collections::{HashSet, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, LazyLock, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Manager};

use amba_office::preview::{
    Cancel, Document, Error, FindOptions, FontLibrary, FontUse, Format, Limits, PrefetchQueue, Prioritized,
};
use tokio::sync::Semaphore;

use crate::officesheet::{self, Csv};

/// The extensions read: Office Open XML with its macro and template twins, and the binary
/// formats of Office 97–2003 and .xlsb (amba's "legacy" feature converts those to their OOXML twin),
/// and LibreOffice's .ods.
/// Macros are never run: amba only reads.
const EXTS: [&str; 22] = [
    "docx", "docm", "dotx", "dotm", "doc", "dot", "pptx", "pptm", "potx", "potm", "ppsx", "ppsm", "ppt", "pot", "pps",
    "xlsx", "xlsm", "xltx", "xltm", "xls", "xlsb", "ods",
];

/// Largest file read (the design's 100 MB; amba's own default cap is 128 MB).
pub(crate) const LOCAL_MAX: u64 = 100 << 20;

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
/// True for a file this version reads, by its name.
pub fn is_office(key: &str) -> bool {
    let ext = key.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    EXTS.contains(&ext.as_str())
}

pub(crate) fn fonts() -> Arc<FontLibrary> {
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

// ---------- the page viewer (design O, Space and document windows) ----------
//
// A document opened for reading stays open while its preview or window shows it: amba keeps its
// layout between pages (page 40 doesn't lay out pages 1–39 again) and a workbook read once for
// the grid. Pages travel as amba's display lists (AMBD) and sheets as cell tiles (AMBT), painted
// by amba-office-render in the webview (officeview.ts); fonts go across once per face.

/// Documents kept open at once (each holds its file and layout); the oldest is closed past this.
const OPEN_MAX: usize = 6;
/// Time for one call: a dense page, or the first tile of a big workbook (read in full once).
const PAGE_DEADLINE: Duration = Duration::from_secs(20);
/// A whole worksheet read behind the grid's first screen (a 100 MB workbook takes seconds).
const WHOLE_DEADLINE: Duration = Duration::from_secs(120);
/// Whole-sheet reads, one at a time: each holds the whole workbook in memory while it reads.
static WHOLE: Semaphore = Semaphore::const_new(1);

pub(crate) struct Open {
    id: u64,
    doc: Mutex<Document>,
    /// Cancelled when the document is closed, so a page being laid out stops.
    cancel: Cancel,
    /// Faces handed to the webview so far; it asks for their bytes by index (`office_font`).
    fonts: Mutex<Vec<FontUse>>,
    /// A .csv / .tsv file: its cells come from here, and `doc` only knows the font they're drawn in.
    csv: Option<Arc<Csv>>,
    /// The other sheets being read behind the one on screen (`office_prefetch`), and a signal
    /// each time one is kept, so a tab clicked while its sheet is being read waits for it.
    pre: Mutex<Pre>,
    pre_kept: Condvar,
}

#[derive(Default)]
struct Pre {
    /// While the prefetch runs.
    queue: Option<PrefetchQueue>,
    /// Sheets the prefetch kept (or gave up on).
    done: HashSet<usize>,
}

static OPEN: LazyLock<Mutex<VecDeque<Arc<Open>>>> = LazyLock::new(Default::default);
static NEXT: AtomicU64 = AtomicU64::new(1);

/// What the viewer needs before any page: how many, and how big.
#[derive(Serialize)]
pub struct OpenDoc {
    pub id: u64,
    /// "word", "slides" or "sheet" (a sheet is shown as a grid: `office_sheet`).
    pub kind: &'static str,
    /// Page count when known without layout (`exact` says whether it's counted or as stored).
    pub pages: Option<usize>,
    pub exact: bool,
    /// The size of pages not in `sizes`, in points.
    pub width: f32,
    pub height: f32,
    /// Exact sizes page by page, when known; empty means every page is `width` × `height`.
    pub sizes: Vec<(f32, f32)>,
    pub simplified: bool,
}

/// A face a page or sheet is drawn with, as amba-office-render's `registerFonts` takes it, plus
/// the index to fetch its bytes with.
#[derive(Serialize)]
struct FontRef {
    index: usize,
    family: String,
    weight: u16,
    italic: bool,
    synthetic_bold: bool,
    synthetic_italic: bool,
}

/// Opens an Office file for the viewer: reads it (this computer or a remote), checks it, reads its
/// page count and sizes without laying anything out.
#[tauri::command]
pub async fn office_open(
    app: AppHandle,
    account: String,
    container: String,
    key: String,
    token: Option<String>,
) -> Result<OpenDoc, String> {
    if !(is_office(&key) || officesheet::is_text(&key)) {
        return Err("Not a format NoExplorer can draw".into());
    }
    let bytes = if account == crate::proxy::LOCAL {
        let (bytes, total) = crate::proxy::read_local(&key, 0, None, LOCAL_MAX).await?;
        if let Some(t) = total.filter(|t| *t > LOCAL_MAX) {
            return Err(crate::viewer::too_big(t, LOCAL_MAX));
        }
        bytes
    } else {
        let remote = app.state::<crate::state::AppState>().remote(Some(&account))?;
        let mut all = vec![];
        crate::viewer::load(&app, &remote, &container, &key, LOCAL_MAX, token.as_deref(), |b| {
            all.extend_from_slice(b);
            Ok(())
        })
        .await?;
        all
    };
    let name = key.rsplit(['/', '\\']).next().unwrap_or(&key).to_owned();
    let t0 = Instant::now();
    let opened =
        tokio::task::spawn_blocking(move || open_doc(&bytes, &name, None)).await.map_err(|e| e.to_string())??;
    crate::perf::span("office-open", &account, t0, serde_json::json!({ "pages": opened.1.pages }));
    Ok(keep(opened.0, opened.1))
}

/// Keeps an opened document for the viewer; the oldest goes past [`OPEN_MAX`].
pub(crate) fn keep(open: Open, mut meta: OpenDoc) -> OpenDoc {
    meta.id = open.id;
    let mut list = OPEN.lock().unwrap();
    list.push_back(Arc::new(open));
    while list.len() > OPEN_MAX {
        // Never one being edited.
        let Some(i) = list.iter().position(|o| !crate::officeedit::editing(o.id)) else { break };
        if let Some(old) = list.remove(i) {
            old.cancel.cancel();
        }
    }
    meta
}

fn ods(bytes: &[u8]) -> Result<amba_office::ods::Converted, String> {
    use amba_office::ods::OdsError;
    amba_office::ods::convert(bytes).map_err(|e| match e {
        OdsError::Encrypted => why(Error::Encrypted),
        OdsError::NotSpreadsheet(_) | OdsError::FlatXml => "Not a format NoExplorer can draw".into(),
        _ => "The file is damaged".into(),
    })
}

/// `split`: what a .csv being edited is split at (its first line may say something else by now).
pub(crate) fn open_doc(bytes: &[u8], name: &str, split: Option<char>) -> Result<(Open, OpenDoc), String> {
    let cancel = Cancel::new();
    let csv = officesheet::is_text(name).then(|| Arc::new(Csv::open(bytes.to_vec(), name, split)));
    // amba's viewer reads LibreOffice's spreadsheets through their Excel twin, made in memory.
    let ods = if name.to_lowercase().ends_with(".ods") { Some(ods(bytes)?) } else { None };
    let (bytes, name) = match &ods {
        Some(twin) => (twin.xlsx.as_slice(), "sheet.xlsx"),
        None if csv.is_some() => (b"A".as_slice(), name),
        None => (bytes, name),
    };
    let limits = Limits::page().with_max_input_bytes(LOCAL_MAX).with_timeout(PAGE_DEADLINE).with_cancel(&cancel);
    let mut doc = Document::open_with_fonts(bytes, Some(name), &limits, fonts()).map_err(why)?;
    let kind = match doc.format() {
        Format::Docx | Format::Doc => "word",
        Format::Pptx | Format::Ppt => "slides",
        _ => "sheet",
    };
    // No layout here: a deck's count is exact, a document's as stored; a workbook is a grid.
    let (pages, exact, (width, height), sizes) = if kind == "sheet" {
        (None, false, (612.0, 792.0), vec![])
    } else {
        let s = doc.page_sizes().map_err(why)?;
        (s.count, s.count_exact, s.default, s.sizes)
    };
    let cut = ods.is_some_and(|o| o.report.truncated);
    let meta = OpenDoc { id: 0, kind, pages, exact, width, height, sizes, simplified: doc.simplified() || cut };
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    Ok((
        Open {
            id,
            doc: Mutex::new(doc),
            cancel,
            fonts: Mutex::new(vec![]),
            csv,
            pre: Default::default(),
            pre_kept: Condvar::new(),
        },
        meta,
    ))
}

/// The open document `id` with new contents (officeedit.rs): reads still running on the old ones
/// stop, and what's asked next is answered from the new.
pub(crate) fn replace(id: u64, bytes: &[u8], name: &str) -> Result<OpenDoc, String> {
    let split = csv(id).map(|c| c.view().delimiter());
    let (mut open, mut meta) = open_doc(bytes, name, split)?;
    let mut list = OPEN.lock().unwrap();
    let old = list.iter_mut().find(|o| o.id == id).ok_or("This document was closed")?;
    // The webview keeps asking for faces by their index.
    open.fonts = Mutex::new(old.fonts.lock().unwrap().clone());
    open.id = id;
    meta.id = id;
    old.cancel.cancel();
    *old = Arc::new(open);
    Ok(meta)
}

/// The open .csv / .tsv file `id`.
pub(crate) fn csv(id: u64) -> Option<Arc<Csv>> {
    find(id)?.csv.clone()
}

fn find(id: u64) -> Option<Arc<Open>> {
    OPEN.lock().unwrap().iter().find(|o| o.id == id).cloned()
}

impl Open {
    /// Index of each face in this document's list (added when new), as the webview gets them.
    fn refs(&self, used: Vec<FontUse>) -> Vec<FontRef> {
        let mut known = self.fonts.lock().unwrap();
        used.into_iter()
            .map(|f| {
                let index = known.iter().position(|k| *k == f).unwrap_or_else(|| {
                    known.push(f.clone());
                    known.len() - 1
                });
                FontRef {
                    index,
                    family: f.family,
                    weight: f.weight,
                    italic: f.italic,
                    synthetic_bold: f.synthetic_bold,
                    synthetic_italic: f.synthetic_italic,
                }
            })
            .collect()
    }
}

/// Runs `f` on an open document off the async threads, two documents at a time, with a fresh
/// deadline; a closed document says so instead.
async fn with_doc<T: Send + 'static>(
    id: u64,
    what: &'static str,
    at: Option<usize>,
    f: impl FnOnce(&Open, &mut Document) -> Result<T, Error> + Send + 'static,
) -> Result<T, String> {
    let open = find(id).ok_or("This document was closed")?;
    let _turn = TURN.acquire().await.map_err(|e| e.to_string())?;
    let t0 = Instant::now();
    let out = tokio::task::spawn_blocking(move || {
        let mut doc = open.doc.lock().unwrap();
        // Time spent waiting for the document (another read holding it), apart from the work.
        let wait = t0.elapsed().as_secs_f64() * 1e3;
        if open.cancel.is_cancelled() {
            return Err("This document was closed".to_string());
        }
        doc.set_deadline(Some(Instant::now() + PAGE_DEADLINE));
        f(&open, &mut doc).map_err(why).map(|v| (v, wait))
    })
    .await
    .map_err(|e| e.to_string())?;
    let wait = out.as_ref().map(|o| o.1).unwrap_or(0.0);
    crate::perf::span(what, "", t0, serde_json::json!({ "ok": out.is_ok(), "at": at, "wait_ms": wait }));
    out.map(|o| o.0)
}

/// Runs `f` on a .csv / .tsv file's rows, as `with_doc` does on a document; `None` for any other.
async fn with_csv<T: Send + 'static>(
    id: u64,
    what: &'static str,
    f: impl FnOnce(&Csv, &Limits) -> Result<T, Error> + Send + 'static,
) -> Option<Result<T, String>> {
    let open = find(id)?;
    let csv = open.csv.clone()?;
    let _turn = TURN.acquire().await.ok()?;
    let t0 = Instant::now();
    let limits = Limits::page().with_timeout(PAGE_DEADLINE).with_cancel(&open.cancel);
    let out = tokio::task::spawn_blocking(move || f(&csv, &limits).map_err(why)).await;
    let out = out.map_err(|e| e.to_string()).and_then(|r| r);
    crate::perf::span(what, "csv", t0, serde_json::json!({ "ok": out.is_ok() }));
    Some(out)
}

/// Page `index` of an open document (with `sheet`, of that worksheet as the file prints it): a little-endian u32 length, a JSON header (`{w, h,
/// simplified, fonts}`), then the page's AMBD display list. Empty when the document has no such
/// page (the viewer then knows the count).
#[tauri::command]
pub async fn office_page(id: u64, index: usize, sheet: Option<usize>) -> Result<tauri::ipc::Response, String> {
    let page = move |doc: &mut Document| match sheet {
        Some(sheet) => doc.sheet_page_display(sheet, index),
        None => doc.page_display(index),
    };
    let out = with_doc(id, "office-page", Some(index), move |open, doc| match page(doc) {
        Ok(p) => {
            let head = serde_json::json!({
                "w": p.width, "h": p.height, "simplified": p.simplified, "fonts": open.refs(p.fonts),
            });
            let head = serde_json::to_vec(&head).unwrap_or_default();
            let mut out = Vec::with_capacity(4 + head.len() + p.ambd.len());
            out.extend_from_slice(&(head.len() as u32).to_le_bytes());
            out.extend_from_slice(&head);
            out.extend_from_slice(&p.ambd);
            Ok(out)
        }
        Err(Error::OutOfRange) => Ok(vec![]),
        Err(e) => Err(e),
    })
    .await?;
    Ok(tauri::ipc::Response::new(out))
}

/// A page's plain text, for find without drawing it; null past the last page.
#[tauri::command]
pub async fn office_text(id: u64, index: usize) -> Result<Option<String>, String> {
    with_doc(id, "office-text", Some(index), move |_, doc| match doc.page_text(index) {
        Ok(t) => Ok(Some(t)),
        Err(Error::OutOfRange) => Ok(None),
        Err(e) => Err(e),
    })
    .await
}

/// The bytes of face `index` (from a page's or sheet's font list); empty when it has none.
#[tauri::command]
pub async fn office_font(id: u64, index: usize) -> Result<tauri::ipc::Response, String> {
    let out = with_doc(id, "office-font", None, move |open, doc| {
        let font = open.fonts.lock().unwrap().get(index).cloned();
        Ok(font.and_then(|f| doc.font_data(&f)).unwrap_or_default())
    })
    .await?;
    Ok(tauri::ipc::Response::new(out))
}

/// A worksheet for the grid: its layout (amba's JSON, passed through, with the sheet names and
/// `complete`) and the faces its cells use. The first call reads only the sheet's head, so the
/// first screen is quick; `office_sheet_full` reads the rest.
#[derive(Serialize)]
pub struct Sheet {
    pub(crate) layout: String,
    fonts: Vec<FontRef>,
}

#[tauri::command]
pub async fn office_sheet(id: u64, sheet: usize) -> Result<Sheet, String> {
    // Being read behind: wait for that read rather than read it again under the document.
    prefetched(id, sheet, false).await;
    with_doc(id, "office-sheet", Some(sheet), move |open, doc| {
        let layout = match &open.csv {
            Some(csv) => csv.layout_json()?,
            None => doc.sheet_layout_json(sheet)?,
        };
        let fonts = open.refs(doc.sheet_fonts(sheet)?);
        Ok(Sheet { layout, fonts })
    })
    .await
}

/// Reads the rest of a worksheet the grid first showed from its head (`complete: false` in the
/// layout), off the document so its tiles keep coming meanwhile, then answers as `office_sheet`
/// with the exact layout. One sheet at a time across documents: it reads the whole file.
#[tauri::command]
pub async fn office_sheet_full(id: u64, sheet: usize) -> Result<Sheet, String> {
    // Next in the prefetch (or being read): that read brings the whole sheet. A .csv is whole already.
    if prefetched(id, sheet, true).await || csv(id).is_some() {
        return office_sheet(id, sheet).await;
    }
    let open = find(id).ok_or("This document was closed")?;
    let _turn = WHOLE.acquire().await.map_err(|e| e.to_string())?;
    let t0 = Instant::now();
    let out = tokio::task::spawn_blocking(move || {
        let loader = {
            let mut doc = open.doc.lock().unwrap();
            if open.cancel.is_cancelled() {
                return Err("This document was closed".to_string());
            }
            doc.set_deadline(Some(Instant::now() + WHOLE_DEADLINE));
            doc.sheet_loader(sheet).map_err(why)?
        };
        let loaded = loader.load().map_err(why)?;
        let mut doc = open.doc.lock().unwrap();
        doc.finish_sheet(loaded).map_err(why)?;
        let layout = doc.sheet_layout_json(sheet).map_err(why)?;
        let fonts = open.refs(doc.sheet_fonts(sheet).map_err(why)?);
        Ok(Sheet { layout, fonts })
    })
    .await
    .map_err(|e| e.to_string())?;
    crate::perf::span("office-sheet-full", "", t0, serde_json::json!({ "ok": out.is_ok() }));
    out
}

/// Reads every other visible sheet of a workbook in full behind the one on screen, one sheet a
/// step off the document (its lock is taken only to keep each), so switching to one is a cache hit
/// (its layout, fonts, drawings and tiles are kept). The UI asks once the first sheet is painted
/// and read; each step waits its turn with whole-sheet reads, and a tab clicked meanwhile goes
/// first (`prefetched`). Answers how many sheets it kept.
#[tauri::command]
pub async fn office_prefetch(id: u64) -> Result<usize, String> {
    let open = find(id).ok_or("This document was closed")?;
    let t0 = Instant::now();
    let mut job = {
        let mut doc = open.doc.lock().unwrap();
        doc.set_deadline(Some(Instant::now() + WHOLE_DEADLINE));
        doc.prefetch_layouts().map_err(why)?
    };
    if job.sheets().is_empty() {
        return Ok(0);
    }
    open.pre.lock().unwrap().queue = Some(job.queue());
    let mut kept = 0;
    loop {
        if open.cancel.is_cancelled() {
            break;
        }
        let _turn = WHOLE.acquire().await.map_err(|e| e.to_string())?;
        let s0 = Instant::now();
        let (back, step) = tokio::task::spawn_blocking(move || {
            let step = job.run_next();
            (job, step)
        })
        .await
        .map_err(|e| e.to_string())?;
        job = back;
        let Some(step) = step else { break };
        let (sheet, ok) = match step {
            Ok(p) => {
                let sheet = p.sheet();
                let took = open.doc.lock().unwrap().finish_prefetched_sheet(p);
                kept += usize::from(took.as_ref().is_ok_and(|t| *t));
                (Some(sheet), took.is_ok())
            }
            // Stopped (closed, out of time): what's left is read when its tab is clicked.
            Err(Error::Cancelled | Error::Timeout) => break,
            // That sheet can't be read; its tab says why when clicked.
            Err(_) => (None, false),
        };
        crate::perf::span("office-prefetch-step", "", s0, serde_json::json!({ "at": sheet, "ok": ok }));
        if let Some(sheet) = sheet {
            open.pre.lock().unwrap().done.insert(sheet);
        }
        open.pre_kept.notify_all();
    }
    open.pre.lock().unwrap().queue = None;
    open.pre_kept.notify_all();
    crate::perf::span("office-prefetch", "", t0, serde_json::json!({ "sheets": kept }));
    Ok(kept)
}

/// A sheet the prefetch is reading now (or, with `next`, reads next) moves to the front and is
/// waited for, so a tab click doesn't read it a second time under the document. True when the
/// prefetch has kept it (whole).
async fn prefetched(id: u64, sheet: usize, next: bool) -> bool {
    let Some(open) = find(id) else { return false };
    let t0 = Instant::now();
    let (kept, waited) = tokio::task::spawn_blocking(move || {
        let mut waited = false;
        let mut pre = open.pre.lock().unwrap();
        loop {
            if pre.done.contains(&sheet) {
                return (true, waited);
            }
            let Some(q) = &pre.queue else { return (false, waited) };
            match q.prioritize(sheet) {
                Prioritized::InFlight => {}
                Prioritized::Next if next => {}
                _ => return (false, waited),
            }
            if open.cancel.is_cancelled() {
                return (false, waited);
            }
            waited = true;
            pre = open.pre_kept.wait_timeout(pre, WHOLE_DEADLINE).unwrap().0;
        }
    })
    .await
    .unwrap_or((false, false));
    if waited {
        crate::perf::span("office-sheet-wait", "", t0, serde_json::json!({ "at": sheet, "kept": kept }));
    }
    kept
}

/// A worksheet's charts, pictures and shapes (amba's JSON, passed through) and the faces their
/// text uses. Read with the sheet's whole layout, so the grid asks once the layout is complete;
/// prefetched sheets have them kept.
#[derive(Serialize)]
pub struct Drawings {
    json: String,
    fonts: Vec<FontRef>,
}

#[tauri::command]
pub async fn office_drawings(id: u64, sheet: usize) -> Result<Drawings, String> {
    prefetched(id, sheet, false).await;
    with_doc(id, "office-drawings", Some(sheet), move |open, doc| {
        let json = doc.sheet_drawings_json(sheet)?;
        let fonts = open.refs(doc.sheet_drawings(sheet)?.fonts);
        Ok(Drawings { json, fonts })
    })
    .await
}

/// Cells `rows` × `cols` (half-open) of a worksheet as an AMBT tile.
#[tauri::command]
pub async fn office_tile(
    id: u64,
    sheet: usize,
    rows: [u32; 2],
    cols: [u32; 2],
) -> Result<tauri::ipc::Response, String> {
    if let Some(out) = with_csv(id, "office-tile", move |csv, _| Ok(csv.tile(rows, cols))).await {
        return out.map(tauri::ipc::Response::new);
    }
    let out = with_doc(id, "office-tile", Some(sheet), move |_, doc| {
        doc.sheet_tile(sheet, rows[0]..rows[1], cols[0]..cols[1])
    })
    .await?;
    Ok(tauri::ipc::Response::new(out))
}

/// The cells of a worksheet whose shown text matches, row-major, as `[row, col]`.
#[tauri::command]
pub async fn office_find(
    id: u64,
    sheet: usize,
    query: String,
    case_sensitive: bool,
    whole_cell: bool,
) -> Result<Vec<(u32, u32)>, String> {
    let opts = FindOptions::default().with_case_sensitive(case_sensitive).with_whole_cell(whole_cell);
    let q = query.clone();
    if let Some(out) = with_csv(id, "office-find", move |csv, limits| csv.find(&q, opts, limits)).await {
        return out;
    }
    with_doc(id, "office-find", Some(sheet), move |_, doc| Ok(doc.sheet_find(sheet, &query, opts)?.cells)).await
}

/// Find in the whole workbook, a page of matches at a time: the first `limit` from cell `from`
/// (sheet, row, column) on, each with the start of its text.
#[tauri::command]
pub async fn office_find_all(
    id: u64,
    query: String,
    case_sensitive: bool,
    whole_cell: bool,
    from: (usize, u32, u32),
    limit: usize,
) -> Result<officesheet::Found, String> {
    let opts = FindOptions::default().with_case_sensitive(case_sensitive).with_whole_cell(whole_cell);
    with_doc(id, "office-find-all", None, move |_, doc| {
        // Every sheet may have to be read first, as behind the grid.
        doc.set_deadline(Some(Instant::now() + WHOLE_DEADLINE));
        officesheet::find_all(doc, &query, opts, from, limit.min(1000))
    })
    .await
}

/// A selection's figures: columns `cols` over runs of rows (inclusive), of any size.
#[tauri::command]
pub async fn office_stats(
    id: u64,
    sheet: usize,
    rows: Vec<(u32, u32)>,
    cols: (u32, u32),
) -> Result<officesheet::Stats, String> {
    let r = rows.clone();
    if let Some(out) = with_csv(id, "office-stats", move |csv, limits| csv.stats(&r, cols, limits)).await {
        return out;
    }
    with_doc(id, "office-stats", Some(sheet), move |_, doc| officesheet::stats(doc, sheet, &rows, cols)).await
}

/// A worksheet's notes (with their threads) and links, as amba's JSON.
#[tauri::command]
pub async fn office_notes(id: u64, sheet: usize) -> Result<String, String> {
    with_doc(id, "office-notes", Some(sheet), move |open, doc| match open.csv {
        Some(_) => Ok(r#"{"comments":[],"links":[]}"#.into()),
        None => doc.sheet_notes(sheet),
    })
    .await
}

/// How many pages a worksheet prints on, laid out as the file asks (margins, breaks, scaling).
#[tauri::command]
pub async fn office_sheet_pages(id: u64, sheet: usize) -> Result<usize, String> {
    with_doc(id, "office-sheet-pages", Some(sheet), move |_, doc| doc.sheet_page_count(sheet)).await
}

/// Closes an open document: a page being laid out stops, its memory goes.
#[tauri::command]
pub fn office_close(id: u64) {
    crate::officeedit::closed(id);
    let mut list = OPEN.lock().unwrap();
    if let Some(o) = list.iter().position(|o| o.id == id).and_then(|i| list.remove(i)) {
        o.cancel.cancel();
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
        assert!(is_office("old.doc") && is_office("Book.XLS") && is_office("talk.ppt") && is_office("b.xlsb"));
        assert!(is_office("macro.xlsm") && is_office("show.ppsx") && is_office("b.ods"));
        assert!(!is_office("docx") && !is_office("notes.txt") && !is_office("a.pdf"));
    }

    /// A file that isn't an Office package fails with a reason.
    #[test]
    fn broken_files_fail() {
        assert!(open_doc(b"PK\x03\x04 not really a zip", "x.docx", None).is_err());
    }

    /// A LibreOffice spreadsheet opens as a grid, with its values.
    #[test]
    fn reads_ods() {
        use std::io::Write;
        let mut z = zip::ZipWriter::new(std::io::Cursor::new(vec![]));
        let o = zip::write::SimpleFileOptions::default();
        let ns = r#"xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0""#;
        let mime = "application/vnd.oasis.opendocument.spreadsheet";
        let manifest = format!(
            r#"<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><manifest:file-entry manifest:full-path="/" manifest:media-type="{mime}"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>"#
        );
        let content = format!(
            r#"<office:document-content {ns} office:version="1.3"><office:body><office:spreadsheet><table:table table:name="Budget"><table:table-row><table:table-cell office:value-type="string"><text:p>Rent</text:p></table:table-cell><table:table-cell office:value-type="float" office:value="1250"><text:p>1250</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>"#
        );
        for (name, body) in [("mimetype", mime), ("content.xml", &content), ("META-INF/manifest.xml", &manifest)] {
            z.start_file(name, o).unwrap();
            z.write_all(body.as_bytes()).unwrap();
        }
        let bytes = z.finish().unwrap().into_inner();
        let (open, meta) = open_doc(&bytes, "b.ods", None).map_err(|e| panic!("{e}")).unwrap();
        assert_eq!(meta.kind, "sheet");
        let mut doc = open.doc.lock().unwrap();
        assert!(doc.sheet_layout_json(0).unwrap().contains("Budget"));
        let tile = String::from_utf8_lossy(&doc.sheet_tile(0, 0..8, 0..8).unwrap()).into_owned();
        assert!(tile.contains("Rent") && tile.contains("1250"), "{tile}");
        assert!(open_doc(b"PK\x03\x04 not really a zip", "x.ods", None).is_err());
    }

    /// Reads a real document: `NOEXPLORER_OFFICE_FILE=path cargo test office_real -- --ignored --nocapture`.
    #[tokio::test]
    #[ignore]
    async fn office_real() {
        let path = std::env::var("NOEXPLORER_OFFICE_FILE").expect("NOEXPLORER_OFFICE_FILE");
        let bytes = std::fs::read(&path).unwrap();
        // The viewer: open, then pages until there are no more (at most 6).
        let t0 = std::time::Instant::now();
        let (open, meta) = open_doc(&bytes, &path, None).unwrap();
        println!(
            "open: {} pages {:?} exact {} {}×{} pt in {:?}",
            meta.kind,
            meta.pages,
            meta.exact,
            meta.width,
            meta.height,
            t0.elapsed()
        );
        let mut doc = open.doc.lock().unwrap();
        if meta.kind == "sheet" {
            let t0 = std::time::Instant::now();
            let layout = doc.sheet_layout_json(0).unwrap();
            println!("sheet layout: {} B in {:?}", layout.len(), t0.elapsed());
            let t0 = std::time::Instant::now();
            let tile = doc.sheet_tile(0, 0..64, 0..32).unwrap();
            println!("tile 64×32: {} B in {:?}, fonts {:?}", tile.len(), t0.elapsed(), doc.sheet_fonts(0).unwrap());
            let t0 = Instant::now();
            let loaded = doc.sheet_loader(0).unwrap().load().unwrap();
            doc.finish_sheet(loaded).unwrap();
            let whole = doc.sheet_layout_json(0).unwrap();
            doc.sheet_fonts(0).unwrap(); // As office_sheet_full does.
            assert!(whole.contains("\"complete\":true"), "{whole}");
            println!("whole sheet: {} B in {:?}", whole.len(), t0.elapsed());
            // The other sheets behind it (office_prefetch), then a switch to each.
            let t0 = Instant::now();
            let mut job = doc.prefetch_layouts().unwrap();
            while let Some(step) = job.run_next() {
                let p = step.unwrap();
                let i = p.sheet();
                println!("prefetch sheet {i}: kept {} at {:?}", doc.finish_prefetched_sheet(p).unwrap(), t0.elapsed());
            }
            for i in 0..doc.sheet_names().unwrap().len() {
                let t0 = Instant::now();
                let layout = doc.sheet_layout_json(i).unwrap();
                let t_layout = t0.elapsed();
                doc.sheet_tile(i, 0..64, 0..32).unwrap();
                let t_tile = t0.elapsed() - t_layout;
                let d = doc.sheet_drawings(i).unwrap();
                println!(
                    "switch to sheet {i}: layout {} B in {t_layout:?}, first tile in {t_tile:?}, {} drawings ({} fonts), in all {:?}",
                    layout.len(),
                    d.drawings.len(),
                    d.fonts.len(),
                    t0.elapsed()
                );
            }
            return;
        }
        for i in 0..6 {
            let t0 = std::time::Instant::now();
            match doc.page_display(i) {
                Ok(p) => println!("page {i}: {} B AMBD, {} fonts in {:?}", p.ambd.len(), p.fonts.len(), t0.elapsed()),
                Err(e) => {
                    println!("page {i}: {e}");
                    break;
                }
            }
        }
    }

    /// A closed document stops answering, and an unknown id says so.
    #[tokio::test]
    async fn closed_documents() {
        assert!(office_page(999_999, 0, None).await.is_err());
        office_close(999_999);
    }
}
