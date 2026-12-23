//! Saving an edited picture (design O20–O22, ADR-081). The page draws the picture (photoedit.ts) and
//! hands over a finished JPEG or PNG; this module gives it back what the original said about itself
//! (date taken and camera, and the location only when the user keeps it), then writes it with the
//! same care as an Office document (officeedit.rs): a new file never lands on another, and replacing
//! the original keeps the old one first and refuses when the file changed since the question.
//!
//! Also what the print and edit dialogs need to know about a picture before touching it: its dots an
//! inch, whether it moves, whether it's HDR.

use crate::media::{HEAD, Src, read_exif};
use crate::officeedit::{self as safe, Fail, Old, Place, TAKEN};
use crate::provider::Remote;
use crate::state::AppState;
use exif::{Context, In, Tag, Value};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::{AppHandle, State};

/// Mirrors `PictureInfo` in photos.ts.
#[derive(Serialize, Debug, PartialEq)]
pub struct PhotoInfo {
    /// Dots an inch the file asks to be printed at; 72 when it says nothing.
    dpi: f64,
    /// More than one frame: editing would keep only the first.
    animated: bool,
    /// Carries a gain map: the edited picture is an ordinary one.
    hdr: bool,
    /// What there is to keep: a date or camera, a location.
    taken: bool,
    location: bool,
}

#[tauri::command]
pub async fn photo_info(app: AppHandle, account: String, container: String, key: String) -> Result<PhotoInfo, String> {
    let (head, _) = Src::new(&app, &account, &container, &key)?.read(0, HEAD).await?;
    tokio::task::spawn_blocking(move || info(&head)).await.map_err(|e| e.to_string())
}

fn has(head: &[u8], what: &[u8]) -> bool {
    head.windows(what.len()).any(|w| w == what)
}

fn info(head: &[u8]) -> PhotoInfo {
    let x = read_exif(head);
    let any = |f: fn(&exif::Field) -> bool| x.as_ref().is_some_and(|x| x.fields().any(f));
    PhotoInfo {
        dpi: x
            .as_ref()
            .and_then(exif_dpi)
            .or_else(|| file_dpi(head))
            .filter(|d| (10.0..=4800.0).contains(d))
            .unwrap_or(72.0),
        animated: animated(head),
        hdr: has(head, b"hdrgainmap") || has(head, b"ns.adobe.com/hdr-gain-map") || has(head, b"iso:ts:21496"),
        taken: any(|f| kept(f) && (f.tag == Tag::DateTimeOriginal || f.tag == Tag::Make || f.tag == Tag::Model)),
        location: any(|f| f.tag == Tag::GPSLatitude && f.ifd_num == In::PRIMARY),
    }
}

fn exif_dpi(x: &exif::Exif) -> Option<f64> {
    let Value::Rational(v) = &x.get_field(Tag::XResolution, In::PRIMARY)?.value else { return None };
    let d = v.first().filter(|r| r.denom != 0)?.to_f64();
    let cm = x.get_field(Tag::ResolutionUnit, In::PRIMARY).and_then(|f| f.value.get_uint(0)) == Some(3);
    Some(if cm { d * 2.54 } else { d })
}

/// JFIF's density, or PNG's pHYs.
fn file_dpi(b: &[u8]) -> Option<f64> {
    if let Some(at) = b.windows(5).take(64).position(|w| w == b"JFIF\0") {
        let d = f64::from(u16::from_be_bytes([*b.get(at + 8)?, *b.get(at + 9)?]));
        return match b.get(at + 7)? {
            1 => Some(d),
            2 => Some(d * 2.54),
            _ => None,
        };
    }
    png_chunks(b).find(|(n, _)| *n == b"pHYs").and_then(|(_, r)| {
        let d = b.get(r)?;
        (d.len() == 9 && d[8] == 1).then(|| f64::from(u32::from_be_bytes([d[0], d[1], d[2], d[3]])) * 0.0254)
    })
}

const PNG: &[u8] = b"\x89PNG\r\n\x1a\n";

/// A PNG's chunks up to where `b` ends: name and where its data is.
fn png_chunks(b: &[u8]) -> impl Iterator<Item = (&[u8], std::ops::Range<usize>)> {
    let mut at = if b.starts_with(PNG) { 8 } else { b.len() };
    std::iter::from_fn(move || {
        let h = b.get(at..at + 8)?;
        let len = u32::from_be_bytes([h[0], h[1], h[2], h[3]]) as usize;
        let data = at + 8;
        at = data.checked_add(len)?.checked_add(4)?;
        Some((&h[4..8], data..data + len))
    })
}

fn animated(b: &[u8]) -> bool {
    use image::AnimationDecoder;
    if b.starts_with(b"GIF8") {
        return has(b, b"NETSCAPE2.0")
            || image::codecs::gif::GifDecoder::new(std::io::Cursor::new(b)).is_ok_and(|d| {
                let mut f = d.into_frames();
                matches!(f.next(), Some(Ok(_))) && f.next().is_some()
            });
    }
    if b.starts_with(b"RIFF") && b.get(8..16) == Some(b"WEBPVP8X") {
        return b.get(20).is_some_and(|f| f & 2 != 0);
    }
    if b.get(4..12) == Some(b"ftypavis") {
        return true;
    }
    png_chunks(b).take_while(|(n, _)| *n != b"IDAT").any(|(n, _)| n == b"acTL")
}

// ---------- what the original says about itself ----------

/// A field that still holds for the edited picture. Its size, its turn, the thumbnail and the
/// camera's private notes (which can hold places and faces) don't.
fn kept(f: &exif::Field) -> bool {
    if f.ifd_num != In::PRIMARY || matches!(f.value, Value::Unknown(..)) {
        return false;
    }
    match f.tag.context() {
        Context::Tiff => [
            Tag::Make,
            Tag::Model,
            Tag::DateTime,
            Tag::Artist,
            Tag::Copyright,
            Tag::ImageDescription,
            Tag::XResolution,
            Tag::YResolution,
            Tag::ResolutionUnit,
        ]
        .contains(&f.tag),
        Context::Exif => ![
            Tag::MakerNote,
            Tag::PixelXDimension,
            Tag::PixelYDimension,
            Tag::ColorSpace,
            Tag::RelatedSoundFile,
            Tag::SubjectArea,
            Tag::SubjectLocation,
            Tag::InteroperabilityIndex,
            Tag::InteroperabilityVersion,
        ]
        .contains(&f.tag),
        _ => false,
    }
}

/// The EXIF block for the new picture, or none when nothing is kept.
fn exif_block(head: &[u8], taken: bool, location: bool) -> Option<Vec<u8>> {
    let x = read_exif(head)?;
    let mut w = exif::experimental::Writer::new();
    let mut n = 0;
    for f in x.fields() {
        let gps = f.ifd_num == In::PRIMARY && f.tag.context() == Context::Gps && !matches!(f.value, Value::Unknown(..));
        if (taken && kept(f)) || (location && gps) {
            w.push_field(f);
            n += 1;
        }
    }
    let mut out = std::io::Cursor::new(Vec::new());
    // A picture that can't keep it is still a picture: the block is left out.
    (n > 0 && w.write(&mut out, false).is_ok() && out.get_ref().len() < 65_000).then(|| out.into_inner())
}

/// `bytes` (a JPEG or PNG the page made) with `block` as its EXIF, in place of whatever it had.
fn with_exif(bytes: &[u8], block: Option<&[u8]>) -> Result<Vec<u8>, String> {
    let bad = || "The picture couldn't be made".to_string();
    let mut out = Vec::with_capacity(bytes.len() + block.map_or(0, |b| b.len() + 32));
    if bytes.starts_with(&[0xff, 0xd8]) {
        out.extend_from_slice(&bytes[..2]);
        if let Some(b) = block {
            out.extend_from_slice(&[0xff, 0xe1]);
            out.extend_from_slice(&((b.len() + 8) as u16).to_be_bytes());
            out.extend_from_slice(b"Exif\0\0");
            out.extend_from_slice(b);
        }
        let mut at = 2;
        loop {
            let m = bytes.get(at..at + 4).ok_or_else(bad)?;
            // Up to the picture itself: from there on it's copied as it is.
            if m[0] != 0xff || !(0xe0..=0xef).contains(&m[1]) {
                out.extend_from_slice(&bytes[at..]);
                return Ok(out);
            }
            let end = at + 2 + usize::from(u16::from_be_bytes([m[2], m[3]]));
            let seg = bytes.get(at..end).ok_or_else(bad)?;
            if !(m[1] == 0xe1 && seg.get(4..10) == Some(b"Exif\0\0")) {
                out.extend_from_slice(seg);
            }
            at = end;
        }
    }
    if !bytes.starts_with(PNG) {
        return Err(bad());
    }
    out.extend_from_slice(PNG);
    for (name, data) in png_chunks(bytes) {
        if name != b"eXIf" {
            out.extend_from_slice(bytes.get(data.start - 8..data.end + 4).ok_or_else(bad)?);
        }
        if let (b"IHDR", Some(b)) = (name, block) {
            out.extend_from_slice(&(b.len() as u32).to_be_bytes());
            let mut crc = flate2::Crc::new();
            crc.update(b"eXIf");
            crc.update(b);
            out.extend_from_slice(b"eXIf");
            out.extend_from_slice(b);
            out.extend_from_slice(&crc.sum().to_be_bytes());
        }
    }
    Ok(out)
}

// ---------- saving ----------

/// Mirrors `PhotoCheck` in photosave.ts.
#[derive(Serialize)]
pub struct PhotoCheck {
    /// The file as it is now, to hand back to `photo_save`; empty when it's gone.
    seen: String,
    /// Names a new picture would get, as JPEG and as PNG.
    jpeg: String,
    png: String,
    /// Why the original can't be replaced, or a picture can't be put beside it.
    fixed: Option<String>,
}

const IPHONE: &str = "Pictures on an iPhone / iPad can't be changed there";

/// What the new picture is called before a free name is found: `lake.heic` → `lake.jpg`.
fn named(name: &str, png: bool) -> String {
    let e = safe::ext(name);
    let stem = if e.is_empty() { name } else { &name[..name.len() - e.len() - 1] };
    match (png, e.as_str()) {
        (true, "png") | (false, "jpg" | "jpeg") => name.to_owned(),
        (true, _) => format!("{stem}.png"),
        (false, _) => format!("{stem}.jpg"),
    }
}

#[tauri::command]
pub async fn photo_check(
    state: State<'_, AppState>,
    account: String,
    container: String,
    key: String,
) -> Result<PhotoCheck, String> {
    let at = Place { account, container, key };
    let name = crate::util::file_name(&at.key);
    if at.local() {
        return tokio::task::spawn_blocking(move || {
            let p = Path::new(&at.key);
            let free = |png| crate::util::file_name(&safe::free_beside(p, &named(&name, png)).to_string_lossy());
            let ro = std::fs::metadata(p).is_ok_and(|m| m.permissions().readonly());
            Ok(PhotoCheck {
                seen: std::fs::read(p).map(|b| safe::token(&b)).unwrap_or_default(),
                jpeg: free(false),
                png: free(true),
                fixed: ro.then(|| "The picture is read-only".into()),
            })
        })
        .await
        .map_err(|e| e.to_string())?;
    }
    let r = state.remote(Some(&at.account))?;
    if matches!(*r, Remote::IPhone(_)) {
        return Ok(PhotoCheck {
            seen: String::new(),
            jpeg: named(&name, false),
            png: named(&name, true),
            fixed: Some(IPHONE.into()),
        });
    }
    let l = safe::stat_remote(&r, &at).await?;
    let free = |png| safe::free_name(&named(&name, png), |n| l.names.contains(&crate::util::nfc(n)));
    Ok(PhotoCheck { jpeg: free(false), png: free(true), seen: l.token.unwrap_or_default(), fixed: None })
}

/// Mirrors `Save` in photosave.ts; sent in a header, the picture itself is the request's body.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Save {
    account: String,
    container: String,
    key: String,
    png: bool,
    taken: bool,
    location: bool,
    /// Over the original, as the user saw it; otherwise a new picture beside it.
    replace: Option<Replace>,
    /// The new picture goes to Downloads on this computer.
    downloads: bool,
}
#[derive(Deserialize)]
struct Replace {
    seen: String,
    old: Old,
}

/// Where the picture is now.
#[derive(Serialize)]
pub struct Saved {
    key: String,
    name: String,
}

/// Writes the picture; null when the original changed since the user was asked: ask again.
#[tauri::command]
pub async fn photo_save(
    app: AppHandle,
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> Result<Option<Saved>, String> {
    let what = request.headers().get("x-photo").and_then(|h| h.to_str().ok()).ok_or("Nothing to save")?;
    let what = percent_encoding::percent_decode_str(what).decode_utf8().map_err(|e| e.to_string())?;
    let what: Save = serde_json::from_str(&what).map_err(|e| e.to_string())?;
    let body = match request.body() {
        tauri::ipc::InvokeBody::Raw(b) => b.clone(),
        tauri::ipc::InvokeBody::Json(v) => serde_json::from_value(v.clone()).map_err(|e| e.to_string())?,
    };
    let head = if what.taken || what.location {
        Src::new(&app, &what.account, &what.container, &what.key)?.read(0, HEAD).await?.0
    } else {
        Vec::new()
    };
    save(&state, what, body, head).await
}

async fn save(state: &AppState, s: Save, body: Vec<u8>, head: Vec<u8>) -> Result<Option<Saved>, String> {
    if body.starts_with(PNG) != s.png {
        return Err(format!("This computer can't make a {} here", if s.png { "PNG" } else { "JPEG" }));
    }
    let bytes = tokio::task::spawn_blocking(move || {
        with_exif(&body, exif_block(&head, s.taken, s.location).as_deref()).map(Arc::new)
    })
    .await
    .map_err(|e| e.to_string())??;
    let at = Place { account: s.account, container: s.container, key: s.key };
    let name = crate::util::file_name(&at.key);
    let rid = uuid::Uuid::new_v4().simple().to_string();
    let saved = |key: String| Saved { name: crate::util::file_name(&key), key };

    if let Some(Replace { seen, old }) = s.replace {
        if named(&name, s.png) != name {
            return Err("The original is in another format: save a new picture instead".into());
        }
        let done = if at.local() {
            let at = at.clone();
            tokio::task::spawn_blocking(move || {
                safe::save_local(safe::store()?, &at, &rid, &bytes, &seen, old, &|_| Ok(()))
            })
            .await
            .map_err(|e| e.to_string())?
        } else {
            let r = state.remote(Some(&at.account))?;
            if matches!(*r, Remote::IPhone(_)) {
                return Err(IPHONE.into());
            }
            safe::save_remote(&r, &at, bytes, None, &seen, old).await.map(|_| ())
        };
        return match done {
            Ok(()) => Ok(Some(saved(at.key))),
            Err(Fail::Changed) => Ok(None),
            Err(Fail::Other(e)) => Err(e),
        };
    }

    let new = named(&name, s.png);
    if s.downloads || at.local() {
        let near = if s.downloads {
            dirs::download_dir().ok_or("No Downloads folder")?.join(&new)
        } else {
            PathBuf::from(&at.key)
        };
        let to = tokio::task::spawn_blocking(move || new_beside(&near, &new, &rid, &bytes))
            .await
            .map_err(|e| e.to_string())??;
        return Ok(Some(saved(to.to_string_lossy().into_owned())));
    }
    let r = state.remote(Some(&at.account))?;
    if matches!(*r, Remote::IPhone(_)) {
        return Err(IPHONE.into());
    }
    let names = safe::stat_remote(&r, &at).await?.names;
    let to = at.sibling(&safe::free_name(&new, |n| names.contains(&crate::util::nfc(n))));
    safe::upload(&r, &to, bytes).await?;
    Ok(Some(saved(to.key)))
}

/// `name` or the next free one beside `near`, whole or not there.
fn new_beside(near: &Path, name: &str, rid: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    for _ in 0..20 {
        let to = safe::free_beside(near, name);
        match safe::save_new_local(&to, rid, bytes) {
            // Taken since we looked: the next one.
            Err(e) if e == TAKEN || std::fs::symlink_metadata(&to).is_ok() => continue,
            r => return r.map(|_| to),
        }
    }
    Err(TAKEN.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use exif::{Field, Rational};

    fn picture(png: bool) -> Vec<u8> {
        let mut out = std::io::Cursor::new(Vec::new());
        let f = if png { image::ImageFormat::Png } else { image::ImageFormat::Jpeg };
        image::DynamicImage::new_rgb8(8, 6).write_to(&mut out, f).unwrap();
        out.into_inner()
    }

    /// A camera's EXIF: a date, a place, a turn, the camera's private notes.
    fn camera() -> Vec<u8> {
        let ascii = |s: &str| Value::Ascii(vec![s.as_bytes().to_vec()]);
        let f = |tag, value| Field { tag, ifd_num: In::PRIMARY, value };
        let deg = |d| Value::Rational(vec![Rational::from((d, 1)), Rational::from((0, 1)), Rational::from((0, 1))]);
        let fields = [
            f(Tag::Make, ascii("Acme")),
            f(Tag::Orientation, Value::Short(vec![6])),
            f(Tag::XResolution, Value::Rational(vec![Rational::from((300, 1))])),
            f(Tag::ResolutionUnit, Value::Short(vec![2])),
            f(Tag::DateTimeOriginal, ascii("2026:12:01 10:20:30")),
            f(Tag::MakerNote, Value::Undefined(b"secret".to_vec(), 0)),
            f(Tag::PixelXDimension, Value::Long(vec![4000])),
            f(Tag::GPSLatitudeRef, ascii("N")),
            f(Tag::GPSLatitude, deg(10)),
        ];
        let mut w = exif::experimental::Writer::new();
        fields.iter().for_each(|f| w.push_field(f));
        let mut out = std::io::Cursor::new(Vec::new());
        w.write(&mut out, true).unwrap();
        with_exif(&picture(false), Some(out.get_ref())).unwrap()
    }

    #[test]
    fn keeps_what_the_user_keeps() {
        let cam = camera();
        assert_eq!(info(&cam), PhotoInfo { dpi: 300.0, animated: false, hdr: false, taken: true, location: true });
        for png in [false, true] {
            for (taken, location) in [(true, false), (false, true), (true, true), (false, false)] {
                let block = exif_block(&cam, taken, location);
                assert_eq!(block.is_some(), taken || location);
                let out = with_exif(&picture(png), block.as_deref()).unwrap();
                assert!(image::load_from_memory(&out).is_ok());
                let x = read_exif(&out).filter(|x| x.fields().len() > 0);
                let get = |t| x.as_ref().and_then(|x| x.get_field(t, In::PRIMARY)).is_some();
                assert_eq!((get(Tag::Make), get(Tag::DateTimeOriginal)), (taken, taken));
                assert_eq!(get(Tag::GPSLatitude), location);
                assert!(!get(Tag::Orientation) && !get(Tag::MakerNote) && !get(Tag::PixelXDimension));
                assert!(!has(&out, b"secret"));
                // Again over it: replaced, not added.
                assert_eq!(with_exif(&out, block.as_deref()).unwrap(), out);
            }
        }
        assert!(with_exif(b"nope", None).is_err());
        assert!(with_exif(&[0xff, 0xd8, 0xff, 0xe0, 0xff], None).is_err());
    }

    #[test]
    fn names_and_new_files() {
        assert_eq!(named("lake.JPG", false), "lake.JPG");
        assert_eq!(named("lake.heic", false), "lake.jpg");
        assert_eq!(named("a.b.webp", true), "a.b.png");
        assert_eq!(named("noext", true), "noext.png");
        let d = std::env::temp_dir().join(format!("nx-photo-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&d).unwrap();
        let near = d.join("lake.jpg");
        std::fs::write(&near, b"original").unwrap();
        for want in ["lake (2).jpg", "lake (3).jpg"] {
            let to = new_beside(&near, "lake.jpg", "rid", b"new").unwrap();
            assert_eq!(to, d.join(want));
        }
        assert_eq!(std::fs::read(&near).unwrap(), b"original");
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 3);
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn knows_a_moving_picture() {
        use image::{Delay, Frame, RgbaImage, codecs::gif::GifEncoder};
        let gif = |n| {
            let mut out = Vec::new();
            let mut e = GifEncoder::new(&mut out);
            for _ in 0..n {
                e.encode_frame(Frame::from_parts(RgbaImage::new(4, 4), 0, 0, Delay::from_numer_denom_ms(100, 1)))
                    .unwrap();
            }
            drop(e);
            out
        };
        assert!(!animated(&gif(1)));
        assert!(animated(&gif(2)));
        assert!(!animated(&picture(true)));
        assert!(!animated(&picture(false)));
    }
}
