use super::*;
use crate::officeedit::tests::{book, run};

/// Does the act and gives the workbook after it, through amba's gate.
fn done(bytes: &[u8], act: Value) -> Vec<u8> {
    let p = plan(bytes, act).unwrap();
    if p.ops.is_empty() { bytes.to_vec() } else { run(bytes, p.ops) }
}
fn plan(bytes: &[u8], act: Value) -> Result<Plan, String> {
    let wb = ViewWorkbook::from_bytes(bytes.to_vec()).unwrap();
    let tables = table_filters(bytes);
    Book { wb: &wb, tables: &tables, dmy: true }.plan(serde_json::from_value(act).unwrap())
}
/// What an editor of the cell starts from.
fn at(bytes: &[u8], a1: &str) -> String {
    info(bytes, a1).input
}
fn info(bytes: &[u8], a1: &str) -> CellInfo {
    let wb = ViewWorkbook::from_bytes(bytes.to_vec()).unwrap();
    let r = CellRange::parse(a1).unwrap();
    Book { wb: &wb, tables: &HashMap::new(), dmy: true }.at("Data", r.first_row, r.first_col).unwrap()
}
fn area(a1: &str) -> Value {
    serde_json::to_value(Area::from(CellRange::parse(a1).unwrap())).unwrap()
}
fn typed(bytes: &[u8], a1: &str, text: &str) -> Vec<u8> {
    let r = CellRange::parse(a1).unwrap();
    done(bytes, json!({ "do": "type", "sheet": "Data", "row": r.first_row, "col": r.first_col, "text": text }))
}
fn paste(to: &str, from: &str, cut: bool, what: &str) -> Value {
    json!({ "do": "paste", "sheet": "Data", "area": area(to), "fromSheet": "Data", "from": area(from), "cut": cut, "what": what })
}
/// Hidden rows, 1-based.
fn hidden(bytes: &[u8]) -> Vec<u32> {
    let wb = ViewWorkbook::from_bytes(bytes.to_vec()).unwrap();
    let s = wb.sheet("Data").unwrap();
    (0..30).filter(|r| s.row_hidden(*r)).map(|r| r + 1).collect()
}
/// Name, n: b 3, a 1, c 2 in E1:F4.
fn list() -> Vec<u8> {
    let mut b = book();
    for (c, t) in
        [("E1", "Name"), ("F1", "n"), ("E2", "b"), ("F2", "3"), ("E3", "a"), ("F3", "1"), ("E4", "c"), ("F4", "2")]
    {
        b = typed(&b, c, t);
    }
    b
}

#[test]
fn typing_reads_as_excel_does() {
    let v = |t: &str, code: &str| read(t, code, false, true);
    let val = |t: &str| v(t, "General").cell["value"].clone();
    assert_eq!(val("12"), json!(12.0));
    assert_eq!(val("-1.5e3"), json!(-1500.0));
    assert_eq!(val("1,234.5"), json!(1234.5));
    assert_eq!(val("true"), json!(true));
    assert_eq!(val(""), Value::Null);
    assert_eq!(val("hello"), json!("hello"));
    let t = v("'007", "General").cell;
    assert_eq!((t["value"].clone(), t["text"].clone()), (json!("007"), json!(true)));
    assert_eq!(v("007", "@").cell["value"], json!("007"));
    assert_eq!(v("=A1+1", "General").cell["formula"], json!("=A1+1"));
    // Percent: 5 in a percent cell is 5 %, 12% anywhere brings its format.
    assert_eq!(v("5", "0%").cell["value"], json!(0.05));
    let p = v("12%", "General");
    assert_eq!((p.cell["value"].clone(), p.code.is_some()), (json!(0.12), true));
    // 25 December in the user's order; the American order for someone who writes that way.
    let d = v("25/12/2026", "General");
    assert_eq!((d.cell["value"].clone(), d.code.is_some()), (json!(46381.0), true));
    assert_eq!(read("12/25/2026", "General", false, false).cell["value"], json!(46381.0));
    // A cell that has a format keeps it.
    assert_eq!(v("25/12/2026", "yyyy-mm-dd").code, None);
}

#[test]
fn typed_cells_come_back_as_typed() {
    let b = typed(&book(), "B1", "25/12/2026");
    assert_eq!(at(&b, "B1"), "25/12/2026");
    let b = typed(&b, "B2", "'007");
    assert_eq!(at(&b, "B2"), "'007");
    let b = typed(&b, "B3", "=A3*2");
    assert_eq!(at(&b, "B3"), "=A3*2");
    // Ctrl+Enter: the formula follows in each cell.
    let act = json!({ "do": "type", "sheet": "Data", "row": 0, "col": 2, "text": "=A1*$A$2", "area": area("C1:C3") });
    let b = done(&b, act);
    assert_eq!((at(&b, "C1"), at(&b, "C3")), ("=A1*$A$2".into(), "=A3*$A$2".into()));
    let b = done(&b, json!({ "do": "clear", "sheet": "Data", "area": area("C1:C1048576"), "what": "values" }));
    assert_eq!(at(&b, "C1"), "");
}

#[test]
fn numbers_survive_an_edit_and_a_replace() {
    // 1.234 is never shown as 1,234, which would come back as a thousand.
    let b = typed(&book(), "B1", "1.234");
    assert_eq!(at(&b, "B1"), "1.234");
    let b = typed(&b, "B2", "25/12/2026");
    let act = json!({ "do": "replace", "sheet": "Data", "find": "4", "with": "5", "case": false, "whole": false, "allSheets": false });
    let b = done(&b, act);
    assert_eq!((at(&b, "B1"), at(&b, "B2")), ("1.235".into(), "25/12/2026".into()));
}

#[test]
fn a_formula_excel_cant_read_isnt_written() {
    let bad = |text: &str| json!({ "do": "type", "sheet": "Data", "row": 0, "col": 1, "text": text });
    for f in ["=1+*", "=SUM()", "=SUM(A1;A2)"] {
        assert!(plan(&book(), bad(f)).is_err(), "{f}");
    }
    // Another app's formula, pasted: its text.
    let act = json!({ "do": "pasteCells", "sheet": "Data", "row": 0, "col": 1,
        "cells": [[{ "value": "=SUM(A1;A2)" }, { "value": "=A1*2" }]], "merges": [] });
    let b = done(&book(), act);
    assert_eq!((at(&b, "B1"), at(&b, "C1")), ("'=SUM(A1;A2)".into(), "=A1*2".into()));
    // A3 is =SUM(A1:A2): a replace that breaks it leaves it.
    let act = json!({ "do": "replace", "sheet": "Data", "find": "A1:A2", "with": "", "case": false, "whole": false, "allSheets": false });
    let p = plan(&book(), act).unwrap();
    assert!(p.ops.is_empty() && p.note.is_some());
}

#[test]
fn paste_copies_and_moves() {
    let b = done(&book(), paste("B3", "A3", false, "all"));
    assert_eq!(at(&b, "B3"), "=SUM(B1:B2)", "a copied formula follows");
    let b = done(&book(), paste("C1", "A3", false, "values"));
    assert_eq!(at(&b, "C1"), "5");
    // One cell into a selection fills it.
    let b = done(&book(), paste("B1:C2", "A1", false, "all"));
    assert_eq!((at(&b, "B1"), at(&b, "C2")), ("2".into(), "2".into()));
    // Cut: the formula keeps what it sums; formulas that point at a moved cell follow it.
    let b = done(&book(), paste("D9", "A3", true, "all"));
    assert_eq!((at(&b, "D9"), at(&b, "A3")), ("=SUM(A1:A2)".into(), String::new()));
    let b = typed(&book(), "C1", "=A1+1");
    let b = done(&b, paste("E5", "A1", true, "all"));
    assert_eq!((at(&b, "C1"), at(&b, "E5"), at(&b, "A1")), ("=E5+1".into(), "2".into(), String::new()));
    // Onto itself, one row down.
    let b = done(&book(), paste("A2", "A1:A2", true, "all"));
    assert_eq!((at(&b, "A1"), at(&b, "A2"), at(&b, "A3")), (String::new(), "2".into(), "3".into()));
}

#[test]
fn paste_from_another_app() {
    let act = json!({ "do": "pasteCells", "sheet": "Data", "row": 0, "col": 3, "merges": [area("A3:B3")], "cells": [
        [{ "value": "Name", "style": { "bold": true } }, { "value": "12%" }],
        [{ "value": "'01" }, { "value": "=D1&1" }],
        [{ "value": "both" }, null],
    ] });
    let b = done(&book(), act);
    assert_eq!((at(&b, "D1"), at(&b, "D2"), at(&b, "E2")), ("Name".into(), "'01".into(), "=D1&1".into()));
    assert!(info(&b, "D1").format.unwrap().bold && !info(&b, "D2").format.unwrap().bold);
    let wb = ViewWorkbook::from_bytes(b).unwrap();
    assert_eq!(wb.sheet("Data").unwrap().merges().len(), 1);
}

#[test]
fn fill_continues_a_series() {
    let act =
        json!({ "do": "fill", "sheet": "Data", "source": area("A1:A2"), "target": area("A1:A6"), "toggle": false });
    let b = done(&book(), act);
    assert_eq!((at(&b, "A3"), at(&b, "A6")), ("4".into(), "7".into()));
}

#[test]
fn formats_borders_and_numbers() {
    let b = done(&book(), json!({ "do": "style", "sheet": "Data", "area": area("A1:A2"), "style": { "bold": true } }));
    assert!(info(&b, "A2").format.unwrap().bold);
    let b = done(&b, json!({ "do": "border", "sheet": "Data", "area": area("A1:B2"), "preset": "outside" }));
    assert!(info(&b, "A2").format.unwrap().bold, "borders leave the rest of the format");
    let step = |b: &[u8], s: &str| {
        done(b, json!({ "do": "number", "sheet": "Data", "area": area("A1"), "row": 0, "col": 0, "step": s }))
    };
    let b = step(&b, "more");
    assert_eq!(info(&b, "A1").format.unwrap().num_format, "0.0");
    let b = step(&b, "fewer");
    assert_eq!(info(&b, "A1").format.unwrap().num_format, "0");
    // The painter: the format alone.
    let b = done(&b, paste("C5", "A1", false, "formats"));
    assert!(info(&b, "C5").format.unwrap().bold && at(&b, "C5").is_empty());
}

#[test]
fn merge_keeps_the_first_value() {
    let b = done(&book(), json!({ "do": "merge", "sheet": "Data", "area": area("A1:A2"), "center": true }));
    assert_eq!((at(&b, "A1"), at(&b, "A2")), ("2".into(), String::new()));
    // A paste that would cut the merge in two is refused, one that covers it isn't.
    assert!(plan(&b, paste("A2:A3", "D1:D2", false, "all")).is_err());
    let b = done(&b, json!({ "do": "unmerge", "sheet": "Data", "area": area("A1") }));
    assert!(ViewWorkbook::from_bytes(b).unwrap().sheet("Data").unwrap().merges().is_empty());
}

#[test]
fn sort_takes_the_block_around_the_cell() {
    let b = list();
    let wb = ViewWorkbook::from_bytes(b.clone()).unwrap();
    let one = CellRange::parse("F3").unwrap().into();
    let none = HashMap::new();
    let (a, header) = Book { wb: &wb, tables: &none, dmy: true }.block("Data", one).unwrap();
    assert_eq!((a.a1(), header), ("E1:F4".into(), true));
    let act = json!({ "do": "sort", "sheet": "Data", "area": a, "col": 5, "descending": false, "header": true });
    let b = done(&b, act);
    assert_eq!((at(&b, "E1"), at(&b, "E2"), at(&b, "E4")), ("Name".into(), "a".into(), "b".into()));
}

#[test]
fn filters_are_saved_in_the_file() {
    let b = done(&list(), json!({ "do": "filter", "sheet": "Data", "area": area("E1:F4") }));
    let rule = |r: Value| json!({ "do": "rule", "sheet": "Data", "col": 5, "rule": r });
    let cond = json!({ "col": 5, "values": [], "blank": false, "custom": { "and": false, "conds": [{ "op": "greaterThan", "val": "1" }] } });
    let b = done(&b, rule(cond));
    assert_eq!(hidden(&b), [3]);
    let wb = ViewWorkbook::from_bytes(b.clone()).unwrap();
    let f = Book { wb: &wb, tables: &HashMap::new(), dmy: true }.filters("Data").unwrap();
    assert_eq!((f.len(), f[0].columns.len()), (1, 1));
    // Clearing the rules, or turning the filter off, shows everything again.
    assert!(hidden(&done(&b, rule(Value::Null))).is_empty());
    assert!(hidden(&done(&b, json!({ "do": "showAll", "sheet": "Data" }))).is_empty());
    assert!(hidden(&done(&b, json!({ "do": "filter", "sheet": "Data" }))).is_empty());
}

#[test]
fn replace_leaves_hidden_rows_alone() {
    let b = done(&list(), json!({ "do": "filter", "sheet": "Data", "area": area("E1:F4") }));
    let cond = json!({ "col": 5, "values": [], "blank": false, "custom": { "and": false, "conds": [{ "op": "greaterThan", "val": "1" }] } });
    let b = done(&b, json!({ "do": "rule", "sheet": "Data", "col": 5, "rule": cond }));
    let act = json!({ "do": "replace", "sheet": "Data", "find": "a", "with": "x", "case": false, "whole": false, "allSheets": false });
    let p = plan(&b, act).unwrap();
    assert_eq!(p.count, Some(1), "Name, not the hidden a");
    assert!(p.note.unwrap().contains("hidden"));
}

#[test]
fn tabs_show_their_color() {
    let b = run(&book(), vec![json!({ "op": "set_tab_color", "name": "Data", "color": "FF8800" })]);
    let wb = ViewWorkbook::from_bytes(b.clone()).unwrap();
    assert_eq!(tabs(&wb, &b), [Tab { name: "Data".into(), hidden: false, color: Some("FF8800".into()) }]);
}

#[test]
fn scattered_cells_become_few_rectangles() {
    let a: Vec<String> = rects(&[(0, 0), (0, 1), (1, 0), (1, 1), (3, 2)]).iter().map(Area::a1).collect();
    assert_eq!(a, ["A1:B2", "C4"]);
}

#[test]
fn copied_formulas_stay_as_they_were_stored() {
    let array = |b: &[u8], a1: &str| {
        let r = CellRange::parse(a1).unwrap();
        let wb = ViewWorkbook::from_bytes(b.to_vec()).unwrap();
        wb.sheet("Data").unwrap().holds_array(r.first_row, r.first_col)
    };
    // Typed, it needs an array; an older Excel stored the same formula plain.
    assert!(array(&typed(&book(), "D1", "=SUM(A1:A2*2)"), "D1"));
    let cells = json!([{ "ref": "D1", "formula": "=SUM(A1:A2*2)", "plain": true }]);
    let b = run(&book(), vec![json!({ "op": "set_cells", "sheet": "Data", "cells": cells })]);
    assert!(!array(&b, "D1"));

    let c = done(&b, paste("E1", "D1", false, "all"));
    assert_eq!((at(&c, "E1").as_str(), array(&c, "E1")), ("=SUM(B1:B2*2)", false), "pasted");
    let c = done(&b, paste("E5", "D1", true, "all"));
    assert_eq!((at(&c, "E5").as_str(), array(&c, "E5")), ("=SUM(A1:A2*2)", false), "moved");
    let c = done(
        &b,
        json!({ "do": "fill", "sheet": "Data", "source": area("D1:D1"), "target": area("D1:D3"), "toggle": false }),
    );
    assert_eq!((at(&c, "D2").as_str(), array(&c, "D2")), ("=SUM(A2:A3*2)", false), "filled");
    let act = json!({ "do": "replace", "sheet": "Data", "find": "*2", "with": "*3", "case": false, "whole": false, "allSheets": false });
    let c = done(&b, act);
    assert_eq!((at(&c, "D1").as_str(), array(&c, "D1")), ("=SUM(A1:A2*3)", false), "replaced in");
}

#[test]
fn errors_are_errors() {
    let b = typed(&book(), "B1", "#n/a");
    let is_error = |b: &[u8], a1: &str| {
        let r = CellRange::parse(a1).unwrap();
        let wb = ViewWorkbook::from_bytes(b.to_vec()).unwrap();
        let s = wb.sheet("Data").unwrap();
        let c = s.cell(r.first_row, r.first_col).unwrap();
        c.formula.is_none() && matches!(c.value, CellValue::Error("#N/A"))
    };
    assert!(is_error(&b, "B1"));
    assert_eq!(at(&b, "B1"), "#N/A");
    assert!(is_error(&done(&b, paste("C2", "B1", false, "all")), "C2"));
    // Meant as words.
    assert_eq!(at(&typed(&book(), "B1", "'#N/A"), "B1"), "'#N/A");
}
