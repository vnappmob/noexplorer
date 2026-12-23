//! Get info and Open With (design F9). `local_info` reads what the disk keeps about a file or folder
//! (dates, permissions); folder sizes come from `local_size` as before. Open With lists the apps
//! the system offers for a file (macOS: NSWorkspace) and opens it with one; on Windows the system's
//! own "Open with" chooser opens instead. Remote files come through a temp download first
//! (`drag_out_prepare`), as Open does.

use serde::Serialize;

#[derive(Serialize)]
pub struct LocalInfo {
    size: u64,
    dir: bool,
    created: Option<i64>,
    modified: Option<i64>,
    accessed: Option<i64>,
    /// "rwxr-xr-x" on unix, "Read-only" / "Read & write" elsewhere.
    permissions: String,
    /// The owner can't write to it.
    readonly: bool,
}

fn millis(t: std::io::Result<std::time::SystemTime>) -> Option<i64> {
    t.ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as i64)
}

#[tauri::command]
pub fn local_info(path: String) -> Result<LocalInfo, String> {
    let md = std::fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    let permissions = {
        use std::os::unix::fs::PermissionsExt;
        let m = md.permissions().mode();
        (0..9).rev().map(|i| if m & (1 << i) != 0 { ['x', 'w', 'r'][i % 3] } else { '-' }).collect::<String>()
    };
    #[cfg(not(unix))]
    let permissions = if md.permissions().readonly() { "Read-only" } else { "Read & write" }.to_string();
    Ok(LocalInfo {
        size: if md.is_dir() { 0 } else { md.len() },
        dir: md.is_dir(),
        created: millis(md.created()),
        modified: millis(md.modified()),
        accessed: millis(md.accessed()),
        permissions,
        readonly: md.permissions().readonly(),
    })
}

#[derive(Serialize)]
pub struct App {
    name: String,
    path: String,
    /// The system's default app for this file.
    default: bool,
}

/// Apps that can open `path`, the default first. Empty where the system offers its own chooser.
#[tauri::command]
pub fn open_with_apps(path: String) -> Vec<App> {
    imp::apps(&path)
}

/// The same for a type of file, by extension: what "always open .md files with" lists, for remote files
/// too, without downloading one. The system is asked about an empty file of that type.
#[tauri::command]
pub async fn open_with_apps_for(ext: String) -> Vec<App> {
    if ext.is_empty() || ext.len() > 32 || !ext.chars().all(|c| c.is_alphanumeric() || "-_+".contains(c)) {
        return vec![];
    }
    let f = crate::transfer::temp_root().join(format!("type-{}.{ext}", uuid::Uuid::new_v4().simple()));
    let made = f.parent().map(std::fs::create_dir_all).transpose().and_then(|_| std::fs::File::create_new(&f));
    if made.is_err() {
        return vec![];
    }
    let out = imp::apps(&f.to_string_lossy());
    let _ = std::fs::remove_file(&f);
    out
}

/// Opens `path` with `app` (a path from `open_with_apps`), or the system's chooser when None.
#[tauri::command]
pub fn open_with(path: String, app: Option<String>) -> Result<(), String> {
    imp::open(&path, app.as_deref())
}

#[cfg(target_os = "macos")]
mod imp {
    use super::App;
    use objc2_app_kit::NSWorkspace;
    use objc2_foundation::{NSString, NSURL};

    pub fn apps(path: &str) -> Vec<App> {
        let url = NSURL::fileURLWithPath(&NSString::from_str(path));
        let ws = NSWorkspace::sharedWorkspace();
        let def = ws.URLForApplicationToOpenURL(&url).and_then(|u| u.path()).map(|p| p.to_string());
        let mut out: Vec<App> = vec![];
        for u in ws.URLsForApplicationsToOpenURL(&url).iter() {
            let Some(p) = u.path().map(|p| p.to_string()) else { continue };
            if out.iter().any(|a| a.path == p) {
                continue;
            }
            let name =
                std::path::Path::new(&p).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
            out.push(App { default: def.as_deref() == Some(&p), name, path: p });
        }
        out.sort_by(|a, b| b.default.cmp(&a.default).then(a.name.to_lowercase().cmp(&b.name.to_lowercase())));
        out.truncate(24);
        out
    }

    pub fn open(path: &str, app: Option<&str>) -> Result<(), String> {
        let mut c = std::process::Command::new("/usr/bin/open");
        match app {
            // Only an application bundle: this never runs an arbitrary program.
            Some(a) if !a.ends_with(".app") => return Err("Not an app".into()),
            Some(a) if !std::path::Path::new(a).is_dir() => {
                return Err(format!("{a} isn't there any more. Choose another app with Open with…"));
            }
            Some(a) => c.arg("-a").arg(a),
            // No app given: Finder's own choice (the default app).
            None => &mut c,
        };
        c.arg("--").arg(path).spawn().map(|_| ()).map_err(|e| e.to_string())
    }
}

#[cfg(windows)]
mod imp {
    use super::App;

    pub fn apps(_: &str) -> Vec<App> {
        vec![]
    }

    /// The system's "How do you want to open this file?" chooser (no list of apps here, so `app`
    /// is never a program to run).
    pub fn open(path: &str, _app: Option<&str>) -> Result<(), String> {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new("rundll32.exe")
            .arg("shell32.dll,OpenAs_RunDLL")
            .arg(path)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
}

#[cfg(all(not(target_os = "macos"), not(windows)))]
mod imp {
    use super::App;

    pub fn apps(_: &str) -> Vec<App> {
        vec![]
    }

    /// The desktop's default app (no list of apps here, so `app` is never a program to run).
    pub fn open(path: &str, _app: Option<&str>) -> Result<(), String> {
        std::process::Command::new("xdg-open").arg(path).spawn().map(|_| ()).map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn apps_for_a_type_refuse_paths_and_leave_nothing() {
        for bad in ["", "a/b", "..", "x\\y", "a b"] {
            assert!(tauri::async_runtime::block_on(open_with_apps_for(bad.into())).is_empty());
        }
        let ext = format!("nx{}", uuid::Uuid::new_v4().simple())[..20].to_string();
        tauri::async_runtime::block_on(open_with_apps_for(ext.clone()));
        let left = std::fs::read_dir(crate::transfer::temp_root())
            .map(|d| d.flatten().filter(|f| f.file_name().to_string_lossy().ends_with(&ext)).count());
        assert_eq!(left.unwrap_or(0), 0);
        // Every Mac has an app for text files, and the default comes first.
        #[cfg(target_os = "macos")]
        assert!(tauri::async_runtime::block_on(open_with_apps_for("txt".into())).first().is_some_and(|a| a.default));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_missing_app_is_an_error() {
        assert!(open_with("/tmp/x.txt".into(), Some("/Applications/No Such.app".into())).is_err());
        assert!(open_with("/tmp/x.txt".into(), Some("/bin/sh".into())).is_err());
    }

    #[test]
    fn local_info_reads_a_file() {
        let f = std::env::temp_dir().join(format!("nx-info-{}.txt", uuid::Uuid::new_v4()));
        std::fs::write(&f, "hello").unwrap();
        let i = local_info(f.to_string_lossy().into_owned()).unwrap();
        assert_eq!(i.size, 5);
        assert!(!i.dir && i.modified.is_some());
        #[cfg(unix)]
        assert_eq!(i.permissions.len(), 9);
        std::fs::remove_file(&f).unwrap();
    }
}
