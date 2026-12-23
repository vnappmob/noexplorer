// Filters over a sheet that's only being read (design O13): the rules, which rows they hide and the
// table around a cell. The file never changes; officeview.ts hides the rows in the layout the grid
// draws. A column is read whole from amba's tiles (office_tile), so nothing here needs the backend.
// No DOM: the ▾ buttons and the list of values are officefilterui.ts.

import type { SheetAxisRun, Tile } from "amba-office-render";
import type { Bounds } from "./officeview";

export type Op = "eq" | "ne" | "gt" | "gte" | "lt" | "lte" | "contains" | "ncontains" | "begins" | "ends";
export type Cond = { op: Op; val: string | number };

export type Rule =
  /** The values ticked, lower-cased as Excel compares them ("" isn't one: see `blanks`). */
  | { kind: "values"; keep: Set<string>; blanks: boolean }
  | { kind: "when"; and: boolean; conds: Cond[] }
  | { kind: "top"; top: boolean; n: number; percent: boolean }
  | { kind: "average"; above: boolean }
  /** The file's own, by color, icon or a date period: only Excel changes it. */
  | { kind: "other" };

/** One filter of a sheet: an Excel table's, or one turned on here. Row `firstRow` is its header. */
export type SheetFilter = { table?: string; range: Bounds; rules: Map<number, Rule> };

/** A column of a filter, one entry per row under the header. */
export type Column = {
  /** What each cell shows; "" when blank. */
  text: string[];
  /** Its number; NaN when it isn't one. Dates are day counts from 1900, whatever the file uses. */
  num: Float64Array;
  kind: "text" | "number" | "date";
};

const DATE = /^\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}/;
/** Days between Excel's two day counts (a workbook that starts at 1904). */
const D1904 = 1462;

/** Reads a column from tiles covering rows `first..=last`. */
export function columnOf(tiles: Tile[], col: number, first: number, last: number): Column {
  const n = Math.max(0, last - first + 1);
  const text = new Array<string>(n).fill("");
  const num = new Float64Array(n).fill(NaN);
  let nums = 0;
  let dates = 0;
  let words = 0;
  for (const t of tiles) {
    const shift = t.flags & 1 ? D1904 : 0;
    for (const c of t.cells) {
      const i = c.row - first;
      if (c.col !== col || i < 0 || i >= n || c.value.kind === "empty") continue;
      text[i] = (c.text ?? "").trim();
      if (c.value.kind === "number") {
        nums++;
        const date = !!c.edit && DATE.test(c.edit);
        if (date) dates++;
        num[i] = c.value.value + (date ? shift : 0);
      } else if (text[i]) words++;
    }
  }
  return { text, num, kind: nums === 0 || words > nums ? "text" : dates * 2 > nums ? "date" : "number" };
}

function test(c: Cond, text: string, num: number): boolean {
  if (typeof c.val === "number") {
    // Excel: "does not equal" lets words and blanks through, every other number rule doesn't.
    if (Number.isNaN(num)) return c.op === "ne";
    switch (c.op) {
      case "eq":
        return num === c.val;
      case "ne":
        return num !== c.val;
      case "gt":
        return num > c.val;
      case "gte":
        return num >= c.val;
      case "lt":
        return num < c.val;
      default:
        return num <= c.val;
    }
  }
  const t = text.toLowerCase();
  const v = c.val.toLowerCase();
  switch (c.op) {
    case "eq":
      return t === v;
    case "ne":
      return t !== v;
    case "contains":
      return t.includes(v);
    case "ncontains":
      return !t.includes(v);
    case "begins":
      return t.startsWith(v);
    default:
      return t.endsWith(v);
  }
}

/** Clears `pass[i]` for each row the rule hides. `inPlay`: rows the file itself shows (top 10 and
 *  averages leave the others out). */
export function applyRule(rule: Rule, col: Column, inPlay: Uint8Array, pass: Uint8Array) {
  if (rule.kind === "other") return;
  const n = pass.length;
  let ok: (i: number) => boolean;
  if (rule.kind === "values") {
    ok = (i) => (col.text[i] ? rule.keep.has(col.text[i].toLowerCase()) : rule.blanks);
  } else if (rule.kind === "when") {
    const cs = rule.conds;
    // A date rule means the whole day: a time of day in the cell doesn't keep it from being equal.
    const num = (i: number) => (col.kind === "date" ? Math.floor(col.num[i]) : col.num[i]);
    ok = (i) =>
      rule.and ? cs.every((c) => test(c, col.text[i], num(i))) : cs.some((c) => test(c, col.text[i], num(i)));
  } else {
    const vals: number[] = [];
    for (let i = 0; i < n; i++) if (inPlay[i] && !Number.isNaN(col.num[i])) vals.push(col.num[i]);
    if (rule.kind === "average") {
      const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
      ok = (i) => (rule.above ? col.num[i] > avg : col.num[i] < avg);
    } else {
      vals.sort((a, b) => (rule.top ? b - a : a - b));
      const k = rule.percent ? Math.floor((vals.length * rule.n) / 100) : rule.n;
      // Ties with the last one stay, as in Excel.
      const edge = vals[Math.min(vals.length, Math.max(1, k)) - 1];
      ok = (i) => (rule.top ? col.num[i] >= edge : col.num[i] <= edge);
    }
  }
  for (let i = 0; i < n; i++) if (pass[i] && !ok(i)) pass[i] = 0;
}

export type Value = { text: string; count: number };

/** A column's distinct values among the rows in `pass`, in order (numbers and dates by value, then
 *  words), and how many are blank. */
export function valuesOf(col: Column, pass: Uint8Array): { values: Value[]; blanks: number } {
  const seen = new Map<string, Value & { num: number }>();
  let blanks = 0;
  for (let i = 0; i < pass.length; i++) {
    if (!pass[i]) continue;
    const text = col.text[i];
    if (!text) {
      blanks++;
      continue;
    }
    const k = text.toLowerCase();
    const v = seen.get(k);
    if (v) v.count++;
    else seen.set(k, { text, count: 1, num: col.num[i] });
  }
  const words = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  const values = [...seen.values()].sort((a, b) => {
    const an = Number.isNaN(a.num);
    const bn = Number.isNaN(b.num);
    if (an !== bn) return an ? 1 : -1;
    return (an ? 0 : a.num - b.num) || words.compare(a.text, b.text);
  });
  return { values, blanks };
}

/** Runs of consecutive rows. */
export type Run = { first: number; last: number };

/** The rows `pass` leaves out, as runs from row `first`. */
export function runsOut(pass: Uint8Array, first: number): Run[] {
  const out: Run[] = [];
  for (let i = 0; i < pass.length; i++) {
    if (pass[i]) continue;
    const from = i;
    while (i + 1 < pass.length && !pass[i + 1]) i++;
    out.push({ first: first + from, last: first + i });
  }
  return out;
}

/** The layout's row runs with `hide` hidden on top: ascending, none overlapping. */
export function hideRows(rows: SheetAxisRun[], hide: Run[]): SheetAxisRun[] {
  if (!hide.length) return rows;
  const cut = [...hide].sort((a, b) => a.first - b.first);
  const out: SheetAxisRun[] = cut.map((h) => ({ ...h, size: 0, hidden: true }));
  const base = [...rows].sort((a, b) => a.first - b.first);
  let k = 0;
  for (const r of base) {
    while (k > 0 && cut[k - 1].last >= r.first) k--;
    while (k < cut.length && cut[k].last < r.first) k++;
    let from = r.first;
    for (let j = k; j < cut.length && cut[j].first <= r.last; j++) {
      if (cut[j].first > from) out.push({ ...r, first: from, last: cut[j].first - 1 });
      from = Math.max(from, cut[j].last + 1);
    }
    if (from <= r.last) out.push({ ...r, first: from });
  }
  return out.sort((a, b) => a.first - b.first);
}

/** Cells read around one to find its table: rows up and down, and columns. */
const NEAR = 256;
const WIDE = 256;
/** Rows looked through for the table's end; past it the table runs to the sheet's last row. */
const DEEP = 20_000;

/** The table around a cell, as Excel finds it: every cell reached without crossing a blank row or
 *  column. Its header is the first row that fills at least half the columns, so a title over the
 *  table isn't taken for one. Null when there's nothing to filter. */
export async function tableAround(
  read: (rows: [number, number], cols: [number, number]) => Promise<Tile>,
  at: { row: number; col: number },
  lastRow: number,
  lastCol: number,
): Promise<Bounds | null> {
  const wide = Math.min(lastCol + 1, Math.max(WIDE, at.col + 32));
  let top = Math.max(0, at.row - NEAR);
  const end = Math.min(lastRow + 1, at.row + NEAR);
  let r: Bounds;
  let full: (row: number, col: number) => boolean;
  for (;;) {
    const from = top;
    const t = await read([from, end], [0, wide]);
    const used = new Uint8Array(Math.max(0, end - from) * wide);
    for (const c of t.cells)
      if (c.value.kind !== "empty" && c.row < end && c.col < wide) used[(c.row - from) * wide + c.col] = 1;
    full = (row, col) => row >= from && row < end && col >= 0 && col < wide && !!used[(row - from) * wide + col];
    r = { firstRow: at.row, lastRow: at.row, firstCol: at.col, lastCol: at.col };
    const rowUsed = (row: number) => {
      for (let c = r.firstCol - 1; c <= r.lastCol + 1; c++) if (full(row, c)) return true;
      return false;
    };
    const colUsed = (col: number) => {
      for (let i = r.firstRow - 1; i <= r.lastRow + 1; i++) if (full(i, col)) return true;
      return false;
    };
    for (let grew = true; grew;) {
      grew = false;
      while (rowUsed(r.firstRow - 1)) (r.firstRow--, (grew = true));
      while (rowUsed(r.lastRow + 1)) (r.lastRow++, (grew = true));
      while (colUsed(r.firstCol - 1)) (r.firstCol--, (grew = true));
      while (colUsed(r.lastCol + 1)) (r.lastCol++, (grew = true));
    }
    // Reached the top of what was read: read further up.
    if (r.firstRow > from || from === 0 || at.row - from >= DEEP) break;
    top = Math.max(0, at.row - (at.row - from) * 4);
  }
  const count = (row: number) => {
    let n = 0;
    for (let c = r.firstCol; c <= r.lastCol; c++) if (full(row, c)) n++;
    return n;
  };
  // The cell asked from may itself be blank, at the table's edge.
  while (r.firstRow < r.lastRow && !count(r.firstRow)) r.firstRow++;
  const half = Math.max(1, (r.lastCol - r.firstCol + 1) / 2);
  for (let row = r.firstRow; row < Math.min(r.lastRow, r.firstRow + 10); row++)
    if (count(row) >= half) {
      r.firstRow = row;
      break;
    }
  if (r.lastRow >= end - 1) r.lastRow = await endOf(read, r, r.lastRow, lastRow);
  return count(r.firstRow) && r.lastRow > r.firstRow ? r : null;
}

/** The last row before a blank one under row `from`, over the table's columns. */
export async function endOf(
  read: (rows: [number, number], cols: [number, number]) => Promise<Tile>,
  r: Bounds,
  from: number,
  lastRow: number,
): Promise<number> {
  const step = 2048;
  for (let a = from + 1; a <= lastRow; a += step) {
    if (a - from > DEEP) return lastRow;
    const b = Math.min(lastRow + 1, a + step);
    const t = await read([a, b], [r.firstCol, r.lastCol + 1]);
    const used = new Uint8Array(b - a);
    for (const c of t.cells) if (c.value.kind !== "empty" && c.row >= a && c.row < b) used[c.row - a] = 1;
    const gap = used.indexOf(0);
    if (gap >= 0) return a + gap - 1;
  }
  return lastRow;
}

/* ---------- filters saved in the file (editing, O16) ---------- */

/** `auto_filter::FilterColumn`: a column's rule as Excel files keep it. */
export type FileRule = {
  col: number;
  values: string[];
  blank: boolean;
  other?: boolean;
  custom?: { and: boolean; conds: { op: string; val: string }[] };
  top10?: { top: boolean; percent: boolean; val: number };
  dynamic?: { type: string };
};
/** `officecells::FileFilter`. */
export type FileFilter = { table: string | null; range: Bounds; columns: FileRule[] };

const FILE_OP: Partial<Record<Op, string>> = {
  eq: "equal",
  ne: "notEqual",
  gt: "greaterThan",
  gte: "greaterThanOrEqual",
  lt: "lessThan",
  lte: "lessThanOrEqual",
};
/** Excel writes "contains" as equal to `*text*`; ~ makes a real * or ? of one. */
const plain = (t: string) => t.replace(/[~*?]/g, "~$&");

export function toFile(col: number, r: Rule): FileRule {
  const base = { col, values: [], blank: false };
  switch (r.kind) {
    case "values":
      return { ...base, values: [...r.keep], blank: r.blanks };
    case "top":
      return { ...base, top10: { top: r.top, percent: r.percent, val: r.n } };
    case "average":
      return { ...base, dynamic: { type: r.above ? "aboveAverage" : "belowAverage" } };
    case "other":
      return { ...base, other: true };
    case "when": {
      const conds = r.conds.map(({ op, val }) => {
        if (typeof val === "number") return { op: FILE_OP[op] ?? "equal", val: String(val) };
        const t = plain(val);
        const pat = { contains: `*${t}*`, ncontains: `*${t}*`, begins: `${t}*`, ends: `*${t}` }[op as string] ?? t;
        return { op: op === "ncontains" ? "notEqual" : (FILE_OP[op] ?? "equal"), val: pat };
      });
      return { ...base, custom: { and: r.and, conds } };
    }
  }
}

export function fromFile(f: FileRule): Rule {
  if (f.other) return { kind: "other" };
  if (f.top10) return { kind: "top", top: f.top10.top, percent: f.top10.percent, n: f.top10.val };
  if (f.dynamic)
    return /^(above|below)Average$/.test(f.dynamic.type)
      ? { kind: "average", above: f.dynamic.type === "aboveAverage" }
      : { kind: "other" };
  if (!f.custom) return { kind: "values", keep: new Set(f.values.map((v) => v.trim().toLowerCase())), blanks: f.blank };
  const conds: Cond[] = [];
  for (const { op, val } of f.custom.conds) {
    const own = (Object.keys(FILE_OP) as Op[]).find((k) => FILE_OP[k] === op);
    if (!own) return { kind: "other" };
    if (val.trim() && Number.isFinite(Number(val))) {
      conds.push({ op: own, val: Number(val) });
      continue;
    }
    const [, head, body, tail] = /^(\*?)((?:~.|[^*?~])*)(\*?)$/.exec(val) ?? [];
    if (body === undefined || (own !== "eq" && own !== "ne" && (head || tail))) return { kind: "other" };
    const text = body.replace(/~(.)/g, "$1");
    if (!head && !tail) conds.push({ op: own, val: text });
    else if (own === "ne") {
      if (!head || !tail) return { kind: "other" };
      conds.push({ op: "ncontains", val: text });
    } else conds.push({ op: head && tail ? "contains" : head ? "ends" : "begins", val: text });
  }
  return { kind: "when", and: f.custom.and, conds };
}
