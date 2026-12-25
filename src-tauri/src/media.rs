//! What a picture or video says about itself (design F12): EXIF for photos, the MP4 / QuickTime
//! boxes for videos, shown in Get info and the gallery's details. Also the preview JPEG a camera
//! stores inside a big picture or a RAW file, so its thumbnail doesn't need the whole file.
//!
//! Only the start of a file is read (and, for a video whose index is at the end, that index), on
//! this computer or remote by ranged reads, never ahead of time: when Get info opens or a picture is
//! picked in the gallery. Nothing here goes to the network beyond those reads: a location is
//! coordinates, never an address looked up somewhere.

use crate::proxy::{LOCAL, read_local};
use crate::state::AppState;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager};

/// How much of a picture is read for its EXIF and the small preview stored in it.
pub(crate) const HEAD: u64 = 512 << 10;
/// A video's index (the `moov` box) is read when it's at most this big.
const MOOV_MAX: u64 = 8 << 20;
/// The same on this computer: an hour of 4K has a big one.
const MOOV_MAX_LOCAL: u64 = 64 << 20;
/// A preview JPEG stored in a RAW file is fetched when it's at most this big.
pub const PREVIEW_MAX: u64 = 8 << 20;
/// The same for the full view of a RAW file: some cameras store a full-size JPEG of 10-20 MB.
const FULL_PREVIEW_MAX: u64 = 32 << 20;

/// Mirrors `MediaInfo` in `src/types.ts`. Every field is what the file says; missing ones are left out.
#[derive(Serialize, Default, Debug, Clone, PartialEq)]
pub struct MediaInfo {
    /// "photo" or "video".
    kind: &'static str,
    width: Option<u32>,
    height: Option<u32>,
    /// When it was taken / recorded: the camera's wall clock, "YYYY-MM-DDTHH:MM:SS".
    taken: Option<String>,
    make: Option<String>,
    model: Option<String>,
    lens: Option<String>,
    /// Focal length in mm, and its 35 mm equivalent.
    focal: Option<f64>,
    focal35: Option<u32>,
    f_number: Option<f64>,
    /// Exposure time as the camera writes it: "1/120", "2".
    exposure: Option<String>,
    iso: Option<u32>,
    flash: Option<bool>,
    lat: Option<f64>,
    lon: Option<f64>,
    /// Videos: seconds, frames a second, "HEVC", bits a second, "AAC · stereo · 48 kHz".
    duration: Option<f64>,
    fps: Option<f64>,
    codec: Option<String>,
    bitrate: Option<u64>,
    audio: Option<String>,
    /// Its colors are HDR (PQ or HLG).
    hdr: bool,
}

/// Where the bytes come from: a file on this computer or a remote object.
pub(crate) enum Src {
    Local(String),
    Remote(Arc<crate::provider::Remote>, String, String),
}

impl Src {
    pub(crate) fn new(app: &AppHandle, account: &str, container: &str, key: &str) -> Result<Self, String> {
        Ok(if account == LOCAL {
            Src::Local(key.to_owned())
        } else {
            Src::Remote(app.state::<AppState>().remote(Some(account))?, container.to_owned(), key.to_owned())
        })
    }

    /// `len` bytes from `start` (fewer at the end of the file) and the file's size, if known.
    pub(crate) async fn read(&self, start: u64, len: u64) -> Result<(Vec<u8>, Option<u64>), String> {
        let end = Some(start + len - 1);
        match self {
            Src::Local(p) => read_local(p, start, end, len).await,
            Src::Remote(r, c, k) => r.read_range(c, k, start, end, len).await,
        }
    }
}

const PHOTO: &[&str] = &[
    "jpg", "jpeg", "heic", "heif", "avif", "tif", "tiff", "png", "webp", "dng", "cr2", "nef", "nrw", "arw", "srf",
    "sr2", "orf", "rw2", "raf", "pef", "srw", "erf", "3fr", "iiq", "x3f",
];
const VIDEO: &[&str] = &["mp4", "m4v", "mov", "3gp", "3g2"];
/// Camera RAW files: a TIFF-like container (RAF: Fujifilm's own) with a preview JPEG inside.
const RAW: &[&str] =
    &["dng", "cr2", "nef", "nrw", "arw", "srf", "sr2", "orf", "rw2", "raf", "pef", "srw", "erf", "3fr", "iiq"];

fn ext(key: &str) -> String {
    key.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default()
}

pub fn is_raw(key: &str) -> bool {
    RAW.contains(&ext(key).as_str())
}

/// Answers kept per file version (`stamp` = size-modified), so going back to a picture is instant.
static CACHE: Mutex<Option<HashMap<String, Option<MediaInfo>>>> = Mutex::new(None);
const CACHE_MAX: usize = 1000;

/// Get info / the gallery's details: what the file says about itself, or nothing for other files.
#[tauri::command]
pub async fn media_info(
    app: AppHandle,
    account: String,
    container: String,
    key: String,
    stamp: String,
) -> Result<Option<MediaInfo>, String> {
    let e = ext(&key);
    let photo = PHOTO.contains(&e.as_str());
    if !photo && !VIDEO.contains(&e.as_str()) {
        return Ok(None);
    }
    let id = format!("{account}\0{container}\0{key}\0{stamp}");
    if let Some(hit) = CACHE.lock().unwrap().as_ref().and_then(|c| c.get(&id).cloned()) {
        return Ok(hit);
    }
    let src = Src::new(&app, &account, &container, &key)?;
    let info = if photo { photo_info(&src).await? } else { video_info(&src).await? };
    let mut c = CACHE.lock().unwrap();
    let c = c.get_or_insert_with(HashMap::new);
    if c.len() >= CACHE_MAX {
        c.clear();
    }
    c.insert(id, info.clone());
    Ok(info)
}

async fn photo_info(src: &Src) -> Result<Option<MediaInfo>, String> {
    let (head, _) = src.read(0, HEAD).await?;
    tokio::task::spawn_blocking(move || parse_photo(&head)).await.map_err(|e| e.to_string())
}

/// The parsed EXIF of the start of a file (partial results kept: the head may cut a RAW file short).
pub(crate) fn read_exif(head: &[u8]) -> Option<exif::Exif> {
    let mut r = exif::Reader::new();
    r.continue_on_error(true);
    match r.read_from_container(&mut std::io::Cursor::new(head)) {
        Ok(x) => Some(x),
        Err(e) => e.distill_partial_result(|_| {}).ok(),
    }
}

fn parse_photo(head: &[u8]) -> Option<MediaInfo> {
    use exif::{In, Tag, Value};
    let x = read_exif(head);
    let mut m = MediaInfo { kind: "photo", ..Default::default() };
    // Dimensions from the picture's own header when it has one the image crate knows (exact),
    // else from EXIF.
    if let Ok((w, h)) = image::ImageReader::new(std::io::Cursor::new(head))
        .with_guessed_format()
        .map_err(|_| ())
        .and_then(|r| r.into_dimensions().map_err(|_| ()))
    {
        (m.width, m.height) = (Some(w), Some(h));
    }
    let Some(x) = x else {
        return m.width.map(|_| m);
    };
    let field = |t: Tag| x.get_field(t, In::PRIMARY);
    let uint = |t: Tag| field(t).and_then(|f| f.value.get_uint(0));
    let text = |t: Tag| {
        field(t)
            .and_then(|f| match &f.value {
                Value::Ascii(v) => v.first().map(|s| String::from_utf8_lossy(s).trim_matches(['\0', ' ']).to_owned()),
                _ => None,
            })
            .filter(|s| !s.is_empty())
    };
    let rational = |t: Tag| {
        field(t).and_then(|f| match &f.value {
            Value::Rational(v) => v.first().filter(|r| r.denom != 0).map(|r| r.to_f64()),
            _ => None,
        })
    };
    if m.width.is_none() {
        m.width = uint(Tag::PixelXDimension).or_else(|| uint(Tag::ImageWidth));
        m.height = uint(Tag::PixelYDimension).or_else(|| uint(Tag::ImageLength));
    }
    // Turned on its side by the camera (orientations 5–8): shown the other way round.
    if matches!(uint(Tag::Orientation), Some(5..=8)) {
        (m.width, m.height) = (m.height, m.width);
    }
    m.taken = text(Tag::DateTimeOriginal).or_else(|| text(Tag::DateTime)).and_then(|s| exif_date(&s));
    m.make = text(Tag::Make);
    m.model = text(Tag::Model);
    m.lens = text(Tag::LensModel);
    m.focal = rational(Tag::FocalLength);
    m.focal35 = uint(Tag::FocalLengthIn35mmFilm).filter(|&f| f > 0);
    m.f_number = rational(Tag::FNumber);
    m.exposure = field(Tag::ExposureTime).and_then(|f| match &f.value {
        Value::Rational(v) => v.first().filter(|r| r.num > 0 && r.denom > 0).map(|r| {
            if r.num >= r.denom {
                format!("{}", (r.to_f64() * 10.0).round() / 10.0)
            } else {
                format!("1/{}", (f64::from(r.denom) / f64::from(r.num)).round())
            }
        }),
        _ => None,
    });
    m.iso = uint(Tag::PhotographicSensitivity).filter(|&i| i > 0);
    m.flash = uint(Tag::Flash).map(|f| f & 1 == 1);
    let coord = |v: Tag, r: Tag| {
        let f = field(v)?;
        let Value::Rational(d) = &f.value else { return None };
        if d.len() < 3 || d.iter().any(|r| r.denom == 0) {
            return None;
        }
        let deg = d[0].to_f64() + d[1].to_f64() / 60.0 + d[2].to_f64() / 3600.0;
        let neg = matches!(text(r).as_deref(), Some("S" | "W"));
        Some(if neg { -deg } else { deg })
    };
    m.lat = coord(Tag::GPSLatitude, Tag::GPSLatitudeRef);
    m.lon = coord(Tag::GPSLongitude, Tag::GPSLongitudeRef);
    if m.lat.is_none() || m.lon.is_none() || (m.lat == Some(0.0) && m.lon == Some(0.0)) {
        (m.lat, m.lon) = (None, None);
    }
    Some(m)
}

/// "2026:12:02 17:41:00" → "2026-12-02T17:41:00"; anything else (zeros, junk) → None.
fn exif_date(s: &str) -> Option<String> {
    let b = s.as_bytes();
    if b.len() < 19 || !s[..4].bytes().all(|c| c.is_ascii_digit()) || s.starts_with("0000") {
        return None;
    }
    Some(format!("{}-{}-{}T{}", &s[0..4], &s[5..7], &s[8..10], &s[11..19]))
}

/// The camera's preview stored in a picture: the biggest JPEG the EXIF points at (a RAW file's
/// preview in IFD0, the small thumbnail in IFD1), read with a second ranged read when it lies past
/// the head. With the main picture's orientation, which the preview itself doesn't carry.
pub async fn embedded_preview(
    app: &AppHandle,
    account: &str,
    container: &str,
    key: &str,
) -> Result<(Vec<u8>, u32), String> {
    preview_up_to(&Src::new(app, account, container, key)?, PREVIEW_MAX).await
}

/// The same for looking at it whole (thumbs.rs `full`): a bigger one may be fetched.
pub async fn stored_preview(
    app: &AppHandle,
    account: &str,
    container: &str,
    key: &str,
) -> Result<(Vec<u8>, u32), String> {
    preview_up_to(&Src::new(app, account, container, key)?, FULL_PREVIEW_MAX).await
}

async fn preview_up_to(src: &Src, max: u64) -> Result<(Vec<u8>, u32), String> {
    let (head, _) = src.read(0, HEAD).await?;
    let (found, head) =
        tokio::task::spawn_blocking(move || (previews(&head, max), head)).await.map_err(|e| e.to_string())?;
    let (at, o) = found.ok_or("No preview stored in this picture")?;
    let bytes = match at {
        Spot::InHead(range) => head[range].to_vec(),
        Spot::At(start, len) => src.read(start, len).await?.0,
    };
    if !bytes.starts_with(&[0xFF, 0xD8]) {
        return Err("The stored preview isn't a JPEG".into());
    }
    Ok((bytes, o))
}

#[derive(Debug, PartialEq)]
enum Spot {
    /// In the bytes already read.
    InHead(std::ops::Range<usize>),
    /// Further in the file: start and length.
    At(u64, u64),
}

/// Where the biggest stored JPEG of at most `max` bytes is, and the main picture's orientation (1
/// when unknown).
fn previews(head: &[u8], max: u64) -> Option<(Spot, u32)> {
    use exif::{In, Tag};
    let spot = |start: u64, len: u64| match (usize::try_from(start), usize::try_from(start + len)) {
        (Ok(s), Ok(e)) if e <= head.len() => Spot::InHead(s..e),
        _ => Spot::At(start, len),
    };
    // Fujifilm's header says where its JPEG is; that JPEG has the EXIF.
    if head.starts_with(b"FUJIFILMCCD-RAW") {
        let (start, len) = (be32(head, 84)?, be32(head, 88)?);
        let jpg = head.get(start as usize..)?;
        let o = read_exif(jpg)
            .and_then(|x| x.get_field(Tag::Orientation, In::PRIMARY).and_then(|f| f.value.get_uint(0)))
            .unwrap_or(1);
        return (len > 0 && u64::from(len) <= max).then(|| (spot(start.into(), len.into()), o));
    }
    // A JPEG file's EXIF is a copy inside APP1: its offsets count from there, and the thumbnail is in
    // that copy. A TIFF / RAW file's EXIF is the file itself: offsets count from the file's start.
    let tiff = head.starts_with(b"II") || head.starts_with(b"MM");
    let mut best: Option<(u64, u64)> = None;
    let mut consider = |start: Option<u32>, len: Option<u32>| {
        if let (Some(s), Some(l)) = (start, len)
            && l > 0
            && u64::from(l) <= max
            && best.is_none_or(|(_, bl)| u64::from(l) > bl)
        {
            best = Some((u64::from(s), u64::from(l)));
        }
    };
    let mut orientation = None;
    if let Some(x) = read_exif(head) {
        let uint = |t: Tag, i: In| x.get_field(t, i).and_then(|f| f.value.get_uint(0));
        orientation = uint(Tag::Orientation, In::PRIMARY);
        consider(
            uint(Tag::JPEGInterchangeFormat, In::THUMBNAIL),
            uint(Tag::JPEGInterchangeFormatLength, In::THUMBNAIL),
        );
    }
    if tiff {
        // RAW files (NEF, CR2, DNG, ARW…) keep a bigger preview in IFD0 or in one of its SubIFDs.
        let t = Tiff { b: head, le: head.starts_with(b"II") };
        let ifd0 = t.ifd(t.u32(4)?);
        orientation = orientation.or_else(|| t.value(&ifd0, 0x0112));
        // Panasonic's tag for its JPEG, in files that call themselves RW2 (magic 0x55).
        if t.u16(2) == Some(0x55)
            && let Some(f) = ifd0.iter().find(|f| f.tag == 0x002E)
        {
            consider(t.u32(f.at), Some(f.count));
        }
        for ifd in std::iter::once(ifd0.clone()).chain(t.subs(&ifd0).into_iter().map(|at| t.ifd(at))) {
            consider(t.value(&ifd, 0x0201), t.value(&ifd, 0x0202));
            // One JPEG-compressed strip (6 / 7), unless it's the sensor's data (photometric CFA or
            // LinearRaw): that's a lossless JPEG nothing here reads.
            if matches!(t.value(&ifd, 0x0103), Some(6 | 7))
                && !matches!(t.value(&ifd, 0x0106), Some(32803 | 34892))
                && ifd.iter().any(|f| f.tag == 0x0111 && f.count == 1)
            {
                consider(t.value(&ifd, 0x0111), t.value(&ifd, 0x0117));
            }
        }
    }
    let (start, len) = best?;
    let at = if tiff {
        spot(start, len)
    } else {
        // Offsets into the APP1 copy: find it again (the TIFF header after "Exif\0\0").
        let base = head.windows(6).position(|w| w == b"Exif\0\0")? + 6;
        let (s, e) = (base + start as usize, base + (start + len) as usize);
        if e > head.len() {
            return None;
        }
        Spot::InHead(s..e)
    };
    Some((at, orientation.unwrap_or(1)))
}

/// The few bits of TIFF the EXIF reader leaves out: SubIFDs, and RAW files with a magic of their own.
/// Everything is bounds-checked: a wrong offset reads as "not there".
struct Tiff<'a> {
    b: &'a [u8],
    le: bool,
}

/// An IFD entry: its tag, type, count, and where its value (or the value's offset) is.
#[derive(Clone)]
struct Field {
    tag: u16,
    ty: u16,
    count: u32,
    at: usize,
}

impl Tiff<'_> {
    fn u16(&self, at: usize) -> Option<u16> {
        let v: [u8; 2] = self.b.get(at..at.checked_add(2)?)?.try_into().ok()?;
        Some(if self.le { u16::from_le_bytes(v) } else { u16::from_be_bytes(v) })
    }

    fn u32(&self, at: usize) -> Option<u32> {
        let v: [u8; 4] = self.b.get(at..at.checked_add(4)?)?.try_into().ok()?;
        Some(if self.le { u32::from_le_bytes(v) } else { u32::from_be_bytes(v) })
    }

    fn ifd(&self, start: u32) -> Vec<Field> {
        let start = start as usize;
        let n = usize::from(self.u16(start).unwrap_or(0));
        (0..n)
            .map_while(|i| {
                let at = start + 2 + i * 12;
                Some(Field { tag: self.u16(at)?, ty: self.u16(at + 2)?, count: self.u32(at + 4)?, at: at + 8 })
            })
            .collect()
    }

    /// A field with one SHORT or LONG.
    fn value(&self, ifd: &[Field], tag: u16) -> Option<u32> {
        let f = ifd.iter().find(|f| f.tag == tag && f.count == 1)?;
        if f.ty == 3 { self.u16(f.at).map(u32::from) } else { self.u32(f.at) }
    }

    /// Where the SubIFDs are (cameras write up to four).
    fn subs(&self, ifd: &[Field]) -> Vec<u32> {
        let Some(f) = ifd.iter().find(|f| f.tag == 0x014A) else { return vec![] };
        if f.count == 1 {
            return self.u32(f.at).into_iter().collect();
        }
        let Some(list) = self.u32(f.at) else { return vec![] };
        (0..f.count.min(8) as usize).map_while(|i| self.u32(list as usize + i * 4)).collect()
    }
}

/* ---------- videos: the MP4 / QuickTime boxes ---------- */

async fn video_info(src: &Src) -> Result<Option<MediaInfo>, String> {
    // Walk the top-level boxes by their headers until `moov` (often after `mdat`, at the end).
    let mut at = 0u64;
    let mut size_total = None;
    for _ in 0..32 {
        let (h, total) = src.read(at, 16).await?;
        size_total = size_total.or(total);
        if h.len() < 8 {
            return Ok(None);
        }
        let (len, name, hdr) = box_header(&h, size_total.map(|t| t - at))?;
        if &name == b"moov" {
            if len > if matches!(src, Src::Local(_)) { MOOV_MAX_LOCAL } else { MOOV_MAX } {
                return Ok(None);
            }
            let (moov, _) = src.read(at + hdr, len - hdr).await?;
            let total = size_total;
            return tokio::task::spawn_blocking(move || parse_moov(&moov, total)).await.map_err(|e| e.to_string());
        }
        if len == 0 {
            return Ok(None);
        }
        at += len;
    }
    Ok(None)
}

/// A box's length (header included), its name and the header's length. `rest`: bytes left in the
/// file, for a box of size 0 ("to the end").
fn box_header(h: &[u8], rest: Option<u64>) -> Result<(u64, [u8; 4], u64), String> {
    let size = u64::from(u32::from_be_bytes(h[0..4].try_into().unwrap()));
    let name: [u8; 4] = h[4..8].try_into().unwrap();
    Ok(match size {
        1 if h.len() >= 16 => (u64::from_be_bytes(h[8..16].try_into().unwrap()), name, 16),
        0 => (rest.unwrap_or(0), name, 8),
        s if s >= 8 => (s, name, 8),
        _ => return Err("Bad box".into()),
    })
}

/// The children of a box's body: (name, body).
fn boxes(mut b: &[u8]) -> Vec<([u8; 4], &[u8])> {
    let mut out = vec![];
    while b.len() >= 8 {
        let Ok((len, name, hdr)) = box_header(b, Some(b.len() as u64)) else { break };
        let len = (len as usize).min(b.len());
        if len < hdr as usize {
            break;
        }
        out.push((name, &b[hdr as usize..len]));
        b = &b[len..];
    }
    out
}

fn child<'a>(b: &'a [u8], name: &[u8; 4]) -> Option<&'a [u8]> {
    boxes(b).into_iter().find(|(n, _)| n == name).map(|(_, b)| b)
}

fn be32(b: &[u8], at: usize) -> Option<u32> {
    b.get(at..at + 4).map(|s| u32::from_be_bytes(s.try_into().unwrap()))
}

fn be64(b: &[u8], at: usize) -> Option<u64> {
    b.get(at..at + 8).map(|s| u64::from_be_bytes(s.try_into().unwrap()))
}

fn parse_moov(moov: &[u8], file_size: Option<u64>) -> Option<MediaInfo> {
    let mut m = MediaInfo { kind: "video", ..Default::default() };
    // mvhd: version, flags, creation (1904 epoch), modification, timescale, duration.
    if let Some(h) = child(moov, b"mvhd") {
        let (created, scale, dur) = if h.first() == Some(&1) {
            (be64(h, 4), be32(h, 20), be64(h, 24))
        } else {
            (be32(h, 4).map(u64::from), be32(h, 12), be32(h, 16).map(u64::from))
        };
        if let (Some(s), Some(d)) = (scale, dur)
            && s > 0
        {
            m.duration = Some(d as f64 / f64::from(s));
        }
        m.taken = created.filter(|&c| c > 2_082_844_800).and_then(|c| utc_iso(c as i64 - 2_082_844_800));
    }
    for (name, trak) in boxes(moov) {
        if &name != b"trak" {
            continue;
        }
        let Some(mdia) = child(trak, b"mdia") else { continue };
        let kind = child(mdia, b"hdlr").and_then(|h| h.get(8..12)).unwrap_or_default();
        let stsd = child(mdia, b"minf").and_then(|b| child(b, b"stbl")).and_then(|b| child(b, b"stsd"));
        // stsd: version/flags, count, then sample entries (boxes) of the codec.
        let entry = stsd.and_then(|s| s.get(8..)).and_then(|s| boxes(s).into_iter().next());
        if kind == b"vide" && m.codec.is_none() {
            if let Some(t) = child(trak, b"tkhd") {
                let at = if t.first() == Some(&1) { 88 } else { 76 };
                m.width = be32(t, at).map(|w| w >> 16).filter(|&w| w > 0);
                m.height = be32(t, at + 4).map(|h| h >> 16).filter(|&h| h > 0);
            }
            if let Some((fourcc, body)) = entry {
                // colr: "nclx" or "nclc", primaries, transfer (16 PQ, 18 HLG).
                m.hdr = body
                    .get(78..)
                    .and_then(|b| child(b, b"colr"))
                    .and_then(|c| c.get(6..8))
                    .is_some_and(|t| t == [0, 16] || t == [0, 18]);
                let dolby = matches!(&fourcc, b"dvh1" | b"dvhe" | b"dvav" | b"dva1")
                    || body.get(78..).is_some_and(|b| boxes(b).iter().any(|(n, _)| n == b"dvcC" || n == b"dvvC"));
                let name = match &fourcc {
                    b"hvc1" | b"hev1" | b"dvh1" | b"dvhe" => "HEVC",
                    b"avc1" | b"avc3" | b"dvav" | b"dva1" => "H.264",
                    b"av01" => "AV1",
                    b"vp09" => "VP9",
                    b"mp4v" => "MPEG-4",
                    b"apch" | b"apcn" | b"apcs" | b"apco" | b"ap4h" | b"ap4x" => "ProRes",
                    b"jpeg" | b"mjpa" => "Motion JPEG",
                    _ => "",
                };
                if !name.is_empty() {
                    m.codec = Some(if dolby { format!("{name} · Dolby Vision") } else { name.to_owned() });
                }
            }
            // Frames a second: samples over the track's length (stts sums the sample durations).
            let scale =
                child(mdia, b"mdhd").and_then(|h| if h.first() == Some(&1) { be32(h, 20) } else { be32(h, 12) });
            let stts = child(mdia, b"minf").and_then(|b| child(b, b"stbl")).and_then(|b| child(b, b"stts"));
            if let (Some(scale), Some(stts)) = (scale, stts) {
                let n = be32(stts, 4).unwrap_or(0) as usize;
                let (mut count, mut dur) = (0u64, 0u64);
                for i in 0..n.min(10_000) {
                    let (Some(c), Some(d)) = (be32(stts, 8 + i * 8), be32(stts, 12 + i * 8)) else { break };
                    count += u64::from(c);
                    dur += u64::from(c) * u64::from(d);
                }
                if dur > 0 && scale > 0 {
                    m.fps = Some((count as f64 * f64::from(scale) / dur as f64 * 100.0).round() / 100.0);
                }
            }
        } else if kind == b"soun"
            && m.audio.is_none()
            && let Some((fourcc, body)) = entry
        {
            let name = match &fourcc {
                b"mp4a" => "AAC",
                b"ac-3" => "AC-3",
                b"ec-3" => "E-AC-3",
                b"alac" => "ALAC",
                b"Opus" => "Opus",
                b"fLaC" => "FLAC",
                b"lpcm" | b"sowt" | b"twos" | b"in24" | b"in32" | b"fl32" => "PCM",
                _ => "Audio",
            };
            // Audio sample entry: 6 reserved + 2 index, 8 reserved, channels (u16), size, 4, rate 16.16.
            let channels = body.get(16..18).map(|c| u16::from_be_bytes([c[0], c[1]]));
            let rate = be32(body, 24).map(|r| r >> 16);
            let ch = match channels {
                Some(1) => "mono".to_owned(),
                Some(2) => "stereo".to_owned(),
                Some(n) if n > 2 => format!("{n} channels"),
                _ => String::new(),
            };
            let khz = rate.filter(|&r| r > 0).map(|r| format!("{} kHz", f64::from(r) / 1000.0)).unwrap_or_default();
            m.audio = Some([name, &ch, &khz].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" · "));
        }
    }
    // QuickTime metadata (iPhone, many cameras): keys + ilst under moov/meta, and the older udta.
    if let Some(meta) = child(moov, b"meta") {
        let keys: Vec<String> = child(meta, b"keys")
            .and_then(|k| k.get(8..))
            .map(|k| boxes(k).into_iter().map(|(_, v)| String::from_utf8_lossy(v).into_owned()).collect())
            .unwrap_or_default();
        if let Some(ilst) = child(meta, b"ilst") {
            for (idx, item) in boxes(ilst) {
                let i = u32::from_be_bytes(idx) as usize;
                let Some(key) = i.checked_sub(1).and_then(|i| keys.get(i)) else { continue };
                // data box: type (4), locale (4), value.
                let Some(v) = child(item, b"data").and_then(|d| d.get(8..)) else { continue };
                let v = String::from_utf8_lossy(v).trim().to_owned();
                match key.as_str() {
                    "com.apple.quicktime.make" => m.make = Some(v),
                    "com.apple.quicktime.model" => m.model = Some(v),
                    "com.apple.quicktime.creationdate" => m.taken = Some(v.chars().take(19).collect()),
                    "com.apple.quicktime.location.ISO6709" => (m.lat, m.lon) = iso6709(&v),
                    _ => {}
                }
            }
        }
    }
    if m.lat.is_none()
        && let Some(udta) = child(moov, b"udta")
        && let Some(xyz) = child(udta, b"\xa9xyz")
    {
        // Two-byte length, two-byte language, then "+10.7769+106.7009/".
        (m.lat, m.lon) = iso6709(&String::from_utf8_lossy(xyz.get(4..).unwrap_or_default()));
    }
    if let (Some(size), Some(d)) = (file_size, m.duration)
        && d > 0.0
    {
        m.bitrate = Some((size as f64 * 8.0 / d) as u64);
    }
    (m.duration.is_some() || m.codec.is_some()).then_some(m)
}

/// Where a local video's `moov` box body is, and that body.
fn moov_of(f: &mut std::fs::File) -> Option<(u64, Vec<u8>)> {
    use std::io::{Read, Seek, SeekFrom};
    let end = f.metadata().ok()?.len();
    let mut at = 0;
    while at + 8 <= end {
        let mut h = [0; 16];
        let n = (end - at).min(16) as usize;
        f.seek(SeekFrom::Start(at)).ok()?;
        f.read_exact(&mut h[..n]).ok()?;
        let (len, name, hdr) = box_header(&h[..n], Some(end - at)).ok()?;
        if &name == b"moov" {
            if !(hdr..=MOOV_MAX_LOCAL).contains(&len) || at + len > end {
                return None;
            }
            let mut b = vec![0; (len - hdr) as usize];
            f.seek(SeekFrom::Start(at + hdr)).ok()?;
            f.read_exact(&mut b).ok()?;
            return Some((at + hdr, b));
        }
        at += len.max(8);
    }
    None
}

/// When a local video says it was recorded: seconds since 1904, as its boxes keep it.
pub(crate) fn recorded(path: &std::path::Path) -> Option<u64> {
    let (_, moov) = moov_of(&mut std::fs::File::open(path).ok()?)?;
    let h = child(&moov, b"mvhd")?;
    let t = if h.first() == Some(&1) { be64(h, 4) } else { be32(h, 4).map(u64::from) };
    t.filter(|&t| t > 0)
}

/// Writes that moment into a video we just made, in place of now.
pub(crate) fn set_recorded(path: &std::path::Path, t: u64) -> std::io::Result<()> {
    use std::io::{Seek, SeekFrom, Write};
    let mut f = std::fs::File::options().read(true).write(true).open(path)?;
    let Some((at, moov)) = moov_of(&mut f) else { return Ok(()) };
    let traks: Vec<&[u8]> = boxes(&moov).into_iter().filter(|(n, _)| n == b"trak").map(|(_, b)| b).collect();
    let heads =
        child(&moov, b"mvhd").into_iter().chain(traks.iter().flat_map(|t| {
            [child(t, b"tkhd"), child(t, b"mdia").and_then(|m| child(m, b"mdhd"))].into_iter().flatten()
        }));
    for h in heads {
        // `h` is a part of `moov`: how far in is where it is in the file.
        let off = at + (h.as_ptr() as usize - moov.as_ptr() as usize) as u64 + 4;
        f.seek(SeekFrom::Start(off))?;
        match h.first() {
            Some(1) if h.len() >= 12 => f.write_all(&t.to_be_bytes())?,
            Some(0) if h.len() >= 8 => f.write_all(&u32::try_from(t).unwrap_or(0).to_be_bytes())?,
            _ => {}
        }
    }
    Ok(())
}

/// "+10.7769+106.7009+012.3/" → (lat, lon).
fn iso6709(s: &str) -> (Option<f64>, Option<f64>) {
    let mut parts = vec![];
    let mut cur = String::new();
    for c in s.chars() {
        if (c == '+' || c == '-') && !cur.is_empty() {
            parts.push(std::mem::take(&mut cur));
        }
        if c == '/' {
            break;
        }
        cur.push(c);
    }
    parts.push(cur);
    match (parts.first().and_then(|p| p.parse().ok()), parts.get(1).and_then(|p| p.parse().ok())) {
        (Some(a), Some(b)) => (Some(a), Some(b)),
        _ => (None, None),
    }
}

/// Seconds since 1970 (UTC) → "YYYY-MM-DDTHH:MM:SSZ".
fn utc_iso(t: i64) -> Option<String> {
    let days = t.div_euclid(86_400);
    let secs = t.rem_euclid(86_400);
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let mo = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(mo <= 2);
    Some(format!("{y:04}-{mo:02}-{d:02}T{:02}:{:02}:{:02}Z", secs / 3600, secs / 60 % 60, secs % 60))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A big-endian TIFF with the given IFD0 entries (tag, type, count, value) and IFD1 entries.
    fn tiff(ifd0: &[(u16, u16, u32, u32)], ifd1: &[(u16, u16, u32, u32)], tail: &[u8]) -> Vec<u8> {
        let mut b = b"MM\0\x2a\0\0\0\x08".to_vec();
        let ifd = |b: &mut Vec<u8>, e: &[(u16, u16, u32, u32)], next: u32| {
            b.extend((e.len() as u16).to_be_bytes());
            for &(t, ty, n, v) in e {
                b.extend(t.to_be_bytes());
                b.extend(ty.to_be_bytes());
                b.extend(n.to_be_bytes());
                // SHORT values sit in the top half of the 4-byte field.
                if ty == 3 {
                    b.extend(((v as u16).to_be_bytes()).iter().chain(&[0, 0]))
                } else {
                    b.extend(v.to_be_bytes())
                }
            }
            b.extend(next.to_be_bytes());
        };
        let ifd1_at = 8 + 2 + ifd0.len() as u32 * 12 + 4;
        ifd(&mut b, ifd0, if ifd1.is_empty() { 0 } else { ifd1_at });
        if !ifd1.is_empty() {
            ifd(&mut b, ifd1, 0);
        }
        b.extend(tail);
        b
    }

    #[test]
    fn raw_preview_is_the_biggest_stored_jpeg() {
        // IFD0: orientation 6, compression 6 (JPEG) with a strip at 4096 of 300,000 bytes (past a
        // short head); IFD1: a 2,000-byte thumbnail at 200.
        let t = tiff(
            &[(0x0103, 3, 1, 6), (0x0111, 4, 1, 4096), (0x0112, 3, 1, 6), (0x0117, 4, 1, 300_000)],
            &[(0x0201, 4, 1, 200), (0x0202, 4, 1, 2000)],
            &[0; 64],
        );
        let (spot, o) = previews(&t, PREVIEW_MAX).unwrap();
        assert_eq!(o, 6);
        assert_eq!(spot, Spot::At(4096, 300_000));
    }

    #[test]
    fn raw_preview_in_a_subifd_and_not_the_sensor_data() {
        // Like a NEF / DNG: IFD0 lists two SubIFDs. The first is the photo's sensor data (lossless
        // JPEG, photometric CFA), the second the camera's JPEG.
        let sub = |photometric: u16, at: u32, len: u32| {
            let mut b = 4u16.to_be_bytes().to_vec();
            for (tag, ty, v) in
                [(0x0103u16, 3u16, 7u32), (0x0106, 3, photometric.into()), (0x0111, 4, at), (0x0117, 4, len)]
            {
                b.extend([tag.to_be_bytes(), ty.to_be_bytes()].concat());
                b.extend(1u32.to_be_bytes());
                b.extend(if ty == 3 { v << 16 } else { v }.to_be_bytes());
            }
            b.extend([0; 4]);
            b
        };
        let subs = [sub(32803, 900_000, 20_000_000), sub(6, 600_000, 9_000_000)];
        let ifd0_len = 2 + 2 * 12 + 4;
        let list = 8 + ifd0_len;
        let first = list + 8;
        let tail = [
            (first as u32).to_be_bytes().to_vec(),
            ((first + subs[0].len()) as u32).to_be_bytes().to_vec(),
            subs.concat(),
        ]
        .concat();
        let t = tiff(&[(0x0112, 3, 1, 8), (0x014A, 4, 2, list as u32)], &[], &tail);
        assert_eq!(previews(&t, FULL_PREVIEW_MAX), Some((Spot::At(600_000, 9_000_000), 8)));
        // Too big for a thumbnail.
        assert_eq!(previews(&t, PREVIEW_MAX), None);
        // Offsets that lead nowhere are "no preview".
        for cut in 0..t.len() {
            let _ = previews(&t[..cut], FULL_PREVIEW_MAX);
        }
    }

    #[test]
    fn fujifilm_and_panasonic_previews() {
        let mut raf = b"FUJIFILMCCD-RAW 0201".to_vec();
        raf.resize(84, 0);
        raf.extend(148u32.to_be_bytes());
        raf.extend(4_000_000u32.to_be_bytes());
        raf.resize(148, 0);
        let exif = tiff(&[(0x0112, 3, 1, 6)], &[], &[]);
        raf.extend([0xFF, 0xD8, 0xFF, 0xE1]);
        raf.extend(((exif.len() + 8) as u16).to_be_bytes());
        raf.extend(b"Exif\0\0");
        raf.extend(&exif);
        raf.extend([0xFF, 0xDA, 0, 2]);
        assert_eq!(previews(&raf, PREVIEW_MAX), Some((Spot::At(148, 4_000_000), 6)));

        // RW2: a TIFF with a magic of its own, the JPEG in tag 0x002E.
        let mut rw2 = tiff(&[(0x002E, 7, 700_000, 5000), (0x0112, 3, 1, 3)], &[], &[]);
        rw2[3] = 0x55;
        assert_eq!(previews(&rw2, PREVIEW_MAX), Some((Spot::At(5000, 700_000), 3)));
    }

    #[test]
    fn jpeg_thumbnail_offsets_count_from_its_exif() {
        // A JPEG: SOI, APP1 "Exif\0\0" + TIFF whose IFD1 thumbnail sits inside that copy.
        let thumb = [0xFF, 0xD8, 1, 2, 3, 0xFF, 0xD9];
        let t0 = tiff(&[(0x0112, 3, 1, 1)], &[(0x0201, 4, 1, 0), (0x0202, 4, 1, 7)], &[]);
        let at = t0.len() as u32;
        let mut t = tiff(&[(0x0112, 3, 1, 1)], &[(0x0201, 4, 1, at), (0x0202, 4, 1, 7)], &thumb);
        assert_eq!(t.len(), at as usize + 7);
        let mut j = vec![0xFF, 0xD8, 0xFF, 0xE1];
        j.extend(((t.len() + 8) as u16).to_be_bytes());
        j.extend(b"Exif\0\0");
        j.append(&mut t);
        j.extend([0xFF, 0xD9]);
        let (spot, _) = previews(&j, PREVIEW_MAX).unwrap();
        let Spot::InHead(r) = spot else { panic!("should be in the head") };
        assert_eq!(&j[r], &thumb);
    }

    #[test]
    fn photo_fields() {
        // Make, Model (ASCII), ExifIFD pointer → FNumber 18/10, ISO 64. Values longer than 4 bytes
        // live after the IFDs; this builds them by hand.
        let mut b = b"MM\0\x2a\0\0\0\x08".to_vec();
        let ifd0_n = 3u16;
        let ifd0_len = 2 + 12 * 3 + 4;
        let data = 8 + ifd0_len; // after IFD0
        let make = b"Apple\0";
        let model = b"iPhone 17 Pro\0";
        let exif_at = data + make.len() + model.len();
        b.extend(ifd0_n.to_be_bytes());
        for (t, ty, n, v) in [
            (0x010Fu16, 2u16, make.len() as u32, data as u32),
            (0x0110, 2, model.len() as u32, (data + make.len()) as u32),
            (0x8769, 4, 1, exif_at as u32),
        ] {
            b.extend(t.to_be_bytes());
            b.extend(ty.to_be_bytes());
            b.extend(n.to_be_bytes());
            b.extend(v.to_be_bytes());
        }
        b.extend(0u32.to_be_bytes());
        b.extend(make);
        b.extend(model);
        let rat_at = exif_at + 2 + 12 * 2 + 4;
        b.extend(2u16.to_be_bytes());
        b.extend(0x829Du16.to_be_bytes()); // FNumber
        b.extend(5u16.to_be_bytes());
        b.extend(1u32.to_be_bytes());
        b.extend((rat_at as u32).to_be_bytes());
        b.extend(0x8827u16.to_be_bytes()); // ISO
        b.extend(3u16.to_be_bytes());
        b.extend(1u32.to_be_bytes());
        b.extend([0, 64, 0, 0]);
        b.extend(0u32.to_be_bytes());
        b.extend(18u32.to_be_bytes());
        b.extend(10u32.to_be_bytes());
        let m = parse_photo(&b).unwrap();
        assert_eq!(m.make.as_deref(), Some("Apple"));
        assert_eq!(m.model.as_deref(), Some("iPhone 17 Pro"));
        assert_eq!(m.f_number, Some(1.8));
        assert_eq!(m.iso, Some(64));
    }

    fn mp4box(name: &[u8; 4], body: &[u8]) -> Vec<u8> {
        let mut b = ((body.len() + 8) as u32).to_be_bytes().to_vec();
        b.extend(name);
        b.extend(body);
        b
    }

    #[test]
    fn video_fields() {
        // mvhd v0: created 2026-12-02 10:52:00 UTC, timescale 600, duration 96,600 (161 s).
        let created = 1_796_208_720u32 + 2_082_844_800;
        let mut mvhd = vec![0; 4];
        mvhd.extend(created.to_be_bytes());
        mvhd.extend(created.to_be_bytes());
        mvhd.extend(600u32.to_be_bytes());
        mvhd.extend(96_600u32.to_be_bytes());
        mvhd.extend([0; 80]);
        let mut tkhd = vec![0; 76];
        tkhd.extend((3840u32 << 16).to_be_bytes());
        tkhd.extend((2160u32 << 16).to_be_bytes());
        let hdlr = [&[0u8; 8][..], b"vide", &[0; 12]].concat();
        let mut mdhd = vec![0; 12];
        mdhd.extend(600u32.to_be_bytes());
        mdhd.extend(96_600u32.to_be_bytes());
        let mut stts = vec![0, 0, 0, 0, 0, 0, 0, 1];
        stts.extend(9660u32.to_be_bytes()); // 9,660 frames of 10 ticks = 60 fps
        stts.extend(10u32.to_be_bytes());
        let stsd = [&[0u8, 0, 0, 0, 0, 0, 0, 1][..], &mp4box(b"hvc1", &[0; 78])].concat();
        let stbl = [mp4box(b"stsd", &stsd), mp4box(b"stts", &stts)].concat();
        let mdia = [mp4box(b"hdlr", &hdlr), mp4box(b"mdhd", &mdhd), mp4box(b"minf", &mp4box(b"stbl", &stbl))].concat();
        let trak = [mp4box(b"tkhd", &tkhd), mp4box(b"mdia", &mdia)].concat();
        let xyz = [&[0u8, 18, 0x15, 0xc7][..], b"+10.7769+106.7009/"].concat();
        let moov =
            [mp4box(b"mvhd", &mvhd), mp4box(b"trak", &trak), mp4box(b"udta", &mp4box(b"\xa9xyz", &xyz))].concat();
        let m = parse_moov(&moov, Some(412_000_000)).unwrap();
        assert_eq!(m.duration, Some(161.0));
        assert_eq!((m.width, m.height), (Some(3840), Some(2160)));
        assert_eq!(m.codec.as_deref(), Some("HEVC"));
        assert_eq!(m.fps, Some(60.0));
        assert_eq!(m.taken.as_deref(), Some("2026-12-02T10:52:00Z"));
        assert_eq!((m.lat, m.lon), (Some(10.7769), Some(106.7009)));
        assert_eq!(m.bitrate, Some(20_472_049));
    }

    #[test]
    fn dates() {
        assert_eq!(exif_date("2026:12:02 17:41:00").as_deref(), Some("2026-12-02T17:41:00"));
        assert_eq!(exif_date("0000:00:00 00:00:00"), None);
        assert_eq!(utc_iso(0).as_deref(), Some("1970-01-01T00:00:00Z"));
        assert_eq!(iso6709("-33.8688+151.2093+012.000/"), (Some(-33.8688), Some(151.2093)));
    }

    /// On a real file: `NOEXPLORER_MEDIA_FILE=<path> cargo test media_real -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn media_real() {
        let p = std::env::var("NOEXPLORER_MEDIA_FILE").unwrap();
        let b = std::fs::read(&p).unwrap();
        let head = &b[..b.len().min(HEAD as usize)];
        if VIDEO.contains(&ext(&p).as_str()) {
            let mut at = 0usize;
            while at + 8 <= b.len() {
                let (len, name, hdr) = box_header(&b[at..], Some((b.len() - at) as u64)).unwrap();
                if &name == b"moov" {
                    println!("{:?}", parse_moov(&b[at + hdr as usize..at + len as usize], Some(b.len() as u64)));
                }
                at += len as usize;
            }
        } else {
            println!("{:?}", parse_photo(head));
            println!("{:?}", previews(head, FULL_PREVIEW_MAX));
        }
    }
}
