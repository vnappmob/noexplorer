//! Full frame rate for the webviews (macOS). WebKit draws pages at about 60 frames a second even on
//! a 120 Hz ProMotion screen (its "Prefer Page Rendering Updates near 60fps" flag, on by default),
//! while the Photos app slides pictures at 120: next to it the gallery's swipe looked less smooth
//! (maintainer, 2026-12-12; measured in a WKWebView on their Mac: 61 fps by default, 120 with the
//! flag off). The flag is turned off in every webview as it's created. It's one of WebKit's own
//! feature flags (Safari's Develop → Feature Flags), set through WKPreferences' private feature list;
//! every call is checked first, so a WebKit without it just keeps 60. Nothing changes on a 60 Hz
//! screen, and WebKit already drops to 60 or lower on battery saving or when the window is covered.
//! Elsewhere nothing is done.
//!
//! The same list turns off what NoExplorer never uses and a stranger's page could send things out with
//! even when its policy allows nothing from the web (webpage.rs): WebRTC, WebTransport and the
//! connections made ahead for links. Tried on 2026-12-27 with a page made to get out: with these on, a
//! WebRTC packet and a bare connection did; with them off, nothing.

use std::sync::atomic::{AtomicBool, Ordering};

/// Every way out in `SEAL` was found and closed, in every window so far.
static SEALED: AtomicBool = AtomicBool::new(false);
static LEAKY: AtomicBool = AtomicBool::new(false);
/// An HTML page may be given its scripts on this system: only where they were seen to stay in.
pub fn sealed() -> bool {
    SEALED.load(Ordering::Relaxed) && !LEAKY.load(Ordering::Relaxed)
}

#[cfg(target_os = "macos")]
const RATE: &str = "PreferPageRenderingUpdatesNear60FPSEnabled";
/// `true`: a system without it can't use it either, so missing is fine.
#[cfg(target_os = "macos")]
const SEAL: [(&str, bool); 5] = [
    ("PeerConnectionEnabled", false),
    ("WebTransportEnabled", true),
    ("LinkPreconnect", false),
    ("LinkPreconnectEarlyHintsEnabled", true),
    ("SpeculationRulesPrefetchEnabled", true),
];

pub fn plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("framerate")
        .on_webview_ready(|webview| {
            #[cfg(target_os = "macos")]
            let _ = webview.with_webview(|w| {
                // SAFETY: on macOS `inner()` is the live WKWebView, and `with_webview` runs on the main thread.
                if unsafe { flags_off(w.inner().cast()) } {
                    SEALED.store(true, Ordering::Relaxed);
                } else {
                    LEAKY.store(true, Ordering::Relaxed);
                }
            });
            #[cfg(not(target_os = "macos"))]
            let _ = webview;
        })
        .build()
}

/// Turns `RATE` and `SEAL` off; whether all of `SEAL` is off now.
#[cfg(target_os = "macos")]
unsafe fn flags_off(wk: *mut objc2::runtime::AnyObject) -> bool {
    use objc2::msg_send;
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2::sel;
    use objc2_foundation::NSString;

    if wk.is_null() {
        return false;
    }
    let Some(cls) = AnyClass::get(c"WKPreferences") else { return false };
    if cls.class_method(sel!(_features)).is_none() {
        return false;
    }
    // SAFETY: selectors checked above / below; every object comes from WebKit and lives for this call.
    unsafe {
        let cfg: *mut AnyObject = msg_send![wk, configuration];
        let prefs: *mut AnyObject = if cfg.is_null() { cfg } else { msg_send![cfg, preferences] };
        if prefs.is_null() || !(*prefs).class().responds_to(sel!(_setEnabled:forFeature:)) {
            return false;
        }
        let feats: *mut AnyObject = msg_send![cls, _features];
        if feats.is_null() {
            return false;
        }
        let mut left = SEAL.to_vec();
        let n: usize = msg_send![feats, count];
        for i in 0..n {
            let f: *mut AnyObject = msg_send![feats, objectAtIndex: i];
            if f.is_null() || !(*f).class().responds_to(sel!(key)) {
                continue;
            }
            let key: *mut NSString = msg_send![f, key];
            let key = if key.is_null() { String::new() } else { (*key).to_string() };
            if key == RATE || SEAL.iter().any(|(k, _)| *k == key) {
                let _: () = msg_send![prefs, _setEnabled: Bool::NO, forFeature: f];
                left.retain(|(k, _)| *k != key);
            }
        }
        left.iter().all(|(_, may_miss)| *may_miss)
    }
}
