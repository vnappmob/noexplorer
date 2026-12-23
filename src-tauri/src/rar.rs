//! RAR, reading only (ADR-086): the list inside one and extracting it, with the `rars` crate (pure
//! Rust, no UnRAR code). NoExplorer never makes RAR files.
//!
//! - A set of parts (`x.part1.rar`…, or `x.rar`, `x.r00`…) is read from its first part, whichever one
//!   was chosen. A missing part stops an extraction; a list says it isn't whole.
//! - Passwords are asked for by passwords.rs.
//! - Files go through archive.rs's `entry_path` and `create_file`, so names can't leave the folder and
//!   nothing is overwritten. Links are never made; a file stored as "the same as that one" is copied.

use std::ffi::OsString;
use std::fs::File;
use std::io::{self, Write};
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use rars::{Archive, ArchiveReadOptions, ArchiveReader, AttrSource, ErrorKind, ExtractedLink, ReadCancellation};

use crate::archive::{create_file, entry_path};
use crate::jobs::Job;
use crate::passwords::{Ask, Fail, cancelled, unlock};
use crate::viewer::{Listing, Row};

/// The library's error for `passwords::unlock`. Without a check value (before RAR 5) a wrong password only
/// shows as damage.
fn fail(e: rars::Error) -> Fail {
    match e.kind() {
        ErrorKind::PasswordRequired => Fail::Locked,
        ErrorKind::BadPassword => match e.root_cause() {
            rars::Error::WrongPasswordOrCorruptData => Fail::Doubt,
            _ => Fail::Wrong,
        },
        _ => Fail::Other(explain(e)),
    }
}

/* ---------- reading ---------- */

/// Memory for one archive. WinRAR's own largest usual dictionary is 1 GB; a damaged or hostile file
/// can declare 64 GB.
const DICTIONARY_MAX: u64 = 1 << 30;
const WORKSPACE_MAX: u64 = 3 << 29;

fn options<'a>(password: Option<&'a [u8]>, stop: &'a ReadCancellation) -> ArchiveReadOptions<'a> {
    ArchiveReadOptions::with_optional_password(password)
        .with_cancellation(stop)
        .with_max_rar50_dictionary_bytes(DICTIONARY_MAX)
        .with_max_reader_workspace_bytes(WORKSPACE_MAX)
}

/// The library's error in the app's words. Passwords are `unlocked`'s.
fn explain(e: rars::Error) -> io::Error {
    let at = e.entry_context().map(|(n, _)| format!(" (at “{}”)", text(n))).unwrap_or_default();
    io::Error::other(match e.kind() {
        ErrorKind::Cancelled => return cancelled(),
        ErrorKind::Io => return io::Error::other(e.root_cause().to_string()),
        ErrorKind::UnsupportedFormat => "This isn't a RAR archive NoExplorer can read".into(),
        ErrorKind::UnsupportedFeature => format!("It uses a RAR feature NoExplorer can't read: {}", e.root_cause()),
        ErrorKind::ResourceLimit => format!("Extracting it takes more memory than NoExplorer allows{at}"),
        _ => format!("The archive is damaged{at}"),
    })
}

/// A stored name as text. Old archives may hold bytes of an unknown code page: each byte then stays a
/// character of its own, so two names never become one.
fn text(name: &[u8]) -> String {
    std::str::from_utf8(name).map_or_else(|_| crate::viewer::western(name), str::to_owned)
}

struct Set {
    parts: Vec<Archive>,
    /// The part that should be there and isn't.
    missing: Option<String>,
}

/// Opens `path` and the rest of its set, from the first part on.
fn open(path: &Path, options: ArchiveReadOptions) -> rars::Result<Set> {
    let first = rars::volume_name::find_first(path).unwrap_or_else(|| path.to_path_buf());
    let mut parts = vec![ArchiveReader::read_path_with_options(&first, options)?];
    if parts[0].is_first_volume() == Some(false) {
        return Ok(Set { parts, missing: Some("the first part".into()) });
    }
    loop {
        let more = parts[parts.len() - 1].has_next_volume();
        let next = parts[0].volume_path(&first, parts.len()).filter(|_| more != Some(false));
        let Some(next) = next else { return Ok(Set { parts, missing: None }) };
        if !next.is_file() {
            // Old sets don't always say whether another part follows: a file cut at the end does.
            let cut = parts[parts.len() - 1].members().last().is_some_and(|m| m.meta.is_split_after);
            let name = next.file_name().map(|n| format!("“{}”", n.to_string_lossy()));
            return Ok(Set { parts, missing: name.filter(|_| more == Some(true) || cut) });
        }
        parts.push(ArchiveReader::read_path_with_options(&next, options)?);
    }
}

/// What's inside, nothing extracted.
pub fn list(path: &Path, ask: &Ask) -> io::Result<Listing> {
    let stop = ReadCancellation::new();
    let set = unlock(ask, |p| open(path, options(p.map(str::as_bytes), &stop)).map_err(fail))?;
    let mut out = Listing::default();
    for (i, part) in set.parts.iter().enumerate() {
        for m in part.members() {
            // A file cut across parts is listed by the first of them.
            if i > 0 && m.meta.is_split_before {
                continue;
            }
            let modified = m.meta.modification_time().map(|t| t.unix_seconds() * 1000).filter(|ms| *ms > 0);
            out.add(Row {
                name: text(&m.meta.name).replace('\\', "/"),
                size: if m.meta.is_directory { 0 } else { m.meta.unpacked_size },
                dir: m.meta.is_directory,
                modified: modified.map(Into::into),
            });
        }
    }
    if set.missing.is_some() {
        out.partial = true;
        out.note = Some("only what this part of the set lists".into());
    }
    Ok(out)
}

/// The files of `name`'s set among a folder's `names`, the first part first; an error when a part in the
/// middle isn't there. Just `name` when it isn't in parts.
pub fn set_of(name: &str, names: Vec<String>) -> Result<Vec<String>, String> {
    let there = names.into_iter().map(OsString::from);
    let mut set: Vec<String> = rars::volume_name::find_set_among(Path::new(name), there, true)
        .into_iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    if set.is_empty() {
        set.push(name.to_owned());
    }
    for (i, n) in set.iter().enumerate() {
        let index = rars::volume_name::parse(Path::new(n)).and_then(|v| v.index);
        if index.is_some_and(|x| x != i) {
            return Err(format!("Part {} of this archive isn't in the folder", i + 1));
        }
    }
    Ok(set)
}

/* ---------- extracting ---------- */

/// One extracted file, counting what's written.
struct Out {
    file: File,
    done: Arc<AtomicU64>,
}

impl Write for Out {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let n = self.file.write(buf)?;
        self.done.fetch_add(n as u64, Ordering::Relaxed);
        Ok(n)
    }
    fn flush(&mut self) -> io::Result<()> {
        self.file.flush()
    }
}

/// Extracts the set `archive` belongs to into the empty folder `dest` (blocking).
pub fn extract(archive: &Path, dest: &Path, job: &Job, ask: &Ask) -> io::Result<()> {
    let stop = ReadCancellation::from(job.cancel_flag());
    let missing =
        unlock(ask, |p| extract_with(archive, dest, job, options(p.map(str::as_bytes), &stop)).map_err(fail))?;
    match missing {
        Some(m) => Err(io::Error::other(format!("This archive comes in parts, and {m} isn't in the folder"))),
        None => Ok(()),
    }
}

/// One try with one password. Ok(Some) names a missing part; nothing was extracted then.
fn extract_with(archive: &Path, dest: &Path, job: &Job, options: ArchiveReadOptions) -> rars::Result<Option<String>> {
    let Set { parts, missing } = open(archive, options)?;
    if missing.is_some() {
        return Ok(missing);
    }
    let files = || {
        let own = |i: usize, m: &rars::ArchiveMember| !m.meta.is_directory && (i == 0 || !m.meta.is_split_before);
        parts.iter().enumerate().flat_map(move |(i, a)| a.members().filter(move |m| own(i, m)))
    };
    // Settle the password before work is spent on the files that don't need it.
    if files().any(|m| m.meta.is_encrypted) {
        let Some(password) = options.password else { return Err(rars::Error::NeedPassword) };
        if rars::password_check::fits_any_member(&parts, password, options)?
            == rars::password_check::PasswordVerdict::Wrong
        {
            return Err(rars::Error::WrongMemberPassword);
        }
    }
    crate::passwords::fresh(dest)?;
    let total = files().fold(0u64, |n, m| n.saturating_add(m.meta.unpacked_size));
    job.bytes_done.store(0, Ordering::Relaxed);
    job.bytes_total.store(total, Ordering::Relaxed);
    job.files_done.store(0, Ordering::Relaxed);
    job.files_total.store(files().count() as u64, Ordering::Relaxed);

    rars::extract_volumes_with_links(
        &parts,
        options,
        |m| {
            let Some(rel) = entry_path(&text(&m.name)) else { return Ok(Box::new(io::sink())) };
            if m.is_directory {
                std::fs::create_dir_all(dest.join(&rel))?;
                return Ok(Box::new(io::sink()));
            }
            job.files_done.fetch_add(1, Ordering::Relaxed);
            match create_file(dest, &rel) {
                Ok(file) => {
                    #[cfg(unix)]
                    if m.attr_source == AttrSource::Unix {
                        use std::os::unix::fs::PermissionsExt;
                        let mode = m.file_attr as u32 & 0o755 | 0o600;
                        let _ = file.set_permissions(std::fs::Permissions::from_mode(mode));
                    }
                    Ok(Box::new(Out { file, done: job.bytes_done.clone() }))
                }
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => Ok(Box::new(io::sink())),
                Err(e) => Err(e.into()),
            }
        },
        |m, link| {
            // Symlinks and junctions are never made. The other two are files stored once.
            let (ExtractedLink::HardLink { target } | ExtractedLink::FileCopy { target }) = link else {
                return Ok(());
            };
            let (Some(rel), Some(from)) = (entry_path(&text(&m.name)), entry_path(&text(target))) else {
                return Ok(());
            };
            job.files_done.fetch_add(1, Ordering::Relaxed);
            // Only from what this archive put in our own folder, where no link was ever made.
            let mut from = File::open(dest.join(from))?;
            match create_file(dest, &rel) {
                Ok(file) => {
                    io::copy(&mut from, &mut Out { file, done: job.bytes_done.clone() })?;
                    Ok(())
                }
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => Ok(()),
                Err(e) => Err(e.into()),
            }
        },
    )?;
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::passwords::Try;
    use std::cell::Cell;
    use std::path::PathBuf;

    fn sample(name: &str) -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/rar").join(name)
    }
    fn tmpdir() -> PathBuf {
        let d = std::env::temp_dir().join(format!("nx-rar-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(d.join("out")).unwrap();
        d
    }
    fn job() -> Job {
        Job::untracked("unzip", "t".into(), "", "", "")
    }
    fn files(d: &Path) -> Vec<(String, u64)> {
        let mut v: Vec<_> = walkdir::WalkDir::new(d)
            .into_iter()
            .flatten()
            .filter(|e| !e.file_type().is_dir())
            .map(|e| {
                assert!(e.file_type().is_file(), "a link was made: {:?}", e.path());
                let rel = e.path().strip_prefix(d).unwrap().to_string_lossy().replace('\\', "/");
                (rel, e.metadata().unwrap().len())
            })
            .collect();
        v.sort();
        v
    }

    /// The list and the extracted files say the same, from any part of the set.
    #[test]
    fn sets_from_any_part() {
        for parts in [
            &["multivol_oldnaming_rar300.rar", "multivol_oldnaming_rar300.r00"][..],
            &["htb_multivol_hp.part1.rar", "htb_multivol_hp.part3.rar"],
        ] {
            let mut seen = vec![];
            for p in parts {
                let d = tmpdir();
                let pass = |_| Some("password".to_owned());
                let l = list(&sample(p), &pass).unwrap();
                assert!(!l.partial && l.files > 0, "{p}: {l:?}");
                let j = job();
                extract(&sample(p), &d.join("out"), &j, &pass).unwrap();
                let got = files(&d.join("out"));
                assert_eq!((got.len() as u64, got.iter().map(|f| f.1).sum::<u64>()), (l.files, l.bytes), "{p}");
                assert_eq!(j.bytes_done.load(Ordering::Relaxed), j.bytes_total.load(Ordering::Relaxed));
                seen.push(got);
                std::fs::remove_dir_all(d).unwrap();
            }
            assert!(seen.windows(2).all(|w| w[0] == w[1]));
        }
    }

    #[test]
    fn a_missing_part_is_said() {
        let d = tmpdir();
        for n in [1, 2, 4] {
            let f = format!("htb_multivol_hp.part{n}.rar");
            std::fs::copy(sample(&f), d.join(&f)).unwrap();
        }
        let pass = |_| Some("password".to_owned());
        let first = d.join("htb_multivol_hp.part1.rar");
        let e = extract(&first, &d.join("out"), &job(), &pass).unwrap_err().to_string();
        assert!(e.contains("htb_multivol_hp.part3.rar"), "{e}");
        assert!(files(&d.join("out")).is_empty());
        let l = list(&first, &pass).unwrap();
        assert!(l.partial && l.note.is_some() && l.files > 0, "{l:?}");
        let e = extract(&d.join("htb_multivol_hp.part4.rar"), &d.join("out"), &job(), &pass).unwrap_err().to_string();
        assert!(e.contains("the first part"), "{e}");
        std::fs::remove_dir_all(d).unwrap();
    }

    /// Asked once, told when it's wrong, and nothing half-made stays; giving up is a cancel.
    #[test]
    fn passwords() {
        for f in ["per_file_rar300_password.rar", "htb_multivol_hp.part1.rar"] {
            let d = tmpdir();
            let asked = Cell::new(0);
            let answer = |t: Try| {
                assert_eq!(t == Try::First, asked.get() == 0);
                asked.set(asked.get() + 1);
                Some(if t == Try::First { "nope" } else { "password" }.to_owned())
            };
            extract(&sample(f), &d.join("out"), &job(), &answer).unwrap();
            assert_eq!(asked.get(), 2, "{f}");
            assert!(files(&d.join("out")).iter().all(|f| f.1 > 0));
            let e = extract(&sample(f), &d.join("out"), &job(), &|_| None).unwrap_err();
            assert_eq!(e.kind(), io::ErrorKind::Interrupted);
            std::fs::remove_dir_all(d).unwrap();
        }
        // Names that aren't locked are listed without asking.
        let l = list(&sample("per_file_rar300_password.rar"), &|_| panic!("asked")).unwrap();
        assert_eq!(l.rows[0].name, "hello.txt");
    }

    /// Links aren't made; files stored as another one's copy are whole.
    #[test]
    fn links() {
        let d = tmpdir();
        extract(&sample("flat_links.rar"), &d.join("out"), &job(), &|_| None).unwrap();
        let got = files(&d.join("out"));
        let names: Vec<_> = got.iter().map(|f| f.0.as_str()).collect();
        assert_eq!(names, ["b/copy.txt", "b/hard.txt", "c/target.txt", "local.txt"]);
        let read = |n: &str| std::fs::read(d.join("out").join(n)).unwrap();
        assert!(read("b/copy.txt") == read("c/target.txt") && read("b/hard.txt") == read("c/target.txt"));
        std::fs::remove_dir_all(d).unwrap();
    }

    /// A RAR 5 archive of stored files with any names, made here: no tool writes these.
    fn stored(entries: &[(&str, &[u8])]) -> Vec<u8> {
        fn vint(mut n: usize) -> Vec<u8> {
            let mut v = vec![];
            while n > 127 {
                v.push(n as u8 | 128);
                n >>= 7;
            }
            v.push(n as u8);
            v
        }
        let crc = |b: &[u8]| {
            let mut c = flate2::Crc::new();
            c.update(b);
            c.sum().to_le_bytes()
        };
        let block = |body: Vec<u8>| {
            let mut b = vint(body.len());
            b.extend(body);
            [crc(&b).to_vec(), b].concat()
        };
        let mut out = b"Rar!\x1a\x07\x01\x00".to_vec();
        out.extend(block(vec![1, 0, 0]));
        for (name, data) in entries {
            let mut h = vec![2, 2];
            h.extend(vint(data.len())); // packed
            h.push(4); // has a CRC
            h.extend(vint(data.len()));
            h.push(0);
            h.extend(crc(data));
            h.extend([0, 1]); // stored, made on Unix
            h.extend(vint(name.len()));
            h.extend(name.as_bytes());
            out.extend(block(h));
            out.extend(*data);
        }
        out.extend(block(vec![5, 0, 0]));
        out
    }

    #[test]
    fn names_stay_inside_and_nothing_is_replaced() {
        let d = tmpdir();
        let rar = d.join("evil.rar");
        std::fs::write(
            &rar,
            stored(&[("../../up.txt", b"1"), ("/abs.txt", b"2"), ("a/x", b"first"), ("a/x", b"second"), ("..", b"3")]),
        )
        .unwrap();
        extract(&rar, &d.join("out"), &job(), &|_| None).unwrap();
        let want = [("a/x", 5), ("abs.txt", 1), ("up.txt", 1)].map(|(n, s)| (n.to_owned(), s));
        assert_eq!(files(&d.join("out")), want);
        assert_eq!(std::fs::read(d.join("out/a/x")).unwrap(), b"first");
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn damaged_and_cancelled() {
        let d = tmpdir();
        let rar = d.join("a.rar");
        let mut b = stored(&[("a.txt", b"hello")]);
        std::fs::write(&rar, &b).unwrap();
        let j = job();
        j.cancel_flag().store(true, Ordering::Relaxed);
        assert_eq!(extract(&rar, &d.join("out"), &j, &|_| None).unwrap_err().kind(), io::ErrorKind::Interrupted);
        let at = b.windows(5).position(|w| w == b"hello").unwrap();
        b[at] = b'j';
        std::fs::write(&rar, &b).unwrap();
        let e = extract(&rar, &d.join("out"), &job(), &|_| None).unwrap_err().to_string();
        assert_eq!(e, "The archive is damaged (at “a.txt”)");
        std::fs::write(&rar, b"not a rar").unwrap();
        assert!(list(&rar, &|_| None).unwrap_err().to_string().contains("isn't a RAR"));
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn sets_by_name() {
        let names = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let there = names(&["b.rar", "a.part2.rar", "a.part1.rar", "a.part3.rar", "a.txt", "b.r00", "c.rar"]);
        assert_eq!(
            set_of("a.part2.rar", there.clone()).unwrap(),
            names(&["a.part1.rar", "a.part2.rar", "a.part3.rar"])
        );
        assert_eq!(set_of("b.rar", there.clone()).unwrap(), names(&["b.rar", "b.r00"]));
        assert_eq!(set_of("c.rar", there).unwrap(), names(&["c.rar"]));
        assert!(set_of("a.part3.rar", names(&["a.part1.rar", "a.part3.rar"])).unwrap_err().starts_with("Part 2 "));
        assert!(set_of("a.part2.rar", names(&["a.part2.rar"])).unwrap_err().starts_with("Part 1 "));
    }
}
