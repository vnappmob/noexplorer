//! The macOS menu bar (design F13): NoExplorer · File · Edit · View · Go · Window · Help. The UI
//! owns the one command list (src/menubar.ts) and sends it here whenever labels or what's available
//! change ("Undo Move to Trash", "Paste 2 items", dimmed items); this builds the native menu from it.
//! A click comes back to the window that sent the list as a "menu" event with the command's id.
//! Cut / Copy / Paste / Select All are the system's own items, so text fields keep working; the UI
//! takes the webview's copy / cut / paste events for files. Windows and Linux draw the same list
//! as a row in the window instead (menubar.ts), so this is a no-op there.

use serde::Deserialize;

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Deserialize, Debug)]
pub struct MenuEntry {
    /// Command id ("new-folder"); none for a separator or a system item.
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    label: String,
    /// Tauri accelerator ("CmdOrCtrl+Shift+N").
    #[serde(default)]
    accel: Option<String>,
    #[serde(default = "yes")]
    enabled: bool,
    /// A toggle: shown with ✓ when true.
    #[serde(default)]
    checked: Option<bool>,
    /// A system item: about, services, hide, hide_others, show_all, quit, minimize, zoom,
    /// fullscreen, cut, copy, paste, select_all, close_window.
    #[serde(default)]
    system: Option<String>,
    #[serde(default)]
    sep: bool,
    /// A menu of its own (Open with ▸).
    #[serde(default)]
    items: Option<Vec<MenuEntry>>,
}

fn yes() -> bool {
    true
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Deserialize, Debug)]
pub struct MenuDef {
    title: String,
    items: Vec<MenuEntry>,
}

/// Window that sent the menu last (the focused one): clicks go there.
static TARGET: std::sync::Mutex<String> = std::sync::Mutex::new(String::new());

#[tauri::command]
pub fn set_app_menu(app: tauri::AppHandle, window: tauri::WebviewWindow, menus: Vec<MenuDef>) -> Result<(), String> {
    *TARGET.lock().unwrap() = window.label().to_string();
    #[cfg(target_os = "macos")]
    {
        let menu = build(&app, &menus).map_err(|e| e.to_string())?;
        app.set_menu(menu.clone()).map_err(|e| e.to_string())?;
        // macOS lists every open window (folders and documents) under Window, with ✓ on the front one.
        if let Some(sub) = menu
            .items()
            .ok()
            .into_iter()
            .flatten()
            .filter_map(|i| i.as_submenu().cloned())
            .find(|s| s.text().is_ok_and(|t| t == "Window"))
        {
            let _ = sub.set_as_windows_menu_for_nsapp();
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, menus);
    Ok(())
}

/// Registered once at startup: app menu clicks go to the window that owns the menu.
pub fn on_event(app: &tauri::AppHandle, id: &str) {
    use tauri::{Emitter, EventTarget};
    let Some(cmd) = id.strip_prefix("m:") else { return };
    let label = TARGET.lock().unwrap().clone();
    if !label.is_empty() {
        let _ = app.emit_to(EventTarget::webview_window(&label), "menu", cmd.to_string());
    }
}

#[cfg(target_os = "macos")]
fn build(app: &tauri::AppHandle, menus: &[MenuDef]) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    let menu = tauri::menu::Menu::new(app)?;
    for m in menus {
        menu.append(&submenu(app, &m.title, true, &m.items)?)?;
    }
    Ok(menu)
}

#[cfg(target_os = "macos")]
fn submenu(
    app: &tauri::AppHandle,
    title: &str,
    enabled: bool,
    items: &[MenuEntry],
) -> tauri::Result<tauri::menu::Submenu<tauri::Wry>> {
    use tauri::menu::{CheckMenuItem, MenuItem, PredefinedMenuItem, Submenu};
    let sub = Submenu::new(app, title, enabled)?;
    for e in items {
        if e.sep {
            sub.append(&PredefinedMenuItem::separator(app)?)?;
            continue;
        }
        if let Some(s) = &e.system {
            let label = Some(e.label.as_str()).filter(|l| !l.is_empty());
            let item = match s.as_str() {
                "services" => PredefinedMenuItem::services(app, label)?,
                "hide" => PredefinedMenuItem::hide(app, label)?,
                "hide_others" => PredefinedMenuItem::hide_others(app, label)?,
                "show_all" => PredefinedMenuItem::show_all(app, label)?,
                "quit" => PredefinedMenuItem::quit(app, label)?,
                "minimize" => PredefinedMenuItem::minimize(app, label)?,
                "zoom" => PredefinedMenuItem::maximize(app, label)?,
                "fullscreen" => PredefinedMenuItem::fullscreen(app, label)?,
                "cut" => PredefinedMenuItem::cut(app, label)?,
                "copy" => PredefinedMenuItem::copy(app, label)?,
                "paste" => PredefinedMenuItem::paste(app, label)?,
                "select_all" => PredefinedMenuItem::select_all(app, label)?,
                "close_window" => PredefinedMenuItem::close_window(app, label)?,
                _ => continue,
            };
            sub.append(&item)?;
            continue;
        }
        if let Some(items) = e.items.as_ref().filter(|i| !i.is_empty()) {
            sub.append(&submenu(app, &e.label, e.enabled, items)?)?;
            continue;
        }
        let Some(id) = &e.id else { continue };
        let id = format!("m:{id}");
        match e.checked {
            Some(c) => sub.append(&CheckMenuItem::with_id(app, id, &e.label, e.enabled, c, e.accel.as_deref())?)?,
            None => sub.append(&MenuItem::with_id(app, id, &e.label, e.enabled, e.accel.as_deref())?)?,
        }
    }
    Ok(sub)
}
