# Office preview: requirements for `amba-office`

Status: **history.** The viewer reads with amba-office (ADR-078); grid thumbnails shipped in 0.5.19 and were
dropped on 2026-12-24. Written 2026-12-15 for the `amba-office` architect.
NoExplorer integrates only after the gates in §7 pass, behind Settings → Experimental first.

**amba-office's answer (2026-12-15):** a minimal 0.4.0 around 24–26 December covers P0:
- `open` with `Limits`, `thumbnail` (embedded image first), `page_count` and `to_pdf` with a text
  layer, plus a page-range variant;
- typed errors, fuzzing and a broken-file corpus, BENCH numbers.

`render_page`, `info()`, cancellation and cells as data move to 0.5. A size measurement with our
dependencies comes before the code. Legacy formats read less reliably (on a public corpus of about
1,500 files: .doc 76%, .ppt 85%, .xls 90%, .xlsb 91%), so NoExplorer starts with OOXML only and puts
legacy formats behind their own toggle. They asked for the Windows BENCH to be run on a Windows
laptop.

**Size measured by amba-office (aarch64 macOS, our release profile, against our image / quick-xml / zip):**
- default-features off: +7.1 MB binary, +2.8 MB xz;
- with the Office font pack: +14.5 MB binary, +5.1 MB xz.

0.4.0 splits its features into `fallback-fonts`, `pdf` and `legacy`. NoExplorer's build would be
`default-features = false, features = ["pdf"]` with system fonts, OOXML only, estimated at about +1.4–1.5 MB xz.

Checked at link level on the preview path: no network, no processes, no file writes, no env reads,
no threads. The crate is `forbid(unsafe_code)`. `thumbnail()` returns `{ rgba, width, height,
source: Embedded | Rendered }`.

Still asked of them: make the C zlib (`libz-sys`) optional, keep `memmap2` off the bytes path, and
document what `load_system_fonts()` reads and how long it takes.

NoExplorer wants to show Word, PowerPoint and Excel files the way it already shows pictures,
videos and PDFs: a thumbnail in the grid and gallery, a full preview on Space, and a few facts in
Get info. It must do this for files on this computer and on remote storage (S3, WebDAV/Nextcloud,
OneDrive, Azure, GCS, SFTP), with no Office or LibreOffice installed.

Priorities are marked **P0** (needed for the first experimental build), **P1** (needed before it
becomes a standard feature) and **P2** (later).

## 1. How NoExplorer's preview works today (what the crate plugs into)

- **Thumbnails** (`src-tauri/src/thumbs.rs`). `thumbs::get(app, account, container, key, stamp)`
  fetches the original's bytes (local file, or remote through the app's provider layer), then a pure
  function turns bytes into an image: `fn make(src: &[u8]) -> Result<Vec<u8>, String>`.
  - 256 px on the longest side, JPEG quality 80 (PNG when transparent). A 1920 px "big still" exists
    for the gallery's stage.
  - Caches: memory LRU 16 MB, disk LRU 512 MB by default (OS cache folder), keyed by
    account + key + size + modified time. Duplicate requests are merged.
  - Originals read for a thumbnail are capped: **25 MB remote, 64 MB local**, and 128 MB of
    originals in flight at once.
  - Work runs in a queue off the main thread, visible tiles first; stale requests are dropped when
    the user scrolls away.
- **Preview window** (`src/preview.ts`). Pictures are drawn natively; **PDF is shown in an iframe**
  from the app's `nxr://` scheme (WebKit on macOS, WebView2 on Windows, WebKitGTK on Linux), which
  already gives zoom, scrolling, page navigation and text selection.
- **Get info** (`src/info.ts`) shows size, dates, kind and permissions; it has room for document facts.

The crate is called from Rust inside `tokio::task::spawn_blocking`. The app takes care of fetching,
caching, queueing and cancelling; the crate only turns bytes into output.

## 2. API shape

**P0 — bytes in, output out.** Most files are remote and arrive as bytes, so no path-based API is
needed. A sketch (names are up to you):

```rust
use amba_office::preview::{Document, Limits, Error};

let doc = Document::open(&bytes, file_name, &Limits::default())?; // format from content, name as a hint
let png = doc.thumbnail(256)?;              // P0: longest side in px
let n = doc.page_count();                   // P0: pages, slides or sheets
let pdf = doc.to_pdf()?;                    // P0: the whole document as PDF (see §3)
let png = doc.render_page(i, width_px)?;    // P1: one page or slide as PNG
let facts = doc.info();                     // P1: see §5
```

- **Synchronous and CPU-bound.** No threads, no async runtime and no global state inside the crate.
  We parallelise and cancel from outside.
- **Cancellation (P1):** a way to stop a long render, for example `Limits { deadline: Instant }` or a
  `&AtomicBool` checked between pages. Without it, a big file can't be dropped when the user
  scrolls away.
- **Cheap `open`:** opening should parse only what the first output needs, so `thumbnail` after
  `open` stays fast on a 300-page document.

## 3. What to render

| | Thumbnail (P0) | Preview (P0) | Later |
|---|---|---|---|
| Word (docx, doc) | first page | `to_pdf()` | `render_page` (P1) |
| PowerPoint (pptx, ppt) | first slide | `to_pdf()` (one slide per page) | slide titles (P2) |
| Excel (xlsx, xls, xlsb) | top-left of the first sheet | first sheet's visible area as PDF or PNG | cells as data (P2, below) |
| OpenDocument (odt, odp, ods) | P2 if cheap | P2 | |

- **Embedded thumbnail first (P0).** Many OOXML files carry `docProps/thumbnail.jpeg` (or `.emf`/`.wmf`).
  `thumbnail()` should return it when present and large enough (scaled to `max_px`), and render only
  when it's missing. It costs almost nothing and is what Office itself shows.
- **PDF for the preview (P0).** We already display PDFs well on all three platforms, so `to_pdf()`
  gives zoom, scroll and text selection for free. The PDF should carry real text (not just images),
  so selection and Find work.
- **Spreadsheets as data (P2).** For a scrollable grid we would need: sheet names, used range, and a
  window of cells (`rows a..b`, `cols c..d`) as display strings with basic style (bold, alignment,
  fill colour, number format already applied). Not needed for the first build.
- **Faithfulness.** A simplified look is fine, but say what isn't drawn (charts, SmartArt, equations,
  embedded video, tracked changes, comments), for example a `doc.simplified() -> bool` or a list of
  skipped features, so the UI can say "Simplified preview". Fonts that are missing should fall back
  to a metric-compatible one where possible (Calibri → Carlito, Cambria → Caladea, Arial → Liberation
  Sans), so line breaks stay close to the original.

## 4. Safety and limits (hard requirements)

NoExplorer's release builds use **`panic = "abort"`**: a panic anywhere kills the whole app, not one
thumbnail. Office files are often from other people. So:

- **No panics on any input (P0).** Every failure is a typed `Error`. Please fuzz the parsers
  (`cargo fuzz`) and keep a corpus of broken files in CI.
- **Limits, all configurable, with safe defaults (P0):**
  - input bytes (we pass at most 25 MB remote / 64 MB local for thumbnails, more for preview);
  - total decompressed size and the size of each zip part (zip bombs), and number of zip entries;
  - XML depth and element count (billion-laughs style entity expansion must be impossible);
  - pages/slides rendered, and rendered image pixels (a 20000×20000 page must be refused, not allocated);
  - memory: no single allocation proportional to an untrusted size field without a cap;
  - wall time (`deadline`).
- **Typed errors (P0):** at least `Encrypted` (password-protected: we show a lock and "Protected
  file"), `Unsupported(format)`, `Corrupt`, `TooLarge(which_limit)`, `Timeout`, `Cancelled`.
- **No side effects (P0):** no network access, no external processes, no writing or reading files
  (only the bytes we pass), no environment variables. Macros (docm, xlsm, pptm) are never run;
  OLE/ActiveX objects and external links (images or templates by URL) are never fetched.
- **No `unsafe` in the parsers** if avoidable; if there is any, a note on why.

## 5. Get info facts (P1)

`doc.info()`: page / slide / sheet count, sheet names, title, subject, author, last modified by,
created and modified dates (from `docProps/core.xml`), application that saved it, word count if
cheap. All optional; missing fields are `None`.

## 6. Build, size and platforms

- **Platforms:** macOS (universal: Apple Silicon + Intel), Windows x64, Linux x64. CI checks all
  three. The crate must build on all three with no system libraries beyond what Tauri already needs.
- **Toolchain:** stable Rust, currently 1.100 on dev and CI; no MSRV pin, so 1.89+ is fine. Edition 2024.
  Tauri 2.12.
- **Size budget.** NoExplorer is small on purpose: the Windows installer is **7.7 MB**, the macOS
  universal DMG 20 MB, the macOS binary 41 MB (universal, release with `lto = true`, `strip = true`).
  - Target: **under 3–4 MB** added to the installer, measured with our release profile.
  - So **no bundled font pack by default.** Use system fonts plus, at most, one small fallback;
    a feature flag for the full font pack is fine.
  - Please report the size delta for `default-features = false` and for the full feature set.
- **Dependencies we already have:** `quick-xml` 0.42 (same as yours, good), `image` 0.25
  (jpeg, png, webp, gif), `zip` **4.6** with `default-features = false, features = ["deflate"]`.
  A second `zip` major version would be duplicated, not a conflict, but it costs size; matching our
  `zip` (or putting the zip reader behind a feature) would help. `tiny-skia` is new to us and fine.
  No OpenSSL, no C dependencies please.
- **License:** MIT/Apache-2.0 is compatible with NoExplorer (MIT).

## 7. Gates before NoExplorer turns it on

**amba-office 0.4.0 (released 2026-12-15, on crates.io), Mac numbers from amba (release, median of 3).**
Our build: `amba-office = { version = "0.4", default-features = false, features = ["pdf"] }`, OOXML only,
no C dependencies, system fonts loaded once (`load_system_fonts`, 159 ms cold, 874 faces; the only path to
memmap2) and shared through `Document::open_with_fonts`.

| Gate | 0.4.0 on Mac | |
|---|---|---|
| 10-page docx | 5.4 ms (embedded thumbnail 2.2 ms) | pass |
| 30-slide pptx | 1.1 ms | pass |
| 5 MB xlsx | 248 ms | pass, close to the limit |
| `to_pdf()` 10-page docx | 25 ms | pass |
| 300-page docx | 11.5 ms | pass |
| Peak memory per thumbnail | not measured (415 MB for the whole bench run) | **open**: per-file numbers in 0.5 |
| Broken corpus + 5,000 mutated files | typed errors, no panics, no hangs | pass |
| Size | +1.53 MB xz on the Mac (+4.1 MB raw) | pass on the Mac; Windows not measured |

Still to do: the Windows bench on the maintainer's laptop (in a clone of amba-office:
`cargo run --release --example preview -- --bench --system-fonts`), and per-file memory plus a cancel
flag (planned for 0.5, with `render_page`, `info` and EMF / WMF thumbnails).


Measured by the crate's own benchmarks and confirmed in NoExplorer, release build, on an Apple
Silicon Mac and a mid-range Windows laptop:

| Gate | Target |
|---|---|
| Thumbnail, typical 10-page docx | < 300 ms (embedded thumbnail: < 30 ms) |
| Thumbnail, typical 30-slide pptx | < 300 ms |
| Thumbnail, 5 MB xlsx | < 300 ms |
| `to_pdf()`, typical 10-page docx | < 1 s |
| First thumbnail of a 300-page / 300-slide / 100 MB file | gives up or answers within the deadline, never hangs |
| Peak memory for one thumbnail | < 200 MB on a 100 MB file |
| Broken-file corpus (truncated, wrong content, zip bombs, deep XML, huge page sizes, encrypted) | 0 panics, 0 hangs, each a typed error |
| Size added to the Windows installer | < 3–4 MB |

Please publish these numbers with each release (`examples/` or a `BENCH.md`), so they can be
rechecked when we bump the version.

## 8. How it will be integrated (for context)

1. **Experimental, thumbnails only:** `thumbs.rs` calls `thumbnail(256)` for office extensions
   (`files.ts` already gives them their own icons). The disk cache keeps the result like any other
   thumbnail.
2. **Preview:** `to_pdf()` shown in the existing PDF view, marked "Simplified preview" when needed;
   a lock card for encrypted files.
3. **Get info:** page count, author, dates.
4. **Standard feature** after real use and the gates above. If panics can't be ruled out, we may run
   the crate in a child process of the app's own binary (as `askpass.rs` does) so a crash can't take
   the window down; a crate that never panics makes that unnecessary.

## Open questions for the architect

- Can `to_pdf()` stream page by page, or render only pages `a..b`, so a 300-page document shows its
  first pages before the rest are done?
- Is `.doc` / `.ppt` / `.xls` (binary formats) as solid as the OOXML ones, or should v1 cover OOXML only?
- What does the crate do with fonts it can't find, and can we pass a font directory (the OS one)?
- Which version pins would you prefer us to match, and when is 0.4.0 expected?
