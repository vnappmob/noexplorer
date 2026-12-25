// A book in the viewer (design X13, ADR-093): the contents beside it, Aa (font, lines, page color, layout),
// find through all of it, and the place it was left at. The text itself is epubpage.ts's. Read only:
// nothing here or below writes to the book.
//
// How books look is one choice for all of them (localStorage); scrolling or turning pages is also in
// Settings → Opening files, so it's kept there (`general.book_layout`).

import { chapterAt } from "./bookcut";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { BookPage, HITS_MAX, type Hit, type Look, type Meta, type Place } from "./epubpage";
import type { Tool, Zoom } from "./frame";
import { icon } from "./icons";
import { invoke } from "./ipc";
import { ask } from "./officeedit";
import { app } from "./state";
import type { Settings } from "./types";
import { esc, IS_MAC, store, toast } from "./util";

const LOOK = "book-look";
const PLACES = "book-places";
const TOC = "book-toc";
/** Places are kept for this many books, the ones read last. */
const PLACES_MAX = 500;
const SAVE_MS = 800;
/** Narrower than this the contents lie over the text, and below the second they start closed. */
const OVER = 640;
const WIDE = 900;
const [Z_MIN, Z_MAX] = [0.6, 2.5];
const ROWS_MAX = 1000;

type Taste = Pick<Look, "font" | "space" | "size"> & { tone: "app" | "white" | "sepia" | "dark" };
const USUAL: Taste = { font: "own", space: "normal", tone: "app", size: 1 };

function taste(): Taste {
  try {
    const t = { ...USUAL, ...(JSON.parse(store.get(LOOK) ?? "{}") as Partial<Taste>) };
    return { ...t, size: Math.min(Z_MAX, Math.max(Z_MIN, Number(t.size) || 1)) };
  } catch {
    return USUAL;
  }
}

/** Its colors. "Like the app": the app's own page, light or dark. */
function colors(tone: Taste["tone"]): Pick<Look, "bg" | "fg" | "accent" | "dark" | "plain"> {
  if (tone === "white") return { bg: "#ffffff", fg: "#1d2125", accent: "#1f5fbf", dark: false, plain: false };
  if (tone === "sepia") return { bg: "#f5ead3", fg: "#47381f", accent: "#8a4b12", dark: false, plain: true };
  if (tone === "dark") return { bg: "#1c1e22", fg: "#d9dce1", accent: "#8ab4f8", dark: true, plain: true };
  const s = getComputedStyle(document.documentElement);
  const at = (k: string) => s.getPropertyValue(k).trim();
  const set = document.documentElement.dataset.theme;
  const dark = set === "dark" || (set !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
  return { bg: at("--bg"), fg: at("--fg"), accent: at("--accent"), dark, plain: dark };
}

type Kept = Record<string, [when: number, chapter: number, part: number, n?: number, down?: number]>;
const places = (): Kept => {
  try {
    return JSON.parse(store.get(PLACES) ?? "{}") as Kept;
  } catch {
    return {};
  }
};
/** Many books say "unknown" where their own number goes: the title tells those apart. */
const idOf = (m: Meta) => `${m.uid}|${m.title}`;
export function keepPlace(all: Kept, id: string, at: Place, now: number): Kept {
  all[id] = [now, at.chapter, Math.round(at.part * 1e4) / 1e4, ...(at.at ?? [])] as Kept[string];
  const ids = Object.keys(all);
  if (ids.length > PLACES_MAX)
    for (const k of ids.sort((a, b) => all[a][0] - all[b][0]).slice(0, ids.length - PLACES_MAX)) delete all[k];
  return all;
}

type Row = { title: string; depth: number; chapter: number; anchor: string };
/** The contents, with the ones that lead nowhere (chapter -1: a heading over others). */
export function contents(m: Pick<Meta, "toc" | "chapters">): Row[] {
  return m.toc.map((t) => ({ ...t, chapter: chapterAt(m, t.path, t.anchor) }));
}
/** "4. The broken window", "Chapter IV", "Chương 4": a chapter with a number, so the cover and the notes
 *  aren't counted among them. Only the outermost level that has such names. */
export function numbered(rows: Row[]) {
  const is = (s: string) =>
    /^(\p{L}+\s+)?(\d+|[IVXLC]+)\s*([.:)\]–—-]|$)/u.test(s) || /^(chapter|chương|capítulo|chapitre|kapitel)\s/i.test(s);
  for (let d = 0; d < 4; d++) {
    const got = rows.flatMap((r, i) => (r.depth === d && r.chapter >= 0 && is(r.title) ? [i] : []));
    if (got.length > 1) return got;
  }
  return [];
}

const TONES = [
  ["app", "Like the app", "linear-gradient(100deg,#fff 50%,#1c1e22 50%)", "#7d838c"],
  ["white", "White", "#fff", "#1d2125"],
  ["sepia", "Sepia", "#f5ead3", "#47381f"],
  ["dark", "Dark", "#1c1e22", "#d9dce1"],
] as const;

export class BookView {
  readonly el = document.createElement("div");
  readonly side = document.createElement("aside");
  private main = document.createElement("div");
  private page: BookPage;
  private look = taste();
  private layout: Look["layout"];
  /** Zoom of a book of fixed pages: its own, not kept. */
  private whole = 1;
  private rows: Row[];
  private nums: number[];
  private open: boolean;
  private over = false;
  /** Where links were followed from. */
  private back: Place[] = [];
  private finder: HTMLElement | null = null;
  private hits: Hit[] = [];
  private at = -1;
  private looking = 0;
  private findSoon = 0;
  private pop: HTMLElement | null = null;
  private hintEl: HTMLElement | null = null;
  private saveSoon = 0;
  private started = false;
  private closed = false;
  private row = -2;
  private said = "";
  private pinched = 1;
  private off: UnlistenFn[] = [];
  private sizes = new ResizeObserver(() => this.sized());
  private theme = new MutationObserver(() => this.relook());
  private system = matchMedia("(prefers-color-scheme: dark)");

  constructor(
    readonly meta: Meta,
    private host: {
      own: boolean;
      /** The bars should be drawn again. */
      changed(): void;
      /** Only the line at the left of the bar below. */
      moved(): void;
    },
    base?: string,
  ) {
    this.layout = app.settings.general.book_layout === "pages" ? "pages" : "scroll";
    this.rows = contents(meta);
    this.nums = numbered(this.rows);
    this.page = new BookPage(
      meta,
      this.how(),
      {
        moved: () => this.moved(),
        touched: () => (this.hintEl?.remove(), this.closePop(), this.over && this.setOpen(false)),
        link: (href, to) => void this.follow(href, to),
        pinch: (by) => this.pinch(by),
      },
      base,
    );
    this.el.className = "eb";
    this.side.className = "eb-side";
    this.side.dataset.bar = "";
    this.main.className = "eb-main";
    this.main.append(this.page.el);
    this.el.append(this.side, this.main);
    const width = innerWidth;
    this.over = width < OVER;
    this.open = this.rows.length > 0 && width >= WIDE && store.get(TOC) !== "0";
    this.side.addEventListener("click", (ev) => {
      const b = (ev.target as Element).closest<HTMLElement>("button");
      if (b?.dataset.i) this.toRow(Number(b.dataset.i));
      else if (b?.dataset.h) (this.show(Number(b.dataset.h)), this.over && this.setOpen(false));
    });
    this.side.addEventListener("keydown", (ev) => this.sideKey(ev));
    this.main.addEventListener("click", (ev) => {
      const d = (ev.target as Element).closest<HTMLElement>(".eb-edge")?.dataset.d;
      if (d) (this.hintEl?.remove(), this.page.turn(Number(d) as 1 | -1), this.page.focus());
    });
    const relook = () => this.relook();
    this.system.addEventListener("change", relook);
    this.off.push(() => this.system.removeEventListener("change", relook));
    this.theme.observe(document.documentElement, { attributeFilter: ["data-theme"] });
    void listen<Settings>("settings", (ev) => {
      const to = ev.payload.general.book_layout === "pages" ? "pages" : "scroll";
      if (to !== this.layout) this.setLayout(to);
    }).then((f) => (this.closed ? f() : this.off.push(f)));
  }

  /** Once it's in the page: where it was left, or its start. */
  async start() {
    this.sizes.observe(this.el);
    this.colorsOn();
    this.drawSide();
    const was = places()[idOf(this.meta)];
    const [, chapter = 0, part = 0, n, down] = was ?? [0];
    const there = chapter < this.meta.chapters.length && (chapter > 0 || part > 0.005);
    await this.page.goTo(there ? chapter : 0, there ? { part, at: n === undefined ? undefined : [n, down ?? 0] } : {});
    if (this.closed) return;
    this.started = true;
    this.el.classList.add("in");
    this.moved();
    this.page.counted();
    if (there) this.hint();
  }
  private hint() {
    const h = (this.hintEl = document.createElement("div"));
    h.className = "vf-hint";
    h.setAttribute("role", "status");
    h.innerHTML = `<span>You stopped here last time</span><button type="button">Go to the start</button>`;
    h.querySelector("button")!.addEventListener("click", () => {
      h.remove();
      void this.page.goTo(0);
      this.page.focus();
    });
    this.main.append(h);
  }

  /* ---------- how it looks ---------- */

  private how(): Look {
    const { font, space, tone, size } = this.look;
    // Pages of their own, like a PDF's: what's chosen for text isn't theirs.
    if (this.meta.fixed) return { ...USUAL, layout: "scroll", size: this.whole, ...this.tone() };
    return { font, space, layout: this.layout, size, ...colors(tone) };
  }
  private tone() {
    if (!this.meta.fixed) return colors(this.look.tone);
    const s = getComputedStyle(document.documentElement);
    return { ...colors("app"), bg: s.getPropertyValue("--bg2").trim() };
  }
  private colorsOn() {
    const c = this.tone();
    this.main.style.background = c.bg;
    this.main.style.color = c.fg;
    const paged = this.page.paged();
    this.main.classList.toggle("paged", paged);
    this.main.querySelectorAll(".eb-edge, .eb-fold").forEach((x) => x.remove());
    if (!paged) return;
    const [left, right] = this.page.rtl ? [1, -1] : [-1, 1];
    const edge = (d: number, side: string) =>
      `<button type="button" class="eb-edge ${side}" data-d="${d}" tabindex="-1" aria-label="${d > 0 ? "Next page" : "Previous page"}" title="${d > 0 ? "Next page" : "Previous page"}">${icon(side === "l" ? "chevLeft" : "chevRight")}</button>`;
    this.main.insertAdjacentHTML("beforeend", `<i class="eb-fold"></i>${edge(left, "l")}${edge(right, "r")}`);
  }
  private relook() {
    if (this.closed) return;
    this.page.setLook(this.how());
    this.colorsOn();
    this.moved();
    this.drawPop();
    this.host.changed();
  }
  private setTaste(t: Partial<Taste>) {
    this.look = { ...this.look, ...t };
    store.set(LOOK, JSON.stringify(this.look));
    this.relook();
  }
  private setLayout(to: Look["layout"]) {
    this.layout = to;
    this.relook();
  }
  /** The same choice as in Settings → Opening files. */
  private async chooseLayout(to: Look["layout"]) {
    if (to === this.layout) return;
    this.setLayout(to);
    try {
      const { general } = await invoke<Settings>("get_settings");
      app.settings = await invoke<Settings>("save_general", { general: { ...general, book_layout: to } });
    } catch (e) {
      toast(String(e), true);
    }
  }

  private togglePop() {
    if (this.pop) return this.closePop();
    this.pop = document.createElement("div");
    this.pop.className = "eb-pop";
    this.pop.setAttribute("role", "dialog");
    this.pop.setAttribute("aria-label", "Font and page color");
    this.pop.addEventListener("click", (ev) => {
      const b = (ev.target as Element).closest<HTMLElement>("[data-k]");
      if (!b) return;
      const [k, v] = [b.dataset.k!, b.dataset.v!];
      if (k === "layout") void this.chooseLayout(v as Look["layout"]);
      else this.setTaste({ [k]: v });
    });
    this.main.append(this.pop);
    this.drawPop();
    this.pop.querySelector<HTMLElement>("button.on")?.focus();
    // A click anywhere else puts it away.
    document.addEventListener("mousedown", this.outside, true);
    this.host.changed();
  }
  private outside = (ev: MouseEvent) => {
    const t = ev.target as Element;
    if (!this.pop?.contains(t) && !t.closest?.('[data-a="book-look"]')) this.closePop();
  };
  private closePop() {
    if (!this.pop) return;
    this.pop.remove();
    this.pop = null;
    document.removeEventListener("mousedown", this.outside, true);
    this.host.changed();
  }
  private drawPop() {
    if (!this.pop) return;
    const now: Record<string, string> = { ...this.look, layout: this.layout } as never;
    const seg = (title: string, k: string, items: [string, string][]) =>
      `<div><h4>${title}</h4><div class="vf-seg" role="group" aria-label="${title}">${items.map(([v, t]) => `<button type="button" data-k="${k}" data-v="${v}" class="${now[k] === v ? "on" : ""}" aria-pressed="${now[k] === v}">${t}</button>`).join("")}</div></div>`;
    const focus = document.activeElement as HTMLElement | null;
    const [k, v] = this.pop.contains(focus) ? [focus!.dataset.k, focus!.dataset.v] : [];
    this.pop.innerHTML = `${seg("Font", "font", [
      ["own", "Book’s own"],
      ["serif", "Serif"],
      ["sans", "Sans"],
    ])}${seg("Line spacing", "space", [
      ["tight", "Tight"],
      ["normal", "Normal"],
      ["loose", "Loose"],
    ])}<div><h4>Page color</h4><div class="eb-tone" role="group" aria-label="Page color">${TONES.map(([v, name, bg, fg]) => `<button type="button" data-k="tone" data-v="${v}" class="${now.tone === v ? "on" : ""}" aria-pressed="${now.tone === v}"><i style="background:${bg};color:${fg}">Aa</i>${name}</button>`).join("")}</div></div>${seg(
      "Layout",
      "layout",
      [
        ["scroll", "Scroll"],
        ["pages", "Pages"],
      ],
    )}`;
    if (k) this.pop.querySelector<HTMLElement>(`[data-k="${k}"][data-v="${v}"]`)?.focus();
  }

  /* ---------- the column beside it: the contents, or what was found ---------- */

  private sized() {
    const over = this.el.clientWidth < OVER;
    if (over === this.over || !this.el.clientWidth) return;
    this.over = over;
    if (over && !this.finder) this.open = false;
    this.drawSide();
    this.host.changed();
  }
  private setOpen(on: boolean) {
    if (this.open === on) return;
    this.open = on;
    if (!this.over) store.set(TOC, on ? "1" : "0");
    this.drawSide();
    this.host.changed();
  }
  private drawSide() {
    // What was found takes the contents' place while Find is open, where there's room beside the text.
    const found = !!this.finder && !!this.query;
    const show = found ? !this.over || this.open : this.open;
    this.side.hidden = !show;
    this.side.classList.toggle("over", this.over);
    if (!show) return;
    this.side.setAttribute("aria-label", found ? "Results" : "Contents");
    if (found) return this.drawFound();
    this.side.innerHTML = `<h4>Contents</h4>${this.rows
      .map(
        (r, i) =>
          `<button type="button" data-i="${i}" style="padding-left:${8 + Math.min(4, r.depth) * 18}px"${r.depth ? ' class="s"' : ""}${r.chapter < 0 ? " disabled" : ""}>${esc(r.title)}</button>`,
      )
      .join("")}`;
    this.row = -2;
    this.drawRow();
  }
  /** Which line of the contents the screen is in; -1: before the first. */
  private rowNow() {
    const chapter = this.page.reading();
    let at = -1;
    this.rows.forEach((r, i) => {
      if (r.chapter < 0 || r.chapter > chapter) return;
      if (r.chapter === chapter && r.anchor && !this.page.passed(chapter, r.anchor)) return;
      if (at < 0 || r.chapter >= this.rows[at].chapter) at = i;
    });
    return at;
  }
  private drawRow() {
    const at = this.rowNow();
    if (at === this.row) return;
    this.row = at;
    if (this.side.hidden || (this.finder && this.query)) return;
    this.side.querySelector(".on")?.classList.remove("on");
    this.side.querySelector("[aria-current]")?.removeAttribute("aria-current");
    const b = this.side.querySelector<HTMLElement>(`[data-i="${at}"]`);
    b?.classList.add("on");
    b?.setAttribute("aria-current", "true");
    b?.scrollIntoView({ block: "nearest" });
  }
  private toRow(i: number) {
    const r = this.rows[i];
    if (!r || r.chapter < 0) return;
    this.hintEl?.remove();
    void this.page.goTo(r.chapter, { anchor: r.anchor });
    if (this.over) this.setOpen(false);
    this.page.focus();
  }
  private sideKey(ev: KeyboardEvent) {
    const d = ev.key === "ArrowDown" ? 1 : ev.key === "ArrowUp" ? -1 : 0;
    const b = (ev.target as Element).closest("button");
    if (!d || !b || ev.metaKey || ev.ctrlKey || ev.altKey) return;
    ev.preventDefault();
    ev.stopPropagation();
    const all = [...this.side.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    all[all.indexOf(b) + d]?.focus();
  }

  /* ---------- where it is ---------- */

  private moved() {
    if (!this.started || this.closed) return;
    this.drawRow();
    if (this.page.paged()) {
      for (const b of this.main.querySelectorAll<HTMLButtonElement>(".eb-edge"))
        b.disabled = !this.page.canTurn(Number(b.dataset.d) as 1 | -1);
      this.main.classList.toggle("two", this.page.two);
    }
    const f = this.facts();
    if (f !== this.said) ((this.said = f), this.host.moved());
    clearTimeout(this.saveSoon);
    this.saveSoon = window.setTimeout(() => this.save(), SAVE_MS);
  }
  private save() {
    if (!this.started || !this.page.el.contentDocument) return;
    clearTimeout(this.saveSoon);
    store.set(PLACES, JSON.stringify(keepPlace(places(), idOf(this.meta), this.page.place(true), Date.now())));
  }

  facts() {
    if (!this.started) return "";
    const back = this.back.length
      ? `<button type="button" data-a="book-back" title="Back to where the link was">${icon("arrowLeft")}Back</button>`
      : "";
    if (this.meta.fixed)
      return `${back}<span>Page <b>${(this.page.middle() + 1).toLocaleString()}</b> of ${this.meta.chapters.length.toLocaleString()}</span>`;
    const row = this.row >= 0 ? this.row : this.rowNow();
    const k = this.nums.findLastIndex((i) => i <= row);
    // The notes after the last chapter aren't in it.
    const inside =
      k >= 0 && !this.rows.slice(this.nums[k] + 1, row + 1).some((r) => r.depth <= this.rows[this.nums[k]].depth);
    const where = inside
      ? `Chapter <b>${(k + 1).toLocaleString()}</b> of ${this.nums.length.toLocaleString()}`
      : row >= 0
        ? esc(this.rows[row].title)
        : "";
    let far = `<b>${Math.round(this.page.progress() * 100)}%</b> of the book`;
    if (this.page.paged()) {
      const p = this.page.pages();
      const n = (x: number) => x.toLocaleString();
      far = `${p.to > p.from ? `Pages <b>${n(p.from)}–${n(p.to)}</b>` : `Page <b>${n(p.from)}</b>`} of ${p.sure ? "" : "about "}${n(p.total)}`;
    }
    return `${back}${where ? `<span class="eb-where">${where}</span>` : ""}<span>${far}</span>`;
  }

  /** For the Info column. */
  info() {
    const m = this.meta;
    let language = m.language;
    try {
      language = new Intl.DisplayNames(["en"], { type: "language" }).of(m.language) ?? m.language;
    } catch {
      /* as the book writes it */
    }
    const day = /^(\d{4})-(\d\d)-(\d\d)/.exec(m.published);
    const rows: [string, string][] = [
      ["Title", m.title],
      ["Author", m.author],
      ["Publisher", m.publisher],
      ["Published", day ? fmtDay(+day[1], +day[2], +day[3]) : m.published],
      ["Language", language],
    ];
    return { cover: m.cover ? this.page.url(m.cover) : null, rows: rows.filter(([, v]) => v) };
  }

  /* ---------- links ---------- */

  private async follow(href: string, to: { path: string; anchor: string } | null) {
    if (to) {
      const chapter = chapterAt(this.meta, to.path, to.anchor);
      if (chapter < 0) return toast("This link leads to a part the book doesn't have", true);
      this.back.push(this.page.place(true));
      if (this.back.length > 50) this.back.shift();
      await this.page.goTo(chapter, { anchor: to.anchor });
      return this.moved();
    }
    let url: URL | null = null;
    try {
      url = new URL(href);
    } catch {
      /* not an address */
    }
    if (!url || !["http:", "https:", "mailto:"].includes(url.protocol))
      return toast(`NoExplorer only opens web and mail links. This one goes to ${href}`, true);
    // The parsed address, so a name in look-alike letters shows as what it is (xn--…).
    const mail = url.protocol === "mailto:";
    const r = await ask(
      "link",
      mail ? "Write to this address?" : "Open this link in your browser?",
      `<p class="ox-addr">${esc(url.href)}</p>`,
      [
        ["cancel", "Cancel"],
        ["copy", mail ? "Copy address" : "Copy link"],
        ["open", "Open", true],
      ],
    );
    if (r.value === "copy")
      await navigator.clipboard.writeText(mail ? url.pathname : url.href).then(() => toast("Copied"));
    else if (r.value === "open") await openUrl(url.href).catch((e) => toast(String(e), true));
    if (!this.closed) this.page.focus();
  }
  private goBack() {
    const at = this.back.pop();
    if (at) void this.page.goTo(at.chapter, at).then(() => this.moved());
  }

  /* ---------- find ---------- */

  private get query() {
    return this.finder?.querySelector("input")!.value.trim() ?? "";
  }
  openFind() {
    if (!this.finder) {
      const f = (this.finder = document.createElement("div"));
      f.className = "vf-find";
      f.setAttribute("role", "search");
      f.innerHTML = `${icon("search")}<input type="text" placeholder="Find in the book" aria-label="Find in the book" spellcheck="false" autocomplete="off" /><small role="status"></small>
        <button type="button" class="vf-ib" data-d="-1" title="Previous (⇧↵)" aria-label="Previous">${icon("chevUp")}</button><button type="button" class="vf-ib" data-d="1" title="Next (↵)" aria-label="Next">${icon("chevDown")}</button><button type="button" class="vf-ib" data-d="0" title="Close (Esc)" aria-label="Close">${icon("x")}</button>`;
      f.querySelector("input")!.addEventListener("input", () => {
        clearTimeout(this.findSoon);
        this.findSoon = window.setTimeout(() => void this.find(), 180);
      });
      f.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape") this.closeFind();
        else if (ev.key === "Enter" && (ev.target as Element).matches("input")) this.step(ev.shiftKey ? -1 : 1);
        else if (ev.metaKey || ev.ctrlKey || /^(F\d|Enter| )/.test(ev.key)) return;
        else return ev.stopPropagation();
        ev.preventDefault();
        ev.stopPropagation();
      });
      f.addEventListener("click", (ev) => {
        const d = (ev.target as Element).closest<HTMLElement>("[data-d]")?.dataset.d;
        if (d === "0") this.closeFind();
        else if (d) this.step(Number(d));
      });
      this.closePop();
      this.main.append(f);
      this.host.changed();
    }
    const input = this.finder.querySelector("input")!;
    const words = this.page.words.trim();
    if (words && !words.includes("\n") && words.length < 200) ((input.value = words), void this.find());
    input.focus();
    input.select();
  }
  private closeFind() {
    if (!this.finder) return;
    this.finder.remove();
    this.finder = null;
    this.looking++;
    clearTimeout(this.findSoon);
    this.hits = [];
    this.at = -1;
    this.page.mark([], -1);
    this.drawSide();
    this.host.changed();
    this.page.focus();
  }
  private async find() {
    clearTimeout(this.findSoon);
    this.findSoon = 0;
    const mine = ++this.looking;
    const q = this.query;
    const hits = await this.page.find(q, () => mine === this.looking);
    if (mine !== this.looking || this.closed) return;
    this.hits = hits;
    // The first one from here on.
    const { chapter, part } = this.page.place();
    const size = (c: number) => this.meta.chapters[c].size;
    this.at = hits.length
      ? Math.max(
          0,
          hits.findIndex((h) => h.chapter > chapter || (h.chapter === chapter && h.from >= part * size(chapter) * 0.7)),
        )
      : -1;
    this.page.mark(hits, this.at);
    this.drawSide();
    this.host.changed();
    if (hits.length) this.show(this.at);
    else this.count();
  }
  private count() {
    const n = this.hits.length;
    const small = this.finder?.querySelector("small");
    if (small)
      small.textContent = !this.query
        ? ""
        : n
          ? `${(this.at + 1).toLocaleString()} of ${n.toLocaleString()}${n >= HITS_MAX ? "+" : ""}`
          : "Not found";
  }
  private step(d: number) {
    if (!this.finder) return this.openFind();
    if (this.findSoon) return void this.find();
    if (this.hits.length) this.show((this.at + d + this.hits.length) % this.hits.length);
  }
  private show(i: number) {
    const h = this.hits[i];
    if (!h) return;
    this.at = i;
    this.hintEl?.remove();
    void this.page.goTo(h.chapter, { hit: h });
    this.page.mark(this.hits, i);
    this.count();
    this.side.querySelector(".hit.on")?.classList.remove("on");
    const b = this.side.querySelector<HTMLElement>(`[data-h="${i}"]`);
    b?.classList.add("on");
    b?.scrollIntoView({ block: "nearest" });
  }
  private drawFound() {
    const n = this.hits.length;
    const per = new Map<number, number>();
    for (const h of this.hits) per.set(h.chapter, (per.get(h.chapter) ?? 0) + 1);
    let last = -1;
    const rows = this.hits.slice(0, ROWS_MAX).map((h, i) => {
      const head =
        h.chapter === last
          ? ""
          : `<h5><span>${esc(this.nameOf(h.chapter))}</span><u>${per.get(h.chapter)!.toLocaleString()}</u></h5>`;
      last = h.chapter;
      return `${head}<button type="button" class="hit${i === this.at ? " on" : ""}" data-h="${i}">…${esc(h.before)}<b>${esc(h.words)}</b>${esc(h.after)}</button>`;
    });
    this.side.innerHTML = `<h4>${n ? `${n.toLocaleString()}${n >= HITS_MAX ? "+" : ""} result${n === 1 ? "" : "s"} in the book` : "Not found in the book"}</h4>${rows.join("")}${n > ROWS_MAX ? `<p>The first ${ROWS_MAX.toLocaleString()} are listed. ↵ goes through all of them.</p>` : ""}`;
  }
  /** What the contents call a chapter: its own line, else the one it falls under. */
  private nameOf(chapter: number) {
    const own = this.rows.find((r) => r.chapter === chapter);
    const r = own ?? this.rows.findLast((x) => x.chapter >= 0 && x.chapter < chapter);
    return r?.title ?? `Part ${(chapter + 1).toLocaleString()}`;
  }

  /* ---------- the bars and the keys ---------- */

  tools(): (Tool | "|")[] {
    return [
      ...(this.rows.length
        ? [{ id: "book-toc", icon: "list", label: "Contents", on: this.open && !(this.finder && this.query) } as Tool]
        : []),
      ...(this.meta.fixed
        ? []
        : [{ id: "book-look", text: "Aa", label: "Font and page color", on: !!this.pop } as Tool]),
      { id: "find", icon: "search", label: "Find", key: "⌘F", on: !!this.finder },
    ];
  }
  run(a: string) {
    if (a === "find") this.openFind();
    else if (a === "find-next") this.step(1);
    else if (a === "find-prev") this.step(-1);
    else if (a === "book-toc") {
      if (this.finder) (this.closeFind(), this.setOpen(true));
      else this.setOpen(!this.open);
    } else if (a === "book-look") this.togglePop();
    else if (a === "book-back") this.goBack();
    else if (a === "select-all") this.page.selectAll();
    else return false;
    return true;
  }
  zoom(): Zoom {
    const [min, max] = this.meta.fixed ? [0.5, 4] : [Z_MIN, Z_MAX];
    const z = this.meta.fixed ? this.whole : this.look.size;
    return {
      pct: z * 100,
      at: Math.log(z / min) / Math.log(max / min),
      to: (at) => this.setZoom(min * (max / min) ** at),
    };
  }
  setZoom(z: number) {
    if (this.meta.fixed) ((this.whole = Math.min(4, Math.max(0.5, z))), this.relook());
    else this.setTaste({ size: Math.round(Math.min(Z_MAX, Math.max(Z_MIN, z)) * 100) / 100 });
  }
  zoomStep(d: number) {
    const z = this.meta.fixed ? this.whole : this.look.size;
    this.setZoom(d ? Math.round((z + d * 0.1) * 10) / 10 : 1);
  }
  /** Whole pages follow the fingers; text takes another size every tenth. */
  private pinch(by: number) {
    this.pinched *= by;
    if (this.meta.fixed) return (this.setZoom(this.whole * this.pinched), void (this.pinched = 1));
    if (this.pinched > 1.1) (this.zoomStep(1), (this.pinched = 1));
    else if (this.pinched < 0.9) (this.zoomStep(-1), (this.pinched = 1));
  }

  key(ev: KeyboardEvent) {
    const mod = ev.metaKey || ev.ctrlKey;
    const k = ev.key;
    const low = k.toLowerCase();
    if (mod && !ev.altKey && !ev.shiftKey && low === "f") return (this.openFind(), true);
    if (k === "F3" || (mod && !ev.altKey && low === "g")) return (this.step(ev.shiftKey ? -1 : 1), true);
    if (k === "Escape") {
      if (this.pop) return (this.closePop(), this.page.focus(), true);
      if (this.finder) return (this.closeFind(), true);
      if (this.over && this.open) return (this.setOpen(false), this.page.focus(), true);
      return false;
    }
    if (mod && IS_MAC && !ev.altKey && (k === "ArrowUp" || k === "ArrowDown"))
      return (void (k === "ArrowUp" ? this.page.goTo(0) : this.page.toEnd()), true);
    if (mod || ev.altKey) return false;
    if (this.pop?.contains(ev.target as Node)) return false;
    const go = (how: "line" | "screen", d: 1 | -1) => (this.hintEl?.remove(), this.page.scroll(how, d), true);
    if (k === "PageDown") return go("screen", 1);
    if (k === "PageUp") return go("screen", -1);
    if (k === "ArrowDown") return go("line", 1);
    if (k === "ArrowUp") return go("line", -1);
    // Sideways never leaves for the file beside it: it turns the page, or does nothing.
    if (k === "ArrowRight" || k === "ArrowLeft") {
      if (ev.shiftKey) return false;
      if (this.page.paged()) go("screen", (k === "ArrowRight") !== this.page.rtl ? 1 : -1);
      return true;
    }
    if (k === "Home" || k === "End") return (void (k === "Home" ? this.page.goTo(0) : this.page.toEnd()), true);
    if (k === " " && this.host.own && !(ev.target as Element).closest?.("button"))
      return go("screen", ev.shiftKey ? -1 : 1);
    return false;
  }
  focus() {
    this.page.focus();
  }

  close() {
    if (this.closed) return;
    this.save();
    this.closed = true;
    clearTimeout(this.saveSoon);
    clearTimeout(this.findSoon);
    document.removeEventListener("mousedown", this.outside, true);
    this.sizes.disconnect();
    this.theme.disconnect();
    for (const f of this.off) f();
    this.page.close();
    this.el.remove();
  }
}

const fmtDay = (y: number, m: number, d: number) =>
  new Date(y, m - 1, d).toLocaleDateString(undefined, { dateStyle: "medium" });
