//! HEIC with the decoder this computer has (ADR-084): Windows' imaging component (WIC) with Microsoft's
//! HEIF and HEVC extensions, or Linux's libheif. NoExplorer's own builds carry no HEVC decoder (patents);
//! macOS has ImageIO (thumbs.rs). Nothing is linked or bundled: without a decoder the viewer says what
//! to install.
//!
//! What a system does with a turned picture isn't documented everywhere, so the first use decodes a
//! known one: that tells whether there's a decoder at all, and whether it turns pictures itself.

use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use image::{DynamicImage, RgbaImage};

/// 1100 × 601 stored, 601 × 1100 shown (`irot`).
const KNOWN: &[u8] = include_bytes!("../testdata/grid6.heic");
/// A missing decoder is looked for again after this long: it may have been installed since.
const AGAIN: Duration = Duration::from_secs(10);

/// What's missing. The page looks for these words (viewer.ts `failCard`).
#[derive(Clone, Copy, Debug, PartialEq)]
enum Missing {
    Heif,
    Hevc,
}

impl Missing {
    fn say(self) -> String {
        let part = if self == Self::Heif { "HEIF" } else { "HEVC" };
        format!("This computer has no HEIC decoder ({part})")
    }
}

/// Where a decode stopped: before the file was open as a picture, or at its pixels.
#[derive(Debug)]
enum Stop {
    Open(String),
    Pixels(String),
}

#[derive(Clone, Copy)]
enum State {
    /// Works; `true` = it turns pictures the way the file says.
    Ready(bool),
    Without(Missing, Instant),
}
static STATE: Mutex<Option<State>> = Mutex::new(None);

/// Whether HEIC can be read here, and whether the decoder turns pictures itself.
pub fn ready() -> Result<bool, String> {
    let mut state = STATE.lock().unwrap_or_else(PoisonError::into_inner);
    match *state {
        Some(State::Ready(turns)) => return Ok(turns),
        Some(State::Without(m, at)) if at.elapsed() < AGAIN => return Err(m.say()),
        _ => {}
    }
    let missing = match sys::decode(KNOWN, None) {
        Ok(p) => {
            let turns = p.height() > p.width();
            *state = Some(State::Ready(turns));
            return Ok(turns);
        }
        Err(Stop::Open(e)) => {
            crate::diag::log("heic", &format!("no HEIF decoder: {e}"));
            Missing::Heif
        }
        Err(Stop::Pixels(e)) => {
            crate::diag::log("heic", &format!("no HEVC decoder: {e}"));
            Missing::Hevc
        }
    };
    *state = Some(State::Without(missing, Instant::now()));
    Err(missing.say())
}

/// The picture, upright; with `fit`, possibly smaller (never under `fit` on its longest side unless
/// the picture is).
pub fn decode(src: &[u8], fit: Option<u32>) -> Result<DynamicImage, String> {
    let turns = ready()?;
    let img = sys::decode(src, fit).map_err(|(Stop::Open(e) | Stop::Pixels(e))| crate::pictures::unreadable(e))?;
    let img = DynamicImage::ImageRgba8(img);
    Ok(if turns { img } else { crate::pictures::turned_as_told(img, src) })
}

/// Checked before memory is asked for: the header may claim anything.
fn size_ok(w: u32, h: u32) -> Result<(), Stop> {
    crate::pictures::pixels_ok(w, h).map(|_| ()).map_err(Stop::Pixels)
}

#[cfg(windows)]
mod sys {
    use windows::Win32::Graphics::Imaging::{
        CLSID_WICImagingFactory, GUID_WICPixelFormat32bppRGBA, IWICBitmapSource, IWICImagingFactory,
        WICBitmapInterpolationModeFant, WICConvertBitmapSource, WICDecodeMetadataCacheOnDemand,
    };
    use windows::Win32::System::Com::{
        CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoUninitialize,
    };
    use windows::core::{Error, Interface};

    use super::{RgbaImage, Stop, size_ok};

    /// COM on this thread for as long as it lives. A thread that already has it another way keeps that.
    struct Com(bool);
    impl Com {
        fn start() -> Self {
            // SAFETY: no reserved argument; balanced by `drop` when it succeeded.
            Self(unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok())
        }
    }
    impl Drop for Com {
        fn drop(&mut self) {
            if self.0 {
                // SAFETY: pairs the successful CoInitializeEx on this thread.
                unsafe { CoUninitialize() }
            }
        }
    }

    pub fn decode(src: &[u8], fit: Option<u32>) -> Result<RgbaImage, Stop> {
        let open = |e: Error| Stop::Open(e.to_string());
        let pixels = |e: Error| Stop::Pixels(e.to_string());
        let _com = Com::start(); // dropped after every object below
        // SAFETY: plain COM calls on objects made here; `src` outlives the stream that reads it, and
        // CopyPixels gets the buffer's own length.
        unsafe {
            let wic: IWICImagingFactory =
                CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER).map_err(open)?;
            let stream = wic.CreateStream().map_err(open)?;
            stream.InitializeFromMemory(src).map_err(open)?;
            let dec =
                wic.CreateDecoderFromStream(&stream, std::ptr::null(), WICDecodeMetadataCacheOnDemand).map_err(open)?;
            let frame = dec.GetFrame(0).map_err(pixels)?;
            let (mut w, mut h) = (0, 0);
            frame.GetSize(&mut w, &mut h).map_err(pixels)?;
            size_ok(w, h)?;
            let mut pic: IWICBitmapSource =
                WICConvertBitmapSource(&GUID_WICPixelFormat32bppRGBA, &frame).map_err(pixels)?;
            if let Some(fit) = fit.filter(|&f| f < w.max(h)) {
                let side = |a: u32| (u64::from(a) * u64::from(fit) / u64::from(w.max(h))).max(1) as u32;
                (w, h) = (side(w), side(h));
                let small = wic.CreateBitmapScaler().map_err(pixels)?;
                small.Initialize(&pic, w, h, WICBitmapInterpolationModeFant).map_err(pixels)?;
                pic = small.cast().map_err(pixels)?;
            }
            let mut out = vec![0; w as usize * h as usize * 4];
            pic.CopyPixels(std::ptr::null(), w * 4, &mut out).map_err(pixels)?;
            RgbaImage::from_raw(w, h, out).ok_or_else(|| Stop::Pixels("its size doesn't match its pixels".into()))
        }
    }
}

/// libheif, loaded when the first HEIC is read: not a dependency of the package, so the app runs
/// without it. The calls used are the same since libheif 1.3 (2018).
#[cfg(target_os = "linux")]
mod sys {
    use std::ffi::{CStr, c_char, c_int, c_void};
    use std::ptr::{null, null_mut};
    use std::sync::OnceLock;

    use super::{RgbaImage, Stop, size_ok};

    #[repr(C)]
    struct HeifError {
        code: c_int,
        sub: c_int,
        message: *const c_char,
    }
    impl HeifError {
        fn ok(self) -> Result<(), String> {
            if self.code == 0 {
                return Ok(());
            }
            if self.message.is_null() {
                return Err(format!("libheif error {}.{}", self.code, self.sub));
            }
            // SAFETY: libheif's messages are NUL-terminated and live as long as the library.
            Err(unsafe { CStr::from_ptr(self.message) }.to_string_lossy().into_owned())
        }
    }

    const HEVC: c_int = 1; // heif_compression_HEVC
    const RGB: c_int = 1; // heif_colorspace_RGB
    const RGBA: c_int = 11; // heif_chroma_interleaved_RGBA
    const INTERLEAVED: c_int = 10; // heif_channel_interleaved

    type Obj = *mut c_void;
    /// The functions used, by their C names.
    struct Lib {
        context_alloc: unsafe extern "C" fn() -> Obj,
        context_free: unsafe extern "C" fn(Obj),
        read_memory: unsafe extern "C" fn(Obj, *const c_void, usize, *const c_void) -> HeifError,
        primary: unsafe extern "C" fn(Obj, *mut Obj) -> HeifError,
        handle_release: unsafe extern "C" fn(Obj),
        handle_width: unsafe extern "C" fn(Obj) -> c_int,
        handle_height: unsafe extern "C" fn(Obj) -> c_int,
        thumb_ids: unsafe extern "C" fn(Obj, *mut u32, c_int) -> c_int,
        thumb: unsafe extern "C" fn(Obj, u32, *mut Obj) -> HeifError,
        decode: unsafe extern "C" fn(Obj, *mut Obj, c_int, c_int, *const c_void) -> HeifError,
        image_release: unsafe extern "C" fn(Obj),
        image_width: unsafe extern "C" fn(Obj, c_int) -> c_int,
        image_height: unsafe extern "C" fn(Obj, c_int) -> c_int,
        plane: unsafe extern "C" fn(Obj, c_int, *mut c_int) -> *const u8,
        have_decoder: unsafe extern "C" fn(c_int) -> c_int,
    }

    // Each transmute's target is written once, as the field's type.
    #[allow(clippy::missing_transmute_annotations)]
    fn load() -> Option<Lib> {
        // SAFETY: a library name and flags; the handle is never closed, so the functions stay valid.
        let lib = unsafe { libc::dlopen(c"libheif.so.1".as_ptr(), libc::RTLD_NOW | libc::RTLD_LOCAL) };
        if lib.is_null() {
            return None;
        }
        // SAFETY: each name is looked up in libheif, and its field above has that function's C type.
        macro_rules! f {
            ($name:literal) => {{
                let p = unsafe { libc::dlsym(lib, $name.as_ptr()) };
                if p.is_null() {
                    return None;
                }
                unsafe { std::mem::transmute::<*mut c_void, _>(p) }
            }};
        }
        // Since 1.13: loads the decoder plugins (Debian and Ubuntu package them one by one).
        // SAFETY: as above; NULL = default settings.
        unsafe {
            let init = libc::dlsym(lib, c"heif_init".as_ptr());
            if !init.is_null() {
                let init: unsafe extern "C" fn(*const c_void) -> HeifError = std::mem::transmute(init);
                let _ = init(null()).ok();
            }
        }
        Some(Lib {
            context_alloc: f!(c"heif_context_alloc"),
            context_free: f!(c"heif_context_free"),
            read_memory: f!(c"heif_context_read_from_memory_without_copy"),
            primary: f!(c"heif_context_get_primary_image_handle"),
            handle_release: f!(c"heif_image_handle_release"),
            handle_width: f!(c"heif_image_handle_get_width"),
            handle_height: f!(c"heif_image_handle_get_height"),
            thumb_ids: f!(c"heif_image_handle_get_list_of_thumbnail_IDs"),
            thumb: f!(c"heif_image_handle_get_thumbnail"),
            decode: f!(c"heif_decode_image"),
            image_release: f!(c"heif_image_release"),
            image_width: f!(c"heif_image_get_width"),
            image_height: f!(c"heif_image_get_height"),
            plane: f!(c"heif_image_get_plane_readonly"),
            have_decoder: f!(c"heif_have_decoder_for_format"),
        })
    }

    /// The library once found; looked for again while it isn't there.
    fn lib() -> Option<&'static Lib> {
        static LIB: OnceLock<Lib> = OnceLock::new();
        if LIB.get().is_none()
            && let Some(l) = load()
        {
            let _ = LIB.set(l);
        }
        LIB.get()
    }

    /// A libheif object, given back when it goes.
    struct Own(Obj, unsafe extern "C" fn(Obj));
    impl Drop for Own {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // SAFETY: made by libheif, released once, with its own function.
                unsafe { (self.1)(self.0) }
            }
        }
    }

    pub fn decode(src: &[u8], fit: Option<u32>) -> Result<RgbaImage, Stop> {
        let l = lib().ok_or_else(|| Stop::Open("libheif.so.1 isn't installed".into()))?;
        // SAFETY: libheif's documented calls, in order, on objects that live to the end of this
        // function (dropped in reverse: image, handles, context); `src` outlives the context.
        unsafe {
            if (l.have_decoder)(HEVC) == 0 {
                return Err(Stop::Pixels("libheif has no HEVC decoder plugin".into()));
            }
            let cx = Own((l.context_alloc)(), l.context_free);
            if cx.0.is_null() {
                return Err(Stop::Pixels("out of memory".into()));
            }
            (l.read_memory)(cx.0, src.as_ptr().cast(), src.len(), null()).ok().map_err(Stop::Pixels)?;
            let mut h = null_mut();
            (l.primary)(cx.0, &mut h).ok().map_err(Stop::Pixels)?;
            let main = Own(h, l.handle_release);
            let size = |h: &Own| {
                let side = |n: c_int| u32::try_from(n).unwrap_or(0);
                (side((l.handle_width)(h.0)), side((l.handle_height)(h.0)))
            };
            let (w, h) = size(&main);
            size_ok(w, h)?;
            // A phone's stored small copy, when it's big enough and has the picture's shape.
            let small = fit.and_then(|fit| {
                let mut ids = [0u32; 8];
                let n = usize::try_from((l.thumb_ids)(main.0, ids.as_mut_ptr(), 8)).unwrap_or(0).min(8);
                ids[..n].iter().find_map(|&id| {
                    let mut t = null_mut();
                    (l.thumb)(main.0, id, &mut t).ok().ok()?;
                    let t = Own(t, l.handle_release);
                    let (tw, th) = size(&t);
                    (tw.max(th) >= fit && size_ok(tw, th).is_ok() && crate::pictures::same_shape(tw, th, w, h))
                        .then_some(t)
                })
            });
            let from = small.as_ref().unwrap_or(&main);
            let mut i = null_mut();
            (l.decode)(from.0, &mut i, RGB, RGBA, null()).ok().map_err(Stop::Pixels)?;
            let img = Own(i, l.image_release);
            let side = |n: c_int| u32::try_from(n).unwrap_or(0);
            let (w, h) = (side((l.image_width)(img.0, INTERLEAVED)), side((l.image_height)(img.0, INTERLEAVED)));
            size_ok(w, h)?;
            let mut stride = 0;
            let p = (l.plane)(img.0, INTERLEAVED, &mut stride);
            let (row, stride) = (w as usize * 4, usize::try_from(stride).unwrap_or(0));
            if p.is_null() || row == 0 || stride < row {
                return Err(Stop::Pixels("it has no pixels".into()));
            }
            let mut out = Vec::with_capacity(row * h as usize);
            for y in 0..h as usize {
                out.extend_from_slice(std::slice::from_raw_parts(p.add(y * stride), row));
            }
            RgbaImage::from_raw(w, h, out).ok_or_else(|| Stop::Pixels("its size doesn't match its pixels".into()))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// With NOEXPLORER_TEST_HEIC=1 (CI on Linux, which installs libheif) the decoder must be there;
    /// elsewhere the test only checks that its absence is said.
    #[test]
    fn system_decoder_reads_heic_upright() {
        if let Err(e) = ready() {
            assert!(e.starts_with("This computer has no HEIC decoder ("), "{e}");
            assert!(std::env::var("NOEXPLORER_TEST_HEIC").is_err(), "{e}");
            return;
        }
        for fit in [None, Some(256)] {
            let p = decode(KNOWN, fit).unwrap().to_rgb8();
            let (w, h) = p.dimensions();
            assert!(h > w && (fit.is_some() || (w, h) == (601, 1100)), "{w} × {h}");
            let at = |x, y| p.get_pixel(w * x / 4, h * y / 4).0;
            // Turned: blue, red / yellow, green.
            for (got, want) in [
                (at(1, 1), [50, 60, 210]),
                (at(3, 1), [220, 40, 40]),
                (at(1, 3), [230, 210, 50]),
                (at(3, 3), [40, 180, 60]),
            ] {
                assert!(got.iter().zip(want).all(|(a, b): (&u8, u8)| a.abs_diff(b) <= 12), "{got:?}, not {want:?}");
            }
        }
        assert!(decode(&KNOWN[..KNOWN.len() / 2], None).is_err());
    }
}
