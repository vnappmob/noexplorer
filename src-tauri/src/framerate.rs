//! Full frame rate for the webviews (macOS). WebKit draws pages at about 60 frames a second even on
//! a 120 Hz ProMotion screen (its "Prefer Page Rendering Updates near 60fps" flag, on by default),
//! while the Photos app slides pictures at 120: next to it the gallery's swipe looked less smooth
//! (maintainer, 2026-12-12; measured in a WKWebView on their Mac: 61 fps by default, 120 with the
//! flag off). The flag is turned off in every webview as it's created. It's one of WebKit's own
//! feature flags (Safari's Develop → Feature Flags), set through WKPreferences' private feature list;
//! every call is checked first, so a WebKit without it just keeps 60. Nothing changes on a 60 Hz
//! screen, and WebKit already drops to 60 or lower on battery saving or when the window is covered.
//! Elsewhere nothing is done.

#[cfg(target_os = "macos")]
const FLAG: &str = "PreferPageRenderingUpdatesNear60FPSEnabled";

pub fn plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("framerate")
        .on_webview_ready(|webview| {
            #[cfg(target_os = "macos")]
            let _ = webview.with_webview(|w| {
                // SAFETY: on macOS `inner()` is the live WKWebView, and `with_webview` runs on the main thread.
                unsafe { full_rate(w.inner().cast()) };
            });
            #[cfg(not(target_os = "macos"))]
            let _ = webview;
        })
        .build()
}

#[cfg(target_os = "macos")]
unsafe fn full_rate(wk: *mut objc2::runtime::AnyObject) {
    use objc2::msg_send;
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2::sel;
    use objc2_foundation::NSString;

    if wk.is_null() {
        return;
    }
    let Some(cls) = AnyClass::get(c"WKPreferences") else { return };
    if cls.class_method(sel!(_features)).is_none() {
        return;
    }
    // SAFETY: selectors checked above / below; every object comes from WebKit and lives for this call.
    unsafe {
        let cfg: *mut AnyObject = msg_send![wk, configuration];
        let prefs: *mut AnyObject = if cfg.is_null() { cfg } else { msg_send![cfg, preferences] };
        if prefs.is_null() || !(*prefs).class().responds_to(sel!(_setEnabled:forFeature:)) {
            return;
        }
        let feats: *mut AnyObject = msg_send![cls, _features];
        if feats.is_null() {
            return;
        }
        let n: usize = msg_send![feats, count];
        for i in 0..n {
            let f: *mut AnyObject = msg_send![feats, objectAtIndex: i];
            if f.is_null() || !(*f).class().responds_to(sel!(key)) {
                continue;
            }
            let key: *mut NSString = msg_send![f, key];
            if !key.is_null() && (*key).to_string() == FLAG {
                let _: () = msg_send![prefs, _setEnabled: Bool::NO, forFeature: f];
                return;
            }
        }
    }
}
