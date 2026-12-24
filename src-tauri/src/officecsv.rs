//! Editing .csv / .tsv files as a table (ADR-091): what the user did to the cells
//! (`officecells::Act`, the same as a workbook's) or to whole rows and columns, straight to the
//! file's new bytes through amba's `DelimitedDoc`. Records nobody touched keep their own bytes;
//! encoding, byte order mark, separator and line ends stay as they were.
//!
//! A text file holds text: what's typed is what's written (`007`, `1.50`, `=A1+B1`), and nothing it
//! can't keep (looks, merges, filters) is taken. Numbers and dates are only read to sort and to go
//! on with a series, and are written back the way the cell beside them is.
//!
//! No sessions here: officeedit.rs keeps undo, the recovery copy and the save.

use crate::officecells::{Act, Area, MAX_REPLACED, What, too_big};
use amba::delimited::{DateOrder, DelimitedDoc, DelimitedView, EditError, TypedValue, ViewOptions, delimiter_for};
use amba::xlsx::fill_series::{self, FillOut, FillSource, FillValue};
use amba::xlsx::{replace, sort};
use amba_office as amba;
use serde_json::Value;
use std::collections::BTreeMap;

/// What came of an act.
#[derive(Debug, Default)]
pub struct Done {
    /// The file's new bytes; None when there was nothing to change.
    pub bytes: Option<Vec<u8>>,
    pub what: String,
    pub note: Option<String>,
    /// Cells changed by a replace.
    pub count: Option<usize>,
}

const CANT: &str = "A .csv or .tsv file only holds text: it can't keep this";

/// A file that would come back from amba as it is, byte for byte; else why it's only for viewing.
pub fn check(bytes: &[u8], name: &str) -> Result<(), String> {
    // A workbook under a .csv name, or no text at all. UTF-16 has zeros of its own.
    let utf16 = bytes.starts_with(&[0xFF, 0xFE]) || bytes.starts_with(&[0xFE, 0xFF]);
    if bytes.starts_with(b"PK\x03\x04") || (!utf16 && bytes.contains(&0)) {
        return Err("This isn't a text file inside: it can only be viewed".into());
    }
    match DelimitedDoc::open(bytes.to_vec(), &ViewOptions::named(name)).save() {
        Ok(b) if b == bytes => Ok(()),
        _ => Err("Parts of this file can't be read as text and would be lost: it can only be viewed".into()),
    }
}

/// The cells to write, by row.
type Writes = BTreeMap<u32, BTreeMap<u32, String>>;

fn put(w: &mut Writes, row: u32, col: u32, text: impl Into<String>) {
    w.entry(row).or_default().insert(col, text.into());
}

/// An open file: `now` its bytes, `view` the same read as a table (its separator is the file's).
pub struct Table<'a> {
    pub now: &'a [u8],
    pub view: &'a DelimitedView,
    pub name: &'a str,
}

impl Table<'_> {
    fn doc(&self) -> DelimitedDoc {
        let opts = ViewOptions::named(self.name).with_delimiter(self.view.delimiter());
        DelimitedDoc::open(self.now.to_vec(), &opts)
    }

    fn cell(&self, row: u32, col: u32) -> String {
        self.view.cell(row, col).unwrap_or_default()
    }

    /// What an editor of the cell starts from.
    pub fn at(&self, row: u32, col: u32) -> String {
        self.cell(row, col)
    }

    /// `a` cut to what the file holds; None when that's nothing.
    fn used(&self, a: Area) -> Option<Area> {
        let last_row = if a.whole() && a.first_row == 0 { u32::MAX } else { a.last_row };
        let r = Area {
            last_row: last_row.min(self.view.row_count().checked_sub(1)?),
            last_col: a.last_col.min(self.view.col_count().checked_sub(1)?),
            ..a
        };
        (r.first_row <= r.last_row && r.first_col <= r.last_col).then_some(r)
    }

    /// Fields in the first record: how wide a new row is.
    fn width(&self) -> u32 {
        self.view.rows(0..1).next().map_or(0, |(_, r)| r.len() as u32)
    }

    pub fn act(&self, act: Act) -> Result<Done, String> {
        let mut w = Writes::new();
        let mut count = None;
        let mut note = None;
        let what = match act {
            Act::Type { row, col, text, area, .. } => {
                let one = Area { first_row: row, last_row: row, first_col: col, last_col: col };
                let a = area.unwrap_or(one);
                let a = if a.whole() { self.used(a).unwrap_or(one) } else { a };
                too_big(a.cells())?;
                for r in a.first_row..=a.last_row {
                    for c in a.first_col..=a.last_col {
                        put(&mut w, r, c, text.as_str());
                    }
                }
                "Typing"
            }
            Act::Clear { what: What::Formats, .. } => return Err(CANT.into()),
            Act::Clear { area, .. } => {
                if let Some(a) = self.used(area) {
                    self.clear(&mut w, a);
                }
                "Clear"
            }
            Act::Paste { what: What::Formats, .. } => return Err(CANT.into()),
            Act::Paste { area, from, rows, cut, .. } => {
                self.paste(&mut w, area, from, rows, cut)?;
                "Paste"
            }
            Act::PasteCells { row, col, cells, .. } => {
                too_big(cells.len() * cells.iter().map(Vec::len).max().unwrap_or(0))?;
                for (i, line) in cells.iter().enumerate() {
                    for (j, c) in line.iter().enumerate() {
                        if let Some(c) = c {
                            put(&mut w, row + i as u32, col + j as u32, c.value.as_str());
                        }
                    }
                }
                "Paste"
            }
            Act::Fill { source, target, toggle, .. } => {
                self.fill(&mut w, source, target, toggle)?;
                "Fill"
            }
            Act::Sort { area, col, descending, header, .. } => {
                self.sort(&mut w, area, col, descending, header)?;
                "Sort"
            }
            Act::Replace { find, with, case, whole, at, .. } => {
                let o = replace::Options { match_case: case, entire_cell: whole, ..Default::default() };
                let new = |t: &str| replace::replace_in_text(t, &find, &with, &o);
                let mut n = 0;
                match at {
                    Some((r, c)) => {
                        if let Some(t) = new(&self.cell(r, c)) {
                            put(&mut w, r, c, t);
                            n = 1;
                        }
                    }
                    None => {
                        'all: for (r, rec) in self.view.rows(0..u32::MAX) {
                            for (c, t) in rec.iter().enumerate() {
                                let Some(t) = new(t) else { continue };
                                if n == MAX_REPLACED {
                                    note = Some(format!("Stopped after {MAX_REPLACED}: replace again for the rest"));
                                    break 'all;
                                }
                                put(&mut w, r, c as u32, t);
                                n += 1;
                            }
                        }
                    }
                }
                count = Some(n);
                "Replace"
            }
            Act::Style { .. }
            | Act::Border { .. }
            | Act::Number { .. }
            | Act::Merge { .. }
            | Act::Unmerge { .. }
            | Act::Filter { .. }
            | Act::Rule { .. }
            | Act::ShowAll { .. } => return Err(CANT.into()),
        };
        let mut doc = self.doc();
        self.write(&mut doc, &w)?;
        let done = self.finish(&doc, &w, what)?;
        Ok(Done { note: note.or(done.note), count, ..done })
    }

    /// Whole rows and columns put in or taken out: the ops the rows' and columns' menus send
    /// (amba's names for a workbook's).
    pub fn lines(&self, ops: &Value) -> Result<Done, String> {
        let mut doc = self.doc();
        let mut what = "";
        for op in ops.as_array().map_or(&[][..], Vec::as_slice) {
            let n = op["count"].as_u64().and_then(|n| u32::try_from(n).ok()).unwrap_or(1);
            // Rows count from 1 here; columns have their letters.
            let row = |k: &str| op[k].as_u64().and_then(|r| u32::try_from(r).ok()?.checked_sub(1)).ok_or("No such row");
            let col = |k: &str| op[k].as_str().and_then(col_index).ok_or("No such column");
            let rows = doc.row_count();
            what = match op["op"].as_str().unwrap_or_default() {
                "insert_rows" => {
                    let at = row("before")?;
                    // Under the last row it's empty already.
                    if at < rows {
                        too_big(n as usize)?;
                        doc.insert_rows(at, n).map_err(said)?;
                        // As wide as the others, or a program reading the file skips it as a blank line.
                        if let Some(last) = self.width().checked_sub(1) {
                            for r in at..at + n {
                                doc.set_cell(r, last, "").map_err(said)?;
                            }
                        }
                    }
                    "Insert rows"
                }
                "delete_rows" => {
                    let at = row("from")?;
                    if at < rows {
                        doc.delete_rows(at, n).map_err(said)?;
                    }
                    "Delete rows"
                }
                "insert_cols" => {
                    let at = col("before")?;
                    if at < self.view.col_count() {
                        doc.insert_cols(at, n).map_err(said)?;
                    }
                    "Insert columns"
                }
                "delete_cols" => {
                    let at = col("from")?;
                    if at < self.view.col_count() {
                        doc.delete_cols(at, n).map_err(said)?;
                    }
                    "Delete columns"
                }
                _ => return Err(CANT.into()),
            };
        }
        self.finish(&doc, &Writes::new(), what)
    }

    /// What a sort takes and whether it starts with headers. Always whole records: a sort that
    /// pulled one column away from the others would mix up the data for good.
    pub fn block(&self, area: Area) -> Result<(Area, bool), String> {
        const NONE: &str = "There's nothing to sort: select a cell in the data";
        let last_col = self.view.col_count().checked_sub(1).ok_or(NONE)?;
        let a = self.used(Area { first_col: 0, last_col, ..area }).ok_or(NONE)?;
        let (mut first, mut last) = (a.first_row, a.last_row);
        if first == last {
            // The rows around the cell, up to a blank line.
            let mut start = 0;
            let mut end = None;
            for (r, rec) in self.view.rows(0..u32::MAX) {
                if rec.iter().any(|f| !f.is_empty()) {
                    continue;
                }
                if r < first {
                    start = r + 1;
                } else {
                    end = Some(r);
                    break;
                }
            }
            last = end.unwrap_or(self.view.row_count()).checked_sub(1).ok_or(NONE)?;
            first = start;
        }
        if first >= last {
            return Err(NONE.into());
        }
        let line = |r: u32| -> Vec<sort::SortValue> {
            let rec = self.view.rows(r..r + 1).next().map(|x| x.1).unwrap_or_default();
            rec.iter().map(|f| self.sort_value(f)).collect()
        };
        let top = line(first);
        // The first line of such a file nearly always names its columns, numbers under it or not.
        let names = first == 0 && top.len() > 1 && top.iter().all(|v| matches!(v, sort::SortValue::Text(_)));
        let header = names || sort::looks_like_header(&top, &line(first + 1));
        Ok((Area { first_row: first, last_row: last, first_col: 0, last_col }, header))
    }

    fn sort_value(&self, text: &str) -> sort::SortValue {
        match self.view.value_of(text) {
            TypedValue::Number(n) | TypedValue::Percent(n) | TypedValue::Date(n) => sort::SortValue::Number(n),
            TypedValue::Bool(b) => sort::SortValue::Bool(b),
            _ => sort::SortValue::text(text),
        }
    }

    fn sort(&self, w: &mut Writes, a: Area, col: u32, descending: bool, header: bool) -> Result<(), String> {
        let a = self.used(a).ok_or("There's nothing to sort")?;
        let first = a.first_row + u32::from(header);
        let rows: Vec<Vec<String>> = self.view.rows(first..a.last_row + 1).map(|(_, r)| r).collect();
        let field = |r: &[String], c: u32| r.get(c as usize).cloned().unwrap_or_default();
        let keys: Vec<_> = rows.iter().map(|r| self.sort_value(&field(r, col))).collect();
        for (to, from) in sort::sort_order(&keys, descending).into_iter().enumerate() {
            if to == from {
                continue;
            }
            for c in a.first_col..=a.last_col {
                let t = field(&rows[from], c);
                if t != field(&rows[to], c) {
                    put(w, first + to as u32, c, t);
                }
            }
        }
        Ok(())
    }

    fn clear(&self, w: &mut Writes, a: Area) {
        for (r, rec) in self.view.rows(a.first_row..a.last_row + 1) {
            for c in a.first_col..=a.last_col.min((rec.len() as u32).saturating_sub(1)) {
                if rec.get(c as usize).is_some_and(|t| !t.is_empty()) {
                    put(w, r, c, "");
                }
            }
        }
    }

    fn paste(&self, w: &mut Writes, to: Area, from: Area, rows: Option<Vec<u32>>, cut: bool) -> Result<(), String> {
        let from = if from.whole() { self.used(from).ok_or("There's nothing to paste")? } else { from };
        let rows = rows.unwrap_or_else(|| (from.first_row..=from.last_row).collect());
        let (n, k) = (rows.len() as u32, from.last_col - from.first_col + 1);
        if n == 0 {
            return Err("There's nothing to paste".into());
        }
        // A selection some whole blocks big is filled with them, as in a workbook.
        let (th, tw) = (to.last_row - to.first_row + 1, to.last_col - to.first_col + 1);
        let tile = !cut && !to.whole() && th % n == 0 && tw % k == 0;
        let (th, tw) = if tile { (th, tw) } else { (n, k) };
        too_big(th as usize * tw as usize)?;
        let held: Vec<Vec<String>> =
            rows.iter().map(|r| self.view.rows(*r..r + 1).next().map(|x| x.1).unwrap_or_default()).collect();
        if cut && let Some(a) = self.used(from) {
            self.clear(w, a);
        }
        for r in 0..th {
            for c in 0..tw {
                let t = held[(r % n) as usize].get((from.first_col + c % k) as usize).cloned().unwrap_or_default();
                put(w, to.first_row + r, to.first_col + c, t);
            }
        }
        Ok(())
    }

    fn fill(&self, w: &mut Writes, source: Area, target: Area, toggle: bool) -> Result<(), String> {
        let rect = |a: Area| fill_series::Rect {
            first_row: a.first_row,
            last_row: a.last_row,
            first_col: a.first_col,
            last_col: a.last_col,
        };
        let get = |r: u32, c: u32| {
            let t = self.cell(r, c);
            let (value, date) = match self.view.value_of(&t) {
                _ if t.is_empty() => (FillValue::Empty, false),
                TypedValue::Number(n) if !t.contains(['e', 'E']) => (FillValue::Number(n), false),
                // The number as it's written: 15 % goes on to 16 %, not to 1.15.
                TypedValue::Percent(n) if !t.contains(['e', 'E']) => (FillValue::Number(tidy(n * 100.0)), false),
                TypedValue::Date(n) => (FillValue::Number(n), true),
                // A time's minutes aren't a counter (`2026-12-24 10:00`), and the rest is copied:
                // amba copies an "error" as it is.
                TypedValue::Text if !t.contains(':') => (FillValue::Text(t), false),
                _ => (FillValue::Error(t), false),
            };
            FillSource { value, formula: None, date }
        };
        for f in fill_series::plan_fill(rect(source), rect(target), get, toggle, false)? {
            let like = || self.cell(f.src_row, f.src_col);
            let t = match f.out {
                FillOut::Value(FillValue::Number(n)) => self.written_like(n, &like()),
                FillOut::Value(FillValue::Text(t) | FillValue::Error(t)) | FillOut::Formula(t) => t,
                FillOut::Value(FillValue::Empty) => String::new(),
                FillOut::Value(FillValue::Bool(_)) => like(),
            };
            put(w, f.row, f.col, t);
        }
        Ok(())
    }

    /// `n` the way `like` is written: its decimals, thousands, percent sign or date order.
    fn written_like(&self, n: f64, like: &str) -> String {
        let Some(typing) = self.view.typing() else { return n.to_string() };
        if let TypedValue::Date(_) = typing.type_field(like) {
            let day = chrono::NaiveDate::from_ymd_opt(1899, 12, 30)
                .and_then(|d| d.checked_add_signed(chrono::Duration::try_days(n.round() as i64)?));
            let Some(d) = day else { return like.into() };
            if like.contains('-') {
                return d.format("%Y-%m-%d").to_string();
            }
            let parts: Vec<&str> = like.split('/').take(2).collect();
            // 05/11 has its zeros, 5/11 doesn't; 15/11 doesn't say, and zeros are the usual way.
            let bare = parts.iter().any(|p| p.len() == 1);
            let f = match (typing.dates == DateOrder::Mdy, bare) {
                (false, false) => "%d/%m/%Y",
                (false, true) => "%-d/%-m/%Y",
                (true, false) => "%m/%d/%Y",
                (true, true) => "%-m/%-d/%Y",
            };
            return d.format(f).to_string();
        }
        let body = like.trim_end_matches(|c: char| c == '%' || c.is_whitespace());
        let had = body.split_once(typing.decimal).map_or(0, |(_, f)| f.len());
        // Its own decimals, more when the number needs them (1, 1.25, 1.5…).
        let need = tidy(n).to_string().split_once('.').map_or(0, |(_, f)| f.len());
        let plain = format!("{:.*}", had.max(need), tidy(n).abs());
        let (int, frac) = plain.split_once('.').map_or((plain.as_str(), None), |(i, f)| (i, Some(f)));
        let mut out = String::new();
        if n < 0.0 && plain.bytes().any(|b| (b'1'..=b'9').contains(&b)) {
            out.push('-');
        }
        let group = typing.thousands.filter(|t| body.contains(*t));
        for (i, d) in int.chars().enumerate() {
            if i > 0 && (int.len() - i) % 3 == 0 {
                out.extend(group);
            }
            out.push(d);
        }
        if let Some(f) = frac {
            out.push(typing.decimal);
            out.push_str(f);
        }
        out + &like[body.len()..]
    }

    /// Writes the cells that change. An empty text makes no new cell; a new row gets as many
    /// fields as the first one.
    fn write(&self, doc: &mut DelimitedDoc, w: &Writes) -> Result<(), String> {
        let width = self.width();
        for (&r, cells) in w {
            let now = doc.row(r).unwrap_or_default();
            let blank = now.iter().all(String::is_empty) && now.len() < 2;
            let mut new = false;
            for (&c, t) in cells {
                let t = t.trim();
                if t != now.get(c as usize).map_or("", String::as_str) {
                    doc.set_cell(r, c, t).map_err(said)?;
                    new = true;
                }
            }
            if new && blank && doc.row(r).is_some_and(|f| (f.len() as u32) < width) {
                doc.set_cell(r, width - 1, "").map_err(said)?;
            }
        }
        Ok(())
    }

    /// The document's bytes, read again before they count: the same rows, and in each cell written
    /// what was asked for.
    fn finish(&self, doc: &DelimitedDoc, w: &Writes, what: &str) -> Result<Done, String> {
        let none = || Done { what: what.into(), ..Default::default() };
        if !doc.is_modified() {
            return Ok(none());
        }
        let bytes = doc.save().map_err(said)?;
        if bytes == self.now {
            return Ok(none());
        }
        let opts = ViewOptions::named(self.name).with_delimiter(self.view.delimiter());
        let again = DelimitedDoc::open(bytes.clone(), &opts);
        let same = |r: u32, cells: &BTreeMap<u32, String>| {
            let row = again.row(r).unwrap_or_default();
            cells.iter().all(|(&c, t)| row.get(c as usize).map_or("", String::as_str) == t.trim())
        };
        // Blank lines at the very end may be one more or less: nothing is in them.
        let rows = again.row_count().abs_diff(doc.row_count()) <= 1;
        // Plain English letters read the same in any of them.
        let encoding = again.encoding() == doc.encoding() || bytes.is_ascii();
        if !rows || !encoding || !w.iter().all(|(&r, c)| same(r, c)) {
            return Err("This change was refused to protect the file: it wouldn't read back the same".into());
        }
        // Other programs (and NoExplorer, next time) tell the separator from the first line.
        let guess = |b: &[u8]| {
            let line = DelimitedView::head(b, &opts, 1).text().lines().next().unwrap_or("").to_owned();
            delimiter_for(&crate::officeedit::ext(self.name), &line)
        };
        let d = self.view.delimiter();
        let note = (guess(self.now) == d && guess(&bytes) != d).then(|| {
            let d = if d == '\t' { "tabs".into() } else { format!("“{d}”") };
            format!("The first line now has more of another separator than {d}: apps may split this file differently")
        });
        Ok(Done { bytes: Some(bytes), note, ..none() })
    }
}

/// Without the dust of binary fractions: 0.1 + 0.2 is 0.3.
fn tidy(n: f64) -> f64 {
    let r = (n * 1e10).round() / 1e10;
    if r.is_finite() { r } else { n }
}

/// `C` → 2.
fn col_index(name: &str) -> Option<u32> {
    if name.is_empty() || name.len() > 3 || !name.bytes().all(|b| b.is_ascii_uppercase()) {
        return None;
    }
    Some(name.bytes().fold(0, |n, b| n * 26 + u32::from(b - b'A') + 1) - 1)
}

fn said(e: EditError) -> String {
    match e {
        EditError::Unencodable { ch, .. } => format!(
            "This file is in an old encoding (Windows-1258) that has no “{ch}”. Save it as UTF-8 in another app to use it"
        ),
        _ => "That's too far outside the table".into(),
    }
}

#[cfg(test)]
#[path = "officecsv_tests.rs"]
mod tests;
