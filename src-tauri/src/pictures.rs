//! Pictures the webview can't show everywhere, decoded here: AVIF (heifer: pure Rust, no unsafe code)
//! and TIFF (the `image` crate), besides the JPEG / PNG / WebP / GIF it always read. HEIC goes to the
//! system's own decoder (heicsys.rs; ImageIO on macOS): NoExplorer's builds carry no HEVC decoder,
//! for its patents (ADR-084). The `bundled-hevc` feature puts heifer's in, for your own builds.
//! Used for the full picture (`nxr://…/~img/`, thumbs.rs `full`) and for grid thumbnails where
//! ImageIO doesn't exist.
//!
//! The files are untrusted, and release builds abort on a panic *and* on a failed allocation, so
//! every size is checked before anything is allocated for it: `image` itself allocates whatever a
//! header claims (a damaged TIFF asked for 2 TB while fuzzing this).
//!
//! Orientation is applied exactly once: HEIF / AVIF by their own `irot` / `imir` (their EXIF tag is
//! only a copy, and readers must ignore it), everything else by EXIF.

use std::io::Cursor;
use std::sync::{Mutex, PoisonError};

use image::{DynamicImage, ImageDecoder, ImageEncoder, ImageReader, RgbImage, RgbaImage};

/// The biggest file read for a full picture.
pub const MAX_BYTES: u64 = 100 << 20;
const MAX_PIXELS: u64 = 120_000_000;
/// The decoded buffer: `MAX_PIXELS` with 4 bytes each (a 16-bit picture reaches it earlier).
const MAX_BUFFER: u64 = MAX_PIXELS * 4;
/// Pictures over this many pixels are decoded one at a time: each takes hundreds of MB.
const BIG_PIXELS: u64 = 40_000_000;
static BIG: Mutex<()> = Mutex::new(());
/// Threads for one HEIC / AVIF (its tiles): several pictures may be decoding at once.
const THREADS: usize = 4;

/// A decoded picture, upright.
pub struct Picture {
    pub img: DynamicImage,
    /// The colour profile its RGB values are in; `None` = sRGB.
    icc: Option<Vec<u8>>,
}

/// HEIC, HEIF or AVIF: an ISO file whose brands name a picture (MP4 videos start the same way).
fn is_heif(src: &[u8]) -> bool {
    const BRANDS: [&[u8; 4]; 12] =
        [b"heic", b"heix", b"heim", b"heis", b"hevc", b"hevx", b"hevm", b"hevs", b"mif1", b"msf1", b"avif", b"avis"];
    if src.get(4..8) != Some(b"ftyp") {
        return false;
    }
    let len = u32::from_be_bytes([src[0], src[1], src[2], src[3]]) as usize;
    let end = len.clamp(8, 256).min(src.len());
    // The major brand, its version (never a brand), then the compatible ones.
    src[8..end].as_chunks().0.iter().any(|b| BRANDS.contains(&b))
}

pub fn unreadable(e: impl std::fmt::Display) -> String {
    format!("Can't read this picture: {e}")
}

pub fn pixels_ok(w: u32, h: u32) -> Result<u64, String> {
    let px = u64::from(w) * u64::from(h);
    if px > MAX_PIXELS {
        return Err(format!(
            "This picture is too big to show here: {} megapixels (the limit is {})",
            px / 1_000_000,
            MAX_PIXELS / 1_000_000
        ));
    }
    Ok(px)
}

/// Width × height as shown, when the file's header says and it's within the limits.
fn heif_pixels(src: &[u8]) -> Result<u64, String> {
    let info = heifer::read_info(src).map_err(unreadable)?;
    pixels_ok(info.width, info.height)
}

/// Refuses a picture over the size limits before the system's own decoder gets it. One whose header
/// isn't understood here passes: the decoder decides.
#[cfg(target_os = "macos")]
pub fn check_size(src: &[u8]) -> Result<(), String> {
    let dims = if is_heif(src) {
        heifer::read_info(src).ok().map(|i| (i.width, i.height))
    } else {
        ImageReader::new(Cursor::new(src)).with_guessed_format().ok().and_then(|r| r.into_dimensions().ok())
    };
    dims.map_or(Ok(()), |(w, h)| pixels_ok(w, h).map(|_| ()))
}

/// Coded with HEVC, as HEIC pictures are (a HEIF file may hold AV1 or JPEG instead).
#[cfg(not(feature = "bundled-hevc"))]
fn is_hevc(src: &[u8]) -> bool {
    match heifer::HeifFile::parse(src) {
        Ok(f) => f.items.iter().any(|i| &i.item_type.0 == b"hvc1"),
        Err(_) => heifer::read_info(src).is_ok_and(|i| matches!(&i.item_type.0, b"hvc1" | b"hev1")),
    }
}

/// Whether HEIC can be read on this computer; an error says what's missing.
pub fn heic_ready() -> Result<(), String> {
    #[cfg(all(not(target_os = "macos"), not(feature = "bundled-hevc")))]
    crate::heicsys::ready()?;
    Ok(())
}

/// A HEIC through the system's decoder, with the colour profile the file carries.
#[cfg(not(feature = "bundled-hevc"))]
fn system_heic(src: &[u8], fit: Option<u32>) -> Result<Picture, String> {
    #[cfg(target_os = "macos")]
    {
        // ImageIO was asked before this (thumbs.rs) and refused it.
        let _ = (src, fit);
        Err(unreadable("macOS can't decode it"))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let img = crate::heicsys::decode(src, fit)?;
        let icc = heifer::HeifFile::parse(src)
            .ok()
            .and_then(|f| f.icc_profile(f.primary_id).ok().flatten().map(<[u8]>::to_vec))
            .filter(|p| p.get(16..20) == Some(b"RGB "));
        Ok(Picture { img, icc })
    }
}

/// Turns and mirrors a picture the way its file says (`irot`, `imir`, in their order), for a decoder
/// that leaves that to its caller.
#[cfg(any(test, all(not(target_os = "macos"), not(feature = "bundled-hevc"))))]
pub fn turned_as_told(mut img: DynamicImage, src: &[u8]) -> DynamicImage {
    use heifer_isobmff::boxes::Property;
    let Ok(file) = heifer::HeifFile::parse(src) else { return img };
    let Ok(props) = file.item_properties(file.primary_id) else { return img };
    for p in props {
        img = match p {
            // Quarter turns counter-clockwise.
            Property::Rotation(1) => img.rotate270(),
            Property::Rotation(2) => img.rotate180(),
            Property::Rotation(3) => img.rotate90(),
            Property::Mirror(true) => img.flipv(),
            Property::Mirror(false) => img.fliph(),
            _ => img,
        };
    }
    img
}

/// A stored small copy with the picture's own shape: else it isn't turned like it, or is letterboxed.
pub fn same_shape(tw: u32, th: u32, w: u32, h: u32) -> bool {
    let [tw, th, w, h] = [tw, th, w, h].map(f64::from);
    (tw * h - th * w).abs() <= 0.03 * th * w
}

fn heif_options() -> heifer::Options {
    // Colours are converted to sRGB (iPhone photos are Display P3): what's made of them has no
    // profile. One that can't be converted keeps its own values rather than failing.
    heifer::Options::new().with_max_threads(THREADS).with_max_pixels(MAX_PIXELS).with_fallback_to_coded_color(true)
}

fn heif_image(i: heifer::Image<u8>) -> Result<DynamicImage, String> {
    let (w, h) = (i.width, i.height);
    let img = if i.has_alpha {
        RgbaImage::from_raw(w, h, i.data).map(DynamicImage::ImageRgba8)
    } else {
        RgbImage::from_raw(w, h, i.into_rgb8()).map(DynamicImage::ImageRgb8)
    };
    img.ok_or_else(|| "Can't read this picture: its size doesn't match its pixels".into())
}

/// Everything the `image` crate reads, upright.
fn read(src: &[u8]) -> Result<Picture, String> {
    let mut dec = ImageReader::new(Cursor::new(src))
        .with_guessed_format()
        .map_err(unreadable)?
        .into_decoder()
        .map_err(unreadable)?;
    let (w, h) = dec.dimensions();
    let px = pixels_ok(w, h)?;
    if dec.total_bytes() > MAX_BUFFER {
        return Err("This picture is too big to show here".into());
    }
    let _one = (px > BIG_PIXELS).then(|| BIG.lock().unwrap_or_else(PoisonError::into_inner));
    let orientation = dec.orientation().unwrap_or(image::metadata::Orientation::NoTransforms);
    // Only an RGB profile describes what comes out (a CMYK file is converted, its profile isn't).
    let icc = dec.icc_profile().ok().flatten().filter(|p| p.get(16..20) == Some(b"RGB "));
    let mut img = DynamicImage::from_decoder(dec).map_err(unreadable)?;
    img.apply_orientation(orientation);
    Ok(Picture { img, icc })
}

/// The whole picture, upright.
pub fn decode(src: &[u8]) -> Result<Picture, String> {
    Ok(opaque(if is_heif(src) {
        let px = heif_pixels(src)?;
        let _one = (px > BIG_PIXELS).then(|| BIG.lock().unwrap_or_else(PoisonError::into_inner));
        #[cfg(not(feature = "bundled-hevc"))]
        if is_hevc(src) {
            return system_heic(src, None).map(opaque);
        }
        let i = heifer::decode_srgb_rgba8(src, &heif_options()).map_err(unreadable)?;
        Picture { img: heif_image(i)?, icc: None }
    } else {
        read(src)?
    }))
}

/// An alpha channel that hides nothing would make a slow, many times bigger PNG.
fn opaque(mut p: Picture) -> Picture {
    if p.img.color().has_alpha() && p.img.to_rgba8().pixels().all(|x| x[3] == 255) {
        p.img = DynamicImage::ImageRgb8(p.img.into_rgb8());
    }
    p
}

/// The picture made to fit `size` × `size`, upright.
pub fn small(src: &[u8], size: u32) -> Result<Picture, String> {
    let fitted = |p: Picture| Picture { img: p.img.thumbnail(size, size), icc: p.icc };
    if !is_heif(src) {
        return Ok(fitted(read(src)?));
    }
    let info = heifer::read_info(src).map_err(unreadable)?;
    let px = pixels_ok(info.width, info.height)?;
    #[cfg(not(feature = "bundled-hevc"))]
    if is_hevc(src) {
        let _one = (px > BIG_PIXELS).then(|| BIG.lock().unwrap_or_else(PoisonError::into_inner));
        return Ok(opaque(fitted(system_heic(src, Some(size))?)));
    }
    // Phones store a small copy (iPhone: 320 × 240): under a millisecond instead of the whole photo.
    // Used when it's big enough and has the picture's shape.
    if let Ok(Some(t)) = heifer::decode_thumbnail_srgb_rgba8(src, &heif_options().with_max_pixels(4_000_000))
        && t.width.max(t.height) >= size
        && same_shape(t.width, t.height, info.width, info.height)
    {
        return Ok(fitted(Picture { img: heif_image(t)?, icc: None }));
    }
    // Tiles are scaled as they're decoded, so a big photo never sits in memory whole.
    let _one = (px > BIG_PIXELS).then(|| BIG.lock().unwrap_or_else(PoisonError::into_inner));
    let opts =
        heifer::PreviewOptions::new(size, size).with_decode_options(heif_options()).with_max_canvas_pixels(MAX_PIXELS);
    Ok(Picture { img: heif_image(heifer::decode_preview_rgba8(src, &opts).map_err(unreadable)?)?, icc: None })
}

/// A JPEG, or a PNG when the picture has transparency, with its colour profile.
pub fn encode(p: Picture, quality: u8) -> Result<Vec<u8>, String> {
    let e = |e: image::ImageError| e.to_string();
    let mut out = vec![];
    if p.img.color().has_alpha() {
        let mut enc = image::codecs::png::PngEncoder::new(&mut out);
        if let Some(icc) = p.icc {
            let _ = enc.set_icc_profile(icc);
        }
        p.img.into_rgba8().write_with_encoder(enc).map_err(e)?;
    } else {
        let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, quality);
        if let Some(icc) = p.icc {
            let _ = enc.set_icc_profile(icc);
        }
        p.img.into_rgb8().write_with_encoder(enc).map_err(e)?;
    }
    Ok(out)
}

/// A camera's stored preview turned by the main picture's EXIF orientation `o` (1–8), as a JPEG. One
/// that's upright already is passed on untouched.
pub fn turned(jpg: Vec<u8>, o: u32, quality: u8) -> Result<Vec<u8>, String> {
    use image::metadata::Orientation;
    let turn = u8::try_from(o).ok().and_then(Orientation::from_exif).unwrap_or(Orientation::NoTransforms);
    if turn == Orientation::NoTransforms {
        return Ok(jpg);
    }
    let mut dec =
        ImageReader::with_format(Cursor::new(&jpg), image::ImageFormat::Jpeg).into_decoder().map_err(unreadable)?;
    let (w, h) = dec.dimensions();
    pixels_ok(w, h)?;
    let icc = dec.icc_profile().ok().flatten().filter(|p| p.get(16..20) == Some(b"RGB "));
    let mut img = DynamicImage::from_decoder(dec).map_err(unreadable)?;
    img.apply_orientation(turn);
    encode(Picture { img, icc }, quality)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageFormat, Rgb, Rgba};

    // Made with macOS `sips` from drawn quadrants: red, green / blue, yellow.
    /// 1100 × 601 in six tiles, turned: `irot` *and* the EXIF tag 6 say "rotate 90° clockwise".
    const GRID: &[u8] = include_bytes!("../testdata/grid6.heic");
    /// 64 × 48, the red quadrant transparent.
    const CLEAR: &[u8] = include_bytes!("../testdata/clear.heic");
    /// 64 × 48, 10 bits a sample.
    const TEN: &[u8] = include_bytes!("../testdata/ten.heic");
    const AVIF: &[u8] = include_bytes!("../testdata/small.avif");

    const RED: [u8; 3] = [220, 40, 40];
    const GREEN: [u8; 3] = [40, 180, 60];
    const BLUE: [u8; 3] = [50, 60, 210];
    const YELLOW: [u8; 3] = [230, 210, 50];

    /// The colours in the middle of the quadrants: top left, top right, bottom left, bottom right.
    fn quadrants(img: &DynamicImage, want: [[u8; 3]; 4]) {
        let img = img.to_rgb8();
        let (w, h) = img.dimensions();
        for (i, want) in want.into_iter().enumerate() {
            let (x, y) = (w / 4 + (i as u32 % 2) * w / 2, h / 4 + (i as u32 / 2) * h / 2);
            let got = img.get_pixel(x, y).0;
            assert!(got.iter().zip(want).all(|(a, b)| a.abs_diff(b) <= 8), "quadrant {i}: {got:?}, not {want:?}");
        }
    }

    fn drawn(w: u32, h: u32) -> RgbImage {
        RgbImage::from_fn(w, h, |x, y| {
            Rgb(match (x < w / 2, y < h / 2) {
                (true, true) => RED,
                (false, true) => GREEN,
                (true, false) => BLUE,
                (false, false) => YELLOW,
            })
        })
    }

    fn tiff(img: &DynamicImage) -> Vec<u8> {
        let mut b = Cursor::new(vec![]);
        img.write_to(&mut b, ImageFormat::Tiff).unwrap();
        b.into_inner()
    }

    /// What a decoder that doesn't turn pictures would give, turned as the file says.
    #[test]
    fn pictures_are_turned_as_the_file_says() {
        let p = turned_as_told(DynamicImage::ImageRgb8(drawn(110, 60)), GRID);
        assert_eq!((p.width(), p.height()), (60, 110));
        quadrants(&p, [BLUE, RED, YELLOW, GREEN]);
        assert!(same_shape(320, 240, 4032, 3024) && !same_shape(320, 240, 3024, 4032));
    }

    /// Builds we release: HEVC is recognised and never decoded by code of ours.
    #[cfg(not(feature = "bundled-hevc"))]
    #[test]
    fn hevc_is_left_to_the_system() {
        assert!(is_hevc(GRID) && is_hevc(CLEAR) && is_hevc(TEN) && !is_hevc(AVIF));
        assert!(heifer::decode_srgb_rgba8(GRID, &heif_options()).is_err());
    }

    #[cfg(feature = "bundled-hevc")]
    #[test]
    fn heic_tiles_are_put_together_and_turned_once() {
        let p = decode(GRID).unwrap();
        assert_eq!((p.img.width(), p.img.height()), (601, 1100));
        quadrants(&p.img, [BLUE, RED, YELLOW, GREEN]);
        let s = small(GRID, 256).unwrap().img;
        assert_eq!(s.height(), 256);
        assert!((139..=141).contains(&s.width()), "{}", s.width());
        quadrants(&s, [BLUE, RED, YELLOW, GREEN]);
        // As a JPEG: the pixels are upright and nothing asks for another turn.
        let jpg = encode(p, 92).unwrap();
        let back = decode(&jpg).unwrap();
        assert_eq!((back.img.width(), back.img.height()), (601, 1100));
    }

    #[cfg(feature = "bundled-hevc")]
    #[test]
    fn heic_transparency_and_ten_bits() {
        let p = decode(CLEAR).unwrap();
        let rgba = p.img.to_rgba8();
        assert_eq!(rgba.dimensions(), (64, 48));
        assert!(rgba.get_pixel(10, 10)[3] < 8 && rgba.get_pixel(50, 40)[3] > 247);
        assert!(encode(p, 92).unwrap().starts_with(b"\x89PNG"));
        assert_eq!(heifer::read_info(TEN).unwrap().bit_depth, 10);
        quadrants(&decode(TEN).unwrap().img, [RED, GREEN, BLUE, YELLOW]);
    }

    #[test]
    fn avif_pixels_and_rotation() {
        let p = decode(AVIF).unwrap();
        assert_eq!((p.img.width(), p.img.height()), (64, 48));
        quadrants(&p.img, [RED, GREEN, BLUE, YELLOW]);
        // The same file saying "a quarter turn counter-clockwise".
        let mut turned = AVIF.to_vec();
        let at = turned.windows(4).position(|w| w == b"irot").unwrap() + 4;
        turned[at] = 1;
        let p = decode(&turned).unwrap();
        assert_eq!((p.img.width(), p.img.height()), (48, 64));
        quadrants(&p.img, [GREEN, YELLOW, RED, BLUE]);
    }

    #[test]
    fn tiff_pixels_orientation_and_depth() {
        let img = DynamicImage::ImageRgb8(drawn(80, 40));
        let mut t = tiff(&img);
        assert_eq!(decode(&t).unwrap().img.to_rgb8(), img.to_rgb8());
        // 16 bits a sample; an alpha channel that hides nothing isn't kept.
        quadrants(&decode(&tiff(&img.to_rgb16().into())).unwrap().img, [RED, GREEN, BLUE, YELLOW]);
        assert!(!decode(&tiff(&img.to_rgba8().into())).unwrap().img.color().has_alpha());
        let clear = image::RgbaImage::from_pixel(9, 9, Rgba([1, 2, 3, 0]));
        assert!(decode(&tiff(&clear.into())).unwrap().img.color().has_alpha());
        // "Rotate 90° clockwise", written over a tag we don't need (ResolutionUnit, 0x0128).
        let ifd = u32::from_le_bytes(t[4..8].try_into().unwrap()) as usize;
        let n = usize::from(u16::from_le_bytes([t[ifd], t[ifd + 1]]));
        let e = (0..n).map(|i| ifd + 2 + i * 12).find(|&e| t[e..e + 2] == [0x28, 0x01]).unwrap();
        t[e..e + 12].copy_from_slice(&[0x12, 0x01, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0]);
        let p = decode(&t).unwrap();
        assert_eq!((p.img.width(), p.img.height()), (40, 80));
        quadrants(&p.img, [BLUE, RED, YELLOW, GREEN]);
    }

    #[test]
    fn stored_previews_are_turned() {
        let mut jpg = vec![];
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpg, 95).encode_image(&drawn(80, 40)).unwrap();
        assert_eq!(turned(jpg.clone(), 1, 92).unwrap(), jpg);
        let t = decode(&turned(jpg, 8, 92).unwrap()).unwrap();
        assert_eq!((t.img.width(), t.img.height()), (40, 80));
        quadrants(&t.img, [GREEN, YELLOW, RED, BLUE]);
        assert!(turned(b"\xFF\xD8 no".to_vec(), 6, 92).is_err());
    }

    #[test]
    fn damaged_files_are_errors() {
        for src in [GRID, CLEAR, TEN, AVIF, &tiff(&drawn(40, 40).into())] {
            for cut in (0..src.len()).step_by(src.len() / 40 + 1) {
                assert!(decode(&src[..cut]).is_err() || cut > src.len() / 2, "cut at {cut}");
                let _ = small(&src[..cut], 256);
                // One damaged byte: a wrong picture or an error, never a panic.
                let mut b = src.to_vec();
                b[cut] ^= 0xFF;
                let _ = decode(&b);
            }
        }
        assert!(decode(b"").is_err() && decode(b"not a picture").is_err());
        // A video is an ISO file too.
        assert!(!is_heif(b"\0\0\0\x18ftypmp42\0\0\0\0isommp42"));
    }

    #[test]
    fn huge_sizes_are_refused_before_allocating() {
        // A TIFF that says it's 60,000 × 60,000 (width, height and rows per strip, LONG).
        let mut t = tiff(&drawn(40, 40).into());
        let ifd = u32::from_le_bytes(t[4..8].try_into().unwrap()) as usize;
        let n = usize::from(u16::from_le_bytes([t[ifd], t[ifd + 1]]));
        for e in (0..n).map(|i| ifd + 2 + i * 12) {
            if matches!(t[e..e + 2], [0x00 | 0x01 | 0x16, 0x01]) {
                t[e + 2..e + 12].copy_from_slice(&[4, 0, 1, 0, 0, 0, 0x60, 0xEA, 0, 0]);
            }
        }
        let err = decode(&t).map(|_| ()).unwrap_err();
        assert!(err.contains("3600 megapixels"), "{err}");
        // An AVIF whose `ispe` says the same.
        let mut a = AVIF.to_vec();
        let at = a.windows(4).position(|w| w == b"ispe").unwrap() + 8;
        a[at..at + 8].copy_from_slice(&[0, 0, 0xEA, 0x60, 0, 0, 0xEA, 0x60]);
        assert!(decode(&a).map(|_| ()).unwrap_err().contains("megapixels"));
    }
}
