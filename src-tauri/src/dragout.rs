//! Dragging files out of NoExplorer into other apps: a browser's upload box, Finder, Mail (ADR-053).
//!
//! The webview can't hand real files to other apps through HTML5 drag & drop (and the app doesn't
//! use HTML5 DnD at all, ADR-003). So the in-app drag (mouse events, `dnd.ts`) hands over here when
//! the pointer leaves the window with the button still down, and `drag_out` starts a native drag
//! session with the files' URLs, like a drag that began in Finder.
//!
//! Remote files are downloaded into the temp folder first (`drag_out_prepare`, wiped at launch with
//! the rest of `temp_root`): browsers only accept files that already exist; file promises (download
//! on drop) are understood by Finder and Mail only. These are copies, so ADR-006 isn't touched.
//!
//! macOS (AppKit) and Linux (GTK 3, on X11 and Wayland): our own few lines instead of a crate. Windows
//! (COM `IDropSource` + `DoDragDrop`) comes once it can be tried on a real machine.

use futures::{StreamExt, stream};
use tauri::State;

use crate::jobs::Job;
use crate::state::AppState;
use crate::transfer::{FILE_CONCURRENCY, temp_root};
use crate::util::{file_name, safe_rel};

/// Is the window under screen point `(x, y)` (logical, top-left origin, as `MouseEvent.screenX/Y`)
/// another app's? While the button is held the webview keeps getting the moves even where another
/// app's window covers ours (Mail's New Message over this window), so leaving our frame isn't the
/// only way into another app: `dnd.ts` asks this and hands the drag to the system there too.
/// Sync on purpose: Tauri runs sync commands on the main thread, which AppKit wants.
#[tauri::command]
pub fn drag_foreign(x: f64, y: f64) -> bool {
    foreign_at(x, y)
}

/// See [`drag_foreign`]. False where it can't be known (Windows, Wayland, off the main thread).
pub fn foreign_at(x: f64, y: f64) -> bool {
    #[cfg(target_os = "macos")]
    {
        mac::foreign_at(x, y)
    }
    #[cfg(target_os = "linux")]
    {
        let _ = (x, y); // asked during a drag: GDK looks under the pointer itself
        linux::foreign_under_pointer()
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = (x, y);
        false
    }
}

/// Can this system say where windows are on the screen? Wayland doesn't tell apps, so there a drag to
/// another NoExplorer window goes through the system like one to any other app.
pub fn positions_known() -> bool {
    #[cfg(target_os = "linux")]
    {
        !linux::wayland()
    }
    #[cfg(not(target_os = "linux"))]
    {
        true
    }
}

/// Starts a native drag of `paths` (absolute, existing) from under the pointer.
#[tauri::command]
pub async fn drag_out(window: tauri::WebviewWindow, paths: Vec<String>) -> Result<(), String> {
    let paths: Vec<String> = paths.into_iter().filter(|p| std::path::Path::new(p).is_absolute()).collect();
    if paths.is_empty() {
        return Err("Nothing to drag".into());
    }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        let (tx, rx) = tokio::sync::oneshot::channel();
        let n = paths.len();
        // AppKit and GTK want the main thread; `with_webview` runs there.
        window
            .with_webview(move |wv| {
                #[cfg(target_os = "macos")]
                let r = mac::start(wv.ns_window(), &paths);
                #[cfg(target_os = "linux")]
                let r = linux::start(&wv.inner(), &paths);
                let _ = tx.send(r);
            })
            .map_err(|e| e.to_string())?;
        let r = rx.await.map_err(|_| "The drag didn't start".to_string())?;
        // Counts only, never paths: enough to tell "never called" from "refused" from "dropped".
        crate::diag::log("drag-out", &format!("start {n} item(s): {}", r.as_ref().err().map_or("ok", |e| e)));
        r
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = (window, paths);
        Err("Dragging files out isn't available on this system yet".into())
    }
}

/// Most a drag-out downloads before it starts; past this, a normal download is the better tool.
pub const DRAG_OUT_MAX: u64 = 200 * 1024 * 1024;

/// Downloads remote files and folders (keys ending in `/`, with everything below them) into a fresh
/// temp folder for `drag_out` and Share… (`share_local`); returns the local path of each item, in order. Folders are listed
/// first, so going over [`DRAG_OUT_MAX`] is refused before anything downloads.
#[tauri::command]
pub async fn drag_out_prepare(
    state: State<'_, AppState>,
    account: Option<String>,
    bucket: String,
    keys: Vec<String>,
) -> Result<Vec<String>, String> {
    let c = state.remote(account.as_deref())?;
    let dir = temp_root().join(format!("drag-{}", uuid::Uuid::new_v4()));
    let mut tops = vec![];
    let mut files: Vec<(String, std::path::PathBuf)> = vec![];
    let mut total = 0u64;
    for key in keys {
        let top = dir.join(safe_rel(&file_name(&key)));
        if key.ends_with('/') {
            // An empty folder still has to exist to be dragged.
            std::fs::create_dir_all(&top).map_err(|e| e.to_string())?;
            for (k, size) in c.list_all(&bucket, &key).await?.into_iter().filter(|(k, _)| !k.ends_with('/')) {
                total += size;
                files.push((k.clone(), top.join(safe_rel(&k[key.len()..]))));
            }
        } else {
            files.push((key, top.clone()));
        }
        tops.push(top.to_string_lossy().into_owned());
    }
    if total > DRAG_OUT_MAX {
        let _ = std::fs::remove_dir_all(&dir);
        return Err(format!(
            "Over {} MB: download it first, then drag or share it from the left pane",
            DRAG_OUT_MAX >> 20
        ));
    }
    let job = Job::untracked("open", format!("{} files", files.len()), c.account(), &bucket, "");
    let results: Vec<Result<(), String>> = stream::iter(files)
        .map(|(key, path)| {
            let (c, job, bucket) = (&c, &job, &bucket);
            async move { c.download_file(bucket, &key, &path, job).await }
        })
        .buffer_unordered(FILE_CONCURRENCY)
        .collect()
        .await;
    if let Some(Err(e)) = results.into_iter().find(Result::is_err) {
        let _ = std::fs::remove_dir_all(&dir);
        return Err(e);
    }
    crate::leftovers::handed(dir);
    Ok(tops)
}

/// Share… on this computer's files: the system share sheet (AirDrop, Mail, Messages…) under the
/// pointer. macOS only for now.
#[tauri::command]
pub async fn share_local(window: tauri::WebviewWindow, paths: Vec<String>) -> Result<(), String> {
    let paths: Vec<String> = paths
        .into_iter()
        .filter(|p| std::path::Path::new(p).is_absolute() && std::path::Path::new(p).exists())
        .collect();
    if paths.is_empty() {
        return Err("Nothing to share".into());
    }
    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = tokio::sync::oneshot::channel();
        window
            .with_webview(move |wv| {
                let _ = tx.send(mac::share(wv.ns_window(), &paths));
            })
            .map_err(|e| e.to_string())?;
        rx.await.map_err(|_| "The share sheet didn't open".to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = window;
        Err("Sharing files from this computer is only on macOS for now".into())
    }
}

#[cfg(target_os = "linux")]
mod linux {
    use std::cell::RefCell;
    use std::path::Path;

    use gtk::prelude::*;
    use gtk::{gdk, gio, glib};

    thread_local! {
        /// The running drag. One that never ended (a compositor may ignore a late start without a word)
        /// is cancelled by the next, so it can't block dragging until the app restarts.
        static DRAG: RefCell<Option<gdk::DragContext>> = const { RefCell::new(None) };
    }

    pub fn wayland() -> bool {
        gdk::Display::default().is_some_and(|d| d.backend().is_wayland())
    }

    fn pointer() -> Option<gdk::Device> {
        gdk::Display::default()?.default_seat()?.pointer()
    }

    /// GDK knows only this app's windows: none under the pointer means another app's (or the desktop).
    /// Wayland never says what covers us, so there it's always false: the drag has to cross an edge.
    pub fn foreign_under_pointer() -> bool {
        !wayland() && pointer().is_some_and(|p| p.window_at_position().0.is_none())
    }

    pub fn start(webview: &impl IsA<gtk::Widget>, paths: &[String]) -> Result<(), String> {
        let webview = webview.upcast_ref::<gtk::Widget>();
        // The drag belongs to the window, not the webview: WebKit answers its own widget's drag signals.
        let source = webview.toplevel().ok_or("No window")?;
        let gdk_window = source.window().ok_or("No window")?;
        let pointer = pointer().ok_or("No pointer")?;
        // A drag that starts after the button came up would hang on the pointer with nothing held.
        if !gdk_window.device_position(&pointer).3.contains(gdk::ModifierType::BUTTON1_MASK) {
            return Err("The mouse button was released".into());
        }
        // Remote items' temp copies can be gone: an earlier drag's drop may have moved them.
        if paths.iter().any(|p| !Path::new(p).exists()) {
            return Err("These files are no longer there: drag them again".into());
        }
        let uris = paths
            .iter()
            .map(|p| glib::filename_to_uri(p, None).map(|u| u.to_string()))
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;

        if let Some(old) = DRAG.with(|d| d.borrow_mut().take()) {
            old.drag_cancel();
        }
        // Copy only, like on macOS: the other app must never move the user's files away.
        let targets = gtk::TargetList::new(&[gtk::TargetEntry::new("text/uri-list", gtk::TargetFlags::empty(), 0)]);
        let ctx = source
            .drag_begin_with_coordinates(&targets, gdk::DragAction::COPY, 1, None, -1, -1)
            .ok_or("Couldn't start the drag")?;
        DRAG.with(|d| *d.borrow_mut() = Some(ctx.clone()));
        set_icon(&ctx, paths);

        // Both handlers answer this drag only, and go away with it.
        let this = ctx.clone();
        let data = source.connect_drag_data_get(move |_, c, sel, _, _| {
            if *c == this {
                sel.set_uris(&uris.iter().map(String::as_str).collect::<Vec<_>>());
            }
        });
        let this = ctx.clone();
        let ids = std::rc::Rc::new(RefCell::new(vec![data]));
        let mine = ids.clone();
        let end = source.connect_drag_end(move |w, c| {
            if *c != this {
                return;
            }
            crate::diag::log("drag-out", &format!("ended, operation {:?}", c.selected_action()));
            DRAG.with(|d| {
                let mut d = d.borrow_mut();
                if d.as_ref() == Some(c) {
                    *d = None;
                }
            });
            for id in mine.borrow_mut().drain(..) {
                w.disconnect(id);
            }
        });
        ids.borrow_mut().push(end);
        release(webview, &pointer);
        Ok(())
    }

    /// Under the pointer: the file type's icon, a folder, or a plain page for several.
    fn set_icon(ctx: &gdk::DragContext, paths: &[String]) {
        const OFF: i32 = -8;
        match paths {
            [one] if Path::new(one).is_dir() => ctx.drag_set_icon_name("folder", OFF, OFF),
            [one] => {
                let (kind, _) = gio::content_type_guess(Some(one.as_str()), &[]);
                ctx.drag_set_icon_gicon(&gio::content_type_get_icon(&kind), OFF, OFF);
            }
            _ => ctx.drag_set_icon_name("text-x-generic", OFF, OFF),
        }
    }

    /// The drag takes the pointer, so WebKit never hears the button come up and would go on as if it
    /// were held (selecting text, stuck hover). Tell it.
    fn release(webview: &gtk::Widget, pointer: &gdk::Device) {
        let Some(win) = webview.window() else { return };
        let (_, x, y, _) = win.device_position(pointer);
        let (_, rx, ry) = win.origin();
        let mut ev = gdk::Event::new(gdk::EventType::ButtonRelease);
        ev.set_device(Some(pointer));
        // SAFETY: a ButtonRelease event is a GdkEventButton. It owns a reference to its window, which
        // `to_glib_full` gives it and freeing the event drops.
        unsafe {
            use glib::translate::{IntoGlib, ToGlibPtr, ToGlibPtrMut};
            let raw: *mut gdk::ffi::GdkEvent = ev.to_glib_none_mut().0;
            let b = &mut (*raw).button;
            b.window = win.to_glib_full();
            b.send_event = 1;
            b.time = gdk::ffi::GDK_CURRENT_TIME as u32;
            b.x = x.into();
            b.y = y.into();
            b.x_root = (rx + x).into();
            b.y_root = (ry + y).into();
            b.button = 1;
            b.state = gdk::ModifierType::BUTTON1_MASK.into_glib();
        }
        webview.event(&ev);
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use std::cell::RefCell;
    use std::ffi::c_void;

    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, NSObject, NSObjectProtocol, ProtocolObject};
    use objc2::{AllocAnyThread, MainThreadMarker, MainThreadOnly, define_class, msg_send};
    use objc2_app_kit::{
        NSApplication, NSDragOperation, NSDraggingContext, NSDraggingItem, NSDraggingSession, NSDraggingSource,
        NSEvent, NSEventModifierFlags, NSEventType, NSScreen, NSSharingServicePicker, NSWindow, NSWorkspace,
    };
    use objc2_foundation::{NSArray, NSPoint, NSProcessInfo, NSRect, NSRectEdge, NSSize, NSString, NSURL};

    define_class!(
        // Copy only, and only to other apps: dropping back on our own window does nothing (the
        // in-app drag already handles that). Generic too: some apps only accept that one.
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[name = "NoExplorerDragSource"]
        struct Source;

        unsafe impl NSObjectProtocol for Source {}

        unsafe impl NSDraggingSource for Source {
            #[unsafe(method(draggingSession:sourceOperationMaskForDraggingContext:))]
            fn mask(&self, _session: &NSDraggingSession, context: NSDraggingContext) -> NSDragOperation {
                if context == NSDraggingContext::OutsideApplication {
                    NSDragOperation::Copy | NSDragOperation::Generic
                } else {
                    NSDragOperation::None
                }
            }

            // What the other app did with it ("none" = it refused, or the drop was cancelled).
            #[unsafe(method(draggingSession:endedAtPoint:operation:))]
            fn ended(&self, _session: &NSDraggingSession, _at: NSPoint, op: NSDragOperation) {
                DRAGGING.with(|d| d.set(false));
                crate::diag::log("drag-out", &format!("ended, operation {:#x}", op.0));
            }
        }
    );

    impl Source {
        fn new(mtm: MainThreadMarker) -> Retained<Self> {
            let this = Self::alloc(mtm).set_ivars(());
            unsafe { msg_send![super(this), init] }
        }
    }

    thread_local! {
        /// A session of ours is running (until `ended`): a second one on top of it is refused.
        static DRAGGING: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
        /// The running session's source, kept alive until the next drag replaces it.
        static SOURCE: RefCell<Option<Retained<Source>>> = const { RefCell::new(None) };
        /// The open share sheet's picker, kept alive while it shows.
        static PICKER: RefCell<Option<Retained<NSSharingServicePicker>>> = const { RefCell::new(None) };
    }

    /// The share sheet for `paths`, at the pointer (where the menu item was clicked).
    pub fn share(ns_window: *mut c_void, paths: &[String]) -> Result<(), String> {
        MainThreadMarker::new().ok_or("Not on the main thread")?;
        if ns_window.is_null() {
            return Err("No window".into());
        }
        // SAFETY: Tauri hands out the webview's live NSWindow, and we're on the main thread.
        let window: &NSWindow = unsafe { &*(ns_window as *const NSWindow) };
        let view = window.contentView().ok_or("No window view")?;
        let at = view.convertPoint_fromView(window.mouseLocationOutsideOfEventStream(), None);
        let urls: Vec<Retained<NSURL>> = paths.iter().map(|p| NSURL::fileURLWithPath(&NSString::from_str(p))).collect();
        // SAFETY: an NSArray<NSURL> is an NSArray of objects; file NSURLs conform to NSPasteboardWriting,
        // which is what the picker takes.
        let urls: Retained<NSArray> = unsafe { Retained::cast_unchecked(NSArray::from_retained_slice(&urls)) };
        let picker = unsafe { NSSharingServicePicker::initWithItems(NSSharingServicePicker::alloc(), &urls) };
        picker.showRelativeToRect_ofView_preferredEdge(NSRect::new(at, NSSize::new(1.0, 1.0)), &view, NSRectEdge::MinY);
        PICKER.with(|p| *p.borrow_mut() = Some(picker));
        Ok(())
    }

    const ICON: f64 = 48.0;

    /// The frontmost window that a click at `(x, y)` would hit, and whether it belongs to another app.
    pub fn foreign_at(x: f64, y: f64) -> bool {
        let Some(mtm) = MainThreadMarker::new() else { return false };
        // AppKit's screen space starts at the bottom left of the first screen (the menu bar's).
        let screens = NSScreen::screens(mtm);
        let Some(first) = screens.firstObject() else { return false };
        let point = NSPoint::new(x, first.frame().size.height - y);
        let n = NSWindow::windowNumberAtPoint_belowWindowWithWindowNumber(point, 0, mtm);
        n > 0 && NSApplication::sharedApplication(mtm).windowWithWindowNumber(n).is_none()
    }

    pub fn start(ns_window: *mut c_void, paths: &[String]) -> Result<(), String> {
        let mtm = MainThreadMarker::new().ok_or("Not on the main thread")?;
        // A drag that starts after the button came up would drop wherever the pointer is.
        if NSEvent::pressedMouseButtons() & 1 == 0 {
            return Err("The mouse button was released".into());
        }
        if DRAGGING.with(|d| d.get()) {
            return Err("A drag is already running".into());
        }
        if ns_window.is_null() {
            return Err("No window".into());
        }
        // SAFETY: Tauri hands out the webview's live NSWindow, and we're on the main thread.
        let window: &NSWindow = unsafe { &*(ns_window as *const NSWindow) };
        let view = window.contentView().ok_or("No window view")?;
        let at_window = window.mouseLocationOutsideOfEventStream();
        let at = view.convertPoint_fromView(at_window, None);

        let ws = NSWorkspace::sharedWorkspace();
        let items: Vec<Retained<NSDraggingItem>> = paths
            .iter()
            .enumerate()
            .map(|(i, p)| {
                let path = NSString::from_str(p);
                let url = NSURL::fileURLWithPath(&path);
                let item =
                    NSDraggingItem::initWithPasteboardWriter(NSDraggingItem::alloc(), ProtocolObject::from_ref(&*url));
                let icon = ws.iconForFile(&path);
                icon.setSize(NSSize::new(ICON, ICON));
                // A small fan for several files, like Finder.
                let off = i.min(4) as f64 * 6.0;
                let frame = NSRect::new(
                    NSPoint::new(at.x - ICON / 2.0 + off, at.y - ICON / 2.0 - off),
                    NSSize::new(ICON, ICON),
                );
                let contents: &AnyObject = &icon;
                // SAFETY: an NSImage is a valid dragging-frame content.
                unsafe { item.setDraggingFrame_contents(frame, Some(contents)) };
                item
            })
            .collect();
        let items = NSArray::from_retained_slice(&items);

        // The session needs a mouse-drag event; the one being handled now is an IPC message.
        let event = NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
            NSEventType::LeftMouseDragged,
            at_window,
            NSEventModifierFlags::empty(),
            NSProcessInfo::processInfo().systemUptime(),
            window.windowNumber(),
            None,
            0,
            1,
            1.0,
        )
        .ok_or("Couldn't start the drag")?;

        let source = Source::new(mtm);
        // AppKit throws when it won't start a session (another drag is running, WebKit's own one
        // included). Uncaught, an Objective-C exception aborts the app; caught, it's an error message.
        let session = objc2::exception::catch(std::panic::AssertUnwindSafe(|| {
            view.beginDraggingSessionWithItems_event_source(&items, &event, ProtocolObject::from_ref(&*source))
        }))
        .map_err(|_| {
            crate::diag::log("drag-out", "refused by AppKit (exception)");
            "Couldn't start the drag: another drag is still running".to_string()
        })?;
        session.setAnimatesToStartingPositionsOnCancelOrFail(true);
        DRAGGING.with(|d| d.set(true));
        SOURCE.with(|s| *s.borrow_mut() = Some(source));
        Ok(())
    }
}
