//! Performance log for development: timings of server requests (per provider), thumbnails,
//! previews and, through `perf_push`, the frontend's own measurements (`src/perf.ts`), appended as
//! JSON lines to `<OS log folder>/perf.jsonl`. On in debug builds; a release build writes it only
//! when started with `NOEXPLORER_PERF=1` (to measure the optimized app), otherwise every call
//! returns at once and nothing is written.
//!
//! Lines carry no paths, names or keys: what was done, on which kind of provider, how long, how
//! many items or bytes. Accounts appear as their provider kind (`s3:aws`, `nextcloud`…).

use std::io::Write;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};
use tauri::{AppHandle, Manager, State};

use crate::config::{Profile, ProviderKind};
use crate::state::AppState;

static FILE: OnceLock<Mutex<std::fs::File>> = OnceLock::new();
/// Provider kind per account id, filled as accounts are used.
static KINDS: Mutex<Vec<(String, String)>> = Mutex::new(vec![]);

/// Logging is on: debug builds, or a release started with `NOEXPLORER_PERF=1`.
pub fn on() -> bool {
    static V: OnceLock<bool> = OnceLock::new();
    *V.get_or_init(|| cfg!(debug_assertions) || std::env::var("NOEXPLORER_PERF").is_ok_and(|v| v == "1"))
}

/// Tells the page whether to measure (`src/perf.ts`): a release build's page can't see the variable.
#[tauri::command]
pub fn perf_on() -> bool {
    on()
}

pub fn init(app: &AppHandle) {
    if !on() {
        return;
    }
    let Ok(dir) = app.path().app_log_dir() else { return };
    let _ = std::fs::create_dir_all(&dir);
    let path: PathBuf = dir.join("perf.jsonl");
    if let Ok(f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = FILE.set(Mutex::new(f));
        write(json!({ "ev": "start", "pid": std::process::id() }));
    }
}

fn now_ms() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis())
}

fn write(mut v: Value) {
    let Some(f) = FILE.get() else { return };
    if let Value::Object(m) = &mut v {
        m.entry("t").or_insert(json!(now_ms()));
    }
    let mut line = v.to_string();
    line.push('\n');
    let _ = f.lock().unwrap().write_all(line.as_bytes());
}

/// `s3:aws`, `s3:r2`, `s3:minio-ish` (a self-hosted endpoint), `nextcloud`, `onedrive`…
pub fn kind_of(p: &Profile) -> String {
    let k = serde_json::to_value(p.kind).ok().and_then(|v| v.as_str().map(str::to_owned)).unwrap_or_default();
    if p.kind != ProviderKind::S3 {
        return k;
    }
    let e = p.endpoint.to_ascii_lowercase();
    let flavor = [
        ("amazonaws", "aws"),
        ("r2.cloudflarestorage", "r2"),
        ("backblazeb2", "b2"),
        ("wasabisys", "wasabi"),
        ("digitaloceanspaces", "do"),
        ("oraclecloud", "oracle"),
        ("googleapis", "gcs"),
    ]
    .iter()
    .find(|(m, _)| e.contains(m))
    .map_or(if e.is_empty() { "aws" } else { "self-hosted" }, |(_, f)| f);
    format!("s3:{flavor}")
}

/// Remembers an account's provider kind (called when its `Remote` is made).
pub fn note_account(id: &str, p: &Profile) {
    if !on() {
        return;
    }
    let mut k = KINDS.lock().unwrap();
    if !k.iter().any(|(a, _)| a == id) {
        k.push((id.to_owned(), kind_of(p)));
    }
}

pub fn kind_for(account: &str) -> String {
    if account.starts_with("iphone:") {
        return "iphone".into();
    }
    if account == crate::proxy::LOCAL || account.is_empty() {
        return "local".into();
    }
    KINDS.lock().unwrap().iter().find(|(a, _)| a == account).map_or_else(|| "?".into(), |(_, k)| k.clone())
}

/// One timed operation: `ev` (what), `account` (made a provider kind), `since` (its start), and
/// numbers about it (`n` items, `bytes`, `ok`…).
pub fn span(ev: &str, account: &str, since: Instant, extra: Value) {
    if !on() {
        return;
    }
    let mut v =
        json!({ "ev": ev, "src": "rust", "kind": kind_for(account), "ms": since.elapsed().as_secs_f64() * 1000.0 });
    if let (Value::Object(m), Value::Object(x)) = (&mut v, extra) {
        m.extend(x);
    }
    write(v);
}

/// The frontend's measurements (`src/perf.ts`), a batch at a time. Account ids become kinds here.
#[tauri::command]
pub fn perf_push(_state: State<'_, AppState>, lines: Vec<Value>) {
    if !on() {
        return;
    }
    for mut v in lines {
        if let Value::Object(m) = &mut v {
            if let Some(a) = m.remove("account").and_then(|a| a.as_str().map(str::to_owned)) {
                m.insert("kind".into(), json!(kind_for(&a)));
            }
            m.insert("src".into(), json!("ui"));
        }
        write(v);
    }
}
