//! System tray / macOS menu-bar icon and background running.
//!
//! - Every row has an icon ([`icon`]: white glyphs on filled circles like the macOS Battery menu,
//!   PNGs in `src-tauri/icons/menu` made from the app's own icons by `scripts/menu-icons.mjs`);
//!   the circle's color is the state (blue running / in use, green done, amber needs you, red failed).
//! - The tray menu starts with Open NoExplorer, then live transfers while there are any (fed by
//!   `jobs.rs` via [`on_job`]), then the remote
//!   accounts (fed by `config.rs` via [`set_accounts`]): choosing one opens the window on that
//!   account (`"tray-open-account"`). Then the sync pairs (fed by `sync.rs` via [`set_syncs`], only
//!   while that experiment is on): choosing one syncs it now, "Open Sync Folders…" emits
//!   `"tray-open-sync"`. Then Check for Updates / Quit. On macOS the overall % also
//!   appears next to the icon.
//! - Closing the window hides it (when `general.run_in_background` is on, see `lib.rs`);
//!   jobs keep running. On macOS the Dock icon is hidden while the window is hidden.
//! - [`visible`] says whether any window is shown; hiding/showing emits `"window-visibility"` (to
//!   each window, its own state) and lets `sizes.rs` / `devices.rs` park and resume their work
//!   (ADR-057). With more windows (experimental, windows.rs) the menu lists them after Open
//!   NoExplorer, plus New Window; only the main window hides to the tray, the others close.
//! - "Check for Updates…" emits `"tray-check-updates"`; the UI (`updater.ts`) does the check.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::{Mutex, OnceLock};

use tauri::image::Image;
use tauri::menu::{CheckMenuItem, IconMenuItem, IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, Wry};

use crate::config::Settings;
use crate::util::fmt_bytes;

const MAX_LINES: usize = 5;
const KEEP_FINISHED: usize = 3;

/// One transfer as shown in the tray menu.
#[derive(Clone)]
pub struct Line {
    id: String,
    kind: &'static str,
    label: String,
    bytes_done: u64,
    bytes_total: u64,
    status: &'static str,
}

impl Line {
    /// Running: what the job does (up, down, delete…); finished: how it ended.
    fn icon(&self) -> &'static str {
        match self.status {
            "running" => match self.kind {
                "up" | "delete" | "copy" | "move" | "dup" => self.kind,
                _ => "down",
            },
            "done" => "done",
            "cancelled" => "cancelled",
            _ => "failed",
        }
    }

    fn text(&self) -> String {
        let label: String = if self.label.chars().count() > 34 {
            format!("{}…", self.label.chars().take(33).collect::<String>())
        } else {
            self.label.clone()
        };
        match self.status {
            "running" if self.bytes_total > 0 => format!(
                "{label} — {}% ({} of {})",
                percent(self.bytes_done, self.bytes_total).unwrap_or(0),
                fmt_bytes(self.bytes_done),
                fmt_bytes(self.bytes_total)
            ),
            "running" => format!("{label} — preparing…"),
            "done" => format!("{label} — done"),
            "cancelled" => format!("{label} — cancelled"),
            _ => format!("{label} — failed"),
        }
    }
}

/// A remote account in the menu: (id, name, active, icon). The icon is the account's color (v2, M5):
/// a cloud on its color, or ✓ on its color for the open one.
type Account = (String, String, bool, String);
/// A sync pair in the menu: (id, icon, text).
pub type SyncLine = (String, &'static str, String);

/// The menu icon `name` (a file in `src-tauri/icons/menu`), decoded once.
fn icon(name: &str) -> Option<Image<'static>> {
    static ICONS: OnceLock<HashMap<&'static str, Image<'static>>> = OnceLock::new();
    macro_rules! icons {
        ($($n:literal),* $(,)?) => {
            [$(($n, &include_bytes!(concat!("../icons/menu/", $n, ".png"))[..])),*]
        };
    }
    ICONS
        .get_or_init(|| {
            icons![
                "up",
                "down",
                "delete",
                "copy",
                "move",
                "dup",
                "done",
                "failed",
                "cancelled",
                "transfers",
                "transfers-on",
                "account-violet",
                "account-violet-on",
                "account-cyan",
                "account-cyan-on",
                "account-pink",
                "account-pink-on",
                "account-teal",
                "account-teal-on",
                "account-olive",
                "account-olive-on",
                "account-slate",
                "account-slate-on",
                "add",
                "sync-run",
                "sync-ok",
                "sync-warn",
                "sync-fail",
                "sync-paused",
                "sync-new",
                "sync-open",
                "show",
                "window",
                "window-new",
                "updates",
                "quit",
            ]
            .into_iter()
            .filter_map(|(n, b)| Image::from_bytes(b).ok().map(|i| (n, i)))
            .collect()
        })
        .get(name)
        .cloned()
}

/// A menu row with one of the menu icons.
fn row(app: &AppHandle, id: impl AsRef<str>, text: &str, enabled: bool, ic: &str) -> tauri::Result<IconMenuItem<Wry>> {
    IconMenuItem::with_id(app, id.as_ref(), text, enabled, icon(ic), None::<&str>)
}

#[derive(Default)]
pub struct TrayState {
    lines: Mutex<Vec<Line>>,
    accounts: Mutex<Vec<Account>>,
    syncs: Mutex<Vec<SyncLine>>,
    /// Open windows (label, title), listed when there's more than one (windows.rs).
    windows: Mutex<Vec<(String, String)>>,
    sync_items: Mutex<Vec<IconMenuItem<Wry>>>,
    /// Ids currently in the menu; the menu is rebuilt only when this set changes.
    shown: Mutex<Vec<String>>,
    status_item: Mutex<Option<IconMenuItem<Wry>>>,
    line_items: Mutex<Vec<IconMenuItem<Wry>>>,
}

fn tray(app: &AppHandle) -> Option<TrayIcon> {
    app.tray_by_id("main")
}

/// Some window is shown (the main one not hidden to the tray, or another window open). Background
/// work that only feeds the UI (folder-size updates, device re-checks) parks while it's false
/// (ADR-057).
static VISIBLE: AtomicBool = AtomicBool::new(true);

pub fn visible() -> bool {
    VISIBLE.load(Relaxed)
}

/// Some window is on screen right now (`VISIBLE` lags it by the work it resumes).
static VISIBLE_ANY: AtomicBool = AtomicBool::new(true);

/// macOS: the Dock icon. Every window hidden to the tray, the app goes menu-bar-only unless
/// Settings → General → Keep in the Dock is on (the default since 0.5.16: the Dock's dot and its
/// right-click menu of windows and folders stay, a click on the icon brings the window back).
pub fn dock_policy(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let keep = app.state::<crate::state::AppState>().settings().general.keep_in_dock;
        let _ = app.set_activation_policy(if keep || VISIBLE_ANY.load(Relaxed) {
            tauri::ActivationPolicy::Regular
        } else {
            tauri::ActivationPolicy::Accessory
        });
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// Records the window state and tells each page whether its own window is shown
/// (`"window-visibility"`: a hidden page pauses its animations) and the modules that parked work
/// while everything was hidden.
fn set_visible(app: &AppHandle) {
    let mut any = false;
    for w in app.webview_windows().values() {
        let on = w.is_visible().unwrap_or(true);
        any |= on;
        let _ = w.emit_to(tauri::EventTarget::webview_window(w.label()), "window-visibility", on);
    }
    VISIBLE_ANY.store(any, Relaxed);
    dock_policy(app);
    if VISIBLE.swap(any, Relaxed) == any {
        return;
    }
    if any {
        crate::sizes::resume(app);
    }
    crate::devices::visibility_changed();
}

/// Whether the window is shown, for the UI at startup (a login start begins hidden, before the
/// UI could hear `"window-visibility"`).
#[tauri::command]
pub fn window_visible() -> bool {
    visible()
}

pub fn show_main(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
    set_visible(app);
}

/// Hides the main window to the tray. With no other window open, the app becomes menu-bar-only
/// (no Dock icon, no app switcher entry) in `set_visible`, unless it's kept in the Dock.
pub fn hide_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.hide();
    }
    set_visible(app);
}

/// A window opened, closed or changed its title: the tray's window list and the visibility follow.
pub fn windows_changed(app: &AppHandle) {
    set_visible(app);
    titles_changed(app);
}

/// A window's title changed (every folder it opens): the menu is rebuilt only when it lists the
/// windows (more than one) and a listed title differs. Rebuilding it on every navigation of a lone
/// window cost ~40 ms each time (perf.jsonl, P3).
pub fn titles_changed(app: &AppHandle) {
    let Some(st) = app.try_state::<TrayState>() else { return };
    let list = crate::windows::list(app);
    let listed = |l: &[(String, String)]| l.len() > 1;
    let mut cur = st.windows.lock().unwrap();
    let same = *cur == list || (!listed(&cur) && !listed(&list));
    *cur = list;
    drop(cur);
    if !same {
        rebuild(app);
    }
}

pub fn setup(app: &AppHandle, settings: &Settings) -> tauri::Result<()> {
    app.manage(TrayState::default());
    *app.state::<TrayState>().accounts.lock().unwrap() = accounts_of(settings);
    let menu = build_menu(app, &[])?;
    #[cfg(target_os = "macos")]
    let icon = Image::from_bytes(include_bytes!("../icons/tray.png"))?;
    #[cfg(not(target_os = "macos"))]
    let icon = app.default_window_icon().cloned().unwrap_or(Image::from_bytes(include_bytes!("../icons/32x32.png"))?);
    TrayIconBuilder::with_id("main")
        .icon(icon)
        .icon_as_template(true)
        .tooltip("NoExplorer")
        .menu(&menu)
        // Windows/Linux convention: left click opens the window, right click the menu.
        .show_menu_on_left_click(cfg!(target_os = "macos"))
        .on_menu_event(|app, ev| match ev.id().as_ref() {
            id if id.starts_with("acct:") => {
                show_main(app);
                let _ = app.emit_to(tauri::EventTarget::webview_window("main"), "tray-open-account", &id[5..]);
            }
            id if id.starts_with("sync:") => crate::sync::run_from_tray(app, &id[5..]),
            id if id.starts_with("jump:") => {
                if let Ok(i) = id[5..].parse() {
                    crate::jumpmenu::open(app, i);
                }
            }
            "new-window" => {
                show_main(app);
                let _ = app.emit_to(tauri::EventTarget::webview_window("main"), "tray-new-window", ());
            }
            "show" => show_main(app),
            "open-sync" => {
                show_main(app);
                let _ = app.emit_to(tauri::EventTarget::webview_window("main"), "tray-open-sync", ());
            }
            "add-account" => {
                show_main(app);
                let _ = app.emit_to(tauri::EventTarget::webview_window("main"), "tray-add-account", ());
            }
            "updates" => {
                show_main(app);
                let _ = app.emit_to(tauri::EventTarget::webview_window("main"), "tray-check-updates", ());
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|icon, ev| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev
                && !cfg!(target_os = "macos")
            {
                show_main(icon.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

/// A row of a menu built from data: an item, a submenu or a separator.
enum Entry {
    Item(MenuItem<Wry>),
    Sub(Submenu<Wry>),
    Sep(PredefinedMenuItem<Wry>),
    Check(CheckMenuItem<Wry>),
}

fn refs(v: &[Entry]) -> Vec<&dyn IsMenuItem<Wry>> {
    v.iter()
        .map(|e| match e {
            Entry::Item(i) => i as &dyn IsMenuItem<Wry>,
            Entry::Sub(i) => i,
            Entry::Sep(i) => i,
            Entry::Check(i) => i,
        })
        .collect()
}

/// The windows, their panes and recent folders (jumpmenu.rs) as tray rows. Submenus need ids of their
/// own: `jumpm:<n>`.
fn jump_entries(app: &AppHandle, rows: &[crate::jumpmenu::Row], subs: &mut usize) -> tauri::Result<Vec<Entry>> {
    use crate::jumpmenu::Row;
    let mut out = vec![];
    for r in rows {
        match r {
            Row::Sep => out.push(Entry::Sep(PredefinedMenuItem::separator(app)?)),
            Row::Head(t) => out.push(Entry::Item(MenuItem::with_id(app, "jumph", t, false, None::<&str>)?)),
            Row::Item { title, act, checked, kids } if kids.is_empty() => {
                let id = act.map_or("jumph".to_string(), |i| format!("jump:{i}"));
                out.push(if *checked {
                    Entry::Check(CheckMenuItem::with_id(app, &id, title, act.is_some(), true, None::<&str>)?)
                } else {
                    Entry::Item(MenuItem::with_id(app, &id, title, act.is_some(), None::<&str>)?)
                });
            }
            Row::Item { title, kids, .. } => {
                *subs += 1;
                let id = format!("jumpm:{subs}");
                let kids = jump_entries(app, kids, subs)?;
                out.push(Entry::Sub(Submenu::with_id_and_items(app, id, title, true, &refs(&kids))?));
            }
        }
    }
    Ok(out)
}

/// A window's folders changed (jumpmenu.rs): the window rows follow.
pub fn jump_changed(app: &AppHandle) {
    rebuild(app);
}

fn build_menu(app: &AppHandle, lines: &[Line]) -> tauri::Result<Menu<Wry>> {
    let st = app.state::<TrayState>();
    let status = row(app, "status", &summary(lines), false, summary_icon(lines))?;
    let line_items: Vec<IconMenuItem<Wry>> = lines
        .iter()
        .map(|l| row(app, format!("job:{}", l.id), &l.text(), false, l.icon()))
        .collect::<tauri::Result<_>>()?;
    let show = row(app, "show", "Open NoExplorer", true, "show")?;
    let accounts = st.accounts.lock().unwrap().clone();
    let header = MenuItem::with_id(app, "accounts", "Accounts", false, None::<&str>)?;
    let account_items: Vec<IconMenuItem<Wry>> = accounts
        .iter()
        .map(|(id, name, _, ic)| row(app, format!("acct:{id}"), name, true, ic))
        .collect::<tauri::Result<_>>()?;
    // The windows, each with its panes and their folders, and recent folders (design ref M7).
    let jump_rows = crate::jumpmenu::current(app, false);
    let mut subs = 0;
    let jump_items = jump_entries(app, &jump_rows, &mut subs)?;
    let syncs = st.syncs.lock().unwrap().clone();
    let sync_header = MenuItem::with_id(app, "syncs", "Sync Folders", false, None::<&str>)?;
    let sync_items: Vec<IconMenuItem<Wry>> = syncs
        .iter()
        .map(|(id, ic, text)| row(app, format!("sync:{id}"), text, true, ic))
        .collect::<tauri::Result<_>>()?;
    let new_window = row(app, "new-window", "New Window", true, "window-new")?;
    let open_sync = row(app, "open-sync", "Open Sync Folders…", true, "sync-open")?;
    let sep_sync = PredefinedMenuItem::separator(app)?;
    let add = row(app, "add-account", "Add Account…", true, "add")?;
    let updates = row(app, "updates", "Check for Updates…", true, "updates")?;
    let quit = row(app, "quit", "Quit NoExplorer", true, "quit")?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let sep4 = PredefinedMenuItem::separator(app)?;

    // Open first; transfers only while there are some (running or just finished); then accounts,
    // sync pairs, and the app's own items last, each group between separators.
    let mut items: Vec<&dyn IsMenuItem<Wry>> = vec![&show];
    // Each window with its panes and their folders, recent folders, then New Window.
    let sep0 = PredefinedMenuItem::separator(app)?;
    if !jump_items.is_empty() {
        items.push(&sep0);
        items.extend(refs(&jump_items));
    }
    items.push(&new_window);
    items.push(&sep1);
    if !lines.is_empty() {
        items.push(&status);
        items.extend(line_items.iter().map(|i| i as &dyn IsMenuItem<Wry>));
        items.push(&sep4);
    }
    if account_items.is_empty() {
        items.push(&add);
    } else {
        items.push(&header);
        items.extend(account_items.iter().map(|i| i as &dyn IsMenuItem<Wry>));
    }
    if !sync_items.is_empty() {
        items.extend([&sep_sync as &dyn IsMenuItem<Wry>, &sync_header]);
        items.extend(sync_items.iter().map(|i| i as &dyn IsMenuItem<Wry>));
        items.push(&open_sync);
    }
    items.extend([&sep2 as &dyn IsMenuItem<Wry>, &updates, &quit]);
    let menu = Menu::with_items(app, &items)?;

    *st.status_item.lock().unwrap() = Some(status);
    *st.line_items.lock().unwrap() = line_items;
    *st.sync_items.lock().unwrap() = sync_items;
    *st.shown.lock().unwrap() = lines.iter().map(|l| l.id.clone()).collect();
    Ok(menu)
}

/// Whole-number percentage, or None when the total isn't known yet.
fn percent(done: u64, total: u64) -> Option<u64> {
    (done * 100).checked_div(total)
}

/// Blue while something runs.
fn summary_icon(lines: &[Line]) -> &'static str {
    if lines.iter().any(|l| l.status == "running") { "transfers-on" } else { "transfers" }
}

fn summary(lines: &[Line]) -> String {
    let running: Vec<&Line> = lines.iter().filter(|l| l.status == "running").collect();
    if running.is_empty() {
        return "No active transfers".into();
    }
    let (done, total) = running.iter().fold((0, 0), |(d, t), l| (d + l.bytes_done, t + l.bytes_total));
    let pct = percent(done, total).map(|p| format!(" · {p}%")).unwrap_or_default();
    format!("{} active transfer{}{pct}", running.len(), if running.len() == 1 { "" } else { "s" })
}

/// Called by `jobs.rs` on every progress tick and on completion.
#[allow(clippy::too_many_arguments)]
pub fn on_job(
    app: &AppHandle,
    id: &str,
    kind: &'static str,
    label: &str,
    bytes_done: u64,
    bytes_total: u64,
    status: &'static str,
) {
    let Some(st) = app.try_state::<TrayState>() else { return };
    let lines = {
        let mut lines = st.lines.lock().unwrap();
        let line = Line { id: id.into(), kind, label: label.into(), bytes_done, bytes_total, status };
        match lines.iter_mut().find(|l| l.id == id) {
            Some(l) => *l = line,
            None => lines.insert(0, line),
        }
        // Running first (newest first), then the most recent finished ones.
        let (mut keep, finished): (Vec<Line>, Vec<Line>) = lines.drain(..).partition(|l| l.status == "running");
        keep.extend(finished.into_iter().take(KEEP_FINISHED));
        keep.truncate(MAX_LINES);
        *lines = keep;
        lines.clone()
    };
    refresh(app, &st, &lines);
}

fn refresh(app: &AppHandle, st: &TrayState, lines: &[Line]) {
    let Some(tray) = tray(app) else { return };
    let ids: Vec<String> = lines.iter().map(|l| l.id.clone()).collect();
    if *st.shown.lock().unwrap() != ids {
        if let Ok(menu) = build_menu(app, lines) {
            let _ = tray.set_menu(Some(menu));
        }
    } else {
        // Same rows: update texts in place (doesn't close an open menu). The items are cloned out
        // first: `set_text` waits for the main thread, which may be in `build_menu` waiting for
        // these very locks (a deadlock that froze the app once windows.rs rebuilt the menu there).
        let status = st.status_item.lock().unwrap().clone();
        if let Some(s) = status {
            let _ = s.set_text(summary(lines));
            let _ = s.set_icon(icon(summary_icon(lines)));
        }
        let items = st.line_items.lock().unwrap().clone();
        for (item, line) in items.iter().zip(lines) {
            let _ = item.set_text(line.text());
            let _ = item.set_icon(icon(line.icon()));
        }
    }
    let _ = tray.set_tooltip(Some(format!("NoExplorer — {}", summary(lines))));
    // macOS shows the title next to the menu-bar icon: a compact overall %.
    #[cfg(target_os = "macos")]
    {
        let running: Vec<&Line> = lines.iter().filter(|l| l.status == "running").collect();
        let (d, t) = running.iter().fold((0, 0), |(d, t), l| (d + l.bytes_done, t + l.bytes_total));
        let title = percent(d, t).filter(|_| !running.is_empty()).map(|p| format!("{p}%"));
        let _ = tray.set_title(title);
    }
}

fn accounts_of(s: &Settings) -> Vec<Account> {
    let active = s.active_profile().map(|p| p.id.clone()).unwrap_or_default();
    let colors = account_colors(s);
    s.profiles
        .iter()
        .zip(colors)
        .map(|(p, c)| {
            let on = p.id == active;
            (p.id.clone(), p.name.clone(), on, format!("account-{c}{}", if on { "-on" } else { "" }))
        })
        .collect()
}

/// The six account colors, in `src/colors.ts`'s order.
const COLORS: [&str; 6] = ["violet", "cyan", "pink", "teal", "olive", "slate"];

/// Each account's color, as `colors.ts` `accountColor` picks it: its own, else the least-used color
/// in list order (saved colors counted first); iPhones are slate.
fn account_colors(s: &Settings) -> Vec<&'static str> {
    let own = |c: &str| COLORS.iter().copied().find(|k| *k == c);
    let mut used = [0usize; 6];
    for p in &s.profiles {
        if let Some(i) = COLORS.iter().position(|k| *k == p.color) {
            used[i] += 1;
        }
    }
    s.profiles
        .iter()
        .map(|p| {
            if let Some(c) = own(&p.color) {
                return c;
            }
            let i = (0..COLORS.len()).fold(0, |a, i| if used[i] < used[a] { i } else { a });
            used[i] += 1;
            if p.kind == crate::config::ProviderKind::Iphone { "slate" } else { COLORS[i] }
        })
        .collect()
}

/// Called by `config.rs` whenever accounts change (add, rename, remove, switch).
pub fn set_accounts(app: &AppHandle, s: &Settings) {
    let Some(st) = app.try_state::<TrayState>() else { return };
    let accounts = accounts_of(s);
    if *st.accounts.lock().unwrap() == accounts {
        return;
    }
    *st.accounts.lock().unwrap() = accounts;
    rebuild(app);
}

/// Called by `sync.rs` when a pair starts or ends a run, and when pairs or the experiment change.
/// Same pairs: texts change in place (an open menu stays open); others: the menu is rebuilt.
pub fn set_syncs(app: &AppHandle, syncs: Vec<SyncLine>) {
    let Some(st) = app.try_state::<TrayState>() else { return };
    let same_ids = {
        let mut cur = st.syncs.lock().unwrap();
        if *cur == syncs {
            return;
        }
        let same = cur.len() == syncs.len() && cur.iter().zip(&syncs).all(|(a, b)| a.0 == b.0);
        *cur = syncs.clone();
        same
    };
    if same_ids {
        // Cloned out of the lock: `set_text` waits for the main thread (see `refresh`).
        let items = st.sync_items.lock().unwrap().clone();
        for (item, (_, ic, text)) in items.iter().zip(&syncs) {
            let _ = item.set_text(text);
            let _ = item.set_icon(icon(ic));
        }
    } else {
        rebuild(app);
    }
}

pub fn rebuild(app: &AppHandle) {
    let Some(st) = app.try_state::<TrayState>() else { return };
    let lines = st.lines.lock().unwrap().clone();
    if let (Some(tray), Ok(menu)) = (tray(app), build_menu(app, &lines)) {
        let _ = tray.set_menu(Some(menu));
    }
}

/// The updater relaunches with the same arguments, so an app started at login (`--hidden`) came back
/// hidden after an update, with only the tray icon. The frontend leaves this marker right before
/// relaunching (`show_after_relaunch`), and the next start shows the window when it finds a fresh one.
const RELAUNCH_MARKER: &str = "show-after-relaunch";
const MARKER_FRESH: std::time::Duration = std::time::Duration::from_secs(600);

fn marker_path(app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join(RELAUNCH_MARKER))
}

#[tauri::command]
pub fn show_after_relaunch(app: AppHandle) -> Result<(), String> {
    let p = marker_path(&app).ok_or("No config folder")?;
    if let Some(d) = p.parent() {
        std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    std::fs::write(&p, b"").map_err(|e| e.to_string())
}

/// Restarts into the version the updater just installed; false where Tauri's own restart should do it.
///
/// On macOS Tauri runs `open -n` while this process is still alive. The Dock then sees two copies at
/// once and gives the new one an icon of its own beside the pinned one, which it keeps. So a small
/// helper waits until this process is gone, then opens the app the way a click on its icon does.
#[tauri::command]
pub fn relaunch_updated(app: AppHandle) -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        let exe = tauri::process::current_binary(&app.env()).map_err(|e| e.to_string())?;
        // Not in a bundle (a dev build): nothing for the Dock to mix up.
        let Some(bundle) = exe.ancestors().find(|p| p.extension().is_some_and(|x| x == "app")) else {
            return Ok(false);
        };
        let args = std::env::args_os().skip(1);
        reopen_after(std::process::id(), "/usr/bin/open", bundle, args).spawn().map_err(|e| e.to_string())?;
        app.exit(0);
        Ok(true)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        Ok(false)
    }
}

/// Waits for `pid` to end (30 s at most), then runs `open <bundle> --args …`. Paths and arguments are
/// the script's own arguments, never part of its text. Tried again for a moment: LaunchServices can
/// still refuse right after the old copy ended.
#[cfg(target_os = "macos")]
fn reopen_after(
    pid: u32,
    open: &str,
    bundle: &std::path::Path,
    args: impl Iterator<Item = std::ffi::OsString>,
) -> std::process::Command {
    use std::os::unix::process::CommandExt;
    const SCRIPT: &str = r#"pid=$1; open=$2; app=$3; shift 3
n=0; while kill -0 "$pid" 2>/dev/null && [ $n -lt 300 ]; do sleep 0.1; n=$((n+1)); done
for t in 1 2 3 4 5; do sleep 0.2; "$open" "$app" --args "$@" && exit 0; sleep 0.5; done"#;
    let mut c = std::process::Command::new("/bin/sh");
    c.args(["-c", SCRIPT, "relaunch"]).arg(pid.to_string()).arg(open).arg(bundle).args(args);
    // Its own group and no shared output, so it outlives this process.
    c.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    c.process_group(0);
    c
}

/// True when this start is an update relaunch: the previous run left the marker, or the version
/// changed since the last start (that also covers updates from versions that didn't write it).
pub fn take_relaunch_marker(app: &AppHandle) -> bool {
    let marker = marker_path(app).is_some_and(|p| take_marker(&p));
    let version = app.package_info().version.to_string();
    let changed = app.path().app_config_dir().ok().is_some_and(|d| {
        // No record yet but the app was used before: the first start of a version that keeps one,
        // which is an update relaunch (or, at worst, one login start that shows the window).
        let used_before = d.join("config.json").exists();
        version_changed(&d.join("last-version"), &version, used_before)
    });
    marker || changed
}

/// Records `version` as the last one started; true when it differs from the one recorded before.
/// With nothing recorded, `used_before` decides (a brand-new install has nothing to compare).
fn version_changed(file: &std::path::Path, version: &str, used_before: bool) -> bool {
    let before = std::fs::read_to_string(file).ok();
    if before.as_deref() != Some(version) {
        if let Some(d) = file.parent() {
            let _ = std::fs::create_dir_all(d);
        }
        let _ = std::fs::write(file, version);
    }
    before.map_or(used_before, |b| b.trim() != version)
}

fn take_marker(p: &std::path::Path) -> bool {
    let fresh =
        std::fs::metadata(p).and_then(|m| m.modified()).is_ok_and(|t| t.elapsed().is_ok_and(|age| age < MARKER_FRESH));
    let _ = std::fs::remove_file(p);
    fresh
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn account_colors_match_colors_ts() {
        let prof =
            |id: &str, color: &str| crate::config::Profile { id: id.into(), color: color.into(), ..Default::default() };
        let s = Settings {
            profiles: vec![prof("a", ""), prof("b", "violet"), prof("c", ""), prof("d", "nonsense")],
            ..Default::default()
        };
        // violet is taken by b, so a gets the next least-used (cyan), c pink, d teal.
        assert_eq!(account_colors(&s), vec!["cyan", "violet", "pink", "teal"]);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn reopens_only_after_the_old_copy_is_gone() {
        use std::os::unix::fs::PermissionsExt;
        let d = std::env::temp_dir().join(format!("nx-reopen-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let (out, open) = (d.join("out"), d.join("open"));
        // Stands in for `open`: writes down what it was given.
        std::fs::write(&open, format!("#!/bin/sh\nprintf '%s\\n' \"$@\" > '{}'\n", out.display())).unwrap();
        std::fs::set_permissions(&open, std::fs::Permissions::from_mode(0o755)).unwrap();
        let mut old = std::process::Command::new("/bin/sleep").arg("30").spawn().unwrap();
        let app = std::path::Path::new("/Applications/It's $(here).app");
        let mut helper =
            reopen_after(old.id(), open.to_str().unwrap(), app, ["--hidden".into()].into_iter()).spawn().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(700));
        assert!(!out.exists(), "opened while the old copy was still running");
        old.kill().unwrap();
        old.wait().unwrap();
        assert!(helper.wait().unwrap().success());
        assert_eq!(std::fs::read_to_string(&out).unwrap(), "/Applications/It's $(here).app\n--args\n--hidden\n");
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn relaunch_marker_is_used_once_and_only_when_fresh() {
        let dir = std::env::temp_dir().join(format!("noexplorer-ut-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join(RELAUNCH_MARKER);
        assert!(!take_marker(&p), "no marker: a normal --hidden start stays hidden");
        std::fs::write(&p, b"").unwrap();
        assert!(take_marker(&p));
        assert!(!take_marker(&p), "used once");
        std::fs::write(&p, b"").unwrap();
        let old = std::time::SystemTime::now() - MARKER_FRESH - std::time::Duration::from_secs(5);
        std::fs::File::options().write(true).open(&p).unwrap().set_modified(old).unwrap();
        assert!(!take_marker(&p), "a stale marker (crash before relaunch) is ignored");
        assert!(!p.exists());
        let v = dir.join("last-version");
        assert!(!version_changed(&v, "0.4.23", false), "brand-new install: nothing to compare");
        assert!(!version_changed(&v, "0.4.23", true), "same version: a login start");
        assert!(version_changed(&v, "0.4.24", true), "new version: the relaunch after an update");
        assert!(!version_changed(&v, "0.4.24", true));
        std::fs::remove_file(&v).unwrap();
        assert!(version_changed(&v, "0.4.24", true), "no record but used before: updated from an older version");
        std::fs::remove_dir_all(dir).unwrap();
    }
}
