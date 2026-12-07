//! Each window's size and place across launches: `window-state.json` in the config folder, by
//! window label (`main`, `w2`…). Recorded when a window moves or resizes (written half a second
//! after the last change, so a drag is one write and a killed dev build still keeps it) and put back
//! when the window is made. Maximized and full screen come back too; the size kept is the one the
//! window had before, so leaving them restores it. A place that is on no screen any more (a display
//! that was unplugged) is skipped and the window keeps the system's default place.
//!
//! Our own few lines rather than tauri-plugin-window-state: one more dependency for this little.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Runtime, Window};

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
struct Bounds {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    #[serde(default)]
    max: bool,
    #[serde(default)]
    full: bool,
}

static STATES: Mutex<Option<HashMap<String, Bounds>>> = Mutex::new(None);
static GEN: AtomicU64 = AtomicU64::new(0);

/// Below this a saved size is a mistake (a window squeezed while hidden): ignore it.
const MIN_W: f64 = 400.0;
const MIN_H: f64 = 300.0;

fn file<R: Runtime>(app: &AppHandle<R>) -> Option<std::path::PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("window-state.json"))
}

fn with_states<R: Runtime, T>(app: &AppHandle<R>, f: impl FnOnce(&mut HashMap<String, Bounds>) -> T) -> T {
    let mut g = STATES.lock().unwrap_or_else(|e| e.into_inner());
    let map = g.get_or_insert_with(|| {
        file(app).and_then(|f| std::fs::read(f).ok()).and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
    });
    f(map)
}

/// Puts a window back where it was last time. Call right after it's made, while it's still hidden:
/// on a shown window macOS animates the move and the zoom, so the window slid into place at launch.
/// Returns whether it was full screen; go full screen only once it's shown (a hidden window can't
/// enter its own Space).
pub fn restore<R: Runtime>(w: &tauri::WebviewWindow<R>) -> bool {
    let app = w.app_handle();
    let Some(b) = with_states(app, |m| m.get(w.label()).copied()) else { return false };
    if b.w >= MIN_W && b.h >= MIN_H {
        let _ = w.set_size(LogicalSize::new(b.w, b.h));
    }
    if on_screen(app, b) {
        let _ = w.set_position(LogicalPosition::new(b.x, b.y));
    }
    if b.max && !b.full {
        let _ = w.maximize();
    }
    b.full
}

/// Runs `show` once the window has reached the place [`restore`] gave it. On macOS tao maximizes
/// later, on the main dispatch queue (`set_maximized_async`): showing right away let the zoom run on
/// a shown window, which macOS animates. Queued behind it, the window first appears maximized.
pub fn then_show(show: impl FnOnce() + Send + 'static) {
    #[cfg(target_os = "macos")]
    dispatch2::DispatchQueue::main().exec_async(show);
    #[cfg(not(target_os = "macos"))]
    show();
}

/// The window's title bar is on some display (logical points, each display at its own scale).
fn on_screen<R: Runtime>(app: &AppHandle<R>, b: Bounds) -> bool {
    let Ok(mons) = app.available_monitors() else { return false };
    // A point a little inside the top-left corner: enough of the title bar to grab it.
    let (px, py) = (b.x + 60.0, b.y + 12.0);
    mons.iter().any(|m| {
        let s = m.scale_factor();
        let p = m.position().to_logical::<f64>(s);
        let z = m.size().to_logical::<f64>(s);
        px >= p.x && px < p.x + z.width && py >= p.y && py < p.y + z.height
    })
}

/// A window moved or resized: remember it, and write the file once things settle.
pub fn track<R: Runtime>(w: &Window<R>) {
    // A hidden or minimized window reports sizes nobody chose.
    if !w.is_visible().unwrap_or(false) || w.is_minimized().unwrap_or(false) {
        return;
    }
    let full = w.is_fullscreen().unwrap_or(false);
    let max = w.is_maximized().unwrap_or(false);
    let Ok(scale) = w.scale_factor() else { return };
    let app = w.app_handle().clone();
    let label = w.label().to_string();
    let now = (!full && !max)
        .then(|| {
            Some((w.outer_position().ok()?.to_logical::<f64>(scale), w.inner_size().ok()?.to_logical::<f64>(scale)))
        })
        .flatten();
    let changed = with_states(&app, |m| {
        let old = m.get(&label).copied();
        // Maximized or full screen: keep the size it had before, so leaving them goes back to it.
        let b = match (now, old) {
            (Some((p, z)), _) => Bounds { x: p.x, y: p.y, w: z.width, h: z.height, max, full },
            (None, Some(o)) => Bounds { max, full, ..o },
            (None, None) => return false,
        };
        if old == Some(b) {
            return false;
        }
        m.insert(label, b);
        true
    });
    if !changed {
        return;
    }
    let ticket = GEN.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(500));
        if GEN.load(Ordering::SeqCst) == ticket {
            save(&app);
        }
    });
}

fn save<R: Runtime>(app: &AppHandle<R>) {
    let Some(f) = file(app) else { return };
    let bytes = with_states(app, |m| serde_json::to_vec_pretty(m).unwrap_or_default());
    if let Some(dir) = f.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    // Through a temp file: a crash mid-write never leaves half a file.
    let tmp = f.with_extension("json.tmp");
    if std::fs::write(&tmp, bytes).is_ok() {
        let _ = std::fs::rename(&tmp, &f);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounds_read_old_files_without_flags() {
        let b: Bounds = serde_json::from_str(r#"{"x":10,"y":20,"w":1200,"h":800}"#).unwrap();
        assert_eq!(b, Bounds { x: 10.0, y: 20.0, w: 1200.0, h: 800.0, max: false, full: false });
    }
}
