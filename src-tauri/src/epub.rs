//! Reading .epub books (design X13, ADR-093): a book is a zip of web pages with a list of what's in it.
//! `epub_open` reads that list (title, author, cover, contents, the order of its chapters) and keeps the
//! book open; its chapters, pictures and fonts then come one at a time through `nxr://…/~epub/<id>/<path>`
//! (proxy.rs). Nothing is unpacked to the disk and nothing here writes to the book.
//!
//! What a chapter may do is the page's side (epubpage.ts): no scripts, nothing from the network. Here,
//! a part is only ever something inside the zip, looked up by name, so a path can't lead out of it.
//! A book locked by its store (DRM) is told apart from one that only scrambles its fonts, which is
//! part of the standard and undone here.

use std::collections::{HashMap, VecDeque};
use std::io::{BufReader, Read, Seek, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex};

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::state::AppState;

/// A book on a server is downloaded to the temp folder first: not more than this.
const REMOTE_MAX: u64 = 1024 * 1024 * 1024;
/// One chapter, picture or font, unpacked. A zip may claim anything: reading stops here.
const PART_MAX: u64 = 64 * 1024 * 1024;
/// The book's own lists (package, contents).
const LIST_MAX: u64 = 16 * 1024 * 1024;
/// Books kept open: the preview's, its neighbors' and windows of their own.
const OPEN_MAX: usize = 8;
const DEPTH_MAX: usize = 200;

pub(crate) const LOCKED: &str = "This book is locked by its store";
const DAMAGED: &str = "The file is damaged";

/* ---------- a small tree of an XML file ---------- */

#[derive(Default, Debug)]
struct El {
    /// Without its prefix, lowercase.
    name: String,
    attrs: Vec<(String, String)>,
    kids: Vec<El>,
    /// All the text inside, its children's included.
    text: String,
}

impl El {
    fn attr(&self, name: &str) -> Option<&str> {
        self.attrs.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }
    /// Every element called `name` below this one, in order.
    fn all<'a>(&'a self, name: &str, out: &mut Vec<&'a El>) {
        for k in &self.kids {
            if k.name == name {
                out.push(k);
            }
            k.all(name, out);
        }
    }
    fn find(&self, name: &str) -> Vec<&El> {
        let mut out = vec![];
        self.all(name, &mut out);
        out
    }
    fn kid(&self, name: &str) -> Option<&El> {
        self.kids.iter().find(|k| k.name == name)
    }
    fn words(&self) -> String {
        self.text.split_whitespace().collect::<Vec<_>>().join(" ")
    }
}

fn entity(name: &str) -> Option<char> {
    Some(match name {
        "amp" => '&',
        "lt" => '<',
        "gt" => '>',
        "quot" => '"',
        "apos" => '\'',
        "nbsp" => ' ',
        "ndash" => '–',
        "mdash" => '—',
        "hellip" => '…',
        "lsquo" => '‘',
        "rsquo" => '’',
        "ldquo" => '“',
        "rdquo" => '”',
        _ => return None,
    })
}

/// The tree of `xml`; what was read before a mistake in it is kept.
fn tree(xml: &str) -> El {
    use quick_xml::events::{BytesStart, Event};
    fn el(e: &BytesStart) -> El {
        let attrs = e
            .attributes()
            .with_checks(false)
            .flatten()
            .map(|a| {
                let v = quick_xml::escape::unescape(&a.value).map(|v| v.into_owned()).unwrap_or(a.value.to_string());
                (a.key.local_name().as_ref().to_lowercase(), v)
            })
            .collect();
        El { name: e.local_name().as_ref().to_lowercase(), attrs, ..Default::default() }
    }
    let mut r = quick_xml::Reader::from_str(xml);
    r.config_mut().check_end_names = false;
    let mut open = vec![El::default()];
    let close = |open: &mut Vec<El>| {
        if open.len() > 1 {
            let e = open.pop().unwrap();
            let up = open.last_mut().unwrap();
            up.text.push_str(&e.text);
            up.kids.push(e);
        }
    };
    loop {
        match r.read_event() {
            Ok(Event::Start(e)) if open.len() < DEPTH_MAX => open.push(el(&e)),
            Ok(Event::Empty(e)) => {
                let e = el(&e);
                open.last_mut().unwrap().kids.push(e);
            }
            Ok(Event::Text(t)) => open.last_mut().unwrap().text.push_str(&t),
            Ok(Event::CData(t)) => open.last_mut().unwrap().text.push_str(&t),
            Ok(Event::GeneralRef(g)) => {
                if let Some(c) = entity(&g).or_else(|| g.resolve_char_ref().ok().flatten()) {
                    open.last_mut().unwrap().text.push(c);
                }
            }
            Ok(Event::End(_)) => close(&mut open),
            Ok(Event::Start(_)) | Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    while open.len() > 1 {
        close(&mut open);
    }
    open.pop().unwrap()
}

/* ---------- a book ---------- */

#[derive(Serialize, Clone, Debug, Default)]
pub struct Meta {
    pub id: u64,
    pub title: String,
    pub author: String,
    pub publisher: String,
    pub published: String,
    pub language: String,
    /// The book's own identifier: the reading place is kept by it.
    pub uid: String,
    pub cover: Option<String>,
    pub chapters: Vec<Chapter>,
    pub toc: Vec<Toc>,
    /// Pages laid out for good (comics, picture books), not text that flows.
    pub fixed: bool,
    /// Read from right to left.
    pub rtl: bool,
}

#[derive(Serialize, Clone, Debug)]
pub struct Chapter {
    pub path: String,
    /// Its size unpacked: how far into the book a place is.
    pub size: u64,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Toc {
    pub title: String,
    pub path: String,
    pub anchor: String,
    pub depth: usize,
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Scramble {
    Idpf,
    Adobe,
}

trait Bytes: Read + Seek + Send {}
impl<T: Read + Seek + Send> Bytes for T {}
type Zip = zip::ZipArchive<Box<dyn Bytes>>;

pub struct Book {
    id: u64,
    zip: Mutex<Zip>,
    /// Lowercase name → place in the zip: books made on Windows mix cases.
    names: HashMap<String, usize>,
    mimes: HashMap<String, String>,
    scrambled: HashMap<String, Scramble>,
    uid: String,
    /// A remote book's copy, removed with it.
    temp: Option<PathBuf>,
}

impl Drop for Book {
    fn drop(&mut self) {
        // The zip is still open here; Windows deletes the copy once it's closed (std opens files so).
        if let Some(d) = &self.temp {
            let _ = std::fs::remove_dir_all(d);
        }
    }
}

static OPEN: LazyLock<Mutex<VecDeque<Arc<Book>>>> = LazyLock::new(Default::default);
static NEXT: AtomicU64 = AtomicU64::new(1);

/// `href` as written in the file `from`, as a path in the zip and the anchor after `#`. None when it
/// leads out of the book (another scheme).
fn resolve(from: &str, href: &str) -> Option<(String, String)> {
    let (path, anchor) = href.split_once('#').unwrap_or((href, ""));
    let dec = |s: &str| percent_encoding::percent_decode_str(s).decode_utf8_lossy().into_owned();
    if path.is_empty() {
        return Some((from.to_owned(), dec(anchor)));
    }
    if path.split('/').next().is_some_and(|s| s.contains(':')) {
        return None;
    }
    let path = dec(path.split('?').next().unwrap_or(""));
    let mut parts: Vec<&str> = if path.starts_with('/') { vec![] } else { from.split('/').collect() };
    parts.pop();
    for p in path.split('/') {
        match p {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            p => parts.push(p),
        }
    }
    Some((parts.join("/"), dec(anchor)))
}

impl Book {
    /// A file in the zip, unpacked up to `cap`.
    fn read(&self, path: &str, cap: u64) -> Result<Vec<u8>, String> {
        let i = *self.names.get(&path.to_lowercase()).ok_or("This isn't in the book")?;
        let mut z = self.zip.lock().unwrap();
        let mut f = z.by_index(i).map_err(|e| match e {
            zip::result::ZipError::UnsupportedArchive(_) => LOCKED.to_owned(),
            _ => DAMAGED.to_owned(),
        })?;
        let mut out = Vec::with_capacity(f.size().min(cap).min(1 << 20) as usize);
        (&mut f).take(cap + 1).read_to_end(&mut out).map_err(|_| DAMAGED)?;
        if out.len() as u64 > cap {
            return Err("This part of the book is too big".into());
        }
        Ok(out)
    }
    fn xml(&self, path: &str) -> Result<El, String> {
        let b = self.read(path, LIST_MAX)?;
        Ok(tree(&crate::viewer::decode(&b, true, true, None).0))
    }
    /// A part for the page, and its type.
    pub fn part(&self, path: &str) -> Result<(Vec<u8>, String), String> {
        let mut b = self.read(path, PART_MAX)?;
        let key = path.to_lowercase();
        if let Some(how) = self.scrambled.get(&key) {
            unscramble(&mut b, *how, &self.uid);
        }
        Ok((b, self.mimes.get(&key).cloned().unwrap_or_else(|| crate::util::view_mime(path))))
    }
}

/// The two ways the standard lets a book scramble its fonts: the first bytes XORed with a key made
/// from the book's identifier.
fn unscramble(b: &mut [u8], how: Scramble, uid: &str) {
    use sha1::Digest;
    let (key, n) = match how {
        Scramble::Idpf => {
            let id: String = uid.chars().filter(|c| !matches!(c, ' ' | '\t' | '\r' | '\n')).collect();
            (sha1::Sha1::digest(id.as_bytes()).to_vec(), 1040)
        }
        Scramble::Adobe => {
            let hex: Vec<u8> = uid.rsplit(':').next().unwrap_or("").bytes().filter(u8::is_ascii_hexdigit).collect();
            let key = hex
                .as_chunks::<2>()
                .0
                .iter()
                .filter_map(|c| u8::from_str_radix(std::str::from_utf8(c).ok()?, 16).ok())
                .collect::<Vec<_>>();
            (key, 1024)
        }
    };
    if key.is_empty() {
        return;
    }
    for (i, x) in b.iter_mut().take(n).enumerate() {
        *x ^= key[i % key.len()];
    }
}

/// Opens the book at `path`. `temp`: its folder, removed with it.
fn open(path: &std::path::Path, temp: Option<PathBuf>) -> Result<(Book, Meta), String> {
    let f = std::fs::File::open(path).map_err(|e| e.to_string())?;
    read(Box::new(BufReader::new(f)), temp)
}

pub fn is_book(key: &str) -> bool {
    key.to_ascii_lowercase().ends_with(".epub")
}

/// The picture of its cover, for a thumbnail: of the book at `path`, or of its bytes.
pub fn cover(path: &str, bytes: Option<Vec<u8>>) -> Result<Vec<u8>, String> {
    let (book, meta) = match bytes {
        Some(b) => read(Box::new(std::io::Cursor::new(b)), None),
        None => open(std::path::Path::new(path), None),
    }?;
    Ok(book.part(&meta.cover.ok_or("No cover in this book")?)?.0)
}

fn read(src: Box<dyn Bytes>, temp: Option<PathBuf>) -> Result<(Book, Meta), String> {
    let mut zip = Zip::new(src).map_err(|_| DAMAGED)?;
    let mut names = HashMap::with_capacity(zip.len());
    let mut sizes = HashMap::with_capacity(zip.len());
    for i in 0..zip.len() {
        let f = zip.by_index_raw(i).map_err(|_| DAMAGED)?;
        let n = f.name().replace('\\', "/").to_lowercase();
        sizes.insert(n.clone(), f.size());
        names.insert(n, i);
    }
    let mut book = Book {
        id: NEXT.fetch_add(1, Ordering::Relaxed),
        zip: Mutex::new(zip),
        names,
        mimes: HashMap::new(),
        scrambled: HashMap::new(),
        uid: String::new(),
        temp,
    };

    let mut locked = false;
    if let Ok(x) = book.xml("META-INF/encryption.xml") {
        for d in x.find("encrypteddata") {
            let how = d.find("encryptionmethod").first().and_then(|m| m.attr("algorithm")).unwrap_or("").to_owned();
            let to = d.find("cipherreference").first().and_then(|c| c.attr("uri")).unwrap_or("").to_owned();
            let how = match how.as_str() {
                "http://www.idpf.org/2008/embedding" => Scramble::Idpf,
                "http://ns.adobe.com/pdf/enc#RC" => Scramble::Adobe,
                _ => {
                    locked = true;
                    continue;
                }
            };
            if let Some((p, _)) = resolve("", &to) {
                book.scrambled.insert(p.to_lowercase(), how);
            }
        }
    }
    if locked {
        return Err(LOCKED.into());
    }

    let package = book
        .xml("META-INF/container.xml")
        .ok()
        .and_then(|x| x.find("rootfile").first().and_then(|r| r.attr("full-path")).map(str::to_owned))
        // Some makers leave the container out: the one package file is it.
        .or_else(|| book.names.keys().find(|n| n.ends_with(".opf")).cloned())
        .ok_or(DAMAGED)?;
    let opf = book.xml(&package)?;
    let root = opf.kid("package").ok_or(DAMAGED)?;
    let mut meta = Meta { id: book.id, ..Default::default() };

    let empty = El::default();
    let md = root.kid("metadata").unwrap_or(&empty);
    let first = |n: &str| md.find(n).first().map(|e| e.words()).unwrap_or_default();
    meta.title = first("title");
    meta.publisher = first("publisher");
    meta.published = first("date");
    meta.language = first("language");
    meta.author = md.find("creator").iter().map(|e| e.words()).filter(|s| !s.is_empty()).collect::<Vec<_>>().join(", ");
    let ids = md.find("identifier");
    let named = root.attr("unique-identifier");
    meta.uid = ids
        .iter()
        .find(|e| e.attr("id") == named && named.is_some())
        .or(ids.first())
        .map(|e| e.words())
        .unwrap_or_default();
    book.uid = meta.uid.clone();
    let metas = md.find("meta");
    meta.fixed = metas.iter().any(|m| {
        (m.attr("property") == Some("rendition:layout") && m.words() == "pre-paginated")
            || (m.attr("name") == Some("fixed-layout") && m.attr("content") == Some("true"))
    });

    struct Thing {
        path: String,
        mime: String,
        props: String,
    }
    let mut things: HashMap<&str, Thing> = HashMap::new();
    for i in root.kid("manifest").unwrap_or(&empty).find("item") {
        let (Some(id), Some(href)) = (i.attr("id"), i.attr("href")) else { continue };
        let Some((path, _)) = resolve(&package, href) else { continue };
        let mime = i.attr("media-type").unwrap_or("").to_owned();
        if !mime.is_empty() {
            book.mimes.insert(path.to_lowercase(), mime.clone());
        }
        things.insert(id, Thing { path, mime, props: i.attr("properties").unwrap_or("").to_owned() });
    }
    let has = |t: &Thing, p: &str| t.props.split_whitespace().any(|x| x == p);
    meta.cover = things
        .values()
        .find(|t| has(t, "cover-image"))
        .or_else(|| {
            let id = metas.iter().find(|m| m.attr("name") == Some("cover"))?.attr("content")?;
            things.get(id)
        })
        .filter(|t| t.mime.starts_with("image/"))
        // Not said, but called one.
        .or_else(|| {
            let name = |t: &Thing| t.path.rsplit('/').next().unwrap_or("").to_lowercase().starts_with("cover");
            things.values().filter(|t| t.mime.starts_with("image/") && name(t)).min_by_key(|t| &t.path)
        })
        .map(|t| t.path.clone());

    let spine = root.kid("spine").unwrap_or(&empty);
    meta.rtl = spine.attr("page-progression-direction") == Some("rtl");
    for r in spine.find("itemref") {
        let Some(t) = r.attr("idref").and_then(|id| things.get(id)) else { continue };
        if let Some(size) = sizes.get(&t.path.to_lowercase()) {
            meta.chapters.push(Chapter { path: t.path.clone(), size: *size });
        }
    }
    if meta.chapters.is_empty() {
        return Err(DAMAGED.into());
    }

    // The contents: EPUB 3's page of links, else EPUB 2's .ncx.
    if let Some(t) = things.values().find(|t| has(t, "nav"))
        && let Ok(x) = book.xml(&t.path)
    {
        let navs = x.find("nav");
        let nav = navs.iter().find(|n| n.attr("type") == Some("toc")).or(navs.first());
        if let Some(ol) = nav.and_then(|n| n.find("ol").into_iter().next()) {
            links(ol, &t.path, 0, &mut meta.toc);
        }
    }
    if meta.toc.is_empty()
        && let Some(t) = spine
            .attr("toc")
            .and_then(|id| things.get(id))
            .or_else(|| things.values().find(|t| t.mime == "application/x-dtbncx+xml"))
        && let Ok(x) = book.xml(&t.path)
        && let Some(map) = x.find("navmap").first()
    {
        points(map, &t.path, 0, &mut meta.toc);
    }
    Ok((book, meta))
}

/// EPUB 3: `<ol><li><a href>Title</a><ol>…`
fn links(ol: &El, from: &str, depth: usize, out: &mut Vec<Toc>) {
    for li in ol.kids.iter().filter(|k| k.name == "li") {
        let a = li.find("a").into_iter().next().filter(|_| li.kids.first().is_none_or(|k| k.name != "span"));
        let title = a.or(li.kid("span")).map(|e| e.words()).unwrap_or_default();
        let to = a.and_then(|a| resolve(from, a.attr("href")?)).unwrap_or_default();
        if !title.is_empty() {
            out.push(Toc { title, path: to.0, anchor: to.1, depth });
        }
        for sub in li.kids.iter().filter(|k| k.name == "ol") {
            links(sub, from, depth + 1, out);
        }
    }
}

/// EPUB 2: `<navPoint><navLabel><text>Title</text></navLabel><content src/>…`
fn points(at: &El, from: &str, depth: usize, out: &mut Vec<Toc>) {
    for p in at.kids.iter().filter(|k| k.name == "navpoint") {
        let title = p.kid("navlabel").map(|l| l.words()).unwrap_or_default();
        let to = p.kid("content").and_then(|c| resolve(from, c.attr("src")?)).unwrap_or_default();
        if !title.is_empty() {
            out.push(Toc { title, path: to.0, anchor: to.1, depth });
        }
        points(p, from, depth + 1, out);
    }
}

/* ---------- commands ---------- */

/// Opens a book and says what's in it. A remote one is downloaded first (`"viewer-load"` events, `viewer_cancel`).
#[tauri::command]
pub async fn epub_open(
    app: AppHandle,
    account: String,
    container: String,
    key: String,
    token: Option<String>,
) -> Result<Meta, String> {
    let (path, temp) = if account == crate::proxy::LOCAL {
        (PathBuf::from(&key), None)
    } else {
        let remote = app.state::<AppState>().remote(Some(&account))?;
        let dir = crate::transfer::temp_root().join(format!("book-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let path = dir.join("book.epub");
        let r = async {
            let mut f = std::io::BufWriter::new(std::fs::File::create(&path).map_err(|e| e.to_string())?);
            crate::viewer::load(&app, &remote, &container, &key, REMOTE_MAX, token.as_deref(), |b| f.write_all(b))
                .await?;
            f.flush().map_err(|e| e.to_string())
        }
        .await;
        if let Err(e) = r {
            let _ = std::fs::remove_dir_all(&dir);
            return Err(e);
        }
        (path, Some(dir))
    };
    let t = std::time::Instant::now();
    let gone = temp.clone();
    let opened = tokio::task::spawn_blocking(move || open(&path, temp)).await.map_err(|e| e.to_string())?;
    let (book, meta) = opened.inspect_err(|_| {
        if let Some(d) = gone {
            let _ = std::fs::remove_dir_all(d);
        }
    })?;
    crate::perf::span("epub-open", &account, t, serde_json::json!({ "chapters": meta.chapters.len() }));
    let mut list = OPEN.lock().unwrap();
    list.push_back(Arc::new(book));
    while list.len() > OPEN_MAX {
        list.pop_front();
    }
    Ok(meta)
}

#[tauri::command]
pub fn epub_close(id: u64) {
    OPEN.lock().unwrap().retain(|b| b.id != id);
}

/// `<id>/<path>` of `nxr://…/~epub/`, for proxy.rs.
pub async fn part(id: u64, path: String) -> Result<(Vec<u8>, String), String> {
    let book = OPEN.lock().unwrap().iter().find(|b| b.id == id).cloned().ok_or("This book was closed")?;
    tokio::task::spawn_blocking(move || book.part(&path)).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    const OPF: &str = r#"<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Salt &amp; Light</dc:title><dc:creator>M. Ostrand</dc:creator>
<dc:creator>L. Quist</dc:creator><dc:language>en</dc:language><dc:identifier id="other">x</dc:identifier><dc:identifier id="uid">urn:uuid:12345678-1234-1234-1234-123456789abc</dc:identifier></metadata>
<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="text/one%20a.xhtml" media-type="application/xhtml+xml"/>
<item id="c2" href="text/two.xhtml" media-type="application/xhtml+xml"/><item id="cv" href="img/cover.jpg" media-type="image/jpeg" properties="cover-image"/><item id="f" href="f.otf" media-type="font/otf"/>
<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/></manifest>
<spine toc="ncx" page-progression-direction="rtl"><itemref idref="c1"/><itemref idref="gone"/><itemref idref="c2"/></spine></package>"#;
    const NAV: &str = r#"<html xmlns:epub="x"><body><nav epub:type="landmarks"><ol><li><a href="x">No</a></li></ol></nav><nav epub:type="toc"><ol>
<li><a href="text/one%20a.xhtml">One&nbsp;<i>a</i></a><ol><li><a href="text/one%20a.xhtml#s2">Part</a></li></ol></li><li><span>Group</span><ol><li><a href="text/two.xhtml">Two</a></li></ol></li></ol></nav></body></html>"#;
    const NCX: &str = r#"<ncx><navMap><navPoint><navLabel><text>One</text></navLabel><content src="text/one%20a.xhtml"/><navPoint><navLabel><text>Part</text></navLabel><content src="text/one%20a.xhtml#s2"/></navPoint></navPoint></navMap></ncx>"#;
    const BOX: &str = r#"<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>"#;

    fn make(files: &[(&str, &[u8])]) -> PathBuf {
        let p = std::env::temp_dir().join(format!("nx-book-{}.epub", uuid::Uuid::new_v4().simple()));
        let mut z = zip::ZipWriter::new(std::fs::File::create(&p).unwrap());
        for (n, b) in files {
            z.start_file(*n, zip::write::SimpleFileOptions::default()).unwrap();
            z.write_all(b).unwrap();
        }
        z.finish().unwrap();
        p
    }
    fn toc(m: &Meta) -> Vec<(&str, &str, &str, usize)> {
        m.toc.iter().map(|t| (t.title.as_str(), t.path.as_str(), t.anchor.as_str(), t.depth)).collect()
    }

    #[test]
    fn reads_a_book() {
        let mut files: Vec<(&str, &[u8])> = vec![
            ("META-INF/container.xml", BOX.as_bytes()),
            ("OPS/book.opf", OPF.as_bytes()),
            ("OPS/nav.xhtml", NAV.as_bytes()),
            ("OPS/toc.ncx", NCX.as_bytes()),
            ("OPS/text/one a.xhtml", b"<p>1</p>"),
            ("OPS/Text/Two.xhtml", b"<p>two</p>"),
            ("OPS/img/cover.jpg", b"jpg"),
        ];
        let p = make(&files);
        let (book, m) = open(&p, None).unwrap();
        assert_eq!(
            (m.title.as_str(), m.author.as_str(), m.rtl, m.fixed),
            ("Salt & Light", "M. Ostrand, L. Quist", true, false)
        );
        assert_eq!(m.uid, "urn:uuid:12345678-1234-1234-1234-123456789abc");
        assert_eq!(m.cover.as_deref(), Some("OPS/img/cover.jpg"));
        assert_eq!(cover(p.to_str().unwrap(), None).unwrap(), b"jpg");
        assert_eq!(cover("", Some(std::fs::read(&p).unwrap())).unwrap(), b"jpg");
        // A chapter the book lists but doesn't have is left out; names match whatever their case.
        assert_eq!(
            m.chapters.iter().map(|c| (c.path.as_str(), c.size)).collect::<Vec<_>>(),
            [("OPS/text/one a.xhtml", 8), ("OPS/text/two.xhtml", 10)]
        );
        let one = "OPS/text/one a.xhtml";
        assert_eq!(
            toc(&m),
            [("One a", one, "", 0), ("Part", one, "s2", 1), ("Group", "", "", 0), ("Two", "OPS/text/two.xhtml", "", 1)]
        );
        assert_eq!(book.part("OPS/text/two.xhtml").unwrap(), (b"<p>two</p>".to_vec(), "application/xhtml+xml".into()));
        assert!(book.part("../../etc/passwd").is_err());
        drop(book);
        std::fs::remove_file(p).unwrap();

        // Without EPUB 3's contents page, EPUB 2's.
        files.remove(2);
        let p = make(&files);
        assert_eq!(toc(&open(&p, None).unwrap().1), [("One", one, "", 0), ("Part", one, "s2", 1)]);
        std::fs::remove_file(p).unwrap();
    }

    #[test]
    fn tells_locked_books_from_scrambled_fonts() {
        let enc = |how: &str, what: &str| {
            format!(
                r#"<encryption><enc:EncryptedData xmlns:enc="x"><enc:EncryptionMethod Algorithm="{how}"/><enc:CipherData><enc:CipherReference URI="{what}"/></enc:CipherData></enc:EncryptedData></encryption>"#
            )
        };
        let font: Vec<u8> = (0..2000u32).map(|i| i as u8).collect();
        for how in [Scramble::Idpf, Scramble::Adobe] {
            let mut hidden = font.clone();
            unscramble(&mut hidden, how, "urn:uuid:12345678-1234-1234-1234-123456789abc");
            assert_ne!(hidden[..1024], font[..1024]);
            let e = enc(
                if how == Scramble::Idpf {
                    "http://www.idpf.org/2008/embedding"
                } else {
                    "http://ns.adobe.com/pdf/enc#RC"
                },
                "OPS/f.otf",
            );
            let p = make(&[
                ("META-INF/container.xml", BOX.as_bytes()),
                ("META-INF/encryption.xml", e.as_bytes()),
                ("OPS/book.opf", OPF.as_bytes()),
                ("OPS/text/two.xhtml", b"x"),
                ("OPS/f.otf", &hidden),
            ]);
            assert_eq!(open(&p, None).unwrap().0.part("OPS/f.otf").unwrap().0, font);
            std::fs::remove_file(p).unwrap();
        }
        let e = enc("http://www.w3.org/2001/04/xmlenc#aes128-cbc", "OPS/text/two.xhtml");
        let p = make(&[
            ("META-INF/container.xml", BOX.as_bytes()),
            ("META-INF/encryption.xml", e.as_bytes()),
            ("OPS/book.opf", OPF.as_bytes()),
        ]);
        assert_eq!(open(&p, None).err().as_deref(), Some(LOCKED));
        std::fs::remove_file(p).unwrap();
        let p = make(&[("notes.txt", b"not a book")]);
        assert_eq!(open(&p, None).err().as_deref(), Some(DAMAGED));
        std::fs::remove_file(p).unwrap();
    }

    #[test]
    fn links_stay_in_the_book() {
        let r = |a: &str, b: &str| resolve(a, b).map(|(p, h)| format!("{p}#{h}"));
        assert_eq!(r("OPS/text/a.xhtml", "../img/b%20c.png").as_deref(), Some("OPS/img/b c.png#"));
        assert_eq!(r("OPS/a.xhtml", "#n3").as_deref(), Some("OPS/a.xhtml#n3"));
        assert_eq!(r("a.xhtml", "../../../x").as_deref(), Some("x#"));
        assert_eq!(r("a.xhtml", "https://example.com/x"), None);
        assert_eq!(r("a.xhtml", "javascript:alert(1)"), None);
    }

    /// `NOEXPLORER_BENCH_BOOK=<file.epub> cargo test --release bench_book -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn bench_book() {
        let Ok(p) = std::env::var("NOEXPLORER_BENCH_BOOK") else { return };
        let t = std::time::Instant::now();
        let (book, m) = open(std::path::Path::new(&p), None).unwrap();
        println!("open {:?}, {} chapters, {} in the contents", t.elapsed(), m.chapters.len(), m.toc.len());
        println!("META {}", serde_json::to_string(&m).unwrap());
        let t = std::time::Instant::now();
        let n: usize = m.chapters.iter().map(|c| book.part(&c.path).unwrap().0.len()).sum();
        println!("every chapter {:?}, {n} bytes", t.elapsed());
    }
}
