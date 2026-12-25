//! Single-stream compression under a .tar.xz, .tar.zst… or around one file (`access.log.gz`): the
//! decoded bytes of a stream, for archive.rs and viewer.rs. All in Rust, reading only (ADR-092).
//!
//! A file may hold several streams one after another (`cat a.gz b.gz`, pigz, pbzip2, pzstd): all are read.

use std::io::{self, BufRead, BufReader, Read};

use ruzstd::decoding::errors::{FrameDecoderError, ReadFrameHeaderError};
use ruzstd::decoding::{BlockDecodingStrategy, FrameDecoder};

/// Memory an .xz may ask for (KiB): `xz -9` needs 65 MB; a made-up header can claim 4 GB.
const XZ_MEMORY: u32 = 512 * 1024;

/// `input` decoded; `kind` as `archive::kind_of` names it. A plain .tar comes back as it is.
pub fn reader<'a>(kind: &str, input: impl Read + 'a) -> Box<dyn Read + 'a> {
    let input = BufReader::with_capacity(64 * 1024, input);
    match kind {
        "tgz" | "gz" => Box::new(flate2::bufread::MultiGzDecoder::new(input)),
        "txz" | "xz" => Box::new(lzma_rust2::XzReader::new_mem_limit(input, true, XZ_MEMORY)),
        "tbz" | "bz2" => Box::new(bzip2::bufread::MultiBzDecoder::new(input)),
        "tzst" | "zst" => Box::new(Zst { source: input, decoder: FrameDecoder::new(), open: false, any: false }),
        _ => Box::new(input),
    }
}

/// Every frame of a .zst (ruzstd's own reader stops after the first), with their checksums compared.
struct Zst<R> {
    source: BufReader<R>,
    decoder: FrameDecoder,
    /// Inside a frame.
    open: bool,
    /// A frame was read: the file's end is its end, not a broken file.
    any: bool,
}

impl<R: Read> Read for Zst<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        loop {
            if !self.open {
                if self.any && self.source.fill_buf()?.is_empty() {
                    return Ok(0);
                }
                match self.decoder.reset(&mut self.source) {
                    Ok(()) => self.open = true,
                    // Room other tools use for notes of their own.
                    Err(FrameDecoderError::ReadFrameHeaderError(ReadFrameHeaderError::SkipFrame {
                        length, ..
                    })) => {
                        let skipped = io::copy(&mut (&mut self.source).take(length.into()), &mut io::sink())?;
                        if skipped < u64::from(length) {
                            return Err(io::ErrorKind::UnexpectedEof.into());
                        }
                    }
                    Err(e) => return Err(io::Error::other(e)),
                }
                self.any = true;
                continue;
            }
            while self.decoder.can_collect() == 0 && !self.decoder.is_finished() {
                self.decoder
                    .decode_blocks(&mut self.source, BlockDecodingStrategy::UptoBlocks(1))
                    .map_err(io::Error::other)?;
            }
            let n = self.decoder.read(buf)?;
            if n > 0 {
                return Ok(n);
            }
            let told = self.decoder.get_checksum_from_data();
            if told.is_some() && told != self.decoder.get_calculated_checksum() {
                return Err(io::Error::other("This file is damaged (its checksum doesn't match)"));
            }
            self.open = false;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn all(kind: &str, bytes: &[u8]) -> io::Result<Vec<u8>> {
        let mut out = vec![];
        reader(kind, bytes).read_to_end(&mut out).map(|_| out)
    }

    /// "hello\n" by the usual tools (gzip, xz, bzip2, zstd).
    const HELLO: [(&str, &str); 4] = [
        ("gz", "1f8b0800000000000003cb48cdc9c9e7020020303a3606000000"),
        (
            "xz",
            "fd377a585a000004e6d6b44604c00a06210116000000000000000000aa308ea601000568656c6c6f0a000000a56097f194f6fde0000126063a933b0a1fb6f37d010000000004595a",
        ),
        ("bz2", "425a6839314159265359c1c080e2000001410000100244a00030cd00c3462997177245385090c1c080e2"),
        ("zst", "28b52ffd045831000068656c6c6f0a5388bd91"),
    ];

    fn unhex(s: &str) -> Vec<u8> {
        (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
    }

    #[test]
    fn reads_every_stream() {
        for (kind, hex) in HELLO {
            let one = unhex(hex);
            assert_eq!(all(kind, &one).unwrap(), b"hello\n", "{kind}");
            assert_eq!(all(kind, &[one.clone(), one.clone()].concat()).unwrap(), b"hello\nhello\n", "{kind} twice");
            assert!(all(kind, &one[..one.len() - 3]).is_err(), "{kind} cut short");
            assert!(all(kind, b"not compressed at all").is_err(), "{kind} garbage");
            let mut bad = one.clone();
            let at = bad.iter().position(|b| *b == b'h').unwrap_or(bad.len() / 2);
            bad[at] ^= 1;
            assert!(all(kind, &bad).is_err(), "{kind} damaged");
        }
    }

    #[test]
    fn zst_notes_are_skipped() {
        let hello = unhex(HELLO[3].1);
        let note = [&[0x50, 0x2A, 0x4D, 0x18, 3, 0, 0, 0][..], b"abc"].concat();
        assert_eq!(all("zst", &[&note[..], &hello, &note].concat()).unwrap(), b"hello\n");
        assert!(all("zst", &note[..9]).is_err());
    }
}
