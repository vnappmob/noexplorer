//! Local filesystem commands for the left pane. Intentionally read-mostly: the app never
//! deletes or overwrites local files (see ADR-006).

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;
use tokio::io::AsyncReadExt;

use crate::provider::Entry;
use crate::remote::SizeInfo;

#[derive(Serialize)]
pub struct Crumb {
    name: String,
    path: String,
}

/// Mirrors `LocalListing` in `src/types.ts`. Entries reuse [`Entry`] with `key` = absolute path.
#[derive(Serialize)]
pub struct LocalListing {
    path: String,
    parent: Option<String>,
    crumbs: Vec<Crumb>,
    roots: Vec<Crumb>,
    /// This computer's disks ([`drives`]), for the drives menu, the side tree and This PC.
    drives: Vec<Drive>,
    entries: Vec<Entry>,
    /// Entries that are an online-only cloud folder's mount point (cloud.rs): key → service.
    cloud: std::collections::HashMap<String, String>,
    /// Entries that are online-only placeholders: listed, but their content isn't on this disk
    /// (macOS "dataless", Windows "recall on access"). Opening one downloads it.
    online: Vec<String>,
    /// Entries hidden the way the system hides them (a dot name, macOS's hidden flag, Windows's
    /// Hidden attribute, a Linux folder's `.hidden` list): only listed when hidden files are shown,
    /// then drawn dimmed, as Finder does.
    hidden: Vec<String>,
    /// When each entry was created (Unix millis), where the file system keeps it: the optional
    /// Date created column (design F8). Kept out of `Entry`, which every provider builds.
    created: std::collections::HashMap<String, i64>,
}

/// An online-only placeholder: the OS keeps its name and size, the content stays in the cloud.
#[cfg(target_os = "macos")]
fn online_only(md: &std::fs::Metadata) -> bool {
    use std::os::macos::fs::MetadataExt;
    const SF_DATALESS: u32 = 0x4000_0000;
    md.st_flags() & SF_DATALESS != 0
}

#[cfg(windows)]
fn online_only(md: &std::fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const OFFLINE: u32 = 0x1000;
    const RECALL_ON_OPEN: u32 = 0x4_0000;
    const RECALL_ON_DATA_ACCESS: u32 = 0x40_0000;
    md.file_attributes() & (OFFLINE | RECALL_ON_OPEN | RECALL_ON_DATA_ACCESS) != 0
}

#[cfg(not(any(target_os = "macos", windows)))]
fn online_only(_md: &std::fs::Metadata) -> bool {
    false
}

fn crumb_name(p: &Path) -> String {
    p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| p.to_string_lossy().to_string())
}

/// Home, common folders, online-only cloud folders ("☁ …", cloud.rs) and this computer's disks ("💽 …",
/// network shares left out: they belong on the remote side) for the "Places" lists. Cloud places come
/// before disks, so Google Drive's virtual volume or drive letter is listed once, as cloud.
fn local_roots(drives: &[Drive]) -> Vec<Crumb> {
    let mut out: Vec<Crumb> = vec![];
    let mut push = |p: PathBuf, name: String| {
        let path = p.to_string_lossy().to_string();
        if p.is_dir() && !out.iter().any(|c| c.path == path) {
            out.push(Crumb { name, path });
        }
    };
    if let Some(h) = dirs::home_dir() {
        push(h, "🏠 Home".into());
    }
    // The user folders as the system knows them (Known Folders on Windows, XDG on Linux), so one
    // moved to another disk or into OneDrive is still found; a missing one isn't listed (design F7).
    let videos = if cfg!(target_os = "macos") { "Movies" } else { "Videos" };
    for (d, n) in [
        (dirs::desktop_dir(), "Desktop"),
        (dirs::document_dir(), "Documents"),
        (dirs::download_dir(), "Downloads"),
        (dirs::picture_dir(), "Pictures"),
        (dirs::audio_dir(), "Music"),
        (dirs::video_dir(), videos),
    ] {
        if let Some(d) = d {
            push(d, n.into());
        }
    }
    for c in crate::cloud::Places::new().list() {
        push(c.path, format!("☁ {}", c.name));
    }
    for d in drives.iter().filter(|d| d.kind != "network") {
        push(PathBuf::from(&d.path), format!("💽 {}", d.name));
    }
    out
}

/// One of this computer's disks: the drives menu, the side tree and This PC. Mirrors `Drive` in
/// `src/types.ts`. Network shares are listed (so a tab inside one can be named) with kind "network",
/// and the UI keeps them out of its drive lists.
#[derive(Serialize, Clone, Debug)]
pub struct Drive {
    name: String,
    path: String,
    /// "internal", "external", "removable" (SD cards, USB sticks, discs) or "network".
    kind: &'static str,
    total: u64,
    pub(crate) available: u64,
    /// It can be ejected (or unmounted) from the drives menu.
    eject: bool,
}

/// Where disks are mounted: drive letters on Windows; "/" and the mount folders elsewhere. The
/// macOS startup disk's link in /Volumes is left out, so it shows once, as "/".
fn disk_paths() -> Vec<PathBuf> {
    #[cfg(windows)]
    {
        (b'A'..=b'Z').map(|l| PathBuf::from(format!("{}:\\", l as char))).filter(|p| p.is_dir()).collect()
    }
    #[cfg(not(windows))]
    {
        let mut out = vec![PathBuf::from("/")];
        for base in ["/Volumes", "/media", "/mnt", "/run/media"] {
            let mut found: Vec<PathBuf> = std::fs::read_dir(base)
                .into_iter()
                .flatten()
                .flatten()
                .map(|e| e.path())
                .filter(|d| !std::fs::canonicalize(d).is_ok_and(|c| c == Path::new("/")))
                .collect();
            // Linux mounts live one level deeper: /media/<user>/<volume>.
            if base != "/Volumes" {
                let nested: Vec<PathBuf> = found
                    .iter()
                    .flat_map(|d| std::fs::read_dir(d).into_iter().flatten().flatten().map(|e| e.path()))
                    .collect();
                found.extend(nested);
            }
            out.extend(found.into_iter().filter(|d| d.is_dir()));
        }
        out
    }
}

/// This computer's disks with their kind and space (network shares without space: asking a share
/// that went away can hang).
pub fn drives() -> Vec<Drive> {
    let mut out: Vec<Drive> = vec![];
    for p in disk_paths() {
        let path = p.to_string_lossy().to_string();
        if out.iter().any(|d| d.path == path) {
            continue;
        }
        let Some((kind, eject)) = disk_kind(&p) else { continue };
        let (name, total, available) = if kind == "network" {
            (crumb_name(&p), 0, 0)
        } else {
            match volume(&p) {
                Ok(v) => (if v.name.is_empty() { crumb_name(&p) } else { v.name }, v.total, v.available),
                Err(_) => (crumb_name(&p), 0, 0),
            }
        };
        out.push(Drive { name, path, kind, total, available, eject });
    }
    out
}

/// (kind, ejectable), or None for a volume Finder wouldn't show (macOS: not browsable).
#[cfg(target_os = "macos")]
fn disk_kind(p: &Path) -> Option<(&'static str, bool)> {
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2_foundation::{
        NSNumber, NSString, NSURL, NSURLResourceKey, NSURLVolumeIsBrowsableKey, NSURLVolumeIsEjectableKey,
        NSURLVolumeIsInternalKey, NSURLVolumeIsLocalKey, NSURLVolumeIsRemovableKey,
    };
    let url = NSURL::fileURLWithPath(&NSString::from_str(&p.to_string_lossy()));
    let flag = |key: &NSURLResourceKey| -> Option<bool> {
        let mut v: Option<Retained<AnyObject>> = None;
        // SAFETY: `v` receives whatever object type the key documents; we downcast before use.
        unsafe { url.getResourceValue_forKey_error(&mut v, key) }.ok()?;
        v?.downcast::<NSNumber>().ok().map(|n| n.boolValue())
    };
    // SAFETY: Foundation's constant keys, valid for the process lifetime.
    let (k_local, k_internal, k_eject, k_removable, k_browse) = unsafe {
        (
            NSURLVolumeIsLocalKey,
            NSURLVolumeIsInternalKey,
            NSURLVolumeIsEjectableKey,
            NSURLVolumeIsRemovableKey,
            NSURLVolumeIsBrowsableKey,
        )
    };
    if flag(k_browse) == Some(false) {
        return None;
    }
    if flag(k_local) == Some(false) {
        return Some(("network", true));
    }
    let root = p == Path::new("/");
    let removable = flag(k_removable).unwrap_or(false);
    let ejectable = flag(k_eject).unwrap_or(false);
    let kind = if root || flag(k_internal).unwrap_or(false) && !removable {
        "internal"
    } else if removable {
        "removable"
    } else {
        "external"
    };
    Some((kind, !root && (ejectable || removable || kind == "external")))
}

#[cfg(windows)]
fn disk_kind(p: &Path) -> Option<(&'static str, bool)> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetDriveTypeW(root: *const u16) -> u32;
    }
    let wide: Vec<u16> = p.as_os_str().encode_wide().chain([0]).collect();
    // SAFETY: a NUL-terminated wide string that outlives the call.
    match unsafe { GetDriveTypeW(wide.as_ptr()) } {
        2 | 5 => Some(("removable", true)), // DRIVE_REMOVABLE, DRIVE_CDROM
        4 => Some(("network", false)),      // DRIVE_REMOTE: a mapped share
        0 | 1 => None,                      // unknown, no root directory
        _ => Some(("internal", false)),     // fixed (USB SSDs report fixed too), RAM disk
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
fn disk_kind(p: &Path) -> Option<(&'static str, bool)> {
    const NET: [&str; 9] = ["nfs", "nfs4", "cifs", "smb3", "smbfs", "fuse.sshfs", "fuse.rclone", "davfs", "9p"];
    let mounts = std::fs::read_to_string("/proc/mounts").unwrap_or_default();
    let here = p.to_string_lossy();
    let fs = mounts.lines().find_map(|l| {
        let mut it = l.split_whitespace();
        let (_, at, fs) = (it.next()?, it.next()?, it.next()?);
        // /proc/mounts escapes spaces as \040.
        (at.replace("\\040", " ") == here).then(|| fs.to_string())
    });
    if fs.as_deref().is_some_and(|f| NET.contains(&f)) {
        return Some(("network", true));
    }
    if p == Path::new("/") {
        return Some(("internal", false));
    }
    let removable = here.starts_with("/media/") || here.starts_with("/run/media/");
    Some(if removable { ("removable", fs.is_some()) } else { ("external", false) })
}

/// Ejects (or unmounts) a disk from the drives menu: only one `drives()` offers to eject.
#[tauri::command]
pub async fn eject_drive(path: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        if !drives().iter().any(|d| d.path == path && d.eject) {
            return Err("This drive can't be ejected".to_string());
        }
        eject(&path)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(target_os = "macos")]
fn eject(path: &str) -> Result<(), String> {
    use objc2_app_kit::NSWorkspace;
    use objc2_foundation::{NSString, NSURL};
    let url = NSURL::fileURLWithPath(&NSString::from_str(path));
    NSWorkspace::sharedWorkspace()
        .unmountAndEjectDeviceAtURL_error(&url)
        .map_err(|e| e.localizedDescription().to_string())
}

#[cfg(windows)]
fn eject(path: &str) -> Result<(), String> {
    // Explorer's own Eject verb on the drive (Shell.Application, namespace 17 = This PC). The letter
    // is checked to be one letter, so nothing else reaches the command line.
    let letter = path.trim_end_matches('\\').trim_end_matches(':');
    if letter.len() != 1 || !letter.chars().all(|c| c.is_ascii_alphabetic()) {
        return Err("Not a drive letter".into());
    }
    let script =
        format!("(New-Object -ComObject Shell.Application).Namespace(17).ParseName('{letter}:').InvokeVerb('Eject')");
    let out = std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .output()
        .map_err(|e| e.to_string())?;
    if out.status.success() { Ok(()) } else { Err(String::from_utf8_lossy(&out.stderr).trim().to_string()) }
}

#[cfg(all(unix, not(target_os = "macos")))]
fn eject(path: &str) -> Result<(), String> {
    let out = std::process::Command::new("gio").args(["mount", "-e", path]).output().map_err(|e| e.to_string())?;
    if out.status.success() { Ok(()) } else { Err(String::from_utf8_lossy(&out.stderr).trim().to_string()) }
}

/// Hidden by its name: dotfiles, and Windows's thumbnail / folder-settings files.
fn is_hidden(name: &str) -> bool {
    name.starts_with('.') || name == "desktop.ini" || name == "Thumbs.db"
}

/// Hidden by the system, from the item's own metadata (not following a link, as Finder does): macOS's
/// `UF_HIDDEN` flag (`chflags hidden`: ~/Library, /usr, /Volumes…), Windows's Hidden attribute.
#[cfg(target_os = "macos")]
fn hidden_flag(md: &std::fs::Metadata) -> bool {
    use std::os::macos::fs::MetadataExt;
    const UF_HIDDEN: u32 = 0x8000;
    md.st_flags() & UF_HIDDEN != 0
}

#[cfg(windows)]
fn hidden_flag(md: &std::fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
    md.file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0
}

#[cfg(not(any(target_os = "macos", windows)))]
fn hidden_flag(_md: &std::fs::Metadata) -> bool {
    false
}

/// Names a folder's `.hidden` file lists, one per line (GNOME Files and Dolphin hide them). Read on
/// Linux only; other systems don't know the convention.
fn hidden_list(dir: &Path) -> std::collections::HashSet<String> {
    if !cfg!(all(unix, not(target_os = "macos"))) {
        return Default::default();
    }
    std::fs::read_to_string(dir.join(".hidden"))
        .map(|t| t.lines().map(str::trim).filter(|l| !l.is_empty()).map(str::to_string).collect())
        .unwrap_or_default()
}

/// Lists one local folder (home when `path` is empty).
#[tauri::command]
pub async fn list_local(
    idx: tauri::State<'_, crate::sizes::SizeIndex>,
    path: Option<String>,
    hidden: bool,
) -> Result<LocalListing, String> {
    let listing =
        tokio::task::spawn_blocking(move || read_listing(path, hidden)).await.map_err(|e| e.to_string())??;
    // Opening a folder grants access to it (macOS privacy): automatic size scans may enter it now.
    idx.opened(Path::new(&listing.path));
    Ok(listing)
}

/// The page above every drive ("This PC"): Windows has no folder holding C:\\ and D:\\, so going up
/// from a drive's top lands here, and its rows are the drives.
pub const DRIVES: &str = "::drives";
const DRIVES_NAME: &str = "This PC";

fn drives_listing() -> LocalListing {
    let drives = drives();
    let entries = drives
        .iter()
        .filter(|d| d.kind != "network")
        .map(|d| Entry { key: d.path.clone(), name: d.name.clone(), size: 0, modified: None, dir: true, hash: None })
        .collect();
    LocalListing {
        path: DRIVES.into(),
        parent: None,
        crumbs: vec![Crumb { name: DRIVES_NAME.into(), path: DRIVES.into() }],
        roots: local_roots(&drives),
        drives,
        entries,
        cloud: Default::default(),
        online: vec![],
        hidden: vec![],
        created: Default::default(),
    }
}

fn read_listing(path: Option<String>, hidden: bool) -> Result<LocalListing, String> {
    if path.as_deref() == Some(DRIVES) {
        return Ok(drives_listing());
    }
    let p = match path.filter(|p| !p.trim().is_empty()) {
        Some(p) => PathBuf::from(p),
        None => dirs::home_dir().ok_or("Home folder not found")?,
    };
    let rd = std::fs::read_dir(&p).map_err(|e| format!("{}: {e}", p.display()))?;
    let mut entries = vec![];
    let places = crate::cloud::Places::new();
    let mut cloud = std::collections::HashMap::new();
    let mut online = vec![];
    let mut hidden_keys = vec![];
    let mut created = std::collections::HashMap::new();
    let listed_hidden = hidden_list(&p);
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        let by_name = is_hidden(&name) || listed_hidden.contains(&name);
        if !hidden && by_name {
            continue;
        }
        // The flag is the item's own (a link's, not its target's); reading it costs no extra call
        // on macOS (the dir entry's lstat) beyond the one below.
        let own = e.metadata();
        let is_hidden = by_name || own.as_ref().is_ok_and(hidden_flag);
        if !hidden && is_hidden {
            continue;
        }
        let path = e.path();
        // Follow symlinks; fall back to the link itself if it's broken.
        let Ok(md) = std::fs::metadata(&path).or(own) else { continue };
        if is_hidden {
            hidden_keys.push(path.to_string_lossy().to_string());
        }
        if md.is_dir() {
            // A cloud mount point here, or a link to one (e.g. ~/Google Drive → CloudStorage).
            let service = places.at(&p, &e.file_name()).or_else(|| {
                let link = e.file_type().is_ok_and(|t| t.is_symlink());
                link.then(|| {
                    places.root_of(&path).filter(|(root, _)| std::fs::canonicalize(&path).ok().as_ref() == Some(root))
                })
                .flatten()
                .map(|r| r.1)
            });
            if let Some(s) = service {
                cloud.insert(path.to_string_lossy().to_string(), s.to_string());
            }
        }
        if online_only(&md) {
            online.push(path.to_string_lossy().to_string());
        }
        if let Some(c) = md.created().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()) {
            created.insert(path.to_string_lossy().to_string(), c.as_millis() as i64);
        }
        entries.push(Entry {
            key: path.to_string_lossy().to_string(),
            name,
            size: if md.is_dir() { 0 } else { md.len() },
            modified: md
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64),
            dir: md.is_dir(),
            hash: None,
        });
    }
    let mut crumbs: Vec<Crumb> =
        p.ancestors().map(|a| Crumb { name: crumb_name(a), path: a.to_string_lossy().to_string() }).collect();
    crumbs.reverse();
    // A disk's top is named as the disk is ("Macintosh HD", "Local Disk (C:)"), not "/" or "C:\\".
    let drives = drives();
    for c in crumbs.iter_mut() {
        if let Some(d) = drives.iter().find(|d| d.path == c.path) {
            c.name = d.name.clone();
        }
    }
    // Windows: above a drive's top is the page of drives.
    let top = if cfg!(windows) { Some(DRIVES.to_string()) } else { None };
    if top.is_some() {
        crumbs.insert(0, Crumb { name: DRIVES_NAME.into(), path: DRIVES.into() });
    }
    Ok(LocalListing {
        path: p.to_string_lossy().to_string(),
        parent: p.parent().map(|x| x.to_string_lossy().to_string()).or(top),
        crumbs,
        roots: local_roots(&drives),
        drives,
        entries,
        cloud,
        online,
        hidden: hidden_keys,
        created,
    })
}

/// Recursive size of a local folder (symlinks are not followed, so loops can't happen).
#[tauri::command]
pub async fn local_size(path: String) -> Result<SizeInfo, String> {
    tokio::task::spawn_blocking(move || {
        let (mut bytes, mut files) = (0, 0);
        for e in walkdir::WalkDir::new(&path).into_iter().filter_map(Result::ok) {
            if e.file_type().is_file() {
                bytes += e.metadata().map(|m| m.len()).unwrap_or(0);
                files += 1;
            }
        }
        SizeInfo { bytes, files, partial: false }
    })
    .await
    .map_err(|e| e.to_string())
}

/// The disk holding a folder, for the storage bar under the local pane. Mirrors `VolumeInfo` in
/// `src/types.ts`.
#[derive(Serialize, Debug)]
pub struct VolumeInfo {
    /// "Macintosh HD", "Local Disk (C:)", "/home"…
    name: String,
    total: u64,
    /// What the OS calls available (macOS: including purgeable space, as System Settings shows).
    pub(crate) available: u64,
}

#[tauri::command]
pub async fn volume_info(path: String) -> Result<VolumeInfo, String> {
    tokio::task::spawn_blocking(move || volume(Path::new(&path)).map_err(|e| format!("{path}: {e}")))
        .await
        .map_err(|e| e.to_string())?
}

/// macOS: the same numbers as System Settings → Storage (NSURL volume resource values).
#[cfg(target_os = "macos")]
pub(crate) fn volume(p: &Path) -> Result<VolumeInfo, String> {
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2_foundation::{
        NSNumber, NSString, NSURL, NSURLResourceKey, NSURLVolumeAvailableCapacityForImportantUsageKey,
        NSURLVolumeAvailableCapacityKey, NSURLVolumeLocalizedNameKey, NSURLVolumeTotalCapacityKey,
    };
    let url = NSURL::fileURLWithPath(&NSString::from_str(&p.to_string_lossy()));
    let get = |key: &NSURLResourceKey| -> Option<Retained<AnyObject>> {
        let mut v = None;
        // SAFETY: `v` receives whatever object type the key documents; we downcast before use.
        unsafe { url.getResourceValue_forKey_error(&mut v, key) }.ok()?;
        v
    };
    let num = |key: &NSURLResourceKey| get(key)?.downcast::<NSNumber>().ok().map(|n| n.longLongValue().max(0) as u64);
    // SAFETY: Foundation's constant keys, valid for the process lifetime.
    let (k_total, k_important, k_avail, k_name) = unsafe {
        (
            NSURLVolumeTotalCapacityKey,
            NSURLVolumeAvailableCapacityForImportantUsageKey,
            NSURLVolumeAvailableCapacityKey,
            NSURLVolumeLocalizedNameKey,
        )
    };
    let total = num(k_total).ok_or("volume size unknown")?;
    let available = num(k_important).filter(|&a| a > 0).or_else(|| num(k_avail)).unwrap_or(0);
    let name = get(k_name).and_then(|o| o.downcast::<NSString>().ok()).map(|s| s.to_string()).unwrap_or_default();
    Ok(VolumeInfo { name, total, available })
}

#[cfg(windows)]
pub(crate) fn volume(p: &Path) -> Result<VolumeInfo, String> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetDiskFreeSpaceExW(dir: *const u16, avail: *mut u64, total: *mut u64, free: *mut u64) -> i32;
        #[allow(clippy::too_many_arguments)]
        fn GetVolumeInformationW(
            root: *const u16,
            name: *mut u16,
            name_len: u32,
            serial: *mut u32,
            max_component: *mut u32,
            flags: *mut u32,
            fs_name: *mut u16,
            fs_name_len: u32,
        ) -> i32;
    }
    let root: PathBuf = p.ancestors().last().map(Path::to_path_buf).unwrap_or_else(|| p.to_path_buf());
    let wide = |q: &Path| q.as_os_str().encode_wide().chain([0]).collect::<Vec<u16>>();
    let (mut avail, mut total, mut free) = (0u64, 0u64, 0u64);
    if unsafe { GetDiskFreeSpaceExW(wide(p).as_ptr(), &mut avail, &mut total, &mut free) } == 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    let mut label = [0u16; 261];
    let ok = unsafe {
        GetVolumeInformationW(
            wide(&root).as_ptr(),
            label.as_mut_ptr(),
            label.len() as u32,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            0,
        )
    } != 0;
    let label = if ok {
        String::from_utf16_lossy(&label[..label.iter().position(|&c| c == 0).unwrap_or(0)])
    } else {
        String::new()
    };
    let drive = root.to_string_lossy().trim_end_matches('\\').to_string();
    let name = if label.is_empty() { format!("Local Disk ({drive})") } else { format!("{label} ({drive})") };
    Ok(VolumeInfo { name, total, available: avail })
}

#[cfg(all(unix, not(target_os = "macos")))]
pub(crate) fn volume(p: &Path) -> Result<VolumeInfo, String> {
    use std::os::unix::ffi::OsStrExt;
    use std::os::unix::fs::MetadataExt;
    let c = std::ffi::CString::new(p.as_os_str().as_bytes()).map_err(|e| e.to_string())?;
    let mut st: libc::statvfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statvfs(c.as_ptr(), &mut st) } != 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    let block = st.f_frsize as u64;
    // Name it after its mount point ("/" → the machine's file system).
    let dev = std::fs::metadata(p).map_err(|e| e.to_string())?.dev();
    let mut mount = p.to_path_buf();
    while let Some(parent) = mount.parent() {
        if std::fs::metadata(parent).ok().map(|m| m.dev()) != Some(dev) {
            break;
        }
        mount = parent.to_path_buf();
    }
    let name = match mount.file_name() {
        Some(n) => n.to_string_lossy().into_owned(),
        None => "File System".into(),
    };
    Ok(VolumeInfo { name, total: st.f_blocks as u64 * block, available: st.f_bavail as u64 * block })
}

/// First `max` bytes of a local file as (lossy) UTF-8, for the text preview.
#[tauri::command]
pub async fn read_local_text(path: String, max: u64) -> Result<String, String> {
    let f = tokio::fs::File::open(&path).await.map_err(|e| e.to_string())?;
    let mut buf = vec![];
    f.take(max).read_to_end(&mut buf).await.map_err(|e| e.to_string())?;
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

#[tauri::command]
pub async fn mkdir_local(path: String, name: String) -> Result<(), String> {
    let name = name.trim();
    if name.is_empty() || name == "." || name == ".." || name.contains(['/', '\\']) {
        return Err("Invalid folder name".into());
    }
    if path == DRIVES {
        return Err("Open a drive first".into());
    }
    tokio::fs::create_dir(PathBuf::from(path).join(name)).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub fn open_local(app: AppHandle, path: String) -> Result<(), String> {
    app.opener().open_path(path, None::<&str>).map_err(|e| e.to_string())
}

/// Shows a file/folder in Finder / Explorer / the Linux file manager.
#[tauri::command]
pub fn reveal(app: AppHandle, path: String) -> Result<(), String> {
    app.opener().reveal_item_in_dir(path).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `chflags hidden` (as ~/Library has): left out like a dotfile, listed dimmed when shown.
    #[cfg(target_os = "macos")]
    #[test]
    fn hides_what_macos_flags_hidden() {
        let dir = std::env::temp_dir().join(format!("noexplorer-ut-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("Flagged")).unwrap();
        std::fs::write(dir.join("plain.txt"), "x").unwrap();
        std::fs::write(dir.join(".dot"), "x").unwrap();
        let ok = std::process::Command::new("chflags").arg("hidden").arg(dir.join("Flagged")).status().unwrap();
        assert!(ok.success());
        let path = Some(dir.to_string_lossy().to_string());
        let names = |l: &LocalListing| {
            let mut n: Vec<String> = l.entries.iter().map(|e| e.name.clone()).collect();
            n.sort();
            n
        };
        let shut = read_listing(path.clone(), false).unwrap();
        assert_eq!(names(&shut), ["plain.txt"]);
        assert!(shut.hidden.is_empty());
        let shown = read_listing(path, true).unwrap();
        assert_eq!(names(&shown), [".dot", "Flagged", "plain.txt"]);
        let mut hid: Vec<&str> = shown.hidden.iter().map(|k| k.rsplit('/').next().unwrap()).collect();
        hid.sort();
        assert_eq!(hid, [".dot", "Flagged"]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn lists_folder_and_hides_dotfiles() {
        let dir = std::env::temp_dir().join(format!("noexplorer-ut-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::write(dir.join("a.txt"), "abc").unwrap();
        std::fs::write(dir.join(".secret"), "x").unwrap();
        let path = Some(dir.to_string_lossy().to_string());

        let l = read_listing(path.clone(), false).unwrap();
        let mut names: Vec<_> = l.entries.iter().map(|e| (e.name.as_str(), e.dir, e.size)).collect();
        names.sort();
        assert_eq!(names, [("a.txt", false, 3), ("sub", true, 0)]);
        assert_eq!(l.crumbs.last().unwrap().path, l.path);

        let l = read_listing(path, true).unwrap();
        assert_eq!(l.entries.len(), 3);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn volume_of_the_temp_dir_is_sane() {
        let v = volume(&std::env::temp_dir()).unwrap();
        assert!(v.total > 0 && v.available <= v.total, "{v:?}");
    }

    #[tokio::test]
    async fn local_size_sums_nested_files() {
        let dir = std::env::temp_dir().join(format!("noexplorer-ut-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("a/b")).unwrap();
        std::fs::write(dir.join("x.bin"), [0u8; 10]).unwrap();
        std::fs::write(dir.join("a/b/y.bin"), [0u8; 5]).unwrap();
        let s = local_size(dir.to_string_lossy().into()).await.unwrap();
        assert_eq!((s.bytes, s.files), (15, 2));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn mkdir_local_rejects_bad_names() {
        for bad in ["", "..", "a/b", "a\\b"] {
            assert!(mkdir_local("/tmp".into(), bad.into()).await.is_err(), "{bad:?}");
        }
        assert!(mkdir_local(DRIVES.into(), "x".into()).await.is_err());
    }

    #[test]
    fn drives_page_lists_disks_only() {
        let l = read_listing(Some(DRIVES.into()), false).unwrap();
        assert_eq!(l.path, DRIVES);
        assert!(l.parent.is_none());
        assert!(!l.entries.is_empty() && l.entries.iter().all(|e| e.dir));
        // Home and the common folders are places, not drives.
        let home = dirs::home_dir().unwrap().to_string_lossy().to_string();
        assert!(!l.entries.iter().any(|e| e.key == home));
        // The startup disk once, not again through its /Volumes link.
        let slash = l.entries.iter().filter(|e| e.key == "/" || e.key.ends_with(":\\")).count();
        assert!(slash >= 1);
        assert!(
            !l.entries.iter().any(|e| std::fs::canonicalize(&e.key).is_ok_and(|c| c == Path::new("/")) && e.key != "/")
        );
    }

    #[test]
    fn startup_disk_is_internal_with_space_and_not_ejectable() {
        let all = drives();
        eprintln!("{all:#?}");
        let sys = if cfg!(windows) { std::env::var("SystemDrive").unwrap_or("C:".into()) + "\\" } else { "/".into() };
        let d = all.iter().find(|d| d.path == sys).expect("startup disk listed");
        assert_eq!(d.kind, "internal");
        assert!(!d.eject && d.total > 0 && !d.name.is_empty());
        // Network shares stay out of the places lists.
        let roots = local_roots(&all);
        for n in all.iter().filter(|d| d.kind == "network") {
            assert!(!roots.iter().any(|r| r.path == n.path));
        }
    }
}
