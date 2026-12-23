// The filter drawn over a sheet (design O13): a ▾ on each header cell and, under it, Excel's list:
// search, the values with their counts, a rule for numbers, words or dates, Clear and Apply. What a
// filter does to the rows is officefilter.ts and officeview.ts.

import { dateToSerial, serialToDate } from "amba-office-render";
import { icon } from "./icons";
import type { Column, Cond, Op, Rule, SheetFilter, Value } from "./officefilter";
import type { OfficeView } from "./officeview";
import { esc, toast } from "./util";

/** Values listed at once; a search narrows a longer list. */
const LISTED = 500;

type Mode = Op | "" | "top" | "above" | "below";
const TEXT: [Mode, string][] = [
  ["", "Any text"],
  ["contains", "Contains"],
  ["ncontains", "Does not contain"],
  ["eq", "Is exactly"],
  ["ne", "Is not"],
  ["begins", "Begins with"],
  ["ends", "Ends with"],
];
const NUMBER: [Mode, string][] = [
  ["", "Any number"],
  ["eq", "Equals"],
  ["ne", "Does not equal"],
  ["gt", "Greater than"],
  ["gte", "Greater than or equal to"],
  ["lt", "Less than"],
  ["lte", "Less than or equal to"],
  ["top", "Top or bottom…"],
  ["above", "Above average"],
  ["below", "Below average"],
];
const DATES: [Mode, string][] = [
  ["", "Any date"],
  ["eq", "On"],
  ["ne", "Not on"],
  ["gt", "After"],
  ["gte", "On or after"],
  ["lt", "Before"],
  ["lte", "On or before"],
];

export class FilterLayer {
  /** The ▾ buttons, over the grid. */
  readonly el = document.createElement("div");
  private pop: HTMLElement | null = null;
  private off = new AbortController();
  private frame = 0;
  private openFor: { f: SheetFilter; col: number } | null = null;

  constructor(
    host: HTMLElement,
    private view: () => OfficeView,
  ) {
    this.el.className = "ox-fbtns";
    host.append(this.el);
    this.host = host;
    const signal = this.off.signal;
    this.el.addEventListener("mousedown", (ev) => ev.preventDefault(), { signal });
    this.el.addEventListener(
      "click",
      (ev) => {
        const b = (ev.target as Element).closest<HTMLElement>("button");
        if (!b) return;
        ev.stopPropagation();
        const f = this.view().filters()[Number(b.dataset.f)];
        const col = Number(b.dataset.c);
        if (this.openFor?.f === f && this.openFor.col === col) return this.close();
        void this.open(f, col, b.getBoundingClientRect());
      },
      { signal },
    );
    document.addEventListener(
      "mousedown",
      (ev) => {
        const t = ev.target as Element;
        if (this.pop && !this.pop.contains(t) && !this.el.contains(t)) this.close();
      },
      { signal, capture: true },
    );
    window.addEventListener("resize", () => this.close(), { signal });
  }
  private host: HTMLElement;

  /** Puts the buttons where the header cells are now (after a scroll, a zoom, a filter). */
  draw() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      const boxes = this.view().filterBoxes();
      this.el.innerHTML = boxes
        .map((b) => {
          const s = Math.max(9, Math.min(b.height - 2, 18));
          const on = b.on ? " on" : "";
          return `<button type="button" class="ox-fbtn${on}" data-f="${b.f}" data-c="${b.col}" tabindex="-1"
            aria-label="Filter this column" title="${b.on ? "Filtered: change the filter" : "Filter this column"}"
            style="left:${b.left + b.width - s - 1}px;top:${b.top + b.height - s - 1}px;width:${s}px;height:${s}px">${icon(b.on ? "filter" : "chevDown")}</button>`;
        })
        .join("");
    });
  }

  /** The list of the filter column under the selected header cell (⌥↓); false when there's none. */
  openAt(row: number, col: number) {
    const v = this.view();
    const i = v
      .filters()
      .findIndex((f) => f.range.firstRow === row && f.range.firstCol <= col && f.range.lastCol >= col);
    const b = this.el.querySelector(`[data-f="${i}"][data-c="${col}"]`);
    if (i < 0 || !b) return false;
    void this.open(v.filters()[i], col, b.getBoundingClientRect());
    return true;
  }

  close() {
    this.pop?.remove();
    this.pop = null;
    this.openFor = null;
  }
  get shown() {
    return !!this.pop;
  }

  destroy() {
    this.close();
    cancelAnimationFrame(this.frame);
    this.off.abort();
    this.el.remove();
  }

  private place(p: HTMLElement, at: DOMRect) {
    const h = this.host.getBoundingClientRect();
    p.style.left = `${Math.max(6, Math.min(at.right - 270, h.right - 276) - h.left)}px`;
    p.style.top = `${Math.max(6, Math.min(at.bottom + 4, Math.max(h.top + 6, h.bottom - p.offsetHeight - 6)) - h.top)}px`;
  }

  private async open(f: SheetFilter, col: number, at: DOMRect) {
    this.close();
    const v = this.view();
    const p = document.createElement("div");
    p.className = "ox-fpop";
    p.setAttribute("role", "dialog");
    p.setAttribute("aria-label", "Filter");
    p.innerHTML = `<div class="ox-fwait">Reading the column…</div>`;
    this.host.append(p);
    this.pop = p;
    this.openFor = { f, col };
    this.place(p, at);
    // Its keys stay in it: Space would close the preview, arrows would step to the next file.
    p.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if (ev.key === "Escape") (ev.preventDefault(), this.close(), v.focus());
    });
    let data;
    try {
      data = await v.filterColumn(f, col);
    } catch (e) {
      if (this.pop === p) this.close();
      return toast(`This column can't be read: ${String(e)}`, true);
    }
    if (this.pop !== p) return;
    this.fill(p, f, col, data);
    this.place(p, at);
    p.querySelector<HTMLInputElement>(".ox-fq input")?.focus();
  }

  private fill(
    p: HTMLElement,
    f: SheetFilter,
    col: number,
    data: { column: Column; values: Value[]; blanks: number; name: string },
  ) {
    const v = this.view();
    const { column, values, blanks, name } = data;
    const rule = f.rules.get(col);
    const kind = column.kind;
    const key = (t: string) => t.toLowerCase();
    // Ticked values, "" for the blanks. A search ticks what it finds; its ticks are its own.
    const all = () => new Set([...values.map((x) => key(x.text)), ...(blanks ? [""] : [])]);
    let ticks = all();
    if (rule?.kind === "values") ticks = new Set([...ticks].filter((t) => (t ? rule.keep.has(t) : rule.blanks)));
    let found: Set<string> | null = null;

    const modes = kind === "text" ? TEXT : kind === "date" ? DATES : NUMBER;
    const options = (some: [Mode, string][], now: Mode) =>
      some.map(([m, t]) => `<option value="${m}"${m === now ? " selected" : ""}>${t}</option>`).join("");
    const type = kind === "date" ? "date" : "text";
    const mode: Mode =
      rule?.kind === "top"
        ? "top"
        : rule?.kind === "average"
          ? rule.above
            ? "above"
            : "below"
          : rule?.kind === "when"
            ? rule.conds[0].op
            : "";
    const second: Mode = rule?.kind === "when" ? (rule.conds[1]?.op ?? "") : "";
    const shownVal = (c?: Cond) =>
      c ? (typeof c.val === "number" ? (kind === "date" ? serialToDate(c.val) : String(c.val)) : c.val) : "";
    const conds = rule?.kind === "when" ? rule.conds : [];
    const top = rule?.kind === "top" ? rule : { top: true, n: 10, percent: false };
    const field = (cls: string, val: string) =>
      `<input class="${cls}" type="${type}" ${kind === "number" ? 'inputmode="decimal"' : ""} value="${esc(val)}" aria-label="Value" spellcheck="false" autocomplete="off" />`;
    p.innerHTML = `<div class="ox-fname">${esc(name)}</div>
      <label class="ox-fq">${icon("search")}<input type="search" placeholder="Search values" aria-label="Search values" spellcheck="false" autocomplete="off" /></label>
      ${rule?.kind === "other" ? `<div class="ox-fmore">Filtered in Excel by color or a date period</div>` : ""}<div class="ox-fvals"></div>
      <div class="ox-frule">
        <select class="ox-fm1" aria-label="Rule">${options(modes, mode)}</select>${field("ox-fv1", shownVal(conds[0]))}
        <span class="ox-ftop"><select class="ox-ft1" aria-label="Top or bottom"><option value="1">Top</option><option value="0"${top.top ? "" : " selected"}>Bottom</option></select>
          <input class="ox-ft2" type="number" min="1" max="500" value="${top.n}" aria-label="How many" />
          <select class="ox-ft3" aria-label="Items or percent"><option value="0">items</option><option value="1"${top.percent ? " selected" : ""}>percent</option></select></span>
        <div class="ox-fand"><select class="ox-fj" aria-label="And / or"><option value="1">and</option><option value="0"${rule?.kind === "when" && !rule.and ? " selected" : ""}>or</option></select>
          <select class="ox-fm2" aria-label="Second rule">${options(
            modes
              .filter(([m]) => m !== "top" && m !== "above" && m !== "below")
              .map(([m, t]): [Mode, string] => [m, m ? t : "…"]),
            second,
          )}</select>${field("ox-fv2", shownVal(conds[1]))}</div>
      </div>
      <div class="ox-fbtm"><button type="button" class="ox-fclear"${rule ? "" : " disabled"}>Clear</button><button type="button" class="primary ox-fapply">Apply</button></div>`;
    const q = <T extends HTMLElement>(s: string) => p.querySelector<T>(s)!;
    const box = q(".ox-fvals");
    const search = q<HTMLInputElement>(".ox-fq input");
    const m1 = q<HTMLSelectElement>(".ox-fm1");
    const m2 = q<HTMLSelectElement>(".ox-fm2");

    const now = () => found ?? ticks;
    const matching = () => {
      const s = search.value.trim().toLowerCase();
      return s ? values.filter((x) => key(x.text).includes(s)) : values;
    };
    const list = () => {
      const some = matching();
      const set = now();
      const searching = !!search.value.trim();
      const keys = [...some.map((x) => key(x.text)), ...(blanks && !searching ? [""] : [])];
      const on = keys.filter((k) => set.has(k)).length;
      const row = (k: string, label: string, n: number, ticked: boolean, cls = "") =>
        `<label class="ox-fval${cls}" title="${esc(label)}"><input type="checkbox" data-k="${esc(k)}"${ticked ? " checked" : ""} /><span>${esc(label)}</span><small>${n.toLocaleString()}</small></label>`;
      const total = some.reduce((a, x) => a + x.count, 0) + (searching ? 0 : blanks);
      box.innerHTML = keys.length
        ? row("\u0000all", searching ? "(Everything found)" : "(Select all)", total, on === keys.length, " all") +
          some
            .slice(0, LISTED)
            .map((x) => row(key(x.text), x.text, x.count, set.has(key(x.text))))
            .join("") +
          (blanks && !searching ? row("", "(Blanks)", blanks, set.has("")) : "") +
          (some.length > LISTED
            ? `<div class="ox-fmore">${LISTED} of ${some.length.toLocaleString()} values: search for the others</div>`
            : "")
        : `<div class="ox-fmore">No values found</div>`;
      const a = box.querySelector<HTMLInputElement>(".all input");
      if (a) a.indeterminate = on > 0 && on < keys.length;
    };
    const rules = () => {
      const m = m1.value as Mode;
      const plain = !!m && m !== "top" && m !== "above" && m !== "below";
      q(".ox-fv1").hidden = !plain;
      q(".ox-ftop").hidden = m !== "top";
      q(".ox-fand").hidden = !plain;
      q(".ox-fv2").hidden = !m2.value;
      // A rule replaces the ticks, as in Excel: one or the other.
      box.classList.toggle("dim", !!m);
    };
    search.addEventListener("input", () => {
      found = search.value.trim() ? new Set(matching().map((x) => key(x.text))) : null;
      m1.value = "";
      rules();
      list();
    });
    box.addEventListener("change", (ev) => {
      const i = ev.target as HTMLInputElement;
      const set = now();
      m1.value = "";
      rules();
      if (i.dataset.k === "\u0000all") {
        const keys = found ? matching().map((x) => key(x.text)) : [...all()];
        for (const k of keys) i.checked ? set.add(k) : set.delete(k);
      } else if (i.checked) set.add(i.dataset.k!);
      else set.delete(i.dataset.k!);
      const top = box.scrollTop;
      const k = i.dataset.k;
      list();
      box.scrollTop = top;
      [...box.querySelectorAll<HTMLInputElement>("input")].find((x) => x.dataset.k === k)?.focus();
    });
    m1.addEventListener("change", () => {
      rules();
      this.keepIn(p);
      if (!q(".ox-fv1").hidden) q(".ox-fv1").focus();
    });
    m2.addEventListener("change", () => (rules(), q(".ox-fv2").hidden || q(".ox-fv2").focus()));

    const done = async (r: Rule | null) => {
      this.close();
      v.focus();
      try {
        await v.setRule(f, col, r);
      } catch (e) {
        toast(`The filter didn't work: ${String(e)}`, true);
      }
    };
    const apply = () => {
      const m = m1.value as Mode;
      if (m) {
        const r = this.ruleOf(p, m, m2.value as Mode, kind);
        if (typeof r === "string") return toast(r, true);
        return void done(r);
      }
      const set = now();
      if (!set.size) return toast("Tick at least one value", true);
      if (!found && set.size === all().size) return void done(null);
      return void done({
        kind: "values",
        keep: new Set([...set].filter(Boolean)),
        blanks: set.has(""),
      });
    };
    q(".ox-fapply").addEventListener("click", apply);
    q(".ox-fclear").addEventListener("click", () => void done(null));
    p.addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter" || (ev.target as Element).matches("button, select")) return;
      ev.preventDefault();
      apply();
    });
    list();
    rules();
  }

  /** The rule grew the panel: keep its buttons in the window. */
  private keepIn(p: HTMLElement) {
    const over = p.getBoundingClientRect().bottom - this.host.getBoundingClientRect().bottom + 6;
    if (over > 0) p.style.top = `${Math.max(6, p.offsetTop - over)}px`;
  }

  /** The rule typed, or what's missing from it. */
  private ruleOf(p: HTMLElement, m: Mode, m2: Mode, kind: Column["kind"]): Rule | string {
    const val = (s: string) => p.querySelector<HTMLInputElement>(s)!.value.trim();
    if (m === "above" || m === "below") return { kind: "average", above: m === "above" };
    if (m === "top") {
      const n = Math.round(Number(val(".ox-ft2")));
      if (!(n >= 1)) return "Type how many to show";
      return { kind: "top", top: val(".ox-ft1") === "1", n, percent: val(".ox-ft3") === "1" };
    }
    const conds: Cond[] = [];
    for (const [op, s] of [
      [m, ".ox-fv1"],
      [m2, ".ox-fv2"],
    ] as [Mode, string][]) {
      if (!op) continue;
      const t = val(s);
      if (!t) return kind === "date" ? "Pick a date" : kind === "number" ? "Type a number" : "Type some text";
      if (kind === "text") conds.push({ op: op as Op, val: t });
      else {
        const n = kind === "date" ? dateToSerial(t) : numberOf(t);
        if (n === null) return `“${t}” isn't a ${kind}`;
        conds.push({ op: op as Op, val: n });
      }
    }
    return { kind: "when", and: val(".ox-fj") === "1", conds };
  }
}

/** A typed number in this computer's own separators ("1.234,5" or "1,234.5"), or a percentage. */
export function numberOf(s: string): number | null {
  const point = (1.1).toLocaleString().charAt(1);
  const pct = /%\s*$/.test(s);
  const plain = s
    .replace(/%\s*$/, "")
    .replace(point === "," ? /[.\s\u00a0\u202f]/g : /[,\s\u00a0\u202f]/g, "")
    .replace(",", ".");
  const n = plain ? Number(plain) : NaN;
  return Number.isFinite(n) ? (pct ? n / 100 : n) : null;
}
