//! Jump to a folder from outside the window (design ref M7, 2026-12-12): the Dock icon's right-click
//! menu (macOS) and the middle of the tray menu list every open window, and under each its panes in
//! order (this computer, then each remote view) with the folder each one shows. A pane's submenu opens
//! the folders around it (the folders the app has seen, a few levels), the one it shows checked. Last,
//! the five folders opened most recently in any window, and New Window.
//!
//! Each window sends its part (`set_jump_menu`, jumpmenu.ts) when it loses focus or hides, and once
//! after launch: never per navigation. Nothing asks a server when a menu opens. A closed window's part
//! goes (`forget`). A choice brings that window forward and sends it `"tray-open-folder"` with the pane
//! and the folder; a recent folder goes to the window that was in front.
//!
//! Tauri has no Dock menu, so on macOS the app delegate tao made gets an `applicationDockMenu:` method
//! added at launch (it has none of its own); the menu is a plain NSMenu whose items carry an index into
//! the list of actions.

use std::collections::HashMap;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use crate::config::JumpMenu;

/// At most this many actions in all (the UI already keeps each level short).
pub const MAX_ACTS: usize = 600;
/// Recent folders shown, from all windows.
pub const RECENT: usize = 5;

/// A folder (or a bucket's top: `prefix` ""), with the folders under it the app has seen.
#[derive(Deserialize, Clone, PartialEq, Debug)]
pub struct JumpNode {
    pub label: String,
    pub bucket: String,
    pub prefix: String,
    /// The folder the pane shows.
    #[serde(default)]
    pub on: bool,
    #[serde(default)]
    pub kids: Vec<JumpNode>,
}

/// One pane of a window: what it shows and the folders around it.
#[derive(Deserialize, Clone, PartialEq, Debug)]
pub struct JumpPane {
    /// "local", or the remote view's index in its window.
    pub pane: String,
    /// "Macintosh HD", "MinIO home".
    pub name: String,
    /// The folder it shows, shortened: "› media › Photos › 2026".
    pub at: String,
    pub account: String,
    pub bucket: String,
    pub prefix: String,
    /// The name of the level the folders start at (a bucket, a parent folder).
    pub head: String,
    pub nodes: Vec<JumpNode>,
}

/// A folder opened lately, with when (ms since 1970) to merge the windows' lists.
#[derive(Deserialize, Clone, PartialEq, Debug)]
pub struct JumpRecent {
    pub label: String,
    pub pane: String,
    pub account: String,
    pub bucket: String,
    pub prefix: String,
    pub at: f64,
}

/// A window's part of the menus.
#[derive(Deserialize, Clone, PartialEq, Debug)]
pub struct JumpWindow {
    pub title: String,
    pub panes: Vec<JumpPane>,
    #[serde(default)]
    pub recent: Vec<JumpRecent>,
}

/// Where a folder opens: a pane of a window (`"tray-open-folder"`'s payload).
#[derive(Serialize, Clone, PartialEq, Debug)]
pub struct Place {
    pub pane: String,
    pub account: String,
    pub bucket: String,
    pub prefix: String,
}

/// What a menu item does.
#[derive(Clone, PartialEq, Debug)]
pub enum Act {
    /// Open a folder in a window ("" = the window that was in front).
    Open {
        window: String,
        place: Place,
    },
    Focus(String),
    NewWindow,
}

/// A row of the menus, built once for both (`rows`), numbered by `act`.
#[derive(Clone, PartialEq, Debug)]
pub enum Row {
    Head(String),
    Sep,
    Item { title: String, act: Option<usize>, checked: bool, kids: Vec<Row> },
}

#[derive(Default)]
pub struct JumpState {
    pub windows: Mutex<HashMap<String, JumpWindow>>,
    /// The window that sent last (it lost focus last, so it was in front).
    pub front: Mutex<String>,
    /// Every action in the menus, by the index their items carry.
    pub acts: Mutex<Vec<Act>>,
}

/// Window labels in the menus' order: main, then w1, w2… (as `windows::list`).
fn order(label: &str) -> u32 {
    crate::windows::order(label)
}

/// The menus' rows and their actions. `windows`: (label, title) of the open windows; `show`: the parts
/// Settings → General turns on; `new_window`: end with New Window (the Dock; the tray has its own).
pub fn rows(
    windows: &[(String, String)],
    parts: &HashMap<String, JumpWindow>,
    show: &JumpMenu,
    new_window: bool,
) -> (Vec<Row>, Vec<Act>) {
    let mut acts: Vec<Act> = vec![];
    // One place is kept for New Window, always the last action.
    fn push(a: Act, acts: &mut Vec<Act>) -> Option<usize> {
        if acts.len() >= MAX_ACTS - 1 && a != Act::NewWindow {
            return None;
        }
        acts.push(a);
        Some(acts.len() - 1)
    }
    fn nodes(win: &str, pane: &JumpPane, ns: &[JumpNode], acts: &mut Vec<Act>, out: &mut Vec<Row>) {
        for n in ns {
            if acts.len() >= MAX_ACTS - 1 {
                return;
            }
            let place = Place {
                pane: pane.pane.clone(),
                account: pane.account.clone(),
                bucket: n.bucket.clone(),
                prefix: n.prefix.clone(),
            };
            acts.push(Act::Open { window: win.to_string(), place });
            let act = Some(acts.len() - 1);
            let mut kids = vec![];
            if !n.kids.is_empty() {
                // An item with a submenu can't be chosen itself: its folder is the submenu's first row.
                kids.push(Row::Item { title: format!("Open “{}”", n.label), act, checked: false, kids: vec![] });
                kids.push(Row::Sep);
                nodes(win, pane, &n.kids, acts, &mut kids);
            }
            out.push(Row::Item { title: n.label.clone(), act, checked: n.on, kids });
        }
    }
    let mut out = vec![];
    let mut list: Vec<&(String, String)> = if show.windows { windows.iter().collect() } else { vec![] };
    list.sort_by_key(|(l, _)| order(l));
    for (label, title) in list {
        let part = parts.get(label);
        // The title the window sent with its folders is as fresh as they are.
        let title = part.map(|p| p.title.as_str()).filter(|t| !t.is_empty()).unwrap_or(title);
        let title = if title.is_empty() { "NoExplorer" } else { title };
        if !out.is_empty() {
            out.push(Row::Sep);
        }
        let act = push(Act::Focus(label.clone()), &mut acts);
        out.push(Row::Item { title: title.to_string(), act, checked: false, kids: vec![] });
        let panes = if show.folders { part.map(|p| p.panes.as_slice()).unwrap_or_default() } else { &[] };
        for pane in panes {
            let here = Place {
                pane: pane.pane.clone(),
                account: pane.account.clone(),
                bucket: pane.bucket.clone(),
                prefix: pane.prefix.clone(),
            };
            let open = push(Act::Open { window: label.clone(), place: here }, &mut acts);
            let shown = pane.at.rsplit(" › ").next().unwrap_or(&pane.name).trim_start_matches("› ");
            let mut kids = vec![Row::Item {
                title: format!("Show “{shown}” in this window"),
                act: open,
                checked: false,
                kids: vec![],
            }];
            if !pane.nodes.is_empty() {
                kids.push(Row::Sep);
                if !pane.head.is_empty() {
                    kids.push(Row::Head(pane.head.clone()));
                }
                nodes(label, pane, &pane.nodes, &mut acts, &mut kids);
            }
            let text = if pane.at.is_empty() { pane.name.clone() } else { format!("{}  {}", pane.name, pane.at) };
            out.push(Row::Item { title: text, act: None, checked: false, kids });
        }
    }
    // The newest folders of all windows, each once.
    let mut recent: Vec<&JumpRecent> =
        if show.recent { parts.values().flat_map(|p| &p.recent).collect() } else { vec![] };
    recent.sort_by(|a, b| b.at.total_cmp(&a.at));
    let mut seen = std::collections::HashSet::new();
    let recent: Vec<&JumpRecent> = recent
        .into_iter()
        .filter(|r| seen.insert((r.pane == "local", r.account.clone(), r.bucket.clone(), r.prefix.clone())))
        .take(RECENT)
        .collect();
    if !recent.is_empty() {
        out.push(Row::Sep);
        out.push(Row::Head("Recent".into()));
        for r in recent {
            let place = Place {
                pane: r.pane.clone(),
                account: r.account.clone(),
                bucket: r.bucket.clone(),
                prefix: r.prefix.clone(),
            };
            let act = push(Act::Open { window: String::new(), place }, &mut acts);
            out.push(Row::Item { title: r.label.clone(), act, checked: false, kids: vec![] });
        }
    }
    // Always the last action, so the tray's list (without the row) and the Dock's number alike.
    let act = push(Act::NewWindow, &mut acts);
    if new_window {
        if !out.is_empty() {
            out.push(Row::Sep);
        }
        out.push(Row::Item { title: "New Window".into(), act, checked: false, kids: vec![] });
    }
    (out, acts)
}

/// The rows as the app has them now (open windows from `windows::list`), and their actions kept for
/// the clicks. Both menus are built from one call, so their indexes agree.
pub fn current(app: &AppHandle, new_window: bool) -> Vec<Row> {
    let Some(st) = app.try_state::<JumpState>() else { return vec![] };
    let wins = crate::windows::list(app);
    let show = app.state::<crate::state::AppState>().settings().general.jump_menu;
    let (rows, acts) = rows(&wins, &st.windows.lock().unwrap(), &show, new_window);
    *st.acts.lock().unwrap() = acts;
    rows
}

/// A window's part changed (jumpmenu.ts): rebuild the tray menu and the Dock menu.
#[tauri::command]
pub fn set_jump_menu(app: AppHandle, window: WebviewWindow, menu: JumpWindow) {
    let Some(st) = app.try_state::<JumpState>() else { return };
    let label = window.label().to_string();
    *st.front.lock().unwrap() = label.clone();
    {
        let mut cur = st.windows.lock().unwrap();
        if cur.get(&label) == Some(&menu) {
            return;
        }
        cur.insert(label, menu);
    }
    changed(&app);
}

/// A window closed: its part goes.
pub fn forget(app: &AppHandle, label: &str) {
    let Some(st) = app.try_state::<JumpState>() else { return };
    if st.windows.lock().unwrap().remove(label).is_some() {
        changed(app);
    }
}

/// Settings → General changed what the menus show.
pub fn refresh(app: &AppHandle) {
    if app.try_state::<JumpState>().is_some() {
        changed(app);
    }
}

fn changed(app: &AppHandle) {
    // Both menus number their items from the same rows (`current`), whichever was built last.
    crate::tray::jump_changed(app);
    #[cfg(target_os = "macos")]
    {
        let app2 = app.clone();
        let _ = app.run_on_main_thread(move || mac::rebuild(&app2));
    }
}

/// A menu item for action `i` was chosen.
pub fn open(app: &AppHandle, i: usize) {
    let Some(st) = app.try_state::<JumpState>() else { return };
    let act = st.acts.lock().unwrap().get(i).cloned();
    match act {
        Some(Act::Open { window, place }) => {
            let front = st.front.lock().unwrap().clone();
            let to = if window.is_empty() { front } else { window };
            let to = if app.get_webview_window(&to).is_some() { to } else { "main".to_string() };
            crate::windows::focus(app, &to);
            let _ = app.emit_to(tauri::EventTarget::webview_window(&to), "tray-open-folder", place);
        }
        Some(Act::Focus(label)) => crate::windows::focus(app, &label),
        Some(Act::NewWindow) => {
            crate::tray::show_main(app);
            let _ = app.emit_to(tauri::EventTarget::webview_window("main"), "tray-new-window", ());
        }
        None => {}
    }
}

/// Shows a folder, or a file in its folder, in the NoExplorer window that was in front: a window with one
/// file has no panes. `key` as in `Job::made`; no account: this computer.
#[tauri::command]
pub fn show_place(app: AppHandle, account: Option<String>, bucket: Option<String>, key: String) {
    let front = app.try_state::<JumpState>().map(|s| s.front.lock().unwrap().clone()).unwrap_or_default();
    let to = if app.get_webview_window(&front).is_some() { front } else { "main".to_string() };
    crate::windows::focus(&app, &to);
    let what = serde_json::json!({ "account": account, "bucket": bucket, "key": key });
    let _ = app.emit_to(tauri::EventTarget::webview_window(&to), "show-place", what);
}

pub fn setup(app: &AppHandle) {
    app.manage(JumpState::default());
    #[cfg(target_os = "macos")]
    mac::install(app);
}

#[cfg(target_os = "macos")]
mod mac {
    use std::cell::RefCell;
    use std::sync::OnceLock;

    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, NSObject, Sel};
    use objc2::{MainThreadMarker, MainThreadOnly, define_class, msg_send, sel};
    use objc2_app_kit::{NSApplication, NSMenu, NSMenuItem};
    use objc2_foundation::NSString;
    use tauri::{AppHandle, Manager};

    use super::Row;

    static APP: OnceLock<AppHandle> = OnceLock::new();

    thread_local! {
        /// The Dock menu the delegate hands out, and the target its items call.
        static MENU: RefCell<Option<Retained<NSMenu>>> = const { RefCell::new(None) };
        static TARGET: RefCell<Option<Retained<Target>>> = const { RefCell::new(None) };
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[name = "NoExplorerDockTarget"]
        struct Target;

        impl Target {
            #[unsafe(method(open:))]
            fn open(&self, item: &NSMenuItem) {
                if let (Some(app), Ok(i)) = (APP.get(), usize::try_from(item.tag())) {
                    super::open(app, i);
                }
            }
        }
    );

    impl Target {
        fn new(mtm: MainThreadMarker) -> Retained<Self> {
            let this = Self::alloc(mtm).set_ivars(());
            unsafe { msg_send![super(this), init] }
        }
    }

    /// `-[delegate applicationDockMenu:]`: the menu built last, or nil (the Dock's own items only).
    unsafe extern "C-unwind" fn dock_menu(_this: *mut AnyObject, _sel: Sel, _app: *mut AnyObject) -> *mut NSMenu {
        MENU.with(|m| m.borrow().as_ref().map_or(std::ptr::null_mut(), |m| Retained::as_ptr(m) as *mut NSMenu))
    }

    /// Adds `applicationDockMenu:` to the app delegate's class. Setup runs on the main thread, after
    /// tao made its delegate. If the class ever has the method itself, `class_addMethod` leaves it be.
    pub fn install(app: &AppHandle) {
        let _ = APP.set(app.clone());
        let Some(mtm) = MainThreadMarker::new() else { return };
        let ns_app = NSApplication::sharedApplication(mtm);
        let delegate: Option<Retained<AnyObject>> = unsafe { msg_send![&ns_app, delegate] };
        let Some(delegate) = delegate else { return };
        let cls = delegate.class() as *const _ as *mut objc2::runtime::AnyClass;
        let imp: objc2::runtime::Imp = unsafe {
            std::mem::transmute::<
                unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> *mut NSMenu,
                objc2::runtime::Imp,
            >(dock_menu)
        };
        let added = unsafe { objc2::ffi::class_addMethod(cls, sel!(applicationDockMenu:), imp, c"@@:@".as_ptr()) };
        if !added.as_bool() {
            crate::diag::log("dock-menu", "the app delegate already has applicationDockMenu:");
        }
        TARGET.with(|t| *t.borrow_mut() = Some(Target::new(mtm)));
    }

    fn item(mtm: MainThreadMarker, title: &str, tag: Option<usize>) -> Retained<NSMenuItem> {
        let title = NSString::from_str(title);
        let empty = NSString::from_str("");
        let action = tag.map(|_| sel!(open:));
        let it =
            unsafe { NSMenuItem::initWithTitle_action_keyEquivalent(NSMenuItem::alloc(mtm), &title, action, &empty) };
        if let Some(i) = tag {
            it.setTag(i as isize);
            TARGET.with(|t| unsafe { it.setTarget(t.borrow().as_deref().map(|t| t as &AnyObject)) });
        }
        it
    }

    /// Adds `rows` to `menu`.
    fn fill(mtm: MainThreadMarker, menu: &NSMenu, rows: &[Row]) {
        for r in rows {
            match r {
                Row::Sep => menu.addItem(&NSMenuItem::separatorItem(mtm)),
                Row::Head(t) => {
                    let it = item(mtm, t, None);
                    it.setEnabled(false);
                    menu.addItem(&it);
                }
                Row::Item { title, act, checked, kids } => {
                    let it = item(mtm, title, *act);
                    it.setEnabled(act.is_some() || !kids.is_empty());
                    if *checked {
                        it.setState(objc2_app_kit::NSControlStateValueOn);
                    }
                    if !kids.is_empty() {
                        let sub = NSMenu::new(mtm);
                        sub.setAutoenablesItems(false);
                        fill(mtm, &sub, kids);
                        it.setSubmenu(Some(&sub));
                    }
                    menu.addItem(&it);
                }
            }
        }
    }

    pub fn rebuild(app: &AppHandle) {
        let Some(mtm) = MainThreadMarker::new() else { return };
        if app.try_state::<super::JumpState>().is_none() {
            return;
        }
        let rows = super::current(app, true);
        let menu = NSMenu::new(mtm);
        menu.setAutoenablesItems(false);
        fill(mtm, &menu, &rows);
        MENU.with(|m| *m.borrow_mut() = Some(menu));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node(label: &str, prefix: &str, on: bool, kids: Vec<JumpNode>) -> JumpNode {
        JumpNode { label: label.into(), bucket: "b".into(), prefix: prefix.into(), on, kids }
    }

    fn pane(id: &str, nodes: Vec<JumpNode>) -> JumpPane {
        JumpPane {
            pane: id.into(),
            name: "MinIO".into(),
            at: "› b › x".into(),
            account: "a".into(),
            bucket: "b".into(),
            prefix: "x/".into(),
            head: "b".into(),
            nodes,
        }
    }

    fn recent(label: &str, prefix: &str, at: f64) -> JumpRecent {
        JumpRecent {
            label: label.into(),
            pane: "0".into(),
            account: "a".into(),
            bucket: "b".into(),
            prefix: prefix.into(),
            at,
        }
    }

    #[test]
    fn windows_in_order_with_their_panes_and_folders() {
        let mut parts = HashMap::new();
        parts.insert(
            "w2".to_string(),
            JumpWindow {
                title: "Second".into(),
                panes: vec![pane("0", vec![])],
                recent: vec![recent("old", "o/", 1.0)],
            },
        );
        parts.insert(
            "main".to_string(),
            JumpWindow {
                title: "First".into(),
                panes: vec![pane("0", vec![node("x", "x/", true, vec![node("y", "x/y/", false, vec![])])])],
                recent: vec![recent("new", "n/", 3.0), recent("again", "o/", 2.0)],
            },
        );
        let wins = vec![("w2".to_string(), "t2".to_string()), ("main".to_string(), "t1".to_string())];
        let all = JumpMenu { windows: true, folders: true, recent: true };
        let (rows, acts) = rows(&wins, &parts, &all, true);
        let titles: Vec<String> = rows
            .iter()
            .filter_map(|r| match r {
                Row::Item { title, .. } => Some(title.clone()),
                Row::Head(t) => Some(format!("#{t}")),
                Row::Sep => None,
            })
            .collect();
        assert_eq!(
            titles,
            ["First", "MinIO  › b › x", "Second", "MinIO  › b › x", "#Recent", "new", "again", "New Window"]
        );
        // main's pane: show it here, then x (checked) with y under it.
        let Row::Item { kids, .. } = &rows[1] else { panic!() };
        let Row::Item { title, act: Some(i), checked: true, kids: inner } = &kids[3] else { panic!("{kids:?}") };
        assert_eq!(title, "x");
        assert!(matches!(&acts[*i], Act::Open { window, place } if window == "main" && place.prefix == "x/"));
        assert_eq!(inner.len(), 3); // Open “x”, separator, y
        // The recent folders go to the window in front, newest first, each folder once.
        assert!(
            acts.iter().any(|a| matches!(a, Act::Open { window, place } if window.is_empty() && place.prefix == "n/"))
        );
        assert!(matches!(acts.last(), Some(Act::NewWindow)));
    }

    #[test]
    fn a_window_that_sent_nothing_is_still_listed() {
        let (rows, acts) =
            rows(&[("main".to_string(), "Home".to_string())], &HashMap::new(), &JumpMenu::default(), false);
        assert_eq!(rows.len(), 1);
        assert_eq!(acts, [Act::Focus("main".into()), Act::NewWindow]);
    }

    #[test]
    fn only_the_parts_settings_turn_on() {
        let mut parts = HashMap::new();
        parts.insert(
            "main".to_string(),
            JumpWindow {
                title: "First".into(),
                panes: vec![pane("0", vec![])],
                recent: vec![recent("secret", "s/", 1.0)],
            },
        );
        let wins = vec![("main".to_string(), "t".to_string())];
        let titles = |show: &JumpMenu| -> Vec<String> {
            rows(&wins, &parts, show, true)
                .0
                .iter()
                .filter_map(|r| match r {
                    Row::Item { title, .. } => Some(title.clone()),
                    Row::Head(t) => Some(format!("#{t}")),
                    Row::Sep => None,
                })
                .collect()
        };
        // Recent folders are off by default.
        assert_eq!(titles(&JumpMenu::default()), ["First", "MinIO  › b › x", "New Window"]);
        assert_eq!(titles(&JumpMenu { windows: true, folders: false, recent: false }), ["First", "New Window"]);
        assert_eq!(titles(&JumpMenu { windows: false, folders: true, recent: false }), ["New Window"]);
        assert_eq!(
            titles(&JumpMenu { windows: false, folders: false, recent: true }),
            ["#Recent", "secret", "New Window"]
        );
        let (rows, _) = rows(&wins, &parts, &JumpMenu { windows: false, folders: false, recent: false }, true);
        assert!(matches!(rows.first(), Some(Row::Item { .. })), "no separator before New Window alone");
    }
}
