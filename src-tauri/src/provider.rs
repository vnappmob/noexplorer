//! Remote storage behind one interface (ADR-025). Commands in `remote.rs` / `transfer.rs` talk to
//! a [`Remote`], never to a provider's SDK directly.
//!
//! - One `Remote` per account, built from its `Profile` and cached in `AppState` (no single
//!   "active client": every command names its account, so several accounts can be open at once).
//! - `Remote` is an enum with static dispatch (no `dyn`, no async-trait): adding a provider means
//!   adding a variant and filling in each `match`.
//! - Locations are `(container, key)`. S3: container = bucket; WebDAV: one container ("Files").
//!   Folder keys end with `/`, and keys are `/`-separated paths relative to the container.

use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::azure::Azure;
use crate::config::{Profile, ProviderKind};
use crate::iphone::IPhone;
use crate::jobs::Job;
use crate::onedrive::OneDrive;
use crate::s3::S3;
use crate::sftp::Sftp;
use crate::webdav::Dav;

/// One row in a pane. Mirrors `Item` in `src/types.ts` (local entries use the same shape).
#[derive(Serialize, Clone, Debug)]
pub struct Entry {
    /// Full key; folders end with `/`.
    pub key: String,
    pub name: String,
    pub size: u64,
    /// Unix millis.
    pub modified: Option<i64>,
    pub dir: bool,
    /// Content hash the server reports, as `algo:value` (`etag:…` S3, `sha1:…` Nextcloud/OneDrive,
    /// `md5:…`). Backend-only: used by Compare (`compare.rs`).
    #[serde(skip)]
    pub hash: Option<String>,
}

/// A top-level container (an S3 bucket). Mirrors `BucketInfo` in `src/types.ts`.
#[derive(Serialize)]
pub struct BucketInfo {
    pub name: String,
    /// Known on AWS (from ListBuckets); None for most self-hosted servers.
    pub region: Option<String>,
}

const NO_POLICIES: &str = "Only S3 buckets have access policies";

pub enum Remote {
    S3(S3),
    /// Nextcloud and plain WebDAV (`webdav.rs`).
    Dav(Dav),
    /// Azure Blob Storage (`azure.rs`).
    Azure(Azure),
    /// SFTP through the system `ssh` (`sftp.rs`).
    Sftp(Sftp),
    /// OneDrive through Microsoft Graph (`onedrive.rs`).
    OneDrive(OneDrive),
    /// iPhone / iPad over a cable (`iphone.rs`, experimental).
    IPhone(IPhone),
}

impl Remote {
    pub fn new(p: &Profile) -> Remote {
        match p.kind {
            ProviderKind::S3 => Remote::S3(S3::new(p)),
            ProviderKind::Nextcloud | ProviderKind::Webdav => Remote::Dav(Dav::new(p)),
            ProviderKind::Azure => Remote::Azure(Azure::new(p)),
            ProviderKind::Sftp => Remote::Sftp(Sftp::new(p)),
            ProviderKind::Onedrive => Remote::OneDrive(OneDrive::new(p)),
            ProviderKind::Iphone => Remote::IPhone(IPhone::new(p)),
        }
    }

    /// How many files a transfer moves at once. OneDrive throttles a user's parallel requests
    /// (429 + Retry-After) well before the line is full, so a few files at a time finish sooner.
    pub fn file_concurrency(&self) -> usize {
        match self {
            Remote::OneDrive(_) => 3,
            // One USB link: more files at once only queue on it.
            Remote::IPhone(_) => 2,
            _ => crate::transfer::FILE_CONCURRENCY,
        }
    }

    /// The profile id of this account.
    pub fn account(&self) -> &str {
        match self {
            Remote::S3(s) => s.account(),
            Remote::Dav(d) => d.account(),
            Remote::OneDrive(o) => o.account(),
            Remote::Azure(a) => a.account(),
            Remote::Sftp(f) => f.account(),
            Remote::IPhone(i) => i.account(),
        }
    }

    pub async fn containers(&self) -> Result<Vec<BucketInfo>, String> {
        match self {
            Remote::S3(s) => s.containers().await,
            Remote::Dav(d) => d.containers().await,
            Remote::OneDrive(o) => o.containers().await,
            Remote::Azure(a) => a.containers().await,
            Remote::Sftp(f) => f.containers().await,
            Remote::IPhone(i) => i.containers().await,
        }
    }

    /// Creates a bucket (S3) or container (Azure). The other providers have one fixed container.
    pub async fn create_container(&self, name: &str) -> Result<(), String> {
        match self {
            Remote::S3(s) => {
                crate::util::check_bucket_name(name, false)?;
                s.create_bucket(name).await
            }
            Remote::Azure(a) => {
                crate::util::check_bucket_name(name, true)?;
                a.create_container(name).await
            }
            _ => Err("This storage has no buckets to create".into()),
        }
    }

    /// Bytes and files under `prefix` and whether the count stopped early. `cap` (automatic sizes)
    /// bounds the objects listed, and only flat listings (S3, Azure) take it: walking folders
    /// (WebDAV, SFTP, drives) costs a request per folder, so those are counted only on request (Σ).
    pub async fn folder_size(
        &self,
        container: &str,
        prefix: &str,
        cap: Option<u64>,
    ) -> Result<(u64, u64, bool), String> {
        match (self, cap) {
            (Remote::S3(s), _) => s.folder_size(container, prefix, cap.unwrap_or(u64::MAX)).await,
            (Remote::Azure(a), _) => a.folder_size(container, prefix, cap.unwrap_or(u64::MAX)).await,
            (_, Some(_)) => Err("Automatic folder sizes need S3 or Azure".into()),
            (_, None) => {
                let all = self.list_all(container, prefix).await?;
                let files = all.iter().filter(|(k, _)| !k.ends_with('/'));
                Ok((files.clone().map(|(_, s)| s).sum(), files.count() as u64, false))
            }
        }
    }

    /// The bucket's access policy (S3 only; None = no policy).
    pub async fn policy(&self, container: &str) -> Result<Option<String>, String> {
        match self {
            Remote::S3(s) => s.policy(container).await,
            _ => Err(NO_POLICIES.into()),
        }
    }

    pub async fn set_policy(&self, container: &str, policy: Option<&str>) -> Result<(), String> {
        match self {
            Remote::S3(s) => s.set_policy(container, policy).await,
            _ => Err(NO_POLICIES.into()),
        }
    }

    /// A file's public (unsigned) address. S3 only.
    pub async fn public_url(&self, container: &str, key: &str) -> Result<String, String> {
        match self {
            Remote::S3(s) => Ok(s.public_url(container, key).await),
            _ => Err(NO_POLICIES.into()),
        }
    }

    /// Every file below `prefix` (no folders or folder markers), with server hashes where the
    /// provider has them (for Compare).
    pub async fn list_files(&self, container: &str, prefix: &str) -> Result<Vec<Entry>, String> {
        match self {
            Remote::S3(s) => s.list_files(container, prefix).await,
            Remote::Dav(d) => walk_files(prefix, |dir| async move { d.list(container, &dir).await }).await,
            Remote::OneDrive(o) => walk_files(prefix, |dir| async move { o.list(container, &dir).await }).await,
            Remote::Azure(a) => a.list_files(container, prefix).await,
            Remote::Sftp(f) => walk_files(prefix, |dir| async move { f.list(container, &dir).await }).await,
            Remote::IPhone(i) => walk_files(prefix, |dir| async move { i.list(container, &dir).await }).await,
        }
    }

    /// One folder level with ETags that change whenever anything below changes (the folder's own
    /// first). None: this provider has no such tags (sync then lists everything).
    #[allow(clippy::type_complexity)]
    pub async fn list_tagged(
        &self,
        prefix: &str,
    ) -> Result<Option<(Option<String>, Vec<(Entry, Option<String>)>)>, String> {
        match self {
            Remote::Dav(d) if d.propagates_etags() => d.list_tagged(prefix).await.map(Some),
            _ => Ok(None),
        }
    }

    /// A marker that changes whenever anything below `prefix` changes (Nextcloud's folder ETag),
    /// or None where the provider has none (then only a full listing can tell).
    pub async fn folder_tag(&self, prefix: &str) -> Result<Option<String>, String> {
        match self {
            Remote::Dav(d) if d.propagates_etags() => d.folder_tag(prefix).await,
            _ => Ok(None),
        }
    }

    /// The server's push channel for file changes (Nextcloud Client Push), when it has one.
    pub async fn push_endpoint(&self) -> Result<Option<String>, String> {
        match self {
            Remote::Dav(d) => d.push_endpoint().await,
            _ => Ok(None),
        }
    }

    /// Listens on `push_endpoint` until the connection ends.
    pub async fn push_listen(&self, ws: &str, ready: impl FnMut(), changed: impl FnMut()) -> Result<(), String> {
        match self {
            Remote::Dav(d) => d.push_listen(ws, ready, changed).await,
            _ => Err("no push channel".into()),
        }
    }

    /// One folder level.
    pub async fn list(&self, container: &str, prefix: &str) -> Result<Vec<Entry>, String> {
        let t = std::time::Instant::now();
        let r = match self {
            Remote::S3(s) => s.list(container, prefix).await,
            Remote::Dav(d) => d.list(container, prefix).await,
            Remote::OneDrive(o) => o.list(container, prefix).await,
            Remote::Azure(a) => a.list(container, prefix).await,
            Remote::Sftp(f) => f.list(container, prefix).await,
            Remote::IPhone(i) => i.list(container, prefix).await,
        };
        crate::perf::span(
            "list",
            self.account(),
            t,
            serde_json::json!({ "ok": r.is_ok(), "n": r.as_ref().map_or(0, |l| l.len()) }),
        );
        r
    }

    /// Every file under `prefix` (recursive) as `(key, size)`; may include folder markers (keys
    /// ending in `/`).
    pub async fn list_all(&self, container: &str, prefix: &str) -> Result<Vec<(String, u64)>, String> {
        let t = std::time::Instant::now();
        let r = match self {
            Remote::S3(s) => s.list_all(container, prefix).await,
            Remote::Dav(d) => d.list_all(container, prefix).await,
            Remote::OneDrive(o) => o.list_all(container, prefix).await,
            Remote::Azure(a) => a.list_all(container, prefix).await,
            Remote::Sftp(f) => Ok(walk_files(prefix, |dir| async move { f.list(container, &dir).await })
                .await?
                .into_iter()
                .map(|e| (e.key, e.size))
                .collect()),
            Remote::IPhone(i) => Ok(walk_files(prefix, |dir| async move { i.list(container, &dir).await })
                .await?
                .into_iter()
                .map(|e| (e.key, e.size))
                .collect()),
        };
        crate::perf::span(
            "list_all",
            self.account(),
            t,
            serde_json::json!({ "ok": r.is_ok(), "n": r.as_ref().map_or(0, |l| l.len()) }),
        );
        r
    }

    /// A time-limited URL for `key` (previews with `inline`, "Copy link").
    pub async fn link(&self, container: &str, key: &str, secs: u64, inline: bool) -> Result<String, String> {
        let t = std::time::Instant::now();
        let r = match self {
            Remote::S3(s) => s.link(container, key, secs, inline).await,
            Remote::Dav(d) => d.link(container, key, secs, inline).await,
            Remote::OneDrive(o) => o.link(container, key, secs, inline).await,
            Remote::Azure(a) => a.link(container, key, secs, inline).await,
            // Previews stream through the app (proxy.rs); SFTP has no share links.
            Remote::Sftp(f) if inline => Ok(crate::proxy::url(f.account(), container, key)),
            Remote::Sftp(_) => Err("SFTP can't make share links".into()),
            Remote::IPhone(i) if inline => Ok(crate::proxy::url(i.account(), container, key)),
            Remote::IPhone(_) => Err("An iPhone can't make share links".into()),
        };
        crate::perf::span("link", self.account(), t, serde_json::json!({ "ok": r.is_ok() }));
        r
    }

    /// An open ranged GET for streaming a preview (stream.rs), on providers that read over HTTP
    /// with a login the player can't send. None: read it in pieces with [`Remote::read_range`].
    pub async fn get_range(
        &self,
        key: &str,
        start: u64,
        last: Option<u64>,
    ) -> Result<Option<reqwest::Response>, String> {
        Ok(Some(match self {
            Remote::Dav(d) => d.get_range(key, start, last).await?,
            Remote::OneDrive(o) => o.get_range(key, start, last).await?,
            Remote::S3(_) | Remote::Azure(_) | Remote::Sftp(_) | Remote::IPhone(_) => return Ok(None),
        }))
    }

    /// The server's own thumbnail of a file, at most `size` px: OneDrive's (Graph) and Nextcloud's
    /// previews, made and cached on the server, a few KB instead of the original. `None`: this
    /// provider has none, or the server has none for this file (the caller makes its own).
    pub async fn server_thumb(&self, key: &str, size: u32) -> Result<Option<Vec<u8>>, String> {
        let t = std::time::Instant::now();
        let r = match self {
            Remote::Dav(d) => d.server_thumb(key, size).await,
            Remote::OneDrive(o) => o.server_thumb(key, size).await,
            Remote::S3(_) | Remote::Azure(_) | Remote::Sftp(_) | Remote::IPhone(_) => return Ok(None),
        };
        crate::perf::span(
            "server_thumb",
            self.account(),
            t,
            serde_json::json!({ "ok": r.as_ref().is_ok_and(Option::is_some), "bytes": r.as_ref().ok().and_then(Option::as_ref).map(Vec::len) }),
        );
        r
    }

    /// The first `max` bytes of a file.
    pub async fn read_head(&self, container: &str, key: &str, max: u64) -> Result<Vec<u8>, String> {
        let t = std::time::Instant::now();
        let r = match self {
            Remote::S3(s) => s.read_head(container, key, max).await,
            Remote::Dav(d) => d.read_head(container, key, max).await,
            Remote::OneDrive(o) => o.read_head(container, key, max).await,
            Remote::Azure(a) => a.read_head(container, key, max).await,
            Remote::Sftp(f) => f.read_head(key, max).await,
            Remote::IPhone(i) => i.read_head(container, key, max).await,
        };
        crate::perf::span(
            "read_head",
            self.account(),
            t,
            serde_json::json!({ "ok": r.is_ok(), "bytes": r.as_ref().map_or(0, |b| b.len()) }),
        );
        r
    }

    /// Bytes `start..=end` (open-ended: at most `cap` bytes) and the file's total size, for the
    /// preview proxy (`proxy.rs`).
    pub async fn read_range(
        &self,
        container: &str,
        key: &str,
        start: u64,
        end: Option<u64>,
        cap: u64,
    ) -> Result<(Vec<u8>, Option<u64>), String> {
        let t = std::time::Instant::now();
        let r = match self {
            Remote::S3(s) => s.read_range(container, key, start, end, cap).await,
            Remote::Dav(d) => d.read_range(key, start, end, cap).await,
            Remote::OneDrive(o) => o.read_range(key, start, end, cap).await,
            Remote::Azure(a) => a.read_range(container, key, start, end, cap).await,
            Remote::Sftp(f) => f.read_range(key, start, end, cap).await,
            Remote::IPhone(i) => i.read_range(container, key, start, end, cap).await,
        };
        crate::perf::span(
            "read_range",
            self.account(),
            t,
            serde_json::json!({ "ok": r.is_ok(), "start": start, "bytes": r.as_ref().map_or(0, |b| b.0.len()) }),
        );
        r
    }

    /// Copies a file inside this account without downloading it, when the provider can.
    /// `Ok(false)` = not supported here (the caller relays the bytes instead).
    pub async fn copy_within(&self, src: (&str, &str), dst: (&str, &str), size: u64) -> Result<bool, String> {
        match self {
            Remote::S3(s) if size <= 5 * 1024 * 1024 * 1024 => {
                s.copy_within(src.0, src.1, dst.0, dst.1).await.map(|_| true)
            }
            _ => Ok(false),
        }
    }

    pub async fn mkdir(&self, container: &str, prefix: &str, name: &str) -> Result<(), String> {
        match self {
            Remote::S3(s) => s.mkdir(container, prefix, name).await,
            Remote::Dav(d) => d.mkdir(container, prefix, name).await,
            Remote::OneDrive(o) => o.mkdir(container, prefix, name).await,
            Remote::Azure(a) => a.mkdir(container, prefix, name).await,
            Remote::Sftp(f) => f.mkdir(container, prefix, name).await,
            Remote::IPhone(i) => i.mkdir(container, prefix, name).await,
        }
    }

    /// Deletes files and folders (keys ending in `/`, recursively). Returns how many objects went.
    /// Copies or moves (`keep` = copy) a file or folder to `to` within one container, on the
    /// server. Never overwrites: an existing target is an error.
    pub async fn transfer_within(
        &self,
        container: &str,
        from: &str,
        to: &str,
        keep: bool,
        job: Option<&Job>,
    ) -> Result<(), String> {
        if from.ends_with('/') && to.starts_with(from) {
            return Err("A folder can't go inside itself".into());
        }
        match self {
            Remote::S3(s) => s.transfer_within(container, from, to, keep, job).await,
            Remote::Dav(d) => d.transfer_within(container, from, to, keep, job).await,
            Remote::OneDrive(o) => o.transfer_within(container, from, to, keep, job).await,
            Remote::Azure(a) => a.transfer_within(container, from, to, keep, job).await,
            Remote::Sftp(f) => f.transfer_within(container, from, to, keep, job).await,
            Remote::IPhone(i) => i.transfer_within(container, from, to, keep, job).await,
        }
    }

    /// Deletes files and folders (with everything inside). `job` gets the progress (files =
    /// objects or items) and can cancel between steps.
    pub async fn delete(&self, container: &str, keys: Vec<String>, job: Option<&Job>) -> Result<usize, String> {
        match self {
            Remote::S3(s) => s.delete(container, keys, job).await,
            Remote::Dav(d) => d.delete(container, keys, job).await,
            Remote::OneDrive(o) => o.delete(container, keys, job).await,
            Remote::Azure(a) => a.delete(container, keys, job).await,
            Remote::Sftp(f) => f.delete(container, keys, job).await,
            Remote::IPhone(i) => i.delete(container, keys, job).await,
        }
    }

    pub async fn upload_file(
        &self,
        container: &str,
        key: &str,
        path: &Path,
        size: u64,
        job: &Job,
    ) -> Result<(), String> {
        match self {
            Remote::S3(s) => s.upload_file(container, key, path, size, job).await,
            Remote::Dav(d) => d.upload_file(container, key, path, size, job).await,
            Remote::OneDrive(o) => o.upload_file(container, key, path, size, job).await,
            Remote::Azure(a) => a.upload_file(container, key, path, size, job).await,
            Remote::Sftp(f) => f.upload_file(container, key, path, size, job).await,
            Remote::IPhone(i) => i.upload_file(container, key, path, size, job).await,
        }
    }

    /// Streams a file to `path` (through `path.part`, renamed on success).
    pub async fn download_file(&self, container: &str, key: &str, path: &Path, job: &Job) -> Result<(), String> {
        match self {
            Remote::S3(s) => s.download_file(container, key, path, job).await,
            Remote::Dav(d) => d.download_file(container, key, path, job).await,
            Remote::OneDrive(o) => o.download_file(container, key, path, job).await,
            Remote::Azure(a) => a.download_file(container, key, path, job).await,
            Remote::Sftp(f) => f.download_file(container, key, path, job).await,
            Remote::IPhone(i) => i.download_file(container, key, path, job).await,
        }
    }
}

/// Walks folders level by level (a few at a time) and returns the files.
async fn walk_files<F, Fut>(prefix: &str, list: F) -> Result<Vec<Entry>, String>
where
    F: Fn(String) -> Fut,
    Fut: std::future::Future<Output = Result<Vec<Entry>, String>>,
{
    use futures::StreamExt;
    let mut out = vec![];
    let mut level = vec![prefix.to_string()];
    while !level.is_empty() {
        let lists: Vec<Result<Vec<Entry>, String>> =
            futures::stream::iter(level.drain(..).map(&list)).buffer_unordered(4).collect().await;
        for l in lists {
            for e in l? {
                if e.dir {
                    level.push(e.key);
                } else {
                    out.push(e);
                }
            }
        }
    }
    Ok(out)
}

// ---------- `.part` files for downloads (shared by every provider) ----------

/// Where a download of `path` is written until it's complete (then renamed, ADR-006).
pub(crate) fn part_path(path: &Path) -> PathBuf {
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".part");
    PathBuf::from(tmp)
}

/// Bytes already in the `.part` to continue from: only for resumable jobs.
pub(crate) async fn resume_offset(tmp: &Path, job: &Job) -> u64 {
    if !job.resume {
        return 0;
    }
    tokio::fs::metadata(tmp).await.map(|m| m.len()).unwrap_or(0)
}

/// Opens the `.part` for writing: appended to when the server honored the range (`partial`),
/// otherwise from scratch. Bytes kept from before count as progress.
pub(crate) async fn open_part(tmp: &Path, partial: bool, offset: u64, job: &Job) -> Result<tokio::fs::File, String> {
    if partial {
        job.bytes_done.fetch_add(offset, std::sync::atomic::Ordering::Relaxed);
        tokio::fs::OpenOptions::new().append(true).open(tmp).await.map_err(|e| e.to_string())
    } else {
        tokio::fs::File::create(tmp).await.map_err(|e| e.to_string())
    }
}

/// After a failed download: keep the `.part` when it can be resumed (network trouble in a resumable
/// job), otherwise remove it.
pub(crate) async fn drop_part(tmp: &Path, job: &Job, err: &str) {
    if !(job.resume && !job.cancelled() && crate::resume::transient(err)) {
        let _ = tokio::fs::remove_file(tmp).await;
    }
}

/// `Range` header value for bytes `start..=last` (to the end when `last` is None).
pub(crate) fn range_header(start: u64, last: Option<u64>) -> String {
    format!("bytes={start}-{}", last.map(|l| l.to_string()).unwrap_or_default())
}

/// The body of a ranged GET (`Range: bytes=start-…`) for a preview: at most `cap` bytes from
/// `start`, and the file's size when the answer says it. Reads only what it keeps, so a server
/// that ignores `Range` (200 with the whole file) is cut off after `start + cap` bytes instead of
/// being downloaded in full for every request the player makes.
pub(crate) async fn ranged_body(
    mut r: reqwest::Response,
    start: u64,
    cap: u64,
) -> Result<(Vec<u8>, Option<u64>), reqwest::Error> {
    let whole = r.status() == reqwest::StatusCode::OK;
    let total = r
        .headers()
        .get(reqwest::header::CONTENT_RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.rsplit('/').next())
        .and_then(|n| n.parse().ok())
        .or_else(|| whole.then(|| r.content_length()).flatten());
    let mut skip = if whole { start } else { 0 };
    let mut out = Vec::with_capacity(cap.min(16 << 20) as usize);
    while (out.len() as u64) < cap {
        let Some(chunk) = r.chunk().await? else { break };
        let from = skip.min(chunk.len() as u64) as usize;
        skip -= from as u64;
        let take = (chunk.len() - from).min((cap - out.len() as u64) as usize);
        out.extend_from_slice(&chunk[from..from + take]);
    }
    Ok((out, total))
}

/// A server thumbnail's answer: the picture, or `None` when the server has none (any error status,
/// or something that isn't a picture, such as a login page). Over `THUMB_BODY_MAX`: `None`.
pub async fn thumb_body(r: reqwest::Response) -> Result<Option<Vec<u8>>, String> {
    const THUMB_BODY_MAX: u64 = 4 << 20;
    let image = r
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.starts_with("image/"));
    if !r.status().is_success() || !image || r.content_length().is_some_and(|n| n > THUMB_BODY_MAX) {
        return Ok(None);
    }
    let b = r.bytes().await.map_err(|e| e.to_string())?;
    Ok((!b.is_empty() && (b.len() as u64) <= THUMB_BODY_MAX).then(|| b.to_vec()))
}

#[cfg(test)]
mod tests {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    /// A server that ignores `Range` and sends a 64 MiB file: a preview piece reads only what it
    /// keeps, from the right offset, and stops.
    #[tokio::test]
    async fn ranged_body_stops_when_range_is_ignored() {
        const SIZE: usize = 64 << 20;
        let byte = |i: usize| (i % 251) as u8;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut req = [0u8; 1024];
            let _ = sock.read(&mut req).await;
            let head = format!("HTTP/1.1 200 OK\r\nContent-Length: {SIZE}\r\n\r\n");
            sock.write_all(head.as_bytes()).await.unwrap();
            let mut sent = 0;
            while sent < SIZE {
                let chunk: Vec<u8> = (sent..sent + (1 << 16)).map(byte).collect();
                if sock.write_all(&chunk).await.is_err() {
                    break; // the client hung up, as it should
                }
                sent += chunk.len();
            }
            sent
        });
        let r = crate::webdav::http()
            .get(format!("http://{addr}/video.mov"))
            .header("Range", "bytes=3000000-")
            .send()
            .await
            .unwrap();
        let (bytes, total) = super::ranged_body(r, 3_000_000, 1 << 20).await.unwrap();
        assert_eq!(total, Some(SIZE as u64));
        assert_eq!(bytes.len(), 1 << 20);
        assert!(bytes.iter().enumerate().all(|(i, b)| *b == byte(3_000_000 + i)));
        let sent = server.await.unwrap();
        assert!(sent < SIZE, "the whole file was sent ({sent} bytes)");
    }
}
