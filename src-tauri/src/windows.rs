//! More windows (ADR-060): every window is the whole UI (this computer on
//! the left, 1–3 remote views on the right) with its own folders. The first window, `main`, is the
//! one the tray shows and hides; the others are `w2`, `w3`… and close for real.
//!
//! - [`open_window`] makes one. `init` (JSON) is the layout it starts with; the page reads it as
//!   `window.__NX_INIT` before any script runs. Without it the page restores what that label last
//!   showed (localStorage, per label), which is how windows come back after a restart.
//! - The extra windows open at quit come back at the next start ([`restore_windows`], `windows.json`).
//! - [`window_at`] answers "which NoExplorer window is under this screen point?" for drags
//!   between windows: the source window keeps the mouse while the button is down, asks here, and
//!   relays hover and drop to that window as `"xdrag"` events ([`xdrag`]).
//! - The tray lists the windows by title ([`set_title`]) and focuses one when picked.
//! - Document windows `d2`, `d3`… ([`open_doc_window`], design O): one Office document each, read
//!   only, opened from the preview or a file's right-click menu. They load `doc.html` (docwin.ts),
//!   not the whole UI, and aren't brought back at the next start.

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// Windows whose preview is open: the window's close button closes the preview instead (people
/// press it to "go back"; design ref M4, 2026-12-06). Set by the page through [`preview_open`].
static PREVIEWS: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

/// The page opened or closed its preview.
#[tauri::command]
pub fn preview_open(window: tauri::Window, open: bool) {
    let mut p = PREVIEWS.lock().unwrap_or_else(|e| e.into_inner());
    p.retain(|l| l != window.label());
    if open {
        p.push(window.label().to_string());
    }
}

/// Whether `label`'s close button should close its preview rather than the window.
pub fn has_preview(label: &str) -> bool {
    PREVIEWS.lock().unwrap_or_else(|e| e.into_inner()).iter().any(|l| l == label)
}

/// Offset of a new window from the one it was opened from.
const CASCADE: f64 = 28.0;
/// Where a torn-off tab's window opens, from the point it was let go: about where its tab sits.
const TEAR_DX: f64 = 120.0;
const TEAR_DY: f64 = 30.0;

/// Labels of the extra windows: `w2`, `w3`… (the first window is `main`).
pub fn is_extra(label: &str) -> bool {
    label.strip_prefix('w').is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

/// Labels of document windows: `d2`, `d3`…
pub fn is_doc(label: &str) -> bool {
    label.strip_prefix('d').is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

/// Which file each document window shows (`account\ncontainer\nkey`), so opening it again brings
/// that window forward instead of another.
static DOCS: std::sync::Mutex<Vec<(String, String)>> = std::sync::Mutex::new(Vec::new());

/// A document window closed: its file can open a new one.
pub fn doc_closed(label: &str) {
    DOCS.lock().unwrap_or_else(|e| e.into_inner()).retain(|(l, _)| l != label);
    crate::officeedit::window_gone(label);
}

/// A document window went on with another file (Save a copy).
pub fn doc_moved(label: &str, account: &str, container: &str, key: &str) {
    let mut docs = DOCS.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(d) = docs.iter_mut().find(|(l, _)| l == label) {
        d.1 = format!("{account}\n{container}\n{key}");
    }
}

/// Opens an Office document in a window of its own (docwin.ts), or brings forward the one that
/// already shows it. `init` is JSON the page reads as `window.__NX_INIT` (the file and its place).
#[tauri::command]
pub async fn open_doc_window(
    app: AppHandle,
    window: WebviewWindow,
    account: String,
    container: String,
    key: String,
    title: String,
    init: String,
) -> Result<String, String> {
    let id = format!("{account}\n{container}\n{key}");
    let shown = DOCS.lock().unwrap_or_else(|e| e.into_inner()).iter().find(|(_, k)| *k == id).map(|(l, _)| l.clone());
    if let Some(l) = shown {
        if let Some(w) = app.get_webview_window(&l) {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
            return Ok(l);
        }
        doc_closed(&l);
    }
    let taken = app.webview_windows();
    let label = (2..).map(|n| format!("d{n}")).find(|l| !taken.contains_key(l)).unwrap();
    let mut b = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App("doc.html".into()))
        .title(&title)
        .inner_size(860.0, 1000.0)
        .min_inner_size(420.0, 360.0)
        .initialization_script(init_script(Some(&init)));
    // Cascade from the newest document window still open (else from the asking window), so a
    // second document doesn't land exactly on top of the first.
    let last = DOCS.lock().unwrap_or_else(|e| e.into_inner()).iter().rev().find_map(|(l, _)| app.get_webview_window(l));
    let (from, step) = match &last {
        Some(w) => (w, (CASCADE, CASCADE)),
        None => (&window, (CASCADE * 2.0, CASCADE)),
    };
    if let (Ok(pos), Ok(scale)) = (from.outer_position(), from.scale_factor()) {
        let p = pos.to_logical::<f64>(scale);
        b = b.position(p.x + step.0, p.y + step.1);
    }
    let w = b.build().map_err(|e| e.to_string())?;
    let _ = w.set_focus();
    DOCS.lock().unwrap_or_else(|e| e.into_inner()).push((label.clone(), id));
    crate::tray::windows_changed(&app);
    Ok(label)
}

/// The first free `wN` label (N ≥ 2).
fn free_label(app: &AppHandle) -> String {
    let taken = app.webview_windows();
    (2..).map(|n| format!("w{n}")).find(|l| !taken.contains_key(l)).unwrap()
}

/// The script that hands a new page its starting layout. `init` is JSON the UI wrote; it's
/// re-serialized here so nothing but a JSON value reaches the page.
fn init_script(init: Option<&str>) -> String {
    let value: serde_json::Value = init.and_then(|s| serde_json::from_str(s).ok()).unwrap_or(serde_json::Value::Null);
    format!("window.__NX_INIT = {value};")
}

/// The extra windows that were open, so a restart brings them back: `windows.json` in the config
/// folder. A window leaves it when the user closes it ([`closed`]), not when the app quits.
fn saved_file(app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("windows.json"))
}

fn saved(app: &AppHandle) -> Vec<String> {
    saved_file(app)
        .and_then(|f| std::fs::read(f).ok())
        .and_then(|b| serde_json::from_slice::<Vec<String>>(&b).ok())
        .unwrap_or_default()
        .into_iter()
        .filter(|l| is_extra(l))
        .collect()
}

fn save(app: &AppHandle, labels: &[String]) {
    if let Some(f) = saved_file(app) {
        let _ = std::fs::write(f, serde_json::to_vec(labels).unwrap_or_default());
    }
}

/// The user closed an extra window: it doesn't come back at the next start.
pub fn closed(app: &AppHandle, label: &str) {
    let mut v = saved(app);
    let n = v.len();
    v.retain(|l| l != label);
    if v.len() != n {
        save(app, &v);
    }
}

/// Opens another window. `label` = an earlier window to bring back (restored at launch), else a
/// new one. `x`/`y`: a point on the screen (logical) to open it at, a tab torn off there (tearoff.ts);
/// otherwise it cascades from `window`. Returns its label.
#[tauri::command]
pub async fn open_window(
    app: AppHandle,
    window: WebviewWindow,
    label: Option<String>,
    init: Option<String>,
    x: Option<f64>,
    y: Option<f64>,
) -> Result<String, String> {
    open(&app, &window, label, init, x.zip(y))
}

/// At launch (the main window, with the experiment on): the windows open when the app last quit.
#[tauri::command]
pub async fn restore_windows(app: AppHandle, window: WebviewWindow) -> Vec<String> {
    saved(&app).into_iter().filter_map(|l| open(&app, &window, Some(l), None, None).ok()).collect()
}

fn open(
    app: &AppHandle,
    window: &WebviewWindow,
    label: Option<String>,
    init: Option<String>,
    at: Option<(f64, f64)>,
) -> Result<String, String> {
    // Coming back at launch: where it was (winstate.rs). New windows cascade instead.
    let restoring = label.is_some();
    let label = match label {
        Some(l) if is_extra(&l) => {
            if let Some(w) = app.get_webview_window(&l) {
                let _ = w.show();
                let _ = w.set_focus();
                return Ok(l);
            }
            l
        }
        Some(_) => return Err("Not a window label".into()),
        None => free_label(app),
    };
    let mut b = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
        .title("NoExplorer")
        .inner_size(1320.0, 820.0)
        .min_inner_size(500.0, 480.0)
        .initialization_script(init_script(init.as_deref()))
        // A restored window is put in place while hidden, then shown (winstate::restore).
        .visible(!restoring);
    #[cfg(target_os = "macos")]
    {
        b = b
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .traffic_light_position(tauri::LogicalPosition::new(18.0, 24.0));
    }
    // A torn-off tab: the new window's tab row under the pointer, where the tab was let go.
    // Otherwise cascade from the window it was opened from, as document apps do.
    if let Some((x, y)) = at {
        b = b.position((x - TEAR_DX).max(0.0), (y - TEAR_DY).max(0.0));
    } else if let (Ok(pos), Ok(scale)) = (window.outer_position(), window.scale_factor()) {
        let p = pos.to_logical::<f64>(scale);
        b = b.position(p.x + CASCADE, p.y + CASCADE);
    }
    let w = b.build().map_err(|e| e.to_string())?;
    if restoring {
        let full = crate::winstate::restore(&w);
        let (shown, app2) = (w.clone(), app.clone());
        crate::winstate::then_show(move || {
            let _ = shown.show();
            let _ = shown.set_focus();
            if full {
                let _ = shown.set_fullscreen(true);
            }
            crate::tray::windows_changed(&app2);
        });
    } else {
        let _ = w.set_focus();
    }
    let mut list = saved(app);
    if !list.contains(&label) {
        list.push(label.clone());
        save(app, &list);
    }
    crate::tray::windows_changed(app);
    Ok(label)
}

/// The page sets its window's title from what it shows ("Photos — MinIO home"); the tray lists
/// windows by it.
/// Async: off the main thread, like everything that ends up rebuilding the tray menu.
#[tauri::command]
pub async fn set_title(app: AppHandle, window: WebviewWindow, title: String) {
    let _ = window.set_title(&title);
    crate::tray::titles_changed(&app);
}

/// The system's print dialog for this window's page (an Office document's pages, officeui.ts).
/// `window.print()` does nothing in WKWebView, so it goes through the webview's own printing.
#[tauri::command]
pub fn print_window(window: WebviewWindow) -> Result<(), String> {
    window.print().map_err(|e| e.to_string())
}

/// Open windows for the tray, `main` first: (label, title).
pub fn list(app: &AppHandle) -> Vec<(String, String)> {
    let mut v: Vec<(String, String)> = app
        .webview_windows()
        .into_iter()
        .filter(|(l, w)| l == "main" || ((is_extra(l) || is_doc(l)) && w.is_visible().unwrap_or(false)))
        .map(|(l, w)| (l, w.title().unwrap_or_default()))
        .collect();
    v.sort_by_key(|(l, _)| order(l));
    v
}

/// Windows in the menus' order: main, the folder windows w2, w3…, then the document windows.
pub fn order(label: &str) -> u32 {
    let n = |s: &str| s.parse::<u32>().unwrap_or(u32::MAX / 2);
    match label {
        "main" => 0,
        l if is_doc(l) => 100_000 + n(&l[1..]),
        l => n(l.get(1..).unwrap_or("")),
    }
}

/// Brings a window to the front (tray).
pub fn focus(app: &AppHandle, label: &str) {
    if label == "main" {
        return crate::tray::show_main(app);
    }
    if let Some(w) = app.get_webview_window(label) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// The NoExplorer window under a point on the screen (logical, as the page's `screenX/Y`), other
/// than `window` itself, with the point in that window's page coordinates.
#[derive(Serialize)]
pub struct Hit {
    label: String,
    x: f64,
    y: f64,
}

#[tauri::command]
pub fn window_at(app: AppHandle, window: WebviewWindow, x: f64, y: f64) -> Option<Hit> {
    if !crate::dragout::positions_known() {
        return None;
    }
    // Front to back isn't known here; a focused window wins, then the others. Overlapping windows
    // other than the source are rare during a drag (the source is in front).
    let mut all: Vec<WebviewWindow> = app
        .webview_windows()
        .into_values()
        .filter(|w| w.label() != window.label() && w.is_visible().unwrap_or(false))
        .filter(|w| !w.is_minimized().unwrap_or(false))
        .collect();
    all.sort_by_key(|w| !w.is_focused().unwrap_or(false));
    // A point inside the source window belongs to it, even where another window sits behind.
    if contains(&window, x, y).is_some() {
        return None;
    }
    // Another app's window in front of ours there: the drag goes to it, not to the window behind.
    if crate::dragout::foreign_at(x, y) {
        return None;
    }
    all.into_iter().find_map(|w| contains(&w, x, y).map(|(px, py)| Hit { label: w.label().to_string(), x: px, y: py }))
}

/// `(x, y)` in `w`'s page coordinates when the screen point is inside its content area.
fn contains(w: &WebviewWindow, x: f64, y: f64) -> Option<(f64, f64)> {
    let scale = w.scale_factor().ok()?;
    let pos = w.inner_position().ok()?.to_logical::<f64>(scale);
    let size = w.inner_size().ok()?.to_logical::<f64>(scale);
    let (px, py) = (x - pos.x, y - pos.y);
    (px >= 0.0 && py >= 0.0 && px < size.width && py < size.height).then_some((px, py))
}

/// A drag between windows, relayed from the window that holds the mouse to the one under it.
/// `phase`: "over" (hover at x/y), "leave", "drop" (with the items), "cancel", "tab" (a tab torn off
/// another window and let go over this one: it moves here, tearoff.ts), "tabover" (such a tab is over
/// this window, or left it: `payload.on`; the window shows a green outline).
#[derive(Serialize, Deserialize, Clone)]
pub struct XDrag {
    pub phase: String,
    pub x: f64,
    pub y: f64,
    /// The dragged items and where they come from (the UI's own JSON: account, bucket, keys…).
    #[serde(default)]
    pub payload: serde_json::Value,
}

#[tauri::command]
pub fn xdrag(app: AppHandle, to: String, ev: XDrag) -> Result<(), String> {
    if to != "main" && !is_extra(&to) {
        return Err("Not a window label".into());
    }
    if ev.phase == "drop" || ev.phase == "tab" {
        // The drop target takes over: bring it forward, as a drop between apps does.
        if let Some(w) = app.get_webview_window(&to) {
            let _ = w.set_focus();
        }
    }
    app.emit_to(tauri::EventTarget::webview_window(&to), "xdrag", ev).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extra_labels() {
        assert!(is_extra("w2") && is_extra("w15"));
        assert!(!is_extra("main") && !is_extra("w") && !is_extra("wx") && !is_extra("w2b"));
    }

    #[test]
    fn init_is_reserialized_json() {
        assert_eq!(init_script(Some(r#"{"a":"</script>"}"#)), r#"window.__NX_INIT = {"a":"</script>"};"#);
        assert_eq!(init_script(Some("alert(1)")), "window.__NX_INIT = null;");
        assert_eq!(init_script(None), "window.__NX_INIT = null;");
    }
}
