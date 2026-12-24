// The rest of Excel's furniture around a sheet being edited (design O16): the format bar (font,
// colors, borders, alignment, number formats, sort, insert), the right-click menus of cells, rows
// and columns, and the sheet tabs (add, rename, move, color, hide, delete). Each button is one act
// or a few of amba's ops through the edit session (officeedit.ts); typing in cells is officecells.ts.

import { newSheetName, sheetNameProblem, storedColWidth } from "amba-office-render";
import { icon } from "./icons";
import { colName, type Cells } from "./officecells";
import { ask, DMY, type CellFormat, type Editing, type Tab } from "./officeedit";
import type { Bounds, OfficeView } from "./officeview";
import { invoke } from "./ipc";
import { openMenu, type MenuItem } from "./popover";
import { esc, IS_MAC, toast } from "./util";

const MOD = IS_MAC ? "⌘" : "Ctrl+";
export const FONTS = [
  "Aptos",
  "Arial",
  "Calibri",
  "Cambria",
  "Consolas",
  "Courier New",
  "Georgia",
  "Helvetica",
  "Segoe UI",
  "Tahoma",
  "Times New Roman",
  "Verdana",
];
export const SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36, 48, 72];
/** Office's standard colors, and its tints of them: a row each. */
const COLORS = [
  ["000000", "444444", "7F7F7F", "A6A6A6", "D9D9D9", "F2F2F2", "FFFFFF"],
  ["C00000", "E97132", "FFC000", "196B24", "0F9ED5", "156082", "7030A0"],
  ["FF0000", "FF8C00", "FFFF00", "00B050", "00B0F0", "0070C0", "A02B93"],
  ["F4B6B6", "FBE3D6", "FFF2CC", "C1F0C8", "CAEEFB", "C0E4F5", "E5D0F0"],
];
const NUMBERS: [label: string, code: string][] = [
  ["General", "General"],
  ["Number", "#,##0.00"],
  ["Whole number", "#,##0"],
  ["Dollars", "$#,##0.00"],
  ["Euros", "#,##0.00 [$€-1]"],
  ["Đồng", '#,##0 "₫"'],
  ["Percent", "0%"],
  ["Short date", DMY ? "dd/mm/yyyy" : "mm/dd/yyyy"],
  ["Long date", DMY ? "d mmmm yyyy" : "mmmm d, yyyy"],
  ["Time", "h:mm"],
  ["Scientific", "0.00E+00"],
  ["Text", "@"],
];
const BORDERS: [label: string, preset: string][] = [
  ["All borders", "all"],
  ["Outside borders", "outside"],
  ["Thick outside border", "thick"],
  ["Top border", "top"],
  ["Bottom border", "bottom"],
  ["Left border", "left"],
  ["Right border", "right"],
  ["No border", "none"],
];
const NAME_WRONG = {
  sheet_name_empty: "A sheet needs a name",
  sheet_name_too_long: "A sheet's name is at most 31 characters",
  sheet_name_chars: "A sheet's name can't have : \\ / ? * [ ]",
  sheet_name_apostrophe: "A sheet's name can't begin or end with '",
  sheet_name_reserved: "Excel keeps the name “History” for itself",
  sheet_name_taken: "Another sheet has this name",
};

export const b = (a: string, face: string, title: string, extra = "") =>
  `<button type="button" class="ib" data-f="${a}" title="${esc(title)}" aria-label="${esc(title.replace(/ \(.*\)$/, ""))}"${extra}>${face}</button>`;
export const drop = ' aria-haspopup="menu"';
export const SEP = '<span class="ox-sep"></span>';

/** The tool row's markup, a group at a time (design X6): the chrome's Home | Insert | Data choose which
 *  shows. Filter and Freeze are the chrome's own buttons (`data-a`). */
export const formatBar = () => `<div class="ox-fmt" data-bar data-g="home" role="toolbar" aria-label="Tools" hidden>
  <div data-group="home">${b("painter", icon("painter"), "Copy this format to other cells", ' aria-pressed="false"')}${SEP}
  <button type="button" class="ox-pick" data-f="font" title="Font" style="width:100px"${drop}><span>Calibri</span>${icon("chevDown")}</button>
  <button type="button" class="ox-pick" data-f="size" title="Font size" style="width:46px"${drop}><span>11</span>${icon("chevDown")}</button>
  ${b("bold", "<b>B</b>", `Bold (${MOD}B)`)}${b("italic", "<i>I</i>", `Italic (${MOD}I)`)}${b("underline", "<u>U</u>", `Underline (${MOD}U)`)}${b("strike", "<s>S</s>", "Strikethrough")}
  ${b("color", '<span class="ox-ink">A</span>', "Text color", drop)}${b("fill", `<span class="ox-ink">${icon("bucketFill")}</span>`, "Fill color", drop)}${b("borders", icon("borders"), "Borders", drop)}${SEP}
  ${b("align", icon("alignLeft"), "Alignment", drop)}${b("wrap", icon("wrapText"), "Wrap text")}${b("merge", icon("merge"), "Merge and center")}${SEP}
  <button type="button" class="ox-pick" data-f="number" title="Number format" style="width:104px"${drop}><span>General</span>${icon("chevDown")}</button>
  ${b("percent", "%", "Percent")}${b("thousands", ",", "Thousands separator")}${b("more", "<small>.0<br>.00</small>", "More decimals")}${b("fewer", "<small>.00<br>.0</small>", "Fewer decimals")}</div>
  <div data-group="insert" hidden>
  <button type="button" class="ox-pick" data-f="rows" title="Insert or delete rows"${drop}><span>Rows</span>${icon("chevDown")}</button>
  <button type="button" class="ox-pick" data-f="cols" title="Insert or delete columns"${drop}><span>Columns</span>${icon("chevDown")}</button>
  <button type="button" class="ox-pick" data-f="sheet" title="New sheet"><span>New sheet</span></button></div>
  <div data-group="data" hidden>
  <button type="button" class="ox-pick" data-f="sort-az" title="Sort smallest to largest">${icon("sortAz")}<span>Sort A to Z</span></button>
  <button type="button" class="ox-pick" data-f="sort-za" title="Sort largest to smallest">${icon("sortZa")}<span>Sort Z to A</span></button>${SEP}
  <button type="button" class="ox-pick" data-a="filter" title="${IS_MAC ? "Filter (⇧⌘L)" : "Filter (Ctrl+Shift+L)"}" aria-pressed="false">${icon("filter")}<span>Filter</span></button>
  <button type="button" class="ox-pick" data-a="freeze" title="Freeze rows and columns"${drop}>${icon("freeze")}<span>Freeze</span>${icon("chevDown")}</button></div>
</div>`;

/** A text file's row (ADR-091): only what the file can keep, so nothing to choose between. */
export const csvBar = () => `<div class="ox-fmt open" data-bar role="toolbar" aria-label="Tools" hidden>
  <div data-group="data">
  <button type="button" class="ox-pick" data-f="rows" title="Insert or delete rows"${drop}><span>Rows</span>${icon("chevDown")}</button>
  <button type="button" class="ox-pick" data-f="cols" title="Insert or delete columns"${drop}><span>Columns</span>${icon("chevDown")}</button>${SEP}
  <button type="button" class="ox-pick" data-f="sort-az" title="Sort smallest to largest">${icon("sortAz")}<span>Sort A to Z</span></button>
  <button type="button" class="ox-pick" data-f="sort-za" title="Sort largest to smallest">${icon("sortZa")}<span>Sort Z to A</span></button>${SEP}
  <button type="button" class="ox-pick" data-a="freeze" title="Freeze rows and columns, in this window only"${drop}>${icon("freeze")}<span>Freeze</span>${icon("chevDown")}</button></div>
</div>`;

/** Office's colors under a button of the format bar; `none`: the row that takes the color away. */
export function openPalette(
  host: HTMLElement,
  at: HTMLElement,
  none: string,
  pick: (hex: string | null) => void,
  closed: () => void,
) {
  host.querySelector(".ox-pal")?.remove();
  const p = document.createElement("div");
  p.className = "ox-pal";
  p.innerHTML = `<button type="button" class="ox-pal-none" data-c="">${none}</button>${COLORS.map((row) => `<div>${row.map((c) => `<button type="button" data-c="${c}" style="background:#${c}" title="#${c}" aria-label="#${c}"></button>`).join("")}</div>`).join("")}<label>More colors<input type="color" /></label>`;
  const gone = new AbortController();
  const signal = gone.signal;
  const close = () => {
    p.remove();
    gone.abort();
    closed();
  };
  p.addEventListener("click", (ev) => {
    ev.stopPropagation();
    const c = (ev.target as Element).closest<HTMLElement>("[data-c]")?.dataset.c;
    if (c === undefined) return;
    close();
    pick(c || null);
  });
  p.querySelector("input")!.addEventListener("change", (ev) => {
    const v = (ev.target as HTMLInputElement).value;
    close();
    pick(v.slice(1).toUpperCase());
  });
  document.addEventListener("mousedown", (ev) => !p.contains(ev.target as Node) && close(), { signal, capture: true });
  document.addEventListener(
    "keydown",
    (ev) => ev.key === "Escape" && (ev.preventDefault(), ev.stopPropagation(), close()),
    { signal, capture: true },
  );
  host.append(p);
  const r = at.getBoundingClientRect();
  const o = host.getBoundingClientRect();
  p.style.left = `${Math.max(4, Math.min(r.left - o.left, o.width - p.offsetWidth - 4))}px`;
  p.style.top = `${Math.min(r.bottom - o.top + 4, o.height - p.offsetHeight - 4)}px`;
}

export class SheetTools {
  private f: CellFormat | null = null;
  private off = new AbortController();

  constructor(
    private el: HTMLElement,
    private view: () => OfficeView,
    private edit: Editing,
    private cells: Cells,
    /** The workbook's sheets, hidden ones too. */
    private tabs: () => Tab[],
    /** A .csv or .tsv: one sheet, no looks, nothing hidden. */
    private plain = false,
  ) {
    const signal = this.off.signal;
    const bar = this.bar;
    bar.hidden = false;
    // The cells keep the focus: ↵ and the arrows go on after a click here.
    bar.addEventListener("mousedown", (ev) => ev.preventDefault(), { signal });
    bar.addEventListener(
      "click",
      (ev) => {
        const x = (ev.target as Element).closest<HTMLElement>("[data-f]");
        if (!x) return;
        ev.stopPropagation();
        void this.cells.commit().then(() => this.press(x.dataset.f!, x));
      },
      { signal },
    );
    // More buttons than room: the wheel moves along them.
    bar.addEventListener("wheel", (ev) => ((bar.scrollLeft += ev.deltaY + ev.deltaX), ev.preventDefault()), { signal });
    if (!plain) this.wireTabs(signal);
  }

  private get bar() {
    return this.el.querySelector<HTMLElement>(".ox-fmt")!;
  }
  private get sheet() {
    const v = this.view();
    return v.names[v.sheetIndex()];
  }
  private get area(): Bounds | null {
    return this.view().state().bounds;
  }

  /** The active cell's look, on the buttons. */
  show(f: CellFormat | null) {
    this.f = f;
    if (this.plain) return;
    const at = (n: string) => this.bar.querySelector<HTMLElement>(`[data-f="${n}"]`)!;
    const text = (n: string, t: string) => (at(n).querySelector("span")!.textContent = t);
    const on = (n: string, v: boolean) => (
      at(n).classList.toggle("on", v),
      at(n).setAttribute("aria-pressed", String(v))
    );
    text("font", f?.fontName ?? "");
    text("size", f ? String(f.fontSize) : "");
    for (const n of ["bold", "italic", "underline", "strike", "wrap"] as const) on(n, !!f?.[n]);
    on("merge", !!f?.merged);
    on("painter", this.cells.painting);
    const hex = (c: string | null | undefined) => (c && /^#?[0-9a-f]{6}$/i.test(c) ? `#${c.replace("#", "")}` : "");
    at("color").style.setProperty("--ink", hex(f?.fontColor) || "currentColor");
    at("fill").style.setProperty("--ink", hex(f?.fill) || "transparent");
    at("align").innerHTML = icon(
      f?.hAlign === "center" ? "alignCenter" : f?.hAlign === "right" ? "alignRight" : "alignLeft",
    );
    const code = f?.numFormat ?? "General";
    const known = NUMBERS.find(([, c]) => c.toLowerCase() === code.toLowerCase())?.[0];
    text("number", known ?? (f ? f.numberKind[0].toUpperCase() + f.numberKind.slice(1) : ""));
  }

  private press(a: string, at: HTMLElement) {
    const area = this.area;
    const c = this.view().active();
    if (!area || !c) return toast("Select a cell first", true);
    const sheet = this.sheet;
    const f = this.f;
    const style = (s: Record<string, unknown>) => void this.cells.style(s);
    const number = (o: { code?: string; step?: string }) =>
      void this.edit.act({ do: "number", sheet, area, ...c, ...o });
    switch (a) {
      case "painter":
        this.cells.paintFrom();
        return this.show(f);
      case "font": {
        const all = f && !FONTS.includes(f.fontName) ? [f.fontName, ...FONTS] : FONTS;
        return openMenu(
          at,
          all.map((n) => ({ label: n, checked: n === f?.fontName, run: () => style({ font: n }) })),
          { search: "Find a font" },
        );
      }
      case "size":
        return openMenu(
          at,
          SIZES.map((n) => ({ label: String(n), checked: n === f?.fontSize, run: () => style({ size: n }) })),
        );
      case "bold":
      case "italic":
      case "underline":
      case "strike":
      case "wrap":
        return style({ [a]: !f?.[a] });
      case "color":
        return this.colors(at, "Automatic", (x) => style({ font_color: x ?? "auto" }));
      case "fill":
        return this.colors(at, "No fill", (x) => style({ fill: x ?? "none" }));
      case "borders":
        return openMenu(
          at,
          BORDERS.map(([label, preset]) => ({
            label,
            run: () => void this.edit.act({ do: "border", sheet, area, preset }),
          })),
        );
      case "align": {
        const h = (label: string, v: string, ico?: string): MenuItem => ({
          label,
          icon: ico,
          checked: f?.hAlign === v,
          run: () => style({ align: v }),
        });
        const v = (label: string, x: string): MenuItem => ({
          label,
          checked: f?.vAlign === x,
          run: () => style({ valign: x }),
        });
        return openMenu(at, [
          h("Left", "left", "alignLeft"),
          h("Center", "center", "alignCenter"),
          h("Right", "right", "alignRight"),
          h("As the value is", "general"),
          { sep: true },
          v("Top", "top"),
          v("Middle", "center"),
          v("Bottom", "bottom"),
        ]);
      }
      case "merge":
        return void (f?.merged ? this.edit.act({ do: "unmerge", sheet, area }) : this.mergeCells(sheet, area));
      case "number":
        return openMenu(
          at,
          NUMBERS.map(([label, code]) => ({
            label,
            checked: code.toLowerCase() === f?.numFormat.toLowerCase(),
            run: () => number({ code }),
          })),
        );
      case "percent":
        return number({ code: "0%" });
      case "thousands":
      case "more":
      case "fewer":
        return number({ step: a });
      case "sort-az":
      case "sort-za":
        return void this.sort(a === "sort-za");
      case "rows":
        return openMenu(at, this.rowItems(area));
      case "cols":
        return openMenu(at, this.colItems(area));
      case "sheet":
        return void this.addSheet();
    }
  }

  /* ---------- colors ---------- */

  private colors(at: HTMLElement, none: string, pick: (hex: string | null) => void) {
    openPalette(this.el, at, none, pick, () => this.cells.focus());
  }

  /* ---------- sort, rows and columns ---------- */

  sortItems(): MenuItem[] {
    return [
      { label: "Sort smallest to largest (A → Z)", icon: "sortAz", run: () => void this.sort(false) },
      { label: "Sort largest to smallest (Z → A)", icon: "sortZa", run: () => void this.sort(true) },
    ];
  }
  private async sort(descending: boolean) {
    const sel = this.area;
    const at = this.view().active();
    if (!sel || !at) return;
    const sheet = this.sheet;
    try {
      // One cell stands for the block around it, whose first row may be a header.
      const [area, header] = await invoke<[Bounds, boolean]>("office_edit_block", {
        id: this.view().doc.id,
        sheet,
        area: sel,
      });
      await this.edit.act({ do: "sort", sheet, area, col: at.col, descending, header });
    } catch (e) {
      toast(String(e).replace(/^Error: /, ""), true);
    }
  }

  /** ⇧⌘+ ⌘− Ctrl+0: whole rows or columns at once; some cells ask which of the two, as Excel does. */
  line(what: "insert" | "delete" | "hide") {
    const a = this.area;
    const geo = this.view().where()?.geo;
    if (!a || !geo) return;
    if (this.plain && what === "hide") return;
    const rows = this.rowItems(a);
    const cols = this.colItems(a);
    const at = { insert: 0, delete: 2, hide: 5 }[what];
    const run = (m: MenuItem) => "run" in m && void m.run();
    if (what === "hide" || (a.firstRow === 0 && a.lastRow >= geo.rows.count - 1)) return run(cols[at]);
    if (a.firstCol === 0 && a.lastCol >= geo.cols.count - 1) return run(rows[at]);
    openMenu(this.el.querySelector<HTMLElement>(".ox-namebox")!, [rows[at], cols[at]]);
  }

  private rowItems(a: Bounds): MenuItem[] {
    const sheet = this.sheet;
    const n = a.lastRow - a.firstRow + 1;
    const what = n > 1 ? `${n.toLocaleString()} rows` : "row";
    const all = Array.from({ length: Math.min(n, 20_000) }, (_, i) => a.firstRow + i);
    const go = (op: object) => void this.edit.apply([{ sheet, ...op }]);
    const geo = this.view().where()?.geo;
    const hidden = this.hidden("rows", a.firstRow, a.lastRow);
    const items: MenuItem[] = [
      { label: `Insert ${what} above`, run: () => go({ op: "insert_rows", before: a.firstRow + 1, count: n }) },
      { label: `Insert ${what} below`, run: () => go({ op: "insert_rows", before: a.lastRow + 2, count: n }) },
      {
        label: `Delete ${what}`,
        icon: "trash",
        run: () => go({ op: "delete_rows", from: a.firstRow + 1, count: n, allow_ref_errors: true }),
      },
      { sep: true },
      { label: "Fit the height to the text", run: () => this.cells.sizes("row", all, null) },
      { label: n > 1 ? "Hide rows" : "Hide row", icon: "eyeOff", run: () => this.cells.sizes("row", all, 0) },
      ...(hidden
        ? [
            {
              label: "Unhide rows",
              icon: "eye",
              run: () =>
                this.cells.sizes(
                  "row",
                  all.filter((r) => geo?.rows.hidden(r)),
                  null,
                ),
            },
          ]
        : []),
    ];
    return this.plain ? items.slice(0, 3) : items;
  }

  private colItems(a: Bounds): MenuItem[] {
    const sheet = this.sheet;
    const n = a.lastCol - a.firstCol + 1;
    const what = n > 1 ? `${n.toLocaleString()} columns` : "column";
    const all = Array.from({ length: n }, (_, i) => a.firstCol + i);
    const go = (op: object) => {
      // Widths chosen here belong to the columns as they were.
      if (this.plain) this.view().setWidths(null);
      void this.edit.apply([{ sheet, ...op }]);
    };
    const geo = this.view().where()?.geo;
    const usual = geo ? storedColWidth(geo.cols.defaultSize, geo.mdw) : 8.43;
    const items: MenuItem[] = [
      { label: `Insert ${what} left`, run: () => go({ op: "insert_cols", before: colName(a.firstCol), count: n }) },
      { label: `Insert ${what} right`, run: () => go({ op: "insert_cols", before: colName(a.lastCol + 1), count: n }) },
      {
        label: `Delete ${what}`,
        icon: "trash",
        run: () => go({ op: "delete_cols", from: colName(a.firstCol), count: n, allow_ref_errors: true }),
      },
      { sep: true },
      { label: "Fit the width to the text", run: () => void this.cells.autofit("col", all) },
      { label: n > 1 ? "Hide columns" : "Hide column", icon: "eyeOff", run: () => this.cells.sizes("col", all, 0) },
      ...(this.hidden("cols", a.firstCol, a.lastCol)
        ? [
            {
              label: "Unhide columns",
              icon: "eye",
              run: () =>
                this.cells.sizes(
                  "col",
                  all.filter((c) => geo?.cols.hidden(c)),
                  usual,
                ),
            },
          ]
        : []),
    ];
    return this.plain ? items.slice(0, 5) : items;
  }
  private hidden(axis: "rows" | "cols", from: number, to: number) {
    const x = this.view().where()?.geo[axis];
    for (let i = from; x && i <= Math.min(to, from + 20_000); i++) if (x.hidden(i)) return true;
    return false;
  }

  /** What a right-click on the grid adds: `area` "row" / "col" on a header, else the cells'. */
  menu(where: "row" | "col" | "cell"): MenuItem[] {
    const a = this.area;
    if (!a) return [];
    const clip: MenuItem[] = [
      { label: "Cut", icon: "cut", badge: `${MOD}X`, run: () => void this.cells.copy(true) },
      { label: "Copy", icon: "copy", badge: `${MOD}C`, run: () => void this.cells.copy() },
      { label: "Paste", icon: "paste", badge: `${MOD}V`, run: () => void this.cells.pasteFrom("all") },
    ];
    if (where !== "cell") return [...clip, { sep: true }, ...(where === "row" ? this.rowItems(a) : this.colItems(a))];
    const [above, , delRow] = this.rowItems(a);
    const [left, , delCol] = this.colItems(a);
    if (this.plain)
      return [
        ...clip,
        { sep: true },
        above,
        left,
        delRow,
        delCol,
        { sep: true },
        { label: "Clear contents", badge: IS_MAC ? "⌫" : "Del", run: () => this.cells.clear("values") },
        { sep: true },
        ...this.sortItems(),
      ];
    return [
      ...clip,
      {
        label: "Paste values only",
        badge: IS_MAC ? "⇧⌘V" : "Ctrl+Shift+V",
        run: () => void this.cells.pasteFrom("values"),
      },
      { label: "Paste format only", run: () => void this.cells.pasteFrom("formats") },
      { sep: true },
      above,
      left,
      delRow,
      delCol,
      { sep: true },
      { label: "Clear contents", badge: IS_MAC ? "⌫" : "Del", run: () => this.cells.clear("values") },
      { label: "Clear format", run: () => this.cells.clear("formats") },
      { sep: true },
      ...this.sortItems(),
    ];
  }

  /* ---------- sheet tabs ---------- */

  private wireTabs(signal: AbortSignal) {
    const host = this.el.querySelector<HTMLElement>(".ox-tabs")!;
    const tabOf = (ev: Event) => (ev.target as Element).closest<HTMLElement>(".ox-tab[data-i]");
    host.addEventListener(
      "contextmenu",
      (ev) => {
        const t = tabOf(ev);
        if (!t) return;
        ev.preventDefault();
        ev.stopPropagation();
        openMenu(t, this.tabItems(this.view().names[Number(t.dataset.i)]));
      },
      { signal },
    );
    host.addEventListener(
      "dblclick",
      (ev) => tabOf(ev) && this.rename(this.view().names[Number(tabOf(ev)!.dataset.i)]),
      {
        signal,
      },
    );
    // Dragging a tab moves its sheet.
    let from: { name: string; x: number; on: boolean; before: HTMLElement | null } | null = null;
    host.addEventListener(
      "pointerdown",
      (ev) => {
        const t = tabOf(ev);
        if (t && ev.button === 0 && !t.querySelector("input"))
          from = { name: this.view().names[Number(t.dataset.i)], x: ev.clientX, on: false, before: null };
      },
      { signal },
    );
    const marks = () =>
      host
        .querySelectorAll(".drop-before, .drop-after")
        .forEach((t) => t.classList.remove("drop-before", "drop-after"));
    window.addEventListener(
      "pointermove",
      (ev) => {
        if (!from || (!from.on && Math.abs(ev.clientX - from.x) < 6)) return;
        from.on = true;
        marks();
        const all = [...host.querySelectorAll<HTMLElement>(".ox-tab[data-i]")];
        from.before = all.find((t) => ev.clientX < t.getBoundingClientRect().left + t.offsetWidth / 2) ?? null;
        if (from.before) from.before.classList.add("drop-before");
        else all.at(-1)?.classList.add("drop-after");
      },
      { signal },
    );
    window.addEventListener(
      "pointerup",
      () => {
        const f = from;
        from = null;
        marks();
        if (!f?.on) return;
        const names = this.view().names;
        const now = names.indexOf(f.name);
        const before = f.before ? Number(f.before.dataset.i) : names.length;
        const to = before > now ? before - 1 : before;
        if (now >= 0 && to !== now) this.op([{ op: "move_sheet", name: f.name, to }]);
      },
      { signal },
    );
  }

  private op(ops: object[], show?: string) {
    return this.cells.commit().then(() => this.edit.apply(ops, show));
  }
  private hiddenNames() {
    return this.tabs()
      .filter((t) => t.hidden)
      .map((t) => t.name);
  }

  addSheet() {
    const names = this.view().names;
    const name = newSheetName(names);
    const now = this.view().sheetIndex();
    // Beside the one shown, as Excel does.
    const ops: object[] = [{ op: "add_sheet", name }];
    if (now + 1 < names.length) ops.push({ op: "move_sheet", name, to: now + 1 });
    void this.op(ops, name);
  }

  private tabItems(name: string): MenuItem[] {
    const names = this.view().names;
    const shown = names.filter((n) => !this.hiddenNames().includes(n));
    const i = shown.indexOf(name);
    const move = (d: number): MenuItem => ({
      label: d < 0 ? "Move left" : "Move right",
      icon: d < 0 ? "arrowLeft" : "arrowRight",
      disabled: !shown[i + d],
      run: () => void this.op([{ op: "move_sheet", name, to: names.indexOf(shown[i + d]) }]),
    });
    const hidden = this.hiddenNames();
    const el = () => this.el.querySelector<HTMLElement>(`.ox-tab[data-i="${names.indexOf(name)}"]`)!;
    const copyName = () => {
      for (let n = 2; ; n++) {
        const c = `${name.slice(0, 31 - ` (${n})`.length)} (${n})`;
        if (!names.some((x) => x.toLowerCase() === c.toLowerCase())) return c;
      }
    };
    return [
      { label: "New sheet", icon: "plus", run: () => this.addSheet() },
      { label: "Rename", icon: "pencil", run: () => this.rename(name) },
      {
        label: "Duplicate",
        icon: "copy",
        run: () => {
          const c = copyName();
          const ops: object[] = [{ op: "copy_sheet", from: name, name: c }];
          if (names.indexOf(name) + 1 < names.length)
            ops.push({ op: "move_sheet", name: c, to: names.indexOf(name) + 1 });
          void this.op(ops, c);
        },
      },
      { sep: true },
      move(-1),
      move(1),
      {
        label: "Tab color…",
        run: () => this.colors(el(), "No color", (color) => void this.op([{ op: "set_tab_color", name, color }])),
      },
      { sep: true },
      {
        label: "Hide",
        icon: "eyeOff",
        disabled: shown.length < 2,
        run: () => void this.op([{ op: "set_sheet_hidden", name, hidden: true }]),
      },
      ...(hidden.length
        ? [
            {
              label: "Unhide…",
              icon: "eye",
              run: () =>
                openMenu(
                  el(),
                  hidden.map((n) => ({
                    label: n,
                    run: () => void this.op([{ op: "set_sheet_hidden", name: n, hidden: false }], n),
                  })),
                ),
            },
          ]
        : []),
      { label: "Delete…", icon: "trash", disabled: shown.length < 2, run: () => void this.remove(name) },
    ];
  }

  /** A merged cell holds one value: asked first when the selection has more. */
  private async mergeCells(sheet: string, area: Bounds) {
    if (((await this.view().stats(area)).count ?? 0) > 1) {
      const r = await ask(
        "merge",
        "Merge these cells?",
        `<p class="ox-note">Only the first value is kept, the others are cleared. Undo brings them back.</p>`,
        [
          ["cancel", "Cancel"],
          ["ok", "Merge", true],
        ],
      );
      if (r.value !== "ok") return;
    }
    await this.edit.act({ do: "merge", sheet, area, center: true });
  }

  private async remove(name: string) {
    const r = await ask(
      "trash",
      `Delete the sheet “${esc(name)}”?`,
      `<p class="ox-note">Formulas elsewhere that use it will show #REF!. Undo brings it back until you close the file.</p>`,
      [
        ["cancel", "Cancel"],
        ["ok", "Delete", true],
      ],
    );
    if (r.value === "ok") void this.op([{ op: "delete_sheet", name, allow_ref_errors: true }]);
  }

  /** The tab turned into a field. */
  private rename(name: string) {
    const names = this.view().names;
    const t = this.el.querySelector<HTMLElement>(`.ox-tab[data-i="${names.indexOf(name)}"]`);
    if (!t || t.querySelector("input")) return;
    void this.cells.commit();
    const w = t.offsetWidth;
    t.innerHTML = `<input type="text" value="${esc(name)}" maxlength="31" spellcheck="false" aria-label="Sheet name" style="width:${Math.max(70, w)}px" />`;
    const f = t.querySelector("input")!;
    f.focus();
    f.select();
    let open = true;
    const done = (save: boolean) => {
      if (!open) return;
      const to = f.value.trim();
      const wrong =
        save && to !== name
          ? sheetNameProblem(
              to,
              names.filter((n) => n !== name),
            )
          : null;
      if (wrong) return (toast(NAME_WRONG[wrong], true), f.focus());
      open = false;
      t.textContent = name;
      this.cells.focus();
      if (save && to !== name) void this.op([{ op: "rename_sheet", from: name, to }], to);
    };
    f.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if (ev.isComposing) return;
      if (ev.key === "Enter") (ev.preventDefault(), done(true));
      else if (ev.key === "Escape") (ev.preventDefault(), done(false));
    });
    f.addEventListener("blur", () => {
      // A name that can't be used isn't worth holding the user here for.
      const ok = !sheetNameProblem(
        f.value.trim(),
        names.filter((n) => n !== name),
      );
      done(ok);
    });
  }

  destroy() {
    this.off.abort();
    this.el.querySelector(".ox-pal")?.remove();
  }
}
