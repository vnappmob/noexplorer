//! Workbooks for the Office viewer beyond the cells on screen (office.rs, design O14): .csv / .tsv
//! files read straight from their text, a selection's figures however big, and a search through
//! every sheet. No commands and no app state here: office.rs calls these on an open document.

use std::cmp::Ordering;

use amba_office::delimited::{DateOrder, DelimitedView, TypedValue, Typing, ViewOptions};
use amba_office::preview::{Document, Error, FindOptions, Limits, ViewFinder};
use amba_office::xlsx::tile_codec::{TILE_FORMAT_VERSION, decode_tile};
use amba_office::xlsx::view::{AxisRun, CellRange, SheetLayout};
use serde::{Deserialize, Serialize};

/// Cells one search answers at most (amba's own default for a sheet).
const FIND_MAX: usize = 10_000;
/// Rows looked at to tell how a file writes its numbers and dates.
const SAMPLE_ROWS: u32 = 500;
/// Characters of a found cell shown in the list of results.
const SNIPPET: usize = 120;

/// True for a text file read as a sheet, by its name.
pub fn is_text(key: &str) -> bool {
    let ext = key.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    ext == "csv" || ext == "tsv"
}

/// A .csv / .tsv file as a one-sheet workbook. Cells show the text exactly as the file has it;
/// numbers and dates are only read for sums and filters (amba's conversion to .xlsx would hold the
/// file many times over and rewrite `1.50` as `1.5`).
pub struct Csv {
    view: DelimitedView,
    name: String,
}

impl Csv {
    /// `delimiter`: the one it's split at; none tells it from the first line.
    pub fn open(bytes: Vec<u8>, name: &str, delimiter: Option<char>) -> Csv {
        let opts = ViewOptions::named(name);
        let opts = delimiter.map_or(opts.clone(), |d| opts.with_delimiter(d));
        let plain = DelimitedView::open(bytes, &opts);
        let typing = typing_of(&plain);
        // Opened again from its decoded text only to switch the typing on: the view has no setter.
        let delimiter = plain.delimiter();
        let view = DelimitedView::open(
            plain.text().to_owned().into_bytes(),
            &opts.with_delimiter(delimiter).with_typing(typing),
        );
        let stem = name.rsplit_once('.').map_or(name, |(s, _)| s);
        Csv { view, name: stem.to_owned() }
    }

    pub fn view(&self) -> &DelimitedView {
        &self.view
    }

    /// The layout as `Document::sheet_layout_json` writes a worksheet's.
    pub fn layout_json(&self) -> Result<String, Error> {
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Layout<'a> {
            format_version: u32,
            sheet_names: [&'a str; 1],
            sheet_index: u32,
            date1904: bool,
            complete: bool,
            rows_read: Option<u32>,
            tables: [u8; 0],
            #[serde(flatten)]
            layout: SheetLayout,
        }
        serde_json::to_string(&Layout {
            format_version: TILE_FORMAT_VERSION,
            sheet_names: [&self.name],
            sheet_index: 0,
            date1904: false,
            complete: true,
            rows_read: None,
            tables: [],
            layout: self.view.layout(),
        })
        .map_err(|e| Error::Corrupt(e.to_string()))
    }

    pub fn tile(&self, rows: [u32; 2], cols: [u32; 2]) -> Vec<u8> {
        as_written(self.view.tile(rows[0]..rows[1], cols[0]..cols[1]))
    }

    pub fn find(&self, query: &str, opts: FindOptions, limits: &Limits) -> Result<Vec<(u32, u32)>, Error> {
        Ok(ViewFinder::new().delimited_find_page(&self.view, query, opts, (0, 0), FIND_MAX, limits)?.cells)
    }

    pub fn stats(&self, rows: &[(u32, u32)], cols: (u32, u32), limits: &Limits) -> Result<Stats, Error> {
        merged(rows, cols, |r| self.view.stats(r, limits))
    }
}

/// Clears the "number format is General" flag of a tile's styles. The grid redraws a General number
/// from its value to fit the column (`1.234,50` as `1234.5`, a date as its day count); without the
/// flag it shows the cell's own text. The byte layout is the one in amba's `xlsx::tile_codec`.
fn as_written(mut tile: Vec<u8>) -> Vec<u8> {
    const HEADER: usize = 44;
    const STYLE: usize = 44;
    const NUM_FLAGS: usize = 13;
    let u32_at = |t: &[u8], at: usize| {
        t.get(at..at + 4).map_or(0, |b| u32::from_le_bytes(b.try_into().expect("4 bytes")) as usize)
    };
    let mut at = HEADER + 4;
    for _ in 0..u32_at(&tile, HEADER) {
        at += 4 + u32_at(&tile, at);
    }
    for i in 0..u32_at(&tile, at) {
        if let Some(b) = tile.get_mut(at + 4 + i * STYLE + NUM_FLAGS) {
            *b &= !1;
        }
    }
    tile
}

/// How the file writes numbers (`1,234.5` or `1.234,5`) and dates (which of day and month comes
/// first), told from its first rows. Dates that could be either way stay text.
fn typing_of(view: &DelimitedView) -> Typing {
    let (en, vi) = (Typing::en_us(), Typing::vi());
    let is_number = |t: &Typing, f: &str| matches!(t.type_field(f), TypedValue::Number(_) | TypedValue::Percent(_));
    let (mut as_en, mut as_vi, mut day_first, mut month_first) = (0, 0, false, false);
    for (_, rec) in view.rows(0..SAMPLE_ROWS) {
        for f in &rec {
            as_en += u32::from(is_number(&en, f));
            as_vi += u32::from(is_number(&vi, f));
            let mut parts = f.split('/').map(|p| p.parse::<u32>());
            if let (Some(Ok(a)), Some(Ok(b)), Some(Ok(_)), None) =
                (parts.next(), parts.next(), parts.next(), parts.next())
            {
                day_first |= a > 12 && a <= 31 && b <= 12;
                month_first |= b > 12 && b <= 31 && a <= 12;
            }
        }
    }
    let comma_decimal = match as_en.cmp(&as_vi) {
        Ordering::Less => true,
        Ordering::Greater => false,
        // Either reads as well: a file split at `;` is one whose comma is the decimal mark.
        Ordering::Equal => view.delimiter() == ';',
    };
    let dates = match (day_first, month_first) {
        (true, false) => DateOrder::Dmy,
        (false, true) => DateOrder::Mdy,
        _ => DateOrder::IsoOnly,
    };
    (if comma_decimal { vi } else { en }).with_dates(dates)
}

/// A selection's figures, as Excel's status bar counts them.
#[derive(Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub count: u64,
    pub numeric_count: u64,
    pub sum: f64,
    pub min: Option<f64>,
    pub max: Option<f64>,
}

/// The figures of columns `cols` over runs of rows (all inclusive): the rows a filter chosen in the
/// view hides are simply not in the runs. Rows and columns the file hides are left out by amba.
pub fn stats(doc: &mut Document, sheet: usize, rows: &[(u32, u32)], cols: (u32, u32)) -> Result<Stats, Error> {
    merged(rows, cols, |r| doc.sheet_stats(sheet, r))
}

fn merged(
    rows: &[(u32, u32)],
    cols: (u32, u32),
    mut one: impl FnMut(CellRange) -> Result<String, Error>,
) -> Result<Stats, Error> {
    let mut out = Stats::default();
    for &(first_row, last_row) in rows {
        let json = one(CellRange { first_row, last_row, first_col: cols.0, last_col: cols.1 })?;
        let s: Stats = serde_json::from_str(&json).map_err(|e| Error::Corrupt(e.to_string()))?;
        out.count += s.count;
        out.numeric_count += s.numeric_count;
        out.sum += s.sum;
        let pick = |a: Option<f64>, b: Option<f64>, f: fn(f64, f64) -> f64| match (a, b) {
            (Some(a), Some(b)) => Some(f(a, b)),
            (a, b) => a.or(b),
        };
        out.min = pick(out.min, s.min, f64::min);
        out.max = pick(out.max, s.max, f64::max);
    }
    Ok(out)
}

/// A cell the workbook-wide search found, with the start of what it shows.
#[derive(Debug, PartialEq, Serialize)]
pub struct Hit {
    pub sheet: usize,
    pub row: u32,
    pub col: u32,
    pub text: String,
}

#[derive(Debug, Default, Serialize)]
pub struct Found {
    pub hits: Vec<Hit>,
    /// Where the next page starts (sheet, row, column); null at the end.
    pub next: Option<(usize, u32, u32)>,
}

/// The first `limit` matches over every visible sheet from cell `from` on. Cells the file hides
/// are skipped: there would be nothing to show.
pub fn find_all(
    doc: &mut Document,
    query: &str,
    opts: FindOptions,
    from: (usize, u32, u32),
    limit: usize,
) -> Result<Found, Error> {
    let page = doc.workbook_find_page(query, opts, from, limit)?;
    let mut out = Found { hits: Vec::with_capacity(page.cells.len()), next: page.next };
    let mut at: Option<(usize, SheetLayout)> = None;
    for (sheet, row, col) in page.cells {
        if at.as_ref().is_none_or(|(s, _)| *s != sheet) {
            at = Some((sheet, doc.sheet_layout(sheet)?.layout));
        }
        let l = &at.as_ref().expect("set above").1;
        if hidden(&l.rows, row).unwrap_or(l.rows_hidden_by_default) || hidden(&l.cols, col).unwrap_or(false) {
            continue;
        }
        let tile = doc.sheet_tile(sheet, row..row + 1, col..col + 1)?;
        let tile = decode_tile(&tile).map_err(Error::Corrupt)?;
        let text = tile
            .cells
            .iter()
            .find(|c| c.row == row && c.col == col)
            .and_then(|c| c.text.as_deref())
            .unwrap_or_default()
            .trim();
        out.hits.push(Hit { sheet, row, col, text: text.chars().take(SNIPPET).collect() });
    }
    Ok(out)
}

/// Whether row or column `i` is hidden, from the ascending runs; `None` when no run has it.
fn hidden(runs: &[AxisRun], i: u32) -> Option<bool> {
    let k = runs.partition_point(|r| r.last < i);
    runs.get(k).filter(|r| r.first <= i).map(|r| r.hidden)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn csv(text: &str, name: &str) -> Csv {
        Csv::open(text.as_bytes().to_vec(), name, None)
    }
    fn sum(c: &Csv, col: u32) -> Stats {
        c.stats(&[(1, 1_000_000)], (col, col), &Limits::page()).unwrap()
    }

    #[test]
    fn csv_names() {
        assert!(is_text("a/Report.CSV") && is_text("b.tsv"));
        assert!(!is_text("csv") && !is_text("a.txt") && !is_text("a.csv.gz"));
    }

    #[test]
    fn csv_numbers_read_as_the_file_writes_them() {
        let en = csv("name,amount\na,\"1,234.50\"\nb,2.25\n", "x.csv");
        assert_eq!(sum(&en, 1).sum, 1236.75);
        let vi = csv("name;amount\na;1.234,5\nb;2,25\n", "x.csv");
        assert_eq!(sum(&vi, 1).sum, 1236.75);
        // Nothing tells the two apart but the separator.
        assert_eq!(sum(&csv("n\ta\nx\t1.5\n", "x.tsv"), 1).sum, 1.5);
        // The text stays as written, and codes with leading zeros aren't numbers.
        let codes = csv("id,v\n007,1.50\n", "x.csv");
        let t = decode_tile(&codes.tile([0, 8], [0, 8])).unwrap();
        assert!(t.cells.iter().any(|c| c.text.as_deref() == Some("1.50")));
        assert_eq!(sum(&codes, 0).numeric_count, 0);
        // Not General, or the grid would write the numbers its own way; nothing else changes.
        let raw = decode_tile(&codes.view.tile(0..8, 0..8)).unwrap();
        assert!(raw.styles.iter().any(|s| s.num_flags & 1 == 1) && t.styles.iter().all(|s| s.num_flags & 1 == 0));
        assert_eq!((t.styles.len(), t.cells.len()), (raw.styles.len(), raw.cells.len()));
        assert!(t.styles.iter().zip(&raw.styles).all(|(a, b)| a.font_name == b.font_name && a.borders == b.borders));
    }

    #[test]
    fn csv_layout_find_and_runs() {
        let c = csv("City,Qty\nHuế,1\nHà Nội,2\nHuế,4\n", "cities.csv");
        let l: serde_json::Value = serde_json::from_str(&c.layout_json().unwrap()).unwrap();
        assert_eq!(l["sheetNames"][0], "cities");
        assert_eq!(
            (l["lastRow"].as_u64(), l["lastCol"].as_u64(), l["complete"].as_bool()),
            (Some(3), Some(1), Some(true))
        );
        assert_eq!(c.find("huế", FindOptions::default(), &Limits::page()).unwrap(), vec![(1, 0), (3, 0)]);
        // Row 2 filtered out of the view: only the other two count.
        let s = c.stats(&[(1, 1), (3, 3)], (0, 1), &Limits::page()).unwrap();
        assert_eq!((s.count, s.numeric_count, s.sum, s.min, s.max), (4, 2, 5.0, Some(1.0), Some(4.0)));
    }

    #[test]
    fn hidden_runs() {
        let run = |first, last, hidden| AxisRun { first, last, size: 15.0, hidden };
        let runs = [run(2, 4, true), run(7, 7, false)];
        assert_eq!(
            [1, 2, 4, 5, 7, 8].map(|i| hidden(&runs, i)),
            [None, Some(true), Some(true), None, Some(false), None]
        );
    }
}
