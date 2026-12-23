//! Sync pairs (experimental "sync", ADR-059): a local folder and a remote folder kept the same.
//!
//! - A run compares each file on both sides with how it was after the last run (the *base*,
//!   `<config>/sync/<id>.json`). Changed on one side → copied over. Changed on both → the copy
//!   edited last wins and the other is **put aside as a version**; identical content is no
//!   conflict at all. Deleted on one side → deleted on the other too, the copy put aside as a
//!   version. Nothing lands in the folder as "(conflict)", nothing asks; only a mass deletion
//!   (an unplugged disk looks like one) waits for the user (`pending`).
//! - Versions: on this computer they go into the pair's vault, compressed
//!   (`<config>/vault/<id>/`); on the server they are moved, on the server, into the pair's
//!   hidden `.noexplorer-versions/<day>/` folder. Kept 30 days (vault ≤ 2 GB); expired vault files
//!   go to the Trash, so a local file still never disappears for good (ADR-006).
//! - Choose what syncs (`Pair.modes`): a folder or file can be "only on the server" (the copy here
//!   goes to the Trash once the server copy is known to match; it shows as ☁ in the left pane) or
//!   "only on this computer" (never uploaded; a copy on the server is put aside as a version).
//!   A folder's setting holds for everything inside it (the outermost one on a path counts).
//! - Speed: a change here runs only the changed files (`scope`): one stat each and one listing
//!   per folder on the server, no full walk. Timers and anything bigger run the full comparison.
//! - Autosave and open files (`hold_back`): a file saved again soon after its upload waits for a
//!   pause (≤ 5 min); a file an app has open (a lock file beside it) isn't replaced or removed here.
//! - Local files are never overwritten: a newer server version is downloaded beside the file,
//!   the old one goes into the vault, then the new one takes its name.
//! - Triggers per pair: changes in the local folder (watcher, 2 s after the last change), every
//!   N minutes, daily times ("08:00"), at start and Sync now. They run while the window is hidden;
//!   sleeping timers and the watcher cost nothing between runs (ADR-057).
//! - Pairs live in `<config>/sync-pairs.json`, per device (they point at local folders).

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use futures::StreamExt;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::jobs::Job;
use crate::provider::{Entry, Remote};
use crate::state::AppState;
use crate::transfer::SKIP_NAMES;
use crate::util::{nfc, safe_rel};

/// Quiet time after the last local change before a run.
const SETTLE: Duration = Duration::from_secs(2);
/// A file written this recently may still be being written: left for the next run.
const BUSY_MS: i64 = 1500;
/// Autosave: a file saved again within `MAX_HOLD_MS` of its last upload goes up once it has been
/// left alone this long…
const QUIET_MS: i64 = 30_000;
/// …or this long after its last upload, whichever comes first (a file open all day still goes up).
const MAX_HOLD_MS: i64 = 5 * 60_000;
/// How soon a file that is open in another app is looked at again.
const OPEN_AGAIN_MS: i64 = 20_000;
/// Names a run writes while it works (temporary downloads); never synced, never trigger a run.
pub(crate) const TEMP_MARK: &str = ".nxsync-";
/// The versions folder on the server, inside the pair's folder (never synced).
const VDIR: &str = ".noexplorer-versions";
/// Versions are kept this long…
const KEEP_DAYS: i64 = 30;
/// …and the vault on this computer is at most this big per pair (newest kept).
const VAULT_MAX: u64 = 2 * 1024 * 1024 * 1024;
/// Server folders listed at once when some changed.
const LIST_CONCURRENCY: usize = 8;
/// Files under this size are moved this many at a time (each costs a few round trips, not
/// bandwidth); bigger ones keep the provider's own count.
const SMALL_FILE: u64 = 4 * 1024 * 1024;
const SMALL_CONCURRENCY: usize = 12;
/// More changed paths than this, and a change runs the full comparison.
const SCOPE_MAX: usize = 200;
/// A scoped run that can't tell (a folder missing on the server, a listing error): run it all.
const FULL: &str = "\u{0}full";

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
    /// Run when files change on the server: Nextcloud pushes them at once (Client Push) or its
    /// folder ETag is checked every 30 s (`watch_server`). Other providers rely on the timer.
    #[serde(default = "yes")]
    pub on_server: bool,
    /// Run every N minutes (0 = off): picks up changes on the server.
    pub every_min: u32,
    /// Daily run times, "HH:MM" in local time.
    pub at: Vec<String>,
    /// Which way files go (rules).
    pub direction: Direction,
    /// This computer → server only: files deleted or renamed here stay on the server (a backup).
    /// Ignored for the other directions.
    pub keep_on_server: bool,
    /// Names (or `*`/`?` patterns) never synced, files or folders, case-insensitive; a pattern
    /// with `/` matches the path from the pair's top ("build/*").
    pub skip: Vec<String>,
    /// Choose what syncs: path ("a/b", a folder or a file) → where it lives. Unlisted = `Sync`.
    pub modes: BTreeMap<String, Mode>,
}

fn yes() -> bool {
    true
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

/// Where a part of a pair lives.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    #[default]
    Sync,
    /// Only on the server: not kept on this computer (shown as ☁).
    Server,
    /// Only on this computer: never uploaded.
    Local,
}

impl Mode {
    fn label(self) -> &'static str {
        match self {
            Mode::Sync => "synced",
            Mode::Server => "only on the server",
            Mode::Local => "only on this computer",
        }
    }
}

/// Size and a change tag: local = modified time (ms); remote = the server's hash or modified time.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Stamp {
    pub size: u64,
    pub tag: String,
}

impl Stamp {
    /// The server's content hash (`algo:value`), when the tag is one.
    fn hash(&self) -> Option<&str> {
        self.tag.contains(':').then_some(self.tag.as_str())
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Base {
    pub l: Stamp,
    pub r: Stamp,
}

/// A deletion waiting for the user (a mass deletion): `side` is where it would happen.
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

/// A copy put aside by a run. Mirrors `SyncVersion` in `src/types.ts`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Version {
    pub id: String,
    pub rel: String,
    /// When it was put aside (ms).
    pub at: i64,
    pub size: u64,
    /// "replaced" (a newer copy came), "deleted", "conflict" (both edited, the other one won),
    /// "only here" (a server copy of something kept only on this computer).
    pub why: String,
    /// "here" (in the vault on this computer) or "server" (in `.noexplorer-versions/`).
    pub place: String,
    /// Vault file name, or the server key.
    pub file: String,
}

/// A file kept only on the server, as the left pane shows it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct CloudFile {
    pub size: u64,
    pub modified: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
struct PairState {
    base: BTreeMap<String, Base>,
    pending: Vec<Pending>,
    last: Option<Last>,
    versions: Vec<Version>,
    /// Files only on the server (mode `Server`), from the last listing.
    cloud: BTreeMap<String, CloudFile>,
    /// The last server listing and its folder ETags ("" = the pair's folder, "a/b/"), on servers
    /// whose folder tags change with anything below (Nextcloud): unchanged folders aren't listed again.
    rsnap: Seen,
    rtags: Tags,
    issues: BTreeMap<String, Issue>,
    runs: Vec<RunLog>,
    check: Option<Check>,
    /// Server names that aren't NFC: NFC path → name on the server (see `RNAMES`).
    rnames: BTreeMap<String, String>,
}

impl PairState {
    /// Adds a run to the log; a quiet run after a quiet one is folded into it.
    fn log(&mut self, run: RunLog) {
        let quiet = |r: &RunLog| r.ok && r.items.is_empty();
        if let Some(last) = self.runs.last_mut().filter(|l| quiet(l) && quiet(&run)) {
            last.quiet += 1;
            last.quiet_at = run.at;
            last.text = run.text;
            return;
        }
        self.runs.push(run);
        let n = self.runs.len();
        if n > LOG_RUNS {
            self.runs.drain(..n - LOG_RUNS);
        }
    }
}

/// A file the last runs couldn't sync; retried by the next runs. Mirrors `SyncIssue` in `types.ts`.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct Issue {
    pub rel: String,
    /// What was being done ("upload", "download", …: `Act::verb`).
    pub what: String,
    pub error: String,
    /// First and last failed try (ms) and how many.
    pub since: i64,
    pub at: i64,
    pub tries: u32,
}

/// What a run did, file by file. Mirrors `SyncRun` in `types.ts`.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct RunLog {
    pub at: i64,
    pub ms: u64,
    /// The whole folder compared (else only files changed here).
    pub full: bool,
    pub ok: bool,
    pub text: String,
    pub items: Vec<RunItem>,
    /// Items left out of `items` (over `LOG_ITEMS`).
    pub more: usize,
    /// Quiet runs (nothing to do) folded into this one since, and the last of them.
    pub quiet: u32,
    pub quiet_at: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct RunItem {
    pub rel: String,
    /// "uploaded", "downloaded", "kept-here", "kept-server", "moved", "deleted-server",
    /// "deleted-here", "removed-server", "freed", "same", "waits", "held", "failed".
    pub what: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub detail: String,
}

/// The last full check ("Verify"). Mirrors `SyncCheck` in `types.ts`.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct Check {
    pub at: i64,
    pub ms: u64,
    /// Files in sync, and how: content hash checked against the server's, or size + time only.
    pub in_sync: usize,
    pub by_hash: usize,
    pub by_stamp: usize,
    /// Kept on one side on purpose: only on the server (☁), only here, left by a one-way pair.
    pub only_server: usize,
    pub only_here: usize,
    pub one_way: usize,
    pub problems: Vec<CheckItem>,
    pub more: usize,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct CheckItem {
    pub rel: String,
    /// "differs" (same stamps, other content), "pending" (not synced yet), "failed", "held", "busy".
    pub kind: String,
    pub detail: String,
}

/// Everything the pair's detail view shows. Mirrors `SyncStatus` in `types.ts`.
#[derive(Serialize)]
pub struct Status {
    pub files: usize,
    pub issues: Vec<Issue>,
    pub runs: Vec<RunLog>,
    pub check: Option<Check>,
}

/// Runs kept in the log, and files per run.
const LOG_RUNS: usize = 40;
const LOG_ITEMS: usize = 500;
/// Failed files are retried by themselves this many times (after 1, 4, 16 min).
const AUTO_RETRIES: u32 = 3;

/// Server folder ETags: folder ("" or "a/b/") → tag.
type Tags = BTreeMap<String, String>;

/// A pair with its status, for the UI. Mirrors `SyncPairView` in `src/types.ts`.
#[derive(Serialize, Clone)]
pub struct PairView {
    #[serde(flatten)]
    pub pair: Pair,
    pub last: Option<Last>,
    pub pending: Vec<Pending>,
    pub running: bool,
    pub versions: usize,
    pub cloud: usize,
    /// Files in sync after the last run, failed files, and the last check: when, and problems.
    pub files: usize,
    pub issues: usize,
    pub checked: Option<i64>,
    pub check_problems: usize,
    /// When a run last changed or failed something (a check before that is out of date).
    pub changed: Option<i64>,
}

// ---------- the plan ----------

/// What a run does with one path.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Act {
    /// Same on both sides already (or both unchanged): just remember it.
    Keep,
    Upload,
    Download,
    /// Changed on both sides: the one edited last wins, the other is put aside as a version.
    Conflict {
        local_newer: bool,
    },
    /// Gone locally, unchanged on the server: the server copy is put aside as a version.
    DeleteRemote,
    /// Gone from the server, unchanged here: the copy here goes into the vault.
    DeleteLocal,
    /// Gone from both sides: forget it.
    Forget,
    /// Left alone (a one-way pair's source side, a file only on the server); base unchanged.
    Ignore,
    /// Being written or autosaving right now: up once it settles.
    Wait,
    /// Open in another app (an Office or LibreOffice lock file beside it): the copy here isn't
    /// replaced, moved or removed until the app lets go of it.
    Open,
    /// Only on the server: the copy here goes to the Trash (it matches the server's).
    FreeLocal,
    /// Only on this computer: the server copy is put aside as a version.
    ShelveRemote,
    /// Renamed or moved here: the server copy is moved the same way, on the server (`moves`).
    MoveRemote,
    /// Renamed or moved on the server: the copy here is renamed the same way (`moves`).
    MoveLocal,
}

/// One side's view of a file: its stamp and modified time (ms, for "newer").
pub type Seen = BTreeMap<String, (Stamp, i64)>;

/// Decides each path from the two listings and the base (see the module docs).
pub fn plan(local: &Seen, remote: &Seen, base: &BTreeMap<String, Base>) -> Vec<(String, Act)> {
    let rels: BTreeSet<&String> = local.keys().chain(remote.keys()).chain(base.keys()).collect();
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

/// A one-way pair never changes its source side: what would change it is ignored, and the source
/// wins where both changed or the copy lost a file. With `keep_on_server` an up pair never deletes
/// on the server either: a file gone here stays there (a rename then uploads the new name, since
/// there is no deletion left to pair it with).
pub fn one_way(acts: Vec<(String, Act)>, d: Direction, keep_on_server: bool) -> Vec<(String, Act)> {
    acts.into_iter()
        .map(|(rel, a)| {
            let a = match (d, a) {
                (Direction::Both, a) => a,
                (Direction::Up, Act::DeleteRemote) if keep_on_server => Act::Ignore,
                (Direction::Up, Act::Download) | (Direction::Down, Act::Upload) => Act::Ignore,
                (Direction::Up, Act::Conflict { .. } | Act::DeleteLocal) => Act::Upload,
                (Direction::Down, Act::Conflict { .. } | Act::DeleteRemote) => Act::Download,
                (_, a) => a,
            };
            (rel, a)
        })
        .collect()
}

/// Is `rel` the folder `dir` or inside it?
fn within(rel: &str, dir: &str) -> bool {
    rel == dir || rel.strip_prefix(dir).is_some_and(|r| r.starts_with('/'))
}

/// The folder setting `rel` follows: the outermost `modes` entry on its path. A folder's choice
/// applies to everything inside it, so nothing below can choose otherwise.
fn mode_entry(p: &Pair, rel: &str) -> Option<(String, Mode)> {
    p.modes.iter().map(|(k, m)| (nfc(k), *m)).filter(|(k, _)| within(rel, k)).min_by_key(|(k, _)| k.len())
}

/// Where `rel` lives (see `mode_entry`); everything is synced unless chosen otherwise.
pub fn mode_of(p: &Pair, rel: &str) -> Mode {
    mode_entry(p, rel).map_or(Mode::Sync, |(_, m)| m)
}

/// Applies "choose what syncs".
pub fn apply_modes(acts: Vec<(String, Act)>, p: &Pair, local: &Seen, remote: &Seen) -> Vec<(String, Act)> {
    acts.into_iter()
        .map(|(rel, a)| {
            let (here, there) = (local.contains_key(&rel), remote.contains_key(&rel));
            let a = match mode_of(p, &rel) {
                Mode::Sync => a,
                // Never uploaded; a copy on the server is put aside (unless the server is the
                // source of a download-only pair).
                Mode::Local if there && p.direction != Direction::Down => Act::ShelveRemote,
                Mode::Local => Act::Forget,
                // An upload-only pair never changes this computer: it just syncs up.
                Mode::Server if p.direction == Direction::Up => a,
                Mode::Server => match (here, there, a) {
                    // In step (or only the server changed): the copy here can go.
                    (true, true, Act::Keep | Act::Download) => Act::FreeLocal,
                    // Edited here: up first, freed next run. Deleted on the server: as usual.
                    (true, _, a) => a,
                    // Not here: that's the point. Nothing to remember until it comes back.
                    (false, true, _) => Act::Forget,
                    (false, false, a) => a,
                },
            };
            (rel, a)
        })
        .collect()
}

/// Files held back by a run, each with when it's worth another look (ms).
pub type Held = Vec<(String, i64)>;

/// Holds back what would catch a file mid-save or under an app that has it open, and says when
/// each held file is worth another look (ms). `uploaded`: when this session last uploaded each
/// file; `open`: files with a lock file beside them (`open_files`).
pub fn hold_back(
    acts: Vec<(String, Act)>,
    local: &Seen,
    now: i64,
    uploaded: &HashMap<String, i64>,
    open: &HashSet<String>,
) -> (Vec<(String, Act)>, Held) {
    let mut held = vec![];
    let acts = acts
        .into_iter()
        .map(|(rel, a)| {
            let replaces_here =
                matches!(a, Act::Download | Act::Conflict { local_newer: false } | Act::DeleteLocal | Act::MoveLocal);
            if (replaces_here || a == Act::FreeLocal) && open.contains(&rel) {
                held.push((rel.clone(), now + OPEN_AGAIN_MS));
                return (rel, Act::Open);
            }
            let Some(&(_, m)) = local.get(&rel) else { return (rel, a) };
            if !matches!(a, Act::Upload | Act::Conflict { .. } | Act::FreeLocal) {
                return (rel, a);
            }
            // Written in the last moment: maybe still being written.
            let mut due = (now - m < BUSY_MS).then_some(m + BUSY_MS);
            // Saved again soon after its last upload: maybe an app autosaving. Each save would be a
            // whole upload (and a server version), so it waits for a pause, within a limit.
            if a != Act::FreeLocal
                && let Some(&last) = uploaded.get(&rel)
                && now - m < QUIET_MS
                && now - last < MAX_HOLD_MS
            {
                due = Some(due.unwrap_or(0).max((m + QUIET_MS).min(last + MAX_HOLD_MS)));
            }
            match due {
                Some(t) => {
                    held.push((rel.clone(), t));
                    (rel, Act::Wait)
                }
                None => (rel, a),
            }
        })
        .collect();
    (acts, held)
}

/// Is `name` open in an app that left `lock` beside it? Excel writes `~$Book.xlsx`; Word and
/// PowerPoint shorten long names (`~$cument.docx` for `Document.docx`); LibreOffice writes
/// `.~lock.Book.xlsx#`.
pub(crate) fn locks(lock: &str, name: &str) -> bool {
    if let Some(n) = lock.strip_prefix(".~lock.").and_then(|l| l.strip_suffix('#')) {
        return n == name;
    }
    let Some(tail) = lock.strip_prefix("~$") else { return false };
    let (tail, name) = (tail.to_lowercase(), name.to_lowercase());
    !tail.is_empty() && name.ends_with(&tail) && name.chars().count() - tail.chars().count() <= 2
}

/// Is this file open in Office or LibreOffice right now, judged by the lock file beside it?
pub(crate) fn is_open_elsewhere(p: &Path) -> bool {
    let (Some(dir), Some(name)) = (p.parent(), p.file_name()) else { return false };
    let name = nfc(&name.to_string_lossy());
    std::fs::read_dir(dir).is_ok_and(|rd| rd.flatten().any(|e| locks(&nfc(&e.file_name().to_string_lossy()), &name)))
}

/// Which of `rels` (files below `root`) are open in an app right now, judged by lock files.
fn open_files<'a>(root: &Path, rels: impl IntoIterator<Item = &'a String>) -> HashSet<String> {
    let mut by_dir: BTreeMap<&str, Vec<&String>> = BTreeMap::new();
    for rel in rels {
        by_dir.entry(rel.rsplit_once('/').map_or("", |(d, _)| d)).or_default().push(rel);
    }
    let mut out = HashSet::new();
    for (dir, rels) in by_dir {
        let Ok(rd) = std::fs::read_dir(root.join(safe_rel(dir))) else { continue };
        let lockfiles: Vec<String> = rd
            .flatten()
            .map(|e| nfc(&e.file_name().to_string_lossy()))
            .filter(|n| n.starts_with("~$") || n.starts_with(".~lock."))
            .collect();
        if lockfiles.is_empty() {
            continue;
        }
        for rel in rels {
            let name = rel.rsplit_once('/').map_or(rel.as_str(), |(_, n)| n);
            if lockfiles.iter().any(|l| locks(l, name)) {
                out.insert(rel.clone());
            }
        }
    }
    out
}

/// Files that would be replaced or removed here (the ones worth checking for lock files).
fn touch_here<'a>(acts: &'a [(String, Act)], local: &Seen) -> impl Iterator<Item = &'a String> {
    acts.iter()
        .filter(|(rel, a)| {
            local.contains_key(rel)
                && matches!(
                    a,
                    Act::Download
                        | Act::Conflict { local_newer: false }
                        | Act::DeleteLocal
                        | Act::MoveLocal
                        | Act::FreeLocal
                )
        })
        .map(|(rel, _)| rel)
}

/// When this session last uploaded each file of a pair (for `hold_back`).
static UPLOADED: Mutex<Option<HashMap<String, HashMap<String, i64>>>> = Mutex::new(None);
/// Files the last run of each pair held back, and when to look again (taken by the scheduler).
static HELD: Mutex<Option<HashMap<String, Held>>> = Mutex::new(None);

fn uploaded_of(id: &str) -> HashMap<String, i64> {
    UPLOADED.lock().unwrap().get_or_insert_default().get(id).cloned().unwrap_or_default()
}

/// Runs the plan's last step for a pair: modes, then what can't go yet.
fn settle(acts: Vec<(String, Act)>, p: &Pair, root: &Path, local: &Seen, remote: &Seen) -> (Vec<(String, Act)>, Held) {
    let acts = apply_modes(acts, p, local, remote);
    let open = open_files(root, touch_here(&acts, local));
    hold_back(acts, local, now_ms(), &uploaded_of(&p.id), &open)
}

impl Act {
    /// What a failed act was doing, for `Issue::what`.
    fn verb(self) -> &'static str {
        match self {
            Act::Upload => "upload",
            Act::Download => "download",
            Act::Conflict { .. } => "edited on both sides",
            Act::DeleteRemote | Act::ShelveRemote => "remove from the server",
            Act::DeleteLocal => "delete here",
            Act::FreeLocal => "free the copy here",
            Act::MoveRemote | Act::MoveLocal => "move",
            _ => "sync",
        }
    }
}

/// Renames and moves: a file gone on one side and a new one on the same side with the same size
/// and tag (local: modified time, kept by a rename; server: hash or modified time), each the only
/// match, is the same file moved. The other side then moves its copy instead of a delete + a new
/// upload/download. Returns new path → old path; the old path's act becomes `Forget`.
pub fn find_moves(
    acts: &mut [(String, Act)],
    local: &Seen,
    remote: &Seen,
    base: &BTreeMap<String, Base>,
) -> HashMap<String, String> {
    let mut moves = HashMap::new();
    // First with the file name (files written at the same moment, as from an archive or a copy,
    // share size and time), then without it (a renamed file), each time only unique matches.
    for (here, named) in [(true, true), (true, false), (false, true), (false, false)] {
        // Gone on this side (unchanged on the other) → its stamp on this side.
        let (gone, new) = if here { (Act::DeleteRemote, Act::Upload) } else { (Act::DeleteLocal, Act::Download) };
        let key = |rel: &str, s: &Stamp| {
            let name = if named { crate::util::file_name(rel).to_string() } else { String::new() };
            (s.size, s.tag.clone(), name)
        };
        let mut olds: HashMap<(u64, String, String), Vec<usize>> = HashMap::new();
        let mut news: HashMap<(u64, String, String), Vec<usize>> = HashMap::new();
        for (i, (rel, a)) in acts.iter().enumerate() {
            if *a == gone {
                if let Some(b) = base.get(rel) {
                    olds.entry(key(rel, if here { &b.l } else { &b.r })).or_default().push(i);
                }
            } else if *a == new && !base.contains_key(rel) {
                let seen = if here { local.get(rel) } else { remote.get(rel) };
                let other = if here { remote.contains_key(rel) } else { local.contains_key(rel) };
                if let (Some((s, _)), false) = (seen, other) {
                    news.entry(key(rel, s)).or_default().push(i);
                }
            }
        }
        for (k, o) in olds {
            // A tag of 0 (no time, no hash) or an empty file proves nothing.
            if k.0 == 0 || k.1 == "0" {
                continue;
            }
            if let (1, Some(n)) = (o.len(), news.get(&k).filter(|n| n.len() == 1)) {
                let (oi, ni) = (o[0], n[0]);
                moves.insert(acts[ni].0.clone(), acts[oi].0.clone());
                acts[oi].1 = Act::Forget;
                acts[ni].1 = if here { Act::MoveRemote } else { Act::MoveLocal };
            }
        }
    }
    moves
}

/// File moves that are one folder renamed or moved here: (old folder, new folder, the new paths).
/// Only when the server's old folder holds nothing else and the new one doesn't exist yet, so one
/// server move does them all.
pub fn folder_moves(
    moves: &HashMap<String, String>,
    acts: &[(String, Act)],
    remote: &Seen,
) -> Vec<(String, String, Vec<String>)> {
    let mut groups: BTreeMap<(String, String), Vec<String>> = BTreeMap::new();
    for (to, act) in acts {
        let Some(from) = moves.get(to).filter(|_| *act == Act::MoveRemote) else { continue };
        let (a, b): (Vec<&str>, Vec<&str>) = (from.split('/').collect(), to.split('/').collect());
        let tail = a.iter().rev().zip(b.iter().rev()).take_while(|(x, y)| x == y).count();
        if tail == 0 || tail >= a.len() || tail >= b.len() {
            continue; // the file itself was renamed, or it moved to/from the pair's top folder
        }
        let dir = |v: &[&str], n: usize| v[..v.len() - n].join("/") + "/";
        groups.entry((dir(&a, tail), dir(&b, tail))).or_default().push(to.clone());
    }
    fn below<'a>(remote: &'a Seen, dir: &'a str) -> impl Iterator<Item = &'a String> + 'a {
        remote.range(dir.to_string()..).map(|(k, _)| k).take_while(move |k| k.starts_with(dir))
    }
    groups
        .into_iter()
        .filter(|((old, new), news)| {
            // Outermost groups only; then the server folder must match the moved files exactly.
            let froms: HashSet<&String> = news.iter().map(|n| &moves[n]).collect();
            !old.starts_with(new.as_str())
                && !new.starts_with(old.as_str())
                && below(remote, old).all(|k| froms.contains(k))
                && below(remote, new).next().is_none()
        })
        .map(|((old, new), news)| (old, new, news))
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

/// More than half of a side's files (and over 20) at once: a disk or folder that went missing
/// rather than files someone deleted, so those deletions wait for the user.
fn mass_delete(pending: &[Pending], local: usize, remote: usize) -> bool {
    let on = |side: &str, total: usize| {
        let n = pending.iter().filter(|x| x.side == side).count();
        n > 20 && n * 2 > total
    };
    on("local", local) || on("remote", remote)
}

// ---------- storage ----------

/// Server names that aren't in NFC (keys written from a Mac by other tools or older versions,
/// servers that keep names as sent): pair → NFC path → the name on the server.
static RNAMES: Mutex<Option<HashMap<String, BTreeMap<String, String>>>> = Mutex::new(None);

fn rnames_of(id: &str) -> BTreeMap<String, String> {
    RNAMES.lock().unwrap().get_or_insert_default().get(id).cloned().unwrap_or_default()
}

/// The server key of `rel` (an NFC path) in the pair.
fn rkey(p: &Pair, rel: &str) -> String {
    let real = RNAMES.lock().unwrap().get_or_insert_default().get(&p.id).and_then(|m| m.get(rel).cloned());
    format!("{}{}", p.prefix, real.as_deref().unwrap_or(rel))
}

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

fn pair(id: &str) -> Option<Pair> {
    pairs().into_iter().find(|p| p.id == id)
}

fn save_pairs(list: &[Pair]) -> Result<(), String> {
    write(&dir().join("sync-pairs.json"), &list)
}

fn state_path(id: &str) -> PathBuf {
    dir().join("sync").join(format!("{}.json", safe_rel(id).to_string_lossy()))
}

fn load_state(id: &str) -> PairState {
    let mut st: PairState = read(&state_path(id));
    // State written before names were compared in NFC: the same file may be under two names.
    let old = |k: &String| nfc(k) != *k;
    if st.base.keys().any(old) || st.rsnap.keys().any(old) || st.cloud.keys().any(old) || st.issues.keys().any(old) {
        st.base = std::mem::take(&mut st.base).into_iter().map(|(k, v)| (nfc(&k), v)).collect();
        st.cloud = std::mem::take(&mut st.cloud).into_iter().map(|(k, v)| (nfc(&k), v)).collect();
        st.issues = std::mem::take(&mut st.issues)
            .into_iter()
            .map(|(k, mut v)| {
                v.rel = nfc(&k);
                (v.rel.clone(), v)
            })
            .collect();
        st.rsnap.clear();
        st.rtags.clear();
        st.check = None;
    }
    // Server names that aren't NFC, from the last full listing (the snapshot doesn't hold them).
    if !st.rnames.is_empty() {
        let mut all = RNAMES.lock().unwrap();
        let m = all.get_or_insert_default().entry(id.to_string()).or_default();
        for (k, v) in &st.rnames {
            m.entry(k.clone()).or_insert_with(|| v.clone());
        }
    }
    st
}

fn vault_dir(id: &str) -> PathBuf {
    dir().join("vault").join(safe_rel(id))
}

fn is_running(id: &str) -> bool {
    RUNNING.lock().unwrap().as_ref().is_some_and(|s| s.contains(id))
}

fn view(p: Pair) -> PairView {
    let st = load_state(&p.id);
    let running = is_running(&p.id);
    PairView {
        pair: p,
        last: st.last,
        pending: st.pending,
        running,
        versions: st.versions.len(),
        cloud: st.cloud.len(),
        files: st.base.len(),
        issues: st.issues.len(),
        checked: st.check.as_ref().map(|c| c.at),
        check_problems: st.check.as_ref().map_or(0, |c| c.problems.len() + c.more),
        changed: st.runs.iter().rev().find(|r| !r.ok || !r.items.is_empty()).map(|r| r.at),
    }
}

// ---------- listing ----------

fn ms(t: SystemTime) -> i64 {
    t.duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn now_ms() -> i64 {
    ms(SystemTime::now())
}

/// Junk, our temp files, the versions folder, office lock files and the temporary files apps
/// write while they save are never synced.
fn skip_name(name: &str) -> bool {
    SKIP_NAMES.contains(&name)
        || name.contains(TEMP_MARK)
        || name.ends_with(".part")
        || name == VDIR
        || name.starts_with("~$")
        || name.starts_with(".~lock.")
        || app_temp(name)
}

/// Files apps write while saving, then rename or delete a moment later. Only shapes no one picks
/// for a real file: a plain `*.tmp` or `*~` can be someone's own file and is synced.
fn app_temp(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    let hex8 = |s: &str| s.len() == 8 && s.bytes().all(|b| b.is_ascii_hexdigit());
    // Office: `~WRL0001.tmp`, `~WRD0000.tmp`, `~DF1A2B.tmp`.
    (name.starts_with('~') && lower.ends_with(".tmp"))
        // Excel's save file: 8 hex digits, no extension (`5B3A1C00`); not an all-digit date.
        || (hex8(name)
            && name.bytes().all(|b| !b.is_ascii_lowercase())
            && name.bytes().any(|b| b.is_ascii_alphabetic())
            && name.bytes().any(|b| b.is_ascii_digit()))
        // macOS safe save: `Book.xlsx.sb-2c1f0a7e-AbC123`.
        || name.match_indices(".sb-").any(|(i, _)| {
            let rest = &name[i + 4..];
            rest.len() > 9 && rest.is_char_boundary(8) && hex8(&rest[..8]) && rest.as_bytes()[8] == b'-'
        })
        // vim swap files, GNOME's save stream, browsers' downloads in progress.
        || (name.starts_with('.') && [".swp", ".swo", ".swx"].iter().any(|e| lower.ends_with(e)))
        || name.starts_with(".goutputstream-")
        || lower.ends_with(".crdownload")
}

fn ignored(rules: &[Vec<char>], rel: &str) -> bool {
    rel.split('/').any(skip_name) || skipped(rules, rel)
}

/// Files below `root` (relative, "/"-separated), without junk, links and our temp files.
fn walk(root: &Path, rules: &[Vec<char>]) -> Result<Seen, String> {
    if !root.is_dir() {
        return Err(format!("{} isn't there (an unplugged disk?)", root.display()));
    }
    let mut out = Seen::new();
    // Skipped folders are pruned, not walked.
    let entries = walkdir::WalkDir::new(root)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| e.depth() == 0 || rel_of(root, e.path()).is_some_and(|r| !ignored(rules, &r)));
    for e in entries {
        let e = e.map_err(|e| e.to_string())?;
        if !e.file_type().is_file() {
            continue;
        }
        let Some(rel) = rel_of(root, e.path()) else { continue };
        let md = e.metadata().map_err(|e| e.to_string())?;
        out.insert(rel, local_stamp(&md));
    }
    Ok(out)
}

/// `p` below `root` as a sync path. On macOS in NFC: its file systems find a file by either
/// form, so the NFC path still opens it. Elsewhere names are bytes and stay as they are.
fn rel_of(root: &Path, p: &Path) -> Option<String> {
    let r = p.strip_prefix(root).ok()?;
    let rel = r.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/");
    Some(if cfg!(target_os = "macos") { nfc(&rel) } else { rel })
}

fn local_stamp(md: &std::fs::Metadata) -> (Stamp, i64) {
    let m = md.modified().map(ms).unwrap_or(0);
    (Stamp { size: md.len(), tag: m.to_string() }, m)
}

/// The listed files in `scope` (only those) on this computer.
fn stat_scope(root: &Path, rules: &[Vec<char>], scope: &HashSet<String>) -> Seen {
    let mut out = Seen::new();
    for rel in scope.iter().filter(|r| !ignored(rules, r)) {
        if let Ok(md) = std::fs::symlink_metadata(root.join(safe_rel(rel)))
            && md.is_file()
        {
            out.insert(rel.clone(), local_stamp(&md));
        }
    }
    out
}

fn add_remote(out: &mut Seen, p: &Pair, rules: &[Vec<char>], e: &Entry) -> Option<String> {
    let real = e.key.strip_prefix(&p.prefix)?;
    let rel = nfc(real);
    if e.dir || rel.is_empty() || rel.ends_with('/') || ignored(rules, &rel) {
        return None;
    }
    if rel != real {
        let mut all = RNAMES.lock().unwrap();
        all.get_or_insert_default().entry(p.id.clone()).or_default().insert(rel.clone(), real.to_string());
    }
    let m = e.modified.unwrap_or(0);
    let tag = e.hash.clone().unwrap_or_else(|| m.to_string());
    out.insert(rel.clone(), (Stamp { size: e.size, tag }, m));
    Some(rel)
}

/// Everything below the pair's server folder, with the folder tags it was listed at. On servers
/// whose folder ETags change with anything below (Nextcloud), a folder whose tag is the one in
/// `known` comes from the last listing instead: an unchanged pair costs one request, a change
/// costs the folders on its way.
async fn list_remote(remote: &Remote, p: &Pair, known: (&Seen, &Tags)) -> Result<(Seen, Tags), String> {
    let rules = skip_rules(p);
    let mut out = Seen::new();
    // The pair's server folder not made yet (a first sync to a new folder) = empty.
    let gone = |e: &String| e.contains("(HTTP 404)");
    let first = match remote.list_tagged(&p.prefix).await {
        Err(e) if gone(&e) => return Ok((out, Tags::new())),
        r => r?,
    };
    let Some((own, first)) = first else {
        let files = match remote.list_files(&p.bucket, &p.prefix).await {
            Err(e) if gone(&e) => vec![],
            r => r?,
        };
        for e in files {
            add_remote(&mut out, p, &rules, &e);
        }
        return Ok((out, Tags::new()));
    };
    let mut tags = Tags::new();
    let reuse = |dir: &str, out: &mut Seen, tags: &mut Tags| {
        let below = |k: &&String| k.starts_with(dir);
        for (k, v) in known.0.range(dir.to_string()..).take_while(|(k, _)| below(k)) {
            if !ignored(&rules, k) {
                out.insert(k.clone(), v.clone());
            }
        }
        for (k, v) in known.1.range(dir.to_string()..).take_while(|(k, _)| below(k)) {
            tags.insert(k.clone(), v.clone());
        }
    };
    match own {
        Some(t) if known.1.get("") == Some(&t) => {
            reuse("", &mut out, &mut tags);
            return Ok((out, tags));
        }
        Some(t) => {
            tags.insert(String::new(), t);
        }
        None => {}
    }
    let mut level = vec![first];
    while !level.is_empty() {
        let mut next = vec![];
        for (e, tag) in level.drain(..).flatten() {
            if !e.dir {
                add_remote(&mut out, p, &rules, &e);
                continue;
            }
            let Some(rel) = e.key.strip_prefix(&p.prefix).map(nfc) else { continue };
            let rel = rel.as_str();
            if rel.is_empty() || ignored(&rules, rel.trim_end_matches('/')) {
                continue;
            }
            match tag {
                Some(t) if known.1.get(rel) == Some(&t) => reuse(rel, &mut out, &mut tags),
                t => {
                    if let Some(t) = t {
                        tags.insert(rel.to_string(), t);
                    }
                    next.push(e.key.clone());
                }
            }
        }
        let lists: Vec<Result<Option<_>, String>> = futures::stream::iter(next)
            .map(|k| async move { remote.list_tagged(&k).await })
            .buffer_unordered(LIST_CONCURRENCY)
            .collect()
            .await;
        for l in lists {
            level.push(l?.map(|(_, l)| l).unwrap_or_default());
        }
    }
    Ok((out, tags))
}

/// Only the files in `scope`, with one listing per folder they are in. A folder the server
/// doesn't have (or any error) means "run it all" (`FULL`).
async fn list_scope(remote: &Remote, p: &Pair, scope: &HashSet<String>) -> Result<Seen, String> {
    let rules = skip_rules(p);
    let parents: BTreeSet<String> =
        scope.iter().map(|r| r.rsplit_once('/').map(|(d, _)| format!("{d}/")).unwrap_or_default()).collect();
    let mut all = Seen::new();
    for d in parents {
        let entries = remote.list(&p.bucket, &format!("{}{d}", p.prefix)).await.map_err(|_| FULL.to_string())?;
        for e in &entries {
            add_remote(&mut all, p, &rules, e);
        }
    }
    all.retain(|k, _| scope.contains(k));
    Ok(all)
}

// ---------- versions ----------

/// Already-compressed formats are stored as they are.
fn compressible(rel: &str) -> bool {
    let ext = rel.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    !matches!(
        ext.as_str(),
        "jpg"
            | "jpeg"
            | "png"
            | "gif"
            | "webp"
            | "heic"
            | "heif"
            | "avif"
            | "mp4"
            | "mov"
            | "m4v"
            | "mkv"
            | "avi"
            | "webm"
            | "mp3"
            | "m4a"
            | "aac"
            | "flac"
            | "ogg"
            | "opus"
            | "zip"
            | "gz"
            | "tgz"
            | "7z"
            | "rar"
            | "xz"
            | "bz2"
            | "zst"
            | "pdf"
            | "docx"
            | "xlsx"
            | "pptx"
            | "odt"
            | "ods"
            | "odp"
            | "dmg"
            | "iso"
            | "epub"
            | "jar"
            | "apk"
            | "ipa"
            | "pages"
            | "numbers"
            | "key"
    )
}

/// "report (2026-12-02 10.15.03).docx" for `rel` = "…/report.docx".
fn version_name(rel: &str, at: &chrono::DateTime<chrono::Local>) -> String {
    let name = crate::util::file_name(rel);
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name.as_str(), ""),
    };
    format!("{stem} ({}){ext}", at.format("%Y-%m-%d %H.%M.%S"))
}

/// Moves the local file `rel` into the pair's vault (compressed when that helps). The original
/// is removed only after its copy is written and synced to disk.
fn stash_local(id: &str, root: &Path, rel: &str, why: &str) -> Result<Version, String> {
    let src = root.join(safe_rel(rel));
    let size = std::fs::metadata(&src).map_err(|e| e.to_string())?.len();
    let at = chrono::Local::now();
    let vault = vault_dir(id);
    std::fs::create_dir_all(&vault).map_err(|e| e.to_string())?;
    let gz = compressible(rel);
    let name = version_name(rel, &at);
    let out = crate::util::unique_path(vault.join(if gz { format!("{name}.gz") } else { name }));
    let res = (|| -> std::io::Result<()> {
        if gz {
            let mut r = std::fs::File::open(&src)?;
            let f = std::fs::File::create_new(&out)?;
            let mut w = flate2::write::GzEncoder::new(std::io::BufWriter::new(f), flate2::Compression::fast());
            std::io::copy(&mut r, &mut w)?;
            let f = w.finish()?.into_inner().map_err(|e| e.into_error())?;
            f.sync_all()?;
            std::fs::remove_file(&src)
        } else if std::fs::rename(&src, &out).is_ok() {
            Ok(())
        } else {
            std::fs::copy(&src, &out)?;
            std::fs::File::open(&out)?.sync_all()?;
            std::fs::remove_file(&src)
        }
    })();
    if let Err(e) = res {
        if src.exists() {
            let _ = std::fs::remove_file(&out);
        }
        return Err(e.to_string());
    }
    Ok(Version {
        id: uuid::Uuid::new_v4().simple().to_string(),
        rel: rel.into(),
        at: at.timestamp_millis(),
        size,
        why: why.into(),
        place: "here".into(),
        file: crate::util::file_name(&out.to_string_lossy()),
    })
}

/// Writes a vault version back out to `to` (a new file).
fn unstash(id: &str, v: &Version, to: &Path) -> Result<(), String> {
    let src = vault_dir(id).join(safe_rel(&v.file));
    let res = (|| -> std::io::Result<()> {
        let mut r = std::fs::File::open(&src)?;
        let mut w = std::io::BufWriter::new(std::fs::File::create_new(to)?);
        if v.file.ends_with(".gz") {
            std::io::copy(&mut flate2::read::GzDecoder::new(r), &mut w)?;
        } else {
            std::io::copy(&mut r, &mut w)?;
        }
        w.flush()
    })();
    res.map_err(|e| e.to_string())
}

/// Moves the server copy of `rel` into `.noexplorer-versions/<day>/` on the server (no download).
async fn shelve_remote(
    remote: &Remote,
    p: &Pair,
    rel: &str,
    size: u64,
    why: &str,
    made: &Mutex<HashSet<String>>,
) -> Result<Version, String> {
    let at = chrono::Local::now();
    let day = at.format("%Y-%m-%d").to_string();
    let top = format!("{}{VDIR}/", p.prefix);
    let folder = format!("{top}{day}/");
    if made.lock().unwrap().insert(folder.clone()) {
        // Errors here are "already there"; a real problem shows in the move below.
        let _ = remote.mkdir(&p.bucket, &p.prefix, VDIR).await;
        let _ = remote.mkdir(&p.bucket, &top, &day).await;
    }
    // Flat names: a move on WebDAV doesn't make parent folders. The path is kept in the name.
    let flat = version_name(rel, &at);
    let dirpart = rel.rsplit_once('/').map(|(d, _)| format!("{} › ", d.replace('/', " › "))).unwrap_or_default();
    let id = uuid::Uuid::new_v4().simple().to_string();
    let key = format!("{folder}{dirpart}{flat} {}", &id[..6]);
    remote.transfer_within(&p.bucket, &rkey(p, rel), &key, false, None).await?;
    Ok(Version {
        id,
        rel: rel.into(),
        at: at.timestamp_millis(),
        size,
        why: why.into(),
        place: "server".into(),
        file: key,
    })
}

/// Drops versions older than `KEEP_DAYS` and the oldest vault ones over `VAULT_MAX`. Vault files
/// go to the Trash; server ones are deleted on the server.
async fn prune(remote: &Remote, p: &Pair, versions: &mut Vec<Version>) {
    let cutoff = now_ms() - KEEP_DAYS * 86_400_000;
    versions.sort_by_key(|v| std::cmp::Reverse(v.at));
    let (mut here_total, mut old_here, mut old_server) = (0u64, vec![], vec![]);
    versions.retain(|v| {
        let over = v.place == "here" && {
            here_total += v.size;
            here_total > VAULT_MAX
        };
        if v.at >= cutoff && !over {
            return true;
        }
        if v.place == "here" {
            old_here.push(vault_dir(&p.id).join(safe_rel(&v.file)));
        } else {
            old_server.push(v.file.clone());
        }
        false
    });
    if !old_here.is_empty() {
        let _ = tokio::task::spawn_blocking(move || old_here.iter().for_each(|f| drop(trash(f)))).await;
    }
    if !old_server.is_empty() {
        let _ = remote.delete(&p.bucket, old_server, None).await;
    }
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

/// Same bytes? (sizes first, then a streamed compare).
fn same_content(a: &Path, b: &Path) -> bool {
    use std::io::Read;
    let (Ok(ma), Ok(mb)) = (std::fs::metadata(a), std::fs::metadata(b)) else { return false };
    if ma.len() != mb.len() {
        return false;
    }
    let (Ok(fa), Ok(fb)) = (std::fs::File::open(a), std::fs::File::open(b)) else { return false };
    let (mut ra, mut rb) = (std::io::BufReader::new(fa), std::io::BufReader::new(fb));
    let (mut ba, mut bb) = (vec![0u8; 1 << 16], vec![0u8; 1 << 16]);
    loop {
        let n = match ra.read(&mut ba) {
            Ok(n) => n,
            Err(_) => return false,
        };
        if n == 0 {
            return true;
        }
        if rb.read_exact(&mut bb[..n]).is_err() || ba[..n] != bb[..n] {
            return false;
        }
    }
}

/// Does the local file match the server's hash? None = can't tell.
fn matches_server(path: &Path, size: u64, hash: Option<&str>) -> Option<bool> {
    let (done, cancel) = (AtomicU64::new(0), AtomicBool::new(false));
    crate::compare::matches_hash(path, size, hash?, &done, &cancel).ok().flatten()
}

/// What happened to one path in a run.
enum Done {
    /// Done; the local stamp as it is now when it changed (None: as listed).
    Ok(Option<Stamp>),
    /// Nothing to do after all (identical content found).
    Same,
    Failed(String),
}

/// A run's shared context: the pair, its job, the versions it puts aside.
struct Ctx<'a> {
    remote: &'a Remote,
    p: &'a Pair,
    root: PathBuf,
    job: Arc<Job>,
    versions: Mutex<Vec<Version>>,
    made: Mutex<HashSet<String>>,
}

impl Ctx<'_> {
    fn key(&self, rel: &str) -> String {
        rkey(self.p, rel)
    }

    fn path(&self, rel: &str) -> PathBuf {
        self.root.join(safe_rel(rel))
    }

    /// The local file into the vault.
    async fn stash(&self, rel: &str, why: &str) -> Result<(), String> {
        let (id, root, rel, why) = (self.p.id.clone(), self.root.clone(), rel.to_string(), why.to_string());
        let v = tokio::task::spawn_blocking(move || stash_local(&id, &root, &rel, &why))
            .await
            .map_err(|e| e.to_string())??;
        self.versions.lock().unwrap().push(v);
        Ok(())
    }

    /// The server copy into the server's versions folder.
    async fn shelve(&self, rel: &str, size: u64, why: &str) -> Result<(), String> {
        let v = shelve_remote(self.remote, self.p, rel, size, why, &self.made).await?;
        self.versions.lock().unwrap().push(v);
        Ok(())
    }

    async fn upload(&self, rel: &str) -> Result<(), String> {
        let path = self.path(rel);
        let size = std::fs::metadata(&path).map_err(|e| e.to_string())?.len();
        self.remote.upload_file(&self.p.bucket, &self.key(rel), &path, size, &self.job).await
    }

    /// Downloads `rel` beside the local file, then: identical → `Same`; else the old copy (if
    /// still as listed) into the vault as `why`, and the new one into its place.
    async fn download(&self, rel: &str, expect: Option<&Stamp>, why: &str) -> Result<Done, String> {
        let path = self.path(rel);
        let dir = path.parent().ok_or("No folder")?;
        tokio::fs::create_dir_all(dir).await.map_err(|e| e.to_string())?;
        let tmp = dir.join(format!("{TEMP_MARK}{}-{}", uuid::Uuid::new_v4().simple(), crate::util::file_name(rel)));
        if let Err(e) = self.remote.download_file(&self.p.bucket, &self.key(rel), &tmp, &self.job).await {
            let _ = tokio::fs::remove_file(&tmp).await;
            return Err(e);
        }
        if let Ok(md) = std::fs::metadata(&path) {
            // Changed again while downloading: leave both alone, the next run decides.
            if expect.is_some_and(|s| local_stamp(&md).0 != *s) {
                let _ = tokio::fs::remove_file(&tmp).await;
                return Err("changed on this computer during the sync; next run".into());
            }
            let (a, b) = (path.clone(), tmp.clone());
            if tokio::task::spawn_blocking(move || same_content(&a, &b)).await.unwrap_or(false) {
                let _ = tokio::fs::remove_file(&tmp).await;
                return Ok(Done::Same);
            }
            if let Err(e) = self.stash(rel, why).await {
                let _ = tokio::fs::remove_file(&tmp).await;
                return Err(e);
            }
        }
        tokio::fs::rename(&tmp, &path).await.map_err(|e| e.to_string())?;
        Ok(Done::Ok(Some(local_stamp(&std::fs::metadata(&path).map_err(|e| e.to_string())?).0)))
    }

    /// Both edited: the newer one wins, the other is put aside. Identical content: nothing.
    async fn conflict(&self, rel: &str, local_newer: bool, l: &Stamp, r: &Stamp) -> Result<Done, String> {
        if !local_newer {
            return self.download(rel, Some(l), "conflict").await;
        }
        // Same size: maybe the same content (saved twice, copied by hand). The server's hash says
        // so cheaply; without one, its copy is fetched once and compared.
        if l.size == r.size {
            let same = match matches_server(&self.path(rel), l.size, r.hash()) {
                Some(s) => s,
                None => self.same_as_server(rel).await?,
            };
            if same {
                return Ok(Done::Same);
            }
        }
        self.shelve(rel, r.size, "conflict").await?;
        self.upload(rel).await.map(|()| Done::Ok(None))
    }

    /// One planned act; the result goes into the new base.
    async fn act(
        &self,
        rel: String,
        act: Act,
        local: &Seen,
        listed: &Seen,
        moves: &HashMap<String, String>,
    ) -> (String, Done) {
        let (rel, act) = (&rel, &act);
        if self.job.cancelled() {
            return (rel.clone(), Done::Failed("Stopped".into()));
        }
        let l = local.get(rel).map(|x| &x.0);
        let r = listed.get(rel).map(|x| &x.0);
        let out = match (*act, l, r) {
            (Act::Upload, _, _) => self.upload(rel).await.map(|()| Done::Ok(None)),
            (Act::Download, l, _) => self.download(rel, l, "replaced").await,
            (Act::Conflict { local_newer }, Some(l), Some(r)) => self.conflict(rel, local_newer, l, r).await,
            (Act::DeleteRemote | Act::ShelveRemote, _, Some(r)) => {
                let why = if *act == Act::ShelveRemote { "only here" } else { "deleted" };
                self.shelve(rel, r.size, why).await.map(|()| Done::Ok(None))
            }
            (Act::DeleteLocal, _, _) => self.stash(rel, "deleted").await.map(|()| Done::Ok(None)),
            (Act::FreeLocal, Some(l), Some(r)) => self.free(rel, l, r).await,
            (Act::MoveRemote, _, _) => self.move_remote(&moves[rel], rel).await,
            (Act::MoveLocal, _, _) => self.move_local(&moves[rel], rel).await,
            _ => Ok(Done::Same),
        };
        let done = match out {
            Ok(d) => {
                self.job.files_done.fetch_add(1, Ordering::Relaxed);
                d
            }
            Err(e) => {
                if !self.job.cancelled() {
                    self.job.fail(rel, e.clone());
                }
                Done::Failed(e)
            }
        };
        (rel.clone(), done)
    }

    /// Renamed or moved here: the same move on the server (its folders made first, a WebDAV MOVE
    /// doesn't make them). If the server can't, the new name is uploaded and the old put aside.
    async fn move_remote(&self, from: &str, to: &str) -> Result<Done, String> {
        if let Some((dir, _)) = to.rsplit_once('/') {
            self.make_dirs(dir).await;
        }
        let moved = self.remote.transfer_within(&self.p.bucket, &self.key(from), &self.key(to), false, None).await;
        if moved.is_err() {
            self.upload(to).await?;
            let size = std::fs::metadata(self.path(to)).map(|m| m.len()).unwrap_or(0);
            let _ = self.shelve(from, size, "deleted").await;
        }
        Ok(Done::Ok(None))
    }

    /// Makes the server folders of `dir` ("a/b") below the pair's folder, each once per run.
    async fn make_dirs(&self, dir: &str) {
        let mut done = String::new();
        for part in dir.split('/').filter(|s| !s.is_empty()) {
            let parent = format!("{}{done}", self.p.prefix);
            done = format!("{done}{part}/");
            if self.made.lock().unwrap().insert(format!("{}{done}", self.p.prefix)) {
                let _ = self.remote.mkdir(&self.p.bucket, &parent, part).await;
            }
        }
    }

    /// Renamed or moved on the server: the same rename here (never over an existing file). If
    /// that can't be done, the new name is downloaded and the old copy goes into the vault.
    async fn move_local(&self, from: &str, to: &str) -> Result<Done, String> {
        let (a, b) = (self.path(from), self.path(to));
        if !b.exists() {
            if let Some(d) = b.parent() {
                let _ = tokio::fs::create_dir_all(d).await;
            }
            if tokio::fs::rename(&a, &b).await.is_ok() {
                let md = std::fs::metadata(&b).map_err(|e| e.to_string())?;
                return Ok(Done::Ok(Some(local_stamp(&md).0)));
            }
        }
        let done = self.download(to, None, "replaced").await?;
        if a.exists() {
            self.stash(from, "deleted").await?;
        }
        Ok(done)
    }

    /// Downloads the server copy of `rel` to a temp file and compares it with the one here.
    async fn same_as_server(&self, rel: &str) -> Result<bool, String> {
        let path = self.path(rel);
        let dir = path.parent().ok_or("No folder")?;
        let tmp = dir.join(format!("{TEMP_MARK}{}-cmp", uuid::Uuid::new_v4().simple()));
        let got = self.remote.download_file(&self.p.bucket, &self.key(rel), &tmp, &self.job).await;
        let same = got.is_ok() && {
            let (a, b) = (path.clone(), tmp.clone());
            tokio::task::spawn_blocking(move || same_content(&a, &b)).await.unwrap_or(false)
        };
        let _ = tokio::fs::remove_file(&tmp).await;
        got.map(|()| same)
    }

    /// Only on the server: the copy here goes to the Trash, if it is still as listed and doesn't
    /// differ from the server's (when the server gives a hash to check).
    async fn free(&self, rel: &str, l: &Stamp, r: &Stamp) -> Result<Done, String> {
        let path = self.path(rel);
        let md = std::fs::metadata(&path).map_err(|e| e.to_string())?;
        if local_stamp(&md).0 != *l {
            return Err("changed on this computer during the sync; next run".into());
        }
        let (p2, size, hash) = (path.clone(), l.size, r.hash().map(str::to_string));
        let differs = tokio::task::spawn_blocking(move || matches_server(&p2, size, hash.as_deref()) == Some(false))
            .await
            .unwrap_or(true);
        if differs {
            return Err("differs from the server copy; kept here".into());
        }
        tokio::task::spawn_blocking(move || trash(&path)).await.map_err(|e| e.to_string())??;
        Ok(Done::Ok(None))
    }
}

/// One sync run of pair `p` (`scope` = only those changed files). Returns a one-line summary.
pub async fn run(app: &AppHandle, p: &Pair, scope: Option<HashSet<String>>) -> Result<String, String> {
    let guard = claim(&p.id).ok_or("Already syncing")?;
    changed(app, &p.id);
    let started = now_ms();
    let full = scope.is_none();
    let res = run_inner(app, p, scope).await;
    drop(guard);
    let mut st = load_state(&p.id);
    // A run that failed before it got to the files (no server, no folder) is logged here.
    if let Err(e) = &res
        && !st.runs.last().is_some_and(|r| r.at >= started)
    {
        st.log(RunLog { at: started, ms: (now_ms() - started) as u64, full, text: e.clone(), ..Default::default() });
    }
    // Failed files try again by themselves a few times, waiting longer each time.
    let tries = st.issues.values().map(|i| i.tries).min().unwrap_or(0);
    if (1..=AUTO_RETRIES).contains(&tries) {
        let (app, id) = (app.clone(), p.id.clone());
        let wait = Duration::from_secs(60 * 4u64.pow(tries - 1));
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(wait).await;
            if load_state(&id).issues.values().any(|i| i.tries == tries) {
                kick(&app, &id);
            }
        });
    }
    st.last = Some(Last {
        at: now_ms(),
        text: match &res {
            Ok(t) => t.clone(),
            Err(e) => e.clone(),
        },
        ok: res.is_ok(),
    });
    let _ = write(&state_path(&p.id), &st);
    changed(app, &p.id);
    res
}

async fn run_inner(app: &AppHandle, p: &Pair, scope: Option<HashSet<String>>) -> Result<String, String> {
    let remote = app.state::<AppState>().remote(Some(&p.account))?;
    let starter = || -> StartJob {
        let (a, pp) = (app.clone(), p.clone());
        // The run shows in the activity card only when it moves files: a quiet check every few
        // minutes shouldn't flash a job (or a toast) each time.
        Box::new(move |account| {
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
        })
    };
    if let Some(s) = scope {
        match execute(&remote, p, starter(), Some(&s)).await {
            Err(e) if e == FULL => {}
            r => return r,
        }
    }
    execute(&remote, p, starter(), None).await
}

/// Creates a run's job when it has files to move; calling the returned closure finishes the job.
type StartJob = Box<dyn FnOnce(&str) -> (Arc<Job>, Box<dyn FnOnce() + Send>) + Send>;

/// Takes the pair out of RUNNING however a run or check ends (also when its task is aborted).
struct Guard(String);
impl Drop for Guard {
    fn drop(&mut self) {
        RUNNING.lock().unwrap().get_or_insert_default().remove(&self.0);
    }
}

/// Marks the pair busy (one run or check at a time); None when it already is.
fn claim(id: &str) -> Option<Guard> {
    RUNNING.lock().unwrap().get_or_insert_default().insert(id.to_string()).then(|| Guard(id.to_string()))
}

/// Compares both sides in full without changing anything: is every file in sync? Files the
/// server gives a hash for are read here and checked against it; the others count by size and
/// time (what the base remembers from the last transfer).
async fn verify(remote: &Remote, p: &Pair, job: &Job) -> Result<Check, String> {
    let started = (now_ms(), std::time::Instant::now());
    let st = load_state(&p.id);
    let root = PathBuf::from(&p.local);
    let rules = skip_rules(p);
    let (r2, rules2) = (root.clone(), rules.clone());
    let walking = tokio::task::spawn_blocking(move || walk(&r2, &rules2));
    // Listed in full: the saved listing is what's being checked.
    let (none, no_tags) = (Seen::new(), Tags::new());
    let (local, listed) = futures::join!(walking, list_remote(remote, p, (&none, &no_tags)));
    let (local, (listed, _)) = (local.map_err(|e| e.to_string())??, listed?);
    let (mut acts, _) =
        settle(one_way(plan(&local, &listed, &st.base), p.direction, p.keep_on_server), p, &root, &local, &listed);
    let moves = find_moves(&mut acts, &local, &listed, &st.base);

    let mut c = Check::default();
    let mut problems = vec![];
    let mut problem = |rel: &str, kind: &str, detail: String| {
        problems.push(CheckItem { rel: rel.to_string(), kind: kind.into(), detail });
    };
    let mut hashed = vec![];
    for (rel, act) in &acts {
        if let Some(i) = st.issues.get(rel) {
            problem(rel, "failed", format!("couldn't {} ({} tries): {}", i.what, i.tries, i.error));
            continue;
        }
        let (here, there) = (local.contains_key(rel), listed.contains_key(rel));
        let pending = |d: &str| d.to_string();
        match act {
            Act::Keep => match listed[rel].0.hash() {
                Some(h) => hashed.push((rel.clone(), local[rel].0.size, h.to_string())),
                None => c.by_stamp += 1,
            },
            Act::Forget if here && mode_of(p, rel) == Mode::Local => c.only_here += 1,
            Act::Forget if there && !here => c.only_server += 1,
            Act::Forget => {}
            Act::Ignore => c.one_way += 1,
            Act::Wait => problem(rel, "busy", pending("being saved here; synced once it settles")),
            Act::Open => problem(rel, "busy", pending("open in another app; updated here once it's closed")),
            Act::DeleteRemote | Act::DeleteLocal if st.pending.iter().any(|x| &x.rel == rel) => {
                problem(rel, "held", pending("deleted on one side; waits for your OK with many others"))
            }
            Act::Upload => problem(rel, "pending", pending("new or changed here, not on the server yet")),
            Act::Download => problem(rel, "pending", pending("new or changed on the server, not here yet")),
            Act::Conflict { .. } => {
                problem(rel, "pending", pending("changed on both sides; the next run keeps the newer"))
            }
            Act::DeleteRemote => problem(rel, "pending", pending("deleted here, still on the server")),
            Act::DeleteLocal => problem(rel, "pending", pending("deleted on the server, still here")),
            Act::ShelveRemote => problem(rel, "pending", pending("kept only here, but still on the server")),
            Act::FreeLocal => problem(rel, "pending", pending("kept only on the server, but still here")),
            Act::MoveRemote | Act::MoveLocal => {
                let from = moves.get(rel).cloned().unwrap_or_default();
                problem(rel, "pending", format!("moved from {from}; not moved on the other side yet"))
            }
        }
    }
    // Content checks, a few files at a time (each read once, in full).
    job.files_total.store(hashed.len() as u64, Ordering::Relaxed);
    job.bytes_total.store(hashed.iter().map(|h| h.1).sum(), Ordering::Relaxed);
    let checks: Vec<(String, Option<bool>)> = futures::stream::iter(hashed)
        .map(|(rel, size, h)| {
            let path = root.join(safe_rel(&rel));
            async move {
                let ok =
                    tokio::task::spawn_blocking(move || matches_server(&path, size, Some(&h))).await.ok().flatten();
                (rel, size, ok)
            }
        })
        .buffer_unordered(4)
        .map(|(rel, size, ok)| {
            job.files_done.fetch_add(1, Ordering::Relaxed);
            job.bytes_done.fetch_add(size, Ordering::Relaxed);
            (rel, ok)
        })
        .take_while(|_| std::future::ready(!job.cancelled()))
        .collect()
        .await;
    if job.cancelled() {
        return Err("Stopped".into());
    }
    for (rel, ok) in checks {
        match ok {
            Some(true) => c.by_hash += 1,
            None => c.by_stamp += 1,
            Some(false) => {
                problem(&rel, "differs", "same size and time, but the content differs from the server's".into())
            }
        }
    }
    c.in_sync = c.by_hash + c.by_stamp;
    let order = |k: &str| ["differs", "failed", "held", "pending", "busy"].iter().position(|x| *x == k);
    problems.sort_by(|a, b| order(&a.kind).cmp(&order(&b.kind)).then(a.rel.cmp(&b.rel)));
    c.more = problems.len().saturating_sub(LOG_ITEMS);
    problems.truncate(LOG_ITEMS);
    c.problems = problems;
    (c.at, c.ms) = (started.0, started.1.elapsed().as_millis() as u64);
    Ok(c)
}

/// One run against `remote` (see the module docs); `scope` = only these paths.
async fn execute(
    remote: &Arc<Remote>,
    p: &Pair,
    start: StartJob,
    scope: Option<&HashSet<String>>,
) -> Result<String, String> {
    let started = (now_ms(), std::time::Instant::now());
    let root = PathBuf::from(&p.local);
    let rules = skip_rules(p);
    let mut st = load_state(&p.id);
    let (local, (listed, tags)) = match scope {
        Some(s) => {
            if !root.is_dir() {
                return Err(format!("{} isn't there (an unplugged disk?)", root.display()));
            }
            (stat_scope(&root, &rules, s), (list_scope(remote, p, s).await?, Tags::new()))
        }
        None => {
            let (r2, rules2) = (root.clone(), rules.clone());
            let walking = tokio::task::spawn_blocking(move || walk(&r2, &rules2));
            // This computer and the server are listed at the same time.
            let (local, listed) = futures::join!(walking, list_remote(remote, p, (&st.rsnap, &st.rtags)));
            (local.map_err(|e| e.to_string())??, listed?)
        }
    };
    let base: BTreeMap<String, Base> = match scope {
        Some(s) => st.base.iter().filter(|(k, _)| s.contains(*k)).map(|(k, v)| (k.clone(), v.clone())).collect(),
        None => st.base.clone(),
    };
    let (mut acts, held) =
        settle(one_way(plan(&local, &listed, &base), p.direction, p.keep_on_server), p, &root, &local, &listed);
    HELD.lock().unwrap().get_or_insert_default().insert(p.id.clone(), held);
    let moves = find_moves(&mut acts, &local, &listed, &base);

    // Deletions go ahead (put aside as versions) unless it looks like a whole side went missing.
    let deletions: Vec<Pending> = acts
        .iter()
        .filter_map(|(rel, a)| match a {
            Act::DeleteRemote => Some(Pending { rel: rel.clone(), side: "remote".into(), size: listed[rel].0.size }),
            Act::DeleteLocal => Some(Pending { rel: rel.clone(), side: "local".into(), size: local[rel].0.size }),
            _ => None,
        })
        .collect();
    let hold = scope.is_none() && mass_delete(&deletions, local.len(), listed.len());

    let doing: Vec<&(String, Act)> = acts
        .iter()
        .filter(|(_, a)| match a {
            Act::Keep | Act::Forget | Act::Ignore | Act::Wait | Act::Open => false,
            Act::DeleteRemote | Act::DeleteLocal => !hold,
            _ => true,
        })
        .collect();
    let (job, finish) = if doing.is_empty() {
        (Arc::new(Job::untracked("sync", p.name.clone(), "", "", "")), Box::new(|| ()) as Box<dyn FnOnce() + Send>)
    } else {
        start(remote.account())
    };
    let size_of = |rel: &str, a: &Act| match a {
        Act::Upload => local.get(rel).map_or(0, |x| x.0.size),
        Act::Download => listed.get(rel).map_or(0, |x| x.0.size),
        Act::Conflict { local_newer } => {
            if *local_newer {
                local.get(rel).map_or(0, |x| x.0.size)
            } else {
                listed.get(rel).map_or(0, |x| x.0.size)
            }
        }
        _ => 0,
    };
    job.files_total.store(doing.len() as u64, Ordering::Relaxed);
    job.bytes_total.store(doing.iter().map(|(r, a)| size_of(r, a)).sum(), Ordering::Relaxed);

    let ctx =
        Ctx { remote, p, root: root.clone(), job: job.clone(), versions: Mutex::default(), made: Mutex::default() };
    // Small files many at a time, big ones at the provider's pace; the newest changes first.
    let size = |(rel, a): &&(String, Act)| size_of(rel, a);
    let newest = |(rel, _): &(String, Act)| std::cmp::Reverse(local.get(rel).or(listed.get(rel)).map_or(0, |x| x.1));
    let (mut small, mut big): (Vec<_>, Vec<_>) =
        doing.iter().map(|&(r, a)| (r.clone(), *a)).partition(|x| size(&x) < SMALL_FILE);
    small.sort_by_key(newest);
    big.sort_by_key(newest);
    let small_n = if remote.file_concurrency() < crate::transfer::FILE_CONCURRENCY {
        remote.file_concurrency() // providers that throttle (OneDrive) or share one link (iPhone)
    } else {
        SMALL_CONCURRENCY
    };
    #[cfg(test)]
    let small_n = match tests::SMALL_N.load(Ordering::Relaxed) {
        0 => small_n,
        n => n,
    };
    // Whole folders renamed or moved here: one server move each, before the files.
    let mut results: HashMap<String, Done> = HashMap::new();
    for (old, new, news) in folder_moves(&moves, &acts, &listed) {
        if job.cancelled() {
            break;
        }
        if let Some((parent, _)) = new.trim_end_matches('/').rsplit_once('/') {
            ctx.make_dirs(parent).await; // the folder's parents; the move makes the folder
        }
        let (from, to) = (format!("{}{old}", p.prefix), format!("{}{new}", p.prefix));
        if remote.transfer_within(&p.bucket, &from, &to, false, None).await.is_ok() {
            job.files_done.fetch_add(news.len() as u64, Ordering::Relaxed);
            results.extend(news.into_iter().map(|n| (n, Done::Ok(None))));
        }
    }
    small.retain(|(rel, _)| !results.contains_key(rel));
    big.retain(|(rel, _)| !results.contains_key(rel));
    let (lr, mr) = (&local, &moves);
    let one = |(rel, act): (String, Act)| ctx.act(rel, act, lr, &listed, mr);
    let (a, b) = futures::join!(
        futures::stream::iter(small).map(one).buffer_unordered(small_n).collect::<Vec<_>>(),
        futures::stream::iter(big).map(one).buffer_unordered(remote.file_concurrency()).collect::<Vec<_>>(),
    );
    results.extend(a.into_iter().chain(b));
    let cancelled = job.cancelled();

    // New base: what is in sync now. Uploaded files take the server's new tag from a fresh listing.
    let moved = doing.iter().any(|(_, a)| matches!(a, Act::Upload | Act::Conflict { .. } | Act::MoveRemote));
    let (fresh, fresh_tags) = if !moved {
        (listed.clone(), tags)
    } else {
        match scope {
            Some(s) => (list_scope(remote, p, s).await.unwrap_or_default(), Tags::new()),
            // Only the folders this run changed are listed again.
            None => list_remote(remote, p, (&listed, &tags)).await.unwrap_or_default(),
        }
    };
    let mut pending = vec![];
    let (mut up, mut down, mut both, mut deleted, mut freed, mut failed) = (0, 0, 0, 0, 0, 0);
    let mut renamed = 0;
    let mut items: Vec<RunItem> = vec![];
    let mut item = |rel: &str, what: &str, detail: String| {
        items.push(RunItem { rel: rel.to_string(), what: what.into(), detail });
    };
    let now = now_ms();
    for (rel, act) in &acts {
        let res = results.get(rel);
        match act {
            Act::Keep => {
                if let (Some(l), Some(r)) = (local.get(rel), listed.get(rel)) {
                    st.base.insert(rel.clone(), Base { l: l.0.clone(), r: r.0.clone() });
                }
            }
            Act::Forget => {
                // A move's old path is forgotten once the move is done, not before.
                let moved_to = moves.iter().find(|(_, from)| *from == rel).map(|(to, _)| to);
                if moved_to.is_none_or(|to| matches!(results.get(to), Some(Done::Ok(_)))) {
                    st.base.remove(rel);
                }
            }
            Act::Ignore => {}
            // Not logged: an autosaving file would fill the log. The scheduler looks again (`HELD`).
            Act::Wait | Act::Open => {}
            Act::DeleteRemote | Act::DeleteLocal if hold => {
                pending.extend(deletions.iter().filter(|d| &d.rel == rel).cloned());
                item(rel, "held", String::new());
            }
            Act::Upload | Act::Download | Act::Conflict { .. } | Act::MoveRemote | Act::MoveLocal => match res {
                Some(Done::Ok(after)) => {
                    let l = after.clone().or_else(|| local.get(rel).map(|x| x.0.clone()));
                    if let (Some(l), Some(r)) = (l, fresh.get(rel)) {
                        st.base.insert(rel.clone(), Base { l, r: r.0.clone() });
                    }
                    let from = || moves.get(rel).cloned().unwrap_or_default();
                    if matches!(act, Act::Upload | Act::Conflict { local_newer: true }) {
                        let mut all = UPLOADED.lock().unwrap();
                        let mine = all.get_or_insert_default().entry(p.id.clone()).or_default();
                        mine.retain(|_, t| now - *t < MAX_HOLD_MS);
                        mine.insert(rel.clone(), now_ms());
                    }
                    match act {
                        Act::Upload => (up += 1, item(rel, "uploaded", String::new())).1,
                        Act::Download => (down += 1, item(rel, "downloaded", String::new())).1,
                        Act::MoveRemote | Act::MoveLocal => (renamed += 1, item(rel, "moved", from())).1,
                        Act::Conflict { local_newer: true } => (both += 1, item(rel, "kept-here", String::new())).1,
                        _ => (both += 1, item(rel, "kept-server", String::new())).1,
                    }
                }
                Some(Done::Same) => {
                    if let (Some(l), Some(r)) = (local.get(rel), listed.get(rel)) {
                        st.base.insert(rel.clone(), Base { l: l.0.clone(), r: r.0.clone() });
                    }
                    item(rel, "same", String::new());
                }
                _ => failed += 1,
            },
            Act::DeleteRemote | Act::DeleteLocal | Act::ShelveRemote | Act::FreeLocal => match res {
                Some(Done::Ok(_) | Done::Same) => {
                    st.base.remove(rel);
                    let what = match act {
                        Act::FreeLocal => (freed += 1, "freed").1,
                        Act::ShelveRemote => (deleted += 1, "removed-server").1,
                        Act::DeleteRemote => (deleted += 1, "deleted-server").1,
                        _ => (deleted += 1, "deleted-here").1,
                    };
                    item(rel, what, String::new());
                }
                _ => failed += 1,
            },
        }
        // Failed files are remembered (and retried); anything else that ran clears its old failure.
        match res {
            Some(Done::Failed(e)) if !job.cancelled() => {
                let i = st.issues.entry(rel.clone()).or_insert_with(|| Issue { since: now, ..Default::default() });
                (i.rel, i.what, i.error, i.at) = (rel.clone(), act.verb().into(), e.clone(), now);
                i.tries += 1;
                item(rel, "failed", e.clone());
            }
            Some(Done::Failed(_)) => {}
            Some(_) => {
                st.issues.remove(rel);
            }
            None if matches!(act, Act::Keep | Act::Forget | Act::Ignore) => {
                st.issues.remove(rel);
            }
            None => {}
        }
    }
    // Failures of files that are gone from both sides.
    if scope.is_none() {
        st.issues.retain(|k, _| acts.iter().any(|(r, _)| r == k));
    }

    // Files only on the server, for the left pane's ☁ rows.
    let cloud_of = |rel: &String| {
        (mode_of(p, rel) == Mode::Server && !root.join(safe_rel(rel)).exists()).then(|| {
            let (s, m) = &fresh.get(rel).or(listed.get(rel))?;
            Some(CloudFile { size: s.size, modified: *m })
        })?
    };
    match scope {
        Some(s) => {
            st.pending.retain(|x| !s.contains(&x.rel));
            st.pending.extend(pending);
            st.cloud.retain(|k, _| !s.contains(k));
        }
        None => {
            st.pending = pending;
            st.cloud.clear();
        }
    }
    for rel in listed.keys().chain(fresh.keys()) {
        if let Some(c) = cloud_of(rel) {
            st.cloud.insert(rel.clone(), c);
        }
    }

    // The server listing to start from next time (a scoped run leaves it: its folders' tags
    // changed on the server, so the next full run lists them again anyway).
    if scope.is_none() {
        // Only names still on the server are worth keeping.
        st.rnames =
            rnames_of(&p.id).into_iter().filter(|(k, _)| fresh.contains_key(k) || listed.contains_key(k)).collect();
        if fresh_tags.is_empty() {
            st.rsnap.clear();
            st.rtags.clear();
        } else {
            st.rsnap = fresh.clone();
            st.rtags = fresh_tags;
        }
    }

    // Versions this run put aside, then the old ones dropped.
    st.versions.extend(ctx.versions.into_inner().unwrap());
    if scope.is_none() {
        prune(remote, p, &mut st.versions).await;
    }
    finish();
    let mut parts = vec![];
    if up > 0 {
        parts.push(format!("↑ {up}"));
    }
    if down > 0 {
        parts.push(format!("↓ {down}"));
    }
    if renamed > 0 {
        parts.push(format!("{renamed} moved or renamed"));
    }
    if both > 0 {
        parts.push(format!("{both} edited on both sides (newer kept)"));
    }
    if deleted > 0 {
        parts.push(format!("{deleted} deleted"));
    }
    if freed > 0 {
        parts.push(format!("{freed} now only on the server"));
    }
    if !st.pending.is_empty() {
        parts.push(match st.pending.len() {
            1 => "1 deletion waits for you".to_string(),
            n => format!("{n} deletions wait for you"),
        });
    }
    let res = if cancelled {
        Err("Stopped".to_string())
    } else if failed > 0 {
        Err(format!(
            "{} failed{}",
            if failed == 1 { "1 file".to_string() } else { format!("{failed} files") },
            if parts.is_empty() { String::new() } else { format!(" ({})", parts.join(", ")) }
        ))
    } else if !parts.is_empty() {
        Ok(parts.join(", "))
    } else if scope.is_some() {
        Ok("Up to date".into())
    } else {
        Ok(format!("Up to date ({} files)", local.len()))
    };
    // Problems first, so a long run's log keeps them.
    items.sort_by_key(|i| !matches!(i.what.as_str(), "failed" | "held" | "waits"));
    let more = items.len().saturating_sub(LOG_ITEMS);
    items.truncate(LOG_ITEMS);
    st.log(RunLog {
        at: started.0,
        ms: started.1.elapsed().as_millis() as u64,
        full: scope.is_none(),
        ok: res.is_ok(),
        text: res.clone().unwrap_or_else(|e| e),
        items,
        more,
        ..Default::default()
    });
    write(&state_path(&p.id), &st)?;
    res
}

/// Applies the waiting (mass) deletions — put aside as versions — or copies those files back.
async fn resolve_inner(remote: &Remote, p: &Pair, delete: bool) -> Result<(), String> {
    let mut st = load_state(&p.id);
    let pending = std::mem::take(&mut st.pending);
    if delete {
        let made = Mutex::default();
        for x in &pending {
            let v = if x.side == "remote" {
                shelve_remote(remote, p, &x.rel, x.size, "deleted", &made).await
            } else {
                let (id, root, rel) = (p.id.clone(), PathBuf::from(&p.local), x.rel.clone());
                tokio::task::spawn_blocking(move || stash_local(&id, &root, &rel, "deleted"))
                    .await
                    .map_err(|e| e.to_string())?
            };
            match v {
                Ok(v) => st.versions.push(v),
                Err(e) => {
                    write(&state_path(&p.id), &st)?;
                    return Err(e);
                }
            }
        }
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

/// The changed files as a run's scope, or None when only a full run can tell (a folder changed,
/// too many paths, a path outside the folder).
fn scope_of(p: &Pair, paths: &HashSet<PathBuf>) -> Option<HashSet<String>> {
    if paths.len() > SCOPE_MAX {
        return None;
    }
    scope_in(Path::new(&p.local), &skip_rules(p), &load_state(&p.id).base, paths)
}

fn scope_in(
    root: &Path,
    rules: &[Vec<char>],
    base: &BTreeMap<String, Base>,
    paths: &HashSet<PathBuf>,
) -> Option<HashSet<String>> {
    let mut out = HashSet::new();
    for path in paths {
        let rel = rel_of(root, path)?;
        if rel.is_empty() {
            return None;
        }
        if ignored(rules, &rel) {
            continue;
        }
        let pre = format!("{rel}/");
        let known_dir = || base.range(pre.clone()..).next().is_some_and(|(k, _)| k.starts_with(&pre));
        match std::fs::symlink_metadata(path) {
            // A folder the last run knew (our own downloads made it, or a file inside changed):
            // its files bring their own events. A new or renamed folder needs the full run.
            Ok(m) if m.is_dir() => {
                if !known_dir() {
                    return None;
                }
            }
            Ok(m) if m.is_file() => {
                // Unchanged since the last run (our own download, a permissions or tag change).
                if base.get(&rel).is_none_or(|b| b.l != local_stamp(&m).0) {
                    out.insert(rel);
                }
            }
            Ok(_) => {}
            Err(_) => {
                // Gone: a folder (files under it in the base) needs the full run.
                if known_dir() {
                    return None;
                }
                out.insert(rel);
            }
        }
    }
    Some(out)
}

/// The scheduler of one pair: waits for a local change, a timer or nothing, then runs. It reads
/// the pair again before each run, so settings changes apply without a restart.
async fn schedule(app: AppHandle, id: String, on_change: bool, on_server: bool, local: String) {
    let changed: Arc<Mutex<HashSet<PathBuf>>> = Arc::default();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<()>();
    // Changes on the server (`watch_server`); the task stops with this one.
    let (stx, mut srx) = tokio::sync::mpsc::unbounded_channel::<()>();
    let _server =
        on_server.then(|| AbortOnDrop(tauri::async_runtime::spawn(watch_server(app.clone(), id.clone(), stx))));
    let root = PathBuf::from(&local);
    let _watcher = if on_change {
        use notify::{RecursiveMode, Watcher};
        let seen = changed.clone();
        let top = root.clone();
        let mut w = notify::recommended_watcher(move |ev: notify::Result<notify::Event>| {
            let Ok(ev) = ev else { return };
            if matches!(ev.kind, notify::EventKind::Access(_)) {
                return;
            }
            // The system dropped events (too many at once): only a full run can tell what changed.
            let news: Vec<PathBuf> = if ev.need_rescan() {
                vec![top.clone()]
            } else {
                let ours = |x: &PathBuf| x.components().any(|c| skip_name(&c.as_os_str().to_string_lossy()));
                ev.paths.into_iter().filter(|x| !ours(x)).collect()
            };
            if !news.is_empty() {
                seen.lock().unwrap().extend(news);
                let _ = tx.send(());
            }
        })
        .ok();
        if let Some(w) = w.as_mut() {
            let _ = w.watch(&root, RecursiveMode::Recursive);
        }
        w
    } else {
        None
    };
    // Files a run held back (being saved, autosaving, open in an app) and when to look again.
    let mut again: HashMap<PathBuf, i64> = HashMap::new();
    // A run at start catches up with what changed while the app was closed.
    let mut due_now = true;
    loop {
        let mut scope = None;
        let mut from_server = false;
        if !due_now {
            let Some(p) = pair(&id) else { return };
            let timer = next_due(&p, chrono::Local::now())
                .map(|t| (t - chrono::Local::now()).to_std().unwrap_or_default())
                .unwrap_or(Duration::from_secs(60 * 60 * 24 * 365));
            let soon = again.values().min().map(|t| Duration::from_millis((t - now_ms()).max(500) as u64));
            let retry = soon.is_some_and(|s| s < timer);
            // Changes that came in during the last run are still waiting: no need to wait for more.
            let pending = !changed.lock().unwrap().is_empty();
            tokio::select! {
                _ = tokio::time::sleep(if retry { soon.unwrap_or(timer) } else { timer }), if !pending => {
                    if retry {
                        changed.lock().unwrap().extend(again.drain().map(|(k, _)| k));
                        scope = Some(std::mem::take(&mut *changed.lock().unwrap()));
                    }
                }
                Some(()) = srx.recv(), if !pending => {
                    while srx.try_recv().is_ok() {}
                    from_server = true;
                }
                _ = async {
                    if !pending {
                        rx.recv().await;
                    }
                    // Wait until the folder has been quiet for a moment.
                    while let Ok(Some(())) = tokio::time::timeout(SETTLE, rx.recv()).await {}
                } => {
                    changed.lock().unwrap().extend(again.drain().map(|(k, _)| k));
                    scope = Some(std::mem::take(&mut *changed.lock().unwrap()));
                }
            }
        }
        due_now = false;
        let Some(p) = pair(&id) else { return };
        if !(sync_on(&app) && p.enabled) {
            continue;
        }
        // The watcher saw a change while a run was busy: that run may have caught it already.
        if from_server && server_moved(&app, &p).await == Ok(Some(false)) {
            continue;
        }
        let ran = match scope.map(|paths| scope_of(&p, &paths)) {
            Some(Some(s)) if s.is_empty() => false,
            Some(s) => run(&app, &p, s).await.is_ok(),
            None => run(&app, &p, None).await.is_ok(),
        };
        // Changes made during the run stay in `changed` for the next turn; our own downloads
        // among them are dropped there (unchanged since the run). Held files get another look.
        if ran && let Some(held) = HELD.lock().unwrap().get_or_insert_default().remove(&id) {
            again.extend(held.into_iter().map(|(rel, t)| (root.join(safe_rel(&rel)), t)));
        }
    }
}

/// Aborts a task when dropped (a scheduler's server watcher stops with it).
struct AbortOnDrop(tauri::async_runtime::JoinHandle<()>);
impl Drop for AbortOnDrop {
    fn drop(&mut self) {
        self.0.abort();
    }
}

/// How often the server folder's ETag is checked when the server can't push: window shown, hidden.
const POLL: Duration = Duration::from_secs(30);
const POLL_HIDDEN: Duration = Duration::from_secs(120);
/// With Client Push, a check this often anyway (a lost message, a change during a busy run).
const PUSH_CHECK: Duration = Duration::from_secs(10 * 60);
/// After the push connection drops: ETag checks for this long, then connect again.
const PUSH_RETRY: Duration = Duration::from_secs(5 * 60);

/// Has the pair's server folder changed since the last full run listed it? None: the provider has
/// no folder marker (Nextcloud has; the others pick server changes up with the timer).
async fn server_moved(app: &AppHandle, p: &Pair) -> Result<Option<bool>, String> {
    let remote = app.state::<AppState>().remote(Some(&p.account))?;
    let Some(tag) = remote.folder_tag(&p.prefix).await? else { return Ok(None) };
    Ok(Some(load_state(&p.id).rtags.get("") != Some(&tag)))
}

/// Watches the pair's server folder and sends to `tx` when it changed since the last run: over
/// Client Push where the server runs it, else by checking the folder's ETag every 30 s (2 min while
/// the window is hidden, ADR-057). Each check is one small PROPFIND; nothing else happens unless
/// the ETag moved. Ends at once for providers without folder ETags.
async fn watch_server(app: AppHandle, id: String, tx: tokio::sync::mpsc::UnboundedSender<()>) {
    let check = |tx: &tokio::sync::mpsc::UnboundedSender<()>| {
        let (app, id, tx) = (app.clone(), id.clone(), tx.clone());
        async move {
            let Some(p) = pair(&id) else { return Ok(None) };
            let moved = server_moved(&app, &p).await;
            if moved == Ok(Some(true)) {
                let _ = tx.send(());
            }
            moved
        }
    };
    // ETag checks for `how_long` (forever: None).
    let poll = |how_long: Option<Duration>| {
        let check = &check;
        let tx = tx.clone();
        async move {
            let until = how_long.map(|d| tokio::time::Instant::now() + d);
            while until.is_none_or(|u| tokio::time::Instant::now() < u) {
                tokio::time::sleep(if crate::tray::visible() { POLL } else { POLL_HIDDEN }).await;
                let _ = check(&tx).await;
            }
        }
    };
    loop {
        // No marker on this provider: nothing to watch. No server right now: try again later.
        match check(&tx).await {
            Ok(None) => return,
            Err(_) => {
                tokio::time::sleep(Duration::from_secs(60)).await;
                continue;
            }
            Ok(Some(_)) => {}
        }
        let Some(p) = pair(&id) else { return };
        let Ok(remote) = app.state::<AppState>().remote(Some(&p.account)) else { return };
        let ws = match remote.push_endpoint().await {
            Ok(Some(ws)) => ws,
            // No Client Push on this server: ETag checks (the endpoint is asked again now and then,
            // in case the admin installs it).
            _ => {
                poll(Some(Duration::from_secs(30 * 60))).await;
                continue;
            }
        };
        let (ntx, mut nrx) = tokio::sync::mpsc::unbounded_channel::<()>();
        let ready = ntx.clone();
        let listening = remote.push_listen(
            &ws,
            // Signed in: catch up with what changed while not connected.
            move || {
                let _ = ready.send(());
            },
            move || {
                let _ = ntx.send(());
            },
        );
        let checking = async {
            loop {
                let _ = tokio::time::timeout(PUSH_CHECK, nrx.recv()).await;
                // Messages come in bursts (someone uploading many files): one check after them.
                while let Ok(Some(())) = tokio::time::timeout(Duration::from_secs(1), nrx.recv()).await {}
                let _ = check(&tx).await;
            }
        };
        tokio::select! {
            r = listening => {
                if let Err(e) = r {
                    crate::diag::log("sync", &format!("{}: Client Push ended ({e}); checking every 30 s", p.name));
                }
            }
            _ = checking => {}
        }
        poll(Some(PUSH_RETRY)).await;
    }
}

/// A pair started or ended a run (or a check): the UI and the tray menu show it.
fn changed(app: &AppHandle, id: &str) {
    let _ = app.emit("sync", id);
    update_tray(app);
}

/// The tray menu's line for a pair: what it's doing or needs, at a glance.
/// The pair's tray line: its icon (a file in `src-tauri/icons/menu`, see `tray::icon`) and text.
fn tray_text(v: &PairView) -> (&'static str, String) {
    let n = &v.pair.name;
    let s = |k: usize| if k == 1 { "" } else { "s" };
    if v.running {
        ("sync-run", format!("{n} — syncing…"))
    } else if !v.pair.enabled {
        ("sync-paused", format!("{n} — paused"))
    } else if !v.pending.is_empty() {
        ("sync-warn", format!("{n} — {} deletion{} wait for you", v.pending.len(), s(v.pending.len())))
    } else if v.issues > 0 {
        ("sync-fail", format!("{n} — {} file{} couldn't sync", v.issues, s(v.issues)))
    } else {
        match &v.last {
            Some(l) if !l.ok => ("sync-fail", format!("{n} — last sync failed")),
            Some(l) => {
                let at = chrono::DateTime::from_timestamp_millis(l.at).map(|t| t.with_timezone(&chrono::Local));
                ("sync-ok", format!("{n} — synced {}", at.map(|t| t.format("%H:%M").to_string()).unwrap_or_default()))
            }
            None => ("sync-new", format!("{n} — not synced yet")),
        }
    }
}

/// Shows the pairs in the tray menu (none while the experiment is off).
fn update_tray(app: &AppHandle) {
    let lines = if sync_on(app) {
        sync_pairs()
            .iter()
            .map(|v| {
                let (icon, text) = tray_text(v);
                (v.pair.id.clone(), icon, text)
            })
            .collect()
    } else {
        vec![]
    };
    crate::tray::set_syncs(app, lines);
}

/// The tray menu's pair was chosen: sync it now, or open the window when deletions wait for an
/// answer there.
pub fn run_from_tray(app: &AppHandle, id: &str) {
    let Some(p) = pair(id) else { return };
    if !load_state(id).pending.is_empty() {
        crate::tray::show_main(app);
        let _ = app.emit("tray-open-sync", ());
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = run(&app, &p, None).await;
    });
}

/// (Re)starts every pair's scheduler, or stops them all when the experiment is off.
pub fn restart(app: &AppHandle) {
    update_tray(app);
    let mut tasks = TASKS.lock().unwrap();
    let tasks = tasks.get_or_insert_default();
    for (_, t) in tasks.drain() {
        t.abort();
    }
    if !sync_on(app) {
        return;
    }
    for p in pairs().into_iter().filter(|p| p.enabled) {
        let task = schedule(app.clone(), p.id.clone(), p.on_change, p.on_server, p.local.clone());
        tasks.insert(p.id, tauri::async_runtime::spawn(task));
    }
}

pub fn init(app: &AppHandle) {
    if let Ok(d) = app.path().app_config_dir() {
        let _ = DIR.set(d);
    }
    restart(app);
}

/// Runs a pair in the background (after a settings change), unless it's running already.
fn kick(app: &AppHandle, id: &str) {
    let Some(p) = pair(id) else { return };
    if is_running(id) || !sync_on(app) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = run(&app, &p, None).await;
    });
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
    pair.modes.retain(|k, _| !k.trim_matches('/').is_empty());
    let mut list = pairs();
    match list.iter_mut().find(|p| p.id == pair.id) {
        Some(slot) => {
            // A pair moved to other folders starts over: the old base describes other files.
            if (&slot.local, &slot.account, &slot.bucket, &slot.prefix)
                != (&pair.local, &pair.account, &pair.bucket, &pair.prefix)
            {
                let mut st = load_state(&pair.id);
                st.base.clear();
                st.pending.clear();
                st.cloud.clear();
                st.rsnap.clear();
                st.rtags.clear();
                st.issues.clear();
                st.check = None;
                let _ = write(&state_path(&pair.id), &st);
            } else if slot.skip != pair.skip {
                // Files skipped until now aren't in the saved server listing: list it all again.
                let mut st = load_state(&pair.id);
                st.rsnap.clear();
                st.rtags.clear();
                let _ = write(&state_path(&pair.id), &st);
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
    // The vault stays: its versions are the user's files. It goes to the Trash as a whole.
    let v = vault_dir(&id);
    if v.exists() {
        let _ = trash(&v);
    }
    restart(&app);
    Ok(sync_pairs())
}

/// Runs a pair now (also a paused one). Returns the run's summary.
#[tauri::command]
pub async fn sync_now(app: AppHandle, id: String) -> Result<String, String> {
    let p = pair(&id).ok_or("That sync pair no longer exists")?;
    run(&app, &p, None).await
}

/// Answers a pair's waiting deletions: `delete` = go ahead, otherwise copy them back. Then syncs.
#[tauri::command]
pub async fn sync_resolve(app: AppHandle, id: String, delete: bool) -> Result<String, String> {
    let p = pair(&id).ok_or("That sync pair no longer exists")?;
    if is_running(&id) {
        return Err("Wait for the running sync to finish".into());
    }
    let remote = app.state::<AppState>().remote(Some(&p.account))?;
    resolve_inner(&remote, &p, delete).await?;
    run(&app, &p, None).await
}

/// The experiment was switched on or off.
#[tauri::command]
pub fn sync_restart(app: AppHandle) {
    restart(&app);
}

/// Sets where `rel` lives (Choose what syncs) and syncs the pair in the background.
#[tauri::command]
pub fn sync_set_mode(app: AppHandle, id: String, rel: String, mode: Mode) -> Result<Vec<PairView>, String> {
    let rel = rel.trim_matches('/').to_string();
    if rel.is_empty() {
        return Err("Choose a folder or file inside the pair".into());
    }
    let mut list = pairs();
    let p = list.iter_mut().find(|p| p.id == id).ok_or("That sync pair no longer exists")?;
    set_mode(p, &rel, mode)?;
    save_pairs(&list)?;
    kick(&app, &id);
    Ok(sync_pairs())
}

/// `rel` → `mode`. A folder's choice applies to everything inside it: the choices made below it
/// go, and something inside a folder kept on the server (or on this computer) can't choose
/// otherwise; change the folder instead. "Sync" is the default, so it removes the entry.
fn set_mode(p: &mut Pair, rel: &str, mode: Mode) -> Result<(), String> {
    let rel = nfc(rel);
    if let Some((dir, m)) = mode_entry(p, &rel).filter(|(k, _)| *k != rel) {
        if m == mode {
            return Ok(());
        }
        return Err(format!("“{dir}” decides for everything inside it ({}): change that folder instead", m.label()));
    }
    p.modes.retain(|k, _| !within(&nfc(k), &rel));
    if mode != Mode::Sync {
        p.modes.insert(rel, mode);
    }
    Ok(())
}

// ---------- the pair form: compare first, then choose ----------

/// Both folders listed for the pair form (step 2, Compare), before any rule applies. One at a
/// time: the form's. `sync_tree` reads it level by level.
struct Scan {
    key: String,
    local: Seen,
    remote: Seen,
    base: BTreeMap<String, Base>,
}

static SCAN: Mutex<Option<Scan>> = Mutex::new(None);

/// What a scan depends on: the folders and the skip patterns.
fn scan_key(p: &Pair) -> String {
    format!("{}|{}|{}|{}|{}", p.local, p.account, p.bucket, p.prefix, p.skip.join(","))
}

/// How the two sides compare (files): only here, only on the server, different, the same.
#[derive(Serialize, Default, Clone, Copy, Debug, PartialEq)]
pub struct Diff {
    pub here: usize,
    pub server: usize,
    pub differ: usize,
    pub same: usize,
    pub here_bytes: u64,
    pub server_bytes: u64,
    /// Different files whose copy here is the newer one (the rest are newer on the server).
    pub here_newer: usize,
}

impl Diff {
    fn add(&mut self, o: &Diff) {
        self.here += o.here;
        self.server += o.server;
        self.differ += o.differ;
        self.same += o.same;
        self.here_bytes += o.here_bytes;
        self.server_bytes += o.server_bytes;
        self.here_newer += o.here_newer;
    }

    /// One file. Without a saved base (a new pair) the same size counts as the same, as the first
    /// run decides; with one, a side that changed since the last sync makes it different.
    fn of(l: Option<&(Stamp, i64)>, r: Option<&(Stamp, i64)>, b: Option<&Base>) -> Diff {
        let mut d = Diff::default();
        match (l, r) {
            (Some((l, _)), None) => {
                d.here = 1;
                d.here_bytes = l.size;
            }
            (None, Some((r, _))) => {
                d.server = 1;
                d.server_bytes = r.size;
            }
            (Some((l, lm)), Some((r, rm))) => {
                let changed = match b {
                    Some(b) => *l != b.l || *r != b.r,
                    None => false,
                };
                if l.size != r.size || changed {
                    d.differ = 1;
                    d.here_newer = usize::from(lm >= rm);
                } else {
                    d.same = 1;
                }
            }
            (None, None) => {}
        }
        d
    }
}

/// Lists both folders of a pair (saved or not) and says how they compare. Errors on either side
/// are the answer, never hidden: the form shows them on step 2.
#[tauri::command]
pub async fn sync_scan(state: tauri::State<'_, AppState>, mut pair: Pair) -> Result<Diff, String> {
    if !pair.prefix.is_empty() && !pair.prefix.ends_with('/') {
        pair.prefix.push('/');
    }
    if pair.local.trim().is_empty() || !Path::new(&pair.local).is_dir() {
        return Err("Choose a folder on this computer".into());
    }
    let remote = state.remote(Some(&pair.account))?;
    // A saved pair on the same folders: its last listing and base (only changed folders are listed
    // again on Nextcloud, and "different" means changed since the last sync).
    let saved = self::pair(&pair.id).filter(|s| {
        (&s.local, &s.account, &s.bucket, &s.prefix) == (&pair.local, &pair.account, &pair.bucket, &pair.prefix)
    });
    let st = if saved.is_some() { load_state(&pair.id) } else { PairState::default() };
    let (root, rules) = (PathBuf::from(&pair.local), skip_rules(&pair));
    let walking = async { tokio::task::spawn_blocking(move || walk(&root, &rules)).await.map_err(|e| e.to_string())? };
    let (local, listed) = futures::join!(walking, list_remote(&remote, &pair, (&st.rsnap, &st.rtags)));
    let (local, (remote, _)) = (local?, listed.map_err(|e| format!("The server folder: {e}"))?);
    let mut total = Diff::default();
    for rel in local.keys().chain(remote.keys().filter(|k| !local.contains_key(*k))) {
        total.add(&Diff::of(local.get(rel), remote.get(rel), st.base.get(rel)));
    }
    *SCAN.lock().unwrap() = Some(Scan { key: scan_key(&pair), local, remote, base: st.base });
    Ok(total)
}

/// One row of the "Choose what syncs" tree.
#[derive(Serialize)]
pub struct TreeRow {
    pub name: String,
    pub rel: String,
    pub dir: bool,
    /// How the two sides compare (a folder: everything inside it).
    pub diff: Diff,
    pub mode: Mode,
    /// The mode is set on this row itself (not inherited).
    pub set: bool,
}

/// The folders and files directly in `rel` (both sides merged) from the last `sync_scan` of these
/// folders. Folders show only through the files inside them (empty folders aren't synced).
#[tauri::command]
pub fn sync_tree(mut pair: Pair, rel: String) -> Result<Vec<TreeRow>, String> {
    if !pair.prefix.is_empty() && !pair.prefix.ends_with('/') {
        pair.prefix.push('/');
    }
    let scan = SCAN.lock().unwrap();
    let s = scan.as_ref().filter(|s| s.key == scan_key(&pair)).ok_or("Compare the folders first")?;
    Ok(tree_rows(&pair, s, rel.trim_matches('/')))
}

fn tree_rows(pair: &Pair, s: &Scan, rel: &str) -> Vec<TreeRow> {
    let pre = if rel.is_empty() { String::new() } else { format!("{rel}/") };
    let below = |m: &Seen| -> Vec<String> {
        m.range(pre.clone()..).take_while(|(k, _)| k.starts_with(&pre)).map(|(k, _)| k.clone()).collect()
    };
    let files: BTreeSet<String> = below(&s.local).into_iter().chain(below(&s.remote)).collect();
    let mut rows: BTreeMap<String, (bool, Diff)> = BTreeMap::new();
    for f in &files {
        let rest = &f[pre.len()..];
        let (name, dir) = match rest.split_once('/') {
            Some((n, _)) => (n, true),
            None => (rest, false),
        };
        let row = rows.entry(name.to_string()).or_insert((dir, Diff::default()));
        row.1.add(&Diff::of(s.local.get(f), s.remote.get(f), s.base.get(f)));
    }
    let mut out: Vec<TreeRow> = rows
        .into_iter()
        .map(|(name, (dir, diff))| {
            let r = format!("{pre}{name}");
            let set = mode_entry(pair, &r).is_some_and(|(k, _)| k == r);
            TreeRow { mode: mode_of(pair, &r), set, name, rel: r, dir, diff }
        })
        .collect();
    out.sort_by(|a, b| b.dir.cmp(&a.dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    out
}

/// A ☁ row for the left pane: something in `path` kept only on the server.
#[derive(Serialize)]
pub struct CloudRow {
    pub key: String,
    pub name: String,
    pub size: u64,
    pub modified: Option<i64>,
    pub dir: bool,
    pub pair: String,
    pub rel: String,
    pub account: String,
    pub bucket: String,
    /// The server key (a folder ends with "/").
    pub remote_key: String,
}

/// What a local folder holds only on the server (files and folders not on this computer).
#[tauri::command]
pub fn sync_cloud(path: String) -> Vec<CloudRow> {
    let here = PathBuf::from(&path);
    let mut out = vec![];
    for p in pairs() {
        let root = Path::new(&p.local);
        let Some(dir_rel) = rel_of(root, &here) else { continue };
        let st = load_state(&p.id);
        let pre = if dir_rel.is_empty() { String::new() } else { format!("{dir_rel}/") };
        let mut folders: BTreeMap<String, (u64, i64)> = BTreeMap::new();
        for (rel, c) in st.cloud.iter().filter(|(k, _)| k.starts_with(&pre)) {
            let rest = &rel[pre.len()..];
            let name = rest.split('/').next().unwrap_or(rest);
            if here.join(name).exists() && !rest.contains('/') {
                continue;
            }
            if rest.contains('/') {
                if here.join(name).exists() {
                    continue; // the folder is here; its ☁ files show inside it
                }
                let f = folders.entry(name.to_string()).or_default();
                f.0 += c.size;
                f.1 = f.1.max(c.modified);
            } else {
                out.push(CloudRow {
                    key: here.join(name).to_string_lossy().into(),
                    name: name.into(),
                    size: c.size,
                    modified: Some(c.modified),
                    dir: false,
                    pair: p.id.clone(),
                    rel: rel.clone(),
                    account: p.account.clone(),
                    bucket: p.bucket.clone(),
                    remote_key: rkey(&p, rel),
                });
            }
        }
        for (name, (size, modified)) in folders {
            let rel = format!("{pre}{name}");
            out.push(CloudRow {
                key: here.join(&name).to_string_lossy().into(),
                name,
                size,
                modified: Some(modified),
                dir: true,
                pair: p.id.clone(),
                remote_key: format!("{}{rel}/", p.prefix),
                rel,
                account: p.account.clone(),
                bucket: p.bucket.clone(),
            });
        }
    }
    out
}

/// A pair's versions, newest first.
#[tauri::command]
pub fn sync_versions(id: String) -> Vec<Version> {
    let mut v = load_state(&id).versions;
    v.sort_by_key(|v| std::cmp::Reverse(v.at));
    v
}

/// The pair's detail view: failed files, the run log (newest first) and the last check.
#[tauri::command]
pub fn sync_status(id: String) -> Status {
    let st = load_state(&id);
    let mut runs = st.runs;
    runs.reverse();
    Status { files: st.base.len(), issues: st.issues.into_values().collect(), runs, check: st.check }
}

/// Checks the whole pair (see `verify`); shows as a job while it reads files.
#[tauri::command]
pub async fn sync_verify(app: AppHandle, id: String) -> Result<Check, String> {
    let p = pair(&id).ok_or("That sync pair no longer exists")?;
    let guard = claim(&id).ok_or("Wait for the running sync to finish")?;
    changed(&app, &id);
    let remote = app.state::<AppState>().remote(Some(&p.account))?;
    let job = Job::new(&app, "sync", format!("Checking {}", p.name), remote.account(), &p.bucket, &p.prefix);
    let (tx, rx) = tokio::sync::oneshot::channel::<()>();
    job.clone().spawn(app.clone(), async move {
        let _ = rx.await;
    });
    let res = verify(&remote, &p, &job).await;
    let _ = tx.send(());
    if let Ok(c) = &res {
        let mut st = load_state(&id);
        st.check = Some(c.clone());
        write(&state_path(&id), &st)?;
    }
    drop(guard);
    changed(&app, &id);
    res
}

/// Files whose two copies differ although the last sync matched them: forgotten, so the next run
/// compares them afresh (identical content stays; otherwise the newer edit wins, the other kept
/// as a version). Then that run starts.
#[tauri::command]
pub fn sync_repair(app: AppHandle, id: String, rels: Vec<String>) -> Result<(), String> {
    if is_running(&id) {
        return Err("Wait for the running sync to finish".into());
    }
    let mut st = load_state(&id);
    for r in &rels {
        st.base.remove(r);
        st.issues.remove(r);
    }
    if let Some(c) = &mut st.check {
        c.problems.retain(|x| !rels.contains(&x.rel));
    }
    write(&state_path(&id), &st)?;
    kick(&app, &id);
    Ok(())
}

/// Puts a version back at its place. The copy there now (if any) becomes a version itself, and the
/// pair syncs the restored file in the background.
#[tauri::command]
pub async fn sync_restore(app: AppHandle, id: String, version: String) -> Result<String, String> {
    let p = pair(&id).ok_or("That sync pair no longer exists")?;
    if is_running(&id) {
        return Err("Wait for the running sync to finish".into());
    }
    let remote = app.state::<AppState>().remote(Some(&p.account))?;
    let msg = restore(&remote, &p, &version).await?;
    kick(&app, &id);
    Ok(msg)
}

async fn restore(remote: &Remote, p: &Pair, version: &str) -> Result<String, String> {
    let mut st = load_state(&p.id);
    let v = st.versions.iter().find(|v| v.id == version).cloned().ok_or("That version is gone")?;
    let root = PathBuf::from(&p.local);
    let path = root.join(safe_rel(&v.rel));
    let dir = path.parent().ok_or("No folder")?.to_path_buf();
    tokio::fs::create_dir_all(&dir).await.map_err(|e| e.to_string())?;
    let tmp = dir.join(format!("{TEMP_MARK}{}-{}", uuid::Uuid::new_v4().simple(), crate::util::file_name(&v.rel)));
    let got = if v.place == "here" {
        let (id, v2, t2) = (p.id.clone(), v.clone(), tmp.clone());
        tokio::task::spawn_blocking(move || unstash(&id, &v2, &t2)).await.map_err(|e| e.to_string())?
    } else {
        let job = Job::untracked("sync", p.name.clone(), "", "", "");
        remote.download_file(&p.bucket, &v.file, &tmp, &job).await
    };
    if let Err(e) = got {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Err(e);
    }
    if path.exists() {
        let (id, root2, rel) = (p.id.clone(), root.clone(), v.rel.clone());
        let stashed = tokio::task::spawn_blocking(move || stash_local(&id, &root2, &rel, "replaced"))
            .await
            .map_err(|e| e.to_string())
            .and_then(|r| r);
        match stashed {
            Ok(nv) => st.versions.push(nv),
            Err(e) => {
                let _ = tokio::fs::remove_file(&tmp).await;
                return Err(e);
            }
        }
    }
    tokio::fs::rename(&tmp, &path).await.map_err(|e| e.to_string())?;
    // The base stays: the restored copy is new here (its own time), so the next run uploads it.
    write(&state_path(&p.id), &st)?;
    Ok(format!("Restored “{}”", crate::util::file_name(&v.rel)))
}

#[cfg(test)]
mod tests;
