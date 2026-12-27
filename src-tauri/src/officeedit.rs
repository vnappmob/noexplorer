//! Editing Office documents (design O15, ADR-079): the part that must never lose a
//! file. A document opened by office.rs gets an edit session: its bytes in memory, changed only
//! through amba-office (edit, then its gate compares the result with the original plus what was
//! asked, and refuses anything else), with undo and redo.
//!
//! Nothing reaches the file until the user saves, and saving over a file always asks first where
//! the old one goes (Q27: our versions, the Trash, or beside it):
//! - this computer: the file must still be the one the user was told about, the old one is kept,
//!   the new one is written beside it, flushed to disk and swapped in with one rename;
//! - a remote: size, date and hash (ETag) are compared, the old one is kept, then it's uploaded.
//!   Between that check and the upload another program could still write (no conditional writes).
//!
//! After every edit a recovery copy is written to the app's data folder. It goes away when the
//! document is saved or the user drops the changes; one left over (a crash, a quit) is offered at
//! the next launch.

use crate::office::{self, OpenDoc};
use crate::officecells::{self, Act, Area, Book, Tab};
use crate::officecsv::{self, Table};
use crate::officetext::{self, Mark, Paper, Places, Reading, Spot, TextAct};
use crate::provider::Remote;
use crate::state::AppState;
use crate::sync::TEMP_MARK;
use amba_office as amba;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, OnceLock};
use tauri::{AppHandle, Manager, State};

pub(crate) const LOCAL: &str = crate::proxy::LOCAL;
/// Undo keeps whole documents: at most this many, and this many bytes (always the last one).
const UNDO_STEPS: usize = 200;
const UNDO_BYTES: usize = 256 * 1024 * 1024;
/// Kept versions: how long, and how much in all (the oldest go to the Trash).
const KEEP_DAYS: i64 = 30;
const VERSIONS_MAX: u64 = 2 * 1024 * 1024 * 1024;

type Bytes = Arc<Vec<u8>>;

// ---------- the edits themselves ----------

/// Which part of amba edits a file.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Engine {
    Xlsx,
    /// An old workbook saved back as .xls (the user chose to, Q29).
    Xls,
    Docx,
    Pptx,
    /// .csv and .tsv: officecsv.rs gives the new bytes itself.
    Csv,
}

pub(crate) fn ext(name: &str) -> String {
    name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default()
}

/// The engine for a file, and the bytes it starts from. An old format (.xls, .doc, .ppt) is
/// converted for a new file unless the user chose to keep it; `notes` say what that dropped.
struct Start {
    engine: Engine,
    bytes: Vec<u8>,
    /// The new file's extension, when this is a conversion.
    new_ext: Option<&'static str>,
    notes: Vec<String>,
}

fn start(name: &str, bytes: Vec<u8>, keep_old_format: bool) -> Result<Start, String> {
    let plain = |engine| Start { engine, bytes: vec![], new_ext: None, notes: vec![] };
    let mut s = match ext(name).as_str() {
        "xlsx" | "xlsm" => plain(Engine::Xlsx),
        "docx" | "docm" => plain(Engine::Docx),
        "pptx" | "pptm" => plain(Engine::Pptx),
        "xls" if keep_old_format => plain(Engine::Xls),
        "csv" | "tsv" => {
            officecsv::check(&bytes, name)?;
            return Ok(Start { bytes, ..plain(Engine::Csv) });
        }
        "xls" => {
            let c = amba::xls::convert(&bytes).map_err(|e| e.to_string())?;
            let mut notes = vec![];
            if c.report.macros_dropped {
                notes.push("Its macros aren't in the new file".into());
            }
            if !c.report.unsupported.is_empty() {
                notes.push(format!("{} formulas became plain values", c.report.unsupported.len()));
            }
            if !c.report.emptied_sheets.is_empty() {
                notes.push(format!("Empty in the new file: {}", c.report.emptied_sheets.join(", ")));
            }
            if c.report.shapes_left > 0 {
                notes.push(format!("{} shapes aren't in the new file", c.report.shapes_left));
            }
            return Ok(Start { engine: Engine::Xlsx, bytes: c.xlsx, new_ext: Some("xlsx"), notes });
        }
        "doc" if !keep_old_format => {
            let c = amba::doc::convert(&bytes).map_err(|e| e.to_string())?;
            return Ok(Start { engine: Engine::Docx, bytes: c.docx, new_ext: Some("docx"), notes: vec![] });
        }
        "ppt" if !keep_old_format => {
            let c = amba::ppt::convert(&bytes).map_err(|e| e.to_string())?;
            return Ok(Start { engine: Engine::Pptx, bytes: c.pptx, new_ext: Some("pptx"), notes: vec![] });
        }
        _ => return Err("NoExplorer can't edit this kind of file".into()),
    };
    // A password puts the package inside an encrypted container: not a zip any more.
    if s.engine != Engine::Xls && !bytes.starts_with(b"PK") {
        return Err("Protected with a password: it can only be viewed".into());
    }
    s.bytes = bytes;
    Ok(s)
}

/// Runs `ops` (amba's JSON) on a document: the new bytes and what was done, or why not. The gate
/// has compared the result with the original: only what was asked for changed.
/// Plain values typed into cells: no formula comes or goes, unless one is typed over, which only
/// makes the count too high.
fn only_values(ops: &Value) -> bool {
    ops.as_array().is_some_and(|l| {
        l.iter().all(|o| {
            o["op"] == "set_cells"
                && o["cells"].as_array().is_some_and(|c| c.iter().all(|c| c.get("formula").is_none()))
        })
    })
}

/// How many formulas amba can't work out here (a named range, an unknown function): they keep
/// their last value until Excel opens the file and calculates everything again, so the user is
/// told. None: couldn't be checked.
fn stale(engine: Engine, bytes: &[u8]) -> Option<usize> {
    let whole = |b: Vec<u8>| amba::xlsx::recalc::recalc_package(b).ok().filter(|r| !r.1.skipped);
    match engine {
        Engine::Xlsx => whole(bytes.to_vec()).map(|r| r.1.unresolved_total),
        Engine::Xls => amba::xls::convert(bytes).ok().and_then(|c| whole(c.xlsx)).map(|r| r.1.unresolved_total),
        _ => Some(0),
    }
}

/// amba's reason as a sentence: without the "ops[0]: " that says which op it was.
fn said(e: String) -> String {
    let e = match e.strip_prefix("ops[").and_then(|r| r.split_once("]: ")) {
        Some((n, rest)) if n.bytes().all(|b| b.is_ascii_digit()) => rest.to_owned(),
        _ => e,
    };
    let mut c = e.chars();
    c.next().map_or_else(String::new, |f| f.to_uppercase().chain(c).collect())
}

fn edit(engine: Engine, input: &[u8], ops: &Value) -> Result<(Vec<u8>, String), String> {
    let refused = |r: amba::gate::GateReport| {
        Err(format!("This change was refused to protect the file: {}", r.problems.first().map_or("", String::as_str)))
    };
    match engine {
        Engine::Csv => Err("Not a workbook".into()),
        Engine::Xlsx => {
            use amba::xlsx::{cell_patch, ops as xops};
            let ops = xops::parse_ops(ops)?;
            // Plain cell writes splice one sheet; its own gate decides, else the whole engine runs.
            if let Ok(Some(f)) = cell_patch::edit_cells_fast(input, &ops) {
                let p = &f.patch;
                let gate = amba::gate_cells::verify_cell_patch(
                    input,
                    &f.bytes,
                    &p.part,
                    &p.orig_xml,
                    &p.xml,
                    &ops,
                    &p.recalculated,
                );
                if gate.ok {
                    return Ok((f.bytes, f.applied.join("; ")));
                }
            }
            let e = amba::edit::edit_xlsx_bytes(input, &ops)?;
            let gate = amba::gate::verify_xlsx_edit(input, &e.bytes, &e.scope);
            if gate.ok { Ok((e.bytes, e.applied.join("; "))) } else { refused(gate) }
        }
        Engine::Xls => {
            let ops = amba::xlsx::ops::parse_ops(ops)?;
            // Both gates ran inside.
            let e = amba::edit::edit_xls_bytes(input, &ops).map_err(|e| e.reason)?;
            Ok((e.bytes, e.twin.applied.join("; ")))
        }
        Engine::Docx => {
            let ops = amba::docx::ops::parse_ops(ops)?;
            let e = amba::edit_docx::edit_docx_bytes(input, &ops, false, None, false)?;
            let gate = amba::gate_docx::verify_docx_edit(input, &e.bytes, &e.scope, None);
            if gate.ok { Ok((e.bytes, e.applied.join("; "))) } else { refused(gate) }
        }
        Engine::Pptx => {
            let ops = amba::pptx::ops::parse_ops(ops)?;
            let e = amba::edit_pptx::edit_pptx_bytes(input, &ops, &Default::default(), false)?;
            let gate = amba::gate_pptx::verify_pptx_edit(input, &e.bytes, &e.scope);
            if gate.ok { Ok((e.bytes, e.applied.join("; "))) } else { refused(gate) }
        }
    }
}

// ---------- sessions ----------

/// Where a document lives: this computer (`account` "~local", `key` its path) or a remote.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct Place {
    pub(crate) account: String,
    pub(crate) container: String,
    pub(crate) key: String,
}

impl Place {
    pub(crate) fn local(&self) -> bool {
        self.account == LOCAL
    }
    /// The folder on a remote (ends with `/`, or empty at the top).
    fn prefix(&self) -> &str {
        self.key.rfind('/').map_or("", |i| &self.key[..=i])
    }
    /// The same folder, another name.
    pub(crate) fn sibling(&self, name: &str) -> Place {
        let key = if self.local() {
            Path::new(&self.key).with_file_name(name).to_string_lossy().into_owned()
        } else {
            format!("{}{name}", self.prefix())
        };
        Place { key, ..self.clone() }
    }
}

/// The file as it was last read or written: how to tell it changed, and what was in it.
#[derive(Clone)]
pub(crate) struct Base {
    pub(crate) token: String,
    bytes: Bytes,
}

struct Step {
    bytes: Bytes,
    rev: u64,
    what: String,
}

struct Session {
    at: Place,
    name: String,
    engine: Engine,
    /// None: a new file (a converted .xls), not written anywhere yet.
    base: Option<Base>,
    now: Bytes,
    rev: u64,
    next_rev: u64,
    saved_rev: u64,
    undo: Vec<Step>,
    redo: Vec<Step>,
    /// Its recovery copy's name, and whether the last one was written.
    rid: String,
    recovery_ok: bool,
    saving: bool,
    /// `stale` of each revision; plain values can't change the count, so most share one.
    stale: HashMap<u64, Option<usize>>,
    /// The workbook of revision `.0`, read for what the next edit needs to know.
    book: Option<(u64, Arc<Workbook>)>,
    /// Where the text of revision `.0` is on its pages (Word, PowerPoint).
    paper: Option<(u64, Arc<Paper>)>,
}

/// A workbook as officecells.rs reads it.
struct Workbook {
    wb: amba::xlsx::view::ViewWorkbook,
    tables: HashMap<String, amba::xlsx::auto_filter::AutoFilter>,
    tabs: Vec<Tab>,
}

impl Session {
    /// The workbook as it is now; None for a Word or PowerPoint document.
    fn book(&mut self) -> Result<Option<Arc<Workbook>>, String> {
        if !matches!(self.engine, Engine::Xlsx | Engine::Xls) {
            return Ok(None);
        }
        if let Some((_, b)) = self.book.as_ref().filter(|b| b.0 == self.rev) {
            return Ok(Some(b.clone()));
        }
        self.book = None;
        let bytes = match self.engine {
            Engine::Xls => amba::xls::convert(&self.now).map_err(|e| e.to_string())?.xlsx,
            _ => self.now.to_vec(),
        };
        let tables = officecells::table_filters(&bytes);
        let wb = amba::xlsx::view::ViewWorkbook::from_bytes(bytes.clone())?;
        wb.marks_later(); // which values may be out of date is the viewer's to show, not needed here
        let tabs = officecells::tabs(&wb, &bytes);
        let b = Arc::new(Workbook { wb, tables, tabs });
        self.book = Some((self.rev, b.clone()));
        Ok(Some(b))
    }

    /// Where a document's or a deck's text is, as it is now.
    fn paper(&mut self) -> Result<Arc<Paper>, String> {
        if let Some((_, p)) = self.paper.as_ref().filter(|p| p.0 == self.rev) {
            return Ok(p.clone());
        }
        self.paper = None;
        let t0 = std::time::Instant::now();
        let p = Arc::new(match self.engine {
            Engine::Docx => Paper::word(&self.now)?,
            Engine::Pptx => Paper::slides(&self.now)?,
            _ => return Err("Not a document with pages".into()),
        });
        crate::perf::span("office-places", "", t0, serde_json::json!({ "bytes": self.now.len() }));
        self.paper = Some((self.rev, p.clone()));
        Ok(p)
    }

    fn sheets(&mut self) -> Result<Vec<Tab>, String> {
        if self.engine == Engine::Csv {
            let name = split_name(&self.name).0.to_owned();
            return Ok(vec![Tab { name, hidden: false, color: None }]);
        }
        Ok(self.book()?.map(|b| b.tabs.clone()).unwrap_or_default())
    }

    /// A .csv file as a table, for `f`; None for anything else.
    fn table<T>(&self, id: u64, f: impl FnOnce(Table) -> Result<T, String>) -> Option<Result<T, String>> {
        if self.engine != Engine::Csv {
            return None;
        }
        let Some(csv) = office::csv(id) else { return Some(Err("This document was closed".into())) };
        Some(f(Table { now: &self.now, view: csv.view(), name: &self.name }))
    }

    /// Takes what officecsv.rs made of an act as one step of undo.
    fn wrote(&mut self, id: u64, done: officecsv::Done) -> Result<Changed, String> {
        let doc = match done.bytes {
            Some(b) => {
                // It must open again before it counts.
                let doc = office::replace(id, &b, &self.name)?;
                self.push(Arc::new(b), done.what);
                self.recover(store()?);
                Some(doc)
            }
            None => None,
        };
        Ok(Changed { note: done.note, count: done.count, ..self.changed(doc)? })
    }

    /// One step of undo: `ops` through amba and its gate. An error leaves the document as it was.
    fn run(&mut self, id: u64, ops: &Value) -> Result<OpenDoc, String> {
        let (bytes, what) = edit(self.engine, &self.now, ops).map_err(said)?;
        // It must open again before it counts.
        let doc = office::replace(id, &bytes, &self.name)?;
        let before = self.stale.get(&self.rev).copied().unwrap_or(Some(0));
        self.push(Arc::new(bytes), what);
        let count = if only_values(ops) { before } else { stale(self.engine, &self.now) };
        self.stale.insert(self.rev, count);
        self.recover(store()?);
        Ok(doc)
    }

    fn new(at: Place, name: String, engine: Engine, base: Option<Base>, now: Bytes) -> Session {
        Session {
            at,
            name,
            engine,
            base,
            now,
            rev: 0,
            next_rev: 1,
            saved_rev: 0,
            undo: vec![],
            redo: vec![],
            rid: uuid::Uuid::new_v4().simple().to_string(),
            recovery_ok: true,
            saving: false,
            stale: HashMap::new(),
            book: None,
            paper: None,
        }
    }

    fn dirty(&self) -> bool {
        self.rev != self.saved_rev
    }

    /// Takes the result of an edit.
    fn push(&mut self, bytes: Bytes, what: String) {
        let old = std::mem::replace(&mut self.now, bytes);
        self.undo.push(Step { bytes: old, rev: self.rev, what });
        self.rev = self.next_rev;
        self.next_rev += 1;
        self.redo.clear();
        let mut total: usize = self.undo.iter().map(|s| s.bytes.len()).sum();
        while self.undo.len() > 1 && (self.undo.len() > UNDO_STEPS || total > UNDO_BYTES) {
            total -= self.undo.remove(0).bytes.len();
        }
    }

    /// The document one step back (or forward again), not taken yet.
    fn peek(&self, redo: bool) -> Option<Bytes> {
        if redo { &self.redo } else { &self.undo }.last().map(|s| s.bytes.clone())
    }

    fn step(&mut self, redo: bool) {
        let from = if redo { &mut self.redo } else { &mut self.undo };
        let Some(s) = from.pop() else { return };
        let bytes = std::mem::replace(&mut self.now, s.bytes);
        let back = Step { bytes, rev: std::mem::replace(&mut self.rev, s.rev), what: s.what };
        if redo { &mut self.undo } else { &mut self.redo }.push(back);
    }

    /// Writes the recovery copy, or removes it when there's nothing unsaved.
    fn recover(&mut self, store: &Store) {
        self.recovery_ok = if self.dirty() {
            store.put_recovery(&self.rid, &self.at, &self.name, &self.now).is_ok()
        } else {
            store.drop_recovery(&self.rid);
            true
        };
    }

    fn state(&self) -> EditState {
        EditState {
            account: self.at.account.clone(),
            container: self.at.container.clone(),
            key: self.at.key.clone(),
            name: self.name.clone(),
            size: self.now.len() as u64,
            dirty: self.dirty(),
            fresh: self.base.is_none(),
            undo: self.undo.last().map(|s| s.what.clone()),
            redo: self.redo.last().map(|s| s.what.clone()),
            recovery: self.recovery_ok,
            stale: self.stale.get(&self.rev).copied().unwrap_or(Some(0)),
        }
    }
}

/// What the window shows. Mirrors `EditState` in officeedit.ts.
#[derive(Serialize, Debug)]
pub struct EditState {
    pub account: String,
    pub container: String,
    pub key: String,
    pub name: String,
    pub size: u64,
    pub dirty: bool,
    /// Not written anywhere yet (a converted old file): Save asks for a name.
    pub fresh: bool,
    /// What ⌘Z takes back and ⇧⌘Z does again; null when there's nothing.
    pub undo: Option<String>,
    pub redo: Option<String>,
    /// The recovery copy is on disk (false: it couldn't be written).
    pub recovery: bool,
    /// Formulas that can't be calculated here and keep an old value; null: unknown.
    pub stale: Option<usize>,
}

type Shared = Arc<Mutex<Session>>;
static EDITS: LazyLock<Mutex<HashMap<u64, Shared>>> = LazyLock::new(Default::default);

fn session(id: u64) -> Result<Shared, String> {
    EDITS.lock().unwrap().get(&id).cloned().ok_or_else(|| "This document isn't being edited".into())
}

/// An open document is being edited: office.rs doesn't close it to make room.
pub fn editing(id: u64) -> bool {
    EDITS.lock().unwrap().contains_key(&id)
}

/// Which document each window edits. The page says when it closes one, but a window can be gone
/// before that gets here, and its file would stay "already being edited".
static WINDOWS: LazyLock<Mutex<HashMap<String, u64>>> = LazyLock::new(Default::default);
pub fn window_gone(label: &str) {
    let id = WINDOWS.lock().unwrap().remove(label);
    if let Some(id) = id {
        office::office_close(id);
    }
}

/// The document was closed. Unsaved changes stay in their recovery copy.
pub fn closed(id: u64) {
    EDITS.lock().unwrap().remove(&id);
}

// ---------- our own copies: recovery and versions ----------

/// `<app data>/office/`: `recovery/<id>.json` + `.bin`, `versions/index.json` + `<id>.<ext>`.
/// Readable by this user only.
pub(crate) struct Store(PathBuf);
static STORE: OnceLock<Store> = OnceLock::new();
/// The versions' index is read, changed and written back by one at a time.
static INDEX: Mutex<()> = Mutex::new(());

pub fn init(app: &AppHandle) {
    if let Ok(d) = app.path().app_data_dir() {
        let _ = STORE.set(Store(d.join("office")));
    }
}

/// The tests' own folder: the first caller's, for all of them.
#[cfg(test)]
pub(crate) fn test_store() -> &'static Store {
    STORE.get_or_init(|| Store(std::env::temp_dir().join(format!("nx-store-{}", std::process::id()))))
}

pub(crate) fn store() -> Result<&'static Store, String> {
    STORE.get().ok_or_else(|| "No app data folder".into())
}

/// Unsaved changes found at launch. Mirrors `Recovered` in officeedit.ts.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Recovered {
    pub id: String,
    pub name: String,
    pub at: i64,
    #[serde(flatten)]
    place: Place,
}

/// A file as it was before it was saved over. Mirrors `Version` in officeedit.ts.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Version {
    pub id: String,
    pub name: String,
    pub at: i64,
    pub size: u64,
    #[serde(flatten)]
    place: Place,
}

fn now_ms() -> i64 {
    chrono::Local::now().timestamp_millis()
}

fn io(e: std::io::Error) -> String {
    match e.kind() {
        std::io::ErrorKind::StorageFull => "The disk is full".into(),
        std::io::ErrorKind::PermissionDenied => "No permission to write there".into(),
        _ => e.to_string(),
    }
}

/// Our ids name files: nothing but the hex we made them of.
pub(crate) fn check_id(id: &str) -> Result<&str, String> {
    if id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()) { Ok(id) } else { Err("Bad id".into()) }
}

impl Store {
    fn dir(&self, sub: &str) -> Result<PathBuf, String> {
        let d = self.0.join(sub);
        std::fs::create_dir_all(&d).map_err(io)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&self.0, std::fs::Permissions::from_mode(0o700));
        }
        Ok(d)
    }

    /// Writes one of our own files whole or not at all.
    fn write(&self, to: &Path, bytes: &[u8]) -> Result<(), String> {
        let tmp = to.with_extension("new");
        let done = (|| {
            let mut o = std::fs::OpenOptions::new();
            o.write(true).create(true).truncate(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                o.mode(0o600);
            }
            let mut f = o.open(&tmp)?;
            f.write_all(bytes)?;
            f.sync_all()?;
            std::fs::rename(&tmp, to)
        })();
        if done.is_err() {
            let _ = std::fs::remove_file(&tmp);
        }
        done.map_err(io)
    }

    pub(crate) fn put_recovery(&self, rid: &str, at: &Place, name: &str, bytes: &[u8]) -> Result<(), String> {
        let d = self.dir("recovery")?;
        let r = Recovered { id: rid.into(), name: name.into(), at: now_ms(), place: at.clone() };
        self.write(&d.join(format!("{rid}.json")), &serde_json::to_vec(&r).map_err(|e| e.to_string())?)?;
        self.write(&d.join(format!("{rid}.bin")), bytes)
    }

    pub(crate) fn drop_recovery(&self, rid: &str) {
        for e in ["json", "bin"] {
            let _ = std::fs::remove_file(self.0.join("recovery").join(format!("{rid}.{e}")));
        }
    }

    fn recovery(&self, rid: &str) -> Option<Recovered> {
        serde_json::from_slice(&std::fs::read(self.0.join("recovery").join(format!("{rid}.json"))).ok()?).ok()
    }

    /// Recovery copies no open document holds (`live`). The temporary file a crash left beside the
    /// document is cleared too: it carries the copy's id, so it's ours.
    pub(crate) fn recovered(&self, live: &HashSet<String>) -> Vec<Recovered> {
        let Ok(rd) = std::fs::read_dir(self.0.join("recovery")) else { return vec![] };
        let mut out = vec![];
        for f in rd.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|e| e == "json")) {
            let Some(r) = std::fs::read(&f).ok().and_then(|b| serde_json::from_slice::<Recovered>(&b).ok()) else {
                continue;
            };
            if check_id(&r.id).is_err() || live.contains(&r.id) {
                continue;
            }
            if r.place.local() {
                let _ = std::fs::remove_file(temp_beside(&real(Path::new(&r.place.key)), &r.id));
            }
            if f.with_extension("bin").exists() {
                out.push(r);
            } else {
                let _ = std::fs::remove_file(&f);
            }
        }
        out.sort_by_key(|r| std::cmp::Reverse(r.at));
        out
    }

    fn versions(&self) -> Vec<Version> {
        std::fs::read(self.0.join("versions/index.json"))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }

    fn version_file(&self, v: &Version) -> PathBuf {
        self.0.join("versions").join(crate::util::safe_rel(&format!("{}.{}", v.id, ext(&v.name))))
    }

    /// Keeps `bytes` as the version of `at` before it's saved over; old ones go to the Trash.
    fn keep(&self, at: &Place, name: &str, bytes: &[u8]) -> Result<(), String> {
        let _one = INDEX.lock().unwrap();
        let d = self.dir("versions")?;
        let v = Version {
            id: uuid::Uuid::new_v4().simple().to_string(),
            name: name.into(),
            at: now_ms(),
            size: bytes.len() as u64,
            place: at.clone(),
        };
        self.write(&self.version_file(&v), bytes)?;
        let mut all = self.versions();
        all.push(v);
        all.sort_by_key(|v| std::cmp::Reverse(v.at));
        let oldest = now_ms() - KEEP_DAYS * 86_400_000;
        let mut total = 0;
        let (kept, gone): (Vec<_>, Vec<_>) = all.into_iter().enumerate().partition(|(i, v)| {
            total += v.size;
            *i == 0 || (v.at >= oldest && total <= VERSIONS_MAX)
        });
        let kept: Vec<Version> = kept.into_iter().map(|(_, v)| v).collect();
        self.write(&d.join("index.json"), &serde_json::to_vec(&kept).map_err(|e| e.to_string())?)?;
        for (_, v) in gone {
            let _ = trash(&self.version_file(&v));
        }
        Ok(())
    }
}

#[cfg(not(test))]
fn trash(p: &Path) -> Result<(), String> {
    crate::trash::to_trash(p)
}
/// Tests: a folder of their own, not the user's Trash.
#[cfg(test)]
fn trash(p: &Path) -> Result<(), String> {
    let to = p.parent().unwrap().join("test-trash");
    std::fs::create_dir_all(&to).map_err(io)?;
    std::fs::rename(p, to.join(p.file_name().unwrap())).map_err(io)
}

// ---------- saving over a file on this computer ----------

/// Where the old file goes when it's saved over: asked every time (Q27).
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Old {
    /// NoExplorer's versions, 30 days.
    Versions,
    Trash,
    /// Beside it, as `name (before 2026-12-22 14.03).xlsx`.
    Beside,
}

#[derive(Debug, PartialEq)]
pub(crate) enum Fail {
    /// The file isn't the one the user was asked about any more: ask again.
    Changed,
    Other(String),
}
impl From<String> for Fail {
    fn from(e: String) -> Fail {
        Fail::Other(e)
    }
}
impl From<std::io::Error> for Fail {
    fn from(e: std::io::Error) -> Fail {
        Fail::Other(io(e))
    }
}

/// A local file's token: its contents (dates and sizes can stay the same through a change).
pub(crate) fn token(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

/// The file a symlink stands for: saving replaces that one, the link stays a link.
fn real(p: &Path) -> PathBuf {
    match std::fs::symlink_metadata(p) {
        Ok(m) if m.is_symlink() => std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf()),
        _ => p.to_path_buf(),
    }
}

/// The temporary file a save writes beside `p`. Sync folders skip it by its mark.
fn temp_beside(p: &Path, rid: &str) -> PathBuf {
    p.with_file_name(format!("{TEMP_MARK}{rid}"))
}

/// `name` and its ending with the dot; `.env` and `README` have none.
fn split_name(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(i) if i > 0 => name.split_at(i),
        _ => (name, ""),
    }
}

fn before_name(name: &str) -> String {
    let (stem, e) = split_name(name);
    format!("{stem} (before {}){e}", chrono::Local::now().format("%Y-%m-%d %H.%M"))
}

/// `name`, or `name (2).ext`, `name (3).ext`… the first one not taken.
pub(crate) fn free_name(name: &str, taken: impl Fn(&str) -> bool) -> String {
    if !taken(name) {
        return name.into();
    }
    let (stem, e) = split_name(name);
    (2..).map(|n| format!("{stem} ({n}){e}")).find(|n| !taken(n)).unwrap()
}

pub(crate) fn free_beside(p: &Path, name: &str) -> PathBuf {
    p.with_file_name(free_name(name, |n| std::fs::symlink_metadata(p.with_file_name(n)).is_ok()))
}

/// A new file with `bytes`, never over another; nothing is left behind when it fails.
fn write_new(to: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut f = std::fs::File::create_new(to).map_err(io)?;
    let done = f.write_all(bytes).and_then(|_| f.sync_all());
    if done.is_err() {
        drop(f);
        let _ = std::fs::remove_file(to);
    }
    done.map_err(io)
}

/// What to do at each point of a save; tests make it fail, or kill the process there.
type Hook<'a> = &'a dyn Fn(&str) -> std::io::Result<()>;

/// Saves `bytes` over `at` (see the module docs). Up to the last rename the file on disk is the
/// old one, untouched; after it, the new one, whole. `seen` is the token the user was asked about.
pub(crate) fn save_local(
    store: &Store,
    at: &Place,
    rid: &str,
    bytes: &[u8],
    seen: &str,
    old: Old,
    hook: Hook,
) -> Result<(), Fail> {
    let file = real(Path::new(&at.key));
    let stat = || std::fs::metadata(&file).ok().map(|m| (m.len(), m.modified().ok()));
    let was = stat().ok_or(Fail::Changed)?;
    let current = std::fs::read(&file)?;
    if token(&current) != seen {
        return Err(Fail::Changed);
    }
    let tmp = temp_beside(&file, rid);
    let done = (|| -> Result<(), Fail> {
        // One an earlier failed save couldn't remove.
        let _ = std::fs::remove_file(&tmp);
        // A copy first, so the new file keeps the old one's permissions, tags and attributes.
        std::fs::copy(&file, &tmp)?;
        let mut f = std::fs::OpenOptions::new().write(true).truncate(true).open(&tmp)?;
        let half = bytes.len() / 2;
        f.write_all(&bytes[..half])?;
        hook("write")?;
        f.write_all(&bytes[half..])?;
        f.sync_all()?;
        drop(f);
        let name = crate::util::file_name(&at.key);
        match old {
            Old::Versions => store.keep(at, &name, &current)?,
            Old::Beside | Old::Trash => {
                let copy = free_beside(&file, &before_name(&name));
                write_new(&copy, &current)?;
                if let Some(t) = was.1 {
                    let _ = std::fs::OpenOptions::new().write(true).open(&copy).and_then(|f| f.set_modified(t));
                }
                if old == Old::Trash
                    && let Err(e) = trash(&copy)
                {
                    let _ = std::fs::remove_file(&copy);
                    return Err(Fail::Other(e));
                }
            }
        }
        hook("kept")?;
        // Written by something else while we were at it?
        if stat() != Some(was) {
            return Err(Fail::Changed);
        }
        std::fs::rename(&tmp, &file)?;
        #[cfg(unix)]
        if let Some(d) = file.parent()
            && let Ok(d) = std::fs::File::open(d)
        {
            let _ = d.sync_all(); // The rename itself, against a power cut.
        }
        Ok(())
    })();
    if done.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    done
}

/// Writes a new file in `folder` through a temporary one: whole, or not there.
pub(crate) fn save_new_local(to: &Path, rid: &str, bytes: &[u8]) -> Result<(), String> {
    if std::fs::symlink_metadata(to).is_ok() {
        return Err(TAKEN.into());
    }
    let tmp = temp_beside(to, rid);
    let _ = std::fs::remove_file(&tmp);
    let done = write_new(&tmp, bytes).and_then(|_| crate::fileops::rename_no_clobber(&tmp, to));
    if done.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    done
}

pub(crate) const TAKEN: &str = "There's already a file with that name";

// ---------- remotes ----------

/// The file as the server lists it, and the names beside it.
pub(crate) struct Listed {
    pub(crate) token: Option<String>,
    pub(crate) size: u64,
    modified: Option<i64>,
    /// The server gives neither a date nor a hash: a change could go unseen.
    unsure: bool,
    pub(crate) names: HashSet<String>,
}

pub(crate) async fn stat_remote(r: &Remote, at: &Place) -> Result<Listed, String> {
    let list = r.list(&at.container, at.prefix()).await?;
    let me = list.iter().find(|e| !e.dir && e.key == at.key);
    Ok(Listed {
        token: me.map(|e| format!("{}|{:?}|{:?}", e.size, e.modified, e.hash)),
        size: me.map_or(0, |e| e.size),
        modified: me.and_then(|e| e.modified),
        unsure: me.is_some_and(|e| e.modified.is_none() && e.hash.is_none()),
        names: list.iter().map(|e| crate::util::nfc(e.name.trim_end_matches('/'))).collect(),
    })
}

pub(crate) async fn read_remote(r: &Remote, at: &Place) -> Result<Vec<u8>, String> {
    let (bytes, total) = r.read_range(&at.container, &at.key, 0, None, office::LOCAL_MAX).await?;
    match total {
        Some(t) if t != bytes.len() as u64 => Err("The file couldn't be read whole".into()),
        _ => Ok(bytes),
    }
}

pub(crate) async fn upload(r: &Remote, at: &Place, bytes: Bytes) -> Result<(), String> {
    let tmp = store()?.dir("recovery")?.join(format!("{}.up", uuid::Uuid::new_v4().simple()));
    let (t, b) = (tmp.clone(), bytes.clone());
    tokio::task::spawn_blocking(move || store()?.write(&t, &b)).await.map_err(|e| e.to_string())??;
    let job = crate::jobs::Job::untracked("upload", String::new(), &at.account, &at.container, at.prefix());
    let done = r.upload_file(&at.container, &at.key, &tmp, bytes.len() as u64, &job).await;
    let _ = std::fs::remove_file(&tmp);
    done
}

pub(crate) async fn save_remote(
    r: &Remote,
    at: &Place,
    bytes: Bytes,
    base: Option<Base>,
    seen: &str,
    old: Old,
) -> Result<Base, Fail> {
    let now = stat_remote(r, at).await?;
    if now.token.as_deref() != Some(seen) {
        return Err(Fail::Changed);
    }
    let current = match base {
        Some(b) if b.token == seen => b.bytes,
        _ => Arc::new(read_remote(r, at).await?),
    };
    let name = crate::util::file_name(&at.key);
    match old {
        Old::Versions => {
            let (at, name) = (at.clone(), name.clone());
            tokio::task::spawn_blocking(move || store()?.keep(&at, &name, &current))
                .await
                .map_err(|e| e.to_string())??;
        }
        Old::Beside => {
            let to = free_name(&before_name(&name), |n| now.names.contains(&crate::util::nfc(n)));
            upload(r, &at.sibling(&to), current).await?;
        }
        Old::Trash => return Err(Fail::Other("Only files on this computer can go to the Trash".into())),
    }
    // Keeping the old one took a moment: still the same?
    if stat_remote(r, at).await?.token.as_deref() != Some(seen) {
        return Err(Fail::Changed);
    }
    upload(r, at, bytes.clone()).await?;
    // Saved. When the server can't be asked now, the next save finds a difference and asks.
    let token = stat_remote(r, at).await.ok().and_then(|l| l.token).unwrap_or_default();
    Ok(Base { token, bytes })
}

// ---------- commands ----------

/// Mirrors `Started` in officeedit.ts.
#[derive(Serialize)]
pub struct Started {
    #[serde(flatten)]
    state: EditState,
    /// What a converted old file lost.
    notes: Vec<String>,
    sheets: Vec<Tab>,
}

/// Runs `f` on a session off the async threads.
async fn with<T: Send + 'static>(
    id: u64,
    f: impl FnOnce(&mut Session) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let s = session(id)?;
    tokio::task::spawn_blocking(move || f(&mut s.lock().unwrap())).await.map_err(|e| e.to_string())?
}

/// Starts editing the open document `id`. The file is read again, so what's edited is what's there
/// now. `old_format`: a .xls stays a .xls; otherwise an old format becomes a new file.
#[tauri::command]
pub async fn office_edit_start(
    app: AppHandle,
    window: tauri::WebviewWindow,
    id: u64,
    account: String,
    container: String,
    key: String,
    old_format: bool,
) -> Result<Started, String> {
    let r = begin(&app.state::<AppState>(), id, Place { account, container, key }, old_format).await;
    if r.is_ok() {
        WINDOWS.lock().unwrap().insert(window.label().to_owned(), id);
    }
    r
}

async fn begin(state: &AppState, id: u64, at: Place, old_format: bool) -> Result<Started, String> {
    if !state.settings().general.edit_office {
        return Err("Editing Office files is off (Settings → Office files)".into());
    }
    let sessions: Vec<Shared> = EDITS.lock().unwrap().values().cloned().collect();
    if editing(id) || sessions.iter().any(|s| s.lock().unwrap().at == at) {
        return Err("This file is already being edited".into());
    }
    let (bytes, tok) = if at.local() {
        let p = PathBuf::from(&at.key);
        tokio::task::spawn_blocking(move || -> Result<_, String> {
            let m = std::fs::metadata(&p).map_err(io)?;
            if m.permissions().readonly() {
                return Err("The file is read-only: it can only be viewed".into());
            }
            if m.len() > office::LOCAL_MAX {
                return Err("Too big to edit (over 100 MB)".into());
            }
            let b = std::fs::read(&p).map_err(io)?;
            let t = token(&b);
            Ok((b, t))
        })
        .await
        .map_err(|e| e.to_string())??
    } else {
        let r = state.remote(Some(&at.account))?;
        if matches!(*r, Remote::IPhone(_)) {
            return Err("Files on an iPhone / iPad can only be viewed: copy it to this computer to edit it".into());
        }
        let before = stat_remote(&r, &at).await?.token.ok_or("The file is gone")?;
        let bytes = read_remote(&r, &at).await?;
        if stat_remote(&r, &at).await?.token.as_ref() != Some(&before) {
            return Err("The file is being changed right now: try again in a moment".into());
        }
        (bytes, before)
    };
    tokio::task::spawn_blocking(move || {
        let name = crate::util::file_name(&at.key);
        let read = Arc::new(bytes);
        let s = start(&name, read.to_vec(), old_format)?;
        let now = if s.new_ext.is_some() { Arc::new(s.bytes) } else { read.clone() };
        let (at, name, base) = match s.new_ext {
            Some(e) => {
                let name = format!("{}.{e}", name.rsplit_once('.').map_or(name.as_str(), |(n, _)| n));
                (at.sibling(&name), name, None)
            }
            None => (at, name, Some(Base { token: tok, bytes: read })),
        };
        office::replace(id, &now, &name)?;
        let mut ses = Session::new(at, name, s.engine, base, now);
        ses.stale.insert(0, stale(s.engine, &ses.now));
        let out = Started { sheets: ses.sheets()?, state: ses.state(), notes: s.notes };
        EDITS.lock().unwrap().insert(id, Arc::new(Mutex::new(ses)));
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Mirrors `Changed` in officeedit.ts: the document as it is now, to read again.
#[derive(Serialize)]
pub struct Changed {
    state: EditState,
    /// None: there was nothing to change.
    doc: Option<OpenDoc>,
    /// A workbook's tabs, hidden ones too.
    sheets: Vec<Tab>,
    note: Option<String>,
    /// Cells changed by a replace.
    count: Option<usize>,
}

impl Session {
    fn changed(&mut self, doc: Option<OpenDoc>) -> Result<Changed, String> {
        Ok(Changed { sheets: self.sheets()?, state: self.state(), doc, note: None, count: None })
    }
}

/// Applies `ops` (amba's JSON) as one step of undo. An error leaves the document as it was.
#[tauri::command]
pub async fn office_edit_apply(id: u64, ops: Value) -> Result<Changed, String> {
    with(id, move |s| {
        if let Some(done) = s.table(id, |t| t.lines(&ops)) {
            return s.wrote(id, done?);
        }
        let doc = s.run(id, &ops)?;
        s.changed(Some(doc))
    })
    .await
}

/// Does what the user did to a sheet (`officecells::Act`) as one step of undo. `dmy`: they write
/// 25/12, not 12/25.
#[tauri::command]
pub async fn office_edit_act(id: u64, act: Act, dmy: bool) -> Result<Changed, String> {
    with(id, move |s| {
        if s.engine == Engine::Csv {
            let done = s.table(id, |t| t.act(act)).ok_or("Not a workbook")??;
            return s.wrote(id, done);
        }
        let b = s.book()?.ok_or("Not a workbook")?;
        let plan = Book { wb: &b.wb, tables: &b.tables, dmy }.plan(act)?;
        drop(b);
        let doc = if plan.ops.is_empty() { None } else { Some(s.run(id, &Value::Array(plan.ops))?) };
        Ok(Changed { note: plan.note, count: plan.count, ..s.changed(doc)? })
    })
    .await
}

/// What can be changed on page `index` of a Word document or a deck, and where it is.
#[tauri::command]
pub async fn office_edit_places(id: u64, index: u32) -> Result<Places, String> {
    with(id, move |s| Ok(s.paper()?.places(index))).await
}

/// A text's paragraphs, why it can't be changed, and its look between two marks.
#[tauri::command]
pub async fn office_edit_read(id: u64, spot: Spot, from: Option<Mark>, to: Option<Mark>) -> Result<Reading, String> {
    with(id, move |s| {
        let p = s.paper()?;
        officetext::read(&s.now, &p, &spot, from, to)
    })
    .await
}

/// Does what the user did to a page or a slide (`officetext::TextAct`) as one step of undo.
#[tauri::command]
pub async fn office_edit_text(id: u64, act: TextAct) -> Result<Changed, String> {
    with(id, move |s| {
        let p = s.paper()?;
        let done = officetext::run(&s.now, &p, act).map_err(said)?;
        let doc = match done.bytes {
            Some(b) => {
                // It must open again before it counts.
                let doc = office::replace(id, &b, &s.name)?;
                s.push(Arc::new(b), done.what);
                s.recover(store()?);
                Some(doc)
            }
            None => None,
        };
        Ok(Changed { note: done.note, count: done.count, ..s.changed(doc)? })
    })
    .await
}

/// A cell's text to edit and its format.
#[tauri::command]
pub async fn office_edit_cell(
    id: u64,
    sheet: String,
    row: u32,
    col: u32,
    dmy: bool,
) -> Result<officecells::CellInfo, String> {
    with(id, move |s| {
        if let Some(input) = s.table(id, |t| Ok(t.at(row, col))) {
            return Ok(officecells::CellInfo { input: input?, format: None });
        }
        let b = s.book()?.ok_or("Not a workbook")?;
        Book { wb: &b.wb, tables: &b.tables, dmy }.at(&sheet, row, col)
    })
    .await
}

/// The filters the file has on a sheet.
#[tauri::command]
pub async fn office_edit_filters(id: u64, sheet: String) -> Result<Vec<officecells::FileFilter>, String> {
    with(id, move |s| {
        let b = s.book()?.ok_or("Not a workbook")?;
        Book { wb: &b.wb, tables: &b.tables, dmy: false }.filters(&sheet)
    })
    .await
}

/// What a sort of `area` would sort, and whether that starts with a header row.
#[tauri::command]
pub async fn office_edit_block(id: u64, sheet: String, area: Area) -> Result<(Area, bool), String> {
    with(id, move |s| {
        if let Some(block) = s.table(id, |t| t.block(area)) {
            return block;
        }
        let b = s.book()?.ok_or("Not a workbook")?;
        Book { wb: &b.wb, tables: &b.tables, dmy: false }.block(&sheet, area)
    })
    .await
}

/// Undo, or redo; null when there's nothing to take back.
#[tauri::command]
pub async fn office_edit_undo(id: u64, redo: bool) -> Result<Option<Changed>, String> {
    with(id, move |s| {
        let Some(bytes) = s.peek(redo) else { return Ok(None) };
        let doc = office::replace(id, &bytes, &s.name)?;
        s.step(redo);
        s.recover(store()?);
        s.changed(Some(doc)).map(Some)
    })
    .await
}

/// What Save asks about. Mirrors `SaveCheck` in officeedit.ts.
#[derive(Serialize)]
pub struct SaveCheck {
    /// "same", "changed" since it was opened or saved, "gone", "unsure" (a server that gives
    /// neither dates nor hashes), or "new" (never written).
    is: &'static str,
    /// Hand it back to `office_edit_save`: the file as the user was told about it.
    pub(crate) seen: String,
    modified: Option<i64>,
    size: u64,
    /// Open in Excel, Word, LibreOffice… right now (their lock files).
    open_elsewhere: bool,
    /// A free name for Save a copy.
    copy_name: String,
}

#[tauri::command]
pub async fn office_edit_check(state: State<'_, AppState>, id: u64) -> Result<SaveCheck, String> {
    check(&state, id).await
}

async fn check(state: &AppState, id: u64) -> Result<SaveCheck, String> {
    let (at, name, base) = {
        let s = session(id)?;
        let s = s.lock().unwrap();
        (s.at.clone(), s.name.clone(), s.base.as_ref().map(|b| b.token.clone()))
    };
    look(state, at, name, base).await
}

/// The file at `at` now, against `base`, its token when it was last read or written here.
pub(crate) async fn look(state: &AppState, at: Place, name: String, base: Option<String>) -> Result<SaveCheck, String> {
    let is = |seen: &Option<String>, unsure: bool| match (&base, seen) {
        (None, _) => "new",
        (_, None) => "gone",
        (Some(b), Some(s)) if b != s => "changed",
        _ if unsure => "unsure",
        _ => "same",
    };
    if !at.local() {
        let l = stat_remote(&*state.remote(Some(&at.account))?, &at).await?;
        let me = crate::util::nfc(&name);
        return Ok(SaveCheck {
            is: is(&l.token, l.unsure),
            open_elsewhere: l.names.iter().any(|n| crate::sync::locks(n, &me)),
            copy_name: free_name(&name, |n| l.names.contains(&crate::util::nfc(n))),
            seen: l.token.unwrap_or_default(),
            modified: l.modified,
            size: l.size,
        });
    }
    let (seen, modified, size, open_elsewhere, copy_name) = tokio::task::spawn_blocking(move || {
        let file = real(Path::new(&at.key));
        let m = std::fs::metadata(&file).ok();
        let seen = std::fs::read(&file).ok().map(|b| token(&b));
        let modified = m
            .as_ref()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64);
        let copy = free_beside(Path::new(&at.key), &name);
        let open = crate::sync::is_open_elsewhere(&file);
        (seen, modified, m.map_or(0, |m| m.len()), open, crate::util::file_name(&copy.to_string_lossy()))
    })
    .await
    .map_err(|e| e.to_string())?;
    Ok(SaveCheck { is: is(&seen, false), seen: seen.unwrap_or_default(), modified, size, open_elsewhere, copy_name })
}

/// One save at a time per document; the edits made meanwhile stay unsaved.
struct Saving(Shared);
impl Saving {
    fn begin(id: u64) -> Result<Saving, String> {
        let s = session(id)?;
        {
            let mut g = s.lock().unwrap();
            if g.saving {
                return Err("Still saving…".into());
            }
            g.saving = true;
        }
        Ok(Saving(s))
    }
    /// `rev` is on disk now, at `at`.
    fn done(&self, rev: u64, at: Place, base: Base) -> EditState {
        let mut s = self.0.lock().unwrap();
        s.saved_rev = rev;
        s.name = crate::util::file_name(&at.key);
        s.at = at;
        s.base = Some(base);
        if let Ok(st) = store() {
            s.recover(st);
        }
        s.state()
    }
}
impl Drop for Saving {
    fn drop(&mut self) {
        self.0.lock().unwrap().saving = false;
    }
}

/// Saves over the file the user was asked about (`seen`); null when it changed since: ask again.
#[tauri::command]
pub async fn office_edit_save(
    state: State<'_, AppState>,
    id: u64,
    seen: String,
    old: Old,
) -> Result<Option<EditState>, String> {
    save(&state, id, seen, old).await
}

async fn save(state: &AppState, id: u64, seen: String, old: Old) -> Result<Option<EditState>, String> {
    let one = Saving::begin(id)?;
    let (at, rid, bytes, rev, base) = {
        let s = one.0.lock().unwrap();
        (s.at.clone(), s.rid.clone(), s.now.clone(), s.rev, s.base.clone())
    };
    Ok(write_over(state, &at, rid, bytes, base, seen, old).await?.map(|base| one.done(rev, at, base)))
}

/// Saves `bytes` over `at`, here or on a remote; null when it isn't the file of `seen` any more.
pub(crate) async fn write_over(
    state: &AppState,
    at: &Place,
    rid: String,
    bytes: Bytes,
    base: Option<Base>,
    seen: String,
    old: Old,
) -> Result<Option<Base>, String> {
    let done = if at.local() {
        let at = at.clone();
        tokio::task::spawn_blocking(move || {
            save_local(store()?, &at, &rid, &bytes, &seen, old, &|_| Ok(()))?;
            Ok(Base { token: token(&bytes), bytes })
        })
        .await
        .map_err(|e| e.to_string())?
    } else {
        save_remote(&*state.remote(Some(&at.account))?, at, bytes, base, &seen, old).await
    };
    match done {
        Ok(base) => Ok(Some(base)),
        Err(Fail::Changed) => Ok(None),
        Err(Fail::Other(e)) => Err(e),
    }
}

/// Saves as a new file, in the document's folder or (`downloads`) in Downloads on this computer;
/// a taken name is refused. The window goes on with the new file; the old one stays as it is.
#[tauri::command]
pub async fn office_edit_save_copy(
    window: tauri::Window,
    state: State<'_, AppState>,
    id: u64,
    name: String,
    downloads: bool,
) -> Result<EditState, String> {
    let s = save_copy(&state, id, name, downloads).await?;
    crate::windows::doc_moved(window.label(), &s.account, &s.container, &s.key);
    Ok(s)
}

async fn save_copy(state: &AppState, id: u64, name: String, downloads: bool) -> Result<EditState, String> {
    let one = Saving::begin(id)?;
    let (at, own, rid, bytes, rev) = {
        let s = one.0.lock().unwrap();
        (s.at.clone(), s.name.clone(), s.rid.clone(), s.now.clone(), s.rev)
    };
    let mut name = crate::fileops::check_name(&name)?.to_string();
    if ext(&name) != ext(&own) {
        name = format!("{name}.{}", ext(&own));
    }
    let (to, base) = write_copy(state, &at, &name, downloads, rid, bytes).await?;
    Ok(one.done(rev, to, base))
}

/// Writes `bytes` as a new file, `name` beside `at` or in Downloads; a taken name is refused.
pub(crate) async fn write_copy(
    state: &AppState,
    at: &Place,
    name: &str,
    downloads: bool,
    rid: String,
    bytes: Bytes,
) -> Result<(Place, Base), String> {
    let to = if downloads {
        let d = dirs::download_dir().ok_or("No Downloads folder")?;
        Place { account: LOCAL.into(), container: "f".into(), key: d.join(name).to_string_lossy().into_owned() }
    } else {
        at.sibling(name)
    };
    let base = if to.local() {
        let (p, b) = (PathBuf::from(&to.key), bytes.clone());
        tokio::task::spawn_blocking(move || {
            save_new_local(&p, &rid, &b)?;
            Ok::<_, String>(Base { token: token(&b), bytes: b })
        })
        .await
        .map_err(|e| e.to_string())??
    } else {
        let r = state.remote(Some(&to.account))?;
        if stat_remote(&r, &to).await?.names.contains(&crate::util::nfc(name)) {
            return Err(TAKEN.into());
        }
        upload(&r, &to, bytes.clone()).await?;
        let token = stat_remote(&r, &to).await.ok().and_then(|l| l.token).unwrap_or_default();
        Base { token, bytes }
    };
    Ok((to, base))
}

/// Stops editing and drops what isn't saved (the user said so).
#[tauri::command]
pub fn office_edit_discard(id: u64) {
    let s = EDITS.lock().unwrap().remove(&id);
    if let (Some(s), Ok(st)) = (s, store()) {
        st.drop_recovery(&s.lock().unwrap().rid);
    }
}

/// Unsaved changes left by a crash or a quit, newest first.
#[tauri::command]
pub async fn office_recovered() -> Result<Vec<Recovered>, String> {
    let live: Vec<Shared> = EDITS.lock().unwrap().values().cloned().collect();
    tokio::task::spawn_blocking(move || {
        let mut live: HashSet<String> = live.iter().map(|s| s.lock().unwrap().rid.clone()).collect();
        live.extend(crate::textedit::live());
        Ok(store()?.recovered(&live))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Writes one out as a new file, `name (recovered).xlsx`: beside its document when that folder is
/// on this computer and can be written, else in Downloads. Returns its path.
#[tauri::command]
pub async fn office_recover(id: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let st = store()?;
        let id = check_id(&id)?;
        let r = st.recovery(id).ok_or("It's gone")?;
        let bytes = std::fs::read(st.0.join("recovery").join(format!("{id}.bin"))).map_err(io)?;
        let to = write_out(&r.place, &r.name, "recovered", &bytes)?;
        st.drop_recovery(id);
        Ok(to)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// `name (what).ext` as a new file beside `place`, or in Downloads.
fn write_out(place: &Place, name: &str, what: &str, bytes: &[u8]) -> Result<String, String> {
    let name = crate::util::file_name(name);
    let (stem, e) = split_name(&name);
    let named = format!("{stem} ({what}){e}");
    let rid = uuid::Uuid::new_v4().simple().to_string();
    let beside = place.local().then(|| PathBuf::from(&place.key));
    let downloads = dirs::download_dir().map(|d| d.join(&name));
    let mut why = "No Downloads folder".to_string();
    for p in [beside, downloads].into_iter().flatten() {
        let to = free_beside(&p, &named);
        match save_new_local(&to, &rid, bytes) {
            Ok(()) => return Ok(to.to_string_lossy().into_owned()),
            Err(e) => why = e,
        }
    }
    Err(why)
}

/// Drops unsaved changes the user doesn't want back: to the Trash, as any file of theirs.
#[tauri::command]
pub async fn office_recover_drop(id: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let st = store()?;
        let id = check_id(&id)?;
        let r = st.recovery(id).ok_or("It's gone")?;
        let d = st.0.join("recovery");
        // Under its own name, so it can be told in the Trash.
        let named = free_beside(&d.join("x"), &crate::util::file_name(&r.name));
        std::fs::rename(d.join(format!("{id}.bin")), &named).map_err(io)?;
        st.drop_recovery(id);
        trash(&named)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The kept versions of a file, newest first.
#[tauri::command]
pub fn office_versions(account: String, container: String, key: String) -> Result<Vec<Version>, String> {
    let at = Place { account, container, key };
    Ok(store()?.versions().into_iter().filter(|v| v.place == at).collect())
}

/// Writes a kept version out as a new file (`name (version 2026-12-22 14.03).xlsx`); its path.
#[tauri::command]
pub async fn office_version_copy(id: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let st = store()?;
        let v = st.versions().into_iter().find(|v| v.id == id).ok_or("That version is gone")?;
        let bytes = std::fs::read(st.version_file(&v)).map_err(io)?;
        let when = chrono::DateTime::from_timestamp_millis(v.at)
            .map(|t| t.with_timezone(&chrono::Local).format("%Y-%m-%d %H.%M").to_string())
            .unwrap_or_default();
        write_out(&v.place, &v.name, &format!("version {when}"), &bytes)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use serde_json::json;

    struct Dir(PathBuf);
    impl Dir {
        fn new() -> Dir {
            let d = std::env::temp_dir().join(format!("nx-edit-{}", uuid::Uuid::new_v4().simple()));
            std::fs::create_dir_all(&d).unwrap();
            Dir(d)
        }
        fn at(&self, name: &str) -> Place {
            Place {
                account: LOCAL.into(),
                container: "f".into(),
                key: self.0.join(name).to_string_lossy().into_owned(),
            }
        }
        fn store(&self) -> Store {
            Store(self.0.join("store"))
        }
        /// The files in the folder, our store left out.
        fn names(&self) -> Vec<String> {
            let mut v: Vec<_> = std::fs::read_dir(&self.0)
                .unwrap()
                .flatten()
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .filter(|n| n != "store")
                .collect();
            v.sort();
            v
        }
    }
    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn zip(parts: &[(&str, &str)]) -> Vec<u8> {
        let mut z = zip::ZipWriter::new(std::io::Cursor::new(vec![]));
        for (name, text) in parts {
            z.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
            z.write_all(text.as_bytes()).unwrap();
        }
        z.finish().unwrap().into_inner()
    }

    /// A small workbook: A1 2, A2 3, A3 =SUM(A1:A2).
    pub(crate) fn book() -> Vec<u8> {
        const MAIN: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
        const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
        const PKG: &str = "http://schemas.openxmlformats.org/package/2006";
        const CT: &str = "application/vnd.openxmlformats-officedocument.spreadsheetml";
        zip(&[
            (
                "[Content_Types].xml",
                &format!(
                    r#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="{PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="{CT}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="{CT}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="{CT}.styles+xml"/></Types>"#
                ),
            ),
            (
                "_rels/.rels",
                &format!(
                    r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="{PKG}/relationships"><Relationship Id="rId1" Type="{REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>"#
                ),
            ),
            (
                "xl/workbook.xml",
                &format!(
                    r#"<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="{MAIN}" xmlns:r="{REL}"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>"#
                ),
            ),
            (
                "xl/_rels/workbook.xml.rels",
                &format!(
                    r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="{PKG}/relationships"><Relationship Id="rId1" Type="{REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="{REL}/styles" Target="styles.xml"/></Relationships>"#
                ),
            ),
            (
                "xl/styles.xml",
                &format!(
                    r#"<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="{MAIN}"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>"#
                ),
            ),
            (
                "xl/worksheets/sheet1.xml",
                &format!(
                    r#"<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="{MAIN}"><sheetData><row r="1"><c r="A1"><v>2</v></c></row><row r="2"><c r="A2"><v>3</v></c></row><row r="3"><c r="A3"><f>SUM(A1:A2)</f><v>5</v></c></row></sheetData></worksheet>"#
                ),
            ),
        ])
    }

    /// `ops` through amba and its gate.
    pub(crate) fn run(b: &[u8], ops: Vec<Value>) -> Vec<u8> {
        edit(Engine::Xlsx, b, &Value::Array(ops)).unwrap().0
    }

    fn set(cell: &str, v: Value) -> Value {
        json!([{ "op": "set_cells", "sheet": "Data", "cells": [{ "ref": cell, "value": v }] }])
    }

    fn sheet_xml(book: &[u8]) -> String {
        let mut z = zip::ZipArchive::new(std::io::Cursor::new(book)).unwrap();
        std::io::read_to_string(z.by_name("xl/worksheets/sheet1.xml").unwrap()).unwrap()
    }

    #[test]
    fn edits_go_through_the_gate() {
        let (b, what) = edit(Engine::Xlsx, &book(), &set("A1", json!(10))).unwrap();
        let xml = sheet_xml(&b);
        assert!(xml.contains("<v>10</v>") && xml.contains("<v>13</v>"), "the sum follows: {xml}");
        assert!(!what.is_empty());
        // What amba can't do is an error, not a half-done edit.
        assert!(
            edit(
                Engine::Xlsx,
                &book(),
                &json!([{ "op": "set_cells", "sheet": "Nope", "cells": [{"ref": "A1", "value": 1}] }])
            )
            .is_err()
        );
        assert!(edit(Engine::Xlsx, &book(), &json!([{ "op": "format_disk" }])).is_err());
        assert!(edit(Engine::Xlsx, b"PK not a zip", &set("A1", json!(1))).is_err());
        // The gate itself: a change nobody declared.
        let r = amba::gate::verify_xlsx_edit(&book(), &b, &Default::default());
        assert!(!r.ok);
    }

    #[test]
    fn formulas_left_alone_are_counted() {
        assert_eq!(stale(Engine::Xlsx, &book()), Some(0));
        // A name amba doesn't know stands for a function it can't work out.
        let op =
            json!([{ "op": "set_cells", "sheet": "Data", "cells": [{ "ref": "B1", "formula": "=No_Such_Name*2" }] }]);
        assert!(!only_values(&op));
        assert!(only_values(&set("A1", json!(4))));
        let (b, _) = edit(Engine::Xlsx, &book(), &op).unwrap();
        assert_eq!(stale(Engine::Xlsx, &b), Some(1));
        assert_eq!(stale(Engine::Xlsx, b"not a workbook"), None);
    }

    #[test]
    fn what_can_be_edited() {
        assert!(start("a.xlsx", book(), false).is_ok());
        assert!(start("a.XLSM", book(), false).is_ok());
        // An encrypted package is a compound file under an .xlsx name.
        let locked = b"\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1".to_vec();
        assert!(start("a.xlsx", locked, false).err().unwrap().contains("password"));
        for n in ["a.csv", "a.tsv", "a.ods", "a.xlsb", "a"] {
            assert!(start(n, book(), false).is_err(), "{n}");
        }
    }

    fn session(d: &Dir) -> Session {
        let b = Arc::new(book());
        let base = Base { token: token(&b), bytes: b.clone() };
        Session::new(d.at("a.xlsx"), "a.xlsx".into(), Engine::Xlsx, Some(base), b)
    }

    #[tokio::test]
    async fn a_csv_from_edit_to_save() {
        let d = Dir::new();
        let _ = STORE.set(d.store());
        let state = AppState::default();
        // The first line would say ";" once edited: this session goes on with ",".
        let was = b"a,b\r\n007,\"x, y\"\r\n";
        let f = d.0.join("list.csv");
        std::fs::write(&f, was).unwrap();
        let at = Place { account: LOCAL.into(), container: "f".into(), key: f.to_string_lossy().into_owned() };
        let (o, m) = office::open_doc(was, "list.csv", None).unwrap();
        let id = office::keep(o, m).id;
        begin(&state, id, at, false).await.unwrap();
        let typed = |row: u32, text: &str| -> Act {
            serde_json::from_value(
                serde_json::json!({ "do": "type", "sheet": "list", "row": row, "col": 0, "text": text }),
            )
            .unwrap()
        };
        assert!(office_edit_act(id, typed(0, "p;q;r"), false).await.unwrap().note.is_some());
        office_edit_act(id, typed(1, "=1+1"), false).await.unwrap();
        // Read again as a table with its own columns, not as amba's empty workbook.
        let sheet = office::office_sheet_full(id, 0).await.unwrap().layout;
        assert!(sheet.contains(r#""sheetNames":["list"]"#), "{sheet}");
        assert_eq!(office_edit_cell(id, "list".into(), 1, 1, false).await.unwrap().input, "x, y");
        office_edit_undo(id, false).await.unwrap();
        assert_eq!(office_edit_cell(id, "list".into(), 1, 0, false).await.unwrap().input, "007");
        let look = check(&state, id).await.unwrap();
        save(&state, id, look.seen, Old::Beside).await.unwrap().expect("saved");
        assert_eq!(std::fs::read(&f).unwrap(), b"p;q;r,b\r\n007,\"x, y\"\r\n");
        office::office_close(id);
    }

    #[test]
    fn undo_redo_and_recovery() {
        let d = Dir::new();
        let st = d.store();
        let mut s = session(&d);
        let none = HashSet::new();
        for n in [1, 2] {
            let (b, w) = edit(s.engine, &s.now, &set("A1", json!(n))).unwrap();
            s.push(Arc::new(b), w);
            s.recover(&st);
        }
        assert!(s.dirty() && s.recovery_ok);
        assert_eq!(st.recovered(&none).len(), 1);
        assert_eq!(st.recovered(&HashSet::from([s.rid.clone()])).len(), 0, "still open: not offered");
        s.step(false);
        assert!(sheet_xml(&s.now).contains("<v>1</v>"));
        // Back to what's on disk: nothing unsaved, nothing to recover.
        s.step(false);
        s.recover(&st);
        assert!(!s.dirty() && s.undo.is_empty() && *s.now == book());
        assert!(st.recovered(&none).is_empty());
        s.step(true);
        s.step(true);
        s.step(true);
        assert!(sheet_xml(&s.now).contains("<v>2</v>") && s.redo.is_empty());
        // Undone, then edited: the same number of steps isn't the same document.
        s.saved_rev = s.rev;
        s.step(false);
        s.push(Arc::new(book()), "x".into());
        assert!(s.dirty() && s.redo.is_empty());
    }

    #[test]
    fn undo_keeps_within_its_memory() {
        let d = Dir::new();
        let mut s = session(&d);
        for _ in 0..UNDO_STEPS + 50 {
            s.push(Arc::new(vec![0]), "x".into());
        }
        assert_eq!(s.undo.len(), UNDO_STEPS);
    }

    fn put(d: &Dir, name: &str, b: &[u8]) -> (Place, String) {
        let at = d.at(name);
        std::fs::write(&at.key, b).unwrap();
        (at, token(b))
    }
    fn ok(_: &str) -> std::io::Result<()> {
        Ok(())
    }

    #[test]
    fn saves_and_keeps_the_old_one() {
        let d = Dir::new();
        let st = d.store();
        let (at, t) = put(&d, "a.xlsx", b"old");
        save_local(&st, &at, "r", b"new", &t, Old::Versions, &ok).unwrap();
        assert_eq!(std::fs::read(&at.key).unwrap(), b"new");
        let v = st.versions();
        assert_eq!((v.len(), std::fs::read(st.version_file(&v[0])).unwrap()), (1, b"old".to_vec()));
        assert_eq!(d.names(), ["a.xlsx"], "nothing left beside it");

        save_local(&st, &at, "r", b"newer", &token(b"new"), Old::Beside, &ok).unwrap();
        let n = d.names();
        assert_eq!(n.len(), 2);
        assert!(n[0].starts_with("a (before ") && n[0].ends_with(").xlsx"), "{n:?}");
        assert_eq!(std::fs::read(d.0.join(&n[0])).unwrap(), b"new");

        save_local(&st, &at, "r", b"newest", &token(b"newer"), Old::Trash, &ok).unwrap();
        assert_eq!(std::fs::read_dir(d.0.join("test-trash")).unwrap().count(), 1);
        assert_eq!(std::fs::read(&at.key).unwrap(), b"newest");
    }

    #[test]
    fn a_changed_file_is_never_saved_over() {
        let d = Dir::new();
        let st = d.store();
        let (at, t) = put(&d, "a.xlsx", b"old");
        std::fs::write(&at.key, b"thx").unwrap(); // Someone else's, the same size.
        assert_eq!(save_local(&st, &at, "r", b"new", &t, Old::Versions, &ok), Err(Fail::Changed));
        assert_eq!(std::fs::read(&at.key).unwrap(), b"thx");
        // Changed while the old one was being kept.
        let key = at.key.clone();
        let sneak = move |p: &str| if p == "kept" { std::fs::write(&key, b"sneaked in") } else { Ok(()) };
        let r = save_local(&st, &at, "r", b"new", &token(b"thx"), Old::Versions, &sneak);
        assert_eq!((r, std::fs::read(&at.key).unwrap()), (Err(Fail::Changed), b"sneaked in".to_vec()));
        // Gone.
        std::fs::remove_file(&at.key).unwrap();
        assert_eq!(save_local(&st, &at, "r", b"new", &t, Old::Versions, &ok), Err(Fail::Changed));
        assert!(d.names().is_empty(), "{:?}", d.names());
    }

    #[test]
    fn a_failed_write_leaves_the_file() {
        let d = Dir::new();
        let st = d.store();
        let (at, t) = put(&d, "a.xlsx", b"old");
        let full = |p: &str| {
            if p == "write" { Err(std::io::ErrorKind::StorageFull.into()) } else { Ok(()) }
        };
        let r = save_local(&st, &at, "r", b"new", &t, Old::Beside, &full);
        assert_eq!(r, Err(Fail::Other("The disk is full".into())));
        assert_eq!((std::fs::read(&at.key).unwrap(), d.names()), (b"old".to_vec(), vec!["a.xlsx".to_string()]));
    }

    /// The process dies in the middle of a save (a child of this test, aborted at each point).
    #[test]
    fn a_crash_while_saving_loses_nothing() {
        for (point, left) in [("write", 0), ("kept", 1)] {
            let d = Dir::new();
            let st = d.store();
            let (at, _) = put(&d, "a.xlsx", b"old");
            let rid = "0123456789abcdef0123456789abcdef";
            let out = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "officeedit::tests::crash_child", "--ignored"])
                .env("NX_CRASH", &d.0)
                .env("NX_CRASH_AT", point)
                .output()
                .unwrap();
            assert!(!out.status.success(), "the child should have died");
            assert_eq!(std::fs::read(&at.key).unwrap(), b"old", "{point}");
            assert_eq!(d.names().len(), 2, "its temporary file is still there");
            assert_eq!(st.versions().len(), left);
            // Next launch: the changes are offered and the leftover is cleared.
            let r = st.recovered(&HashSet::new());
            assert_eq!((r.len(), r[0].id.as_str(), r[0].name.as_str()), (1, rid, "a.xlsx"));
            assert_eq!(d.names(), ["a.xlsx"]);
            let to = write_out(&r[0].place, &r[0].name, "recovered", b"new").unwrap();
            assert!(to.ends_with("a (recovered).xlsx"));
        }
    }
    #[test]
    #[ignore = "a_crash_while_saving_loses_nothing runs it"]
    fn crash_child() {
        let Ok(dir) = std::env::var("NX_CRASH") else { return };
        let point = std::env::var("NX_CRASH_AT").unwrap();
        let d = std::mem::ManuallyDrop::new(Dir(dir.into()));
        let st = d.store();
        let at = d.at("a.xlsx");
        let rid = "0123456789abcdef0123456789abcdef";
        st.put_recovery(rid, &at, "a.xlsx", b"new").unwrap();
        let die = |p: &str| if p == point { std::process::abort() } else { Ok(()) };
        let _ = save_local(&st, &at, rid, b"new", &token(b"old"), Old::Versions, &die);
    }

    /// A disk that's really full: `NOEXPLORER_SMALL_DISK=<a mounted volume of a few MB>`.
    #[test]
    #[ignore = "needs a small disk"]
    fn a_full_disk() {
        let d = Dir::new();
        let vol = PathBuf::from(std::env::var("NOEXPLORER_SMALL_DISK").expect("NOEXPLORER_SMALL_DISK"));
        let at =
            Place { account: LOCAL.into(), container: "f".into(), key: vol.join("a.xlsx").to_string_lossy().into() };
        std::fs::write(&at.key, b"old").unwrap();
        let r = save_local(&d.store(), &at, "r", &vec![7; 90 << 20], &token(b"old"), Old::Versions, &ok);
        assert_eq!(r, Err(Fail::Other("The disk is full".into())));
        assert_eq!(std::fs::read(&at.key).unwrap(), b"old");
        assert!(!temp_beside(Path::new(&at.key), "r").exists());
    }

    #[cfg(unix)]
    #[test]
    fn keeps_permissions_and_links() {
        use std::os::unix::fs::PermissionsExt;
        let d = Dir::new();
        let (at, t) = put(&d, "a.xlsx", b"old");
        std::fs::set_permissions(&at.key, std::fs::Permissions::from_mode(0o640)).unwrap();
        let link = d.at("link.xlsx");
        std::os::unix::fs::symlink(&at.key, &link.key).unwrap();
        save_local(&d.store(), &link, "r", b"new", &t, Old::Versions, &ok).unwrap();
        assert!(std::fs::symlink_metadata(&link.key).unwrap().is_symlink());
        assert_eq!(std::fs::read(&at.key).unwrap(), b"new");
        assert_eq!(std::fs::metadata(&at.key).unwrap().permissions().mode() & 0o777, 0o640);
    }

    #[test]
    fn a_copy_never_replaces() {
        let d = Dir::new();
        let (at, _) = put(&d, "a.xlsx", b"old");
        assert_eq!(save_new_local(Path::new(&at.key), "r", b"new"), Err(TAKEN.into()));
        assert_eq!(std::fs::read(&at.key).unwrap(), b"old");
        assert_eq!(free_beside(Path::new(&at.key), "a.xlsx").file_name().unwrap(), "a (2).xlsx");
        let r = Place { account: "acc".into(), container: "b".into(), key: "x/y/a.xlsx".into() };
        assert_eq!((r.prefix(), r.sibling("b.xlsx").key.as_str()), ("x/y/", "x/y/b.xlsx"));
    }

    #[test]
    fn office_lock_files() {
        let d = Dir::new();
        let (at, _) = put(&d, "Book.xlsx", b"old");
        assert!(!crate::sync::is_open_elsewhere(Path::new(&at.key)));
        put(&d, "~$Book.xlsx", b"");
        assert!(crate::sync::is_open_elsewhere(Path::new(&at.key)));
    }

    #[test]
    fn old_versions_leave() {
        let d = Dir::new();
        let st = d.store();
        st.keep(&d.at("a.xlsx"), "a.xlsx", b"1").unwrap();
        let mut v = st.versions();
        v[0].at -= (KEEP_DAYS + 1) * 86_400_000;
        std::fs::write(st.0.join("versions/index.json"), serde_json::to_vec(&v).unwrap()).unwrap();
        st.keep(&d.at("a.xlsx"), "a.xlsx", b"2").unwrap();
        assert_eq!(st.versions().len(), 1);
        assert!(!st.version_file(&v[0]).exists(), "in the Trash");
        assert!(check_id("../../etc/passwd").is_err());
    }

    /// A whole session on a WebDAV server (`rclone serve webdav <empty dir> --addr 127.0.0.1:8092`):
    /// `NOEXPLORER_TEST_DAV_URL=… _USER=… _PASS=… cargo test office_remote_roundtrip -- --ignored`.
    #[tokio::test]
    #[ignore = "needs a WebDAV server"]
    async fn office_remote_roundtrip() {
        use crate::config::{Profile, ProviderKind, Settings};
        let env = |k: &str| std::env::var(k).unwrap();
        let d = Dir::new();
        let _ = STORE.set(d.store());
        let state = AppState::default();
        let set = Settings {
            profiles: vec![Profile {
                id: "dav".into(),
                kind: ProviderKind::Webdav,
                endpoint: env("NOEXPLORER_TEST_DAV_URL"),
                access_key: env("NOEXPLORER_TEST_DAV_USER"),
                secret_key: env("NOEXPLORER_TEST_DAV_PASS"),
                ..Default::default()
            }],
            ..Default::default()
        };
        state.set_settings(set);
        let r = state.remote(Some("dav")).unwrap();
        let dir = format!("edit-{}/", uuid::Uuid::new_v4().simple());
        let at = Place { account: "dav".into(), container: "Files".into(), key: format!("{dir}Bảng.xlsx") };
        upload(&r, &at, Arc::new(book())).await.unwrap();
        let open = || {
            let (o, m) = office::open_doc(&book(), "Bảng.xlsx", None).unwrap();
            office::keep(o, m).id
        };
        let id = open();
        begin(&state, id, at.clone(), false).await.unwrap();
        let again = begin(&state, open(), at.clone(), false).await;
        assert!(again.is_err(), "one window at a time");
        let c = office_edit_apply(id, set_json("A1", 40)).await.unwrap();
        assert!(c.state.dirty && c.state.recovery);
        let look = check(&state, id).await.unwrap();
        assert_eq!((look.is, look.copy_name.as_str()), ("same", "Bảng (2).xlsx"));
        let s = save(&state, id, look.seen, Old::Versions).await.unwrap().expect("saved");
        assert!(!s.dirty);
        assert!(sheet_xml(&read_remote(&r, &at).await.unwrap()).contains("<v>43</v>"));
        let v = office_versions(at.account.clone(), at.container.clone(), at.key.clone()).unwrap();
        assert_eq!(std::fs::read(store().unwrap().version_file(&v[0])).unwrap(), book());

        // Someone else saves it: ours must ask, and the token of before must not work.
        office_edit_apply(id, set_json("A1", 50)).await.unwrap();
        let before = check(&state, id).await.unwrap();
        assert_eq!(before.is, "same");
        upload(&r, &at, Arc::new([book(), vec![0; 3]].concat())).await.unwrap();
        assert!(save(&state, id, before.seen, Old::Versions).await.unwrap().is_none());
        assert_eq!(check(&state, id).await.unwrap().is, "changed");
        assert_eq!(read_remote(&r, &at).await.unwrap().len(), book().len() + 3);

        // A copy instead: the session goes on with it, the original stays theirs.
        assert_eq!(save_copy(&state, id, "Bảng.xlsx".into(), false).await.unwrap_err(), TAKEN);
        let s = save_copy(&state, id, "Bảng (2)".into(), false).await.unwrap();
        assert_eq!((s.name.as_str(), s.dirty), ("Bảng (2).xlsx", false));
        office_edit_apply(id, set_json("A1", 60)).await.unwrap();
        let look = check(&state, id).await.unwrap();
        save(&state, id, look.seen, Old::Beside).await.unwrap().expect("saved");
        let names = stat_remote(&r, &at).await.unwrap().names;
        assert_eq!(names.len(), 3, "{names:?}");
        assert!(names.iter().any(|n| n.starts_with("Bảng (2) (before ")));
        assert!(store().unwrap().recovered(&HashSet::new()).is_empty());
        office::office_close(id);
        assert!(!editing(id));
        r.delete("Files", vec![dir], None).await.unwrap();
    }
    fn set_json(cell: &str, n: i64) -> Value {
        set(cell, json!(n))
    }

    /// amba's own samples, edited, saved and opened again: `NOEXPLORER_OFFICE_FIXTURES=<folder>`;
    /// the results stay in `NOEXPLORER_OFFICE_OUT` for a look in Office.
    #[test]
    #[ignore = "needs sample files"]
    fn edits_real_files() {
        let from = PathBuf::from(std::env::var("NOEXPLORER_OFFICE_FIXTURES").expect("NOEXPLORER_OFFICE_FIXTURES"));
        let out = std::env::var("NOEXPLORER_OFFICE_OUT").map(PathBuf::from).ok();
        for f in std::fs::read_dir(from).unwrap().flatten().map(|e| e.path()) {
            let name = f.file_name().unwrap().to_string_lossy().into_owned();
            let bytes = std::fs::read(&f).unwrap_or_default();
            let Ok(s) = start(&name, bytes, false) else { continue };
            let ops = match s.engine {
                Engine::Docx => json!([{ "op": "insert_paragraphs", "at": "end", "paragraphs": ["Edited"] }]),
                Engine::Pptx => json!([{ "op": "set_notes", "slide": 1, "text": "Edited" }]),
                _ => {
                    let mut doc = amba::preview::Document::open(&s.bytes, Some(&name), &Default::default()).unwrap();
                    let l: Value = serde_json::from_str(&doc.sheet_layout_json(0).unwrap()).unwrap();
                    json!([{ "op": "set_cells", "sheet": l["sheetNames"][0], "cells": [{ "ref": "B3", "value": 1234 }] }])
                }
            };
            let t0 = std::time::Instant::now();
            match edit(s.engine, &s.bytes, &ops) {
                Ok((b, what)) => {
                    println!("{name}: {what} in {:?}", t0.elapsed());
                    amba::preview::Document::open(&b, Some(&name), &Default::default()).unwrap();
                    if let Some(o) = &out {
                        std::fs::write(o.join(&name), b).unwrap();
                    }
                }
                Err(e) => println!("{name}: NOT EDITED: {e}"),
            }
        }
    }
}
