// A text file being edited (design X12), what's between the frame's bars: the editor (textedit.ts), for
// Markdown the format row over it, for Markdown and HTML the page beside it, the find bar (textfind.ts) and the file
// it's saved to (textsave.ts). Loaded only when Edit is pressed; textview.ts holds it.

import { segHtml, type Tool } from "./frame";
import { HtmlPage, type Allowed } from "./htmlpage";
import { icon } from "./icons";
import { markdown } from "./markdown";
import type { Where } from "./officeedit";
import { openMenu, type MenuItem } from "./popover";
import { TextEditor } from "./textedit";
import { FindBar } from "./textfind";
import type { Format } from "./textformat";
import { TextFile } from "./textsave";
import { esc, keys, store, toast } from "./util";

export type Mode = "page" | "both" | "source";
export type SessionOptions = {
  at: Where & { name: string };
  md: boolean;
  /** An HTML file: what its page may have beside the source. Its scripts stay off here. */
  html: Allowed | null;
  wrap: boolean;
  nums: boolean;
  /** The line at the top (its part over the edge too), and where the cursor starts. */
  top: number;
  cursor: { line: number; col: number } | null;
  kind: string;
  /** `all`: the tools changed too, not only what they say. */
  changed: (all: boolean) => void;
  /** Saved, or gone on with a copy. */
  saved: () => void;
};

/** Narrower than this, the source and the page don't fit beside each other. */
const NARROW = 760;
const TIGHT = 620;
const STYLES: [Format, string][] = [
  ["text", "Normal text"],
  ["h1", "Heading 1"],
  ["h2", "Heading 2"],
  ["h3", "Heading 3"],
];
/** `x`: goes into ⋯ when the row is tight. */
const ROW: ({ f: Format; face: string; label: string; key?: string; x?: boolean } | "|")[] = [
  { f: "bold", face: "<b>B</b>", label: "Bold", key: "⌘B" },
  { f: "italic", face: "<i>I</i>", label: "Italic", key: "⌘I" },
  { f: "strike", face: "<s>S</s>", label: "Strikethrough", x: true },
  "|",
  { f: "bullets", face: icon("bullets"), label: "Bullets" },
  { f: "numbers", face: icon("lineNumbers"), label: "Numbering" },
  { f: "tasks", face: icon("tasks"), label: "Checklist" },
  "|",
  { f: "link", face: icon("link"), label: "Link", x: true },
  { f: "quote", face: icon("quote"), label: "Quote", x: true },
  { f: "code", face: icon("code"), label: "Code", x: true },
  { f: "table", face: icon("table"), label: "Table", x: true },
  { f: "rule", face: icon("rule"), label: "Line across", x: true },
];

export class TextSession {
  readonly el = document.createElement("div");
  readonly ed: TextEditor;
  private row: HTMLElement | null = null;
  private src = document.createElement("div");
  private page = document.createElement("div");
  private mode: Mode;
  private narrow = false;
  private finder: FindBar | null = null;
  private size: ResizeObserver;
  private over = false;
  /** The page of an HTML file, once it's shown. */
  web: HtmlPage | null = null;
  private paged: boolean;

  static async open(o: SessionOptions) {
    return new TextSession(await TextFile.open(o.at, o.saved), o);
  }
  private constructor(
    readonly file: TextFile,
    private o: SessionOptions,
  ) {
    this.paged = o.md || !!o.html;
    const had = store.get(o.md ? "md-edit" : "html-edit") as Mode | null;
    this.mode = !this.paged ? "source" : had && ["page", "both", "source"].includes(had) ? had : "both";
    this.el.className = `vf-work${o.md ? " md" : ""}`;
    this.src.className = "vf-src";
    this.page.className = "vf-page";
    this.page.tabIndex = 0;
    const panes = document.createElement("div");
    panes.className = "vf-panes";
    panes.append(this.src);
    if (o.md) {
      this.row = this.makeRow();
      this.el.append(this.row);
    }
    if (this.paged) (panes.append(this.page), this.follow());
    this.el.append(panes);
    this.ed = new TextEditor(file.text, {
      name: file.at.name,
      md: o.md,
      wrap: o.wrap,
      nums: o.nums,
      line: Math.floor(o.top),
      cursor: o.cursor,
      changed: () => {
        file.touch();
        if (this.paged) this.later();
        this.finder?.count();
      },
      moved: () => {
        this.lead = this.src;
        this.finder?.count();
        this.drawRow();
        o.changed(false);
      },
      scrolled: () => this.lead === this.src && this.toPage(),
    });
    this.src.append(this.ed.view.dom);
    file.watch(() => this.ed.doc);
    this.size = new ResizeObserver(() => this.fit());
  }

  /** It's in the page now. */
  begin() {
    this.size.observe(this.el);
    this.fit();
    if (this.paged) this.render();
    this.ed.begin();
    this.o.changed(true);
  }
  private fit() {
    const w = this.el.clientWidth;
    if (!w) return;
    const was = this.narrow;
    this.narrow = w < NARROW;
    this.el.classList.toggle("narrow", this.narrow);
    this.el.classList.toggle("tight", w < TIGHT);
    // The smallest windows need the width for the words.
    this.ed.setNums(this.o.nums && w >= 520);
    this.show();
    if (was !== this.narrow) this.o.changed(true);
  }

  /* ---------- Page · Side by side · Source ---------- */

  /** What's shown: side by side needs the width. */
  private get now(): Mode {
    return this.mode === "both" && this.narrow ? "source" : this.mode;
  }
  private show() {
    const now = this.now;
    this.src.hidden = now === "page";
    this.page.hidden = now === "source";
    this.el.classList.toggle("only-page", now === "page");
    for (const b of this.row?.querySelectorAll<HTMLButtonElement>("[data-f]") ?? []) b.disabled = now === "page";
    for (const b of this.row?.querySelectorAll<HTMLElement>(".vf-seg button") ?? []) {
      const on = b.dataset.a === `md-${now}`;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", String(on));
    }
  }
  setMode(m: Mode) {
    if (!this.paged) return;
    const top = this.src.hidden ? this.pageTop() : this.ed.top;
    this.mode = m;
    store.set(this.o.md ? "md-edit" : "html-edit", m);
    this.show();
    if (!this.page.hidden) this.render();
    if (!this.src.hidden) this.ed.top = top;
    if (!this.page.hidden) this.pageTo(top);
    this.lead = this.src.hidden ? this.page : this.src;
    this.o.changed(true);
    this.focus();
  }
  seg() {
    if (!this.paged || (this.narrow && this.o.md)) return null; // Markdown's narrow row has its own
    return {
      label: "View",
      on: `md-${this.now}`,
      items: [
        { id: "md-page", text: "Page" },
        ...(this.narrow ? [] : [{ id: "md-both", text: "Side by side" }]),
        { id: "md-source", text: "Source" },
      ],
    };
  }

  /* ---------- the page ---------- */

  private timer = 0;
  private cost = 0;
  /** The page follows the typing; a long one waits for a longer pause. */
  private later() {
    if (this.page.hidden) return;
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.render(), Math.min(1500, Math.max(120, this.cost * 4)));
  }
  private render() {
    if (this.over || this.page.hidden) return;
    const t = performance.now();
    if (this.o.html) {
      const text = this.ed.doc.toString();
      if (this.web) this.web.put(text);
      else this.openWeb(text);
      this.cost = performance.now() - t;
      return;
    }
    const at = this.page.scrollTop;
    this.page.replaceChildren(markdown(this.ed.doc.toString()));
    this.page.scrollTop = at;
    this.cost = performance.now() - t;
    if (this.lead === this.src && this.now === "both") this.toPage();
  }

  private openWeb(text: string) {
    const web = (this.web = new HtmlPage(this.o.at, this.o.html!, {
      changed: () => {},
      scrolled: (at) => {
        if (this.lead !== this.page || this.now !== "both") return;
        const s = this.ed.view.scrollDOM;
        s.scrollTop = at * (s.scrollHeight - s.clientHeight);
      },
      editing: true,
    }));
    this.page.classList.add("html");
    this.page.append(web.el);
    web.zoom(this.z);
    if (this.o.top > 1) web.to((this.o.top - 1) / Math.max(1, this.ed.doc.lines - 1));
    web.open(text).catch((e) => toast(String(e), true));
  }
  /** Words selected in the page. */
  get words() {
    return this.web?.words ?? "";
  }

  /** The side being scrolled; the other one follows it. */
  private lead: HTMLElement = this.src;
  private follow() {
    for (const side of [this.src, this.page])
      for (const ev of ["wheel", "pointerdown", "keydown"])
        side.addEventListener(ev, () => (this.lead = side), { capture: true, passive: true });
    // What happens in an HTML page's frame isn't heard here: the pointer being over it says enough.
    if (this.o.html) return this.page.addEventListener("pointerenter", () => (this.lead = this.page));
    this.page.addEventListener(
      "scroll",
      () => {
        if (this.lead !== this.page || this.now !== "both") return;
        const p = this.page;
        if (p.scrollTop > 0 && p.scrollTop + p.clientHeight >= p.scrollHeight - 2) this.ed.toEnd();
        else this.ed.top = this.pageTop();
      },
      { passive: true },
    );
  }
  private toPage() {
    if (this.now !== "both") return;
    if (this.o.html) {
      const s = this.ed.view.scrollDOM;
      return this.web?.to(s.scrollTop / Math.max(1, s.scrollHeight - s.clientHeight));
    }
    if (this.ed.atEnd) this.page.scrollTop = this.page.scrollHeight;
    else this.pageTo(this.ed.top);
  }
  /** Where the page's blocks start: [line, height], the end of the page last. */
  private marks() {
    const top = this.page.getBoundingClientRect().top - this.page.scrollTop;
    const out: [number, number][] = [[1, 0]];
    for (const b of this.page.firstElementChild?.children ?? []) {
      const line = Number((b as HTMLElement).dataset.line);
      if (line > out.at(-1)![0]) out.push([line, b.getBoundingClientRect().top - top]);
    }
    out.push([this.ed.doc.lines + 1, this.page.scrollHeight]);
    return out;
  }
  private static between(m: [number, number][], v: number, from: 0 | 1) {
    const i = Math.max(1, m.findIndex((x) => x[from] > v) < 0 ? m.length - 1 : m.findIndex((x) => x[from] > v));
    const [a, b] = [m[i - 1], m[i]];
    const to = from ? 0 : 1;
    const part = b[from] > a[from] ? (v - a[from]) / (b[from] - a[from]) : 0;
    return a[to] + Math.min(1, Math.max(0, part)) * (b[to] - a[to]);
  }
  private pageTo(line: number) {
    if (this.o.html) return this.web?.to((line - 1) / Math.max(1, this.ed.doc.lines - 1));
    this.page.scrollTop = line <= 1 ? 0 : TextSession.between(this.marks(), line, 0);
  }
  private pageTop() {
    if (this.o.html) return 1 + (this.web?.at ?? 0) * (this.ed.doc.lines - 1);
    return TextSession.between(this.marks(), this.page.scrollTop, 1);
  }
  /** The line being read or written, for reading on after. */
  get top() {
    return this.src.hidden ? this.pageTop() : this.ed.top;
  }

  /* ---------- the format row ---------- */

  private makeRow() {
    const row = document.createElement("div");
    row.className = "vf-fmt";
    row.dataset.bar = "";
    row.setAttribute("role", "toolbar");
    row.setAttribute("aria-label", "Format");
    const b = (r: Exclude<(typeof ROW)[number], "|">) =>
      `<button type="button" class="vf-ib${r.x ? " x" : ""}" data-f="${r.f}" aria-pressed="false" title="${esc(keys(r.key ? `${r.label} (${r.key})` : r.label))}" aria-label="${r.label}">${r.face}</button>`;
    row.innerHTML = `<button type="button" class="vf-pct" data-f="style" aria-haspopup="menu" title="Paragraph or heading"><span>Normal text</span>${icon("chevDown")}</button><i class="vf-sep"></i>${ROW.map(
      (r) => (r === "|" ? '<i class="vf-sep"></i>' : b(r)),
    ).join(
      "",
    )}<button type="button" class="vf-ib more" data-f="more" aria-haspopup="menu" title="More" aria-label="More">${icon("more")}</button><span class="gap"></span>${segHtml(
      "View",
      [
        { id: "md-page", text: "Page" },
        { id: "md-source", text: "Source" },
      ],
      "",
    )}`;
    // The words selected stay selected.
    row.addEventListener("mousedown", (ev) => ev.preventDefault());
    row.addEventListener("click", (ev) => {
      const x = (ev.target as Element).closest<HTMLElement>("button");
      if (!x) return;
      if (x.dataset.a) return this.setMode(x.dataset.a.slice(3) as Mode);
      const f = x.dataset.f!;
      const on = this.ed.formats();
      if (f === "style")
        openMenu(
          x,
          STYLES.map(([id, label]) => ({
            label,
            checked: id === "text" ? !["h1", "h2", "h3"].some((h) => on.has(h as Format)) : on.has(id),
            run: () => this.ed.format(id),
          })),
        );
      else if (f === "more")
        openMenu(
          x,
          ROW.flatMap((r): MenuItem[] =>
            r !== "|" && r.x ? [{ label: r.label, checked: on.has(r.f), run: () => this.ed.format(r.f) }] : [],
          ),
        );
      else this.ed.format(f as Format);
    });
    return row;
  }
  private drawRow() {
    if (!this.row) return;
    const on = this.ed.formats();
    for (const b of this.row.querySelectorAll<HTMLElement>("[data-f][aria-pressed]")) {
      const is = on.has(b.dataset.f as Format);
      b.classList.toggle("on", is);
      b.setAttribute("aria-pressed", String(is));
    }
    this.row.querySelector('[data-f="style"] span')!.textContent = STYLES.find(([f]) => on.has(f))?.[1] ?? STYLES[0][1];
  }

  /* ---------- what the bars say and do ---------- */

  tools(): Tool[] {
    return [
      { id: "wrap", icon: "wrapLines", label: "Wrap lines", on: this.o.wrap },
      { id: "nums", icon: "lineNumbers", label: "Line numbers", on: this.o.nums },
      { id: "find", icon: "search", label: "Find and replace", key: "⌘F", on: !!this.finder },
    ];
  }
  facts() {
    const f = this.file;
    const { line, col } = this.ed.at;
    const said =
      f.saved && !f.dirty
        ? `<span class="ox-saved">✓ Saved ${esc(f.saved.at)}${f.saved.note ? `, ${esc(f.saved.note)}` : ""}</span>`
        : "";
    return `${said}<span>Line <b>${line.toLocaleString()}</b>, column <b>${col.toLocaleString()}</b></span><span>${esc(f.encoding)}</span><span title="Line endings, kept as they were">${esc(f.endings)}</span><span>${esc(this.o.kind)}</span>`;
  }
  setWrap(on: boolean) {
    this.o.wrap = on;
    this.ed.setWrap(on);
  }
  setNums(on: boolean) {
    this.o.nums = on;
    this.fit();
  }
  /** Bigger or smaller letters: the same line stays at the top. */
  z = 1;
  zoomed(z: number) {
    this.z = z;
    this.web?.zoom(z);
    const top = this.ed.top;
    this.ed.measure();
    requestAnimationFrame(() => !this.over && (this.ed.top = top));
  }
  focus() {
    if (this.src.hidden) this.page.focus({ preventScroll: true });
    else this.ed.focus();
  }

  openFind() {
    if (this.src.hidden) this.setMode(this.narrow ? "source" : "both");
    if (!this.finder) {
      this.finder = new FindBar(this.ed, () => {
        this.finder = null;
        this.o.changed(true);
        this.focus();
      });
      this.src.parentElement!.append(this.finder.el);
      this.o.changed(true);
    }
    this.finder.open();
  }
  findStep(d: number) {
    if (this.finder) this.finder.step(d);
    else this.openFind();
  }
  /** Esc: the find bar goes; editing never ends by it. */
  closeFind() {
    this.finder?.close();
  }
  /** Its fields have their own undo. */
  get inFind() {
    return !!this.finder?.el.contains(document.activeElement);
  }

  destroy() {
    this.over = true;
    clearTimeout(this.timer);
    this.size.disconnect();
    this.finder?.el.remove();
    this.web?.destroy();
    this.ed.destroy();
    this.el.remove();
  }
}
