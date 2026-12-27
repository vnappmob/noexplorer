//! An HTML file shown as a page (design X15, ADR-095): the files its page may read. The page is put
//! together in the web view (src/htmlpage.ts) and asks for its pictures and styles at
//! `nxr://…/~page/<id>/<path>`, where `id` stands for the folder the file is in. Nothing outside that
//! folder can be named that way: `..` is refused, and so is a link that leads out of it.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};

use serde::Serialize;

#[derive(Clone, PartialEq, Debug)]
struct Folder {
    id: u64,
    account: String,
    container: String,
    /// With its last `/`; "" is the top of a bucket.
    dir: String,
}

/// Windows and slides open at once are far fewer; a page left without a goodbye is forgotten in time.
const KEPT: usize = 64;
static OPEN: LazyLock<Mutex<VecDeque<Folder>>> = LazyLock::new(Default::default);
static NEXT: AtomicU64 = AtomicU64::new(1);

#[derive(Serialize)]
pub struct Opened {
    id: u64,
    /// A page's scripts can be kept away from the web here (framerate.rs `sealed`).
    scripts: bool,
}

#[tauri::command]
pub fn page_open(account: String, container: String, key: String) -> Opened {
    let cut = key.rfind(if cfg!(windows) && account == crate::proxy::LOCAL { ['/', '\\'] } else { ['/', '/'] });
    let dir = cut.map_or("", |i| &key[..=i]).to_owned();
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let mut open = OPEN.lock().unwrap();
    open.push_back(Folder { id, account, container, dir });
    if open.len() > KEPT {
        open.pop_front();
    }
    Opened { id, scripts: crate::framerate::sealed() }
}

#[tauri::command]
pub fn page_close(id: u64) {
    OPEN.lock().unwrap().retain(|f| f.id != id);
}

/// What a page may be made of. Other files beside it (its neighbors in Downloads, say) aren't its business,
/// even when it asks for them by name.
pub fn allowed(mime: &str) -> bool {
    let kind = mime.split(['/', ';']).next().unwrap_or("");
    matches!(kind, "image" | "font" | "audio" | "video")
        || matches!(
            mime,
            "text/css"
                | "text/javascript"
                | "application/javascript"
                | "application/font-woff"
                | "application/vnd.ms-fontobject"
        )
}

/// `<id>/<path>`, decoded, as the file's account, container and key.
pub fn part(id: u64, path: &str) -> Result<(String, String, String), String> {
    let f = OPEN.lock().unwrap().iter().find(|f| f.id == id).cloned().ok_or("This page was closed")?;
    let out = "This file isn't in the page's folder";
    if path.is_empty() || path.split(['/', '\\']).any(|c| c == ".." || c.contains('\0')) {
        return Err(out.into());
    }
    let key = format!("{}{path}", f.dir);
    if f.account != crate::proxy::LOCAL {
        return Ok((f.account, f.container, key));
    }
    // A link may lead anywhere: where it ends counts.
    let real = |p: &str| std::fs::canonicalize(p).map_err(|e| e.to_string());
    let file = real(&key)?;
    if !file.starts_with(real(&f.dir)?) {
        return Err(out.into());
    }
    Ok((f.account, f.container, file.to_string_lossy().into_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stays_in_its_folder() {
        let root = std::env::temp_dir().join(format!("noexplorer-ut-{}", uuid::Uuid::new_v4()));
        let dir = root.join("site");
        std::fs::create_dir_all(dir.join("img")).unwrap();
        std::fs::write(dir.join("page.html"), "x").unwrap();
        std::fs::write(dir.join("img/a b.png"), "x").unwrap();
        std::fs::write(root.join("secret.png"), "x").unwrap();
        let open = |key: &str| page_open(crate::proxy::LOCAL.into(), "f".into(), key.into()).id;
        let id = open(&dir.join("page.html").to_string_lossy());
        assert!(part(id, "img/a b.png").unwrap().2.ends_with("a b.png"));
        assert!(part(id, "./img/a b.png").is_ok());
        for bad in ["../secret.png", "img/../../secret.png", "..\\secret.png", "", "gone.png", "/etc/hosts"] {
            assert!(part(id, bad).is_err(), "{bad}");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(root.join("secret.png"), dir.join("way-out.png")).unwrap();
            assert!(part(id, "way-out.png").is_err());
        }
        page_close(id);
        assert!(part(id, "img/a b.png").is_err());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn remote_folders() {
        let id = page_open("acc".into(), "bucket".into(), "site/index.html".into()).id;
        assert_eq!(part(id, "a/b.css").unwrap(), ("acc".into(), "bucket".into(), "site/a/b.css".into()));
        assert!(part(id, "../b.css").is_err());
        let top = page_open("acc".into(), "bucket".into(), "index.html".into()).id;
        assert_eq!(part(top, "b.css").unwrap().2, "b.css");
    }

    #[test]
    fn only_what_pages_are_made_of() {
        for (name, ok) in
            [("a.png", true), ("a.css", true), ("a.js", true), ("a.woff2", true), ("a.svg", true), ("a.mp4", true)]
                .into_iter()
                .chain([
                    ("notes.txt", false),
                    ("other.html", false),
                    ("data.json", false),
                    ("a.pdf", false),
                    ("id_rsa", false),
                ])
        {
            assert_eq!(allowed(&crate::util::view_mime(name)), ok, "{name} {}", crate::util::view_mime(name));
        }
    }
}
