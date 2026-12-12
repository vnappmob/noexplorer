//! Trackpad swipes as macOS sees them (macOS). A web page's wheel events carry no phases: the end of
//! a swipe had to be guessed, and the momentum after a flick mixed into the next swipe (two pictures
//! at once, a swipe started during the slide caught wrong; maintainer, 2026-12-12). A local NSEvent
//! monitor reads AppKit's scroll events and sends the trackpad's own stream as "scroll-phase" to the
//! window under the fingers, in order: `{p, dx, dy, t}` with `p` = "maybegin" (fingers touch the pad),
//! "began", "changed" (deltas, in the page's sense: + = content moves left / up), "ended", "cancelled".
//! Momentum is not sent: the gallery never follows it, as in the Photos app. Only precise
//! (trackpad) events, and "changed" only while it's mostly sideways, so scrolling a list sends almost
//! nothing. The event is passed on untouched, so WebKit still scrolls as before. src/swipe.ts reads it.
//! Elsewhere nothing is sent and swipe.ts reads wheel events.

#[cfg(target_os = "macos")]
#[derive(Clone, serde::Serialize)]
struct Scroll {
    p: &'static str,
    dx: f64,
    dy: f64,
    t: f64,
}

#[cfg(target_os = "macos")]
pub fn install(app: &tauri::AppHandle) {
    use std::ptr::NonNull;

    use block2::RcBlock;
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSEvent, NSEventMask, NSEventPhase};
    use tauri::{Emitter, Manager};

    let app = app.clone();
    let block = RcBlock::new(move |ev: NonNull<NSEvent>| -> *mut NSEvent {
        // SAFETY: AppKit hands the monitor a live event for the length of the call.
        let e = unsafe { ev.as_ref() };
        if !e.hasPreciseScrollingDeltas() || e.momentumPhase() != NSEventPhase::None {
            return ev.as_ptr();
        }
        let ph = e.phase();
        let (dx, dy) = (-e.scrollingDeltaX(), -e.scrollingDeltaY());
        let p = if ph == NSEventPhase::MayBegin {
            "maybegin"
        } else if ph == NSEventPhase::Began {
            "began"
        } else if ph == NSEventPhase::Changed && dx.abs() > dy.abs() * 0.5 {
            "changed"
        } else if ph == NSEventPhase::Ended {
            "ended"
        } else if ph == NSEventPhase::Cancelled {
            "cancelled"
        } else {
            return ev.as_ptr();
        };
        // The window under the fingers (the monitor runs on the main thread).
        let Some(mtm) = MainThreadMarker::new() else { return ev.as_ptr() };
        let Some(win) = e.window(mtm) else { return ev.as_ptr() };
        let ptr = objc2::rc::Retained::as_ptr(&win) as *mut std::ffi::c_void;
        let label =
            app.webview_windows().into_iter().find(|(_, w)| w.ns_window().is_ok_and(|n| n == ptr)).map(|(l, _)| l);
        if let Some(l) = label {
            let s = Scroll { p, dx, dy, t: e.timestamp() * 1000.0 };
            let _ = app.emit_to(tauri::EventTarget::webview_window(&l), "scroll-phase", s);
        }
        ev.as_ptr()
    });
    // SAFETY: the block returns the event it was given, a valid pointer.
    let monitor = unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(NSEventMask::ScrollWheel, &block) };
    // The monitor lives as long as the app.
    std::mem::forget(monitor);
}

#[cfg(not(target_os = "macos"))]
pub fn install(_app: &tauri::AppHandle) {}
