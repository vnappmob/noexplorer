//! Zip and unzip (ADR-058): make a `.zip` or `.tar.gz` from files and
//! folders, and extract what `KINDS` lists: `.zip` and files that are one (`.jar`, `.apk`, `.cbz`…), `.tar`
//! plain or compressed (unpack.rs), one compressed file (`access.log.gz`), `.7z` and `.rar` (rar.rs,
//! ADR-086: reading only, with sets of parts).
//!
//! - Nothing is overwritten (ADR-006): a new archive gets a free name (`Archive (1).zip`), and an
//!   archive is extracted into a new folder. Both are written under a temporary name first and
//!   renamed when complete, so a cancelled job leaves no half file behind.
//! - Like Archive Utility, an archive holding a single top item extracts as that item; anything
//!   else goes into a folder named after the archive.
//! - Every entry name goes through `safe_rel` (path-traversal guard). Links and devices
//!   are skipped, never followed; locked archives ask for their password (passwords.rs).
//! - Remote items are downloaded to a temp folder, processed there and the result uploaded next
//!   to them; the temp folder is removed afterwards.
//! - Work runs as a `Job` ("zip" / "unzip"): progress counts the bytes read, cancel stops between
//!   blocks of data.

use std::fs::File;
use std::io::{self, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::Ordering;

use tauri::{AppHandle, State, WebviewWindow};

use crate::jobs::Job;
use crate::passwords::{self, Ask, Fail, cancelled, fresh, unlock};
use crate::provider::Remote;
use crate::rar;
use crate::state::AppState;
use crate::transfer::SKIP_NAMES;
use crate::unpack;
use crate::util::{file_name, job_label, safe_rel};

/// Archives this module can extract, by the end of their name; a longer ending comes before the one it ends
/// with. Mirrors `isArchive` in archives.ts.
const KINDS: [(&str, &str); 23] = [
    (".tar.gz", "tgz"),
    (".tar.xz", "txz"),
    (".tar.bz2", "tbz"),
    (".tar.zst", "tzst"),
    (".tgz", "tgz"),
    (".txz", "txz"),
    (".tbz2", "tbz"),
    (".tbz", "tbz"),
    (".tzst", "tzst"),
    (".tar", "tar"),
    (".gz", "gz"),
    (".xz", "xz"),
    (".bz2", "bz2"),
    (".zst", "zst"),
    (".zip", "zip"),
    (".jar", "zip"),
    (".apk", "zip"),
    (".ipa", "zip"),
    (".cbz", "zip"),
    (".7z", "7z"),
    (".cb7", "7z"),
    (".rar", "rar"),
    (".cbr", "rar"),
];

fn ending(name: &str) -> Option<&'static (&'static str, &'static str)> {
    let n = name.to_lowercase();
    KINDS.iter().find(|(ext, _)| n.ends_with(ext) && n.len() > ext.len())
}

pub fn kind_of(name: &str) -> Option<&'static str> {
    ending(name).map(|(_, kind)| *kind)
}

/// One compressed file, not an archive of several: what's inside has no name but the archive's own.
pub fn single(kind: &str) -> bool {
    matches!(kind, "gz" | "xz" | "bz2" | "zst")
}

/// `name` without its archive extension ("Trip.part01.rar" is one of the parts of "Trip").
pub fn stem_of(name: &str) -> String {
    let n = name.to_lowercase();
    if let Some(base) = n.strip_suffix(".rar") {
        let digits = base.len() - base.trim_end_matches(|c: char| c.is_ascii_digit()).len();
        let part = &base[..base.len() - digits];
        let end = if digits > 0 && part.len() > 5 && part.ends_with(".part") { part.len() - 5 } else { base.len() };
        // Lowercasing can change a name's length: cut from the end, which is ASCII.
        let cut = name.len() - (n.len() - end);
        return if end > 0 { name[..cut].to_string() } else { name.to_string() };
    }
    // Cut from the end, which is ASCII (as above).
    ending(name).map_or(name, |(ext, _)| &name[..name.len() - ext.len()]).to_string()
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
pub(crate) fn entry_path(name: &str) -> Option<PathBuf> {
    let p = safe_rel(&name.replace('\\', "/"));
    (p.components().next().is_some()).then_some(p)
}

pub(crate) fn create_file(dest: &Path, rel: &Path) -> io::Result<File> {
    let path = dest.join(rel);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    // A name twice in one archive keeps the first: never overwrite.
    File::options().write(true).create_new(true).open(path)
}

/// Why copying one entry stopped. What can't be read may be a wrong password; what can't be written isn't.
enum Pour {
    Read(io::Error),
    Write(io::Error),
}

impl Pour {
    /// As a try's end: `locked` entries leave a doubt about the password.
    fn fail(self, locked: bool) -> Fail {
        match self {
            Pour::Read(_) if locked => Fail::Doubt,
            Pour::Read(e) | Pour::Write(e) => Fail::Other(e),
        }
    }
}

/// `io::copy` that stops when the job does, and says which side failed.
fn pour(from: &mut dyn Read, to: &mut dyn Write, job: &Job) -> Result<(), Pour> {
    let mut buf = vec![0; 64 * 1024];
    loop {
        if job.cancelled() {
            return Err(Pour::Write(cancelled()));
        }
        match from.read(&mut buf) {
            Ok(0) => return Ok(()),
            Ok(n) => to.write_all(&buf[..n]).map_err(Pour::Write)?,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return Err(Pour::Read(e)),
        }
    }
}

fn zip_fail(e: zip::result::ZipError) -> Fail {
    use zip::result::ZipError;
    match e {
        ZipError::UnsupportedArchive(ZipError::PASSWORD_REQUIRED) => Fail::Locked,
        ZipError::InvalidPassword => Fail::Wrong,
        e => Fail::Other(io::Error::other(e)),
    }
}

/// One try at a zip with one password.
fn read_zip(archive: &Path, dest: &Path, job: &Job, password: Option<&str>) -> Result<(), Fail> {
    let mut z = zip::ZipArchive::new(File::open(archive)?).map_err(zip_fail)?;
    // Entries are locked one by one: ask before work is spent on the ones that aren't.
    let locked: Vec<bool> =
        (0..z.len()).map(|i| matches!(z.by_index(i).map_err(zip_fail), Err(Fail::Locked))).collect();
    if password.is_none() && locked.contains(&true) {
        return Err(Fail::Locked);
    }
    fresh(dest)?;
    job.bytes_done.store(0, Ordering::Relaxed);
    job.files_done.store(0, Ordering::Relaxed);
    job.files_total.store(z.len() as u64, Ordering::Relaxed);
    for (i, &locked) in locked.iter().enumerate() {
        if job.cancelled() {
            return Err(cancelled().into());
        }
        let mut f = match password.filter(|_| locked) {
            Some(p) => z.by_index_decrypt(i, p.as_bytes()),
            None => z.by_index(i),
        }
        .map_err(zip_fail)?;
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
                pour(&mut f, &mut out, job).map_err(|e| e.fail(locked))?;
                #[cfg(unix)]
                if let Some(mode) = f.unix_mode() {
                    use std::os::unix::fs::PermissionsExt;
                    let _ = out.set_permissions(std::fs::Permissions::from_mode(mode & 0o755 | 0o600));
                }
            }
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e.into()),
        }
        job.files_done.fetch_add(1, Ordering::Relaxed);
    }
    Ok(())
}

/// Opens a 7z. Its list may be locked too; a wrong password then only shows as a list that makes no sense.
pub(crate) fn seven_open<R: Read + io::Seek>(
    source: R,
    password: Option<&str>,
) -> Result<sevenz_rust2::ArchiveReader<R>, Fail> {
    use sevenz_rust2::{ArchiveReader, Password};
    let given = password.map_or_else(Password::empty, Password::new);
    ArchiveReader::new(source, given).map_err(|e| seven_fail(e, password.is_some()))
}

/// `locked`: what was being read needs the password, so failing to make sense of it leaves a doubt.
fn seven_fail(e: sevenz_rust2::Error, locked: bool) -> Fail {
    use sevenz_rust2::Error as E;
    match e {
        E::PasswordRequired => Fail::Locked,
        E::MaybeBadPassword(_) => Fail::Doubt,
        E::UnsupportedCompressionMethod(_) | E::Unsupported(_) | E::MaxMemLimited { .. } | E::FileOpen(..) => {
            Fail::Other(io::Error::other(e.to_string()))
        }
        _ if locked => Fail::Doubt,
        e => Fail::Other(io::Error::other(e.to_string())),
    }
}

/// One try at a 7z with one password.
fn read_seven(archive: &Path, dest: &Path, job: &Job, password: Option<&str>) -> Result<(), Fail> {
    job.bytes_done.store(0, Ordering::Relaxed);
    job.files_done.store(0, Ordering::Relaxed);
    let input = Counted { inner: File::open(archive)?, job };
    let mut r = seven_open(Seekable(input), password)?;
    let a = r.archive();
    let locked = (0..a.files.len()).any(|i| a.is_file_encrypted(i));
    if locked && password.is_none_or(str::is_empty) {
        return Err(Fail::Locked);
    }
    fresh(dest)?;
    job.files_total.store(a.files.iter().filter(|f| !f.is_directory).count() as u64, Ordering::Relaxed);
    let mut failed = None;
    let r = r.for_each_entries(|e, data| {
        let Some(rel) = entry_path(e.name()) else { return Ok(true) };
        let res = if e.is_directory() {
            std::fs::create_dir_all(dest.join(&rel)).map_err(Fail::from)
        } else if e.is_anti_item {
            Ok(())
        } else {
            match create_file(dest, &rel) {
                Ok(mut out) => pour(data, &mut out, job).map_err(|e| e.fail(locked)),
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => Ok(()),
                Err(e) => Err(e.into()),
            }
        };
        job.files_done.fetch_add(1, Ordering::Relaxed);
        res.map(|()| true).map_err(|e| {
            failed = Some(e);
            sevenz_rust2::Error::Other("stopped".into())
        })
    });
    r.map_err(|e| failed.take().unwrap_or_else(|| seven_fail(e, locked)))
}

/// Extracts `archive` (of `kind`) into the empty folder `dest` (blocking).
fn read_archive(archive: &Path, kind: &str, dest: &Path, job: &Job, ask: &Ask) -> io::Result<()> {
    let size = archive.metadata()?.len();
    job.bytes_total.store(size, Ordering::Relaxed);
    let skip = |e: &io::Error| e.kind() == io::ErrorKind::AlreadyExists;
    match kind {
        "zip" => unlock(ask, |p| read_zip(archive, dest, job, p)),
        "tar" | "tgz" | "txz" | "tbz" | "tzst" => {
            let mut t = tar::Archive::new(unpack::reader(kind, Counted { inner: File::open(archive)?, job }));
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
        _ if single(kind) => {
            job.files_total.store(1, Ordering::Relaxed);
            let name = archive.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            let rel = entry_path(&stem_of(&name)).ok_or_else(|| io::Error::other("This file has no name"))?;
            let mut from = unpack::reader(kind, Counted { inner: File::open(archive)?, job });
            io::copy(&mut from, &mut create_file(dest, &rel)?)?;
            job.files_done.fetch_add(1, Ordering::Relaxed);
            Ok(())
        }
        "7z" => unlock(ask, |p| read_seven(archive, dest, job, p)),
        "rar" => rar::extract(archive, dest, job, ask),
        _ => Err(io::Error::other("Not an archive NoExplorer can extract")),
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

/// Extracts `archive` next to itself. Returns the new file or folder. `ask` gets its password.
fn extract_beside(archive: &Path, job: &Job, ask: &Ask) -> io::Result<PathBuf> {
    let name = archive.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let kind = kind_of(&name).ok_or_else(|| io::Error::other("Not an archive NoExplorer can extract"))?;
    let parent = archive.parent().ok_or_else(|| io::Error::other("No parent folder"))?;
    let tmp = parent.join(format!(".{}.nxextract-{}", stem_of(&name), uuid::Uuid::new_v4().simple()));
    let _made = crate::leftovers::making(&tmp);
    std::fs::create_dir(&tmp)?;
    let r = read_archive(archive, kind, &tmp, job, ask).and_then(|()| settle(&tmp, parent, &stem_of(&name)));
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
    let _made = crate::leftovers::making(&tmp);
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

/// `Job::made` for what an archive became.
fn made(path: &str, dir: bool) -> String {
    format!("{path}{}", if dir { "/" } else { "" })
}

/// Extracts a local archive beside itself.
#[tauri::command]
pub async fn extract_local(app: AppHandle, window: WebviewWindow, path: String) -> Result<String, String> {
    kind_of(&file_name(&path)).ok_or("Not an archive NoExplorer can extract")?;
    let p = PathBuf::from(&path);
    let dir = p.parent().ok_or("No parent folder")?.to_string_lossy().to_string();
    let job = Job::new(&app, "unzip", file_name(&path), "", "", "");
    *job.local_dir.lock().unwrap() = Some(dir.clone());
    *job.dest.lock().unwrap() = Some(dir);
    let id = job.id.clone();
    let j = job.clone();
    job.spawn(app, async move {
        let out = blocking(&j, "Extract", move |j| extract_beside(&p, j, &passwords::asker(&window, j))).await;
        *j.made.lock().unwrap() = out.map(|p| made(&p.to_string_lossy(), p.is_dir()));
    });
    Ok(id)
}

/// Names already used in remote folder `prefix`.
pub(crate) async fn taken_names(remote: &Remote, bucket: &str, prefix: &str) -> Result<Vec<String>, String> {
    Ok(remote.list(bucket, prefix).await?.into_iter().map(|e| e.name).collect())
}

/// Downloads `keys` (files and folders ending in `/`, all in `prefix`) into `into`, keeping the
/// structure below `prefix`. Returns the local top items.
pub(crate) async fn fetch(
    remote: &Remote,
    bucket: &str,
    prefix: &str,
    keys: &[String],
    into: &Path,
    job: &Job,
) -> Result<Vec<PathBuf>, String> {
    let mut files = vec![];
    let mut tops = vec![];
    // One listing gives the size of every file asked for (a RAR can come in hundreds of parts).
    let here = if keys.iter().any(|k| !k.ends_with('/')) { remote.list(bucket, prefix).await? } else { vec![] };
    for k in keys {
        let rel = k.strip_prefix(prefix).unwrap_or(k).trim_end_matches('/');
        tops.push(into.join(safe_rel(rel)));
        if k.ends_with('/') {
            std::fs::create_dir_all(into.join(safe_rel(rel))).map_err(|e| e.to_string())?;
            for e in remote.list_files(bucket, k).await? {
                files.push((e.key, e.size));
            }
        } else {
            let size = here.iter().find(|e| &e.key == k).map_or(0, |e| e.size);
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
pub(crate) async fn put(
    remote: &Remote,
    bucket: &str,
    prefix: &str,
    path: &Path,
    name: &str,
    job: &Job,
) -> Result<(), String> {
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
pub(crate) fn scratch() -> Result<PathBuf, String> {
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
    window: WebviewWindow,
    state: State<'_, AppState>,
    account: Option<String>,
    bucket: String,
    key: String,
) -> Result<String, String> {
    let name = file_name(&key);
    let kind = kind_of(&name).ok_or("Not an archive NoExplorer can extract")?;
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
            // A RAR in parts needs all of them.
            let keys = if kind == "rar" {
                let set = rar::set_of(&name, taken_names(&remote, &bucket, &prefix).await?)?;
                set.iter().map(|n| format!("{prefix}{n}")).collect()
            } else {
                vec![key.clone()]
            };
            let local = fetch(&remote, &bucket, &prefix, &keys, &tmp, &j).await?.remove(0);
            j.bytes_done.store(0, Ordering::Relaxed);
            let out = blocking(&j, "Extract", move |j| extract_beside(&local, j, &passwords::asker(&window, j)))
                .await
                .ok_or("")?;
            let base = out.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            let taken = taken_names(&remote, &bucket, &prefix).await?;
            let (stem, ext) = match base.rfind('.').filter(|_| out.is_file()) {
                Some(i) if i > 0 => (base[..i].to_string(), base[i..].to_string()),
                _ => (base.clone(), String::new()),
            };
            let free = free_name(&stem, &ext, |n| taken.iter().any(|t| t == n));
            put(&remote, &bucket, &prefix, &out, &free, &j).await?;
            *j.made.lock().unwrap() = Some(made(&format!("{prefix}{free}"), out.is_dir()));
            Ok::<(), String>(())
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
        for (name, kind, stem) in [
            ("a.tar.xz", "txz", "a"),
            ("a.TBZ2", "tbz", "a"),
            ("a.tar.zst", "tzst", "a"),
            ("access.log.gz", "gz", "access.log"),
            ("dump.sql.zst", "zst", "dump.sql"),
            ("app.apk", "zip", "app"),
            ("Comic 1.cbr", "rar", "Comic 1"),
            ("İ.tar.bz2", "tbz", "İ"),
        ] {
            assert_eq!((kind_of(name), stem_of(name).as_str()), (Some(kind), stem), "{name}");
        }
        assert_eq!((kind_of("a.svgz"), kind_of(".gz"), kind_of("a.xlsx")), (None, None, None));
        assert_eq!(stem_of("Photos.tar.gz"), "Photos");
        assert_eq!(stem_of("Trip.part01.RAR"), "Trip");
        assert_eq!(stem_of("Trip.rar"), "Trip");
        assert_eq!(stem_of("İ.part2.rar"), "İ");
        assert_eq!(stem_of(".part1.rar"), ".part1");
        assert_eq!(stem_of("part1.rar"), "part1");
        assert_eq!(free_name("A", ".tar.gz", |n| n == "A.tar.gz"), "A (1).tar.gz");
        assert_eq!(archive_base(&["a.txt".into()]), "a.txt");
        assert_eq!((made("/a/b", true), made("p/b.txt", false)), ("/a/b/".into(), "p/b.txt".into()));
        assert_eq!(entry_path("../../etc/passwd"), Some(PathBuf::from("etc/passwd")));
        assert_eq!(entry_path("..\\x"), Some(PathBuf::from("x")));
        assert_eq!(entry_path(".."), None);
    }

    /// A .tar.xz / .bz2 / .zst, and one compressed file: extracted beside the archive, over nothing.
    #[test]
    fn extracts_compressed() {
        let d = tmpdir();
        let run =
            |name: &str| extract_beside(&d.join(name), &Job::untracked("unzip", "t".into(), "", "", ""), &|_| None);
        let mut t = tar::Builder::new(vec![]);
        for (name, body) in [("top/a.txt", b"hello".as_slice()), ("top/sub/b.bin", &[7; 100_000])] {
            let mut h = tar::Header::new_gnu();
            h.set_size(body.len() as u64);
            h.set_mode(0o644);
            t.append_data(&mut h, name, body).unwrap();
        }
        let tar = t.into_inner().unwrap();
        let bz = |b: &[u8]| {
            let mut out = vec![];
            bzip2::read::BzEncoder::new(b, bzip2::Compression::best()).read_to_end(&mut out).unwrap();
            out
        };
        std::fs::write(d.join("x.tar.bz2"), bz(&tar)).unwrap();
        let zst = ruzstd::encoding::compress_to_vec(&tar[..], ruzstd::encoding::CompressionLevel::Fastest);
        std::fs::write(d.join("y.tzst"), zst).unwrap();
        for (name, top) in [("x.tar.bz2", "top"), ("y.tzst", "top (1)")] {
            assert_eq!(run(name).unwrap(), d.join(top), "{name}");
            assert_eq!(std::fs::read(d.join(top).join("a.txt")).unwrap(), b"hello");
            assert_eq!(std::fs::read(d.join(top).join("sub/b.bin")).unwrap(), [7; 100_000]);
        }
        std::fs::write(d.join("notes.txt"), b"mine").unwrap();
        std::fs::write(d.join("notes.txt.bz2"), bz(b"from the archive")).unwrap();
        assert_eq!(run("notes.txt.bz2").unwrap(), d.join("notes (1).txt"));
        assert_eq!(std::fs::read(d.join("notes.txt")).unwrap(), b"mine");
        assert_eq!(std::fs::read(d.join("notes (1).txt")).unwrap(), b"from the archive");
        // Broken: an error, and nothing left behind.
        std::fs::write(d.join("bad.txt.xz"), b"nope").unwrap();
        assert!(run("bad.txt.xz").is_err());
        assert!(!std::fs::read_dir(&d).unwrap().flatten().any(|e| e.file_name().to_string_lossy().starts_with('.')));
        std::fs::remove_dir_all(d).unwrap();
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
            let x = extract_beside(&out, &Job::untracked("unzip", "t".into(), "", "", ""), &|_| None).unwrap();
            assert_eq!(x, d.join("Archive"));
            assert_eq!(std::fs::read(x.join("docs/a.txt")).unwrap(), b"hello");
            assert_eq!(std::fs::read(x.join("docs/sub/b.bin")).unwrap().len(), 300_000);
            assert!(!x.join("docs/.DS_Store").exists());
            // One top item → that item, beside the existing one with a free name.
            let y = extract_beside(&again, &Job::untracked("unzip", "t".into(), "", "", ""), &|_| None).unwrap();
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
        let x = extract_beside(&evil, &Job::untracked("unzip", "t".into(), "", "", ""), &|_| None).unwrap();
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
        let x = extract_beside(&d.join("t.7z"), &Job::untracked("unzip", "t".into(), "", "", ""), &|_| None).unwrap();
        assert_eq!(x, d.join("t"));
        assert_eq!(std::fs::read(x.join("in/x.txt")).unwrap(), b"seven");
        assert_eq!(std::fs::read(x.join("y.txt")).unwrap().len(), 100_000);
        std::fs::remove_dir_all(d).unwrap();
    }

    /// Every kind of lock: asked once, told when it's wrong, the right bytes at the end and nothing left of
    /// the tries. The zips come from macOS's own `zip` and `bsdtar`.
    #[test]
    fn locked_archives() {
        use crate::passwords::Try;
        use std::cell::RefCell;
        let d = tmpdir();
        std::fs::create_dir_all(d.join("src/docs")).unwrap();
        std::fs::write(d.join("src/docs/a.txt"), b"hello hello hello hello hello\n").unwrap();
        std::fs::write(d.join("src/b.txt"), b"second file, a little longer than the first one\n").unwrap();
        let mut all: Vec<PathBuf> = vec![];
        for n in ["zipcrypto.zip", "aes256.zip", "mixed.zip"] {
            all.push(d.join(n));
            std::fs::copy(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/zip").join(n), d.join(n)).unwrap();
        }
        for (n, names) in [("names.7z", true), ("open.7z", false)] {
            use sevenz_rust2::{ArchiveWriter, encoder_options::AesEncoderOptions, encoder_options::Lzma2Options};
            all.push(d.join(n));
            let mut w = ArchiveWriter::create(d.join(n)).unwrap();
            w.set_content_methods(vec![
                AesEncoderOptions::new("password".into()).into(),
                Lzma2Options::default().into(),
            ]);
            w.set_encrypt_header(names);
            w.push_source_path(d.join("src"), |_| true).unwrap();
            w.finish().unwrap();
        }
        for p in all {
            let tries = RefCell::new(vec![]);
            let ask = |t: Try| {
                tries.borrow_mut().push(t);
                Some(if tries.borrow().len() < 4 { format!("nope{}", tries.borrow().len()) } else { "password".into() })
            };
            let x = extract_beside(&p, &Job::untracked("unzip", "t".into(), "", "", ""), &ask).unwrap();
            assert_eq!(std::fs::read(x.join("docs/a.txt")).unwrap(), b"hello hello hello hello hello\n", "{p:?}");
            assert_eq!(std::fs::read(x.join("b.txt")).unwrap().len(), 48, "{p:?}");
            let t = tries.take();
            assert!(t.len() == 4 && t[0] == Try::First && !t[1..].contains(&Try::First), "{p:?}: {t:?}");
            std::fs::remove_dir_all(x).unwrap();
            let e = extract_beside(&p, &Job::untracked("unzip", "t".into(), "", "", ""), &|_| None).unwrap_err();
            assert_eq!(e.kind(), io::ErrorKind::Interrupted);
        }
        assert!(!std::fs::read_dir(&d).unwrap().flatten().any(|e| e.file_name().to_string_lossy().contains(".nx")));
        std::fs::remove_dir_all(d).unwrap();
    }

    /// Many wrong passwords: never a panic (it would end a release build), never accepted. An old zip lets
    /// 1 in 256 through its first check, and what comes out has to give it away.
    #[test]
    fn wrong_passwords_never_pass() {
        let d = tmpdir();
        std::fs::write(d.join("a.txt"), b"seven seven seven").unwrap();
        sevenz_rust2::compress_to_path_encrypted(d.join("a.txt"), d.join("a.7z"), "password".into()).unwrap();
        let zip = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/zip/zipcrypto.zip");
        for (p, kind, n) in [(zip, "zip", 2000), (d.join("a.7z"), "7z", 40)] {
            let (job, out) = (Job::untracked("unzip", "t".into(), "", "", ""), d.join("out"));
            std::fs::create_dir(&out).unwrap();
            let (asked, doubts) = (std::cell::Cell::new(0), std::cell::Cell::new(0));
            let ask = |t| {
                asked.set(asked.get() + 1);
                doubts.set(doubts.get() + usize::from(t == crate::passwords::Try::Doubt));
                (asked.get() <= n).then(|| format!("wrong{}", asked.get()))
            };
            assert!(read_archive(&p, kind, &out, &job, &ask).is_err());
            assert_eq!(asked.get(), n + 1);
            assert!(doubts.get() > 0);
            std::fs::remove_dir_all(out).unwrap();
        }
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
        let out = extract_beside(&got[0], &job, &|_| None).unwrap();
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
