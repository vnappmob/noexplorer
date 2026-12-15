//! Move to Trash for the local pane (ADR-023): everything goes where the OS file manager can put it
//! back. The one exception is `delete_local`, Delete Immediately (⌥⌘⌫ / ⇧Del, ADR-076), which only
//! runs after the user confirmed it in the app.
//!
//! - macOS: `NSFileManager trashItemAtURL` (Finder's "Put Back" works).
//! - Windows: `SHFileOperationW` with `FOF_ALLOWUNDO`. Items on drives without a Recycle Bin
//!   (removable, network, optical) are refused before Windows sees them (design Q21: never offer a
//!   permanent delete); `FOF_WANTNUKEWARNING` stays as a second guard, so Windows asks rather than
//!   deleting anything it can't recycle.
//! - Linux & other unix: the freedesktop.org Trash spec (home trash, or `$topdir/.Trash-$uid` on
//!   other filesystems), so GNOME Files / Dolphin show and restore the items.

use std::path::{Path, PathBuf};

use crate::fileops::OpResult;
use crate::util::file_name;

/// Moves local files/folders to the Trash, going on past items that fail. `done` pairs each path with
/// where it went in the Trash ("" when the OS doesn't say: Windows), so ⌘Z can put it back.
#[tauri::command]
pub async fn trash_local(paths: Vec<String>) -> Result<OpResult, String> {
    tokio::task::spawn_blocking(move || {
        let mut r = OpResult::default();
        for p in paths {
            let path = PathBuf::from(&p);
            match guard(&path).and_then(|_| trash(&path)) {
                Ok(at) => r.done.push([p, at.map(|a| a.to_string_lossy().into_owned()).unwrap_or_default()]),
                Err(e) => r.errors.push(format!("{}: {e}", file_name(&p.replace('\\', "/")))),
            }
        }
        r
    })
    .await
    .map_err(|e| e.to_string())
}

/// Delete Immediately (ADR-076): removes local files and folders for good, as a background job
/// (`ldelete`, progress per file, Stop leaves the rest). The UI always asks first. Never follows a
/// symlink (the link itself goes), and refuses what `guard` refuses plus system folders and folders
/// holding a sync pair.
#[tauri::command]
pub async fn delete_local(app: tauri::AppHandle, paths: Vec<String>) -> Result<String, String> {
    use std::sync::atomic::Ordering::Relaxed;
    let label = crate::util::job_label(paths.iter().map(|p| file_name(&p.replace('\\', "/"))).collect());
    let job = crate::jobs::Job::new(&app, "ldelete", label, "", "", "");
    let parent = paths.first().and_then(|p| Path::new(p).parent()).map(|d| d.to_string_lossy().into_owned());
    *job.local_dir.lock().unwrap() = parent.clone();
    *job.src_dir.lock().unwrap() = parent;
    let id = job.id.clone();
    let j = job.clone();
    job.spawn(app, async move {
        let pairs: Vec<PathBuf> = crate::sync::pairs().into_iter().map(|p| PathBuf::from(p.local)).collect();
        let mut roots = vec![];
        for p in &paths {
            let path = PathBuf::from(p);
            match guard(&path).and_then(|_| guard_delete(&path, &pairs)) {
                Ok(()) => roots.push(path),
                Err(e) => j.fail(&file_name(&p.replace('\\', "/")), e),
            }
        }
        // Count first, so the ring shows how far along it is.
        let items = {
            let roots = roots.clone();
            tokio::task::spawn_blocking(move || roots.iter().map(|r| count(r)).sum::<u64>()).await.unwrap_or(0)
        };
        j.files_total.store(items, Relaxed);
        for root in roots {
            if j.cancelled() {
                break;
            }
            let jj = j.clone();
            let r = root.clone();
            let res = tokio::task::spawn_blocking(move || {
                remove(&r, &|| jj.cancelled(), &|| {
                    jj.files_done.fetch_add(1, Relaxed);
                })
            })
            .await
            .unwrap_or_else(|e| Err(e.to_string()));
            if let Err(e) = res
                && !j.cancelled()
            {
                j.fail(&file_name(&root.to_string_lossy().replace('\\', "/")), e);
            }
        }
    });
    Ok(id)
}

/// What Delete Immediately refuses beyond `guard`: the system's own folders and anything holding a
/// sync pair's folder (its versions vault and base live with it).
fn guard_delete(p: &Path, pairs: &[PathBuf]) -> Result<(), String> {
    #[cfg(windows)]
    const SYSTEM: &[&str] =
        &["C:\\Windows", "C:\\Program Files", "C:\\Program Files (x86)", "C:\\ProgramData", "C:\\Users"];
    #[cfg(not(windows))]
    const SYSTEM: &[&str] = &[
        "/System",
        "/Library",
        "/Applications",
        "/Users",
        "/Volumes",
        "/private",
        "/usr",
        "/bin",
        "/sbin",
        "/etc",
        "/var",
        "/opt",
        "/home",
        "/root",
        "/boot",
        "/dev",
        "/proc",
        "/sys",
        "/lib",
        "/lib64",
        "/mnt",
        "/media",
        "/run",
        "/srv",
    ];
    let sys = |s: &&str| {
        let s = Path::new(s);
        p == s || (p.starts_with(s) && ["System", "usr", "bin", "sbin", "Windows"].iter().any(|n| s.ends_with(n)))
    };
    if SYSTEM.iter().any(sys) {
        return Err("a system folder can't be deleted".into());
    }
    if pairs.iter().any(|l| l.starts_with(p)) {
        return Err("it holds a sync pair's folder: remove the pair first".into());
    }
    Ok(())
}

/// Items under `p`, itself included (a symlink counts as one).
fn count(p: &Path) -> u64 {
    match std::fs::symlink_metadata(p) {
        Ok(m) if m.is_dir() => {
            1 + std::fs::read_dir(p).map(|rd| rd.flatten().map(|e| count(&e.path())).sum()).unwrap_or(0)
        }
        Ok(_) => 1,
        Err(_) => 0,
    }
}

/// Removes `p` for good, children first, never through a symlink. Stops early when `stop` says so.
fn remove(p: &Path, stop: &dyn Fn() -> bool, tick: &dyn Fn()) -> Result<(), String> {
    let m = std::fs::symlink_metadata(p).map_err(|e| e.to_string())?;
    if m.is_dir() {
        for e in std::fs::read_dir(p).map_err(|e| e.to_string())?.flatten() {
            if stop() {
                return Ok(());
            }
            remove(&e.path(), stop, tick)?;
        }
        std::fs::remove_dir(p).map_err(|e| format!("{}: {e}", p.display()))?;
    } else {
        std::fs::remove_file(p).map_err(|e| format!("{}: {e}", p.display()))?;
    }
    tick();
    Ok(())
}

/// ⌘Z after Move to Trash: `pairs` are `[original, in the Trash]` from `trash_local`. Never replaces
/// anything at the original place; an item no longer in the Trash is reported, not guessed.
#[tauri::command]
pub async fn restore_trashed(pairs: Vec<[String; 2]>) -> OpResult {
    tokio::task::spawn_blocking(move || {
        let mut r = OpResult::default();
        for [orig, at] in pairs {
            let name = file_name(&orig.replace('\\', "/"));
            let res = if at.is_empty() {
                Err("put it back from the Recycle Bin".to_string())
            } else if std::fs::symlink_metadata(&at).is_err() {
                Err("no longer in the Trash".to_string())
            } else {
                crate::fileops::rename_no_clobber(Path::new(&at), Path::new(&orig))
            };
            match res {
                Ok(()) => {
                    forget_info(Path::new(&at));
                    r.done.push([at, orig]);
                }
                Err(e) => r.errors.push(format!("{name}: {e}")),
            }
        }
        r
    })
    .await
    .unwrap_or_default()
}

/// freedesktop: the restored item's `.trashinfo` goes too, or file managers list a ghost.
fn forget_info(at: &Path) {
    #[cfg(all(unix, not(target_os = "macos")))]
    if let (Some(files), Some(name)) = (at.parent(), at.file_name())
        && files.file_name().is_some_and(|f| f == "files")
        && let Some(trash) = files.parent()
    {
        let _ = std::fs::remove_file(trash.join("info").join(format!("{}.trashinfo", name.to_string_lossy())));
    }
    #[cfg(not(all(unix, not(target_os = "macos"))))]
    let _ = at;
}

/// Moves one local file to the Trash (sync.rs: a file replaced or deleted by a sync run).
#[cfg_attr(test, allow(dead_code))]
pub(crate) fn to_trash(p: &Path) -> Result<(), String> {
    guard(p)?;
    trash(p).map(|_| ())
}

/// Refuses paths that are never a sensible thing to trash from a file list.
fn guard(p: &Path) -> Result<(), String> {
    if !p.is_absolute() || p.parent().is_none() {
        return Err(format!("{}: not a file or folder that can be moved to the Trash", p.display()));
    }
    if let Some(home) = dirs::home_dir()
        && home.starts_with(p)
    {
        return Err(format!(
            "{}: the home folder (or a folder containing it) can't be moved to the Trash",
            p.display()
        ));
    }
    std::fs::symlink_metadata(p).map_err(|e| format!("{}: {e}", p.display()))?;
    Ok(())
}

/// Moves `p` to the Trash; returns where it went, when the OS says.
#[cfg(target_os = "macos")]
fn trash(p: &Path) -> Result<Option<PathBuf>, String> {
    use objc2_foundation::{NSFileManager, NSString, NSURL};
    let url = NSURL::fileURLWithPath(&NSString::from_str(&p.to_string_lossy()));
    let mut out = None;
    NSFileManager::defaultManager()
        .trashItemAtURL_resultingItemURL_error(&url, Some(&mut out))
        .map_err(|e| e.localizedDescription().to_string())?;
    Ok(out.and_then(|u| u.path()).map(|s| PathBuf::from(s.to_string())))
}

#[cfg(windows)]
fn trash(p: &Path) -> Result<Option<PathBuf>, String> {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetDriveTypeW(root: *const u16) -> u32;
    }
    // Removable, network and optical drives have no Recycle Bin: refuse (design Q21).
    if let Some(std::path::Component::Prefix(pre)) = p.components().next() {
        let mut root: Vec<u16> = std::path::Path::new(pre.as_os_str()).join("\\").as_os_str().encode_wide().collect();
        root.push(0);
        if matches!(unsafe { GetDriveTypeW(root.as_ptr()) }, 2 | 4 | 5) {
            return Err("This drive has no Recycle Bin, so it wasn’t deleted".into());
        }
    }

    // shellapi.h; natural alignment on 64-bit Windows.
    #[repr(C)]
    struct ShFileOpStructW {
        hwnd: *mut c_void,
        w_func: u32,
        p_from: *const u16,
        p_to: *const u16,
        f_flags: u16,
        f_any_operations_aborted: i32,
        h_name_mappings: *mut c_void,
        lpsz_progress_title: *const u16,
    }
    #[link(name = "shell32")]
    unsafe extern "system" {
        fn SHFileOperationW(op: *mut ShFileOpStructW) -> i32;
    }
    const FO_DELETE: u32 = 3;
    const FOF_SILENT: u16 = 0x0004;
    const FOF_NOCONFIRMATION: u16 = 0x0010;
    const FOF_ALLOWUNDO: u16 = 0x0040;
    const FOF_WANTNUKEWARNING: u16 = 0x4000;

    // Double-NUL-terminated list of one path.
    let mut from: Vec<u16> = p.as_os_str().encode_wide().collect();
    from.extend([0, 0]);
    let mut op = ShFileOpStructW {
        hwnd: std::ptr::null_mut(),
        w_func: FO_DELETE,
        p_from: from.as_ptr(),
        p_to: std::ptr::null(),
        f_flags: FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_WANTNUKEWARNING | FOF_SILENT,
        f_any_operations_aborted: 0,
        h_name_mappings: std::ptr::null_mut(),
        lpsz_progress_title: std::ptr::null(),
    };
    let rc = unsafe { SHFileOperationW(&mut op) };
    if rc != 0 {
        return Err(format!("Windows couldn't move it to the Recycle Bin (error {rc:#x})"));
    }
    if op.f_any_operations_aborted != 0 {
        return Err("Cancelled".into());
    }
    Ok(None)
}

#[cfg(all(unix, not(target_os = "macos")))]
fn trash(p: &Path) -> Result<Option<PathBuf>, String> {
    freedesktop::trash(p).map(Some).map_err(|e| e.to_string())
}

/// The freedesktop.org Trash specification 1.0.
#[cfg(all(unix, not(target_os = "macos")))]
mod freedesktop {
    use std::io::{self, Write};
    use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
    use std::path::{Path, PathBuf};

    pub fn trash(p: &Path) -> io::Result<PathBuf> {
        let p = std::path::absolute(p)?;
        let dev = std::fs::symlink_metadata(&p)?.dev();
        let data_home = std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .filter(|d| d.is_absolute())
            .or_else(|| dirs::home_dir().map(|h| h.join(".local/share")))
            .ok_or_else(|| io::Error::other("no home folder"))?;
        std::fs::create_dir_all(&data_home)?;
        let (trash, recorded) = if std::fs::metadata(&data_home)?.dev() == dev {
            (data_home.join("Trash"), p.clone())
        } else {
            let top = topdir(&p, dev);
            (top_trash(&top)?, p.strip_prefix(&top).map(Path::to_path_buf).unwrap_or(p.clone()))
        };
        let files = trash.join("files");
        let info = trash.join("info");
        for d in [&trash, &files, &info] {
            std::fs::DirBuilder::new().recursive(true).mode(0o700).create(d)?;
        }
        let name = p.file_name().ok_or_else(|| io::Error::other("no file name"))?.to_string_lossy().into_owned();
        // Reserve a unique name by creating its .trashinfo exclusively (the spec's locking rule).
        for i in 1u32.. {
            let candidate = if i == 1 { name.clone() } else { format!("{name}.{i}") };
            let info_path = info.join(format!("{candidate}.trashinfo"));
            let mut f = match std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&info_path) {
                Ok(f) => f,
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e),
            };
            write!(f, "[Trash Info]\nPath={}\nDeletionDate={}\n", url_encode(&recorded), now_local())?;
            drop(f);
            if files.join(&candidate).symlink_metadata().is_ok() {
                let _ = std::fs::remove_file(&info_path);
                continue;
            }
            let at = files.join(&candidate);
            return std::fs::rename(&p, &at).map(|_| at).inspect_err(|_| {
                let _ = std::fs::remove_file(&info_path);
            });
        }
        unreachable!()
    }

    /// Mount point of the filesystem holding `p`.
    fn topdir(p: &Path, dev: u64) -> PathBuf {
        let mut top = p.to_path_buf();
        while let Some(parent) = top.parent() {
            if std::fs::metadata(parent).ok().map(|m| m.dev()) != Some(dev) {
                break;
            }
            top = parent.to_path_buf();
        }
        top
    }

    /// `$topdir/.Trash/$uid` when the admin made a valid shared `.Trash` (sticky, not a link),
    /// else `$topdir/.Trash-$uid`.
    fn top_trash(top: &Path) -> io::Result<PathBuf> {
        let uid = unsafe { libc::getuid() };
        let shared = top.join(".Trash");
        if let Ok(m) = std::fs::symlink_metadata(&shared)
            && m.is_dir()
            && m.permissions().mode() & 0o1000 != 0
        {
            return Ok(shared.join(uid.to_string()));
        }
        Ok(top.join(format!(".Trash-{uid}")))
    }

    fn url_encode(p: &Path) -> String {
        use std::os::unix::ffi::OsStrExt;
        let mut out = String::new();
        for &b in p.as_os_str().as_bytes() {
            if b.is_ascii_alphanumeric() || b"-_.~/".contains(&b) {
                out.push(b as char);
            } else {
                out.push_str(&format!("%{b:02X}"));
            }
        }
        out
    }

    /// `YYYY-MM-DDThh:mm:ss` in local time, as the spec asks.
    fn now_local() -> String {
        unsafe {
            let t = libc::time(std::ptr::null_mut());
            let mut tm: libc::tm = std::mem::zeroed();
            libc::localtime_r(&t, &mut tm);
            format!(
                "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}",
                tm.tm_year + 1900,
                tm.tm_mon + 1,
                tm.tm_mday,
                tm.tm_hour,
                tm.tm_min,
                tm.tm_sec
            )
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn trashes_into_xdg_data_home_with_info() {
            let base = std::env::temp_dir().join(format!("nx-trash-{}", uuid::Uuid::new_v4()));
            let data = base.join("data");
            let f = base.join("a b.txt");
            std::fs::create_dir_all(&data).unwrap();
            std::fs::write(&f, "x").unwrap();
            unsafe { std::env::set_var("XDG_DATA_HOME", &data) };
            trash(&f).unwrap();
            std::fs::write(&f, "y").unwrap();
            trash(&f).unwrap();
            assert!(!f.exists());
            assert!(data.join("Trash/files/a b.txt").exists() && data.join("Trash/files/a b.txt.2").exists());
            let info = std::fs::read_to_string(data.join("Trash/info/a b.txt.trashinfo")).unwrap();
            assert!(info.starts_with("[Trash Info]\nPath=/") && info.contains("a%20b.txt\nDeletionDate=20"));
            std::fs::remove_dir_all(&base).unwrap();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn guard_refuses_roots_home_and_relative_paths() {
        assert!(guard(Path::new("/")).is_err());
        assert!(guard(Path::new("relative/file")).is_err());
        if let Some(home) = dirs::home_dir() {
            assert!(guard(&home).is_err());
            assert!(guard(home.parent().unwrap()).is_err());
        }
        assert!(guard(Path::new("/definitely/not/here.txt")).is_err());
    }

    #[test]
    fn delete_removes_for_good_without_following_links() {
        let root = std::env::temp_dir().join(format!("noexplorer-del-{}", uuid::Uuid::new_v4()));
        let keep = std::env::temp_dir().join(format!("noexplorer-keep-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("a/b")).unwrap();
        std::fs::create_dir_all(&keep).unwrap();
        std::fs::write(root.join("a/b/f.txt"), "x").unwrap();
        std::fs::write(keep.join("k.txt"), "k").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&keep, root.join("a/link")).unwrap();
        let n = std::cell::Cell::new(0);
        assert!(count(&root) >= 4);
        remove(&root, &|| false, &|| n.set(n.get() + 1)).unwrap();
        assert!(!root.exists());
        assert!(keep.join("k.txt").exists(), "a symlink's target stays");
        assert_eq!(n.get() as u64, if cfg!(unix) { 5 } else { 4 });
        std::fs::remove_dir_all(&keep).unwrap();
    }

    #[test]
    fn delete_refuses_system_folders_and_sync_pairs() {
        let pairs = [PathBuf::from("/tmp/pair/here")];
        #[cfg(not(windows))]
        {
            assert!(guard_delete(Path::new("/Users"), &pairs).is_err());
            assert!(guard_delete(Path::new("/System/Library/x"), &pairs).is_err());
            assert!(guard_delete(Path::new("/usr/local/bin/tool"), &pairs).is_err());
            assert!(guard_delete(Path::new("/tmp/pair"), &pairs).is_err());
            assert!(guard_delete(Path::new("/tmp/pair/here/file.txt"), &pairs).is_ok());
            assert!(guard_delete(Path::new("/Applications/Some.app"), &pairs).is_ok());
            assert!(guard_delete(Path::new("/Users/someone/Desktop/x"), &pairs).is_ok());
        }
    }

    /// Moves a real temp file to the user's Trash: `cargo test trash_roundtrip -- --ignored`.
    #[test]
    #[ignore]
    fn trash_roundtrip() {
        let f = std::env::temp_dir().join(format!("noexplorer-trash-test-{}.txt", uuid::Uuid::new_v4()));
        std::fs::write(&f, "noexplorer").unwrap();
        guard(&f).unwrap();
        let at = trash(&f).unwrap().expect("the OS says where it went");
        assert!(!f.exists() && at.exists());
        let r = tauri::async_runtime::block_on(restore_trashed(vec![[
            f.to_string_lossy().into_owned(),
            at.to_string_lossy().into_owned(),
        ]]));
        assert_eq!(r.done.len(), 1, "{:?}", r.errors);
        assert!(f.exists());
        std::fs::remove_file(&f).unwrap();
    }
}
