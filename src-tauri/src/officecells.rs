//! What a user of Excel does to a sheet (design O16), worked out into amba's ops: typing a date or
//! a percentage, pasting with formulas that follow, the fill handle's series, borders, sorting the
//! block around a cell, filters saved in the file, replace. Nothing is written here: officeedit.rs
//! runs the ops through amba and its gate, and everything here only reads the workbook.

use crate::officeformula;
use amba::numfmt::{FormatOptions, InputClass, Locale, NumFormat, parse_grouped_number, parse_input};
use amba::verifier::refs::{self, RefEdit};
use amba::xlsx::auto_filter::{self, AutoFilter, FilterColumn};
use amba::xlsx::filter_criteria::{EvalContext, FilterCell};
use amba::xlsx::format::{self, CellFormat};
use amba::xlsx::view::{CellRange, CellValue, SheetState, ViewSheet, ViewWorkbook};
use amba::xlsx::{cell_name, fill_series, move_refs, paint, replace, sort};
use amba_office as amba;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::Read;

/// Cells one paste, fill or clear writes at most (amba's own limits are near it).
const MAX_CELLS: usize = 50_000;
/// Cells one Replace All changes at most.
pub const MAX_REPLACED: usize = 50_000;

/// 0-based, bounds included. Mirrors `Bounds` in officeview.ts.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Area {
    pub first_row: u32,
    pub first_col: u32,
    pub last_row: u32,
    pub last_col: u32,
}

impl Area {
    fn a1(&self) -> String {
        CellRange::from(*self).to_a1()
    }
    pub fn cells(&self) -> usize {
        (self.last_row - self.first_row + 1) as usize * (self.last_col - self.first_col + 1) as usize
    }
    fn has(&self, row: u32, col: u32) -> bool {
        (self.first_row..=self.last_row).contains(&row) && (self.first_col..=self.last_col).contains(&col)
    }
    /// Whole rows or whole columns: amba takes them as they are.
    pub fn whole(&self) -> bool {
        (self.first_row == 0 && self.last_row >= 1_048_575) || (self.first_col == 0 && self.last_col >= 16_383)
    }
    fn meets(&self, o: &Area) -> bool {
        self.first_row <= o.last_row
            && o.first_row <= self.last_row
            && self.first_col <= o.last_col
            && o.first_col <= self.last_col
    }
    fn covers(&self, o: &Area) -> bool {
        self.has(o.first_row, o.first_col) && self.has(o.last_row, o.last_col)
    }
}
impl From<Area> for CellRange {
    fn from(a: Area) -> CellRange {
        CellRange { first_row: a.first_row, first_col: a.first_col, last_row: a.last_row, last_col: a.last_col }
    }
}
impl From<CellRange> for Area {
    fn from(a: CellRange) -> Area {
        Area { first_row: a.first_row, first_col: a.first_col, last_row: a.last_row, last_col: a.last_col }
    }
}
impl From<sort::Rect> for Area {
    fn from(a: sort::Rect) -> Area {
        Area { first_row: a.first_row, first_col: a.first_col, last_row: a.last_row, last_col: a.last_col }
    }
}

/// A cell from another app: what typing it would be, and its look.
#[derive(Clone, Debug, Deserialize)]
pub struct Pasted {
    pub value: String,
    /// amba's `style` object.
    #[serde(default)]
    style: Option<Map<String, Value>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum What {
    All,
    Values,
    Formats,
}

/// One thing the user did. Mirrors `Act` in officeedit.ts.
#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "do", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Act {
    /// `text` typed into (row, col); into all of `area` with Ctrl+Enter.
    Type {
        sheet: String,
        row: u32,
        col: u32,
        text: String,
        area: Option<Area>,
    },
    Clear {
        sheet: String,
        area: Area,
        what: What,
    },
    /// Cells of this workbook, copied or cut. `rows`: the source rows that show, when some are filtered out.
    Paste {
        sheet: String,
        area: Area,
        from_sheet: String,
        from: Area,
        rows: Option<Vec<u32>>,
        cut: bool,
        what: What,
    },
    /// A block from another app, its top-left at (row, col).
    PasteCells {
        sheet: String,
        row: u32,
        col: u32,
        cells: Vec<Vec<Option<Pasted>>>,
        merges: Vec<Area>,
    },
    Fill {
        sheet: String,
        source: Area,
        target: Area,
        toggle: bool,
    },
    /// `style`: amba's `style` object, over each cell's own format.
    Style {
        sheet: String,
        area: Area,
        style: Map<String, Value>,
    },
    Border {
        sheet: String,
        area: Area,
        preset: String,
        color: Option<String>,
    },
    /// A number format: `code`, or a step from the one at (row, col): "more" / "fewer" decimals, "thousands".
    Number {
        sheet: String,
        area: Area,
        row: u32,
        col: u32,
        code: Option<String>,
        step: Option<String>,
    },
    Merge {
        sheet: String,
        area: Area,
        center: bool,
    },
    Unmerge {
        sheet: String,
        area: Area,
    },
    Sort {
        sheet: String,
        area: Area,
        col: u32,
        descending: bool,
        header: bool,
    },
    /// Turns a filter on over `area` (header row first), or off (`area` none).
    Filter {
        sheet: String,
        table: Option<String>,
        area: Option<Area>,
    },
    /// One column's rule in a filter; none lets every row through again.
    Rule {
        sheet: String,
        table: Option<String>,
        col: u32,
        rule: Option<FilterColumn>,
    },
    /// Every rule of the sheet's filters gone, the buttons stay.
    ShowAll {
        sheet: String,
    },
    Replace {
        sheet: String,
        find: String,
        with: String,
        case: bool,
        whole: bool,
        all_sheets: bool,
        at: Option<(u32, u32)>,
    },
}

/// The ops for an act, and what to tell the user about it.
#[derive(Debug, Default)]
pub struct Plan {
    pub ops: Vec<Value>,
    pub note: Option<String>,
    /// Cells changed by a replace.
    pub count: Option<usize>,
}

impl From<Vec<Value>> for Plan {
    fn from(ops: Vec<Value>) -> Plan {
        Plan { ops, ..Default::default() }
    }
}

/// What typing `text` into a cell formatted `code` stores.
#[derive(Debug, PartialEq)]
struct Typed {
    /// `value` or `formula` (and `text`) of a `set_cells` cell.
    cell: Map<String, Value>,
    /// The format a General cell takes with it.
    code: Option<String>,
}

fn cell(key: &str, v: Value) -> Map<String, Value> {
    Map::from_iter([(key.to_string(), v)])
}

/// The errors Excel takes when they're typed.
const ERRORS: [&str; 7] = ["#N/A", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#NULL!"];

fn error(e: &str) -> Map<String, Value> {
    let mut c = cell("value", json!(e));
    c.insert("error".into(), json!(true));
    c
}

/// A formula that is a copy of the one in `from`, not typed: one stored plain stays plain, where a typed
/// one could become an array formula and spill.
fn copied(mut c: Map<String, Value>, s: &ViewSheet, from: (u32, u32)) -> Map<String, Value> {
    if c.contains_key("formula") && !s.holds_array(from.0, from.1) {
        c.insert("plain".into(), json!(true));
    }
    c
}

/// Text, whatever it looks like.
fn words(s: &str) -> Typed {
    let mut c = cell("value", json!(s));
    c.insert("text".into(), json!(true));
    Typed { cell: c, code: None }
}

/// A formula Excel wouldn't take.
fn broken(t: &Typed) -> bool {
    t.cell.get("formula").and_then(Value::as_str).is_some_and(|f| officeformula::problem(f).is_some())
}

/// Numbers are read as the grid shows them (1,234.5); dates in the user's own order (`dmy`: 25/12),
/// and a number only the other way of writing makes sense of (1.234.567) that way.
fn read(text: &str, code: &str, date1904: bool, dmy: bool) -> Typed {
    let plain = |v: Value| Typed { cell: cell("value", v), code: None };
    let t = text.trim();
    if t.is_empty() {
        return plain(Value::Null);
    }
    if let Some(rest) = text.strip_prefix('\'') {
        return words(rest);
    }
    let class = NumFormat::parse(code).input_class();
    if class == InputClass::Text {
        return words(text);
    }
    if t.len() > 1 && t.starts_with('=') {
        return Typed { cell: cell("formula", json!(t)), code: None };
    }
    if let Some(e) = ERRORS.iter().find(|e| t.eq_ignore_ascii_case(e)) {
        return Typed { cell: error(e), code: None };
    }
    if t.eq_ignore_ascii_case("true") || t.eq_ignore_ascii_case("false") {
        return plain(json!(t.eq_ignore_ascii_case("true")));
    }
    let digits = t.chars().all(|c| c.is_ascii_digit() || matches!(c, '-' | '+' | '.' | 'e' | 'E'));
    if digits && let Some(n) = t.parse::<f64>().ok().filter(|n| n.is_finite()) {
        // 5 in a percentage cell is 5 %, as in Excel.
        return plain(json!(if class == InputClass::Percent { n / 100.0 } else { n }));
    }
    let en = FormatOptions { date1904, locale: Locale::EnUs };
    let vi = FormatOptions { date1904, locale: Locale::ViVn };
    let b = t.as_bytes();
    let dated = b.windows(2).any(|w| w[0].is_ascii_digit() && matches!(w[1], b'/' | b'-'));
    let read = if dated && dmy {
        parse_input(t, &vi)
    } else {
        parse_input(t, &en)
            .or_else(|| parse_grouped_number(t, &en))
            .or_else(|| dmy.then(|| parse_input(t, &vi).or_else(|| parse_grouped_number(t, &vi))).flatten())
    };
    match read {
        Some(n) => Typed {
            cell: cell("value", json!(n.value)),
            code: (class == InputClass::General && !n.format.eq_ignore_ascii_case("general")).then_some(n.format),
        },
        None => words(text),
    }
}

/// The reading side: a workbook, and how this user writes dates.
pub struct Book<'a> {
    pub wb: &'a ViewWorkbook,
    /// The filters inside its tables (`table_filters`).
    pub tables: &'a HashMap<String, AutoFilter>,
    pub dmy: bool,
}

/// The style index of a cell: its own, else its row's, else its column's.
fn xf(s: &ViewSheet, row: u32, col: u32) -> u32 {
    s.cell(row, col)
        .map(|c| c.style)
        .or_else(|| s.row_metas().iter().find(|(r, _)| *r == row).and_then(|(_, m)| m.style))
        .or_else(|| s.col_spans().iter().find(|c| c.min <= col && col <= c.max).and_then(|c| c.style))
        .unwrap_or(0)
}

/// Ops that write `cells` (each with its `ref`), then the formats and heights typing brings along.
#[derive(Default)]
struct Writes {
    cells: Vec<Value>,
    /// Format code → cells.
    codes: BTreeMap<String, Vec<(u32, u32)>>,
    wrapped: Vec<(u32, u32)>,
    /// 1-based row → lines of text.
    lines: BTreeMap<u32, usize>,
}

impl Writes {
    fn put(&mut self, row: u32, col: u32, t: Typed) {
        let n = t.cell.get("value").and_then(Value::as_str).map_or(1, |s| s.lines().count());
        if n > 1 {
            self.wrapped.push((row, col));
            let l = self.lines.entry(row + 1).or_default();
            *l = n.max(*l);
        }
        if let Some(code) = t.code {
            self.codes.entry(code).or_default().push((row, col));
        }
        self.raw(row, col, t.cell);
    }
    fn raw(&mut self, row: u32, col: u32, mut c: Map<String, Value>) {
        c.insert("ref".into(), json!(cell_name(row, col)));
        self.cells.push(Value::Object(c));
    }
    fn ops(self, sheet: &str) -> Vec<Value> {
        let mut out = vec![];
        if !self.cells.is_empty() {
            out.push(json!({ "op": "set_cells", "sheet": sheet, "cells": self.cells }));
        }
        for (code, at) in self.codes {
            styled(&mut out, sheet, &at, &json!({ "num_format": code }));
        }
        styled(&mut out, sheet, &self.wrapped, &json!({ "wrap": true }));
        if !self.lines.is_empty() {
            let rows: Map<String, Value> =
                self.lines.iter().map(|(r, n)| (r.to_string(), json!((*n as f64 * 15.0).min(409.0)))).collect();
            out.push(json!({ "op": "grow_row_height", "sheet": sheet, "rows": rows }));
        }
        out
    }
}

/// `set_format` for scattered cells, as few rectangles as easily found.
fn styled(out: &mut Vec<Value>, sheet: &str, cells: &[(u32, u32)], style: &Value) {
    for a in rects(cells) {
        out.push(json!({ "op": "set_format", "sheet": sheet, "range": a.a1(), "style": style }));
    }
}

/// Cells as rectangles: runs along the rows, then equal runs of neighboring rows together.
fn rects(cells: &[(u32, u32)]) -> Vec<Area> {
    let mut at = cells.to_vec();
    at.sort_unstable();
    at.dedup();
    let mut out: Vec<Area> = vec![];
    let mut open: HashMap<(u32, u32), usize> = HashMap::new();
    let mut i = 0;
    while i < at.len() {
        let (r, c) = at[i];
        let mut e = c;
        while i + 1 < at.len() && at[i + 1] == (r, e + 1) {
            e += 1;
            i += 1;
        }
        i += 1;
        match open.get(&(c, e)) {
            Some(&k) if out[k].last_row + 1 == r => out[k].last_row = r,
            _ => {
                open.insert((c, e), out.len());
                out.push(Area { first_row: r, first_col: c, last_row: r, last_col: e });
            }
        }
    }
    out
}

pub fn too_big(n: usize) -> Result<(), String> {
    if n > MAX_CELLS { Err(format!("That's over {MAX_CELLS} cells: do it in smaller parts")) } else { Ok(()) }
}

impl Book<'_> {
    fn code(&self, s: &ViewSheet, row: u32, col: u32) -> String {
        self.wb.style_table(Locale::EnUs).map_or("General".into(), |t| t.style(xf(s, row, col)).num_fmt.code.clone())
    }

    fn read(&self, s: &ViewSheet, row: u32, col: u32, text: &str) -> Typed {
        read(text, &self.code(s, row, col), self.wb.date1904(), self.dmy)
    }

    /// `area` cut to what the sheet holds; None when that's nothing.
    fn used(&self, s: &ViewSheet, a: Area) -> Option<Area> {
        let u = s.used_range()?;
        let r = Area { last_row: a.last_row.min(u.last_row), last_col: a.last_col.min(u.last_col), ..a };
        (r.first_row <= r.last_row && r.first_col <= r.last_col).then_some(r)
    }

    pub fn plan(&self, act: Act) -> Result<Plan, String> {
        let wb = self.wb;
        Ok(match act {
            Act::Type { sheet, row, col, text, area } => {
                let s = wb.sheet(&sheet)?;
                let one = Area { first_row: row, last_row: row, first_col: col, last_col: col };
                let a = area.unwrap_or(one);
                let a = if a.whole() { self.used(&s, a).unwrap_or(one) } else { a };
                too_big(a.cells())?;
                if let Some(f) = self.read(&s, row, col, &text).cell.get("formula").and_then(Value::as_str)
                    && let Some(e) = officeformula::problem(f)
                {
                    return Err(e);
                }
                let mut w = Writes::default();
                for r in a.first_row..=a.last_row {
                    for c in a.first_col..=a.last_col {
                        // Only the first cell of a merge holds anything.
                        if s.merges().iter().any(|m| m.contains(r, c) && (m.first_row, m.first_col) != (r, c)) {
                            continue;
                        }
                        let mut t = self.read(&s, r, c, &text);
                        if let Some(f) = t.cell.get("formula").and_then(Value::as_str) {
                            let edit = RefEdit::Translate { drow: r as i64 - row as i64, dcol: c as i64 - col as i64 };
                            let f = refs::edit_formula(f, &edit, None);
                            t.cell.insert("formula".into(), json!(f));
                        }
                        w.put(r, c, t);
                    }
                }
                w.ops(&sheet).into()
            }

            Act::Clear { sheet, area, what } => {
                let s = wb.sheet(&sheet)?;
                let mut ops = vec![];
                let held = self.used(&s, area);
                if what != What::Formats
                    && let Some(a) = held
                {
                    ops.push(json!({ "op": "clear_cells", "sheet": sheet, "range": a.a1() }));
                }
                if what != What::Values {
                    let a = if area.whole() { Some(area) } else { held };
                    if let Some(a) = a {
                        ops.push(
                            json!({ "op": "set_format", "sheet": sheet, "range": a.a1(), "style": { "replace": true } }),
                        );
                    }
                }
                ops.into()
            }

            Act::Paste { sheet, area, from_sheet, from, rows, cut, what } => {
                self.paste(&sheet, area, &from_sheet, from, rows, cut, what)?.into()
            }
            Act::PasteCells { sheet, row, col, cells, merges } => {
                self.paste_cells(&sheet, row, col, &cells, &merges)?.into()
            }
            Act::Fill { sheet, source, target, toggle } => self.fill(&sheet, source, target, toggle)?.into(),

            Act::Style { sheet, area, style } => {
                vec![json!({ "op": "set_format", "sheet": sheet, "range": area.a1(), "style": style })].into()
            }
            Act::Border { sheet, area, preset, color } => {
                let area = if area.whole() {
                    self.used(&*wb.sheet(&sheet)?, area).ok_or("There's nothing there to draw borders around")?
                } else {
                    area
                };
                borders(&sheet, area, &preset, color.as_deref())?.into()
            }
            Act::Number { sheet, area, row, col, code, step } => {
                let code = match (code, step.as_deref()) {
                    (Some(c), _) => c,
                    (None, step) => {
                        let now = self.code(&*wb.sheet(&sheet)?, row, col);
                        match step {
                            Some("more") => format::step_decimals(&now, 1),
                            Some("fewer") => format::step_decimals(&now, -1),
                            Some("thousands") => format::with_thousands(&now),
                            _ => return Err("No such number format".into()),
                        }
                    }
                };
                vec![json!({ "op": "set_format", "sheet": sheet, "range": area.a1(), "style": { "num_format": code } })]
                    .into()
            }

            Act::Merge { sheet, area, center } => {
                let s = wb.sheet(&sheet)?;
                if area.whole() {
                    return Err("Whole rows or columns can't be merged: select the cells".into());
                }
                if area.cells() < 2 {
                    return Err("Select two or more cells to merge".into());
                }
                let mut ops = self.unmerge(&sheet, &s, &area)?;
                // The first value found moves to the top left; the others go, as in Excel.
                let mut held = s
                    .cells_in(area.first_row..area.last_row + 1, area.first_col..area.last_col + 1)
                    .filter(|c| !c.value.is_empty() || c.formula.is_some());
                let first = held.next();
                let more = held.next().is_some();
                if let Some(c) = &first {
                    let away = (c.row, c.col) != (area.first_row, area.first_col);
                    if away {
                        let v = copied(value_of(c.value, c.formula.as_deref()), &s, (c.row, c.col));
                        let mut w = Writes::default();
                        w.raw(area.first_row, area.first_col, v);
                        ops.extend(w.ops(&sheet));
                    }
                    if away || more {
                        let gone: Vec<(u32, u32)> = s
                            .cells_in(area.first_row..area.last_row + 1, area.first_col..area.last_col + 1)
                            .filter(|c| (c.row, c.col) != (area.first_row, area.first_col))
                            .map(|c| (c.row, c.col))
                            .collect();
                        for a in rects(&gone) {
                            ops.push(json!({ "op": "clear_cells", "sheet": sheet, "range": a.a1() }));
                        }
                    }
                }
                ops.push(json!({ "op": "merge_cells", "sheet": sheet, "range": area.a1() }));
                if center {
                    ops.push(json!({ "op": "set_format", "sheet": sheet, "range": area.a1(), "style": { "align": "center" } }));
                }
                ops.into()
            }
            Act::Unmerge { sheet, area } => {
                let s = wb.sheet(&sheet)?;
                let ops: Vec<Value> = s
                    .merges()
                    .iter()
                    .filter(|m| Area::from(**m).meets(&area))
                    .map(|m| json!({ "op": "unmerge_cells", "sheet": sheet, "range": m.to_a1() }))
                    .collect();
                ops.into()
            }

            Act::Sort { sheet, area, col, descending, header } => vec![json!({
                "op": "sort_range",
                "sheet": sheet,
                "range": area.a1(),
                "key": cell_name(0, col).trim_end_matches('1'),
                "descending": descending,
                "header": header,
            })]
            .into(),

            Act::Filter { sheet, table, area } => match area {
                Some(a) => vec![json!({ "op": "set_auto_filter", "sheet": sheet, "table": table, "range": a.a1() })],
                None => {
                    let s = wb.sheet(&sheet)?;
                    let show = self
                        .filters(&sheet)?
                        .iter()
                        .find(|f| f.table == table)
                        .map(|f| f.hidden(&s))
                        .unwrap_or_default();
                    vec![
                        json!({ "op": "set_auto_filter", "sheet": sheet, "table": table, "range": null, "show": show }),
                    ]
                }
            }
            .into(),
            Act::Rule { sheet, table, col, rule } => {
                let s = wb.sheet(&sheet)?;
                let f = self
                    .filters(&sheet)?
                    .into_iter()
                    .find(|f| f.table == table)
                    .ok_or("This sheet's filter is gone: turn it on again")?;
                self.rule(&sheet, &s, f, col, rule)?.into()
            }
            Act::ShowAll { sheet } => {
                let s = wb.sheet(&sheet)?;
                let ops: Vec<Value> = self
                    .filters(&sheet)?
                    .iter()
                    .filter(|f| !f.columns.is_empty())
                    .map(|f| {
                        json!({
                            "op": "set_auto_filter", "sheet": sheet, "table": f.table, "range": f.range.a1(),
                            "clear": f.columns.iter().map(|c| c.col).collect::<Vec<_>>(), "show": f.hidden(&s),
                        })
                    })
                    .collect();
                ops.into()
            }

            Act::Replace { sheet, find, with, case, whole, all_sheets, at } => {
                let o = replace::Options {
                    match_case: case,
                    entire_cell: whole,
                    look_in: replace::LookIn::Formulas,
                    within: if all_sheets { replace::Within::Workbook } else { replace::Within::Sheet },
                };
                // Numbers and dates are matched and read back in one way of writing: 1.234 mustn't
                // come back as 1,234.
                let table = wb.style_table(Locale::EnUs)?;
                let found = replace::scan(wb, &table, &sheet, &find, &with, &o, at, MAX_REPLACED)?;
                let mut by: BTreeMap<String, Writes> = BTreeMap::new();
                let (mut done, mut hidden, mut bad) = (0, 0, 0);
                for h in &found.hits {
                    let s = wb.sheet(&h.sheet)?;
                    // What nobody sees isn't changed behind their back.
                    if s.row_hidden(h.row) || s.col_hidden(h.col) {
                        hidden += 1;
                        continue;
                    }
                    match &h.outcome {
                        replace::Outcome::Replace(text) => {
                            let t = read(text, &self.code(&s, h.row, h.col), wb.date1904(), false);
                            if broken(&t) {
                                bad += 1;
                                continue;
                            }
                            let t = Typed { cell: copied(t.cell, &s, (h.row, h.col)), ..t };
                            by.entry(h.sheet.clone()).or_default().put(h.row, h.col, t);
                            done += 1;
                        }
                        replace::Outcome::Skipped => bad += 1,
                    }
                }
                let mut notes = vec![];
                if bad > 0 {
                    notes.push(format!("{bad} formulas left as they were: they wouldn't work any more"));
                }
                if hidden > 0 {
                    notes.push(format!("{hidden} in hidden rows or columns left as they were"));
                }
                if found.capped {
                    notes.push(format!("Stopped after {MAX_REPLACED}: replace again for the rest"));
                }
                Plan {
                    ops: by.into_iter().flat_map(|(n, w)| w.ops(&n)).collect(),
                    note: (!notes.is_empty()).then(|| notes.join(". ")),
                    count: Some(done),
                }
            }
        })
    }

    /// Takes apart the merges inside `dest`; one it would cut through is refused.
    fn unmerge(&self, sheet: &str, s: &ViewSheet, dest: &Area) -> Result<Vec<Value>, String> {
        let mut ops = vec![];
        for m in s.merges() {
            let a = Area::from(*m);
            if !a.meets(dest) {
                continue;
            }
            if !dest.covers(&a) {
                return Err(format!("That would cut through the merged cells {}", a.a1()));
            }
            ops.push(json!({ "op": "unmerge_cells", "sheet": sheet, "range": a.a1() }));
        }
        Ok(ops)
    }

    #[allow(clippy::too_many_arguments)]
    fn paste(
        &self,
        sheet: &str,
        to: Area,
        from_sheet: &str,
        from: Area,
        rows: Option<Vec<u32>>,
        cut: bool,
        what: What,
    ) -> Result<Vec<Value>, String> {
        let src = self.wb.sheet(from_sheet)?;
        let dst = self.wb.sheet(sheet)?;
        // A whole column is a million rows, most of them empty.
        let from = if from.whole() { self.used(&src, from).ok_or("There's nothing to paste")? } else { from };
        let rows = rows.unwrap_or_else(|| (from.first_row..=from.last_row).collect());
        let (h, w) = (rows.len() as u32, from.last_col - from.first_col + 1);
        if h == 0 {
            return Err("There's nothing to paste".into());
        }
        // A selection some whole blocks big is filled with them, as in Excel.
        let (th, tw) = (to.last_row - to.first_row + 1, to.last_col - to.first_col + 1);
        let tile = !cut && !to.whole() && th % h == 0 && tw % w == 0;
        let (th, tw) = if tile { (th, tw) } else { (h, w) };
        let dest = Area {
            first_row: to.first_row,
            first_col: to.first_col,
            last_row: to.first_row + th - 1,
            last_col: to.first_col + tw - 1,
        };
        too_big(dest.cells())?;
        if dest.last_row >= 1_048_576 || dest.last_col >= 16_384 {
            return Err("That runs past the end of the sheet".into());
        }
        let mut ops = vec![];
        let same = sheet == from_sheet;
        let moved = if cut {
            if same && dest == from {
                return Ok(vec![]);
            }
            let to = cell_name(dest.first_row, dest.first_col);
            ops.push(json!({ "op": "move_references", "sheet": from_sheet, "range": from.a1(), "to_sheet": sheet, "to": to }));
            Some(move_refs::move_edit(from_sheet, &from.a1(), sheet, &to)?)
        } else {
            None
        };
        // Merges: gone from the source with a cut, gone where they land, then drawn there again.
        let inside: Vec<Area> = src.merges().iter().map(|m| Area::from(*m)).filter(|m| from.covers(m)).collect();
        if what == What::All {
            if cut {
                for m in &inside {
                    ops.push(json!({ "op": "unmerge_cells", "sheet": from_sheet, "range": m.a1() }));
                }
                for m in dst.merges().iter().map(|m| Area::from(*m)).filter(|m| !(same && from.covers(m))) {
                    if m.meets(&dest) {
                        if !dest.covers(&m) {
                            return Err(format!("That would cut through the merged cells {}", m.a1()));
                        }
                        ops.push(json!({ "op": "unmerge_cells", "sheet": sheet, "range": m.a1() }));
                    }
                }
            } else {
                ops.extend(self.unmerge(sheet, &dst, &dest)?);
            }
        }
        let mut w_ = Writes::default();
        let mut xfs = vec![];
        for r in 0..th {
            for c in 0..tw {
                let (sr, sc) = (rows[(r % h) as usize], from.first_col + c % w);
                let (dr, dc) = (dest.first_row + r, dest.first_col + c);
                let style = xf(&src, sr, sc);
                if what == What::Formats {
                    xfs.push(json!({ "ref": cell_name(dr, dc), "xf": style }));
                    continue;
                }
                let at = src.cell(sr, sc);
                let formula = at.as_ref().and_then(|c| c.formula.as_deref()).filter(|_| what == What::All);
                let formula = formula.map(|f| match &moved {
                    Some(edit) => refs::move_formula(f, edit, from_sheet, sheet),
                    None => {
                        let by = RefEdit::Translate { drow: dr as i64 - sr as i64, dcol: dc as i64 - sc as i64 };
                        refs::edit_formula(f, &by, None)
                    }
                });
                let value = value_of(at.as_ref().map_or(CellValue::Empty, |c| c.value), formula.as_deref());
                let mut v = copied(value, &src, (sr, sc));
                // Nothing on nothing: no empty cells are made.
                if v.get("value") == Some(&Value::Null) && style == 0 && dst.cell(dr, dc).is_none() {
                    continue;
                }
                if what == What::All {
                    v.insert("style_from".into(), json!(format!("#{style}")));
                }
                w_.raw(dr, dc, v);
            }
        }
        if !xfs.is_empty() {
            ops.push(json!({ "op": "set_cell_xf", "sheet": sheet, "cells": xfs }));
        }
        if cut {
            // What it left behind is empty and plain, except where it landed.
            let mut gone = Writes::default();
            for c in src.cells_in(from.first_row..from.last_row + 1, from.first_col..from.last_col + 1) {
                if !(same && dest.has(c.row, c.col)) {
                    let mut v = cell("value", Value::Null);
                    v.insert("style_from".into(), json!("#0"));
                    gone.raw(c.row, c.col, v);
                }
            }
            ops.extend(gone.ops(from_sheet));
        }
        ops.extend(w_.ops(sheet));
        if what == What::All && (cut || rows.len() as u32 == from.last_row - from.first_row + 1) {
            for tr in (0..th).step_by(h as usize) {
                for tc in (0..tw).step_by(w as usize) {
                    for m in &inside {
                        let a = Area {
                            first_row: dest.first_row + tr + m.first_row - from.first_row,
                            last_row: dest.first_row + tr + m.last_row - from.first_row,
                            first_col: dest.first_col + tc + m.first_col - from.first_col,
                            last_col: dest.first_col + tc + m.last_col - from.first_col,
                        };
                        ops.push(json!({ "op": "merge_cells", "sheet": sheet, "range": a.a1() }));
                    }
                }
            }
        }
        Ok(ops)
    }

    fn paste_cells(
        &self,
        sheet: &str,
        row: u32,
        col: u32,
        cells: &[Vec<Option<Pasted>>],
        merges: &[Area],
    ) -> Result<Vec<Value>, String> {
        let s = self.wb.sheet(sheet)?;
        let (h, w) = (cells.len(), cells.iter().map(Vec::len).max().unwrap_or(0));
        if h == 0 || w == 0 {
            return Err("There's nothing to paste".into());
        }
        too_big(h * w)?;
        let dest = Area { first_row: row, first_col: col, last_row: row + h as u32 - 1, last_col: col + w as u32 - 1 };
        if dest.last_row >= 1_048_576 || dest.last_col >= 16_384 {
            return Err("That runs past the end of the sheet".into());
        }
        let styled_block = cells.iter().flatten().flatten().any(|c| c.style.is_some());
        let mut ops = if styled_block || !merges.is_empty() { self.unmerge(sheet, &s, &dest)? } else { vec![] };
        let mut out = Writes::default();
        type Look = (Map<String, Value>, Vec<(u32, u32)>);
        let mut looks: BTreeMap<String, Look> = BTreeMap::new();
        for (i, line) in cells.iter().enumerate() {
            for (j, c) in line.iter().enumerate() {
                let Some(c) = c else { continue };
                let (r, k) = (row + i as u32, col + j as u32);
                let given = c.style.as_ref().and_then(|s| s.get("num_format")).and_then(Value::as_str);
                let t = match (given, &c.style) {
                    (Some(code), _) => read(&c.value, code, self.wb.date1904(), self.dmy),
                    (None, Some(_)) => read(&c.value, "General", self.wb.date1904(), self.dmy),
                    _ => self.read(&s, r, k, &c.value),
                };
                // Other apps' formulas can be written another way: kept as text rather than breaking the file.
                let t = if broken(&t) { words(&c.value) } else { t };
                if let Some(st) = &c.style {
                    let mut st = st.clone();
                    st.insert("replace".into(), json!(true));
                    let key = Value::Object(st.clone()).to_string();
                    looks.entry(key).or_insert_with(|| (st, vec![])).1.push((r, k));
                }
                out.put(r, k, t);
            }
        }
        // The looks go first: they start from a plain cell, the dates' formats come on top.
        for (st, at) in looks.into_values() {
            styled(&mut ops, sheet, &at, &Value::Object(st));
        }
        ops.extend(out.ops(sheet));
        for m in merges.iter().filter(|m| m.cells() > 1) {
            let a = Area {
                first_row: row + m.first_row,
                last_row: row + m.last_row,
                first_col: col + m.first_col,
                last_col: col + m.last_col,
            };
            ops.push(json!({ "op": "merge_cells", "sheet": sheet, "range": a.a1() }));
        }
        Ok(ops)
    }

    fn fill(&self, sheet: &str, source: Area, target: Area, toggle: bool) -> Result<Vec<Value>, String> {
        use fill_series::{FillOut, FillSource, FillValue, Rect};
        let s = self.wb.sheet(sheet)?;
        let rect = |a: Area| Rect {
            first_row: a.first_row,
            last_row: a.last_row,
            first_col: a.first_col,
            last_col: a.last_col,
        };
        let get = |r: u32, c: u32| {
            let at = s.cell(r, c);
            FillSource {
                value: match at.as_ref().map_or(CellValue::Empty, |c| c.value) {
                    CellValue::Empty => FillValue::Empty,
                    CellValue::Number(n) => FillValue::Number(n),
                    CellValue::Text(t) => FillValue::Text(t.into()),
                    CellValue::Bool(b) => FillValue::Bool(b),
                    CellValue::Error(e) => FillValue::Error(e.into()),
                },
                formula: at.and_then(|c| c.formula.map(|f| f.into_owned())),
                date: NumFormat::parse(&self.code(&s, r, c)).input_class() == InputClass::DateTime,
            }
        };
        let plan = fill_series::plan_fill(rect(source), rect(target), get, toggle, self.wb.date1904())?;
        let mut w = Writes::default();
        for f in plan {
            // Filtered-out rows are left alone, as in Excel.
            if s.row_hidden(f.row) {
                continue;
            }
            let mut v = match &f.out {
                FillOut::Formula(t) => copied(cell("formula", json!(t)), &s, (f.src_row, f.src_col)),
                FillOut::Value(v) => match v {
                    FillValue::Empty => cell("value", Value::Null),
                    FillValue::Number(n) => cell("value", json!(n)),
                    FillValue::Bool(b) => cell("value", json!(b)),
                    FillValue::Text(t) => value_of(CellValue::Text(t), None),
                    FillValue::Error(e) => value_of(CellValue::Error(e), None),
                },
            };
            v.insert("style_from".into(), json!(format!("#{}", xf(&s, f.src_row, f.src_col))));
            w.raw(f.row, f.col, v);
        }
        Ok(w.ops(sheet))
    }

    /// The block a sort of `area` takes (the data around a single cell), and whether its first row
    /// looks like headers.
    pub fn block(&self, sheet: &str, area: Area) -> Result<(Area, bool), String> {
        let s = self.wb.sheet(sheet)?;
        let (row, col) = (area.first_row, area.first_col);
        // Inside a table or a filter: that one, its header known.
        for t in s.tables() {
            let a = Area::from(t.range);
            if a.has(row, col) && a.has(area.last_row, area.last_col) {
                return Ok((Area { last_row: a.last_row - t.totals_rows, ..a }, t.header_rows > 0));
            }
        }
        if let Some(f) = s.auto_filter() {
            let a = Area::from(f.range);
            if a.has(row, col) && a.has(area.last_row, area.last_col) {
                return Ok((a, true));
            }
        }
        let u = s.used_range().ok_or("There's nothing to sort")?;
        let filled = |r: u32, c: u32| s.cell(r, c).is_some_and(|c| !c.value.is_empty() || c.formula.is_some());
        let a = if area.cells() == 1 {
            sort::current_region(filled, row, col, u.last_row, u.last_col).into()
        } else {
            self.used(&s, area).ok_or("There's nothing to sort")?
        };
        if a.last_row == a.first_row {
            return Err("There's nothing to sort: select a cell in the data".into());
        }
        let line = |r: u32| -> Vec<sort::SortValue> {
            (a.first_col..=a.last_col)
                .map(|c| match s.cell(r, c).map_or(CellValue::Empty, |c| c.value) {
                    CellValue::Empty => sort::SortValue::Blank,
                    CellValue::Number(n) => sort::SortValue::Number(n),
                    CellValue::Text(t) => sort::SortValue::Text(t.into()),
                    CellValue::Bool(b) => sort::SortValue::Bool(b),
                    CellValue::Error(e) => sort::SortValue::Error(e.into()),
                })
                .collect()
        };
        Ok((a, sort::looks_like_header(&line(a.first_row), &line(a.first_row + 1))))
    }

    /// The filters the file has on a sheet: its own, and its tables'.
    pub fn filters(&self, sheet: &str) -> Result<Vec<FileFilter>, String> {
        let s = self.wb.sheet(sheet)?;
        let mut out = vec![];
        if let Some(f) = s.auto_filter() {
            out.push(FileFilter { table: None, range: f.range.into(), columns: f.columns.clone() });
        }
        let named: HashMap<&str, Area> = s
            .tables()
            .iter()
            .filter(|t| t.auto_filter && t.header_rows > 0)
            .map(|t| {
                let a = Area::from(t.range);
                (t.name.as_str(), Area { last_row: a.last_row - t.totals_rows, ..a })
            })
            .collect();
        for t in s.tables() {
            if let Some(range) = named.get(t.name.as_str()) {
                let columns = if t.filtered_cols.is_empty() { vec![] } else { self.table_rules(&t.name) };
                out.push(FileFilter { table: Some(t.name.clone()), range: *range, columns });
            }
        }
        Ok(out)
    }

    /// A table's filter as its own part says (the sheet's layout only has which columns).
    fn table_rules(&self, name: &str) -> Vec<FilterColumn> {
        self.tables.get(name).map(|f| f.columns.clone()).unwrap_or_default()
    }

    /// `rule` on column `col` of a filter: the ops that write it and hide and show the rows.
    fn rule(
        &self,
        sheet: &str,
        s: &ViewSheet,
        f: FileFilter,
        col: u32,
        rule: Option<FilterColumn>,
    ) -> Result<Vec<Value>, String> {
        let a = f.range;
        if !a.has(a.first_row, col) {
            return Err("That column isn't in the filter".into());
        }
        let mut columns: Vec<FilterColumn> = f.columns.iter().filter(|c| c.col != col).cloned().collect();
        if columns.iter().any(|c| c.other) {
            return Err(
                "This sheet is also filtered by color or another rule NoExplorer can't work out: clear that one first"
                    .into(),
            );
        }
        columns.extend(rule.clone().map(|r| FilterColumn { col, ..r }));
        columns.sort_by_key(|c| c.col);
        let table = self.wb.style_table(Locale::EnUs)?;
        let read = |row: u32, col: u32| -> FilterCell {
            let Some(c) = s.cell(row, col) else { return FilterCell { text: String::new(), number: None } };
            let number = if let CellValue::Number(n) = c.value { Some(n) } else { None };
            FilterCell { text: paint::paint_cell(&table, s, &c).formatted.map(|f| f.text).unwrap_or_default(), number }
        };
        let rows = || a.first_row + 1..=a.last_row;
        let ctx = EvalContext { today: chrono::Local::now().date_naive(), date1904: self.wb.date1904() };
        let whole = AutoFilter {
            range: sort::Rect {
                first_row: a.first_row,
                last_row: a.last_row,
                first_col: a.first_col,
                last_col: a.last_col,
            },
            columns,
        };
        let eval = whole.evaluator(ctx, |c| rows().filter_map(|r| read(r, c).number).collect());
        let filtered = !whole.columns.is_empty();
        let (mut hide, mut show) = (vec![], vec![]);
        for r in rows() {
            let pass = !filtered || eval.passes(|c| read(r, c));
            match (pass, s.row_hidden(r)) {
                (false, false) => hide.push(r + 1),
                (true, true) => show.push(r + 1),
                _ => {}
            }
        }
        let set: Vec<FilterColumn> = rule.iter().filter_map(|_| eval.written(col)).collect();
        let clear: Vec<u32> = if rule.is_none() { vec![col] } else { vec![] };
        Ok(vec![json!({
            "op": "set_auto_filter", "sheet": sheet, "table": f.table, "range": a.a1(),
            "set": set, "clear": clear, "hide": hide, "show": show,
        })])
    }

    /// What the formula bar and the format bar show for a cell.
    pub fn at(&self, sheet: &str, row: u32, col: u32) -> Result<CellInfo, String> {
        let s = self.wb.sheet(sheet)?;
        let mut format = format::cell_format(self.wb, sheet, row, col, Locale::EnUs)?;
        format.styles.clear();
        let code = NumFormat::parse(&format.num_format);
        // As `read` reads it back: only dates follow the user's own way of writing.
        let date = code.input_class() == InputClass::DateTime;
        let locale = if self.dmy && date { Locale::ViVn } else { Locale::EnUs };
        let opts = FormatOptions { date1904: self.wb.date1904(), locale };
        let c = s.cell(row, col);
        let input = match &c {
            None => String::new(),
            Some(c) => match (&c.formula, c.value) {
                (Some(f), _) => format!("={f}"),
                (None, CellValue::Number(n)) => code.edit_text(n, &opts).unwrap_or_else(|| format!("{n}")),
                (None, CellValue::Bool(b)) => if b { "TRUE" } else { "FALSE" }.into(),
                (None, CellValue::Error(e)) => e.into(),
                (None, CellValue::Empty) => String::new(),
                // Text that typing would turn into something else keeps its '.
                (None, CellValue::Text(t)) => {
                    let again = read(t, &format.num_format, opts.date1904, self.dmy).cell;
                    if again.get("value") == Some(&json!(t)) && !again.contains_key("error") {
                        t.into()
                    } else {
                        format!("'{t}")
                    }
                }
            },
        };
        Ok(CellInfo { input, format: Some(format) })
    }
}

/// A value (or formula) as a `set_cells` cell.
fn value_of(v: CellValue, formula: Option<&str>) -> Map<String, Value> {
    if let Some(f) = formula {
        return cell("formula", json!(f));
    }
    match v {
        CellValue::Empty => cell("value", Value::Null),
        CellValue::Number(n) => cell("value", json!(n)),
        CellValue::Bool(b) => cell("value", json!(b)),
        CellValue::Text(t) => {
            let mut c = cell("value", json!(t));
            c.insert("text".into(), json!(true));
            c
        }
        CellValue::Error(e) => error(e),
    }
}

fn borders(sheet: &str, a: Area, preset: &str, color: Option<&str>) -> Result<Vec<Value>, String> {
    let thin = json!({ "style": "thin", "color": color });
    let thick = json!({ "style": "medium", "color": color });
    let op = |a: Area, edges: Value| json!({ "op": "set_format", "sheet": sheet, "range": a.a1(), "style": { "border_edges": edges } });
    let top = |l: &Value| op(Area { last_row: a.first_row, ..a }, json!({ "top": l }));
    let bottom = |l: &Value| op(Area { first_row: a.last_row, ..a }, json!({ "bottom": l }));
    let left = |l: &Value| op(Area { last_col: a.first_col, ..a }, json!({ "left": l }));
    let right = |l: &Value| op(Area { first_col: a.last_col, ..a }, json!({ "right": l }));
    let every = |l: &Value| op(a, json!({ "left": l, "right": l, "top": l, "bottom": l }));
    Ok(match preset {
        "all" => vec![every(&thin)],
        "none" => vec![every(&json!("none"))],
        "outside" => vec![top(&thin), bottom(&thin), left(&thin), right(&thin)],
        "thick" => vec![top(&thick), bottom(&thick), left(&thick), right(&thick)],
        "top" => vec![top(&thin)],
        "bottom" => vec![bottom(&thin)],
        "left" => vec![left(&thin)],
        "right" => vec![right(&thin)],
        _ => return Err("No such border".into()),
    })
}

/// A filter as the file has it. Mirrors `FileFilter` in officefilter.ts.
#[derive(Clone, Debug, Serialize)]
pub struct FileFilter {
    pub table: Option<String>,
    /// Header row first; a table's totals row left out.
    pub range: Area,
    pub columns: Vec<FilterColumn>,
}

impl FileFilter {
    /// The 1-based rows it hides: with a rule on, every hidden row of its range is the filter's.
    fn hidden(&self, s: &ViewSheet) -> Vec<u32> {
        if self.columns.is_empty() {
            return vec![];
        }
        (self.range.first_row + 1..=self.range.last_row).filter(|r| s.row_hidden(*r)).map(|r| r + 1).collect()
    }
}

/// Mirrors `CellInfo` in officeedit.ts.
#[derive(Serialize)]
pub struct CellInfo {
    /// What an editor of the cell starts from.
    pub input: String,
    /// None in a text file.
    pub format: Option<CellFormat>,
}

/// A sheet's tab. Mirrors `Tab` in officeedit.ts.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Tab {
    pub name: String,
    pub hidden: bool,
    /// `RRGGBB`; none, or one of the theme's.
    pub color: Option<String>,
}

fn part(zip: &mut zip::ZipArchive<std::io::Cursor<&[u8]>>, name: &str, max: u64) -> Option<Vec<u8>> {
    let mut b = vec![];
    zip.by_name(name).ok()?.take(max).read_to_end(&mut b).ok()?;
    Some(b)
}

/// The workbook's tabs, hidden ones too, in order. `bytes`: the .xlsx package `wb` was read from.
pub fn tabs(wb: &ViewWorkbook, bytes: &[u8]) -> Vec<Tab> {
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes)).ok();
    wb.sheets()
        .iter()
        .map(|s| {
            // The color is among the sheet's first tags; the rest of it can be megabytes.
            let head = s.part.as_deref().and_then(|p| part(zip.as_mut()?, p.trim_start_matches('/'), 4096));
            let color = head.and_then(|b| {
                let b = String::from_utf8_lossy(&b).into_owned();
                let t = b.split_once("<tabColor")?.1.split_once('>')?.0;
                let rgb = t.split_once("rgb=\"")?.1.split_once('"')?.0;
                let rgb = rgb.get(rgb.len().checked_sub(6)?..)?;
                rgb.bytes().all(|c| c.is_ascii_hexdigit()).then(|| rgb.to_ascii_uppercase())
            });
            Tab { name: s.name.clone(), hidden: s.state != SheetState::Visible, color }
        })
        .collect()
}

/// The filters inside the workbook's table parts, by table name.
pub fn table_filters(bytes: &[u8]) -> HashMap<String, AutoFilter> {
    let mut out = HashMap::new();
    let Ok(mut zip) = zip::ZipArchive::new(std::io::Cursor::new(bytes)) else { return out };
    let names: HashSet<String> =
        zip.file_names().filter(|n| n.starts_with("xl/tables/") && n.ends_with(".xml")).map(String::from).collect();
    for n in names {
        let Some(doc) = part(&mut zip, &n, 16 << 20).and_then(|b| amba::verifier::xml::parse(&b).ok()) else {
            continue;
        };
        let name = doc.root.get("displayName").or_else(|| doc.root.get("name")).map(String::from);
        if let (Some(name), Some(f)) = (name, doc.root.child("autoFilter").and_then(auto_filter::filter_of)) {
            out.insert(name, f);
        }
    }
    out
}

#[cfg(test)]
#[path = "officecells_tests.rs"]
mod tests;
