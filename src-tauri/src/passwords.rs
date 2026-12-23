//! Passwords of archives (.zip, .7z, .rar; ADR-086, ADR-087): asked for while the work waits, so a remote
//! archive isn't downloaded twice.
//!
//! `ask` sends `"archive-password"` to the window that started the work and `archive_password` brings the
//! answer back. A password lives as long as the work: it isn't kept, logged or written.

use std::collections::HashMap;
use std::io;
use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::{LazyLock, Mutex, mpsc};
use std::time::Duration;

use serde::Serialize;
use tauri::{Emitter, EventTarget, Manager, WebviewWindow};

use crate::jobs::Job;

/// What the question says about the last answer.
#[derive(Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Try {
    First,
    Wrong,
    /// Wrong, or the archive is damaged: the format can't tell.
    Doubt,
}

/// Gets a password. None when the user gives up.
pub type Ask<'a> = dyn Fn(Try) -> Option<String> + 'a;

/// How one try ended when it didn't work.
pub enum Fail {
    Locked,
    Wrong,
    Doubt,
    Other(io::Error),
}

impl From<io::Error> for Fail {
    fn from(e: io::Error) -> Self {
        Fail::Other(e)
    }
}

/// Runs `f` without a password, then with the ones `ask` gives, until none is missing or wrong.
pub fn unlock<T>(ask: &Ask, f: impl Fn(Option<&str>) -> Result<T, Fail>) -> io::Result<T> {
    let mut password: Option<String> = None;
    loop {
        let say = match f(password.as_deref()) {
            Ok(v) => return Ok(v),
            Err(Fail::Other(e)) => return Err(e),
            Err(Fail::Locked) => Try::First,
            Err(Fail::Wrong) => Try::Wrong,
            Err(Fail::Doubt) => Try::Doubt,
        };
        password = Some(ask(say).ok_or_else(cancelled)?);
    }
}

pub fn cancelled() -> io::Error {
    io::Error::new(io::ErrorKind::Interrupted, crate::viewer::CANCELLED)
}

/// Empties the temporary folder an extraction writes to: some passwords only turn out wrong by what
/// comes out.
pub fn fresh(dest: &Path) -> io::Result<()> {
    std::fs::remove_dir_all(dest)?;
    std::fs::create_dir(dest)
}

static ASKED: LazyLock<Mutex<HashMap<String, mpsc::Sender<Option<String>>>>> = LazyLock::new(Default::default);

#[derive(Serialize, Clone)]
struct Question<'a> {
    id: &'a str,
    name: &'a str,
    last: Try,
}

/// The window's answer to `"archive-password"` (null: given up).
#[tauri::command]
pub fn archive_password(id: String, password: Option<String>) {
    if let Some(tx) = ASKED.lock().unwrap().remove(&id) {
        let _ = tx.send(password);
    }
}

/// Asks in `window` and waits for the answer (blocking), or until the window or the work is gone.
pub fn ask(window: &WebviewWindow, id: &str, name: &str, last: Try, stopped: &dyn Fn() -> bool) -> Option<String> {
    let (tx, rx) = mpsc::channel();
    ASKED.lock().unwrap().insert(id.to_owned(), tx);
    let to = EventTarget::webview_window(window.label());
    let mut answer = None;
    if window.emit_to(to, "archive-password", Question { id, name, last }).is_ok() {
        loop {
            match rx.recv_timeout(Duration::from_millis(500)) {
                Ok(a) => {
                    answer = a;
                    break;
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    if stopped() || window.get_webview_window(window.label()).is_none() {
                        break;
                    }
                }
            }
        }
    }
    ASKED.lock().unwrap().remove(id);
    answer
}

/// `ask` for an extraction: giving up cancels its job.
pub fn asker<'a>(window: &'a WebviewWindow, job: &'a Job) -> impl Fn(Try) -> Option<String> + 'a {
    move |last| {
        let answer = ask(window, &job.id, &job.label, last, &|| job.cancelled());
        if answer.is_none() {
            job.cancel_flag().store(true, Ordering::Relaxed);
        }
        answer
    }
}
