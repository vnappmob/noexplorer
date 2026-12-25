//! What the viewer reads (design X5, X7, ADR-082): text a part at a time with its encoding, the list
//! inside an archive, and whole remote files fetched in pieces with progress and Cancel.
//!
//! Progress goes out as `"viewer-load"` events carrying the caller's own token, ten a second at most;
//! `viewer_cancel` stops a load. Nothing here writes a user's file: an archive on a server is
//! downloaded to the temp folder, read, and removed again.

use std::collections::HashMap;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use futures::StreamExt;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::provider::Remote;
use crate::state::AppState;

/* ---------- whole remote files, with progress ---------- */

const PIECE: u64 = 4 * 1024 * 1024;
const IN_FLIGHT: usize = 3;
pub(crate) const CANCELLED: &str = "Cancelled";

static LOADS: LazyLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = LazyLock::new(Default::default);

/// Stops the load `token` (the card's Cancel, or another file chosen meanwhile).
#[tauri::command]
pub fn viewer_cancel(token: String) {
    if let Some(c) = LOADS.lock().unwrap().get(&token) {
        c.store(true, Ordering::Relaxed);
    }
}

#[derive(Serialize, Clone)]
struct Progress<'a> {
    token: &'a str,
    done: u64,
    total: u64,
}

/// Reads all of a remote file into `sink`, in order. Err when it's over `cap` (`too_big` says how).
pub(crate) async fn load(
    app: &AppHandle,
    remote: &Remote,
    container: &str,
    key: &str,
    cap: u64,
    token: Option<&str>,
    mut sink: impl FnMut(&[u8]) -> io::Result<()>,
) -> Result<(), String> {
    let stop = Arc::new(AtomicBool::new(false));
    if let Some(t) = token {
        LOADS.lock().unwrap().insert(t.to_owned(), stop.clone());
    }
    let r = async {
        let (first, total) = remote.read_range(container, key, 0, Some(PIECE - 1), PIECE).await?;
        let Some(total) = total else {
            // No size from this server: all of it at once.
            let (all, _) = remote.read_range(container, key, 0, None, cap + 1).await?;
            if all.len() as u64 > cap {
                return Err(too_big(all.len() as u64, cap));
            }
            return sink(&all).map_err(|e| e.to_string());
        };
        if total > cap {
            return Err(too_big(total, cap));
        }
        let mut done = first.len() as u64;
        sink(&first).map_err(|e| e.to_string())?;
        let mut last = Instant::now();
        let say = |done: u64| {
            if let Some(token) = token {
                let _ = app.emit("viewer-load", Progress { token, done, total });
            }
        };
        if done < total {
            say(done);
        }
        let starts: Vec<u64> = (0..).map(|i| done + i * PIECE).take_while(|s| *s < total).collect();
        let mut rest = futures::stream::iter(starts.into_iter().map(|s| async move {
            let end = (s + PIECE).min(total) - 1;
            let (b, _) = remote.read_range(container, key, s, Some(end), PIECE).await?;
            if b.len() as u64 == end - s + 1 { Ok(b) } else { Err("The server sent less than it should".to_owned()) }
        }))
        .buffered(IN_FLIGHT);
        while let Some(b) = rest.next().await {
            if stop.load(Ordering::Relaxed) {
                return Err(CANCELLED.into());
            }
            let b = b?;
            sink(&b).map_err(|e| e.to_string())?;
            done += b.len() as u64;
            if last.elapsed() > Duration::from_millis(100) {
                last = Instant::now();
                say(done);
            }
        }
        Ok(())
    }
    .await;
    if let Some(t) = token {
        LOADS.lock().unwrap().remove(t);
    }
    if stop.load(Ordering::Relaxed) { Err(CANCELLED.into()) } else { r }
}

/// The card's words for a file over a limit.
pub(crate) fn too_big(size: u64, cap: u64) -> String {
    let mb = |n: u64| n.div_ceil(1024 * 1024);
    format!("Too big to preview: this file is {} MB. The limit is {} MB.", mb(size), mb(cap))
}

/* ---------- text ---------- */

#[derive(Serialize, Debug, PartialEq)]
pub struct TextPart {
    text: String,
    /// Where the next part starts.
    next: u64,
    total: u64,
    encoding: &'static str,
}

/// Part of a text file from `start`, cut at a whole character. `encoding`: what the first part said.
#[tauri::command]
pub async fn text_part(
    app: AppHandle,
    account: String,
    container: String,
    key: String,
    start: u64,
    max: u64,
    encoding: Option<String>,
) -> Result<TextPart, String> {
    let max = max.clamp(16, 8 * 1024 * 1024);
    let (bytes, total) = if account == crate::proxy::LOCAL {
        crate::proxy::read_local(&key, start, None, max).await?
    } else {
        let remote = app.state::<AppState>().remote(Some(&account))?;
        // Some servers refuse a range past an empty file's end: ask for its head instead.
        match remote.read_range(&container, &key, start, Some(start + max - 1), max).await {
            Err(_) if start == 0 => (remote.read_head(&container, &key, max).await?.to_vec(), None),
            r => r?,
        }
    };
    let total = total.unwrap_or(start + bytes.len() as u64);
    let end = start + bytes.len() as u64 >= total;
    let (text, used, encoding) = decode(&bytes, start == 0, end, encoding.as_deref());
    Ok(TextPart { text, next: start + used as u64, total, encoding })
}

/// `bytes` as text: UTF-16 by its mark, UTF-8 when it is, else Windows' Western one. Returns how many
/// bytes were used: a character cut by the part's end waits for the next one.
pub(crate) fn decode(bytes: &[u8], first: bool, end: bool, known: Option<&str>) -> (String, usize, &'static str) {
    let utf16 = |le: bool, skip: usize| {
        let b = &bytes[skip.min(bytes.len())..];
        let units: Vec<u16> = b
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| if le { u16::from_le_bytes(*c) } else { u16::from_be_bytes(*c) })
            .collect();
        // Half of a pair at the end belongs to the next part.
        let cut = units.last().is_some_and(|u| (0xD800..0xDC00).contains(u)) && !end;
        let n = units.len() - usize::from(cut);
        let used = if end { bytes.len() } else { skip + n * 2 };
        (String::from_utf16_lossy(&units[..n]), used, if le { "UTF-16 LE" } else { "UTF-16 BE" })
    };
    match known {
        Some("UTF-16 LE") => return utf16(true, 0),
        Some("UTF-16 BE") => return utf16(false, 0),
        Some("Windows-1252") => return (western(bytes), bytes.len(), "Windows-1252"),
        _ => {}
    }
    if first && bytes.starts_with(&[0xFF, 0xFE]) {
        return utf16(true, 2);
    }
    if first && bytes.starts_with(&[0xFE, 0xFF]) {
        return utf16(false, 2);
    }
    let skip = if first && bytes.starts_with(&[0xEF, 0xBB, 0xBF]) { 3 } else { 0 };
    let b = &bytes[skip..];
    match std::str::from_utf8(b) {
        Ok(s) => (s.to_owned(), bytes.len(), "UTF-8"),
        Err(e) if e.error_len().is_none() && !end => {
            let n = e.valid_up_to();
            (String::from_utf8_lossy(&b[..n]).into_owned(), skip + n, "UTF-8")
        }
        // Known as UTF-8 from the first part: a bad byte later on is only that.
        Err(_) if known.is_some() => {
            let tail = if end { 0 } else { cut_tail(b) };
            (String::from_utf8_lossy(&b[..b.len() - tail]).into_owned(), bytes.len() - tail, "UTF-8")
        }
        Err(_) => (western(bytes), bytes.len(), "Windows-1252"),
    }
}

/// How many bytes at the end begin a UTF-8 character that isn't all there.
fn cut_tail(b: &[u8]) -> usize {
    for back in 1..=3.min(b.len()) {
        let c = b[b.len() - back];
        if c & 0xC0 != 0x80 {
            let len = if c >= 0xF0 {
                4
            } else if c >= 0xE0 {
                3
            } else if c >= 0xC0 {
                2
            } else {
                1
            };
            return if len > back { back } else { 0 };
        }
    }
    0
}

/// What Windows-1252 has at 0x80–0x9F.
pub(crate) const HIGH: [char; 32] = [
    '€', '\u{81}', '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', '\u{8d}', 'Ž', '\u{8f}', '\u{90}', '‘', '’',
    '“', '”', '•', '–', '—', '˜', '™', 'š', '›', 'œ', '\u{9d}', 'ž', 'Ÿ',
];

pub(crate) fn western(b: &[u8]) -> String {
    b.iter().map(|&c| if (0x80..0xA0).contains(&c) { HIGH[(c - 0x80) as usize] } else { c as char }).collect()
}

/* ---------- archives ---------- */

/// Rows sent to the viewer; the totals count them all.
const ROWS_MAX: usize = 20_000;
/// Reading a big .tar.gz means unpacking all of it: past this, the list says it's partial.
const LIST_DEADLINE: Duration = Duration::from_secs(20);
/// An archive on a server is downloaded to look inside: not more than this.
const REMOTE_MAX: u64 = 2 * 1024 * 1024 * 1024;

#[derive(Serialize, Debug)]
pub struct Row {
    pub name: String,
    pub size: u64,
    pub dir: bool,
    /// Milliseconds, or a zip's own clock time ("2026-12-02T17:41:00").
    pub modified: Option<serde_json::Value>,
}

#[derive(Serialize, Debug, Default)]
pub struct Listing {
    pub rows: Vec<Row>,
    pub files: u64,
    pub bytes: u64,
    pub partial: bool,
    /// Why the list isn't all of it, when it's something to know (a RAR's other parts).
    pub note: Option<String>,
}

impl Listing {
    pub(crate) fn add(&mut self, row: Row) {
        if !row.dir {
            self.files += 1;
            self.bytes = self.bytes.saturating_add(row.size);
        }
        if self.rows.len() < ROWS_MAX {
            self.rows.push(row);
        }
    }
}

/// What's inside an archive, without extracting it.
#[tauri::command]
pub async fn archive_list(
    app: AppHandle,
    window: tauri::WebviewWindow,
    account: String,
    container: String,
    key: String,
    token: Option<String>,
) -> Result<Listing, String> {
    let name = crate::util::file_name(&key);
    let kind = crate::archive::kind_of(&name).ok_or("NoExplorer can't look inside this kind of archive")?;
    let id = token.clone().unwrap_or_default();
    let inside = crate::archive::stem_of(&name);
    let run = move |p: PathBuf| async move {
        let ask = move |last| crate::passwords::ask(&window, &id, &name, last, &|| false);
        tokio::task::spawn_blocking(move || list(&p, &inside, kind, &ask))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())
    };
    if account == crate::proxy::LOCAL {
        return run(PathBuf::from(&key)).await;
    }
    let remote = app.state::<AppState>().remote(Some(&account))?;
    let dir = crate::transfer::temp_root().join(format!("look-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let tmp = dir.join("archive");
    let r = async {
        let mut f = io::BufWriter::new(std::fs::File::create(&tmp).map_err(|e| e.to_string())?);
        load(&app, &remote, &container, &key, REMOTE_MAX, token.as_deref(), |b| f.write_all(b)).await?;
        f.flush().map_err(|e| e.to_string())?;
        drop(f);
        run(tmp.clone()).await
    }
    .await;
    let _ = std::fs::remove_dir_all(&dir);
    r
}

/// `inside`: the name of the one file in a .gz, .xz…, which doesn't say its own.
fn list(path: &Path, inside: &str, kind: &str, ask: &crate::passwords::Ask) -> io::Result<Listing> {
    let mut out = Listing::default();
    let until = Instant::now() + LIST_DEADLINE;
    match kind {
        "zip" => {
            let mut z =
                zip::ZipArchive::new(io::BufReader::new(std::fs::File::open(path)?)).map_err(io::Error::other)?;
            for i in 0..z.len() {
                let f = z.by_index_raw(i).map_err(io::Error::other)?;
                let modified = f.last_modified().map(|t| {
                    format!(
                        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}",
                        t.year(),
                        t.month(),
                        t.day(),
                        t.hour(),
                        t.minute(),
                        t.second()
                    )
                    .into()
                });
                out.add(Row { name: f.name().to_owned(), size: f.size(), dir: f.is_dir(), modified });
            }
        }
        "tar" | "tgz" | "txz" | "tbz" | "tzst" => {
            for e in tar::Archive::new(crate::unpack::reader(kind, std::fs::File::open(path)?)).entries()? {
                let e = e?;
                let h = e.header();
                out.add(Row {
                    name: e.path()?.to_string_lossy().into_owned(),
                    size: e.size(),
                    dir: h.entry_type().is_dir(),
                    modified: h.mtime().ok().filter(|t| *t > 0).map(|t| (t * 1000).into()),
                });
                if Instant::now() > until {
                    out.partial = true;
                    break;
                }
            }
        }
        _ if crate::archive::single(kind) => {
            // Its size is only known by unpacking it.
            let mut from = crate::unpack::reader(kind, std::fs::File::open(path)?);
            let mut buf = vec![0; 256 * 1024];
            let mut size = 0;
            loop {
                match from.read(&mut buf)? {
                    0 => break,
                    n => size += n as u64,
                }
                if Instant::now() > until {
                    out.partial = true;
                    out.note = Some("a very big file".into());
                    break;
                }
            }
            out.add(Row { name: inside.to_owned(), size, dir: false, modified: None });
        }
        "7z" => {
            let r = crate::passwords::unlock(ask, |p| crate::archive::seven_open(std::fs::File::open(path)?, p))?;
            for e in &r.archive().files {
                let at: std::time::SystemTime = e.last_modified_date().into();
                let ms = at.duration_since(std::time::UNIX_EPOCH).ok().map(|d| d.as_millis() as u64);
                out.add(Row {
                    name: e.name().to_owned(),
                    size: e.size(),
                    dir: e.is_directory(),
                    modified: ms.filter(|m| *m > 0).map(Into::into),
                });
            }
        }
        "rar" => return crate::rar::list(path, ask),
        _ => return Err(io::Error::other("NoExplorer can't look inside this kind of archive")),
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_keeps_whole_characters() {
        let s = "Xin chào, thế giới";
        let b = s.as_bytes();
        // Cut anywhere: the parts always join back into the same text.
        for cut in 1..b.len() {
            let (a, used, enc) = decode(&b[..cut], true, false, None);
            assert_eq!(enc, "UTF-8", "cut at {cut}");
            let (rest, _, _) = decode(&b[used..], false, true, Some(enc));
            assert_eq!(format!("{a}{rest}"), s);
        }
        assert_eq!(decode(b"\xEF\xBB\xBFabc", true, true, None), ("abc".into(), 6, "UTF-8"));
        assert_eq!(decode(b"\xFF\xFEa\0b\0", true, true, None), ("ab".into(), 6, "UTF-16 LE"));
        assert_eq!(decode(b"caf\xE9 \x80", true, true, None), ("café €".into(), 6, "Windows-1252"));
        assert_eq!(decode(b"", true, true, None).0, "");
        // A bad byte far into a UTF-8 file doesn't change what the file is.
        assert_eq!(decode(b"a\xFFb", false, true, Some("UTF-8")).0, "a\u{FFFD}b");
    }

    #[test]
    fn lists_archives() {
        let d = std::env::temp_dir().join(format!("nx-look-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(d.join("docs")).unwrap();
        std::fs::write(d.join("docs/a.txt"), b"hello").unwrap();
        let zip = d.join("a.zip");
        let mut z = zip::ZipWriter::new(std::fs::File::create(&zip).unwrap());
        z.add_directory("docs/", zip::write::SimpleFileOptions::default()).unwrap();
        z.start_file("docs/a.txt", zip::write::SimpleFileOptions::default()).unwrap();
        z.write_all(b"hello").unwrap();
        z.finish().unwrap();
        let tar = d.join("a.tar");
        let mut t = tar::Builder::new(std::fs::File::create(&tar).unwrap());
        t.append_dir_all("docs", d.join("docs")).unwrap();
        t.finish().unwrap();
        let seven = d.join("a.7z");
        sevenz_rust2::compress_to_path(d.join("docs"), &seven).unwrap();
        for (p, k) in [(&zip, "zip"), (&tar, "tar"), (&seven, "7z")] {
            let l = list(p, "", k, &|_| None).unwrap();
            assert_eq!((l.files, l.bytes, l.partial), (1, 5, false), "{k}: {l:?}");
            assert!(l.rows.iter().any(|r| r.name.ends_with("a.txt") && !r.dir), "{k}: {l:?}");
        }
        let zst = d.join("a.zst");
        let body = std::fs::read(&tar).unwrap();
        let packed = ruzstd::encoding::compress_to_vec(&body[..], ruzstd::encoding::CompressionLevel::Fastest);
        std::fs::write(&zst, packed).unwrap();
        assert_eq!(list(&zst, "", "tzst", &|_| None).unwrap().bytes, 5);
        let l = list(&zst, "a", "zst", &|_| None).unwrap();
        assert_eq!((l.rows[0].name.as_str(), l.rows[0].size, l.files), ("a", body.len() as u64, 1));
        // A 7z can lock its list too: a wrong password is noticed there.
        sevenz_rust2::compress_to_path_encrypted(d.join("docs"), &seven, "password".into()).unwrap();
        let asked = std::cell::Cell::new(0);
        let ask = |_| {
            asked.set(asked.get() + 1);
            Some(if asked.get() == 1 { "nope" } else { "password" }.to_owned())
        };
        assert_eq!((list(&seven, "", "7z", &ask).unwrap().files, asked.get()), (1, 2));
        std::fs::write(&zip, b"not a zip").unwrap();
        assert!(list(&zip, "", "zip", &|_| None).is_err());
        std::fs::remove_dir_all(&d).unwrap();
    }
}
