//! Two-way sync pairs (experimental "sync", ADR-059): a local folder and a remote folder kept the
//! same both ways.
//!
//! - A run lists both sides and compares each file with how it was after the last run (the
//!   *base*, `<config>/sync/<id>.json`): changed on one side → copied to the other; new on one side
//!   → copied; changed on both → **both kept** (the newer keeps the name, the other becomes
//!   `name (conflict 2026-12-02).ext` on both sides); deleted on one side → **waits for the
//!   user's OK** (`pending`), then deleted on the other side (local files go to the Trash) or
//!   copied back.
//! - Local files are never overwritten or deleted for good (ADR-006): a newer server version is
//!   downloaded beside the old one, the old one goes to the Trash, then the new one takes its name.
//! - Triggers per pair: changes in the local folder (watcher, runs 5 s after the last change),
//!   every N minutes, daily times ("08:00"), and Sync now. They run while the window is hidden to
//!   the tray; sleeping timers and the watcher cost nothing between runs (ADR-057).
//! - A run is a `Job` ("sync") in the activity card. Files only: empty folders aren't synced.
//! - Pairs live in `<config>/sync-pairs.json`, per device (they point at local folders).

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use futures::StreamExt;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::jobs::Job;
use crate::provider::Remote;
use crate::state::AppState;
use crate::transfer::SKIP_NAMES;
use crate::util::safe_rel;

/// Quiet time after the last local change before a run.
const SETTLE: Duration = Duration::from_secs(5);
/// Names a run writes while it works (temporary downloads); never synced, never trigger a run.
const TEMP_MARK: &str = ".nxsync-";

/// One pair. Mirrors `SyncPair` in `src/types.ts`.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Pair {
    pub id: String,
    pub name: String,
    pub local: String,
    pub account: String,
    pub bucket: String,
    /// Remote folder, "" or ending in "/".
    pub prefix: String,
    /// Paused pairs only run with Sync now.
    pub enabled: bool,
    /// Run when files change in the local folder.
    pub on_change: bool,
    /// Run every N minutes (0 = off): picks up changes on the server.
    pub every_min: u32,
    /// Daily run times, "HH:MM" in local time.
    pub at: Vec<String>,
    /// Which way files go (rules).
    pub direction: Direction,
    /// Deletions on one side are applied to the other without asking (false = they wait for an OK).
    pub auto_delete: bool,
    /// Names (or `*`/`?` patterns) never synced, files or folders, case-insensitive; a pattern
    /// with `/` matches the path from the pair's top ("build/*").
    pub skip: Vec<String>,
}

/// Which way a pair moves files.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Direction {
    /// Changes go both ways.
    #[default]
    Both,
    /// This computer → server only: the server copy follows the local folder, the local folder is
    /// never changed.
    Up,
    /// Server → this computer only: the local copy follows the server, the server is never changed.
    Down,
}

/// Size and a change tag: local = modified time (ms); remote = the server's hash or modified time.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Stamp {
    pub size: u64,
    pub tag: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Base {
    pub l: Stamp,
    pub r: Stamp,
}

/// A deletion waiting for the user: `side` is where it would happen ("local" / "remote").
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Pending {
    pub rel: String,
    pub side: String,
    pub size: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Last {
    pub at: i64,
    pub text: String,
    pub ok: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
struct PairState {
    base: BTreeMap<String, Base>,
    pending: Vec<Pending>,
    last: Option<Last>,
}

/// A pair with its status, for the UI. Mirrors `SyncPairView` in `src/types.ts`.
#[derive(Serialize, Clone)]
pub struct PairView {
    #[serde(flatten)]
    pub pair: Pair,
    pub last: Option<Last>,
    pub pending: Vec<Pending>,
    pub running: bool,
}

// ---------- the plan ----------

/// What a run does with one path.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Act {
    /// Same on both sides already (or both unchanged): just remember it.
    Keep,
    Upload,
    Download,
    /// Changed on both sides: keep both; `local_newer` keeps the local one under the name.
    Conflict {
        local_newer: bool,
    },
    /// Gone locally, unchanged on the server: delete on the server, once the user agrees.
    DeleteRemote,
    /// Gone from the server, unchanged here: move to the Trash, once the user agrees.
    DeleteLocal,
    /// Gone from both sides: forget it.
    Forget,
    /// Left alone by a one-way pair (the side it may not change); the base stays as it was.
    Ignore,
}

/// One side's view of a file: its stamp and modified time (ms, for "newer").
pub type Seen = BTreeMap<String, (Stamp, i64)>;

/// Decides each path from the two listings and the base (see the module docs).
pub fn plan(local: &Seen, remote: &Seen, base: &BTreeMap<String, Base>) -> Vec<(String, Act)> {
    let rels: std::collections::BTreeSet<&String> = local.keys().chain(remote.keys()).chain(base.keys()).collect();
    let mut out = vec![];
    for rel in rels {
        let (l, r, b) = (local.get(rel), remote.get(rel), base.get(rel));
        let act = match (l, r, b) {
            (Some((l, lm)), Some((r, rm)), None) => {
                if l.size == r.size {
                    Act::Keep
                } else {
                    Act::Conflict { local_newer: lm >= rm }
                }
            }
            (Some((l, lm)), Some((r, rm)), Some(b)) => match (*l != b.l, *r != b.r) {
                (false, false) => Act::Keep,
                (true, false) => Act::Upload,
                (false, true) => Act::Download,
                (true, true) => Act::Conflict { local_newer: lm >= rm },
            },
            (Some(_), None, None) => Act::Upload,
            (Some((l, _)), None, Some(b)) => {
                if *l != b.l {
                    Act::Upload // changed here after the server deleted it: keep it
                } else {
                    Act::DeleteLocal
                }
            }
            (None, Some(_), None) => Act::Download,
            (None, Some((r, _)), Some(b)) => {
                if *r != b.r {
                    Act::Download
                } else {
                    Act::DeleteRemote
                }
            }
            (None, None, Some(_)) => Act::Forget,
            (None, None, None) => continue,
        };
        out.push((rel.clone(), act));
    }
    out
}

/// `name (conflict 2026-12-02).ext` beside `rel`, free on both sides.
fn conflict_rel(rel: &str, taken: impl Fn(&str) -> bool) -> String {
    let (dir, name) = match rel.rfind('/') {
        Some(i) => (&rel[..=i], &rel[i + 1..]),
        None => ("", rel),
    };
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name, ""),
    };
    let day = chrono::Local::now().format("%Y-%m-%d");
    let first = format!("{dir}{stem} (conflict {day}){ext}");
    if !taken(&first) {
        return first;
    }
    (2..).map(|n| format!("{dir}{stem} (conflict {day} {n}){ext}")).find(|c| !taken(c)).unwrap()
}

/// A one-way pair never changes its source side: what would change it is ignored, and the source
/// wins where both changed or the copy lost a file.
pub fn one_way(acts: Vec<(String, Act)>, d: Direction) -> Vec<(String, Act)> {
    acts.into_iter()
        .map(|(rel, a)| {
            let a = match (d, a) {
                (Direction::Both, a) => a,
                (Direction::Up, Act::Download) | (Direction::Down, Act::Upload) => Act::Ignore,
                (Direction::Up, Act::Conflict { .. } | Act::DeleteLocal) => Act::Upload,
                (Direction::Down, Act::Conflict { .. } | Act::DeleteRemote) => Act::Download,
                (_, a) => a,
            };
            (rel, a)
        })
        .collect()
}

/// The pair's skip rules, lowercased, ready for `skipped`.
fn skip_rules(p: &Pair) -> Vec<Vec<char>> {
    p.skip
        .iter()
        .map(|s| s.trim().trim_matches('/').to_lowercase())
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().collect())
        .collect()
}

/// Whether `rel` ("a/b/c.txt") is skipped: a rule without `/` matches any one name on the way,
/// a rule with `/` the path from the top (or a folder above it).
fn skipped(rules: &[Vec<char>], rel: &str) -> bool {
    if rules.is_empty() {
        return false;
    }
    let rel = rel.to_lowercase();
    let parts: Vec<&str> = rel.split('/').collect();
    rules.iter().any(|r| {
        if r.contains(&'/') {
            (1..=parts.len()).any(|n| crate::search::glob(r, &parts[..n].join("/").chars().collect::<Vec<_>>()))
        } else {
            parts.iter().any(|n| crate::search::glob(r, &n.chars().collect::<Vec<_>>()))
        }
    })
}

// ---------- storage ----------

static DIR: OnceLock<PathBuf> = OnceLock::new();
/// Pairs being run right now.
static RUNNING: Mutex<Option<HashSet<String>>> = Mutex::new(None);
/// One scheduler task per pair.
static TASKS: Mutex<Option<HashMap<String, tauri::async_runtime::JoinHandle<()>>>> = Mutex::new(None);

fn dir() -> PathBuf {
    DIR.get().cloned().unwrap_or_else(|| std::env::temp_dir().join("noexplorer-sync"))
}

fn read<T: for<'de> Deserialize<'de> + Default>(p: &Path) -> T {
    std::fs::read(p).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

/// Writes through a temp file, so a crash never leaves half a file.
fn write<T: Serialize>(p: &Path, v: &T) -> Result<(), String> {
    if let Some(d) = p.parent() {
        std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    let tmp = p.with_extension("tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(v).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    std::fs::rename(tmp, p).map_err(|e| e.to_string())
}

pub fn pairs() -> Vec<Pair> {
    read(&dir().join("sync-pairs.json"))
}

fn save_pairs(list: &[Pair]) -> Result<(), String> {
    write(&dir().join("sync-pairs.json"), &list)
}

fn state_path(id: &str) -> PathBuf {
    dir().join("sync").join(format!("{}.json", safe_rel(id).to_string_lossy()))
}

fn load_state(id: &str) -> PairState {
    read(&state_path(id))
}

fn is_running(id: &str) -> bool {
    RUNNING.lock().unwrap().as_ref().is_some_and(|s| s.contains(id))
}

fn view(p: Pair) -> PairView {
    let st = load_state(&p.id);
    let running = is_running(&p.id);
    PairView { pair: p, last: st.last, pending: st.pending, running }
}

// ---------- listing ----------

fn ms(t: SystemTime) -> i64 {
    t.duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn skip_name(name: &str) -> bool {
    SKIP_NAMES.contains(&name) || name.contains(TEMP_MARK) || name.ends_with(".part")
}

/// Files below `root` (relative, "/"-separated), without junk, links and our temp files.
fn walk(root: &Path, rules: &[Vec<char>]) -> Result<Seen, String> {
    if !root.is_dir() {
        return Err(format!("{} isn't there (an unplugged disk?)", root.display()));
    }
    let rel_of = |p: &Path| {
        p.strip_prefix(root)
            .ok()
            .map(|r| r.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/"))
    };
    let mut out = Seen::new();
    // Skipped folders are pruned, not walked.
    let entries = walkdir::WalkDir::new(root).follow_links(false).into_iter().filter_entry(|e| {
        e.depth() == 0
            || !(skip_name(&e.file_name().to_string_lossy()) || rel_of(e.path()).is_some_and(|r| skipped(rules, &r)))
    });
    for e in entries {
        let e = e.map_err(|e| e.to_string())?;
        if !e.file_type().is_file() {
            continue;
        }
        let Some(rel) = rel_of(e.path()) else { continue };
        let md = e.metadata().map_err(|e| e.to_string())?;
        out.insert(rel, local_stamp(&md));
    }
    Ok(out)
}

fn local_stamp(md: &std::fs::Metadata) -> (Stamp, i64) {
    let m = md.modified().map(ms).unwrap_or(0);
    (Stamp { size: md.len(), tag: m.to_string() }, m)
}

async fn list_remote(remote: &Remote, p: &Pair) -> Result<Seen, String> {
    let rules = skip_rules(p);
    let mut out = Seen::new();
    for e in remote.list_files(&p.bucket, &p.prefix).await? {
        let Some(rel) = e.key.strip_prefix(&p.prefix) else { continue };
        if e.dir || rel.is_empty() || rel.ends_with('/') || rel.split('/').any(skip_name) || skipped(&rules, rel) {
            continue;
        }
        let m = e.modified.unwrap_or(0);
        let tag = e.hash.clone().unwrap_or_else(|| m.to_string());
        out.insert(rel.to_string(), (Stamp { size: e.size, tag }, m));
    }
    Ok(out)
}

// ---------- a run ----------

/// Moves a local file to the Trash (tests: to a folder of their own, not the user's Trash).
#[cfg(not(test))]
fn trash(p: &Path) -> Result<(), String> {
    crate::trash::to_trash(p)
}

#[cfg(test)]
fn trash(p: &Path) -> Result<(), String> {
    let to = dir().join("test-trash").join(uuid::Uuid::new_v4().simple().to_string());
    std::fs::create_dir_all(&to).map_err(|e| e.to_string())?;
    std::fs::rename(p, to.join(p.file_name().unwrap())).map_err(|e| e.to_string())
}

/// What happened to one path in a run.
enum Done {
    /// In sync now; the local stamp as it is now (None: read it from the listing).
    Synced(Option<Stamp>),
    Failed,
}

/// Downloads `key` to `path` without ever overwriting: through a temp file beside it, the old
/// file (if any, and still as listed) to the Trash, then the new one into its place.
async fn download_into(
    remote: &Remote,
    bucket: &str,
    key: &str,
    path: &Path,
    expect: Option<&Stamp>,
    job: &Job,
) -> Result<Stamp, String> {
    let dir = path.parent().ok_or("No folder")?;
    tokio::fs::create_dir_all(dir).await.map_err(|e| e.to_string())?;
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let tmp = dir.join(format!("{TEMP_MARK}{}-{name}", uuid::Uuid::new_v4().simple()));
    if let Err(e) = remote.download_file(bucket, key, &tmp, job).await {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Err(e);
    }
    if let Ok(md) = std::fs::metadata(path) {
        // Changed again while downloading: leave both alone, the next run sees a conflict.
        if expect.is_some_and(|s| local_stamp(&md).0 != *s) {
            let _ = tokio::fs::remove_file(&tmp).await;
            return Err("changed on this computer during the sync; next run".into());
        }
        let old = path.to_path_buf();
        if let Err(e) = tokio::task::spawn_blocking(move || trash(&old)).await.map_err(|e| e.to_string())? {
            let _ = tokio::fs::remove_file(&tmp).await;
            return Err(e);
        }
    }
    tokio::fs::rename(&tmp, path).await.map_err(|e| e.to_string())?;
    Ok(local_stamp(&std::fs::metadata(path).map_err(|e| e.to_string())?).0)
}

async fn upload(remote: &Remote, p: &Pair, root: &Path, rel: &str, job: &Job) -> Result<(), String> {
    let path = root.join(safe_rel(rel));
    let size = std::fs::metadata(&path).map_err(|e| e.to_string())?.len();
    remote.upload_file(&p.bucket, &format!("{}{rel}", p.prefix), &path, size, job).await
}

/// Both copies of a file changed on both sides end up on both sides (see the module docs).
async fn conflict(
    remote: &Remote,
    p: &Pair,
    root: &Path,
    rel: &str,
    copy: &str,
    local_newer: bool,
    job: &Job,
) -> Result<(), String> {
    let main = root.join(safe_rel(rel));
    let side = root.join(safe_rel(copy));
    if local_newer {
        // The server's version becomes the copy, here and there; ours keeps the name.
        download_into(remote, &p.bucket, &format!("{}{rel}", p.prefix), &side, None, job).await?;
        upload(remote, p, root, copy, job).await?;
        upload(remote, p, root, rel, job).await
    } else {
        // Ours becomes the copy (renamed, not removed); the server's takes the name here.
        tokio::fs::rename(&main, &side).await.map_err(|e| e.to_string())?;
        upload(remote, p, root, copy, job).await?;
        download_into(remote, &p.bucket, &format!("{}{rel}", p.prefix), &main, None, job).await.map(|_| ())
    }
}

/// One sync run of pair `p`. Returns a one-line summary.
pub async fn run(app: &AppHandle, p: &Pair) -> Result<String, String> {
    {
        let mut r = RUNNING.lock().unwrap();
        if !r.get_or_insert_default().insert(p.id.clone()) {
            return Err("Already syncing".into());
        }
    }
    let _ = app.emit("sync", &p.id);
    let res = run_inner(app, p).await;
    RUNNING.lock().unwrap().get_or_insert_default().remove(&p.id);
    let mut st = load_state(&p.id);
    st.last = Some(Last {
        at: ms(SystemTime::now()),
        text: match &res {
            Ok(t) => t.clone(),
            Err(e) => e.clone(),
        },
        ok: res.is_ok(),
    });
    let _ = write(&state_path(&p.id), &st);
    let _ = app.emit("sync", &p.id);
    res
}

async fn run_inner(app: &AppHandle, p: &Pair) -> Result<String, String> {
    let remote = app.state::<AppState>().remote(Some(&p.account))?;
    let (a, pp) = (app.clone(), p.clone());
    // The run shows in the activity card only when it moves files: a quiet check every few
    // minutes shouldn't flash a job (or a toast) each time.
    let start: StartJob = Box::new(move |account| {
        let job = Job::new(&a, "sync", pp.name.clone(), account, &pp.bucket, &pp.prefix);
        *job.local_dir.lock().unwrap() = Some(pp.local.clone());
        *job.src_dir.lock().unwrap() = Some(pp.local.clone());
        let (tx, rx) = tokio::sync::oneshot::channel::<()>();
        job.clone().spawn(a, async move {
            let _ = rx.await;
        });
        (
            job,
            Box::new(move || {
                let _ = tx.send(());
            }),
        )
    });
    execute(&remote, p, start).await
}

/// Creates a run's job when it has files to move; calling the returned closure finishes the job.
type StartJob = Box<dyn FnOnce(&str) -> (Arc<Job>, Box<dyn FnOnce() + Send>) + Send>;

/// One run against `remote` (see the module docs).
async fn execute(remote: &Arc<Remote>, p: &Pair, start: StartJob) -> Result<String, String> {
    let root = PathBuf::from(&p.local);
    let (r2, rules) = (root.clone(), skip_rules(p));
    let local = tokio::task::spawn_blocking(move || walk(&r2, &rules)).await.map_err(|e| e.to_string())??;
    let listed = list_remote(remote, p).await?;
    let mut st = load_state(&p.id);
    let acts = one_way(plan(&local, &listed, &st.base), p.direction);

    let moving: Vec<&(String, Act)> =
        acts.iter().filter(|(_, a)| matches!(a, Act::Upload | Act::Download | Act::Conflict { .. })).collect();
    let (job, finish) = if moving.is_empty() {
        (Arc::new(Job::untracked("sync", p.name.clone(), "", "", "")), Box::new(|| ()) as Box<dyn FnOnce() + Send>)
    } else {
        start(remote.account())
    };
    let size_of = |rel: &str, a: &Act| match a {
        Act::Upload => local.get(rel).map_or(0, |x| x.0.size),
        Act::Download => listed.get(rel).map_or(0, |x| x.0.size),
        _ => local.get(rel).map_or(0, |x| x.0.size) * 2 + listed.get(rel).map_or(0, |x| x.0.size),
    };
    job.files_total.store(moving.len() as u64, Ordering::Relaxed);
    job.bytes_total.store(moving.iter().map(|(r, a)| size_of(r, a)).sum(), Ordering::Relaxed);

    // Conflict copies get their names up front, so two conflicts can't pick the same one.
    let mut taken: HashSet<String> = local.keys().chain(listed.keys()).cloned().collect();
    let mut copies: HashMap<String, String> = HashMap::new();
    for (rel, _) in moving.iter().filter(|(_, a)| matches!(a, Act::Conflict { .. })) {
        let c = conflict_rel(rel, |n| taken.contains(n) || root.join(safe_rel(n)).exists());
        taken.insert(c.clone());
        copies.insert(rel.clone(), c);
    }

    let results: Mutex<HashMap<String, Done>> = Mutex::default();
    futures::stream::iter(moving.iter())
        .for_each_concurrent(remote.file_concurrency(), |(rel, act)| {
            let (job, results, root, local, copies) = (&job, &results, &root, &local, &copies);
            async move {
                if job.cancelled() {
                    return;
                }
                let out = match *act {
                    Act::Upload => upload(remote, p, root, rel, job).await.map(|()| None),
                    Act::Download => {
                        let path = root.join(safe_rel(rel));
                        let key = format!("{}{rel}", p.prefix);
                        download_into(remote, &p.bucket, &key, &path, local.get(rel).map(|x| &x.0), job).await.map(Some)
                    }
                    Act::Conflict { local_newer } => {
                        conflict(remote, p, root, rel, &copies[rel], local_newer, job).await.map(|()| None)
                    }
                    _ => Ok(None),
                };
                let done = match out {
                    Ok(s) => {
                        job.files_done.fetch_add(1, Ordering::Relaxed);
                        Done::Synced(s)
                    }
                    Err(e) => {
                        if !job.cancelled() {
                            job.fail(rel, e);
                        }
                        Done::Failed
                    }
                };
                results.lock().unwrap().insert(rel.clone(), done);
            }
        })
        .await;
    let cancelled = job.cancelled();

    // New base: what is in sync now. Uploaded files take the server's new tag from a fresh listing.
    let fresh = if moving.is_empty() { listed.clone() } else { list_remote(remote, p).await.unwrap_or_default() };
    let results = results.into_inner().unwrap();
    let now_local = |rel: &str| std::fs::metadata(root.join(safe_rel(rel))).ok().map(|m| local_stamp(&m).0);
    let mut pending = vec![];
    let (mut up, mut down, mut conflicts, mut failed) = (0, 0, 0, 0);
    for (rel, act) in &acts {
        match act {
            Act::Keep => {
                if let (Some(l), Some(r)) = (local.get(rel), listed.get(rel)) {
                    st.base.insert(rel.clone(), Base { l: l.0.clone(), r: r.0.clone() });
                }
            }
            Act::Forget => {
                st.base.remove(rel);
            }
            Act::Ignore => {}
            Act::DeleteLocal => {
                pending.push(Pending { rel: rel.clone(), side: "local".into(), size: local[rel].0.size })
            }
            Act::DeleteRemote => {
                pending.push(Pending { rel: rel.clone(), side: "remote".into(), size: listed[rel].0.size })
            }
            Act::Upload | Act::Download | Act::Conflict { .. } => match results.get(rel) {
                Some(Done::Synced(after)) => {
                    let mut names = vec![rel.clone()];
                    if let Some(c) = copies.get(rel) {
                        names.push(c.clone());
                    }
                    for n in names {
                        // Uploads keep the stamp they were listed with: a change made during the
                        // upload stays a change for the next run.
                        let l = match (act, &n == rel) {
                            (Act::Upload, true) => local.get(rel).map(|x| x.0.clone()),
                            (Act::Download, true) => after.clone(),
                            _ => now_local(&n),
                        };
                        if let (Some(l), Some(r)) = (l, fresh.get(&n)) {
                            st.base.insert(n, Base { l, r: r.0.clone() });
                        }
                    }
                    match act {
                        Act::Upload => up += 1,
                        Act::Download => down += 1,
                        _ => conflicts += 1,
                    }
                }
                _ => failed += 1,
            },
        }
    }
    st.pending = pending;
    finish();
    write(&state_path(&p.id), &st)?;
    if cancelled {
        return Err("Stopped".into());
    }
    // Automatic deletions, unless it looks like a whole side went missing: those still wait.
    let mut deleted = 0;
    if p.auto_delete && !st.pending.is_empty() && !mass_delete(&st.pending, local.len(), listed.len()) {
        resolve_inner(remote, p, true).await?;
        deleted = std::mem::take(&mut st.pending).len();
    }
    let mut parts = vec![];
    if up > 0 {
        parts.push(format!("↑ {up}"));
    }
    if down > 0 {
        parts.push(format!("↓ {down}"));
    }
    if conflicts > 0 {
        parts.push(format!("{conflicts} kept as two copies"));
    }
    if deleted > 0 {
        parts.push(format!("{deleted} deleted"));
    }
    if !st.pending.is_empty() {
        parts.push(match st.pending.len() {
            1 => "1 deletion waits for you".to_string(),
            n => format!("{n} deletions wait for you"),
        });
    }
    if failed > 0 {
        return Err(format!(
            "{failed} files failed{}",
            if parts.is_empty() { String::new() } else { format!(" ({})", parts.join(", ")) }
        ));
    }
    Ok(if parts.is_empty() { format!("Up to date ({} files)", local.len()) } else { parts.join(", ") })
}

/// More than half of a side's files (and over 20) at once: a disk or folder that went missing
/// rather than files someone deleted, so automatic deletion holds them for the user.
fn mass_delete(pending: &[Pending], local: usize, remote: usize) -> bool {
    let on = |side: &str, total: usize| {
        let n = pending.iter().filter(|x| x.side == side).count();
        n > 20 && n * 2 > total
    };
    on("local", local) || on("remote", remote)
}

/// Applies the waiting deletions (`delete`), or copies those files back to where they were deleted.
async fn resolve_inner(remote: &Remote, p: &Pair, delete: bool) -> Result<(), String> {
    let mut st = load_state(&p.id);
    let pending = std::mem::take(&mut st.pending);
    if delete {
        let keys: Vec<String> =
            pending.iter().filter(|x| x.side == "remote").map(|x| format!("{}{}", p.prefix, x.rel)).collect();
        if !keys.is_empty() {
            remote.delete(&p.bucket, keys, None).await?;
        }
        let root = PathBuf::from(&p.local);
        let locals: Vec<PathBuf> =
            pending.iter().filter(|x| x.side == "local").map(|x| root.join(safe_rel(&x.rel))).collect();
        tokio::task::spawn_blocking(move || locals.iter().try_for_each(|l| trash(l)))
            .await
            .map_err(|e| e.to_string())??;
    }
    // Deleted: nothing left to remember. Kept: forgetting the base makes the next run copy them back.
    for x in &pending {
        st.base.remove(&x.rel);
    }
    write(&state_path(&p.id), &st)
}

// ---------- scheduling ----------

/// When the next timed run is due: every N minutes or the next daily time, whichever comes first.
fn next_due(p: &Pair, now: chrono::DateTime<chrono::Local>) -> Option<chrono::DateTime<chrono::Local>> {
    use chrono::{Duration as D, NaiveTime, TimeZone};
    let every = (p.every_min > 0).then(|| now + D::minutes(p.every_min as i64));
    let daily =
        p.at.iter()
            .filter_map(|t| NaiveTime::parse_from_str(t.trim(), "%H:%M").ok())
            .filter_map(|t| {
                let today = chrono::Local.from_local_datetime(&now.date_naive().and_time(t)).earliest()?;
                Some(if today > now { today } else { today + D::days(1) })
            })
            .min();
    [every, daily].into_iter().flatten().min()
}

fn sync_on(app: &AppHandle) -> bool {
    app.state::<AppState>().settings().general.experimental.sync
}

/// The scheduler of one pair: waits for a local change, a timer or nothing, then runs.
async fn schedule(app: AppHandle, p: Pair) {
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<()>();
    let _watcher = if p.on_change {
        use notify::{RecursiveMode, Watcher};
        let mut w = notify::recommended_watcher(move |ev: notify::Result<notify::Event>| {
            let Ok(ev) = ev else { return };
            let ours = ev.paths.iter().all(|x| x.file_name().is_some_and(|n| skip_name(&n.to_string_lossy())));
            if !ours && !matches!(ev.kind, notify::EventKind::Access(_)) {
                let _ = tx.send(());
            }
        })
        .ok();
        if let Some(w) = w.as_mut() {
            let _ = w.watch(Path::new(&p.local), RecursiveMode::Recursive);
        }
        w
    } else {
        None
    };
    // A run at start catches up with what changed while the app was closed.
    let mut due_now = true;
    loop {
        if !due_now {
            let wait = next_due(&p, chrono::Local::now())
                .map(|t| (t - chrono::Local::now()).to_std().unwrap_or_default())
                .unwrap_or(Duration::from_secs(60 * 60 * 24 * 365));
            tokio::select! {
                _ = tokio::time::sleep(wait) => {}
                Some(()) = rx.recv() => {
                    // Wait until the folder has been quiet for a moment.
                    while let Ok(Some(())) = tokio::time::timeout(SETTLE, rx.recv()).await {}
                }
            }
        }
        due_now = false;
        if sync_on(&app) && p.enabled {
            let _ = run(&app, &p).await;
        }
        // Our own downloads changed the folder: those events aren't news.
        tokio::time::sleep(Duration::from_millis(500)).await;
        while rx.try_recv().is_ok() {}
    }
}

/// (Re)starts every pair's scheduler, or stops them all when the experiment is off.
pub fn restart(app: &AppHandle) {
    let mut tasks = TASKS.lock().unwrap();
    let tasks = tasks.get_or_insert_default();
    for (_, t) in tasks.drain() {
        t.abort();
    }
    if !sync_on(app) {
        return;
    }
    for p in pairs().into_iter().filter(|p| p.enabled) {
        let id = p.id.clone();
        tasks.insert(id, tauri::async_runtime::spawn(schedule(app.clone(), p)));
    }
}

pub fn init(app: &AppHandle) {
    if let Ok(d) = app.path().app_config_dir() {
        let _ = DIR.set(d);
    }
    restart(app);
}

// ---------- commands ----------

#[tauri::command]
pub fn sync_pairs() -> Vec<PairView> {
    pairs().into_iter().map(view).collect()
}

/// Adds or updates a pair (matched by id; a new id when empty) and restarts the schedulers.
#[tauri::command]
pub fn sync_save(app: AppHandle, mut pair: Pair) -> Result<Vec<PairView>, String> {
    if pair.local.trim().is_empty() || !Path::new(&pair.local).is_dir() {
        return Err("Pick a folder on this computer".into());
    }
    if pair.account.is_empty() {
        return Err("Pick an account".into());
    }
    if !pair.prefix.is_empty() && !pair.prefix.ends_with('/') {
        pair.prefix.push('/');
    }
    if pair.id.is_empty() {
        pair.id = uuid::Uuid::new_v4().to_string();
    }
    let mut list = pairs();
    match list.iter_mut().find(|p| p.id == pair.id) {
        Some(slot) => {
            // A pair moved to other folders starts over: the old base describes other files.
            if (&slot.local, &slot.account, &slot.bucket, &slot.prefix)
                != (&pair.local, &pair.account, &pair.bucket, &pair.prefix)
            {
                let _ = std::fs::remove_file(state_path(&pair.id));
            }
            *slot = pair;
        }
        None => list.push(pair),
    }
    save_pairs(&list)?;
    restart(&app);
    Ok(sync_pairs())
}

#[tauri::command]
pub fn sync_remove(app: AppHandle, id: String) -> Result<Vec<PairView>, String> {
    let list: Vec<Pair> = pairs().into_iter().filter(|p| p.id != id).collect();
    save_pairs(&list)?;
    let _ = std::fs::remove_file(state_path(&id));
    restart(&app);
    Ok(sync_pairs())
}

/// Runs a pair now (also a paused one). Returns the run's summary.
#[tauri::command]
pub async fn sync_now(app: AppHandle, id: String) -> Result<String, String> {
    let p = pairs().into_iter().find(|p| p.id == id).ok_or("That sync pair no longer exists")?;
    run(&app, &p).await
}

/// Answers a pair's waiting deletions: `delete` = go ahead, otherwise copy them back. Then syncs.
#[tauri::command]
pub async fn sync_resolve(app: AppHandle, id: String, delete: bool) -> Result<String, String> {
    let p = pairs().into_iter().find(|p| p.id == id).ok_or("That sync pair no longer exists")?;
    if is_running(&id) {
        return Err("Wait for the running sync to finish".into());
    }
    let remote = app.state::<AppState>().remote(Some(&p.account))?;
    resolve_inner(&remote, &p, delete).await?;
    run(&app, &p).await
}

/// The experiment was switched on or off.
#[tauri::command]
pub fn sync_restart(app: AppHandle) {
    restart(&app);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(size: u64, tag: &str) -> (Stamp, i64) {
        (Stamp { size, tag: tag.into() }, tag.parse().unwrap_or(0))
    }

    fn seen(items: &[(&str, (Stamp, i64))]) -> Seen {
        items.iter().map(|(k, v)| (k.to_string(), v.clone())).collect()
    }

    #[test]
    fn one_way_never_changes_the_source() {
        let acts = |d| {
            one_way(
                vec![
                    ("d".into(), Act::Download),
                    ("u".into(), Act::Upload),
                    ("c".into(), Act::Conflict { local_newer: false }),
                    ("dl".into(), Act::DeleteLocal),
                    ("dr".into(), Act::DeleteRemote),
                ],
                d,
            )
            .into_iter()
            .map(|(_, a)| a)
            .collect::<Vec<_>>()
        };
        use Act::*;
        assert_eq!(acts(Direction::Up), vec![Ignore, Upload, Upload, Upload, DeleteRemote]);
        assert_eq!(acts(Direction::Down), vec![Download, Ignore, Download, DeleteLocal, Download]);
        assert_eq!(acts(Direction::Both)[2], Conflict { local_newer: false });
    }

    #[test]
    fn skip_rules_match_names_and_paths() {
        let p = Pair {
            skip: vec!["*.TMP".into(), "node_modules".into(), "build/*".into(), " ".into()],
            ..Default::default()
        };
        let r = skip_rules(&p);
        assert!(skipped(&r, "a/x.tmp"));
        assert!(skipped(&r, "web/node_modules/react/index.js"));
        assert!(skipped(&r, "build/out.bin"));
        assert!(!skipped(&r, "src/build/out.bin"));
        assert!(!skipped(&r, "notes.txt"));
        assert!(!skipped(&[], "x.tmp"));
        let pend = |n: usize| {
            (0..n).map(|i| Pending { rel: i.to_string(), side: "local".into(), size: 0 }).collect::<Vec<_>>()
        };
        assert!(!mass_delete(&pend(20), 20, 0));
        assert!(mass_delete(&pend(21), 30, 0));
        assert!(!mass_delete(&pend(21), 100, 0));
    }

    #[test]
    fn plans_follow_the_three_way_rules() {
        let b = |l: (Stamp, i64), r: (Stamp, i64)| Base { l: l.0, r: r.0 };
        let base: BTreeMap<String, Base> = [
            ("same", b(s(1, "10"), s(1, "a"))),
            ("local-edit", b(s(1, "10"), s(1, "a"))),
            ("remote-edit", b(s(1, "10"), s(1, "a"))),
            ("both-edit", b(s(1, "10"), s(1, "a"))),
            ("gone-local", b(s(1, "10"), s(1, "a"))),
            ("gone-remote", b(s(1, "10"), s(1, "a"))),
            ("gone-remote-but-edited", b(s(1, "10"), s(1, "a"))),
            ("gone-both", b(s(1, "10"), s(1, "a"))),
        ]
        .into_iter()
        .map(|(k, v)| (k.to_string(), v))
        .collect();
        let local = seen(&[
            ("same", s(1, "10")),
            ("local-edit", s(2, "20")),
            ("remote-edit", s(1, "10")),
            ("both-edit", s(2, "30")),
            ("gone-remote", s(1, "10")),
            ("gone-remote-but-edited", s(3, "40")),
            ("new-local", s(5, "50")),
            ("new-both-same", s(7, "60")),
            ("new-both-differ", s(7, "60")),
        ]);
        let remote = seen(&[
            ("same", s(1, "a")),
            ("local-edit", s(1, "a")),
            ("remote-edit", s(2, "b")),
            ("both-edit", s(3, "c")),
            ("gone-local", s(1, "a")),
            ("new-remote", s(5, "d")),
            ("new-both-same", s(7, "e")),
            ("new-both-differ", s(8, "99")),
        ]);
        let got: BTreeMap<String, Act> = plan(&local, &remote, &base).into_iter().collect();
        assert_eq!(got["same"], Act::Keep);
        assert_eq!(got["local-edit"], Act::Upload);
        assert_eq!(got["remote-edit"], Act::Download);
        assert_eq!(got["both-edit"], Act::Conflict { local_newer: true });
        assert_eq!(got["gone-local"], Act::DeleteRemote);
        assert_eq!(got["gone-remote"], Act::DeleteLocal);
        assert_eq!(got["gone-remote-but-edited"], Act::Upload);
        assert_eq!(got["gone-both"], Act::Forget);
        assert_eq!(got["new-local"], Act::Upload);
        assert_eq!(got["new-remote"], Act::Download);
        assert_eq!(got["new-both-same"], Act::Keep);
        assert_eq!(got["new-both-differ"], Act::Conflict { local_newer: false });
    }

    #[test]
    fn conflict_names_are_free() {
        let day = chrono::Local::now().format("%Y-%m-%d").to_string();
        assert_eq!(conflict_rel("a/b.txt", |_| false), format!("a/b (conflict {day}).txt"));
        let first = format!("Makefile (conflict {day})");
        assert_eq!(conflict_rel("Makefile", |n| n == first), format!("Makefile (conflict {day} 2)"));
    }

    #[test]
    fn next_due_picks_the_earliest() {
        use chrono::TimeZone;
        let now = chrono::Local.with_ymd_and_hms(2026, 12, 2, 7, 30, 0).unwrap();
        let mut p = Pair { every_min: 0, at: vec!["08:00".into(), "06:00".into()], ..Default::default() };
        assert_eq!(next_due(&p, now).unwrap(), chrono::Local.with_ymd_and_hms(2026, 12, 2, 8, 0, 0).unwrap());
        p.every_min = 15;
        assert_eq!(next_due(&p, now).unwrap(), chrono::Local.with_ymd_and_hms(2026, 12, 2, 7, 45, 0).unwrap());
        p.at = vec!["07:00".into()];
        p.every_min = 0;
        assert_eq!(next_due(&p, now).unwrap(), chrono::Local.with_ymd_and_hms(2026, 12, 3, 7, 0, 0).unwrap());
        assert_eq!(next_due(&Pair::default(), now), None);
    }

    /// End to end against a WebDAV server (`rclone serve webdav <empty dir> --addr 127.0.0.1:8092`):
    /// `NOEXPLORER_TEST_DAV_URL=http://127.0.0.1:8092 NOEXPLORER_TEST_DAV_USER=… NOEXPLORER_TEST_DAV_PASS=…
    /// cargo test sync_roundtrip -- --ignored --nocapture`.
    #[tokio::test]
    #[ignore]
    async fn sync_roundtrip() {
        use crate::config::{Profile, ProviderKind};
        let env = |k: &str| std::env::var(k).unwrap();
        let work = std::env::temp_dir().join(format!("nx-sync-{}", uuid::Uuid::new_v4().simple()));
        let _ = DIR.set(work.join("config"));
        let p = Profile {
            id: "dav".into(),
            kind: ProviderKind::Webdav,
            endpoint: env("NOEXPLORER_TEST_DAV_URL"),
            access_key: env("NOEXPLORER_TEST_DAV_USER"),
            secret_key: env("NOEXPLORER_TEST_DAV_PASS"),
            ..Default::default()
        };
        let remote = Arc::new(Remote::new(&p));
        let prefix = format!("sync-{}/", uuid::Uuid::new_v4().simple());
        let root = work.join("local");
        std::fs::create_dir_all(root.join("sub")).unwrap();
        let pair = Pair {
            id: "t".into(),
            name: "t".into(),
            local: root.to_string_lossy().into(),
            account: "dav".into(),
            bucket: "Files".into(),
            prefix: prefix.clone(),
            enabled: true,
            ..Default::default()
        };
        let job = Job::untracked("t", "t".into(), "", "", "");
        let put_remote = |rel: &str, body: &[u8]| {
            let f = work.join(format!("up-{}", uuid::Uuid::new_v4().simple()));
            std::fs::write(&f, body).unwrap();
            let (remote, key, n) = (remote.clone(), format!("{prefix}{rel}"), body.len() as u64);
            let job = Job::untracked("t", "t".into(), "", "", "");
            async move { remote.upload_file("Files", &key, &f, n, &job).await.unwrap() }
        };
        let read_remote = |rel: &str| {
            let f = work.join(format!("down-{}", uuid::Uuid::new_v4().simple()));
            let (remote, key) = (remote.clone(), format!("{prefix}{rel}"));
            let job = Job::untracked("t", "t".into(), "", "", "");
            async move {
                remote.download_file("Files", &key, &f, &job).await.ok()?;
                std::fs::read(&f).ok()
            }
        };
        let run = || {
            let (remote, pair) = (remote.clone(), pair.clone());
            async move {
                let start: StartJob =
                    Box::new(|_| (Arc::new(Job::untracked("sync", "t".into(), "", "", "")), Box::new(|| ())));
                let r = execute(&remote, &pair, start).await;
                println!("run: {r:?}");
                r.unwrap()
            }
        };
        let _ = &job;

        // 1. First sync: new files on each side go across.
        std::fs::write(root.join("a.txt"), b"local a").unwrap();
        std::fs::write(root.join("sub/b.txt"), b"local b").unwrap();
        put_remote("r.txt", b"remote r").await;
        run().await;
        assert_eq!(read_remote("a.txt").await.unwrap(), b"local a");
        assert_eq!(read_remote("sub/b.txt").await.unwrap(), b"local b");
        assert_eq!(std::fs::read(root.join("r.txt")).unwrap(), b"remote r");
        assert!(run().await.starts_with("Up to date"));

        // 2. One edit on each side: each goes the other way; the replaced local file is trashed.
        tokio::time::sleep(Duration::from_millis(1100)).await;
        std::fs::write(root.join("a.txt"), b"local a v2").unwrap();
        put_remote("r.txt", b"remote r v2!").await;
        run().await;
        assert_eq!(read_remote("a.txt").await.unwrap(), b"local a v2");
        assert_eq!(std::fs::read(root.join("r.txt")).unwrap(), b"remote r v2!");
        assert_eq!(std::fs::read_dir(dir().join("test-trash")).unwrap().count(), 1);

        // 3. Both edited: both kept, on both sides.
        tokio::time::sleep(Duration::from_millis(1100)).await;
        put_remote("a.txt", b"server's a").await;
        tokio::time::sleep(Duration::from_millis(1100)).await;
        std::fs::write(root.join("a.txt"), b"newest a, here").unwrap();
        run().await;
        let day = chrono::Local::now().format("%Y-%m-%d");
        let copy = format!("a (conflict {day}).txt");
        assert_eq!(std::fs::read(root.join("a.txt")).unwrap(), b"newest a, here");
        assert_eq!(std::fs::read(root.join(&copy)).unwrap(), b"server's a");
        assert_eq!(read_remote("a.txt").await.unwrap(), b"newest a, here");
        assert_eq!(read_remote(&copy).await.unwrap(), b"server's a");
        assert!(run().await.starts_with("Up to date"));

        // 4. Deleted here: waits, then deleted on the server once agreed.
        std::fs::remove_file(root.join("sub/b.txt")).unwrap();
        assert!(run().await.contains("1 deletion waits"));
        assert!(read_remote("sub/b.txt").await.is_some(), "nothing deleted before the OK");
        resolve_inner(&remote, &pair, true).await.unwrap();
        assert!(read_remote("sub/b.txt").await.is_none());

        // 5. Deleted on the server, kept by the user: copied back.
        remote.delete("Files", vec![format!("{prefix}r.txt")], None).await.unwrap();
        assert!(run().await.contains("1 deletion waits"));
        assert!(root.join("r.txt").exists());
        resolve_inner(&remote, &pair, false).await.unwrap();
        run().await;
        assert_eq!(read_remote("r.txt").await.unwrap(), b"remote r v2!");
        assert!(run().await.starts_with("Up to date"));

        let all: Vec<String> = remote.list_files("Files", &prefix).await.unwrap().into_iter().map(|e| e.key).collect();
        remote.delete("Files", all, None).await.unwrap();
        std::fs::remove_dir_all(&work).unwrap();
    }
}
