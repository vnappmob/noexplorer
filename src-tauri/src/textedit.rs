//! Editing text files (design X12, ADR-088). The page has the text (textview.ts, CodeMirror); this
//! module reads the file whole, writes it back in its own encoding, and keeps a draft of what isn't
//! saved. Saving over the file is officeedit.rs's checked save: the old one is kept first, and a
//! file that changed since the user was asked is refused.
//!
//! A file can be edited only when reading it and writing it back gives the same bytes: whatever the
//! user doesn't touch stays as it was, line endings (the page's, textends.ts) included.

use std::collections::HashSet;
use std::sync::{Arc, LazyLock, Mutex};

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::officeedit::{self as safe, Old, Place, SaveCheck};
use crate::state::AppState;
use crate::viewer;

/// Larger files can only be read (mirrored in textview.ts).
const EDIT_MAX: u64 = 5 * 1024 * 1024;

/// Drafts of texts open now: not offered as unsaved changes at launch.
static LIVE: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);
pub(crate) fn live() -> Vec<String> {
    LIVE.lock().unwrap().iter().cloned().collect()
}

/// How a file's letters are written. Mirrors `Coding` in textsave.ts.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Coding {
    encoding: String,
    /// UTF-8 with a mark at its start (UTF-16 always has one).
    bom: bool,
}

/// Mirrors `Opened` in textsave.ts.
#[derive(Serialize)]
pub struct Opened {
    /// As it is in the file, line endings included.
    text: String,
    #[serde(flatten)]
    coding: Coding,
    /// The file as it was read, for the check before a save.
    token: String,
    /// The draft's id.
    rid: String,
}

fn read(bytes: &[u8]) -> Result<(String, Coding), String> {
    let (text, _, encoding) = viewer::decode(bytes, true, true, None);
    let coding =
        Coding { encoding: encoding.into(), bom: encoding == "UTF-8" && bytes.starts_with(&[0xEF, 0xBB, 0xBF]) };
    if text.contains('\0') {
        return Err("This isn't a text file, so it can only be looked at".into());
    }
    if write(&text, &coding).as_deref() != Ok(bytes) {
        return Err("Some of this file isn't readable text. Saving would damage it, so it can only be read".into());
    }
    Ok((text, coding))
}

/// `text` in the file's encoding, or the letters that encoding doesn't have.
fn write(text: &str, c: &Coding) -> Result<Vec<u8>, Vec<char>> {
    match c.encoding.as_str() {
        "UTF-16 LE" => Ok([0xFF, 0xFE].into_iter().chain(text.encode_utf16().flat_map(u16::to_le_bytes)).collect()),
        "UTF-16 BE" => Ok([0xFE, 0xFF].into_iter().chain(text.encode_utf16().flat_map(u16::to_be_bytes)).collect()),
        "Windows-1252" => {
            let mut out = Vec::with_capacity(text.len());
            let mut bad: Vec<char> = vec![];
            for ch in text.chars() {
                let high = viewer::HIGH.iter().position(|h| *h == ch);
                match (high, u8::try_from(ch)) {
                    (Some(i), _) => out.push(0x80 + i as u8),
                    (_, Ok(b)) if !(0x80..0xA0).contains(&b) => out.push(b),
                    _ if !bad.contains(&ch) => bad.push(ch),
                    _ => {}
                }
            }
            if bad.is_empty() { Ok(out) } else { Err(bad) }
        }
        _ if c.bom => Ok([&[0xEF, 0xBB, 0xBF], text.as_bytes()].concat()),
        _ => Ok(text.as_bytes().to_vec()),
    }
}

fn place(account: String, container: String, key: String) -> Place {
    Place { account, container, key }
}

/// Reads all of a text file to edit it. Err says why it can only be read.
#[tauri::command]
pub async fn text_edit_open(
    state: State<'_, AppState>,
    account: String,
    container: String,
    key: String,
) -> Result<Opened, String> {
    open(&state, place(account, container, key)).await
}

async fn open(state: &AppState, at: Place) -> Result<Opened, String> {
    const BIG: &str = "Files over 5 MB can only be read here";
    let (bytes, token) = if at.local() {
        let (bytes, total) = crate::proxy::read_local(&at.key, 0, None, EDIT_MAX).await?;
        if total.is_some_and(|t| t > bytes.len() as u64) {
            return Err(BIG.into());
        }
        let t = safe::token(&bytes);
        (bytes, t)
    } else {
        let r = state.remote(Some(&at.account))?;
        if matches!(&*r, crate::provider::Remote::IPhone(_)) {
            return Err("Files on an iPhone or iPad can only be read here".into());
        }
        let before = safe::stat_remote(&r, &at).await?;
        let token = before.token.ok_or("The file isn't there any more")?;
        if before.size > EDIT_MAX {
            return Err(BIG.into());
        }
        // Some servers refuse a range of an empty file.
        let bytes = if before.size == 0 { vec![] } else { safe::read_remote(&r, &at).await? };
        // Written while it was read: the token must be of what was read.
        if safe::stat_remote(&r, &at).await?.token.as_deref() != Some(&token) {
            return Err("The file changed while it was being read: try again".into());
        }
        (bytes, token)
    };
    let (text, coding) = read(&bytes)?;
    let rid = uuid::Uuid::new_v4().simple().to_string();
    LIVE.lock().unwrap().insert(rid.clone());
    Ok(Opened { text, coding, token, rid })
}

#[tauri::command]
pub async fn text_edit_check(
    state: State<'_, AppState>,
    account: String,
    container: String,
    key: String,
    token: String,
) -> Result<SaveCheck, String> {
    let at = place(account, container, key);
    let name = crate::util::file_name(&at.key);
    safe::look(&state, at, name, Some(token)).await
}

/// Mirrors `Written` in textsave.ts.
#[derive(Serialize, Debug, PartialEq)]
#[serde(tag = "is", rename_all = "lowercase")]
pub enum Written {
    Saved {
        account: String,
        container: String,
        key: String,
        name: String,
        token: String,
        size: u64,
    },
    /// The file isn't the one the user was asked about any more: ask again.
    Changed,
    /// The file's encoding has no such letters. Nothing was written.
    Letters {
        letters: Vec<char>,
    },
}

fn saved(at: Place, token: String, size: usize) -> Written {
    let name = crate::util::file_name(&at.key);
    Written::Saved { account: at.account, container: at.container, key: at.key, name, token, size: size as u64 }
}

/// Mirrors `Draft` in textsave.ts: a file being edited, as it is in the page now.
#[derive(Deserialize)]
pub struct Draft {
    account: String,
    container: String,
    key: String,
    rid: String,
    text: String,
    #[serde(flatten)]
    coding: Coding,
}

#[tauri::command]
pub async fn text_edit_save(
    state: State<'_, AppState>,
    draft: Draft,
    seen: String,
    old: Old,
) -> Result<Written, String> {
    save(&state, draft, seen, old).await
}

async fn save(state: &AppState, d: Draft, seen: String, old: Old) -> Result<Written, String> {
    safe::check_id(&d.rid)?;
    let bytes = match write(&d.text, &d.coding) {
        Ok(b) => Arc::new(b),
        Err(letters) => return Ok(Written::Letters { letters }),
    };
    let size = bytes.len();
    let at = place(d.account, d.container, d.key);
    let done = safe::write_over(state, &at, d.rid.clone(), bytes, None, seen, old).await?;
    Ok(match done {
        Some(base) => {
            safe::store()?.drop_recovery(&d.rid);
            saved(at, base.token, size)
        }
        None => Written::Changed,
    })
}

/// Saves as a new file, beside this one or in Downloads; a taken name is refused.
#[tauri::command]
pub async fn text_edit_copy(
    window: tauri::Window,
    state: State<'_, AppState>,
    draft: Draft,
    name: String,
    downloads: bool,
) -> Result<Written, String> {
    let done = copy(&state, draft, name, downloads).await?;
    if let Written::Saved { account, container, key, .. } = &done {
        crate::windows::doc_moved(window.label(), account, container, key);
    }
    Ok(done)
}

async fn copy(state: &AppState, d: Draft, name: String, downloads: bool) -> Result<Written, String> {
    safe::check_id(&d.rid)?;
    let name = crate::fileops::check_name(&name)?.to_string();
    let bytes = match write(&d.text, &d.coding) {
        Ok(b) => Arc::new(b),
        Err(letters) => return Ok(Written::Letters { letters }),
    };
    let size = bytes.len();
    let at = place(d.account, d.container, d.key);
    let (to, base) = safe::write_copy(state, &at, &name, downloads, d.rid.clone(), bytes).await?;
    safe::store()?.drop_recovery(&d.rid);
    Ok(saved(to, base.token, size))
}

/// Keeps what isn't saved in our own folder, in case NoExplorer closes.
#[tauri::command]
pub async fn text_edit_draft(draft: Draft) -> Result<(), String> {
    safe::check_id(&draft.rid)?;
    if !LIVE.lock().unwrap().contains(&draft.rid) {
        return Ok(()); // Closed meanwhile.
    }
    tokio::task::spawn_blocking(move || {
        // Letters the encoding doesn't have: the draft is UTF-8 rather than not there.
        let bytes = write(&draft.text, &draft.coding).unwrap_or_else(|_| draft.text.clone().into_bytes());
        let at = place(draft.account, draft.container, draft.key);
        safe::store()?.put_recovery(&draft.rid, &at, &crate::util::file_name(&at.key), &bytes)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Editing is over, or there's nothing unsaved any more (`open`): the draft goes.
#[tauri::command]
pub fn text_edit_end(rid: String, open: bool) -> Result<(), String> {
    let rid = safe::check_id(&rid)?;
    if !open {
        LIVE.lock().unwrap().remove(rid);
    }
    safe::store()?.drop_recovery(rid);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn there_and_back(bytes: &[u8]) -> (String, Coding) {
        let (t, c) = read(bytes).unwrap();
        assert_eq!(write(&t, &c).unwrap(), bytes);
        (t, c)
    }

    #[test]
    fn every_byte_comes_back() {
        assert_eq!(there_and_back("a\r\nb\nviệt 🙂\r".as_bytes()).1, Coding { encoding: "UTF-8".into(), bom: false });
        assert!(there_and_back(b"\xEF\xBB\xBFhi\n").1.bom);
        assert_eq!(there_and_back(b"").0, "");
        for (mark, enc) in [([0xFF, 0xFE], "UTF-16 LE"), ([0xFE, 0xFF], "UTF-16 BE")] {
            let mut b = mark.to_vec();
            for u in "việt 🙂\r\n".encode_utf16() {
                b.extend(if enc == "UTF-16 LE" { u.to_le_bytes() } else { u.to_be_bytes() });
            }
            assert_eq!(there_and_back(&b).1.encoding, enc);
        }
        // Every byte Windows-1252 can have, those it leaves undefined too.
        let all: Vec<u8> = (1..=255).collect();
        assert_eq!(there_and_back(&all).1.encoding, "Windows-1252");
    }

    #[test]
    fn what_would_be_damaged_is_only_read() {
        assert!(read(b"PK\x03\x04\0\0").unwrap_err().contains("isn't a text file"));
        // Half a character at the end of UTF-16, and a lone surrogate.
        assert!(read(&[0xFF, 0xFE, b'a', 0, b'b']).is_err());
        assert!(read(&[0xFF, 0xFE, 0x00, 0xD8, b'a', 0]).is_err());
    }

    #[tokio::test]
    async fn saved_checked_and_kept() {
        let store = safe::test_store();
        let dir = std::env::temp_dir().join(format!("nx-textedit-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("backup.yaml");
        std::fs::write(&path, b"name: caf\xE9\r\n").unwrap();
        let at = || Place { account: safe::LOCAL.into(), container: "f".into(), key: path.to_string_lossy().into() };
        let state = AppState::default();
        let o = open(&state, at()).await.unwrap();
        assert_eq!((o.text.as_str(), o.coding.encoding.as_str()), ("name: café\r\n", "Windows-1252"));
        let draft = |text: &str, coding: &Coding| {
            let Place { account, container, key } = at();
            Draft { account, container, key, rid: o.rid.clone(), text: text.into(), coding: coding.clone() }
        };
        // A draft is kept while it's open, and offered only once nobody edits it.
        let listed = |rid: &str| store.recovered(&HashSet::new()).iter().any(|r| r.id == rid);
        text_edit_draft(draft("name: tea\r\n", &o.coding)).await.unwrap();
        assert!(listed(&o.rid) && live().contains(&o.rid));

        let look = safe::look(&state, at(), "backup.yaml".into(), Some(o.token.clone())).await.unwrap();
        // Letters it can't hold: nothing is written.
        let r = save(&state, draft("name: ế", &o.coding), look.seen.clone(), Old::Versions).await.unwrap();
        assert_eq!(r, Written::Letters { letters: vec!['ế'] });
        assert_eq!(std::fs::read(&path).unwrap(), b"name: caf\xE9\r\n");
        let r = save(&state, draft("name: th\u{e9}\r\n", &o.coding), look.seen.clone(), Old::Versions).await.unwrap();
        assert!(matches!(&r, Written::Saved { size: 11, .. }), "{r:?}");
        assert_eq!(std::fs::read(&path).unwrap(), b"name: th\xE9\r\n");
        assert!(!listed(&o.rid));
        // Another app wrote it since the user was asked.
        std::fs::write(&path, b"other").unwrap();
        let r = save(&state, draft("mine", &o.coding), look.seen, Old::Versions).await.unwrap();
        assert_eq!(r, Written::Changed);
        assert_eq!(std::fs::read(&path).unwrap(), b"other");
        // A copy never takes a name that's there, and .env keeps its name.
        assert!(copy(&state, draft("x", &o.coding), "backup.yaml".into(), false).await.is_err());
        let r = copy(&state, draft("x", &o.coding), ".env".into(), false).await.unwrap();
        assert!(matches!(&r, Written::Saved { name, .. } if name == ".env"), "{r:?}");
        text_edit_end(o.rid.clone(), false).unwrap();
        assert!(!live().contains(&o.rid));
        // Closed: a draft that comes late isn't kept.
        text_edit_draft(draft("late", &o.coding)).await.unwrap();
        assert!(!listed(&o.rid));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn letters_an_encoding_lacks() {
        let c = Coding { encoding: "Windows-1252".into(), bom: false };
        assert_eq!(write("café – “x”", &c).unwrap(), b"caf\xE9 \x96 \x93x\x94");
        assert_eq!(write("tiếng Việt ế", &c).unwrap_err(), ['ế', 'ệ']);
    }
}
