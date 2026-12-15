//! Folder sizes for the local pane: a live index on top of the scanner in `scan.rs` (ADR-022).
//!
//! - `folder_sizes(path, dirs, auto)` is called whenever the local pane shows a folder. It
//!   answers from the index right away and, if needed, scans `path` in the background. Totals
//!   stream to the UI as `"dir-sizes"` events (batched every ~100 ms) as each subfolder finishes.
//! - Scanned roots stay indexed and are watched (FSEvents / ReadDirectoryChangesW / inotify), so
//!   going back to a folder is instant and sizes follow changes: only the changed folder is
//!   re-read and the difference is applied to its ancestors. When the shown folder's own entries
//!   change, the event says `relist` and the pane lists it again (live folder view).
//! - Idle stays idle (ADR-057): changes inside build output, package caches, `.git`, `~/Library`
//!   and `~/.cache` are dropped in the watcher callback, bursts settle for 1 s, and while the
//!   window is hidden to the tray changes are only noted (`parked`) and no events are sent;
//!   [`resume`] catches up when it's shown.
//! - Automatic scans are polite: low-priority threads, never another volume, and on macOS they
//!   skip folders that would trigger a privacy prompt (Desktop, Documents, Downloads, ~/Library…)
//!   unless the user has already opened them in NoExplorer. The Σ button scans everything.
//! - Cloud-synced folders (cloud.rs: iCloud Drive, Google Drive, OneDrive, Dropbox, Nextcloud…)
//!   aren't entered: they're reported with their service (`DirSize::cloud`). Inside one, sizes
//!   come only from Σ, which then counts it (ADR-049).
//! - The last totals of folders the pane has shown are kept across launches (`Seen`, in the OS
//!   cache folder). Opening a folder the index doesn't cover yet (after a restart, or once its root
//!   was evicted) shows those at once, marked `stale`, while the scan refreshes them.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant, SystemTime};

use notify::{RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::scan::{self, Options, Sink, Totals};

/// Indexed roots kept (and watched) at once; the least recently used one is dropped.
const MAX_ROOTS: usize = 6;
/// Upper bound on indexed folders across roots (≈ 100 bytes each).
const MAX_DIRS: usize = 1_500_000;

/// Folders whose last totals are remembered across launches (≈ 100 bytes each on disk).
const MAX_SEEN: usize = 20_000;

#[derive(Serialize, Clone)]
pub struct DirSize {
    path: String,
    #[serde(flatten)]
    totals: Totals,
    /// From a previous scan (remembered), not the live index: a refresh may change it.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    stale: bool,
    /// A cloud-synced folder, not counted: the service that syncs it.
    #[serde(skip_serializing_if = "Option::is_none")]
    cloud: Option<&'static str>,
}

/// Payload of the `"dir-sizes"` event and the `folder_sizes` result. Mirrors `DirSizes` in `src/types.ts`.
#[derive(Serialize, Clone)]
pub struct DirSizes {
    /// The folder these sizes belong to (the local pane's folder when sent).
    folder: String,
    /// Totals of subfolders of `folder`.
    sizes: Vec<DirSize>,
    /// Total of `folder` itself, once known.
    total: Option<Totals>,
    /// `total` is remembered from a previous scan (see `DirSize::stale`).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    total_stale: bool,
    /// A scan that will report more is running.
    scanning: bool,
    /// Entries of `folder` itself changed on disk (added, removed, renamed): list it again.
    relist: bool,
    /// `folder` is inside a cloud-synced folder (this service): no automatic sizes, Σ counts it.
    #[serde(skip_serializing_if = "Option::is_none")]
    cloud: Option<&'static str>,
}

struct Root {
    path: PathBuf,
    /// Automatic scans skip protected folders; manual (Σ) ones don't.
    auto: bool,
    /// Cloud folders below aren't entered (false only for Σ inside a cloud folder).
    skip_cloud: bool,
    _watcher: Option<notify::RecommendedWatcher>,
}

struct Running {
    root: PathBuf,
    auto: bool,
    skip_cloud: bool,
    cancel: Arc<AtomicBool>,
}

#[derive(Default)]
struct Inner {
    /// Totals of every indexed folder.
    map: HashMap<PathBuf, Totals>,
    /// Indexed + watched roots, least recently used first.
    roots: Vec<Root>,
    running: Option<Running>,
    /// Folder shown in the local pane: only its subfolders are reported.
    focus: Option<PathBuf>,
    /// Folders finished since the last event.
    dirty: Vec<PathBuf>,
    /// The focus folder's own entries changed since the last event.
    relist: bool,
    /// Cloud-synced folders the scans found (not entered), and their service.
    cloud: HashMap<PathBuf, &'static str>,
}

#[derive(Default)]
pub struct SizeIndex {
    inner: Mutex<Inner>,
    wake: Condvar,
    /// macOS privacy-protected folders the user has opened in the app (so access is granted).
    /// Kept in `<app config dir>/granted.json`.
    granted: Mutex<HashSet<PathBuf>>,
    granted_file: Option<PathBuf>,
    seen: Mutex<Seen>,
    /// Copy of `Inner::focus` for the watchers' event filter (no contention with scans).
    focus_dir: Mutex<Option<PathBuf>>,
    /// Changes seen while the window was hidden, re-read when it's shown ([`resume`]).
    parked: Mutex<Changes>,
}

/// Last known totals of folders the local pane has shown, kept in `<OS cache dir>/folder-sizes.json`.
#[derive(Default)]
struct Seen {
    /// Totals and when they were last seen fresh (Unix seconds).
    map: HashMap<PathBuf, (Totals, u64)>,
    file: Option<PathBuf>,
    changed: bool,
    saved: Option<Instant>,
}

impl Seen {
    fn load(file: Option<PathBuf>) -> Seen {
        let entries: Vec<(PathBuf, Totals, u64)> = file
            .as_ref()
            .and_then(|f| std::fs::read(f).ok())
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        Seen { map: entries.into_iter().map(|(p, t, at)| (p, (t, at))).collect(), file, ..Default::default() }
    }

    fn remember(&mut self, items: impl IntoIterator<Item = (PathBuf, Totals)>) {
        let now = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        for (p, t) in items {
            self.map.insert(p, (t, now));
            self.changed = true;
        }
    }

    /// Writes the file (oldest folders dropped beyond [`MAX_SEEN`]), at most every 10 s unless `now`.
    fn save(&mut self, now: bool) {
        if !self.changed || (!now && self.saved.is_some_and(|t| t.elapsed() < Duration::from_secs(10))) {
            return;
        }
        if self.map.len() > MAX_SEEN {
            let mut by_age: Vec<(PathBuf, u64)> = self.map.iter().map(|(p, (_, at))| (p.clone(), *at)).collect();
            by_age.sort_by_key(|(_, at)| *at);
            for (p, _) in by_age.into_iter().take(self.map.len() - MAX_SEEN * 9 / 10) {
                self.map.remove(&p);
            }
        }
        self.changed = false;
        self.saved = Some(Instant::now());
        let Some(f) = &self.file else { return };
        let entries: Vec<(&PathBuf, &Totals, &u64)> = self.map.iter().map(|(p, (t, at))| (p, t, at)).collect();
        if let Some(dir) = f.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let tmp = f.with_extension("json.tmp");
        if std::fs::write(&tmp, serde_json::to_vec(&entries).unwrap_or_default()).is_ok() {
            let _ = std::fs::rename(&tmp, f);
        }
    }
}

impl Sink for SizeIndex {
    fn done(&self, path: &Path, t: Totals) {
        let mut g = self.inner.lock().unwrap();
        g.map.insert(path.to_path_buf(), t);
        if g.focus.as_deref().is_some_and(|f| path == f || path.parent() == Some(f)) {
            g.dirty.push(path.to_path_buf());
            self.wake.notify_one();
        }
    }

    fn cloud(&self, path: &Path, service: &'static str) {
        let mut g = self.inner.lock().unwrap();
        g.cloud.insert(path.to_path_buf(), service);
        if g.focus.as_deref().is_some_and(|f| path.parent() == Some(f)) {
            g.dirty.push(path.to_path_buf());
            self.wake.notify_one();
        }
    }
}

/// A child of the shown folder as reported to the UI: a cloud folder, live totals, or remembered ones.
fn dir_size(g: &Inner, seen: Option<&Seen>, d: &Path) -> Option<DirSize> {
    let path = d.to_string_lossy().into();
    if let Some(s) = g.cloud.get(d) {
        let totals = Totals { skipped: 1, ..Default::default() };
        return Some(DirSize { path, totals, stale: false, cloud: Some(s) });
    }
    if let Some(t) = g.map.get(d) {
        return Some(DirSize { path, totals: *t, stale: false, cloud: None });
    }
    seen?.map.get(d).map(|(t, _)| DirSize { path, totals: *t, stale: true, cloud: None })
}

// ---------- policy ----------

/// Folders an automatic scan doesn't enter, unless the scan starts inside them or the user has
/// opened them (macOS shows a privacy prompt, or the folder is large and rarely interesting).
fn protected() -> Vec<PathBuf> {
    if !cfg!(target_os = "macos") {
        return vec![];
    }
    let Some(home) = dirs::home_dir() else { return vec![] };
    // Pictures, Music and Movies are in Places too (design F7). The Photos library stays apart: opening
    // Pictures mustn't let a scan into it (macOS asks for Photos access there).
    [
        "Desktop",
        "Documents",
        "Downloads",
        "Library",
        "Pictures",
        "Music",
        "Movies",
        "Pictures/Photos Library.photoslibrary",
    ]
    .iter()
    .map(|p| home.join(p))
    .chain(
        ["Containers", "Group Containers", "Mail", "Messages", "Safari"].iter().map(|p| home.join("Library").join(p)),
    )
    .collect()
}

/// An automatic scan may run here: same volume as the home folder (no external or network disks).
fn auto_allowed(path: &Path) -> bool {
    dirs::home_dir().is_some_and(|home| same_volume(path, &home))
}

#[cfg(windows)]
fn same_volume(a: &Path, b: &Path) -> bool {
    let drive = |p: &Path| p.components().next().map(|c| c.as_os_str().to_ascii_lowercase());
    drive(a) == drive(b)
}

#[cfg(not(windows))]
fn same_volume(a: &Path, b: &Path) -> bool {
    scan::dev_of(a).is_some() && scan::dev_of(a) == scan::dev_of(b)
}

/// Drops the macOS privacy-prompt risk: lower thread priority for scans.
fn background_priority() {
    #[cfg(target_os = "macos")]
    unsafe {
        unsafe extern "C" {
            fn pthread_set_qos_class_self_np(qos: u32, relative: i32) -> i32;
        }
        const QOS_CLASS_UTILITY: u32 = 0x11;
        pthread_set_qos_class_self_np(QOS_CLASS_UTILITY, 0);
    }
}

fn threads() -> usize {
    // APFS/ext4 stop scaling around 6 parallel readers (measured, ADR-022).
    std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).clamp(2, 6)
}

impl SizeIndex {
    /// Remembers that the user opened `path` (called by `list_local`): if it's in a protected
    /// folder, automatic scans may enter that folder from now on.
    pub fn opened(&self, path: &Path) {
        let mut granted = self.granted.lock().unwrap();
        let mut changed = false;
        for p in protected() {
            if path.starts_with(&p) {
                changed |= granted.insert(p);
            }
        }
        if changed && let Some(f) = &self.granted_file {
            let _ = std::fs::write(f, serde_json::to_vec(&*granted).unwrap_or_default());
        }
    }

    pub(crate) fn enter_policy(&self, root: &Path, auto: bool) -> impl Fn(&Path) -> bool + Sync + use<> {
        let skip: Vec<PathBuf> = if auto {
            let granted = self.granted.lock().unwrap();
            protected().into_iter().filter(|p| !root.starts_with(p) && !granted.contains(p)).collect()
        } else {
            vec![]
        };
        move |p: &Path| !skip.iter().any(|s| s == p)
    }

    /// What's known about `folder` and its `dirs` right now: the index first, then the totals
    /// remembered from earlier scans (marked stale).
    fn snapshot(&self, folder: &Path, dirs: &[PathBuf], cloud: Option<&'static str>) -> DirSizes {
        let g = self.inner.lock().unwrap();
        let mut seen = self.seen.lock().unwrap();
        seen.remember(dirs.iter().chain([&folder.to_path_buf()]).filter_map(|d| g.map.get(d).map(|t| (d.clone(), *t))));
        let sizes = dirs.iter().filter_map(|d| dir_size(&g, Some(&seen), d)).collect();
        let total = match g.map.get(folder) {
            Some(t) => Some((*t, false)),
            None if cloud.is_none() => seen.map.get(folder).map(|(t, _)| (*t, true)),
            None => None,
        };
        DirSizes {
            folder: folder.to_string_lossy().into(),
            sizes,
            total: total.map(|t| t.0),
            total_stale: total.is_some_and(|t| t.1),
            scanning: g.running.as_ref().is_some_and(|r| folder.starts_with(&r.root)),
            relist: false,
            cloud,
        }
    }

    fn mark_used(g: &mut Inner, path: &Path) {
        if let Some(i) = g.roots.iter().position(|r| path.starts_with(&r.path)) {
            let r = g.roots.remove(i);
            g.roots.push(r);
        }
    }

    /// Covered by a finished, watched root.
    fn indexed(g: &Inner, path: &Path) -> bool {
        g.map.contains_key(path) && g.roots.iter().any(|r| path.starts_with(&r.path))
    }
}

/// Starts a background scan of `root` (cancelling one that doesn't cover it).
fn start_scan(app: &AppHandle, root: PathBuf, auto: bool, skip_cloud: bool) {
    let idx = app.state::<SizeIndex>();
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut g = idx.inner.lock().unwrap();
        if let Some(r) = &g.running {
            // Already part of a bigger scan (a polite one doesn't cover a Σ request).
            // Nor does one that skips cloud folders cover Σ inside a cloud folder.
            if root.starts_with(&r.root) && (auto || !r.auto) && (skip_cloud || !r.skip_cloud) {
                return;
            }
            r.cancel.store(true, Relaxed);
        }
        g.running = Some(Running { root: root.clone(), auto, skip_cloud, cancel: cancel.clone() });
    }
    let app = app.clone();
    std::thread::spawn(move || {
        background_priority();
        let idx = app.state::<SizeIndex>();
        let enter = idx.enter_policy(&root, auto);
        // Watched roots below this one are already exact: reuse them instead of descending.
        let known_roots: HashMap<PathBuf, Totals> = {
            let g = idx.inner.lock().unwrap();
            g.roots
                .iter()
                .filter(|r| r.path != root && r.path.starts_with(&root))
                .filter_map(|r| g.map.get(&r.path).map(|t| (r.path.clone(), *t)))
                .collect()
        };
        let known = |p: &Path| known_roots.get(p).copied();
        let opts =
            Options { enter: &enter, known: &known, cancel: &cancel, threads: threads(), skip_cloud, places: None };
        let result = scan::scan(&root, &opts, &*idx);
        let mut g = idx.inner.lock().unwrap();
        if g.running.as_ref().is_some_and(|r| Arc::ptr_eq(&r.cancel, &cancel)) {
            g.running = None;
        }
        if result.is_some() {
            // Roots inside this one are now covered by its watcher.
            g.roots.retain(|r| !r.path.starts_with(&root));
            let watcher = watch(&app, &root);
            g.roots.push(Root { path: root.clone(), auto, skip_cloud, _watcher: watcher });
            evict(&mut g);
        }
        if g.focus.as_deref().is_some_and(|f| f.starts_with(&root)) {
            let f = g.focus.clone().unwrap();
            g.dirty.push(f); // final event: scanning = false
            idx.wake.notify_one();
        }
    });
}

/// Drops the least recently used roots (and their folders) beyond the limits.
fn evict(g: &mut Inner) {
    while g.roots.len() > MAX_ROOTS || (g.map.len() > MAX_DIRS && g.roots.len() > 1) {
        let old = g.roots.remove(0);
        let still = |p: &Path| g.roots.iter().any(|r| p.starts_with(&r.path));
        let gone: Vec<PathBuf> = g.map.keys().filter(|p| p.starts_with(&old.path) && !still(p)).cloned().collect();
        for p in gone {
            g.map.remove(&p);
        }
    }
}

// ---------- live updates ----------

/// Folders whose insides change all day (builds, package caches, VCS objects) and that nobody
/// browses for their size: changes inside them are dropped before they wake anything (ADR-057).
/// Their totals stay as the last scan found them until Σ or a new scan.
const NOISY_NAMES: [&str; 3] = ["target", "node_modules", ".git"];
/// The same for these folders of the home folder.
const NOISY_HOME: [&str; 2] = ["Library", ".cache"];

/// Noisy places below `root`, as prefixes.
fn noisy_prefixes(root: &Path) -> Vec<PathBuf> {
    let Some(home) = dirs::home_dir() else { return vec![] };
    NOISY_HOME.iter().map(|n| home.join(n)).filter(|p| !root.starts_with(p)).collect()
}

/// A change at `p` (watched from `root`) is inside a noisy folder. The noisy folder's own entry
/// (created, removed) still counts: only what happens inside it is dropped.
fn noisy(p: &Path, root: &Path, prefixes: &[PathBuf]) -> bool {
    let Some(parent) = p.parent() else { return false };
    let Ok(rel) = parent.strip_prefix(root) else { return false };
    rel.components().any(|c| NOISY_NAMES.iter().any(|n| c.as_os_str() == *n))
        || prefixes.iter().any(|x| parent.starts_with(x))
}

/// Debounce of file-system events: one update per changed folder per second at most.
const SETTLE: Duration = Duration::from_millis(1000);

fn watch(app: &AppHandle, root: &Path) -> Option<notify::RecommendedWatcher> {
    let (tx, rx) = std::sync::mpsc::channel::<notify::Result<notify::Event>>();
    let prefixes = noisy_prefixes(root);
    let (filter_app, filter_root) = (app.clone(), root.to_path_buf());
    // Runs on notify's thread for every event: drop what's inside noisy folders right there, so a
    // build in the watched tree doesn't wake the batcher. The folder the pane shows always counts.
    let handler = move |res: notify::Result<notify::Event>| {
        let mut ev = match res {
            Ok(ev) => ev,
            Err(e) => {
                let _ = tx.send(Err(e));
                return;
            }
        };
        if ev.attrs.flag() != Some(notify::event::Flag::Rescan) {
            let focus = filter_app.state::<SizeIndex>().focus_dir.lock().unwrap().clone();
            ev.paths.retain(|p| {
                !noisy(p, &filter_root, &prefixes) || focus.as_deref().is_some_and(|f| p.parent() == Some(f))
            });
            if ev.paths.is_empty() {
                return;
            }
        }
        let _ = tx.send(Ok(ev));
    };
    let mut w = notify::recommended_watcher(handler).ok()?;
    // FSEvents and ReadDirectoryChangesW watch a tree natively. inotify needs one watch per folder
    // (a low system limit), so Linux only follows the root's own entries.
    let mode = if cfg!(target_os = "linux") { RecursiveMode::NonRecursive } else { RecursiveMode::Recursive };
    w.watch(root, mode).ok()?;
    let app = app.clone();
    std::thread::spawn(move || {
        background_priority();
        // Coalesce bursts (a download writes many times) into one update per folder.
        while let Ok(first) = rx.recv() {
            let mut batch = Changes::default();
            let mut add = |ev: notify::Result<notify::Event>| {
                if let Ok(ev) = ev {
                    batch.add(ev);
                }
            };
            add(first);
            std::thread::sleep(SETTLE);
            while let Ok(ev) = rx.try_recv() {
                add(ev);
            }
            if crate::tray::visible() {
                refresh_dirs(&app, batch);
            } else {
                // Hidden to the tray: only note what changed; `resume` re-reads it on show.
                app.state::<SizeIndex>().park(batch);
            }
        }
    });
    Some(w)
}

/// What a burst of file-system events changed.
#[derive(Default)]
struct Changes {
    /// Folders whose entries changed (the parents of `paths`, and `rescan`).
    dirs: HashSet<PathBuf>,
    /// The paths the events named: the only candidates for a removed subfolder.
    paths: HashSet<PathBuf>,
    /// Folders the OS asks to re-read in full (FSEvents dropped the details).
    rescan: HashSet<PathBuf>,
}

impl Changes {
    fn add(&mut self, ev: notify::Event) {
        let rescan = ev.attrs.flag() == Some(notify::event::Flag::Rescan);
        for p in ev.paths {
            if rescan {
                self.dirs.insert(p.clone());
                self.rescan.insert(p);
            } else if let Some(d) = p.parent() {
                self.dirs.insert(d.to_path_buf());
                self.paths.insert(p);
            }
        }
    }

    fn is_empty(&self) -> bool {
        self.dirs.is_empty()
    }
}

impl SizeIndex {
    /// Keeps changes for later (window hidden): only folders in the index, so it stays bounded
    /// by the index however long the window stays hidden.
    fn park(&self, c: Changes) {
        let dirs: HashSet<PathBuf> = {
            let g = self.inner.lock().unwrap();
            c.dirs.into_iter().filter(|d| g.map.contains_key(d)).collect()
        };
        if dirs.is_empty() {
            return;
        }
        let mut p = self.parked.lock().unwrap();
        p.paths.extend(c.paths.into_iter().filter(|x| x.parent().is_some_and(|d| dirs.contains(d))));
        p.rescan.extend(c.rescan.into_iter().filter(|x| dirs.contains(x)));
        p.dirs.extend(dirs);
    }
}

/// The window is shown again: re-read what changed while it was hidden and send the events held back.
pub fn resume(app: &AppHandle) {
    let Some(idx) = app.try_state::<SizeIndex>() else { return };
    let parked = std::mem::take(&mut *idx.parked.lock().unwrap());
    // The emitter checks visibility under this lock: taking it here means it either saw the new
    // state or is already waiting, so this wake-up isn't lost.
    drop(idx.inner.lock().unwrap());
    idx.wake.notify_all();
    if !parked.is_empty() {
        let app = app.clone();
        std::thread::spawn(move || {
            background_priority();
            refresh_dirs(&app, parked);
        });
    }
}

/// Re-reads changed folders (deepest first) and applies the difference up the tree.
fn refresh_dirs(app: &AppHandle, changes: Changes) {
    let idx = app.state::<SizeIndex>();
    let mut dirs: Vec<PathBuf> = {
        let g = idx.inner.lock().unwrap();
        changes.dirs.iter().filter(|d| g.map.contains_key(*d)).cloned().collect()
    };
    dirs.sort_by_key(|d| std::cmp::Reverse(d.components().count()));
    for d in dirs {
        let auto = {
            let g = idx.inner.lock().unwrap();
            g.roots.iter().find(|r| d.starts_with(&r.path)).map(|r| (r.auto, r.skip_cloud))
        };
        let Some((auto, skip_cloud)) = auto else { continue };
        let root_hint = d.clone();
        let enter = idx.enter_policy(&root_hint, auto);
        // Removed subfolders are among the paths the events named, unless the OS asked for a rescan.
        let candidates = (!changes.rescan.contains(&d))
            .then(|| changes.paths.iter().filter(|p| p.parent() == Some(d.as_path())).cloned().collect::<Vec<_>>());
        let Some(new) = reread(&idx, &d, &enter, skip_cloud, candidates.as_deref()) else {
            // The folder is gone: its parent's update removes it.
            continue;
        };
        let mut g = idx.inner.lock().unwrap();
        let old = g.map.insert(d.clone(), new).unwrap_or_default();
        // Apply the difference to every indexed ancestor up to the root.
        let roots: Vec<PathBuf> = g.roots.iter().map(|r| r.path.clone()).collect();
        let mut a = d.parent();
        while let Some(p) = a {
            if !roots.iter().any(|r| p.starts_with(r)) {
                break;
            }
            if let Some(t) = g.map.get_mut(p) {
                *t = apply(*t, old, new);
            }
            a = p.parent();
        }
        let focus = g.focus.clone();
        if let Some(f) = focus
            && (d.starts_with(&f) || f.starts_with(&d))
        {
            // Report the focus folder's child that contains `d` (or `d` itself) and the total.
            let child = d.ancestors().find(|x| x.parent() == Some(&f)).map(Path::to_path_buf);
            g.relist |= d == f;
            g.dirty.extend(child.into_iter().chain([f]));
            idx.wake.notify_one();
        }
    }
}

/// New totals of `d`: its own files re-read, subfolders from the index (new ones are scanned).
/// `gone` = the only paths that may be removed subfolders (from the events). None = check every
/// indexed child, which walks the whole index: only for a rescan. Walking it for every changed
/// folder kept a core ~15% busy on a home folder whose builds and caches change all day.
fn reread(
    idx: &SizeIndex,
    d: &Path,
    enter: &(dyn Fn(&Path) -> bool + Sync),
    skip_cloud: bool,
    gone: Option<&[PathBuf]>,
) -> Option<Totals> {
    let cancel = AtomicBool::new(false);
    let mut buf = vec![0u8; 64 * 1024];
    let mut own = Totals::default();
    let mut subdirs = vec![];
    let dev = scan::dev_of(d)?;
    scan::read_dir(d, &mut buf, &mut |e| {
        if e.dir && (e.dev == 0 || e.dev == dev) {
            subdirs.push(d.join(bytes_name(e.name)));
        } else if e.file {
            own.bytes += e.size;
            own.files += 1;
        }
    })
    .ok()?;
    let present: HashSet<&PathBuf> = subdirs.iter().collect();
    {
        // Forget subfolders that disappeared.
        let mut g = idx.inner.lock().unwrap();
        let gone: Vec<PathBuf> = match gone {
            Some(paths) => paths.iter().filter(|p| !present.contains(p) && g.map.contains_key(*p)).cloned().collect(),
            None => g.map.keys().filter(|p| p.parent() == Some(d) && !present.contains(p)).cloned().collect(),
        };
        // Their whole subtrees go too: one pass over the index for all of them (rare: a folder deleted).
        if !gone.is_empty() {
            g.map.retain(|k, _| !gone.iter().any(|p| k.starts_with(p)));
        }
    }
    for s in &subdirs {
        own.dirs += 1;
        if !enter(s) || (skip_cloud && idx.inner.lock().unwrap().cloud.contains_key(s)) {
            own.skipped += 1;
            continue;
        }
        let known = idx.inner.lock().unwrap().map.get(s).copied();
        let t = match known {
            Some(t) => t,
            None => {
                let o = Options { enter, known: &|_| None, cancel: &cancel, threads: 2, skip_cloud, places: None };
                scan::scan(s, &o, idx).unwrap_or(Totals { skipped: 1, ..Default::default() })
            }
        };
        own.bytes += t.bytes;
        own.files += t.files;
        own.dirs += t.dirs;
        own.skipped += t.skipped;
    }
    Some(own)
}

fn apply(t: Totals, old: Totals, new: Totals) -> Totals {
    let f = |v: u64, o: u64, n: u64| (v as i128 - o as i128 + n as i128).max(0) as u64;
    Totals {
        bytes: f(t.bytes, old.bytes, new.bytes),
        files: f(t.files, old.files, new.files),
        dirs: f(t.dirs, old.dirs, new.dirs),
        skipped: f(t.skipped as u64, old.skipped as u64, new.skipped as u64) as u32,
    }
}

#[cfg(unix)]
fn bytes_name(b: &[u8]) -> &std::ffi::OsStr {
    use std::os::unix::ffi::OsStrExt;
    std::ffi::OsStr::from_bytes(b)
}

#[cfg(not(unix))]
fn bytes_name(b: &[u8]) -> String {
    String::from_utf8_lossy(b).into_owned()
}

// ---------- events ----------

/// Sends batched `"dir-sizes"` events for the focus folder (one thread for the app's lifetime,
/// asleep until something finishes). Nothing is sent while the window is hidden: what's dirty
/// waits for [`resume`], so a hidden webview isn't woken to redraw rows nobody sees.
pub fn setup(app: &AppHandle) {
    let granted_file = app.path().app_config_dir().ok().map(|d| d.join("granted.json"));
    let granted: HashSet<PathBuf> = granted_file
        .as_ref()
        .and_then(|f| std::fs::read(f).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let seen = Seen::load(app.path().app_cache_dir().ok().map(|d| d.join("folder-sizes.json")));
    app.manage(SizeIndex { granted: Mutex::new(granted), granted_file, seen: Mutex::new(seen), ..Default::default() });
    let app = app.clone();
    std::thread::spawn(move || {
        let idx = app.state::<SizeIndex>();
        loop {
            {
                let mut g = idx.inner.lock().unwrap();
                while g.dirty.is_empty() || !crate::tray::visible() {
                    g = idx.wake.wait(g).unwrap();
                }
            }
            std::thread::sleep(Duration::from_millis(100)); // batch what finishes meanwhile
            let payload = {
                let mut g = idx.inner.lock().unwrap();
                let dirty = std::mem::take(&mut g.dirty);
                let relist = std::mem::take(&mut g.relist);
                let Some(f) = g.focus.clone() else { continue };
                let mut seen = HashSet::new();
                let sizes = dirty
                    .iter()
                    .filter(|p| p.parent() == Some(&f) && seen.insert(*p))
                    .filter_map(|p| dir_size(&g, None, p))
                    .collect();
                DirSizes {
                    folder: f.to_string_lossy().into(),
                    sizes,
                    total: g.map.get(&f).copied(),
                    total_stale: false,
                    scanning: g.running.as_ref().is_some_and(|r| f.starts_with(&r.root)),
                    relist,
                    cloud: None,
                }
            };
            {
                // Fresh totals of what the pane shows are remembered for the next launch.
                let mut seen = idx.seen.lock().unwrap();
                let fresh =
                    payload.sizes.iter().filter(|d| d.cloud.is_none()).map(|d| (PathBuf::from(&d.path), d.totals));
                seen.remember(fresh.chain(payload.total.map(|t| (PathBuf::from(&payload.folder), t))));
                seen.save(!payload.scanning);
            }
            let _ = app.emit("dir-sizes", payload);
        }
    });
}

// ---------- commands ----------

/// Sizes of `dirs` (subfolders of `path`, as listed) and of `path`, from the index. Starts a
/// background scan when they aren't known; results follow as `"dir-sizes"` events.
/// `auto` = the automatic scan on opening a folder (polite, see the module docs); false = Σ.
#[tauri::command]
pub fn folder_sizes(
    app: AppHandle,
    idx: State<'_, SizeIndex>,
    path: String,
    dirs: Vec<String>,
    auto: bool,
) -> DirSizes {
    let folder = PathBuf::from(&path);
    let dirs: Vec<PathBuf> = dirs.into_iter().map(PathBuf::from).collect();
    // Inside a cloud-synced folder: no automatic scan; Σ counts it (cloud folders included).
    let cloud = {
        let known = {
            let g = idx.inner.lock().unwrap();
            g.cloud.iter().find(|(p, _)| folder.starts_with(p)).map(|(_, s)| *s)
        };
        known.or_else(|| crate::cloud::Places::new().root_of(&folder).map(|r| r.1))
    };
    let need = {
        *idx.focus_dir.lock().unwrap() = Some(folder.clone());
        let mut g = idx.inner.lock().unwrap();
        g.focus = Some(folder.clone());
        g.dirty.clear();
        g.relist = false;
        SizeIndex::mark_used(&mut g, &folder);
        let partial = g.map.get(&folder).is_some_and(|t| t.skipped > 0);
        !SizeIndex::indexed(&g, &folder) || (!auto && partial)
    };
    if need && (!auto || (auto_allowed(&folder) && cloud.is_none())) {
        if !auto {
            // Σ: forget the polite totals of this subtree so it's rescanned in full.
            let mut g = idx.inner.lock().unwrap();
            g.roots.retain(|r| !r.path.starts_with(&folder));
            if cloud.is_some() {
                g.cloud.retain(|p, _| !p.starts_with(&folder));
            }
        }
        start_scan(&app, folder.clone(), auto, cloud.is_none());
    }
    idx.snapshot(&folder, &dirs, cloud.filter(|_| auto))
}

/// Drops the focus (the local pane left this folder, or auto sizes were turned off).
#[tauri::command]
pub fn stop_sizes(idx: State<'_, SizeIndex>) {
    *idx.focus_dir.lock().unwrap() = None;
    let mut g = idx.inner.lock().unwrap();
    g.focus = None;
    if let Some(r) = g.running.take() {
        r.cancel.store(true, Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A changed folder is re-read without walking the whole index (that kept a core busy all day on
    /// a large home folder), and a removed subfolder named by the events still drops out.
    #[test]
    fn reread_is_cheap_with_a_large_index() {
        let d = std::env::temp_dir().join(format!("nx-reread-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(d.join("keep")).unwrap();
        std::fs::write(d.join("f.bin"), vec![0u8; 100]).unwrap();
        let idx = SizeIndex::default();
        {
            let mut g = idx.inner.lock().unwrap();
            for i in 0..1_000_000 {
                g.map.insert(PathBuf::from(format!("/elsewhere/{}/{}", i % 1000, i)), Totals::default());
            }
            let t = Totals { bytes: 5, files: 1, dirs: 0, skipped: 0 };
            g.map.insert(d.join("keep"), t);
            g.map.insert(d.join("old"), t);
            g.map.insert(d.join("old/inner"), t);
        }
        let enter = |_: &Path| true;
        let start = std::time::Instant::now();
        for _ in 0..100 {
            reread(&idx, &d, &enter, true, Some(&[d.join("f.bin")])).unwrap();
        }
        let per = start.elapsed() / 100;
        assert!(per < std::time::Duration::from_millis(5), "reread took {per:?} with a 1M-folder index");
        assert!(idx.inner.lock().unwrap().map.contains_key(&d.join("old")), "not named by an event: kept");
        // The event names the removed folder: it and its subtree drop out.
        let t = reread(&idx, &d, &enter, true, Some(&[d.join("old")])).unwrap();
        let g = idx.inner.lock().unwrap();
        assert!(!g.map.contains_key(&d.join("old")) && !g.map.contains_key(&d.join("old/inner")));
        assert_eq!((t.bytes, t.files, t.dirs), (105, 2, 1));
        drop(g);
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn seen_sizes_survive_a_restart_and_stay_bounded() {
        let dir = std::env::temp_dir().join(format!("nx-seen-{}", uuid::Uuid::new_v4()));
        let file = dir.join("folder-sizes.json");
        let t = |b| Totals { bytes: b, files: 1, dirs: 0, skipped: 0 };
        let mut s = Seen::load(Some(file.clone()));
        s.remember([(PathBuf::from("/a"), t(10)), (PathBuf::from("/a/b"), t(4))]);
        s.save(true);
        let again = Seen::load(Some(file.clone()));
        assert_eq!(again.map.get(Path::new("/a/b")).map(|e| e.0), Some(t(4)));
        let mut big = Seen::load(Some(file.clone()));
        big.remember((0..MAX_SEEN + 5).map(|i| (PathBuf::from(format!("/x/{i}")), t(i as u64))));
        big.save(true);
        assert!(Seen::load(Some(file)).map.len() <= MAX_SEEN, "pruned to the limit");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn changes_inside_noisy_folders_are_dropped() {
        let root = Path::new("/w/proj");
        let pre = [PathBuf::from("/h/Library")];
        assert!(noisy(Path::new("/w/proj/target/debug/x.o"), root, &pre));
        assert!(noisy(Path::new("/w/proj/web/node_modules/a/b.js"), root, &pre));
        assert!(noisy(Path::new("/w/proj/.git/objects/ab"), root, &pre));
        assert!(!noisy(Path::new("/w/proj/target"), root, &pre), "the folder's own entry still counts");
        assert!(!noisy(Path::new("/w/proj/src/main.rs"), root, &pre));
        assert!(!noisy(Path::new("/w/target/x"), Path::new("/w/target"), &pre), "only below the root");
        assert!(noisy(Path::new("/h/Library/Caches/x"), Path::new("/h"), &pre));
    }

    #[test]
    fn apply_moves_totals_by_the_difference() {
        let t = |b, f| Totals { bytes: b, files: f, dirs: 0, skipped: 0 };
        assert_eq!(apply(t(100, 10), t(30, 3), t(50, 4)), t(120, 11));
        assert_eq!(apply(t(10, 1), t(30, 3), t(0, 0)), t(0, 0), "never below zero");
    }

    #[test]
    fn evict_drops_least_recently_used_roots_and_their_folders() {
        let mut g = Inner::default();
        for i in 0..MAX_ROOTS + 1 {
            let p = PathBuf::from(format!("/r{i}"));
            g.map.insert(p.join("sub"), Totals::default());
            g.map.insert(p.clone(), Totals::default());
            g.roots.push(Root { path: p, auto: true, skip_cloud: true, _watcher: None });
        }
        evict(&mut g);
        assert_eq!(g.roots.len(), MAX_ROOTS);
        assert!(!g.map.contains_key(Path::new("/r0")) && !g.map.contains_key(Path::new("/r0/sub")));
        assert!(g.map.contains_key(Path::new("/r1/sub")));
    }
}
