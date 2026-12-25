//! Videos made smaller (design X14, ADR-094): a new, lighter copy beside the original, which is never
//! touched. The system's own encoder does the work, so NoExplorer ships none (ADR-084); macOS so far
//! (AVFoundation). One video is encoded at a time.
//!
//! The copy is written under a temporary name and gets its own once it's whole. A remote video is
//! downloaded, encoded here and uploaded beside the original. What it may weigh is worked out in the UI
//! (src/videosize.ts); here it's a size, a bit rate and a codec.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::Ordering;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};

use crate::jobs::Job;
use crate::state::AppState;
use crate::util::{file_name, unique_path};

#[derive(Deserialize, Clone, Debug)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))] // read by the encoder
pub struct Smaller {
    /// The picture's short side in pixels; 0 keeps its size.
    short: u32,
    /// Bits a second for the picture.
    rate: u64,
    /// The most bits a second sound may keep; louder than that it's packed again.
    sound: u64,
    hevc: bool,
    /// Keep where it was filmed.
    place: bool,
    /// The copy must not be bigger than this many bytes.
    limit: Option<u64>,
    /// Goes after the name: "1080p".
    tag: String,
}

/// What this computer can do, and the room it has.
#[derive(Serialize)]
pub struct Ready {
    /// H.264, and HEVC.
    can: bool,
    hevc: bool,
    /// Bytes free where the copy is written, and in Downloads.
    free: Option<u64>,
    downloads: Option<u64>,
}

fn free_at(p: &Path) -> Option<u64> {
    crate::local::volume(p).ok().map(|v| v.available)
}

/// `path`: the video, or none for a remote one (it's made in the temp folder).
#[tauri::command]
pub async fn video_ready(path: Option<String>) -> Result<Ready, String> {
    tokio::task::spawn_blocking(move || Ready {
        can: cfg!(target_os = "macos"),
        hevc: encoder::hevc(),
        free: match &path {
            Some(p) => Path::new(p).parent().and_then(free_at),
            None => free_at(&std::env::temp_dir()),
        },
        downloads: dirs::download_dir().as_deref().and_then(free_at),
    })
    .await
    .map_err(|e| e.to_string())
}

/// "Trip.MOV" + "1080p" → "Trip 1080p.mp4".
fn named(name: &str, tag: &str) -> String {
    let stem = Path::new(name).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| name.into());
    format!("{stem} {tag}.mp4")
}

/// Makes the copy; the job's `made` is the new file. `downloads`: into Downloads, not beside it (only for a
/// video on this computer).
#[tauri::command]
pub async fn video_smaller(
    app: AppHandle,
    state: State<'_, AppState>,
    account: Option<String>,
    bucket: Option<String>,
    key: String,
    how: Smaller,
    downloads: bool,
) -> Result<String, String> {
    if how.tag.is_empty() || !how.tag.chars().all(|c| c.is_ascii_alphanumeric()) || how.rate == 0 {
        return Err("Nothing to do".into());
    }
    let new = named(&file_name(&key), &how.tag);
    let to_downloads = match downloads {
        true => Some(dirs::download_dir().ok_or("No Downloads folder")?),
        false => None,
    };
    let Some(bucket) = bucket.filter(|b| !b.is_empty()) else {
        let from = PathBuf::from(&key);
        let dir = to_downloads.or_else(|| from.parent().map(Path::to_path_buf)).ok_or("No parent folder")?;
        let job = Job::new(&app, "video", new.clone(), "", "", "");
        *job.local_dir.lock().unwrap() = Some(dir.to_string_lossy().into_owned());
        let id = job.id.clone();
        let j = job.clone();
        job.spawn(app, async move {
            match make(&j, from, dir.join(&new), how).await {
                Ok(p) => *j.made.lock().unwrap() = Some(p.to_string_lossy().into_owned()),
                Err(e) if !j.cancelled() => j.fail("Make smaller", e),
                Err(_) => {}
            }
        });
        return Ok(id);
    };
    let remote = state.remote(account.as_deref())?;
    if matches!(*remote, crate::provider::Remote::IPhone(_)) {
        return Err("Files can't be added there: copy the video to this computer first".into());
    }
    let prefix = key[..key.len() - file_name(&key).len()].to_string();
    let job = Job::new(&app, "video", new.clone(), remote.account(), &bucket, &prefix);
    let id = job.id.clone();
    let j = job.clone();
    job.spawn(app, async move {
        match make_there(&j, &remote, &bucket, &key, &new, how).await {
            Ok(k) => *j.made.lock().unwrap() = Some(k),
            Err(e) if !j.cancelled() => j.fail("Make smaller", e),
            Err(_) => {}
        }
    });
    Ok(id)
}

/// Down, smaller, and up beside the original; the key it got.
async fn make_there(
    job: &Arc<Job>,
    remote: &crate::provider::Remote,
    bucket: &str,
    key: &str,
    new: &str,
    how: Smaller,
) -> Result<String, String> {
    use crate::archive::{fetch, put, scratch, taken_names};
    let prefix = &key[..key.len() - file_name(key).len()];
    let tmp = scratch()?;
    let r = async {
        step(job, "get");
        let from = fetch(remote, bucket, prefix, &[key.to_string()], &tmp.join("in"), job).await?.remove(0);
        let out = make(job, from, tmp.join("out.mp4"), how).await?;
        step(job, "put");
        let taken = taken_names(remote, bucket, prefix).await?;
        let free = crate::officeedit::free_name(new, |n| taken.iter().any(|t| t == n));
        put(remote, bucket, prefix, &out, &free, job).await?;
        Ok(format!("{prefix}{free}"))
    }
    .await;
    let _ = tokio::fs::remove_dir_all(&tmp).await;
    r
}

fn step(job: &Job, s: &'static str) {
    *job.step.lock().unwrap() = Some(s);
}

/// The system's encoder is one piece of hardware: two at once only make both slower.
static ONE: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);

/// Encodes `from` into `to`, or the free name beside it.
async fn make(job: &Arc<Job>, from: PathBuf, to: PathBuf, how: Smaller) -> Result<PathBuf, String> {
    step(job, "wait");
    let _turn = loop {
        if job.cancelled() {
            return Err("Cancelled".into());
        }
        match ONE.try_acquire() {
            Ok(p) => break p,
            Err(_) => tokio::time::sleep(std::time::Duration::from_millis(200)).await,
        }
    };
    step(job, "make");
    let j = job.clone();
    tokio::task::spawn_blocking(move || make_now(&j, &from, &to, how)).await.map_err(|e| e.to_string())?
}

fn make_now(job: &Job, from: &Path, to: &Path, mut how: Smaller) -> Result<PathBuf, String> {
    let size = from.metadata().map_err(|e| e.to_string())?.len();
    job.bytes_total.store(size, Ordering::Relaxed);
    job.files_total.store(0, Ordering::Relaxed);
    // ".part": sync pairs leave it alone.
    let tmp = to.with_file_name(format!(".nxvideo-{}.part", uuid::Uuid::new_v4().simple()));
    let _made = crate::leftovers::making(&tmp);
    let r = (|| {
        for left in (0..3).rev() {
            job.bytes_done.store(0, Ordering::Relaxed);
            encoder::encode(from, &tmp, &how, job)?;
            let made = tmp.metadata().map_err(|e| e.to_string())?.len();
            let Some(limit) = how.limit.filter(|&l| made > l) else { break };
            if left == 0 {
                return Err("The copy came out bigger than asked".to_string());
            }
            // An encoder only aims at its bit rate: a little lower, once more.
            how.rate = (how.rate as f64 * limit as f64 / made as f64 * 0.94) as u64;
            let _ = std::fs::remove_file(&tmp);
        }
        if let Some(t) = crate::media::recorded(from) {
            let _ = crate::media::set_recorded(&tmp, t);
        }
        let made = tmp.metadata().map_err(|e| e.to_string())?.len();
        let to = place(&tmp, to)?;
        job.made_size.store(made, Ordering::Relaxed);
        job.bytes_done.store(size, Ordering::Relaxed);
        Ok(to)
    })();
    if r.is_err() {
        let _ = std::fs::remove_file(&tmp); // ours, half made
    }
    r
}

/// Gives the finished file its name, or the next free one; never over another.
fn place(tmp: &Path, to: &Path) -> Result<PathBuf, String> {
    let name = to.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    for _ in 0..20 {
        let to = crate::officeedit::free_beside(to, &name);
        match crate::fileops::rename_no_clobber(tmp, &to) {
            Err(_) if to.symlink_metadata().is_ok() => {} // taken since we looked
            r => return r.map(|()| to),
        }
    }
    let to = unique_path(to.to_path_buf());
    crate::fileops::rename_no_clobber(tmp, &to).map(|()| to)
}

#[cfg(not(target_os = "macos"))]
mod encoder {
    use super::*;
    pub fn hevc() -> bool {
        false
    }
    pub fn encode(_: &Path, _: &Path, _: &Smaller, _: &Job) -> Result<(), String> {
        Err("NoExplorer can't make videos smaller on this system yet".into())
    }
}

/// AVFoundation: a reader decodes, a writer encodes, a thread moves each track from one to the other.
#[cfg(target_os = "macos")]
mod encoder {
    use super::*;
    use std::panic::AssertUnwindSafe;
    use std::ptr::NonNull;
    use std::sync::atomic::AtomicBool;
    use std::time::Duration;

    use objc2::encode::{Encode, Encoding, RefEncode};
    use objc2::rc::{Retained, autoreleasepool};
    use objc2::runtime::{AnyClass, AnyObject};
    use objc2::{exception, msg_send};
    use objc2_core_foundation::{CFString, CGAffineTransform, CGSize};
    use objc2_foundation::{NSArray, NSDictionary, NSError, NSNumber, NSString, NSURL};

    #[link(name = "AVFoundation", kind = "framework")]
    unsafe extern "C" {
        static AVVideoCodecKey: &'static NSString;
        static AVVideoWidthKey: &'static NSString;
        static AVVideoHeightKey: &'static NSString;
        static AVVideoCompressionPropertiesKey: &'static NSString;
        static AVVideoAverageBitRateKey: &'static NSString;
        static AVVideoProfileLevelKey: &'static NSString;
        static AVVideoProfileLevelH264HighAutoLevel: &'static NSString;
        static AVVideoColorPropertiesKey: &'static NSString;
        static AVVideoColorPrimariesKey: &'static NSString;
        static AVVideoTransferFunctionKey: &'static NSString;
        static AVVideoYCbCrMatrixKey: &'static NSString;
        static AVVideoColorPrimaries_ITU_R_709_2: &'static NSString;
        static AVVideoTransferFunction_ITU_R_709_2: &'static NSString;
        static AVVideoYCbCrMatrix_ITU_R_709_2: &'static NSString;
        static AVFormatIDKey: &'static NSString;
        static AVSampleRateKey: &'static NSString;
        static AVNumberOfChannelsKey: &'static NSString;
        static AVEncoderBitRateKey: &'static NSString;
        static AVMediaTypeVideo: &'static NSString;
        static AVMediaTypeAudio: &'static NSString;
        static AVFileTypeMPEG4: &'static NSString;
        static AVAssetExportPresetHEVCHighestQuality: &'static NSString;
    }
    #[link(name = "VideoToolbox", kind = "framework")]
    unsafe extern "C" {
        static kVTProfileLevel_HEVC_Main10_AutoLevel: &'static CFString;
    }
    #[link(name = "CoreMedia", kind = "framework")]
    unsafe extern "C" {
        fn CMFormatDescriptionGetExtension(d: *const CMFormat, key: &CFString) -> *const CFString;
        fn CMFormatDescriptionGetMediaSubType(d: *const CMFormat) -> u32;
        fn CMSampleBufferGetPresentationTimeStamp(b: *const CMSample) -> CMTime;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFRelease(o: *const std::ffi::c_void);
    }

    #[repr(C)]
    struct CMFormat {
        _p: [u8; 0],
    }
    // SAFETY: an opaque struct, named as the runtime spells it.
    unsafe impl RefEncode for CMFormat {
        const ENCODING_REF: Encoding = Encoding::Pointer(&Encoding::Struct("opaqueCMFormatDescription", &[]));
    }
    #[repr(C)]
    struct CMSample {
        _p: [u8; 0],
    }
    // SAFETY: as above.
    unsafe impl RefEncode for CMSample {
        const ENCODING_REF: Encoding = Encoding::Pointer(&Encoding::Struct("opaqueCMSampleBuffer", &[]));
    }
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CMTime {
        value: i64,
        timescale: i32,
        flags: u32,
        epoch: i64,
    }
    // SAFETY: the layout above is CMTime's, and this is how the runtime spells it.
    unsafe impl Encode for CMTime {
        const ENCODING: Encoding = Encoding::Struct("?", &[i64::ENCODING, i32::ENCODING, u32::ENCODING, i64::ENCODING]);
    }
    impl CMTime {
        const ZERO: CMTime = CMTime { value: 0, timescale: 1, flags: 1, epoch: 0 };
        fn secs(self) -> f64 {
            if self.timescale > 0 && self.flags & 1 == 1 { self.value as f64 / f64::from(self.timescale) } else { 0.0 }
        }
    }

    type Obj = Retained<AnyObject>;
    type Dict = Retained<NSDictionary<NSString, AnyObject>>;

    const NV12: u32 = u32::from_be_bytes(*b"420v");
    const P010: u32 = u32::from_be_bytes(*b"x420");
    const AAC: u32 = u32::from_be_bytes(*b"aac ");
    const PCM: u32 = u32::from_be_bytes(*b"lpcm");
    /// `AVAssetReaderStatus` / `AVAssetWriterStatus`.
    const COMPLETED: isize = 2;
    const FAILED: isize = 3;

    fn num(n: impl Into<f64>) -> Obj {
        let n: f64 = n.into();
        // Whole numbers as integers: some settings refuse the others.
        Retained::into_super(Retained::into_super(Retained::into_super(NSNumber::numberWithLongLong(n as i64))))
    }
    fn text(s: &NSString) -> Obj {
        Retained::into_super(Retained::into_super(NSString::from_str(&s.to_string())))
    }
    fn dict(rows: &[(&NSString, Obj)]) -> Dict {
        let keys: Vec<&NSString> = rows.iter().map(|r| r.0).collect();
        let vals: Vec<&AnyObject> = rows.iter().map(|r| &*r.1).collect();
        NSDictionary::from_slices(&keys, &vals)
    }
    fn boxed(d: Dict) -> Obj {
        // SAFETY: every Objective-C object is an AnyObject.
        unsafe { Retained::cast_unchecked(d) }
    }
    fn class(name: &std::ffi::CStr) -> Result<&'static AnyClass, String> {
        AnyClass::get(name).ok_or_else(|| "This version of macOS can't make videos smaller".to_string())
    }
    fn why(e: Option<Retained<NSError>>, or: &str) -> String {
        e.map_or_else(|| or.to_string(), |e| e.localizedDescription().to_string())
    }

    /// AVFoundation throws at settings it doesn't take, and a release build would die of it.
    fn guarded<T>(f: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
        // SAFETY: nothing that has a destructor to run is left half changed by a throw in here.
        exception::catch(AssertUnwindSafe(f)).unwrap_or_else(|e| {
            Err(e.map_or_else(|| "macOS refused this video".into(), |e| format!("macOS refused this video: {e}")))
        })
    }

    pub fn hevc() -> bool {
        guarded(|| {
            // SAFETY: a documented class method and constant.
            let all: Retained<NSArray<NSString>> =
                unsafe { msg_send![class(c"AVAssetExportSession")?, allExportPresets] };
            Ok(all.iter().any(|p| *p == *unsafe { AVAssetExportPresetHEVCHighestQuality }))
        })
        .unwrap_or(false)
    }

    /// One track on its way: what reads it, what takes it.
    struct Lane {
        out: Obj,
        input: Obj,
        picture: bool,
    }
    // SAFETY: each lane is used by one thread at a time, as AVFoundation asks.
    unsafe impl Send for Lane {}
    struct Shared<'a>(&'a AnyObject, &'a AnyObject);
    // SAFETY: only their atomic `status` is read from other threads.
    unsafe impl Sync for Shared<'_> {}

    fn status(o: &AnyObject) -> isize {
        // SAFETY: both the reader and the writer have it.
        unsafe { msg_send![o, status] }
    }
    fn error(o: &AnyObject) -> Option<Retained<NSError>> {
        // SAFETY: as above.
        unsafe { msg_send![o, error] }
    }

    /// Even numbers, no bigger than it was.
    pub(super) fn fit(w: f64, h: f64, short: u32) -> (u32, u32) {
        let k = if short == 0 { 1.0 } else { (f64::from(short) / w.min(h)).min(1.0) };
        let even = |v: f64| ((v * k / 2.0 + 1e-6).floor() as u32 * 2).max(2);
        (even(w), even(h))
    }

    pub fn encode(from: &Path, to: &Path, how: &Smaller, job: &Job) -> Result<(), String> {
        autoreleasepool(|_| guarded(|| encode_in(from, to, how, job)))
    }

    fn encode_in(from: &Path, to: &Path, how: &Smaller, job: &Job) -> Result<(), String> {
        let url = |p: &Path| NSURL::fileURLWithPath(&NSString::from_str(&p.to_string_lossy()));
        // SAFETY (all of this function): documented methods, called with the types they take; what throws
        // is caught by `guarded`.
        unsafe {
            let asset: Option<Obj> =
                msg_send![class(c"AVURLAsset")?, URLAssetWithURL: &*url(from), options: None::<&AnyObject>];
            let asset = asset.ok_or("macOS can't open this video")?;
            let tracks = |kind: &NSString| -> Vec<Obj> {
                let l: Retained<NSArray<AnyObject>> = msg_send![&*asset, tracksWithMediaType: kind];
                l.to_vec()
            };
            let track = tracks(AVMediaTypeVideo).into_iter().next().ok_or("macOS can't read this kind of video")?;
            let format = |t: &AnyObject| -> Option<Obj> {
                let l: Retained<NSArray<AnyObject>> = msg_send![t, formatDescriptions];
                l.firstObject()
            };
            let raw = |f: &Obj| Retained::as_ptr(f).cast::<CMFormat>();
            let total: CMTime = msg_send![&*asset, duration];
            let total = total.secs().max(0.001);

            // The picture: its size, turn and colors.
            let natural: CGSize = msg_send![&*track, naturalSize];
            let turn: CGAffineTransform = msg_send![&*track, preferredTransform];
            let look = format(&track);
            let color = |key: &'static str| -> Option<String> {
                let v = CMFormatDescriptionGetExtension(raw(look.as_ref()?), &CFString::from_static_str(key));
                Some((*NonNull::new(v.cast_mut())?.as_ptr()).to_string())
            };
            let transfer = color("CVImageBufferTransferFunction").unwrap_or_default();
            let hdr = transfer.contains("2100") || transfer.contains("2084");
            // HDR in H.264 becomes ordinary colors: a composition does the mapping (and turns it upright).
            let mapped = hdr && !how.hevc;
            let sideways = turn.a.abs() < 0.5;
            let (w, h) =
                if mapped && sideways { (natural.height, natural.width) } else { (natural.width, natural.height) };
            let (w, h) = fit(w, h, how.short);

            let mut err: Option<Retained<NSError>> = None;
            let reader: Option<Obj> =
                msg_send![class(c"AVAssetReader")?, assetReaderWithAsset: &*asset, error: &mut err];
            let reader = reader.ok_or_else(|| why(err.take(), "macOS can't read this video"))?;
            let writer: Option<Obj> = msg_send![
                class(c"AVAssetWriter")?,
                assetWriterWithURL: &*url(to),
                fileType: AVFileTypeMPEG4,
                error: &mut err
            ];
            let writer = writer.ok_or_else(|| why(err.take(), "The copy can't be written there"))?;
            let _: () = msg_send![&*writer, setShouldOptimizeForNetworkUse: true];
            let said: Retained<NSArray<AnyObject>> = msg_send![&*asset, metadata];
            let _: () = msg_send![&*writer, setMetadata: &*keep(&said, how.place)];

            let depth = if hdr && !mapped { P010 } else { NV12 };
            let pixels = |sized: bool| {
                let names = ["PixelFormatType", "Width", "Height"].map(NSString::from_str);
                let mut rows = vec![(&*names[0], num(depth))];
                if sized {
                    rows.extend([(&*names[1], num(w)), (&*names[2], num(h))]);
                }
                dict(&rows)
            };
            let sdr = || {
                dict(&[
                    (AVVideoColorPrimariesKey, text(AVVideoColorPrimaries_ITU_R_709_2)),
                    (AVVideoTransferFunctionKey, text(AVVideoTransferFunction_ITU_R_709_2)),
                    (AVVideoYCbCrMatrixKey, text(AVVideoYCbCrMatrix_ITU_R_709_2)),
                ])
            };
            let out: Obj = if mapped {
                let comp: Option<Obj> = msg_send![
                    class(c"AVMutableVideoComposition")?,
                    videoCompositionWithPropertiesOfAsset: &*asset
                ];
                let comp = comp.ok_or("macOS can't read this video's colors")?;
                let _: () = msg_send![&*comp, setColorPrimaries: AVVideoColorPrimaries_ITU_R_709_2];
                let _: () = msg_send![&*comp, setColorTransferFunction: AVVideoTransferFunction_ITU_R_709_2];
                let _: () = msg_send![&*comp, setColorYCbCrMatrix: AVVideoYCbCrMatrix_ITU_R_709_2];
                let list = NSArray::from_retained_slice(std::slice::from_ref(&track));
                let o: Obj = msg_send![
                    class(c"AVAssetReaderVideoCompositionOutput")?,
                    assetReaderVideoCompositionOutputWithVideoTracks: &*list,
                    videoSettings: &*pixels(false)
                ];
                let _: () = msg_send![&*o, setVideoComposition: &*comp];
                o
            } else {
                msg_send![
                    class(c"AVAssetReaderTrackOutput")?,
                    assetReaderTrackOutputWithTrack: &*track,
                    outputSettings: &*pixels(true)
                ]
            };
            let _: () = msg_send![&*out, setAlwaysCopiesSampleData: false];

            let mut pack = vec![(AVVideoAverageBitRateKey, num(how.rate as f64))];
            if !how.hevc {
                pack.push((AVVideoProfileLevelKey, text(AVVideoProfileLevelH264HighAutoLevel)));
            } else if hdr {
                let p = kVTProfileLevel_HEVC_Main10_AutoLevel.to_string();
                pack.push((AVVideoProfileLevelKey, text(&NSString::from_str(&p))));
            }
            let codec = NSString::from_str(if how.hevc { "hvc1" } else { "avc1" });
            let mut video = vec![
                (AVVideoCodecKey, text(&codec)),
                (AVVideoWidthKey, num(w)),
                (AVVideoHeightKey, num(h)),
                (AVVideoCompressionPropertiesKey, boxed(dict(&pack))),
            ];
            if mapped {
                video.push((AVVideoColorPropertiesKey, boxed(sdr())));
            } else if hdr
                && let (Some(p), Some(m)) = (color("CVImageBufferColorPrimaries"), color("CVImageBufferYCbCrMatrix"))
            {
                let s = |s: &str| text(&NSString::from_str(s));
                let same = dict(&[
                    (AVVideoColorPrimariesKey, s(&p)),
                    (AVVideoTransferFunctionKey, s(&transfer)),
                    (AVVideoYCbCrMatrixKey, s(&m)),
                ]);
                video.push((AVVideoColorPropertiesKey, boxed(same)));
            }
            let takes = |kind: &NSString, settings: Option<&Dict>, hint: Option<&Obj>| -> Result<Obj, String> {
                let i: Obj = msg_send![
                    class(c"AVAssetWriterInput")?,
                    assetWriterInputWithMediaType: kind,
                    outputSettings: settings.map(|d| &**d),
                    sourceFormatHint: hint.map_or(std::ptr::null(), raw)
                ];
                let _: () = msg_send![&*i, setExpectsMediaDataInRealTime: false];
                Ok(i)
            };
            let input = takes(AVMediaTypeVideo, Some(&dict(&video)), None)?;
            if !mapped {
                let _: () = msg_send![&*input, setTransform: turn];
            }
            let mut lanes = vec![Lane { out, input, picture: true }];

            // The sound: as it is when it's AAC already and light enough. An iPhone has a second track in
            // a format of its own beside the AAC one.
            let kind = |t: &Obj| format(t).map(|f| CMFormatDescriptionGetMediaSubType(raw(&f)));
            let mut sounds = tracks(AVMediaTypeAudio);
            let at = sounds.iter().position(|t| kind(t) == Some(AAC)).unwrap_or(0);
            if at < sounds.len() {
                let t = sounds.swap_remove(at);
                let rate: f32 = msg_send![&*t, estimatedDataRate];
                let whole = kind(&t) == Some(AAC) && f64::from(rate) <= how.sound as f64 * 1.05;
                let plain = [(AVSampleRateKey, num(48_000)), (AVNumberOfChannelsKey, num(2))];
                let mut heard = vec![(AVFormatIDKey, num(PCM))];
                let mut packed = vec![(AVFormatIDKey, num(AAC)), (AVEncoderBitRateKey, num(128_000))];
                heard.extend(plain.clone());
                packed.extend(plain);
                let (heard, packed) = (dict(&heard), dict(&packed));
                let o: Obj = msg_send![
                    class(c"AVAssetReaderTrackOutput")?,
                    assetReaderTrackOutputWithTrack: &*t,
                    outputSettings: (!whole).then_some(&*heard)
                ];
                let hint = format(&t).filter(|_| whole);
                let i = takes(AVMediaTypeAudio, (!whole).then_some(&packed), hint.as_ref())?;
                lanes.push(Lane { out: o, input: i, picture: false });
            }
            for l in &lanes {
                let (r, w): (bool, bool) =
                    (msg_send![&*reader, canAddOutput: &*l.out], msg_send![&*writer, canAddInput: &*l.input]);
                if !r || !w {
                    return Err("macOS can't convert this video".into());
                }
                let _: () = msg_send![&*reader, addOutput: &*l.out];
                let _: () = msg_send![&*writer, addInput: &*l.input];
            }
            let going: bool = msg_send![&*reader, startReading];
            if !going {
                return Err(why(error(&reader), "macOS can't read this video"));
            }
            let going: bool = msg_send![&*writer, startWriting];
            if !going {
                return Err(why(error(&writer), "The copy can't be written there"));
            }
            let _: () = msg_send![&*writer, startSessionAtSourceTime: CMTime::ZERO];

            let stop = AtomicBool::new(false);
            let both = Shared(&reader, &writer);
            let moved = std::thread::scope(|s| {
                let runs: Vec<_> = lanes
                    .into_iter()
                    .map(|l| {
                        let (both, stop) = (&both, &stop);
                        s.spawn(move || {
                            let r = guarded(|| carry(&l, both, job, stop, total));
                            if r.is_err() {
                                stop.store(true, Ordering::Relaxed);
                            }
                            r
                        })
                    })
                    .collect();
                // Every thread is waited for, then the first thing that went wrong.
                let ends: Vec<_> =
                    runs.into_iter().map(|r| r.join().unwrap_or_else(|_| Err("It stopped".into()))).collect();
                ends.into_iter().collect::<Result<(), String>>()
            });
            let read = status(&reader);
            if job.cancelled() || moved.is_err() || read == FAILED {
                let _: () = msg_send![&*reader, cancelReading];
                let bad = status(&writer) == FAILED;
                let e = if bad { error(&writer) } else { error(&reader) };
                if !bad {
                    let _: () = msg_send![&*writer, cancelWriting];
                }
                if job.cancelled() {
                    return Err("Cancelled".into());
                }
                let at = job.bytes_done.load(Ordering::Relaxed) as f64
                    / job.bytes_total.load(Ordering::Relaxed).max(1) as f64
                    * total;
                let what = why(e, moved.as_ref().err().map_or("It stopped", |s| s));
                return Err(if bad { what } else { format!("The video can't be read past {}: {what}", clock(at)) });
            }
            let (tx, rx) = std::sync::mpsc::channel();
            let done = block2::RcBlock::new(move || {
                let _ = tx.send(());
            });
            let _: () = msg_send![&*writer, finishWritingWithCompletionHandler: &*done];
            let _ = rx.recv();
            if status(&writer) != COMPLETED {
                return Err(why(error(&writer), "The copy couldn't be finished"));
            }
            Ok(())
        }
    }

    fn clock(s: f64) -> String {
        let s = s as u64;
        format!("{}:{:02}", s / 60, s % 60)
    }

    /// Moves one track, sample by sample, as fast as the encoder takes them.
    fn carry(l: &Lane, both: &Shared, job: &Job, stop: &AtomicBool, total: f64) -> Result<(), String> {
        let size = job.bytes_total.load(Ordering::Relaxed) as f64;
        loop {
            if stop.load(Ordering::Relaxed) || job.cancelled() {
                return Ok(());
            }
            if job.is_paused() {
                std::thread::sleep(Duration::from_millis(200));
                continue;
            }
            // SAFETY: documented methods; the buffer is ours to release.
            let more = autoreleasepool(|_| unsafe {
                let ready: bool = msg_send![&*l.input, isReadyForMoreMediaData];
                if !ready {
                    if status(both.1) == FAILED {
                        return Err("The copy couldn't be written".to_string());
                    }
                    std::thread::sleep(Duration::from_millis(3));
                    return Ok(true);
                }
                let b: *const CMSample = msg_send![&*l.out, copyNextSampleBuffer];
                if b.is_null() {
                    let _: () = msg_send![&*l.input, markAsFinished];
                    return if status(both.0) == FAILED { Err("It couldn't be read".into()) } else { Ok(false) };
                }
                let taken: bool = msg_send![&*l.input, appendSampleBuffer: b];
                if l.picture {
                    let at = CMSampleBufferGetPresentationTimeStamp(b).secs() / total;
                    job.bytes_done.store((size * at.clamp(0.0, 1.0)) as u64, Ordering::Relaxed);
                }
                CFRelease(b.cast());
                if taken { Ok(true) } else { Err("The copy couldn't be written".into()) }
            })?;
            if !more {
                return Ok(());
            }
        }
    }

    /// What the copy goes on saying about itself: the date, the camera, a title; the place only when asked.
    fn keep(all: &NSArray<AnyObject>, place: bool) -> Retained<NSArray<AnyObject>> {
        const SAYS: &[&str] =
            &["creationdate", "make", "model", "title", "software", "a9mak", "a9mod", "a9day", "a9nam"];
        let kept: Vec<Obj> = all
            .iter()
            .filter(|i| {
                // SAFETY: every AVMetadataItem has an identifier, or null.
                let id: Option<Retained<NSString>> = unsafe { msg_send![&**i, identifier] };
                let id = id.map(|s| s.to_string().to_lowercase()).unwrap_or_default();
                let where_ = id.contains("location") || id.contains("a9xyz") || id.contains("loci");
                if where_ { place } else { SAYS.iter().any(|s| id.ends_with(s)) }
            })
            .collect();
        NSArray::from_retained_slice(&kept)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names() {
        assert_eq!(named("Trip.MOV", "1080p"), "Trip 1080p.mp4");
        assert_eq!(named("a.b.mp4", "4K"), "a.b 4K.mp4");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn sizes_are_even_and_never_bigger() {
        assert_eq!(encoder::fit(3840.0, 2160.0, 1080), (1920, 1080));
        assert_eq!(encoder::fit(1080.0, 1920.0, 720), (720, 1280));
        assert_eq!(encoder::fit(1279.0, 719.0, 1080), (1278, 718));
        assert_eq!(encoder::fit(640.0, 361.0, 0), (640, 360));
    }

    /// `NOEXPLORER_TEST_VIDEO=<file> NOEXPLORER_TEST_HOW='{"short":1080,…}' cargo test video_real -- --ignored --nocapture`
    /// writes the copy beside the file.
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore]
    fn video_real() {
        let from = PathBuf::from(std::env::var("NOEXPLORER_TEST_VIDEO").unwrap());
        let how: Smaller = serde_json::from_str(&std::env::var("NOEXPLORER_TEST_HOW").unwrap()).unwrap();
        let job = Job::untracked("video", "t".into(), "", "", "");
        if let Ok(ms) = std::env::var("NOEXPLORER_TEST_CANCEL") {
            let f = job.cancel_flag();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(ms.parse().unwrap()));
                f.store(true, Ordering::Relaxed);
            });
        }
        let t = std::time::Instant::now();
        let to = from.with_file_name(named(&file_name(&from.to_string_lossy()), &how.tag));
        let r = make_now(&job, &from, &to, how);
        println!(
            "{r:?} {:.1}s {} bytes, hevc {}",
            t.elapsed().as_secs_f64(),
            job.made_size.load(Ordering::Relaxed),
            encoder::hevc()
        );
    }

    /// The same steps for a video on a server: `NOEXPLORER_TEST_DAV_URL`, `_USER`, `_PASS`, and a video.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    #[ignore]
    async fn video_remote_roundtrip() {
        use crate::config::{Profile, ProviderKind};
        let env = |k: &str| std::env::var(k).unwrap();
        let remote = crate::provider::Remote::new(&Profile {
            id: "dav".into(),
            kind: ProviderKind::Webdav,
            endpoint: env("NOEXPLORER_TEST_DAV_URL"),
            access_key: env("NOEXPLORER_TEST_DAV_USER"),
            secret_key: env("NOEXPLORER_TEST_DAV_PASS"),
            ..Default::default()
        });
        let job = Arc::new(Job::untracked("video", "t".into(), "", "", ""));
        let prefix = format!("video-{}/", uuid::Uuid::new_v4().simple());
        let from = PathBuf::from(env("NOEXPLORER_TEST_VIDEO"));
        crate::archive::put(&remote, "Files", &prefix, &from, "a.mov", &job).await.unwrap();
        let how: Smaller = serde_json::from_value(serde_json::json!({
            "short": 480, "rate": 1_500_000, "sound": 256_000, "hevc": false, "place": false, "limit": null, "tag": "480p"
        }))
        .unwrap();
        for want in ["a 480p.mp4", "a 480p (2).mp4"] {
            let key = format!("{prefix}a.mov");
            let made = make_there(&job, &remote, "Files", &key, "a 480p.mp4", how.clone()).await.unwrap();
            assert_eq!(made, format!("{prefix}{want}"));
        }
        let all = remote.list("Files", &prefix).await.unwrap();
        assert_eq!(all.len(), 3);
        let copy = all.iter().find(|e| e.key.ends_with("480p.mp4")).unwrap();
        assert_eq!(copy.size, job.made_size.load(Ordering::Relaxed));
    }
}
