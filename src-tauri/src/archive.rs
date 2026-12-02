//! Zip and unzip (experimental "archives", ADR-058): make a `.zip` or `.tar.gz` from files and
//! folders, and extract `.zip`, `.tar`, `.tar.gz`/`.tgz` and `.7z`.
//!
//! - Nothing is overwritten (ADR-006): a new archive gets a free name (`Archive (1).zip`), and an
//!   archive is extracted into a new folder. Both are written under a temporary name first and
//!   renamed when complete, so a cancelled job leaves no half file behind.
//! - Like Archive Utility, an archive holding a single top item extracts as that item; anything
//!   else goes into a folder named after the archive.
//! - Every entry name goes through `safe_rel` (path-traversal guard). Links, devices and
//!   password-protected entries are skipped or refused, never followed.
//! - Remote items are downloaded to a temp folder, processed there and the result uploaded next
//!   to them; the temp folder is removed afterwards.
//! - Work runs as a `Job` ("zip" / "unzip"): progress counts the bytes read, cancel stops between
//!   blocks of data.

use std::fs::File;
use std::io::{self, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::Ordering;

use tauri::{AppHandle, State};

use crate::jobs::Job;
use crate::provider::Remote;
use crate::state::AppState;
use crate::transfer::SKIP_NAMES;
use crate::util::{file_name, job_label, safe_rel};

/// Archive formats this module can extract, by name (lowercase). Mirrors `isArchive` in files.ts.
pub fn kind_of(name: &str) -> Option<&'static str> {
    let n = name.to_lowercase();
    [(".tar.gz", "tgz"), (".tgz", "tgz"), (".tar", "tar"), (".zip", "zip"), (".7z", "7z")]
        .into_iter()
        .find(|(ext, _)| n.ends_with(ext) && n.len() > ext.len())
        .map(|(_, k)| k)
}

/// `name` without its archive extension.
fn stem_of(name: &str) -> String {
    let n = name.to_lowercase();
    for ext in [".tar.gz", ".tgz", ".tar", ".zip", ".7z"] {
        if n.ends_with(ext) && n.len() > ext.len() {
            return name[..name.len() - ext.len()].to_string();
        }
    }
    name.to_string()
}

/// `base + ext`, or `base (n) + ext` when `taken` says so (".tar.gz" stays whole).
fn free_name(base: &str, ext: &str, taken: impl Fn(&str) -> bool) -> String {
    let first = format!("{base}{ext}");
    if !taken(&first) {
        return first;
    }
    (1..).map(|i| format!("{base} ({i}){ext}")).find(|n| !taken(n)).unwrap()
}

/// The archive's name for `names` (the items going in): "photo.jpg.zip" for one, else "Archive.zip".
fn archive_base(names: &[String]) -> String {
    match names {
        [one] => one.clone(),
        _ => "Archive".to_string(),
    }
}

fn ext_for(format: &str) -> Result<&'static str, String> {
    match format {
        "zip" => Ok(".zip"),
        "tgz" => Ok(".tar.gz"),
        _ => Err(format!("Unknown archive format: {format}")),
    }
}

/// Counts bytes read into the job's progress and stops when it's cancelled.
struct Counted<'a, R> {
    inner: R,
    job: &'a Job,
}

impl<R: Read> Read for Counted<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.job.cancelled() {
            return Err(io::Error::new(io::ErrorKind::Interrupted, "Cancelled"));
        }
        let n = self.inner.read(buf)?;
        self.job.bytes_done.fetch_add(n as u64, Ordering::Relaxed);
        Ok(n)
    }
}

/// Files and folders below `items` (all in one folder), as (path, name inside the archive, is
/// folder). Symlinks and junk (`.DS_Store`…) stay out, like uploads.
fn collect(items: &[PathBuf]) -> Vec<(PathBuf, String, bool)> {
    let mut out = vec![];
    for item in items {
        let Some(parent) = item.parent() else { continue };
        for e in walkdir::WalkDir::new(item).follow_links(false).sort_by_file_name().into_iter().flatten() {
            let ft = e.file_type();
            if ft.is_symlink() || SKIP_NAMES.contains(&e.file_name().to_string_lossy().as_ref()) {
                continue;
            }
            let Ok(rel) = e.path().strip_prefix(parent) else { continue };
            let name = rel.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/");
            if ft.is_dir() || ft.is_file() {
                out.push((e.path().to_path_buf(), name, ft.is_dir()));
            }
        }
    }
    out
}

/// Writes `items` into a new archive at `out` (blocking).
fn write_archive(items: &[PathBuf], out: &Path, format: &str, job: &Job) -> io::Result<()> {
    let entries = collect(items);
    let total: u64 = entries.iter().filter(|e| !e.2).filter_map(|e| e.0.metadata().ok()).map(|m| m.len()).sum();
    job.bytes_total.store(total, Ordering::Relaxed);
    job.files_total.store(entries.iter().filter(|e| !e.2).count() as u64, Ordering::Relaxed);
    let file = BufWriter::new(File::create(out)?);
    match format {
        "zip" => {
            let mut z = zip::ZipWriter::new(file);
            for (path, name, dir) in &entries {
                let meta = path.metadata()?;
                let mut opts = zip::write::SimpleFileOptions::default()
                    .compression_method(zip::CompressionMethod::Deflated)
                    .large_file(meta.len() >= u32::MAX as u64);
                if let Some(t) = meta.modified().ok().and_then(zip_time) {
                    opts = opts.last_modified_time(t);
                }
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    opts = opts.unix_permissions(meta.permissions().mode() & 0o777);
                }
                if *dir {
                    z.add_directory(format!("{name}/"), opts)?;
                } else {
                    z.start_file(name.as_str(), opts)?;
                    io::copy(&mut Counted { inner: File::open(path)?, job }, &mut z)?;
                    job.files_done.fetch_add(1, Ordering::Relaxed);
                }
            }
            z.finish()?.flush()
        }
        _ => {
            let gz = flate2::write::GzEncoder::new(file, flate2::Compression::default());
            let mut t = tar::Builder::new(gz);
            t.follow_symlinks(false);
            for (path, name, dir) in &entries {
                if *dir {
                    t.append_dir(name, path)?;
                } else {
                    let meta = path.metadata()?;
                    let mut header = tar::Header::new_gnu();
                    header.set_metadata(&meta);
                    t.append_data(&mut header, name, Counted { inner: File::open(path)?, job })?;
                    job.files_done.fetch_add(1, Ordering::Relaxed);
                }
            }
            t.into_inner()?.finish()?.flush()
        }
    }
}

fn zip_time(t: std::time::SystemTime) -> Option<zip::DateTime> {
    use chrono::{Datelike, Timelike};
    let t: chrono::DateTime<chrono::Local> = t.into();
    zip::DateTime::from_date_and_time(
        t.year().try_into().ok()?,
        t.month() as u8,
        t.day() as u8,
        t.hour() as u8,
        t.minute() as u8,
        t.second() as u8,
    )
    .ok()
}

/// An entry name from an archive, as a safe relative path ("" or ".." only: None).
fn entry_path(name: &str) -> Option<PathBuf> {
    let p = safe_rel(&name.replace('\\', "/"));
    (p.components().next().is_some()).then_some(p)
}

fn create_file(dest: &Path, rel: &Path) -> io::Result<File> {
    let path = dest.join(rel);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    // A name twice in one archive keeps the first: never overwrite.
    File::options().write(true).create_new(true).open(path)
}

/// Extracts `archive` (of `kind`) into the empty folder `dest` (blocking).
fn read_archive(archive: &Path, kind: &str, dest: &Path, job: &Job) -> io::Result<()> {
    let size = archive.metadata()?.len();
    job.bytes_total.store(size, Ordering::Relaxed);
    let skip = |e: &io::Error| e.kind() == io::ErrorKind::AlreadyExists;
    match kind {
        "zip" => {
            let mut z = zip::ZipArchive::new(File::open(archive)?).map_err(io::Error::other)?;
            job.files_total.store(z.len() as u64, Ordering::Relaxed);
            for i in 0..z.len() {
                if job.cancelled() {
                    return Err(io::Error::new(io::ErrorKind::Interrupted, "Cancelled"));
                }
                let mut f = match z.by_index(i) {
                    Ok(f) => f,
                    Err(zip::result::ZipError::UnsupportedArchive(m)) if m.contains("assword") => {
                        return Err(io::Error::other("Password-protected archives can't be extracted yet"));
                    }
                    Err(e) => return Err(io::Error::other(e)),
                };
                job.bytes_done.fetch_add(f.compressed_size(), Ordering::Relaxed);
                let Some(rel) = entry_path(f.name()) else { continue };
                if f.is_dir() {
                    std::fs::create_dir_all(dest.join(&rel))?;
                    continue;
                }
                if f.is_symlink() {
                    continue;
                }
                match create_file(dest, &rel) {
                    Ok(mut out) => {
                        io::copy(&mut f, &mut out)?;
                        #[cfg(unix)]
                        if let Some(mode) = f.unix_mode() {
                            use std::os::unix::fs::PermissionsExt;
                            let _ = out.set_permissions(std::fs::Permissions::from_mode(mode & 0o755 | 0o600));
                        }
                    }
                    Err(e) if skip(&e) => {}
                    Err(e) => return Err(e),
                }
                job.files_done.fetch_add(1, Ordering::Relaxed);
            }
            Ok(())
        }
        "tar" | "tgz" => {
            let input = Counted { inner: io::BufReader::new(File::open(archive)?), job };
            let reader: Box<dyn Read> =
                if kind == "tgz" { Box::new(flate2::read::MultiGzDecoder::new(input)) } else { Box::new(input) };
            let mut t = tar::Archive::new(reader);
            for entry in t.entries()? {
                let mut entry = entry?;
                let name = entry.path()?.to_string_lossy().to_string();
                let Some(rel) = entry_path(&name) else { continue };
                match entry.header().entry_type() {
                    tar::EntryType::Directory => std::fs::create_dir_all(dest.join(&rel))?,
                    tar::EntryType::Regular | tar::EntryType::Continuous => {
                        match create_file(dest, &rel) {
                            Ok(mut out) => {
                                io::copy(&mut entry, &mut out)?;
                                #[cfg(unix)]
                                if let Ok(mode) = entry.header().mode() {
                                    use std::os::unix::fs::PermissionsExt;
                                    let _ = out.set_permissions(std::fs::Permissions::from_mode(mode & 0o755 | 0o600));
                                }
                            }
                            Err(e) if skip(&e) => {}
                            Err(e) => return Err(e),
                        }
                        job.files_done.fetch_add(1, Ordering::Relaxed);
                    }
                    _ => {} // links, devices, fifos: never created
                }
            }
            Ok(())
        }
        "7z" => {
            let input = Counted { inner: File::open(archive)?, job };
            let mut r = sevenz_rust2::ArchiveReader::new(Seekable(input), sevenz_rust2::Password::empty())
                .map_err(seven_err)?;
            job.files_total
                .store(r.archive().files.iter().filter(|f| !f.is_directory).count() as u64, Ordering::Relaxed);
            let mut failed = None;
            r.for_each_entries(|e, data| {
                let Some(rel) = entry_path(e.name()) else { return Ok(true) };
                let res = if e.is_directory() {
                    std::fs::create_dir_all(dest.join(&rel))
                } else if e.is_anti_item {
                    Ok(())
                } else {
                    match create_file(dest, &rel) {
                        Ok(mut out) => io::copy(data, &mut out).map(|_| ()),
                        Err(e) if skip(&e) => Ok(()),
                        Err(e) => Err(e),
                    }
                };
                job.files_done.fetch_add(1, Ordering::Relaxed);
                match res {
                    Ok(()) => Ok(true),
                    Err(e) => {
                        failed = Some(e);
                        Err(sevenz_rust2::Error::Other("stopped".into()))
                    }
                }
            })
            .map_err(|e| failed.take().unwrap_or_else(|| seven_err(e)))
        }
        _ => Err(io::Error::other("Not an archive NoExplorer can extract")),
    }
}

fn seven_err(e: sevenz_rust2::Error) -> io::Error {
    let msg = e.to_string();
    if msg.to_lowercase().contains("password") {
        io::Error::other("Password-protected archives can't be extracted yet")
    } else {
        io::Error::other(msg)
    }
}

/// `Counted` over a seekable file, for readers that need `Seek` (7z).
struct Seekable<'a>(Counted<'a, File>);

impl Read for Seekable<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.0.read(buf)
    }
}

impl io::Seek for Seekable<'_> {
    fn seek(&mut self, pos: io::SeekFrom) -> io::Result<u64> {
        self.0.inner.seek(pos)
    }
}

/// Extracts `archive` next to itself. Returns the new file or folder.
fn extract_beside(archive: &Path, job: &Job) -> io::Result<PathBuf> {
    let name = archive.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let kind = kind_of(&name).ok_or_else(|| io::Error::other("Not an archive NoExplorer can extract"))?;
    let parent = archive.parent().ok_or_else(|| io::Error::other("No parent folder"))?;
    let tmp = parent.join(format!(".{}.nxextract-{}", stem_of(&name), uuid::Uuid::new_v4().simple()));
    std::fs::create_dir(&tmp)?;
    let r = read_archive(archive, kind, &tmp, job).and_then(|()| settle(&tmp, parent, &stem_of(&name)));
    if r.is_err() {
        let _ = std::fs::remove_dir_all(&tmp); // our own temp folder: nothing of the user's is in it
    }
    r
}

/// Moves what was extracted into `tmp` to its final place in `parent`: a single top item as
/// itself, otherwise the whole folder as `stem`. Free names only.
fn settle(tmp: &Path, parent: &Path, stem: &str) -> io::Result<PathBuf> {
    let top: Vec<_> = std::fs::read_dir(tmp)?.flatten().collect();
    if let [one] = top.as_slice() {
        let name = one.file_name().to_string_lossy().to_string();
        let to = crate::util::unique_path(parent.join(&name));
        std::fs::rename(one.path(), &to)?;
        std::fs::remove_dir(tmp)?;
        return Ok(to);
    }
    let to = crate::util::unique_path(parent.join(stem));
    std::fs::rename(tmp, &to)?;
    Ok(to)
}

/// Makes the archive for local `items` in their folder. Returns its path.
fn compress_beside(items: &[PathBuf], format: &str, job: &Job) -> io::Result<PathBuf> {
    let parent = items.first().and_then(|p| p.parent()).ok_or_else(|| io::Error::other("Nothing to compress"))?;
    let names: Vec<String> = items.iter().filter_map(|p| p.file_name()).map(|n| n.to_string_lossy().into()).collect();
    let ext = ext_for(format).map_err(io::Error::other)?;
    let tmp = parent.join(format!(".nxarchive-{}{ext}", uuid::Uuid::new_v4().simple()));
    let r = write_archive(items, &tmp, format, job).and_then(|()| {
        let to = parent.join(free_name(&archive_base(&names), ext, |n| parent.join(n).exists()));
        std::fs::rename(&tmp, &to).map(|()| to)
    });
    if r.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    r
}

/// Runs blocking archive work for `job` and records a failure on it.
async fn blocking<T: Send + 'static>(
    job: &Arc<Job>,
    what: &str,
    f: impl FnOnce(&Job) -> io::Result<T> + Send + 'static,
) -> Option<T> {
    let j = job.clone();
    match tokio::task::spawn_blocking(move || f(&j)).await {
        Ok(Ok(v)) => Some(v),
        Ok(Err(e)) if job.cancelled() || e.kind() == io::ErrorKind::Interrupted => None,
        Ok(Err(e)) => {
            job.fail(what, e.to_string());
            None
        }
        Err(e) => {
            job.fail(what, e.to_string());
            None
        }
    }
}

/// Compresses local files/folders (all in one folder) into a new `.zip` / `.tar.gz` beside them.
#[tauri::command]
pub async fn compress_local(app: AppHandle, paths: Vec<String>, format: String) -> Result<String, String> {
    ext_for(&format)?;
    let items: Vec<PathBuf> = paths.iter().map(PathBuf::from).collect();
    let dir = items.first().and_then(|p| p.parent()).ok_or("Nothing to compress")?.to_string_lossy().to_string();
    let job = Job::new(&app, "zip", job_label(paths.iter().map(|p| file_name(p)).collect()), "", "", "");
    *job.local_dir.lock().unwrap() = Some(dir.clone());
    *job.dest.lock().unwrap() = Some(dir);
    let id = job.id.clone();
    let j = job.clone();
    job.spawn(app, async move {
        blocking(&j, "Compress", move |j| compress_beside(&items, &format, j)).await;
    });
    Ok(id)
}

/// Extracts a local archive beside itself.
#[tauri::command]
pub async fn extract_local(app: AppHandle, path: String) -> Result<String, String> {
    kind_of(&file_name(&path)).ok_or("Not an archive NoExplorer can extract")?;
    let p = PathBuf::from(&path);
    let dir = p.parent().ok_or("No parent folder")?.to_string_lossy().to_string();
    let job = Job::new(&app, "unzip", file_name(&path), "", "", "");
    *job.local_dir.lock().unwrap() = Some(dir.clone());
    *job.dest.lock().unwrap() = Some(dir);
    let id = job.id.clone();
    let j = job.clone();
    job.spawn(app, async move {
        blocking(&j, "Extract", move |j| extract_beside(&p, j)).await;
    });
    Ok(id)
}

/// Names already used in remote folder `prefix`.
async fn taken_names(remote: &Remote, bucket: &str, prefix: &str) -> Result<Vec<String>, String> {
    Ok(remote.list(bucket, prefix).await?.into_iter().map(|e| e.name).collect())
}

/// Downloads `keys` (files and folders ending in `/`, all in `prefix`) into `into`, keeping the
/// structure below `prefix`. Returns the local top items.
async fn fetch(
    remote: &Remote,
    bucket: &str,
    prefix: &str,
    keys: &[String],
    into: &Path,
    job: &Job,
) -> Result<Vec<PathBuf>, String> {
    let mut files = vec![];
    let mut tops = vec![];
    for k in keys {
        let rel = k.strip_prefix(prefix).unwrap_or(k).trim_end_matches('/');
        tops.push(into.join(safe_rel(rel)));
        if k.ends_with('/') {
            std::fs::create_dir_all(into.join(safe_rel(rel))).map_err(|e| e.to_string())?;
            for e in remote.list_files(bucket, k).await? {
                files.push((e.key, e.size));
            }
        } else {
            let size = remote.list(bucket, prefix).await?.into_iter().find(|e| &e.key == k).map_or(0, |e| e.size);
            files.push((k.clone(), size));
        }
    }
    job.bytes_total.store(files.iter().map(|f| f.1).sum(), Ordering::Relaxed);
    job.files_total.store(files.len() as u64, Ordering::Relaxed);
    for (key, _) in files {
        if job.cancelled() {
            return Err("Cancelled".into());
        }
        let rel = key.strip_prefix(prefix).unwrap_or(&key);
        remote.download_file(bucket, &key, &into.join(safe_rel(rel)), job).await?;
        job.files_done.fetch_add(1, Ordering::Relaxed);
    }
    Ok(tops)
}

/// Uploads local `path` (a file or a folder) to `prefix` + `name` (+ the structure below it).
async fn put(remote: &Remote, bucket: &str, prefix: &str, path: &Path, name: &str, job: &Job) -> Result<(), String> {
    let files: Vec<(PathBuf, String, u64)> = if path.is_dir() {
        walkdir::WalkDir::new(path)
            .follow_links(false)
            .into_iter()
            .flatten()
            .filter(|e| e.file_type().is_file())
            .filter_map(|e| {
                let rel = e.path().strip_prefix(path).ok()?;
                let rel = rel.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/");
                Some((e.path().to_path_buf(), format!("{prefix}{name}/{rel}"), e.metadata().ok()?.len()))
            })
            .collect()
    } else {
        vec![(path.to_path_buf(), format!("{prefix}{name}"), path.metadata().map_err(|e| e.to_string())?.len())]
    };
    job.bytes_done.store(0, Ordering::Relaxed);
    job.bytes_total.store(files.iter().map(|f| f.2).sum(), Ordering::Relaxed);
    job.files_done.store(0, Ordering::Relaxed);
    job.files_total.store(files.len() as u64, Ordering::Relaxed);
    for (p, key, size) in files {
        if job.cancelled() {
            return Err("Cancelled".into());
        }
        remote.upload_file(bucket, &key, &p, size, job).await?;
        job.files_done.fetch_add(1, Ordering::Relaxed);
    }
    Ok(())
}

/// A fresh temp folder for one remote archive job.
fn scratch() -> Result<PathBuf, String> {
    let d = crate::transfer::temp_root().join(format!("archive-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    Ok(d)
}

/// Compresses remote files/folders in `prefix` into an archive uploaded to the same folder.
#[tauri::command]
pub async fn compress_remote(
    app: AppHandle,
    state: State<'_, AppState>,
    account: Option<String>,
    bucket: String,
    prefix: String,
    keys: Vec<String>,
    format: String,
) -> Result<String, String> {
    let ext = ext_for(&format)?;
    let remote = state.remote(account.as_deref())?;
    let names: Vec<String> = keys.iter().map(|k| file_name(k.trim_end_matches('/'))).collect();
    let job = Job::new(&app, "zip", job_label(names.clone()), remote.account(), &bucket, &prefix);
    let id = job.id.clone();
    let j = job.clone();
    job.spawn(app, async move {
        let tmp = match scratch() {
            Ok(t) => t,
            Err(e) => return j.fail("Compress", e),
        };
        let r = async {
            let src = tmp.join("in");
            let tops = fetch(&remote, &bucket, &prefix, &keys, &src, &j).await?;
            j.bytes_done.store(0, Ordering::Relaxed);
            let out = tmp.join(format!("out{ext}"));
            let fmt = format.clone();
            let o = out.clone();
            blocking(&j, "Compress", move |j| write_archive(&tops, &o, &fmt, j)).await.ok_or("")?;
            let taken = taken_names(&remote, &bucket, &prefix).await?;
            let name = free_name(&archive_base(&names), ext, |n| taken.iter().any(|t| t == n));
            put(&remote, &bucket, &prefix, &out, &name, &j).await
        }
        .await;
        if let Err(e) = r
            && !e.is_empty()
            && !j.cancelled()
        {
            j.fail("Compress", e);
        }
        let _ = tokio::fs::remove_dir_all(&tmp).await;
    });
    Ok(id)
}

/// Extracts a remote archive into its folder (a single top item as itself, else a new folder).
#[tauri::command]
pub async fn extract_remote(
    app: AppHandle,
    state: State<'_, AppState>,
    account: Option<String>,
    bucket: String,
    key: String,
) -> Result<String, String> {
    let name = file_name(&key);
    kind_of(&name).ok_or("Not an archive NoExplorer can extract")?;
    let prefix = key[..key.len() - name.len()].to_string();
    let remote = state.remote(account.as_deref())?;
    let job = Job::new(&app, "unzip", name.clone(), remote.account(), &bucket, &prefix);
    let id = job.id.clone();
    let j = job.clone();
    job.spawn(app, async move {
        let tmp = match scratch() {
            Ok(t) => t,
            Err(e) => return j.fail("Extract", e),
        };
        let r = async {
            let local = fetch(&remote, &bucket, &prefix, std::slice::from_ref(&key), &tmp, &j).await?.remove(0);
            j.bytes_done.store(0, Ordering::Relaxed);
            let out = blocking(&j, "Extract", move |j| extract_beside(&local, j)).await.ok_or("")?;
            let base = out.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            let taken = taken_names(&remote, &bucket, &prefix).await?;
            let (stem, ext) = match base.rfind('.').filter(|_| out.is_file()) {
                Some(i) if i > 0 => (base[..i].to_string(), base[i..].to_string()),
                _ => (base.clone(), String::new()),
            };
            let free = free_name(&stem, &ext, |n| taken.iter().any(|t| t == n));
            put(&remote, &bucket, &prefix, &out, &free, &j).await
        }
        .await;
        if let Err(e) = r
            && !e.is_empty()
            && !j.cancelled()
        {
            j.fail("Extract", e);
        }
        let _ = tokio::fs::remove_dir_all(&tmp).await;
    });
    Ok(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmpdir() -> PathBuf {
        let d = std::env::temp_dir().join(format!("nx-archive-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn names() {
        assert_eq!(kind_of("a.TAR.GZ"), Some("tgz"));
        assert_eq!(kind_of("a.zip"), Some("zip"));
        assert_eq!(kind_of(".zip"), None);
        assert_eq!(stem_of("Photos.tar.gz"), "Photos");
        assert_eq!(free_name("A", ".tar.gz", |n| n == "A.tar.gz"), "A (1).tar.gz");
        assert_eq!(archive_base(&["a.txt".into()]), "a.txt");
        assert_eq!(entry_path("../../etc/passwd"), Some(PathBuf::from("etc/passwd")));
        assert_eq!(entry_path("..\\x"), Some(PathBuf::from("x")));
        assert_eq!(entry_path(".."), None);
    }

    /// zip and tar.gz round trips: a folder and a file go in, the same bytes come out beside the
    /// archive, and nothing existing is overwritten.
    #[test]
    fn round_trips_never_overwrite() {
        for format in ["zip", "tgz"] {
            let d = tmpdir();
            std::fs::create_dir_all(d.join("docs/sub")).unwrap();
            std::fs::write(d.join("docs/a.txt"), b"hello").unwrap();
            std::fs::write(d.join("docs/sub/b.bin"), vec![7u8; 300_000]).unwrap();
            std::fs::write(d.join("docs/.DS_Store"), b"junk").unwrap();
            std::fs::write(d.join("note.md"), b"# note").unwrap();
            let job = Job::untracked("zip", "t".into(), "", "", "");
            let out = compress_beside(&[d.join("docs"), d.join("note.md")], format, &job).unwrap();
            assert_eq!(out.file_name().unwrap().to_string_lossy(), format!("Archive{}", ext_for(format).unwrap()));
            assert_eq!(job.bytes_done.load(Ordering::Relaxed), 5 + 300_000 + 6);
            // A second one doesn't replace the first.
            let again = compress_beside(&[d.join("note.md")], format, &job).unwrap();
            assert!(again.file_name().unwrap().to_string_lossy().starts_with("note.md"));
            // Extract: several top items → a folder named after the archive.
            let x = extract_beside(&out, &Job::untracked("unzip", "t".into(), "", "", "")).unwrap();
            assert_eq!(x, d.join("Archive"));
            assert_eq!(std::fs::read(x.join("docs/a.txt")).unwrap(), b"hello");
            assert_eq!(std::fs::read(x.join("docs/sub/b.bin")).unwrap().len(), 300_000);
            assert!(!x.join("docs/.DS_Store").exists());
            // One top item → that item, beside the existing one with a free name.
            let y = extract_beside(&again, &Job::untracked("unzip", "t".into(), "", "", "")).unwrap();
            assert_eq!(y, d.join("note (1).md"));
            assert_eq!(std::fs::read(d.join("note.md")).unwrap(), b"# note");
            assert!(!std::fs::read_dir(&d).unwrap().flatten().any(|e| e.file_name().to_string_lossy().contains(".nx")));
            std::fs::remove_dir_all(d).unwrap();
        }
    }

    /// Entry names that climb out of the folder stay inside it.
    #[test]
    fn zip_slip_stays_inside() {
        let d = tmpdir();
        let evil = d.join("evil.zip");
        let mut z = zip::ZipWriter::new(File::create(&evil).unwrap());
        let o = zip::write::SimpleFileOptions::default();
        z.start_file("../../outside.txt", o).unwrap();
        z.write_all(b"x").unwrap();
        z.start_file("/abs.txt", o).unwrap();
        z.write_all(b"y").unwrap();
        z.finish().unwrap();
        let x = extract_beside(&evil, &Job::untracked("unzip", "t".into(), "", "", "")).unwrap();
        assert_eq!(x, d.join("evil"));
        assert!(x.join("outside.txt").exists() && x.join("abs.txt").exists());
        assert!(!d.parent().unwrap().join("outside.txt").exists());
        std::fs::remove_dir_all(d).unwrap();
    }

    /// A 7z with a folder and a file, extracted to the same bytes.
    #[test]
    fn extracts_7z() {
        let d = tmpdir();
        std::fs::create_dir_all(d.join("src/in")).unwrap();
        std::fs::write(d.join("src/in/x.txt"), b"seven").unwrap();
        std::fs::write(d.join("src/y.txt"), vec![1u8; 100_000]).unwrap();
        sevenz_rust2::compress_to_path(d.join("src"), d.join("t.7z")).unwrap();
        let x = extract_beside(&d.join("t.7z"), &Job::untracked("unzip", "t".into(), "", "", "")).unwrap();
        assert_eq!(x, d.join("t"));
        assert_eq!(std::fs::read(x.join("in/x.txt")).unwrap(), b"seven");
        assert_eq!(std::fs::read(x.join("y.txt")).unwrap().len(), 100_000);
        std::fs::remove_dir_all(d).unwrap();
    }

    /// Remote zip and unzip through a temp folder, against a WebDAV server: the same variables as
    /// `sync_roundtrip`; `cargo test archive_remote_roundtrip -- --ignored`.
    #[tokio::test]
    #[ignore]
    async fn archive_remote_roundtrip() {
        use crate::config::{Profile, ProviderKind};
        let env = |k: &str| std::env::var(k).unwrap();
        let p = Profile {
            id: "dav".into(),
            kind: ProviderKind::Webdav,
            endpoint: env("NOEXPLORER_TEST_DAV_URL"),
            access_key: env("NOEXPLORER_TEST_DAV_USER"),
            secret_key: env("NOEXPLORER_TEST_DAV_PASS"),
            ..Default::default()
        };
        let remote = Remote::new(&p);
        let prefix = format!("arch-{}/", uuid::Uuid::new_v4().simple());
        let job = Job::untracked("zip", "t".into(), "", "", "");
        let d = tmpdir();
        std::fs::create_dir_all(d.join("docs/sub")).unwrap();
        std::fs::write(d.join("docs/a.txt"), b"hello").unwrap();
        std::fs::write(d.join("docs/sub/b.txt"), b"world").unwrap();
        put(&remote, "Files", &prefix, &d.join("docs"), "docs", &job).await.unwrap();
        // Compress the remote folder the way compress_remote does.
        let tmp = d.join("t1");
        let tops = fetch(&remote, "Files", &prefix, &[format!("{prefix}docs/")], &tmp.join("in"), &job).await.unwrap();
        write_archive(&tops, &tmp.join("out.zip"), "zip", &job).unwrap();
        let taken = taken_names(&remote, "Files", &prefix).await.unwrap();
        let name = free_name("docs", ".zip", |n| taken.iter().any(|t| t == n));
        put(&remote, "Files", &prefix, &tmp.join("out.zip"), &name, &job).await.unwrap();
        // Extract it again, the way extract_remote does: one top item → "docs (1)".
        let tmp2 = d.join("t2");
        let got = fetch(&remote, "Files", &prefix, &[format!("{prefix}docs.zip")], &tmp2, &job).await.unwrap();
        let out = extract_beside(&got[0], &job).unwrap();
        let taken = taken_names(&remote, "Files", &prefix).await.unwrap();
        let free = free_name("docs", "", |n| taken.iter().any(|t| t == n));
        assert_eq!(free, "docs (1)");
        put(&remote, "Files", &prefix, &out, &free, &job).await.unwrap();
        let keys: Vec<String> = remote.list_files("Files", &prefix).await.unwrap().into_iter().map(|e| e.key).collect();
        assert!(keys.contains(&format!("{prefix}docs (1)/sub/b.txt")), "{keys:?}");
        assert!(keys.contains(&format!("{prefix}docs.zip")));
        remote.delete("Files", keys, None).await.unwrap();
        std::fs::remove_dir_all(d).unwrap();
    }
}
