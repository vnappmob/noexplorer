use super::*;
use crate::officesheet::Csv;
use serde_json::json;

fn done(bytes: &[u8], name: &str, act: Value) -> Result<Done, String> {
    let csv = Csv::open(bytes.to_vec(), name, None);
    let t = Table { now: bytes, view: csv.view(), name };
    if act.is_array() { t.lines(&act) } else { t.act(serde_json::from_value(act).unwrap()) }
}
fn edit(text: &str, act: Value) -> String {
    let d = done(text.as_bytes(), "a.csv", act).unwrap();
    d.bytes.map_or_else(|| text.to_owned(), |b| String::from_utf8(b).unwrap())
}
fn typed(row: u32, col: u32, text: &str) -> Value {
    json!({ "do": "type", "sheet": "a", "row": row, "col": col, "text": text })
}
/// (first row, first column, last row, last column)
fn area(a: [u32; 4]) -> Value {
    json!({ "firstRow": a[0], "firstCol": a[1], "lastRow": a[2], "lastCol": a[3] })
}
fn fill(text: &str, source: [u32; 4], target: [u32; 4]) -> String {
    edit(text, json!({ "do": "fill", "sheet": "a", "source": area(source), "target": area(target), "toggle": false }))
}
fn sorted(text: &str, at: [u32; 4], descending: bool) -> String {
    let csv = Csv::open(text.as_bytes().to_vec(), "a.csv", None);
    let t = Table { now: text.as_bytes(), view: csv.view(), name: "a.csv" };
    let (a, header) = t.block(serde_json::from_value(area(at)).unwrap()).unwrap();
    edit(
        text,
        json!({ "do": "sort", "sheet": "a", "area": a, "col": at[1], "descending": descending, "header": header }),
    )
}

#[test]
fn only_the_typed_cell_changes() {
    // Odd spacing, needless quotes, codes and trailing zeros: all as they were.
    let f = "id, name ,\"qty\"\r\n007,\"An\" , 1.50\r\n008,\"B, C\",2\r\n";
    assert_eq!(edit(f, typed(2, 2, "=A1+B1")), f.replace(",2\r\n", ",=A1+B1\r\n"));
    assert_eq!(edit(f, typed(2, 0, "0042")), f.replace("008", "0042"));
    // What needs quotes gets them, line breaks included.
    assert_eq!(edit("a,b\n1,2\n", typed(1, 1, "x, \"y\"\nz")), "a,b\n1,\"x, \"\"y\"\"\nz\"\n");
    // The same text again is no change, nor is nothing on nothing.
    assert!(done(f.as_bytes(), "a.csv", typed(1, 0, "007")).unwrap().bytes.is_none());
    assert!(done(f.as_bytes(), "a.csv", typed(40, 40, "")).unwrap().bytes.is_none());
    // No line end at the end stays that way.
    assert_eq!(edit("a,b\n1,2", typed(1, 1, "3")), "a,b\n1,3");
}

#[test]
fn encoding_mark_and_separator_stay() {
    let bom = "\u{feff}tên;số\r\nHuế;1\r\n";
    assert_eq!(edit(bom, typed(1, 0, "Đà Nẵng")), "\u{feff}tên;số\r\nĐà Nẵng;1\r\n");
    let d = done(b"a\tb,c\n1\t2\n", "a.tsv", typed(1, 1, "x,y")).unwrap();
    assert_eq!(d.bytes.unwrap(), b"a\tb,c\n1\tx,y\n");
    // UTF-16, as Excel's "Unicode text".
    let utf16 = |s: &str| [0xFF, 0xFE].into_iter().chain(s.encode_utf16().flat_map(u16::to_le_bytes)).collect();
    let was: Vec<u8> = utf16("a,b\r\nHuế,1\r\n");
    check(&was, "a.csv").unwrap();
    let new: Vec<u8> = utf16("a,b\r\nHuế,2\r\n");
    assert_eq!(done(&was, "a.csv", typed(1, 1, "2")).unwrap().bytes.unwrap(), new);
    // Windows-1258 has Vietnamese and no emoji: refused, not written as "?".
    let old = b"a,b\nTi\xEA\xECng,1\n";
    check(old, "a.csv").unwrap();
    let d = done(old, "a.csv", typed(1, 1, "Vi\u{1ec7}t")).unwrap().bytes.unwrap();
    assert!(d.starts_with(b"a,b\nTi\xEA\xECng,"));
    assert_eq!(Csv::open(d, "a.csv", None).view().cell(1, 1).unwrap(), "Việt");
    assert!(done(old, "a.csv", typed(1, 1, "😀")).unwrap_err().contains("Windows-1258"));
}

#[test]
fn not_a_text_file() {
    assert!(check(b"PK\x03\x04rest", "a.csv").is_err());
    assert!(check(b"a,b\n\0\0,1\n", "a.csv").is_err());
    check(b"", "a.csv").unwrap();
    check(b"a,b\n1,\"never closed\n", "a.csv").unwrap();
}

#[test]
fn new_rows_are_as_wide_as_the_first() {
    assert_eq!(edit("a,b,c\n1,2,3\n", typed(2, 0, "4")), "a,b,c\n1,2,3\n4,,\n");
    assert_eq!(edit("a,b\n1,2\n", typed(1, 3, "x")), "a,b\n1,2,,x\n");
    // An empty file is a table to begin with.
    let d = done(b"", "a.csv", typed(0, 1, "x")).unwrap();
    assert!(String::from_utf8(d.bytes.unwrap()).unwrap().starts_with(",x"));
}

#[test]
fn rows_and_columns() {
    let f = "a,b\n1,\"2\"\n3,4\n";
    let op = |o: &str, k: &str, v: Value, n: u32| json!([{ "op": o, k: v, "count": n }]);
    assert_eq!(edit(f, op("insert_rows", "before", json!(2), 2)), "a,b\n,\n,\n1,\"2\"\n3,4\n");
    assert_eq!(edit(f, op("delete_rows", "from", json!(2), 1)), "a,b\n3,4\n");
    assert_eq!(edit(f, op("insert_cols", "before", json!("B"), 1)), "a,,b\n1,,\"2\"\n3,,4\n");
    assert_eq!(edit(f, op("delete_cols", "from", json!("A"), 1)), "b\n\"2\"\n4\n");
    // Past the end there's nothing to do; everything gone is an empty file.
    assert_eq!(edit(f, op("insert_rows", "before", json!(90), 1)), f);
    assert_eq!(edit(f, op("delete_rows", "from", json!(90), 1)), f);
    assert_eq!(edit(f, op("insert_cols", "before", json!("Z"), 1)), f);
    assert_eq!(edit(f, op("delete_rows", "from", json!(1), 1_048_576)), "");
    assert!(done(f.as_bytes(), "a.csv", op("merge_cells", "x", json!(1), 1)).is_err());
    assert_eq!([col_index("A"), col_index("Z"), col_index("AB"), col_index("a")], [Some(0), Some(25), Some(27), None]);
}

#[test]
fn paste_cut_and_clear() {
    let f = "a,b,c\n1,2,3\n4,5,6\n";
    let paste = |to: [u32; 4], from: [u32; 4], cut: bool| json!({ "do": "paste", "sheet": "a", "area": area(to), "fromSheet": "a", "from": area(from), "cut": cut, "what": "all" });
    assert_eq!(edit(f, paste([2, 1, 2, 1], [1, 0, 1, 1], false)), "a,b,c\n1,2,3\n4,1,2\n");
    // A cut over part of itself.
    assert_eq!(edit(f, paste([1, 1, 1, 1], [1, 0, 1, 1], true)), "a,b,c\n,1,2\n4,5,6\n");
    // ⌘D: one row over several.
    assert_eq!(edit(f, paste([1, 0, 2, 2], [1, 0, 1, 2], false)), "a,b,c\n1,2,3\n1,2,3\n");
    let block = json!({ "do": "pasteCells", "sheet": "a", "row": 2, "col": 2, "cells": [[{ "value": "007" }, { "value": "x" }], [{ "value": "1,5" }, null]], "merges": [] });
    assert_eq!(edit(f, block), "a,b,c\n1,2,3\n4,5,007,x\n,,\"1,5\"\n");
    // A whole column: only what's there.
    let clear = json!({ "do": "clear", "sheet": "a", "area": area([0, 1, 1_048_575, 1]), "what": "values" });
    assert_eq!(edit(f, clear), "a,,c\n1,,3\n4,,6\n");
}

#[test]
fn sort_keeps_records_whole() {
    let f = "name,n\nb,10\na,9\n,\nc,1.5\n";
    // From a cell: the block to the blank line, its header on top; numbers as numbers.
    assert_eq!(sorted(f, [1, 1, 1, 1], false), "name,n\na,9\nb,10\n,\nc,1.5\n");
    assert_eq!(sorted("x;1\ny;3\nz;2\n", [0, 1, 0, 1], true), "y;3\nz;2\nx;1\n");
    // A column picked by its letter still takes its rows along.
    assert_eq!(sorted("name,city\nb,Huế\na,Đà Lạt\n", [0, 0, 1_048_575, 0], false), "name,city\na,Đà Lạt\nb,Huế\n");
    // Dates in the file's own order.
    assert_eq!(sorted("d,v\n25/12/2026,a\n01/11/2026,b\n", [1, 0, 1, 0], false), "d,v\n01/11/2026,b\n25/12/2026,a\n");
}

#[test]
fn series_go_on_the_way_they_are_written() {
    assert_eq!(fill("1\n2\n", [0, 0, 1, 0], [0, 0, 3, 0]), "1\n2\n3\n4\n");
    assert_eq!(
        fill("a;1.000,50;\nb;1.001,50;\n", [0, 1, 1, 1], [0, 1, 2, 1]),
        "a;1.000,50;\nb;1.001,50;\n;1.002,50;\n"
    );
    assert_eq!(fill("1\n1.25\n", [0, 0, 1, 0], [0, 0, 3, 0]), "1\n1.25\n1.5\n1.75\n");
    assert_eq!(fill("15%\n20%\n", [0, 0, 1, 0], [0, 0, 2, 0]), "15%\n20%\n25%\n");
    assert_eq!(fill("2026-12-31\n", [0, 0, 0, 0], [0, 0, 1, 0]), "2026-12-31\n2027-01-01\n");
    assert_eq!(fill("31/12/2026\n", [0, 0, 0, 0], [0, 0, 1, 0]), "31/12/2026\n01/01/2027\n");
    assert_eq!(fill("Item 9\n", [0, 0, 0, 0], [0, 0, 1, 0]), "Item 9\nItem 10\n");
    // Codes and times are copied.
    assert_eq!(fill("007\n", [0, 0, 0, 0], [0, 0, 1, 0]), "007\n007\n");
    assert_eq!(fill("2026-12-24 10:00\n", [0, 0, 0, 0], [0, 0, 1, 0]), "2026-12-24 10:00\n2026-12-24 10:00\n");
}

#[test]
fn replaces() {
    let r = |at: Value, whole: bool| json!({ "do": "replace", "sheet": "a", "find": "ab", "with": "x", "case": false, "whole": whole, "allSheets": false, "at": at });
    let d = done(b"ab,AB1\nc,ab\n", "a.csv", r(Value::Null, false)).unwrap();
    assert_eq!((d.count, d.bytes.unwrap().as_slice()), (Some(3), b"x,x1\nc,x\n".as_slice()));
    assert_eq!(edit("ab,AB1\nc,ab\n", r(Value::Null, true)), "x,AB1\nc,x\n");
    assert_eq!(edit("ab,AB1\nc,ab\n", r(json!([1, 1]), false)), "ab,AB1\nc,x\n");
}

#[test]
fn what_a_text_file_cant_hold() {
    for act in [
        json!({ "do": "style", "sheet": "a", "area": area([0, 0, 0, 0]), "style": { "bold": true } }),
        json!({ "do": "merge", "sheet": "a", "area": area([0, 0, 1, 1]), "center": true }),
        json!({ "do": "filter", "sheet": "a", "area": area([0, 0, 1, 1]) }),
        json!({ "do": "clear", "sheet": "a", "area": area([0, 0, 0, 0]), "what": "formats" }),
    ] {
        assert!(done(b"a,b\n1,2\n", "a.csv", act).unwrap_err().contains("only holds text"));
    }
}

#[test]
fn a_first_line_that_reads_another_way() {
    let d = done(b"a,b\n1,2\n", "a.csv", typed(0, 0, "x;y;z")).unwrap();
    assert!(d.note.unwrap().contains("separator"));
    // The document being edited goes on with its own separator.
    let csv = Csv::open(d.bytes.unwrap(), "a.csv", Some(','));
    assert_eq!(csv.view().cell(0, 0).unwrap(), "x;y;z");
    assert!(done(b"a,b\n1,2\n", "a.csv", typed(1, 0, "x;y;z")).unwrap().note.is_none());
}

/// `cargo test --release csv_speed -- --ignored --nocapture`
#[test]
#[ignore]
fn csv_speed() {
    let mut f = String::from("id,name,city,amount,date\n");
    for i in 0..300_000_u64 {
        f += &format!("{i},Name {i},\"City, {}\",{}.50,2026-12-{:02}\n", i % 90, (i * 7919) % 100_000, i % 28 + 1);
    }
    let csv = Csv::open(f.clone().into_bytes(), "a.csv", None);
    let t = Table { now: f.as_bytes(), view: csv.view(), name: "a.csv" };
    let go = |what: &str, act: Value| {
        let t0 = std::time::Instant::now();
        let b = t.act(serde_json::from_value(act).unwrap()).unwrap().bytes.unwrap();
        let t1 = t0.elapsed();
        Csv::open(b, "a.csv", None);
        println!("{} MB, {what}: {t1:?}, opened again {:?}", f.len() >> 20, t0.elapsed() - t1);
    };
    go("one cell", typed(150_000, 1, "x"));
    go(
        "sort",
        json!({ "do": "sort", "sheet": "a", "area": area([0, 0, 300_000, 4]), "col": 3, "descending": false, "header": true }),
    );
}
