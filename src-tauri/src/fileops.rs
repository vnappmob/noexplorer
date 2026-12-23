//! Rename, move and duplicate on this computer and on remotes.
//!
//! Local operations are plain renames on the same disk and never overwrite: a name that's taken is
//! an error, and duplicates get "name (2).ext" (one naming for duplicates, Keep both and downloads). Moving to another disk would mean deleting the
//! original, which the app never does (ADR-006), so it's refused. Remote operations run on the
//! server (`Remote::transfer_within`) as a background job of kind "move" or "dup".

use std::path::{Path, PathBuf};

use serde::Serialize;
use std::collections::HashMap;
use tauri::{AppHandle, State};

use crate::jobs::Job;
use crate::state::AppState;
use crate::util::{file_name, job_label};

/// Result of a local operation: what was done (for undo) and what failed.
#[derive(Serialize, Default)]
pub struct OpResult {
    /// `[from, to]` absolute paths.
    pub done: Vec<[String; 2]>,
    pub errors: Vec<String>,
    /// `move_local`: items that can't be renamed there (another disk, or a folder to merge into),
    /// left for a `copy_local` move job.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub copy: Vec<String>,
}

pub(crate) fn check_name(name: &str) -> Result<&str, String> {
    let n = name.trim();
    if n.is_empty() || n == "." || n == ".." || n.contains(['/', '\\']) {
        return Err("That name can't be used".into());
    }
    Ok(n)
}

/// Same-disk rename that refuses to replace anything.
pub(crate) fn rename_no_clobber(from: &Path, to: &Path) -> Result<(), String> {
    if to.exists() {
        return Err(format!("“{}” already exists", to.file_name().unwrap_or_default().to_string_lossy()));
    }
    if from.is_dir() && to.starts_with(from) {
        return Err("A folder can't go inside itself".into());
    }
    std::fs::rename(from, to).map_err(|e| match e.kind() {
        std::io::ErrorKind::CrossesDevices => "Moving to another disk isn't supported yet: copy it instead".into(),
        _ => e.to_string(),
    })
}

#[tauri::command]
pub fn rename_local(path: String, name: String) -> Result<String, String> {
    let from = PathBuf::from(&path);
    let to = from.with_file_name(check_name(&name)?);
    rename_no_clobber(&from, &to)?;
    Ok(to.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn move_local(paths: Vec<String>, dest: String, names: Option<HashMap<String, String>>) -> OpResult {
    let mut r = OpResult::default();
    for p in paths {
        let from = PathBuf::from(&p);
        let name = names.as_ref().and_then(|n| n.get(&p)).map(std::ffi::OsString::from);
        let to = Path::new(&dest).join(name.unwrap_or_else(|| from.file_name().unwrap_or_default().to_os_string()));
        // A folder the user chose to merge into: its files go one by one (copy job).
        if from.is_dir() && to.is_dir() && !to.starts_with(&from) {
            r.copy.push(p);
            continue;
        }
        match rename_no_clobber(&from, &to) {
            Ok(()) => r.done.push([p, to.to_string_lossy().into_owned()]),
            Err(_) if to.parent().is_some_and(|d| crosses_devices(&from, d)) => r.copy.push(p),
            Err(e) => r.errors.push(format!("{}: {e}", file_name(&p.replace('\\', "/")))),
        }
    }
    r
}

/// `a` and the folder `b` are on different disks (a rename between them fails).
fn crosses_devices(a: &Path, b: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        match (std::fs::symlink_metadata(a), std::fs::metadata(b)) {
            (Ok(x), Ok(y)) => x.dev() != y.dev(),
            _ => false,
        }
    }
    #[cfg(not(unix))]
    {
        let root = |p: &Path| p.components().next().map(|c| c.as_os_str().to_ascii_lowercase());
        root(a) != root(b)
    }
}

/// "name (2).ext", then "name (3).ext", … — the first free one next to `p` (design F0: the same
/// naming for duplicates, Keep both and downloads on every platform).
pub(crate) fn copy_name(p: &Path) -> PathBuf {
    let dir = p.is_dir();
    let stem = if dir { p.file_name() } else { p.file_stem() }.unwrap_or_default().to_string_lossy().into_owned();
    let ext = if dir { None } else { p.extension().map(|e| e.to_string_lossy().into_owned()) };
    (2..)
        .map(|i| {
            let base = format!("{stem} ({i})");
            p.with_file_name(match &ext {
                Some(e) => format!("{base}.{e}"),
                None => base,
            })
        })
        .find(|c| std::fs::symlink_metadata(c).is_err())
        .unwrap()
}

fn copy_tree(from: &Path, to: &Path) -> std::io::Result<()> {
    if from.is_dir() {
        std::fs::create_dir(to)?;
        for e in std::fs::read_dir(from)? {
            let e = e?;
            // Symlinks are skipped, like uploads do: never follow them into other places.
            if e.file_type()?.is_symlink() {
                continue;
            }
            copy_tree(&e.path(), &to.join(e.file_name()))?;
        }
        Ok(())
    } else {
        std::fs::copy(from, to).map(|_| ())
    }
}

/// Copies or moves local files and folders into `dest` as a background job (design F2): the
/// transfer ring shows it, and pause / cancel work. `names` gives an item a new name there (Keep
/// both); an existing folder of the same name is merged into; nothing is ever replaced (the UI
/// moves what the user chose to replace to the Trash first). A move on the same disk is a rename;
/// to another disk it copies, checks each file's size, then sends the originals to the Trash or
/// keeps them (`general.move_originals`). Cancel removes only the file being written (`.part`).
#[tauri::command]
pub async fn copy_local(
    app: AppHandle,
    state: State<'_, AppState>,
    paths: Vec<String>,
    dest: String,
    mv: bool,
    names: Option<HashMap<String, String>>,
) -> Result<String, String> {
    let names = names.unwrap_or_default();
    let keep = state.settings().general.move_originals == "keep";
    let label = job_label(paths.iter().map(|p| file_name(&p.replace('\\', "/"))).collect());
    let job = Job::new(&app, if mv { "lmove" } else { "lcopy" }, label, "", "", "");
    *job.local_dir.lock().unwrap() = Some(dest.clone());
    *job.src_dir.lock().unwrap() =
        paths.first().and_then(|p| Path::new(p).parent()).map(|d| d.to_string_lossy().into_owned());
    let id = job.id.clone();
    let j = job.clone();
    job.spawn(app, async move {
        let dest = PathBuf::from(dest);
        let mut plan = vec![];
        for p in &paths {
            let from = PathBuf::from(p);
            let base = names.get(p).cloned().unwrap_or_else(|| file_name(&p.replace('\\', "/")));
            let to = dest.join(&base);
            if from.is_dir() && dest.starts_with(&from) {
                j.fail(&base, "A folder can't go inside itself".into());
                continue;
            }
            if from == to {
                continue; // dropped where it already is
            }
            // Same disk: a move is a rename, done at once.
            if mv && std::fs::symlink_metadata(&to).is_err() {
                match std::fs::rename(&from, &to) {
                    Ok(()) => {
                        j.files_done.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                        j.files_total.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                        continue;
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::CrossesDevices => {}
                    Err(e) => {
                        j.fail(&base, e.to_string());
                        continue;
                    }
                }
            }
            plan.push((from, to, base));
        }
        // What to copy, file by file: (source, target, size).
        let files: Vec<(PathBuf, PathBuf, u64)> = {
            let plan = plan.clone();
            tokio::task::spawn_blocking(move || plan.iter().flat_map(|(f, t, _)| walk(f, t)).collect())
                .await
                .unwrap_or_default()
        };
        use std::sync::atomic::Ordering::Relaxed;
        j.files_total.fetch_add(files.len() as u64, Relaxed);
        j.bytes_total.store(files.iter().map(|f| f.2).sum(), Relaxed);
        let mut failed: Vec<PathBuf> = vec![];
        for (from, to, size) in files {
            if j.cancelled() {
                break;
            }
            match copy_file(&from, &to, size, &j).await {
                Ok(()) => {
                    j.files_done.fetch_add(1, Relaxed);
                }
                Err(e) if !j.cancelled() => {
                    j.fail(&file_name(&from.to_string_lossy().replace('\\', "/")), e);
                    failed.push(from);
                }
                Err(_) => {}
            }
        }
        // Moves to another disk: an original goes only once every file of it arrived whole.
        if mv && !keep && !j.cancelled() {
            for (from, _, base) in plan {
                if failed.iter().any(|f| f.starts_with(&from)) {
                    continue;
                }
                if let Err(e) = crate::trash::to_trash(&from) {
                    j.fail(&base, format!("copied, but the original stayed: {e}"));
                }
            }
        }
    });
    Ok(id)
}

/// The files under `from` (itself if a file) and where each goes under `to`. Folders that exist
/// are merged into; a file whose name is taken gets "name (2).ext". Symlinks are skipped.
fn walk(from: &Path, to: &Path) -> Vec<(PathBuf, PathBuf, u64)> {
    let Ok(md) = std::fs::symlink_metadata(from) else { return vec![] };
    if md.is_symlink() {
        return vec![];
    }
    if md.is_file() {
        let to = if std::fs::symlink_metadata(to).is_ok() { copy_name(to) } else { to.to_path_buf() };
        return vec![(from.to_path_buf(), to, md.len())];
    }
    let to = match std::fs::symlink_metadata(to) {
        Ok(m) if m.is_dir() => to.to_path_buf(),
        Ok(_) => copy_name(to),
        Err(_) => to.to_path_buf(),
    };
    if std::fs::create_dir_all(&to).is_err() {
        return vec![];
    }
    let mut out = vec![];
    if let Ok(rd) = std::fs::read_dir(from) {
        for e in rd.flatten() {
            out.extend(walk(&e.path(), &to.join(e.file_name())));
        }
    }
    out
}

/// Copies one file through `name.part`, counting bytes on the job (pause, speed limit), then
/// renames it into place without replacing anything and keeps its modification time.
async fn copy_file(from: &Path, to: &Path, size: u64, j: &Job) -> Result<(), String> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let part = crate::provider::part_path(to);
    let res = async {
        let mut r = tokio::fs::File::open(from).await.map_err(|e| e.to_string())?;
        let mut w = tokio::fs::File::create(&part).await.map_err(|e| e.to_string())?;
        let mut buf = vec![0u8; 1 << 20];
        let mut n_all = 0u64;
        loop {
            if j.cancelled() {
                return Err("Cancelled".to_string());
            }
            let n = r.read(&mut buf).await.map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            w.write_all(&buf[..n]).await.map_err(|e| e.to_string())?;
            j.flow(n as u64).await;
            n_all += n as u64;
        }
        w.flush().await.map_err(|e| e.to_string())?;
        if n_all != size {
            return Err(format!("size changed while copying ({n_all} of {size} bytes)"));
        }
        let w = w.into_std().await;
        if let Ok(t) = std::fs::metadata(from).and_then(|m| m.modified()) {
            let _ = w.set_modified(t);
        }
        drop(w);
        let to = if std::fs::symlink_metadata(to).is_ok() { copy_name(to) } else { to.to_path_buf() };
        std::fs::rename(&part, &to).map_err(|e| e.to_string())
    }
    .await;
    if res.is_err() {
        // Our own half-written copy, never the user's file (ADR-006).
        let _ = tokio::fs::remove_file(&part).await;
    }
    res
}

#[tauri::command]
pub async fn duplicate_local(paths: Vec<String>) -> OpResult {
    tauri::async_runtime::spawn_blocking(move || {
        let mut r = OpResult::default();
        for p in paths {
            let from = PathBuf::from(&p);
            let to = copy_name(&from);
            match copy_tree(&from, &to) {
                Ok(()) => r.done.push([p, to.to_string_lossy().into_owned()]),
                Err(e) => r.errors.push(format!("{}: {e}", file_name(&p.replace('\\', "/")))),
            }
        }
        r
    })
    .await
    .unwrap_or_default()
}

/// Remote rename / move (`copy` false) or duplicate (`copy` true): `pairs` are `[from, to]` keys in
/// one container (folders end with `/`). Runs as a background job; the UI refreshes on its end.
#[tauri::command]
pub async fn remote_move(
    app: AppHandle,
    state: State<'_, AppState>,
    account: Option<String>,
    bucket: String,
    pairs: Vec<[String; 2]>,
    copy: bool,
) -> Result<String, String> {
    let r = state.remote(account.as_deref())?;
    let first = pairs.first().ok_or("Nothing to do")?;
    // The folder the targets land in, so the views showing it refresh.
    let to = first[1].trim_end_matches('/');
    let prefix = to.rfind('/').map(|i| to[..=i].to_string()).unwrap_or_default();
    let label = job_label(pairs.iter().map(|p| file_name(&p[0])).collect());
    let job = Job::new(&app, if copy { "dup" } else { "move" }, label, r.account(), &bucket, &prefix);
    let id = job.id.clone();
    let j = job.clone();
    job.spawn(app, async move {
        for [from, to] in pairs {
            if j.cancelled() {
                break;
            }
            if let Err(e) = r.transfer_within(&bucket, &from, &to, copy, Some(&j)).await {
                j.fail(&file_name(&from), e);
            }
        }
    });
    Ok(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn walk_merges_folders_and_keeps_both_files() {
        let base = std::env::temp_dir().join(format!("nx-walk-{}", uuid::Uuid::new_v4()));
        let (src, dst) = (base.join("src/f"), base.join("dst/f"));
        std::fs::create_dir_all(src.join("sub")).unwrap();
        std::fs::create_dir_all(&dst).unwrap();
        std::fs::write(src.join("a.txt"), "1").unwrap();
        std::fs::write(src.join("sub/b.txt"), "22").unwrap();
        std::fs::write(dst.join("a.txt"), "old").unwrap();
        let mut w = walk(&src, &dst);
        w.sort();
        assert_eq!(w.len(), 2);
        assert_eq!(w[0].1, dst.join("a (2).txt"));
        assert_eq!(w[1].1, dst.join("sub/b.txt"));
        assert_eq!(std::fs::read_to_string(dst.join("a.txt")).unwrap(), "old");
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn local_rename_move_duplicate_never_overwrite() {
        let dir = std::env::temp_dir().join(format!("nx-fileops-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::write(dir.join("a.txt"), "a").unwrap();
        std::fs::write(dir.join("b.txt"), "b").unwrap();
        let p = |n: &str| dir.join(n).to_string_lossy().into_owned();

        assert!(rename_local(p("a.txt"), "b.txt".into()).is_err(), "never replaces");
        assert!(rename_local(p("a.txt"), "x/y".into()).is_err());
        assert_eq!(rename_local(p("a.txt"), "c.txt".into()).unwrap(), p("c.txt"));

        let d = tauri::async_runtime::block_on(duplicate_local(vec![p("c.txt"), p("c.txt")]));
        assert_eq!(d.done[0][1], p("c (2).txt"));
        assert_eq!(d.done[1][1], p("c (3).txt"));

        std::fs::write(dir.join("sub/b.txt"), "taken").unwrap();
        let m = move_local(vec![p("b.txt"), p("c.txt")], p("sub"), None);
        assert_eq!(m.done.len(), 1);
        assert_eq!(m.errors.len(), 1, "b.txt exists in sub");
        assert_eq!(std::fs::read_to_string(dir.join("sub/b.txt")).unwrap(), "taken");
        assert!(move_local(vec![p("sub")], p("sub"), None).errors.len() == 1, "not into itself");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
