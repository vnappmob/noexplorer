//! Files on the system clipboard (design F1, Q18): ⌘C / ⌘X on this computer's files put them where
//! Finder / File Explorer paste them, and ⌘V in NoExplorer takes files copied there. macOS:
//! NSPasteboard file URLs. Windows: CF_HDROP (+ "Preferred DropEffect" = move for a cut, which
//! Explorer honours). Linux: not yet; the app's own clipboard still works there (src/clipboard.ts).

/// Puts local `paths` on the system clipboard. `cut`: Windows marks them as a move.
#[tauri::command]
pub fn clip_files_set(paths: Vec<String>, cut: bool) -> Result<(), String> {
    if paths.is_empty() {
        return Ok(());
    }
    imp::set(&paths, cut)
}

/// Local files on the system clipboard now (path, is a folder; empty when it holds something else), and whether
/// they were cut (Windows only says so). The second value counts changes, so the UI can tell
/// whether the clipboard moved on since its own ⌘C / ⌘X.
#[tauri::command]
pub fn clip_files_get() -> (Vec<(String, bool)>, bool, i64) {
    let (paths, cut, n) = imp::get();
    (paths.into_iter().map(|p| (p.clone(), std::path::Path::new(&p).is_dir())).collect(), cut, n)
}

#[cfg(target_os = "macos")]
mod imp {
    use objc2::ClassType;
    use objc2::rc::Retained;
    use objc2::runtime::AnyClass;
    use objc2_app_kit::NSPasteboard;
    use objc2_foundation::{NSArray, NSString, NSURL};

    pub fn set(paths: &[String], _cut: bool) -> Result<(), String> {
        let urls: Vec<Retained<NSURL>> = paths.iter().map(|p| NSURL::fileURLWithPath(&NSString::from_str(p))).collect();
        let arr = NSArray::from_retained_slice(&urls);
        // SAFETY: file NSURLs conform to NSPasteboardWriting (as in dragout.rs).
        let arr = unsafe { Retained::cast_unchecked(arr) };
        let pb = NSPasteboard::generalPasteboard();
        pb.clearContents();
        if pb.writeObjects(&arr) { Ok(()) } else { Err("Couldn’t put the files on the clipboard".into()) }
    }

    pub fn get() -> (Vec<String>, bool, i64) {
        let pb = NSPasteboard::generalPasteboard();
        let count = pb.changeCount() as i64;
        let class: &AnyClass = NSURL::class();
        let classes = NSArray::from_slice(&[class]);
        // SAFETY: asking for NSURL objects; each result is checked to be a file URL.
        let Some(objs) = (unsafe { pb.readObjectsForClasses_options(&classes, None) }) else {
            return (vec![], false, count);
        };
        let mut out = vec![];
        for o in objs.iter() {
            if let Ok(url) = o.downcast::<NSURL>()
                && url.isFileURL()
                && let Some(p) = url.path()
            {
                out.push(p.to_string());
            }
        }
        (out, false, count)
    }
}

#[cfg(windows)]
mod imp {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "user32")]
    unsafe extern "system" {
        fn OpenClipboard(hwnd: *mut c_void) -> i32;
        fn CloseClipboard() -> i32;
        fn EmptyClipboard() -> i32;
        fn SetClipboardData(format: u32, mem: *mut c_void) -> *mut c_void;
        fn GetClipboardData(format: u32) -> *mut c_void;
        fn RegisterClipboardFormatW(name: *const u16) -> u32;
        fn GetClipboardSequenceNumber() -> u32;
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GlobalAlloc(flags: u32, bytes: usize) -> *mut c_void;
        fn GlobalLock(mem: *mut c_void) -> *mut c_void;
        fn GlobalUnlock(mem: *mut c_void) -> i32;
        fn GlobalFree(mem: *mut c_void) -> *mut c_void;
    }
    #[link(name = "shell32")]
    unsafe extern "system" {
        fn DragQueryFileW(drop: *mut c_void, i: u32, buf: *mut u16, len: u32) -> u32;
    }
    const CF_HDROP: u32 = 15;
    const GMEM_MOVEABLE: u32 = 0x0002;
    const DROPEFFECT_MOVE: u32 = 2;

    fn wide(s: &str) -> Vec<u16> {
        std::ffi::OsStr::new(s).encode_wide().chain([0]).collect()
    }

    /// Copies `bytes` into a movable global block for SetClipboardData.
    unsafe fn global(bytes: &[u8]) -> *mut c_void {
        unsafe {
            let h = GlobalAlloc(GMEM_MOVEABLE, bytes.len());
            if h.is_null() {
                return h;
            }
            let p = GlobalLock(h) as *mut u8;
            std::ptr::copy_nonoverlapping(bytes.as_ptr(), p, bytes.len());
            GlobalUnlock(h);
            h
        }
    }

    pub fn set(paths: &[String], cut: bool) -> Result<(), String> {
        // DROPFILES { pFiles: u32 = 20, pt: (i32, i32), fNC: i32, fWide: i32 = 1 } + double-NUL list.
        let mut b: Vec<u8> = vec![];
        b.extend(20u32.to_le_bytes());
        b.extend([0u8; 12]);
        b.extend(1i32.to_le_bytes());
        for p in paths {
            for u in wide(p) {
                b.extend(u.to_le_bytes());
            }
        }
        b.extend([0u8, 0]);
        unsafe {
            if OpenClipboard(std::ptr::null_mut()) == 0 {
                return Err("The clipboard is busy".into());
            }
            EmptyClipboard();
            let h = global(&b);
            let ok = !h.is_null() && !SetClipboardData(CF_HDROP, h).is_null();
            if !ok && !h.is_null() {
                GlobalFree(h);
            }
            let fmt = RegisterClipboardFormatW(wide("Preferred DropEffect").as_ptr());
            let effect = if cut { DROPEFFECT_MOVE } else { 1 | 4 }; // copy | link
            let e = global(&effect.to_le_bytes());
            if !e.is_null() && SetClipboardData(fmt, e).is_null() {
                GlobalFree(e);
            }
            CloseClipboard();
            if ok { Ok(()) } else { Err("Couldn’t put the files on the clipboard".into()) }
        }
    }

    pub fn get() -> (Vec<String>, bool, i64) {
        unsafe {
            let count = GetClipboardSequenceNumber() as i64;
            if OpenClipboard(std::ptr::null_mut()) == 0 {
                return (vec![], false, count);
            }
            let mut out = vec![];
            let h = GetClipboardData(CF_HDROP);
            if !h.is_null() {
                let n = DragQueryFileW(h, u32::MAX, std::ptr::null_mut(), 0);
                for i in 0..n {
                    let len = DragQueryFileW(h, i, std::ptr::null_mut(), 0);
                    let mut buf = vec![0u16; len as usize + 1];
                    DragQueryFileW(h, i, buf.as_mut_ptr(), len + 1);
                    out.push(String::from_utf16_lossy(&buf[..len as usize]));
                }
            }
            let mut cut = false;
            let fmt = RegisterClipboardFormatW(wide("Preferred DropEffect").as_ptr());
            let e = GetClipboardData(fmt);
            if !e.is_null() {
                let p = GlobalLock(e) as *const u32;
                if !p.is_null() {
                    cut = p.read_unaligned() & DROPEFFECT_MOVE != 0;
                    GlobalUnlock(e);
                }
            }
            CloseClipboard();
            (out, cut, count)
        }
    }
}

#[cfg(all(not(target_os = "macos"), not(windows)))]
mod imp {
    pub fn set(_: &[String], _: bool) -> Result<(), String> {
        Ok(())
    }
    pub fn get() -> (Vec<String>, bool, i64) {
        (vec![], false, 0)
    }
}
