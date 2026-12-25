//! Our own temporary files, so none stays behind:
//!
//! - What a job is making beside the user's files (a smaller video, an archive, an extraction) has a hidden
//!   temporary name. A job that fails or is cancelled removes it; when the app is killed or quits meanwhile
//!   nothing does, so every such path is written down first ([`making`]) and removed at the next launch.
//!   Only paths written down here, with a name only we give, are ever removed.
//! - Remote files handed to another app (opened, dragged out, shared) are copies in the temp folder. It's
//!   wiped at launch, but the app can run for weeks in the tray: a copy goes a day after its last use
//!   ([`handed`]), unless an app has it open or changed it.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime};

use tauri::{AppHandle, Manager};

// ---------- being made ----------

struct Journal {
    file: Option<PathBuf>,
    paths: Vec<PathBuf>,
}
static JOURNAL: Mutex<Journal> = Mutex::new(Journal { file: None, paths: vec![] });
/// Paths on a drive that isn't connected are kept for another launch, up to this many.
const REMEMBERED: usize = 200;

impl Journal {
    fn save(&self) {
        let Some(f) = &self.file else { return };
        let tmp = f.with_extension("tmp");
        let written = serde_json::to_vec(&self.paths).is_ok_and(|b| std::fs::write(&tmp, b).is_ok());
        if written {
            let _ = std::fs::rename(&tmp, f);
        }
    }
}

/// Held while a temporary file or folder is being made. Dropped, the path is forgotten once it's gone
/// (renamed to its real name, or removed).
pub struct Making(PathBuf);

/// Call before creating `tmp`.
pub fn making(tmp: &Path) -> Making {
    let mut j = JOURNAL.lock().unwrap();
    j.paths.push(tmp.to_path_buf());
    j.save();
    Making(tmp.to_path_buf())
}

impl Drop for Making {
    fn drop(&mut self) {
        if self.0.symlink_metadata().is_err() {
            forget(&self.0);
        }
    }
}

fn forget(p: &Path) {
    let mut j = JOURNAL.lock().unwrap();
    j.paths.retain(|x| x != p);
    j.save();
}

/// A name only we give: a mark, then a UUID.
fn ours(p: &Path) -> bool {
    let Some(name) = p.file_name().and_then(|n| n.to_str()).filter(|n| n.starts_with('.')) else { return false };
    [".nxvideo-", ".nxarchive-", ".nxextract-"].iter().any(|mark| {
        name.rsplit_once(mark).is_some_and(|(before, rest)| {
            let id = rest.split('.').next().unwrap_or("");
            (before.is_empty() || *mark == ".nxextract-") && id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit())
        })
    })
}

/// Removes what an earlier run left; `true` when there's nothing more to remember about it.
fn clear(p: &Path) -> bool {
    if !p.is_absolute() || !ours(p) {
        return true;
    }
    match p.symlink_metadata() {
        Ok(m) if m.is_dir() => std::fs::remove_dir_all(p).is_ok(),
        Ok(_) => std::fs::remove_file(p).is_ok(),
        // Not there; or its drive isn't.
        Err(_) => p.parent().is_some_and(Path::is_dir),
    }
}

fn remembered(file: &Path) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> =
        std::fs::read(file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    v.drain(..v.len().saturating_sub(REMEMBERED));
    v
}

/// At launch, before any job can start.
pub fn init(app: &AppHandle) {
    let Ok(dir) = app.path().app_data_dir() else { return };
    let file = dir.join("making.json");
    let old = remembered(&file);
    *JOURNAL.lock().unwrap() = Journal { file: Some(file), paths: old.clone() };
    if !old.is_empty() {
        // A half extracted folder can be big, a network drive slow.
        std::thread::spawn(move || old.iter().filter(|p| clear(p)).for_each(|p| forget(p)));
    }
}

// ---------- handed to other apps ----------

type Look = Vec<(PathBuf, u64, Option<SystemTime>)>;

struct Copy {
    dir: PathBuf,
    since: SystemTime,
    /// Its files as we wrote them.
    files: Look,
}
static HANDED: Mutex<Vec<Copy>> = Mutex::new(vec![]);
static WATCHING: AtomicBool = AtomicBool::new(false);
const KEEP: Duration = Duration::from_secs(24 * 3600);
const LOOK_EVERY: Duration = Duration::from_secs(3600);

fn look(dir: &Path) -> Look {
    let mut v: Look = walkdir::WalkDir::new(dir)
        .into_iter()
        .filter_map(Result::ok)
        .filter(|e| !e.file_type().is_dir() && e.file_name() != ".DS_Store")
        .map(|e| {
            let m = e.metadata().ok();
            (e.into_path(), m.as_ref().map_or(0, |m| m.len()), m.and_then(|m| m.modified().ok()))
        })
        .collect();
    v.sort();
    v
}

/// `dir`, a folder of its own under the temp folder, holds copies another app was given.
pub fn handed(dir: PathBuf) {
    let files = look(&dir);
    HANDED.lock().unwrap().push(Copy { dir, since: SystemTime::now(), files });
    // Runs only while there's a copy to look after (ADR-057).
    if !WATCHING.swap(true, Ordering::SeqCst) {
        tauri::async_runtime::spawn(async {
            loop {
                tokio::time::sleep(LOOK_EVERY).await;
                let _ = tokio::task::spawn_blocking(|| tidy(SystemTime::now())).await;
                let left = HANDED.lock().unwrap();
                if left.is_empty() {
                    WATCHING.store(false, Ordering::SeqCst); // still locked: a new copy sees it
                    return;
                }
            }
        });
    }
}

/// Removes the copies nobody used for [`KEEP`].
fn tidy(now: SystemTime) {
    let all = std::mem::take(&mut *HANDED.lock().unwrap());
    let left: Vec<Copy> = all.into_iter().filter(|c| !done_with(c, now)).collect();
    HANDED.lock().unwrap().extend(left);
}

/// Looked after no longer: removed, or changed by the user, and then it's left until the next launch.
fn done_with(c: &Copy, now: SystemTime) -> bool {
    let read = |p: &PathBuf| p.metadata().and_then(|m| m.accessed()).ok();
    let last = c.files.iter().filter_map(|f| read(&f.0)).chain([c.since]).max().unwrap_or(c.since);
    if now.duration_since(last).unwrap_or_default() < KEEP {
        return false;
    }
    if look(&c.dir) != c.files {
        return true;
    }
    if c.files.iter().any(|f| in_use(&f.0)) {
        return false;
    }
    let _ = std::fs::remove_dir_all(&c.dir);
    true
}

/// An app has the file open. When it can't be told: yes.
#[cfg(target_os = "macos")]
fn in_use(p: &Path) -> bool {
    use std::os::unix::ffi::OsStrExt;
    unsafe extern "C" {
        fn proc_listpidspath(
            kind: u32,
            info: u32,
            path: *const libc::c_char,
            flags: u32,
            buffer: *mut libc::c_void,
            size: libc::c_int,
        ) -> libc::c_int;
    }
    const ALL_PIDS: u32 = 1;
    let Ok(path) = std::ffi::CString::new(p.as_os_str().as_bytes()) else { return true };
    let mut pids = [0 as libc::pid_t; 64];
    // SAFETY: a system call of libproc.h; the buffer is as big as it says.
    let n = unsafe {
        proc_listpidspath(ALL_PIDS, 0, path.as_ptr(), 0, pids.as_mut_ptr().cast(), size_of_val(&pids) as libc::c_int)
    };
    n != 0
}

#[cfg(target_os = "linux")]
fn in_use(p: &Path) -> bool {
    let Ok(p) = p.canonicalize() else { return true };
    let Ok(all) = std::fs::read_dir("/proc") else { return true };
    all.flatten()
        .filter_map(|e| std::fs::read_dir(e.path().join("fd")).ok()) // other users' can't be read
        .flat_map(|fds| fds.flatten())
        .any(|fd| std::fs::read_link(fd.path()).is_ok_and(|to| to == p))
}

#[cfg(windows)]
fn in_use(p: &Path) -> bool {
    use std::os::windows::fs::OpenOptionsExt;
    // Shared with nobody: refused while anyone has it.
    std::fs::OpenOptions::new().read(true).share_mode(0).open(p).is_err()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(what: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("nx-left-{what}-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }
    fn id() -> String {
        uuid::Uuid::new_v4().simple().to_string()
    }

    #[test]
    fn removes_only_our_own_unfinished_files() {
        let d = dir("made");
        let video = d.join(format!(".nxvideo-{}.part", id()));
        let zip = d.join(format!(".nxarchive-{}.tar.gz", id()));
        let half = d.join(format!(".my.trip.nxextract-{}", id()));
        std::fs::write(&video, "x").unwrap();
        std::fs::write(&zip, "x").unwrap();
        std::fs::create_dir_all(half.join("a/b")).unwrap();
        std::fs::write(half.join("a/b/c"), "x").unwrap();
        for p in [&video, &zip, &half] {
            assert!(clear(p) && !p.exists(), "{p:?}");
        }
        // Someone's file, whatever the list says.
        let theirs = [
            "trip.mp4".to_string(),
            ".nxvideo-notes.part".into(),
            format!("nxvideo-{}.part", id()),
            format!("a.nxvideo-{}.part", id()),
        ];
        for name in theirs {
            let p = d.join(name);
            std::fs::write(&p, "x").unwrap();
            assert!(clear(&p) && p.exists(), "{p:?}");
        }
        // The drive is away: remembered.
        assert!(!clear(&d.join("away").join(format!(".nxvideo-{}.part", id()))));
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn a_path_is_remembered_until_it_is_gone() {
        let d = dir("journal");
        let p = d.join(format!(".nxvideo-{}.part", id()));
        let known = || JOURNAL.lock().unwrap().paths.contains(&p);
        let m = making(&p);
        std::fs::write(&p, "x").unwrap();
        assert!(known());
        drop(m); // couldn't be removed: the next launch does it
        assert!(known());
        let m = making(&p);
        std::fs::remove_file(&p).unwrap();
        drop(m);
        assert!(!known());
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn the_list_outlives_the_app() {
        let d = dir("list");
        let file = d.join("making.json");
        assert!(remembered(&file).is_empty());
        let paths: Vec<PathBuf> = (0..REMEMBERED + 3).map(|n| d.join(format!("Kỳ nghỉ {n}"))).collect();
        Journal { file: Some(file.clone()), paths: paths.clone() }.save();
        assert_eq!(remembered(&file), paths[3..]);
        std::fs::write(&file, "{ broken").unwrap();
        assert!(remembered(&file).is_empty());
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn copies_go_a_day_after_their_last_use() {
        let copy = || {
            let d = dir("copy");
            std::fs::write(d.join("a.mov"), "movie").unwrap();
            Copy { files: look(&d), since: SystemTime::now(), dir: d }
        };
        let later = SystemTime::now() + KEEP + Duration::from_secs(60);
        let c = copy();
        assert!(!done_with(&c, SystemTime::now()) && c.dir.exists());

        let open = std::fs::File::open(c.dir.join("a.mov")).unwrap();
        assert!(!done_with(&c, later) && c.dir.exists(), "an app has it open");
        drop(open);
        assert!(done_with(&c, later) && !c.dir.exists());

        let c = copy();
        std::fs::write(c.dir.join("a.mov"), "edited movie").unwrap();
        assert!(done_with(&c, later) && c.dir.exists(), "changed by the user");
        std::fs::remove_dir_all(c.dir).unwrap();
    }
}
