// Changing cells in place (design O16, ADR-079): typing over a cell or into it, formulas with the
// function list and pointing at cells, copy / cut / paste (with Excel too), the fill handle, column
// and row edges, the format painter. What an edit means is worked out in Rust (officecells.rs).
//
// One text field does two jobs. While nothing is being typed it's invisible, keeps the focus and
// lies on the active cell, so a key, an input method (Vietnamese Telex) and the system's Cut, Copy
// and Paste all have a real field to go to; the first text that lands in it opens the editor right
// there. It sits inside the grid's own element: keys it doesn't take go on to the grid.

import {
  argumentHint,
  blockFromClipboard,
  boundaryAt,
  closeFormula,
  colorRuns,
  createFormulaHintList,
  createFormulaPoint,
  dragSize,
  EDIT_SESSION_ATTR,
  fillDownEnd,
  fillHandleBox,
  fillPreviewBoxes,
  fillTarget,
  fontFor,
  readClipboardApi,
  hintItems,
  refBoxes,
  resizeTargets,
  rowPoints,
  storedColWidth,
  type Boundary,
  type FormulaHintList,
  type FormulaPoint,
} from "amba-office-render";
import type { CellInfo, Editing, What } from "./officeedit";
import type { Bounds, OfficeView } from "./officeview";
import { esc, IS_MAC, toast } from "./util";

type Cell = { row: number; col: number };
type Session = Cell & {
  /** The sheet's name and what the cell said. */
  sheet: string;
  was: string;
  draft: string;
  /** Arrows leave the cell (typed over it) or move in the text (F2, a double-click). */
  mode: "enter" | "edit";
  field: "cell" | "bar";
  /** What the cell says is still on its way, and nothing was typed yet. */
  loading: boolean;
};
type Copied = {
  text: string;
  /** The name its HTML carries on the clipboard; null when it went there as text alone. */
  name: string | null;
  sheet: string;
  from: Bounds;
  rows: number[] | null;
  cut: boolean;
};

/** What the hidden field holds: with something selected in it, Cut and Copy stay on. */
const IDLE = " ";
const MAX_CELLS = 50_000;
const same = (a: Bounds, b: Bounds) =>
  a.firstRow === b.firstRow && a.lastRow === b.lastRow && a.firstCol === b.firstCol && a.lastCol === b.lastCol;
const cells = (b: Bounds) => (b.lastRow - b.firstRow + 1) * (b.lastCol - b.firstCol + 1);
const lines = (t: string) => t.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
/** Whether the clipboard still holds this copy. The same text copied somewhere else isn't it: pasted as ours, it
 * would bring a formula nobody copied. `alone`: nothing else can have been copied since (for a clipboard that
 * drops the name). */
const holds = (c: Copied, text: string, html: string, alone: boolean) => {
  if (lines(text) !== (c.text || IDLE)) return false;
  const name = /<table[^>]*\sdata-nx-copy="([^"]*)"/i.exec(html)?.[1];
  return name ? name === c.name : !c.name || alone;
};
export const colName = (c: number): string =>
  (c >= 26 ? colName(Math.floor(c / 26) - 1) : "") + String.fromCharCode(65 + (c % 26));

export class Cells {
  private s: Session | null = null;
  /** The editor over the cell: the colored text, the field on top of it. */
  private box = document.createElement("div");
  private ink = document.createElement("div");
  private field = document.createElement("textarea");
  /** Everything drawn over the cells: references, the copied range, the fill handle. */
  private layer = document.createElement("div");
  private hint = document.createElement("div");
  private hints: FormulaHintList;
  private point: FormulaPoint;
  /** The active cell as the file has it. */
  private info: (Cell & CellInfo & { sheet: string }) | null = null;
  /** What was typed into cells whose edit is still running. */
  private sent: (Cell & { sheet: string; text: string })[] = [];
  private copied: Copied | null = null;
  /** Nothing was copied in this window, and it wasn't left, since `copied`. */
  private alone = false;
  private keepCopy = false;
  private valuesOnly = false;
  private painter: { sheet: string; from: Bounds } | null = null;
  private fill: { from: Bounds; to: Bounds | null } | null = null;
  private size: { at: Boundary; px: number } | null = null;
  private hoverAt: Boundary | null = null;
  /** The column Tab started from: Enter goes back under it. */
  private tabFrom: number | null = null;
  private moving = false;
  private pointer: PointerEvent | null = null;
  private off = new AbortController();
  /** ⇧⌘+, ⌘− and Ctrl+0 on rows or columns: officebar.ts has them. */
  line: (what: "insert" | "delete" | "hide") => void = () => {};

  constructor(
    private host: HTMLElement,
    private bar: HTMLTextAreaElement,
    private view: () => OfficeView,
    private edit: Editing,
    /** The active cell's text and look were read, or typing began or ended. */
    private onInfo: (i: CellInfo | null, typing: boolean) => void,
    /** A .csv: what's typed is text, whatever it starts with, and there are no looks (ADR-091). */
    private plain = false,
  ) {
    const grid = view().grid!.element.parentElement!;
    this.box.className = "ox-ced idle";
    this.field.spellcheck = false;
    this.field.autocomplete = "off";
    this.field.setAttribute("aria-label", "Cell");
    this.field.value = IDLE;
    this.ink.className = "ox-cedink";
    this.box.append(this.ink, this.field);
    this.layer.className = "ox-over";
    this.hint.className = "ox-hint";
    this.hint.hidden = true;
    for (const el of [this.box, this.bar, this.hint]) el.setAttribute(EDIT_SESSION_ATTR, "");
    grid.append(this.layer, this.box);
    host.append(this.hint);
    view().keys = this.field;

    const session = {
      editing: () => (this.s ? { row: this.s.row, col: this.s.col } : null),
      // In a text file "=" starts no formula: no hints, no pointing.
      draft: () => (this.plain ? "" : (this.s?.draft ?? "")),
      setDraft: (d: string) => this.setDraft(d),
      mode: () => this.s?.mode ?? "enter",
      setMode: (m: "enter" | "edit") => void (this.s && (this.s.mode = m)),
    };
    const caretTo = (a: number, b = a) => this.input.setSelectionRange(a, b);
    this.hints = createFormulaHintList({
      session,
      measure: () => ({ caret: this.input.selectionStart, anchor: null }),
      placeCaret: (c) => caretTo(c),
    });
    this.point = createFormulaPoint({
      session,
      geometry: () => view().where()?.geo ?? null,
      view: () => view().where()!.v,
      sheetName: () => this.sheet,
      sheetNames: () => view().names,
      mac: IS_MAC,
      caret: () => this.input.selectionStart,
      setCaret: caretTo,
      focusField: () => this.input.focus({ preventScroll: true }),
      reveal: (r, c) => view().grid?.scrollToCell(r, c),
      pointAt: (e) => this.at(e),
      returnTo: (i, c) => void view().goToCell(i, c.row, c.col),
    });

    const signal = this.off.signal;
    const on = <E extends Event>(el: EventTarget, type: string, fn: (ev: E) => void, capture = false) =>
      el.addEventListener(type, fn as (ev: Event) => void, { signal, capture });
    on(window, "blur", () => (this.alone = false));
    for (const type of ["copy", "cut"]) on(document, type, () => (this.alone = false), true);
    // A click on the grid gives its element the focus: the keys are here.
    on(grid, "focus", () => this.focus());
    for (const f of [this.field, this.bar]) {
      on<KeyboardEvent>(f, "keydown", (ev) => (this.s ? this.typingKey(ev) : f === this.field && this.idleKey(ev)));
      on(f, "input", () => this.typed(f));
      on(f, "keyup", () => this.caretMoved());
      on(f, "mouseup", () => this.caretMoved());
      on(f, "blur", () => setTimeout(() => this.left()));
    }
    on(this.field, "focus", () => !this.s && this.rest());
    on(this.bar, "focus", () => this.open("bar"));
    for (const type of ["copy", "cut"] as const)
      on<ClipboardEvent>(this.field, type, (ev) => {
        if (this.s) return ev.stopPropagation();
        ev.preventDefault();
        ev.stopPropagation();
        void this.copy(type === "cut");
      });
    on<ClipboardEvent>(this.field, "paste", (ev) => {
      if (this.s) return;
      ev.preventDefault();
      const d = ev.clipboardData;
      void this.take(d?.getData("text/plain") ?? "", d?.getData("text/html") ?? "", this.valuesOnly ? "values" : "all");
      this.valuesOnly = false;
    });
    on<MouseEvent>(this.hint, "mousedown", (ev) => {
      ev.preventDefault();
      const i = (ev.target as Element).closest<HTMLElement>("[data-i]")?.dataset.i;
      if (i) (this.hints.accept(Number(i)), this.draw());
    });
    // Before the grid: it selects on mousedown.
    on<PointerEvent>(grid, "pointerdown", (ev) => this.down(ev), true);
    on<MouseEvent>(grid, "mousedown", (ev) => this.pressed && (ev.preventDefault(), ev.stopPropagation()), true);
    on<MouseEvent>(grid, "dblclick", (ev) => this.double(ev), true);
    on<PointerEvent>(window, "pointermove", (ev) => this.drag(ev));
    on<PointerEvent>(window, "pointerup", (ev) => this.up(ev));
    this.rest();
  }

  private get input() {
    return this.s?.field === "bar" ? this.bar : this.field;
  }
  get sheet() {
    const v = this.view();
    return v.names[v.sheetIndex()];
  }
  get typing() {
    return !!this.s;
  }
  /** Something typed isn't in the file yet. */
  get unsaved() {
    return !!this.s && this.s.draft !== this.s.was;
  }
  selection(): Bounds | null {
    return this.view().state().bounds;
  }
  focus() {
    if (document.activeElement !== this.input) this.input.focus({ preventScroll: true });
  }
  /** F2 from anywhere in the window. */
  start() {
    this.focus();
    this.open("cell");
  }
  /** Nothing is being typed: the field waits on the active cell. */
  private rest() {
    this.box.classList.add("idle");
    this.box.removeAttribute("style");
    this.ink.textContent = "";
    this.field.value = IDLE;
    this.field.select();
    this.draw();
  }

  /* ---------- the active cell ---------- */

  /** Reads the active cell: the formula bar, the format bar and F2 start from it. */
  async load() {
    const a = this.view().active();
    if (!a || this.point.offSheet()) return;
    const sheet = this.sheet;
    if (!this.moving) this.tabFrom = null;
    const i = await this.edit.cell(sheet, a.row, a.col).catch(() => null);
    const now = this.view().active();
    if (this.off.signal.aborted || sheet !== this.sheet || now?.row !== a.row || now.col !== a.col) return;
    this.info = i && { ...i, ...a, sheet };
    const s = this.s;
    if (s?.loading && i) {
      s.loading = false;
      if (s.draft === s.was) {
        s.was = i.input;
        this.setDraft(i.input);
        this.input.setSelectionRange(i.input.length, i.input.length);
      }
    }
    this.onInfo(i, !!this.s);
    if (!this.s) this.bar.value = i?.input ?? "";
  }

  /** The document changed. What was copied may not be there any more. */
  changed() {
    if (!this.keepCopy) this.copied = null;
    this.info = null;
    this.draw();
  }

  /** Another sheet shows: a formula goes on pointing at it, anything else is done. */
  sheetShown() {
    if (this.s && !this.point.keepsEditing()) void this.commit();
    this.draw();
  }

  /* ---------- typing ---------- */

  /** Opens the editor: with what the cell says, or `draft` typed over it. */
  private open(field: Session["field"], draft?: string) {
    if (this.s) {
      this.s.field = field;
      return this.draw();
    }
    const a = this.view().active();
    if (!a) return;
    const i = this.info;
    const known = i && i.sheet === this.sheet && i.row === a.row && i.col === a.col ? i.input : null;
    const was = known ?? "";
    this.s = {
      ...a,
      sheet: this.sheet,
      was,
      draft: draft ?? was,
      mode: draft === undefined ? "edit" : "enter",
      field,
      loading: known === null && draft === undefined,
    };
    this.point.editingChanged(a, null);
    this.hints.editingChanged(true);
    this.box.classList.remove("idle");
    if (draft === undefined) this.fields(was);
    else this.bar.value = draft;
    if (field === "cell") {
      this.field.focus({ preventScroll: true });
      if (draft === undefined) this.field.setSelectionRange(was.length, was.length);
      void this.look(a);
    }
    if (this.s.loading) void this.load();
    this.onInfo(this.info, true);
    this.caretMoved();
    this.draw();
  }

  /** The editor writes the way the cell does. */
  private async look(a: Cell) {
    const ref = await this.view().cell(a.row, a.col);
    if (this.s?.row !== a.row || this.s.col !== a.col) return;
    const z = this.view().zoomNow();
    const st = ref?.style;
    const font = st ? fontFor(st) : "";
    this.box.style.font = font
      ? font.replace(/([\d.]+)px/, (_, n) => `${Number(n) * z}px`)
      : `${14.6 * z}px Calibri, Carlito, sans-serif`;
    this.draw();
  }

  private fields(text: string) {
    for (const f of [this.field, this.bar]) if (f.value !== text) f.value = text;
  }
  private setDraft(d: string) {
    if (!this.s) return;
    this.s.draft = d;
    this.fields(d);
    if (!this.plain) this.point.draftChanged(d);
    this.hints.matchesChanged();
    this.draw();
  }
  private typed(f: HTMLTextAreaElement) {
    const text = f.value;
    if (!this.s) {
      // The first text over a cell, from a key or an input method half way through a word.
      if (f === this.field) this.open("cell", text.replace(/^ (?=.)/, "") || text);
      return;
    }
    this.s.draft = text;
    this.s.loading = false;
    (f === this.field ? this.bar : this.field).value = text;
    if (!this.plain) this.point.draftChanged(text);
    this.hints.matchesChanged();
    this.caretMoved();
    this.draw();
  }
  private caretMoved() {
    if (!this.s) return;
    this.hints.caretMoved();
    this.drawHint();
  }

  /** The focus went elsewhere in this window: what was typed stays, as in Excel. */
  private left() {
    if (!this.s || !document.hasFocus()) return;
    if (document.activeElement?.closest(`[${EDIT_SESSION_ATTR}]`)) return;
    if (this.point.pointing() && document.activeElement === document.body) return this.focus();
    void this.commit();
  }

  private end() {
    const s = this.s;
    this.s = null;
    this.point.editingChanged(null, s);
    this.hints.editingChanged(false);
    this.hint.hidden = true;
    if (document.activeElement === this.bar) this.field.focus({ preventScroll: true });
    this.rest();
    this.onInfo(this.info, false);
    return s;
  }

  cancel() {
    const s = this.end();
    if (s) this.bar.value = s.was;
  }

  /** Writes what was typed into its cell (all of `area` with ⌘↵). True when nothing was refused. */
  async commit(area?: Bounds): Promise<boolean> {
    const s = this.end();
    if (!s) return true;
    const text = s.draft.startsWith("=") && !this.plain ? closeFormula(s.draft) : s.draft;
    if (text === s.was && !area) return true;
    const mark = { row: s.row, col: s.col, sheet: s.sheet, text };
    this.sent.push(mark);
    this.draw();
    const r = await this.edit.act({ do: "type", sheet: s.sheet, row: s.row, col: s.col, text, area });
    this.sent.splice(this.sent.indexOf(mark), 1);
    if (!r && !this.s && !this.off.signal.aborted) {
      // Refused: what was typed isn't lost, it's back in its cell to put right.
      const i = this.view().names.indexOf(s.sheet);
      if (i >= 0 && (await this.view().goToCell(i, s.row, s.col), !this.s)) {
        this.open("cell", s.draft);
        this.fields(s.draft);
        Object.assign(this.s!, { was: s.was, mode: "edit" });
      }
    }
    this.draw();
    return !!r;
  }

  /** ↵ and Tab: the next cell; round inside a selection of several. */
  private next(dr: number, dc: number) {
    const v = this.view();
    const w = v.where();
    const a = v.active();
    const b = this.selection();
    if (!w || !a || !b) return;
    const one = w.geo.expand({ firstRow: a.row, lastRow: a.row, firstCol: a.col, lastCol: a.col });
    this.moving = true;
    if (!same(one, b) && cells(b) <= 1e6) {
      let { row, col } = a;
      if (dr) {
        row += dr;
        if (row > b.lastRow) ((row = b.firstRow), (col = col < b.lastCol ? col + 1 : b.firstCol));
        else if (row < b.firstRow) ((row = b.lastRow), (col = col > b.firstCol ? col - 1 : b.lastCol));
      } else {
        col += dc;
        if (col > b.lastCol) ((col = b.firstCol), (row = row < b.lastRow ? row + 1 : b.firstRow));
        else if (col < b.firstCol) ((col = b.lastCol), (row = row > b.firstRow ? row - 1 : b.lastRow));
      }
      v.selectIn(b, { row, col });
      v.grid?.scrollToCell(row, col);
      void this.load();
    } else {
      if (dc) this.tabFrom ??= a.col;
      const col = dc ? w.geo.cols.step(dc > 0 ? one.lastCol : one.firstCol, dc) : (this.tabFrom ?? a.col);
      const row = dr ? w.geo.rows.step(dr > 0 ? one.lastRow : one.firstRow, dr) : a.row;
      const keep = dc ? this.tabFrom : null;
      v.grid?.select(row, col);
      v.grid?.scrollToCell(row, col);
      this.tabFrom = keep;
    }
    setTimeout(() => (this.moving = false));
  }

  /* ---------- keys ---------- */

  /** Keys while a cell is being typed in (the cell or the formula bar). */
  private typingKey(ev: KeyboardEvent) {
    const s = this.s!;
    const mod = IS_MAC ? ev.metaKey : ev.ctrlKey;
    // ⌘S, ⌘F, ⌘P, ⌘W go on to the window; everything else is the text's.
    if (mod && /^[sfpw]$/i.test(ev.key)) return;
    ev.stopPropagation();
    if (ev.isComposing || ev.keyCode === 229) return;
    if (this.hints.onKey(ev) || this.point.onKey(ev)) return this.draw();
    const done = (dr: number, dc: number) => {
      ev.preventDefault();
      // Typed while looking at another sheet: it goes back to its cell instead.
      const away = this.point.offSheet();
      void this.commit();
      if (!away) this.next(dr, dc);
    };
    if (ev.key === "Enter") {
      if (ev.altKey) {
        ev.preventDefault();
        const f = this.input;
        const at = f.selectionStart;
        this.setDraft(s.draft.slice(0, at) + "\n" + s.draft.slice(f.selectionEnd));
        f.setSelectionRange(at + 1, at + 1);
        return;
      }
      if (mod) {
        ev.preventDefault();
        return void this.commit(this.selection() ?? undefined);
      }
      return done(ev.shiftKey ? -1 : 1, 0);
    }
    if (ev.key === "Tab") return done(0, ev.shiftKey ? -1 : 1);
    if (ev.key === "Escape") return (ev.preventDefault(), this.cancel());
    if (ev.key === "F2") return (ev.preventDefault(), void (s.mode = s.mode === "enter" ? "edit" : "enter"));
    const go = { ArrowDown: [1, 0], ArrowUp: [-1, 0], ArrowRight: [0, 1], ArrowLeft: [0, -1] }[ev.key];
    if (go && s.mode === "enter" && s.field === "cell" && !mod && !ev.altKey && !ev.shiftKey) return done(go[0], go[1]);
  }

  /** Keys on a selected cell. What isn't taken here goes on to the grid, then the window. */
  private idleKey(ev: KeyboardEvent) {
    if (ev.isComposing || ev.keyCode === 229) return ev.stopPropagation();
    const mod = IS_MAC ? ev.metaKey : ev.ctrlKey;
    const k = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key;
    const mine = (f: () => unknown) => (ev.preventDefault(), ev.stopPropagation(), void f());
    if (mod && !ev.altKey) {
      if (k === "c" || k === "x") return ev.stopPropagation(); // The copy / cut event follows.
      if (k === "v") {
        // WebKit has no key for "paste as text": the clipboard is read instead.
        if (ev.shiftKey && IS_MAC) return mine(() => this.pasteFrom("values"));
        this.valuesOnly = ev.shiftKey;
        return ev.stopPropagation();
      }
      if (!ev.shiftKey && (k === "b" || k === "i" || k === "u")) return mine(() => this.toggle(k));
      // Whole rows or columns, as Excel: ⇧⌘+ puts new ones in, ⌘− takes them out.
      if (k === "-" || k === "_") return mine(() => this.line("delete"));
      if (ev.shiftKey && (k === "+" || k === "=")) return mine(() => this.line("insert"));
      if (!IS_MAC && !ev.shiftKey && k === "0") return mine(() => this.line("hide"));
      if (!ev.shiftKey && (k === "d" || k === "r")) return mine(() => this.fillFrom(k === "d" ? "down" : "right"));
      return;
    }
    if (ev.ctrlKey || ev.metaKey) return;
    if (k === "F2") return mine(() => this.open("cell"));
    if (k === "Enter") return mine(() => this.next(ev.shiftKey ? -1 : 1, 0));
    if (k === "Tab") return mine(() => this.next(0, ev.shiftKey ? -1 : 1));
    if (k === "Delete" || (k === "Backspace" && IS_MAC)) return mine(() => this.clear("values"));
    if (k === "Backspace") return mine(() => (this.open("cell", ""), this.fields("")));
    if (k === "Escape" && (this.copied || this.painter)) {
      return mine(() => {
        this.copied = this.painter = null;
        this.draw();
      });
    }
    // Typing: it lands in the field (`typed`). ⇧Space stays the grid's.
    if (ev.key.length === 1 && !(ev.key === " " && ev.shiftKey)) ev.stopPropagation();
  }

  private toggle(k: "b" | "i" | "u") {
    const name = ({ b: "bold", i: "italic", u: "underline" } as const)[k];
    if (this.plain) return toast("A .csv or .tsv file only holds text: it can't keep this", true);
    void this.style({ [name]: !this.info?.format?.[name] });
  }

  /* ---------- what the format bar and the menus do too ---------- */

  style(style: Record<string, unknown>) {
    const area = this.selection();
    return area ? this.edit.act({ do: "style", sheet: this.sheet, area, style }) : null;
  }
  clear(what: What) {
    const area = this.selection();
    if (area) void this.edit.act({ do: "clear", sheet: this.sheet, area, what });
  }
  /** ⌘D / ⌘R: the first row (column) of the selection over the rest; from the one before with one cell. */
  private fillFrom(way: "down" | "right") {
    const b = this.selection();
    if (!b) return;
    const source = { ...b };
    const target = { ...b };
    if (way === "down") {
      if (b.firstRow === b.lastRow) target.firstRow = source.firstRow = b.firstRow - 1;
      source.lastRow = source.firstRow;
    } else {
      if (b.firstCol === b.lastCol) target.firstCol = source.firstCol = b.firstCol - 1;
      source.lastCol = source.firstCol;
    }
    if (source.firstRow < 0 || source.firstCol < 0) return;
    // A copy, not a series: ⌘D on 1 gives 1, 1, 1.
    void this.edit.act({
      do: "paste",
      sheet: this.sheet,
      area: target,
      fromSheet: this.sheet,
      from: source,
      cut: false,
      what: "all",
    });
  }

  /** The next cells selected take this one's look. */
  paintFrom() {
    const from = this.selection();
    this.painter = this.painter || !from ? null : { sheet: this.sheet, from };
    if (this.painter) toast("Click the cells to give this format to (Esc to stop)");
    this.draw();
    this.focus();
  }
  get painting() {
    return !!this.painter;
  }

  /* ---------- the clipboard ---------- */

  async copy(cut = false) {
    const v = this.view();
    const b = this.selection();
    if (!b) return;
    const sheet = this.sheet;
    // Whole rows and columns: what they hold.
    const from = cells(b) > MAX_CELLS ? v.clip(b) : b;
    if (!from || cells(from) > MAX_CELLS)
      return toast(
        from ? `That's over ${MAX_CELLS.toLocaleString()} cells: copy it in smaller parts` : "Nothing to copy",
        true,
      );
    const rows = cut ? null : v.shownRows(from);
    let name: string | null = crypto.randomUUID();
    const block = v.copyBlock(from).then((x) => {
      if (x) return { tsv: x.tsv, html: x.html.replace("<table", `<table data-nx-copy="${name}"`) };
      name = null;
      const row = "\t".repeat(from.lastCol - from.firstCol);
      return {
        tsv: Array(from.lastRow - from.firstRow + 1)
          .fill(row)
          .join("\n"),
        html: "",
      };
    });
    this.alone = true;
    // The clipboard is asked for now, while the key press still counts as the user's; its text follows.
    const part = (type: string, f: (x: { tsv: string; html: string }) => string) =>
      block.then((x) => new Blob([f(x)], { type }));
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/plain": part("text/plain", (x) => x.tsv || " "),
          "text/html": part("text/html", (x) => x.html),
        }),
      ]);
    } catch {
      const ok = await navigator.clipboard.writeText((await block).tsv).then(
        () => true,
        () => false,
      );
      if (!ok) return toast("The clipboard couldn't be written", true);
      name = null;
    }
    this.copied = { text: lines((await block).tsv), name, sheet, from, rows, cut };
    this.draw();
  }

  /** Paste from a menu: the clipboard has to be asked for. */
  async pasteFrom(what: What) {
    const got = await readClipboardApi(navigator.clipboard as never);
    if (got) return this.take(got.text ?? "", got.html ?? "", what);
    toast(`This system only lets ${IS_MAC ? "⌘V" : "Ctrl+V"} paste here`, true);
  }

  private async take(text: string, html: string, what: What) {
    const to = this.selection();
    const at = this.view().active();
    if (!to || !at) return;
    const c = this.copied;
    let h: number;
    let w: number;
    let r;
    this.keepCopy = true;
    if (c && holds(c, text, html, this.alone)) {
      h = c.rows?.length ?? c.from.lastRow - c.from.firstRow + 1;
      w = c.from.lastCol - c.from.firstCol + 1;
      const { sheet: fromSheet, from, rows, cut } = c;
      // Values only of a cut is a copy: what's cut stays where it was.
      r = await this.edit.act({
        do: "paste",
        sheet: this.sheet,
        area: to,
        fromSheet,
        from,
        rows,
        cut: cut && what === "all",
        what,
      });
      if (r && cut) this.copied = null;
    } else {
      if (what === "formats") return void ((this.keepCopy = false), toast("Copy cells of this workbook first", true));
      // A text file takes the text as it is, zeros and all.
      const b = blockFromClipboard(what === "values" || this.plain ? null : html, text, navigator.language, this.plain);
      if (!b) return void ((this.keepCopy = false), toast("There's nothing to paste", true));
      h = b.rows;
      w = b.cols;
      this.copied = null;
      r = await this.edit.act({
        do: "pasteCells",
        sheet: this.sheet,
        row: to.firstRow,
        col: to.firstCol,
        cells: b.cells as never,
        merges: b.merges,
      });
    }
    this.keepCopy = false;
    if (r) {
      const tiled = c && !c.cut && (to.lastRow - to.firstRow + 1) % h === 0 && (to.lastCol - to.firstCol + 1) % w === 0;
      if (!tiled) this.view().grid?.select(to.firstRow, to.firstCol, to.firstRow + h - 1, to.firstCol + w - 1);
    }
    this.draw();
  }

  /* ---------- the mouse ---------- */

  /** A place on screen in the sheet's own pixels. */
  private at(e: { clientX: number; clientY: number }) {
    const w = this.view().where()!;
    return { x: (e.clientX - w.box.left) / w.z, y: (e.clientY - w.box.top) / w.z };
  }
  /** The column or row edge there; a text file's rows are all one height. */
  private edge(w: NonNullable<ReturnType<OfficeView["where"]>>, x: number, y: number) {
    const e = boundaryAt(w.geo, w.v, x, y);
    return this.plain && e?.axis === "row" ? null : e;
  }
  /** This press is ours: the grid doesn't see it. */
  private pressed = false;

  private down(ev: PointerEvent) {
    this.pressed = false;
    const w = this.view().where();
    if (!w || ev.button !== 0 || this.host.classList.contains("pan-ready")) return;
    if ((ev.target as Element).closest(".ox-ced")) return;
    // The scroll bars are the grid's.
    const el = this.view().grid!.element;
    if (ev.clientX > w.box.left + el.clientWidth || ev.clientY > w.box.top + el.clientHeight) return;
    if (this.point.pointerDown(ev as never)) return void (this.pressed = true);
    if (this.s) void this.commit();
    const b = this.selection();
    if ((ev.target as Element).closest(".ox-fillh") && b) {
      ev.preventDefault();
      this.pressed = true;
      this.fill = { from: b, to: null };
      return;
    }
    const { x, y } = this.at(ev);
    const edge = this.edge(w, x, y);
    if (edge) {
      ev.preventDefault();
      this.pressed = true;
      this.size = { at: edge, px: edge.size };
    }
  }

  private drag(ev: PointerEvent) {
    const w = this.view().where();
    if (!w) return;
    if (this.point.dragging()) return (this.point.pointerMove(ev), this.draw());
    if (this.size) {
      const { x, y } = this.at(ev);
      this.size.px = dragSize(this.size.at, this.size.at.axis === "col" ? x : y);
      return this.draw();
    }
    if (this.fill) {
      if (!this.pointer) requestAnimationFrame(this.creep);
      this.pointer = ev;
      return this.fillTo(ev);
    }
    if (ev.buttons || !(ev.target instanceof Element) || !this.host.contains(ev.target)) return;
    const { x, y } = this.at(ev);
    const edge = ev.target.closest(".ox-ced, .ox-fillh") ? null : this.edge(w, x, y);
    if (edge?.axis !== this.hoverAt?.axis || !edge !== !this.hoverAt) {
      this.hoverAt = edge;
      this.host.classList.toggle("size-col", edge?.axis === "col");
      this.host.classList.toggle("size-row", edge?.axis === "row");
    }
  }

  private fillTo(ev: { clientX: number; clientY: number }) {
    const w = this.view().where();
    if (!w || !this.fill) return;
    const { x, y } = this.at(ev);
    const h = w.geo.hit(
      Math.max(w.geo.headerW, Math.min(x, w.v.width - 1)),
      Math.max(w.geo.headerH, Math.min(y, w.v.height - 1)),
      w.v,
    );
    if (h.area === "cell") this.fill.to = fillTarget(this.fill.from, h.row, h.col);
    this.draw();
  }
  /** Held past an edge, the sheet scrolls along. */
  private creep = () => {
    const p = this.pointer;
    const el = this.view().grid?.element;
    if (!p || !el || !this.fill) return void (this.pointer = null);
    const r = el.getBoundingClientRect();
    const past = (v: number, a: number, b: number) => (v < a ? v - a : v > b ? v - b : 0) / 4;
    const dx = past(p.clientX, r.left + 40, r.right - 20);
    const dy = past(p.clientY, r.top + 24, r.bottom - 20);
    if (dx || dy) {
      el.scrollLeft += dx;
      el.scrollTop += dy;
      this.fillTo(p);
    }
    requestAnimationFrame(this.creep);
  };

  private up(ev: PointerEvent) {
    if (this.point.dragging()) return (this.point.pointerUp(), this.focus());
    const { size, fill } = this;
    this.size = this.fill = null;
    if (size) {
      if (Math.abs(size.px - size.at.size) >= 1) this.resize(size.at, size.px);
      this.draw();
    } else if (fill) {
      this.draw();
      if (fill.to) void this.fillWith(fill.from, fill.to, IS_MAC ? ev.altKey : ev.ctrlKey);
    } else if (this.painter && ev.button === 0 && this.host.contains(ev.target as Node)) {
      // The grid has the whole selection once this event is over.
      setTimeout(() => {
        const p = this.painter;
        const to = this.selection();
        if (!p || !to) return;
        this.painter = null;
        void this.edit.act({
          do: "paste",
          sheet: this.sheet,
          area: to,
          fromSheet: p.sheet,
          from: p.from,
          cut: false,
          what: "formats",
        });
        this.draw();
      });
    }
  }

  private async fillWith(source: Bounds, target: Bounds, toggle: boolean) {
    const r = await this.edit.act({ do: "fill", sheet: this.sheet, source, target, toggle });
    if (r) this.view().grid?.select(target.firstRow, target.firstCol, target.lastRow, target.lastCol);
  }

  private double(ev: MouseEvent) {
    const v = this.view();
    const w = v.where();
    const t = ev.target as Element;
    if (!w || t.closest(".ox-ced")) return;
    const b = this.selection();
    if (t.closest(".ox-fillh") && b) {
      ev.stopPropagation();
      const has = async (r: number, c: number) => {
        const x = await v.cell(r, c);
        return !!x && x.cell.value.kind !== "empty";
      };
      void fillDownEnd(b, w.geo.cols.count, w.geo.lastRow, has).then(
        (last) => void (last > b.lastRow && this.fillWith(b, { ...b, lastRow: last }, false)),
      );
      return;
    }
    const { x, y } = this.at(ev);
    const edge = this.edge(w, x, y);
    if (edge) return void this.autofit(edge.axis, resizeTargets(edge.axis, edge.index, b, w.geo));
    if (w.geo.hit(x, y, w.v).area === "cell" && !this.s) this.open("cell");
  }

  private resize(at: Boundary, px: number) {
    const w = this.view().where();
    if (!w) return;
    const all = resizeTargets(at.axis, at.index, this.selection(), w.geo);
    this.sizes(at.axis, all, at.axis === "col" ? storedColWidth(px, w.geo.mdw) : rowPoints(px));
  }
  /** Column widths (characters) or row heights (points; null fits the text). 0 hides. */
  sizes(axis: "col" | "row", all: number[], size: number | null) {
    if (this.plain) return this.view().setWidths(new Map(all.map((i) => [i, Math.max(2, size ?? 0)])));
    const of = Object.fromEntries(all.map((i) => [axis === "col" ? colName(i) : String(i + 1), size]));
    void this.edit.apply([
      axis === "col"
        ? { op: "set_col_width", sheet: this.sheet, cols: of }
        : { op: "set_row_height", sheet: this.sheet, rows: of },
    ]);
  }
  async autofit(axis: "col" | "row", all: number[]) {
    if (axis === "row") return this.sizes("row", all, null);
    const px = await this.view().fitCols(all);
    const mdw = this.view().where()?.geo.mdw;
    if (!px.size) return;
    if (this.plain) return this.view().setWidths(new Map([...px].map(([c, w]) => [c, storedColWidth(w, mdw)])));
    const cols = Object.fromEntries([...px].map(([c, w]) => [colName(c), storedColWidth(w, mdw)]));
    void this.edit.apply([{ op: "set_col_width", sheet: this.sheet, cols }]);
  }

  /* ---------- drawing ---------- */

  /** Puts the editor and the marks where their cells are; called as the sheet moves. */
  draw() {
    const v = this.view();
    const w = v.where();
    if (!w || this.off.signal.aborted) return;
    const { z, geo, v: vs } = w;
    const shown = this.sheet;
    const parts: string[] = [];
    const mark = (cls: string, b: { left: number; top: number; width: number; height: number }, css = "", text = "") =>
      parts.push(
        `<div class="${cls}" style="left:${b.left * z}px;top:${b.top * z}px;width:${b.width * z}px;height:${b.height * z}px;${css}">${esc(text)}</div>`,
      );
    const s = this.s;
    if (s) for (const r of refBoxes(geo, vs, this.point.refs(), shown, s.sheet)) mark("ox-ref", r, `--c:${r.color}`);
    for (const x of this.sent)
      if (x.sheet === shown)
        for (const b of geo.boxes(geo.expand({ firstRow: x.row, lastRow: x.row, firstCol: x.col, lastCol: x.col }), vs))
          mark("ox-sent", b, "", x.text.startsWith("=") && !this.plain ? "…" : x.text);
    const from = this.painter ?? this.copied;
    if (from?.sheet === shown) for (const b of geo.boxes(from.from, vs)) mark("ox-ants", b);
    for (const b of fillPreviewBoxes(geo, vs, this.fill?.to)) mark("ox-fillto", b);
    const sel = this.selection();
    if (sel) {
      const b = fillHandleBox(geo, vs, sel, () => !s && !this.painter);
      if (b) mark("ox-fillh", b);
    }
    if (this.size) {
      const { at, px } = this.size;
      const p = at.start + px;
      const text = at.axis === "col" ? `${storedColWidth(px, geo.mdw)}` : `${rowPoints(px)} pt`;
      if (at.axis === "col") mark("ox-sizer col", { left: p, top: 0, width: 0, height: vs.height }, "", text);
      else mark("ox-sizer row", { left: 0, top: p, width: vs.width, height: 0 }, "", text);
    }
    this.layer.innerHTML = parts.join("");
    this.host.classList.toggle("painting", !!this.painter);

    // The field: on the active cell at rest (where an input method shows its list), over the edited one.
    const a = s ?? v.active();
    const box =
      a && (!s || s.sheet === shown)
        ? geo.boxes(geo.expand({ firstRow: a.row, lastRow: a.row, firstCol: a.col, lastCol: a.col }), vs)[0]
        : null;
    this.box.classList.toggle("away", !box);
    if (box) {
      this.box.style.left = `${box.left * z}px`;
      this.box.style.top = `${box.top * z}px`;
      if (s) {
        this.box.style.minWidth = `${box.width * z}px`;
        this.box.style.minHeight = `${box.height * z}px`;
        this.box.style.maxWidth = `${Math.max(box.width, vs.width - box.left - 8) * z}px`;
      }
    }
    if (s)
      this.ink.innerHTML =
        (s.draft.startsWith("=") && !this.plain
          ? colorRuns(s.draft)
              .map((r) => (r.color ? `<span style="color:${esc(r.color)}">${esc(r.text)}</span>` : esc(r.text)))
              .join("")
          : esc(s.draft)) + "\u200b";
    this.drawHint();
  }

  /** The functions that match what's typed, or the arguments of the one the caret is in. */
  private drawHint() {
    const s = this.s;
    const h = this.hint;
    if (!s || !this.hints.formula() || s.loading) return void (h.hidden = true);
    const st = this.hints.state();
    const loc = "en"; // The app speaks English.
    const open = this.hints.open();
    let html = "";
    if (open)
      html = hintItems(this.hints.matches(), loc)
        .map(
          (f, i) =>
            `<div class="mi${i === st.index ? " hl" : ""}" data-i="${i}"><b>${esc(f.name)}</b><small>${esc(f.text)}</small></div>`,
        )
        .join("");
    else {
      const a = argumentHint(true, false, s.draft, st.caret, loc);
      if (a)
        html = `<div class="ox-sig">${a.parts.map((p) => (p.current ? `<b>${esc(p.text)}</b>` : esc(p.text))).join("")}<small>${esc(a.text)}</small></div>`;
    }
    h.hidden = !html;
    if (!html) return;
    h.innerHTML = html;
    h.querySelector(".hl")?.scrollIntoView({ block: "nearest" });
    const o = this.host.getBoundingClientRect();
    const r = (s.field === "bar" ? this.bar : this.box).getBoundingClientRect();
    const left = Math.max(4, Math.min(r.left - o.left, o.width - h.offsetWidth - 4));
    const under = r.bottom - o.top + 4;
    h.style.left = `${left}px`;
    h.style.top = `${under + h.offsetHeight > o.height ? Math.max(4, r.top - o.top - h.offsetHeight - 4) : Math.max(4, under)}px`;
  }

  destroy() {
    this.off.abort();
    this.view().keys = null;
    for (const el of [this.box, this.layer, this.hint]) el.remove();
  }
}
