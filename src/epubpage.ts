// The text of a book (design X13, ADR-093), in a frame of its own; bookview.ts puts the contents, Aa and
// find around it. Each chapter is in a shadow root, so one chapter's styles never reach another's. Three
// ways to lay it out: scrolling (chapters under each other), pages (one chapter at a time in columns as
// high as the window), and books whose pages are laid out for good (whole pages under each other).
// Only the chapters near the screen exist; the others hold their place with a guessed height, and the
// page doesn't move when a guess turns out wrong.
//
// A book is a stranger's web pages. Three things keep them still: `clean` lets through only the tags
// and attributes text needs, every address is turned into a part of the book or dropped, and the
// frame's own policy (CSP) refuses scripts and anything from the network if something slips by. The
// frame keeps "allow-scripts" because WebKit otherwise runs none of *our* listeners in it either.

import { BASE, parse, type Piece } from "./bookcut";
import { invoke } from "./ipc";
import { FLIP_CSS, Leaf, type Spot } from "./leaf";
import { bindSwipe, handsDown, type Dir } from "./swipe";

export type Meta = {
  id: number;
  title: string;
  author: string;
  publisher: string;
  published: string;
  language: string;
  uid: string;
  cover: string | null;
  /** `piece`: a part of a file too big to be one chapter (bookcut.ts). */
  chapters: { path: string; size: number; piece?: Piece }[];
  toc: { title: string; path: string; anchor: string; depth: number }[];
  fixed: boolean;
  rtl: boolean;
};

/** Where a place is: the chapter, how far down it (0–1), and the element there with how far down that,
 *  which still finds the line after the text took another shape. */
export type Place = { chapter: number; part: number; at?: [n: number, part: number] };

export type Look = {
  font: "own" | "serif" | "sans";
  space: "tight" | "normal" | "loose";
  layout: "scroll" | "pages";
  /** Text size; a book of fixed pages: their size, 1 = the whole page fits. */
  size: number;
  bg: string;
  fg: string;
  accent: string;
  dark: boolean;
  /** The page isn't white: the book's own colors would be unreadable on it. */
  plain: boolean;
};

/** Words found: where in the chapter's text (`flat`), and the words around them. */
export type Hit = { chapter: number; from: number; to: number; before: string; words: string; after: string };
export const HITS_MAX = 10_000;

/** Chapters kept beyond the screen, in screens. */
const NEAR = 2;
const KEEP = 6;
/** Pixels a byte of a chapter takes, roughly, until it's laid out. */
const PER_BYTE = 0.35;
/** Text up to this size has its pages counted, chapter by chapter, for "61–62 of 160"; beyond it's a guess. */
const COUNT_MAX = 6 * 1024 * 1024;
const FONTS = {
  own: "",
  serif: 'Georgia, "Noto Serif", "Times New Roman", serif',
  sans: 'system-ui, -apple-system, "Segoe UI", "Noto Sans", sans-serif',
};
/** Chapters up to this size turn like paper; copying a bigger one would take longer than the turn. */
const LEAF_MAX = 300 * 1024;
/** Turns closer together than this (a key held down) don't draw the leaf. */
const QUICK_MS = 200;
/** A chapter waits this long for its pictures, so it takes its right height at once. */
const PICTURES_MS = 400;

const TAGS = new Set(
  "a abbr article aside b bdi bdo blockquote br caption center cite code col colgroup dd del dfn div dl dt em figcaption figure font footer h1 h2 h3 h4 h5 h6 header hgroup hr i img ins kbd li main mark nav ol p pre q rp rt ruby s samp section small span strike strong sub sup table tbody td tfoot th thead time tr tt u ul var wbr".split(
    " ",
  ),
);
const SVG = new Set(
  "svg g path rect circle ellipse line polyline polygon text tspan image defs use title desc clippath lineargradient radialgradient stop".split(
    " ",
  ),
);
const MATH = /^(math|m[a-z]+|semantics)$/;
/** Dropped with all they hold; any other unknown tag only loses itself. */
const GONE = new Set(
  "script style template iframe object embed applet form input button select textarea audio video source track canvas link meta base title head noscript foreignobject animate set animatetransform animatemotion annotation annotation-xml".split(
    " ",
  ),
);
const ATTRS = new Set(
  "id class style title lang dir alt width height colspan rowspan align valign border cellpadding cellspacing start reversed value type span color face size viewbox preserveaspectratio d x y x1 y1 x2 y2 cx cy r rx ry points transform fill stroke stroke-width stroke-linecap stroke-linejoin fill-rule opacity font-size font-family text-anchor offset stop-color gradientunits clip-path mathvariant display".split(
    " ",
  ),
);

/** `href` as written in `from`, as a path in the book and its anchor; null when it leads out of it. */
export function inBook(from: string, href: string): { path: string; anchor: string } | null {
  if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(href.trim())) return null;
  const dec = (s: string) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  };
  const [, path = "", anchor = ""] = /^([^#?]*)(?:\?[^#]*)?(?:#(.*))?$/s.exec(href.trim()) ?? [];
  if (!path) return { path: from, anchor: dec(anchor) };
  const parts = path.startsWith("/") ? [] : from.split("/").slice(0, -1);
  for (const p of dec(path).split("/"))
    if (p === "..") parts.pop();
    else if (p && p !== ".") parts.push(p);
  return { path: parts.join("/"), anchor: dec(anchor) };
}

const BLOCKS =
  /^(address|article|aside|blockquote|br|caption|dd|div|dl|dt|figcaption|figure|footer|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|table|td|th|tr|ul)$/;
/** All the words under `root` as one text, and where each text node starts in it. The same for a chapter as
 *  the book has it and as `clean` made it, so words found in one are at the same place in the other. */
export function flat(root: Node) {
  let text = "";
  const nodes: { node: Text; from: number }[] = [];
  const walk = (n: Node) => {
    if (n.nodeType === 3 || n.nodeType === 4) {
      nodes.push({ node: n as Text, from: text.length });
      text += n.nodeValue;
    } else if (n.nodeType === 1 || n.nodeType === 11) {
      const name = n.nodeType === 1 ? (n as Element).localName.toLowerCase() : "";
      if (GONE.has(name)) return;
      const block = BLOCKS.test(name);
      if (block && !text.endsWith("\n")) text += "\n";
      for (const k of n.childNodes) walk(k);
      if (block && !text.endsWith("\n")) text += "\n";
    }
  };
  for (const k of root.childNodes) walk(k);
  return { text, nodes };
}

/** What's typed in Find, as a pattern: any spacing between words, curly quotes for straight ones, and
 *  the invisible hyphens books put inside words. */
export function pattern(q: string) {
  const one = (c: string) =>
    c === "'" ? "['\u2018\u2019]" : c === '"' ? '["\u201c\u201d]' : c.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");
  const words = q.normalize("NFC").trim().split(/\s+/).filter(Boolean);
  return words.length ? new RegExp(words.map((w) => [...w].map(one).join("\u00ad?")).join("\\s+"), "giu") : null;
}

/** Sizes in points and pixels wouldn't follow the text size slider. */
const NAMED: Record<string, number> = {
  "xx-small": 9,
  "x-small": 10,
  small: 13,
  medium: 16,
  large: 18,
  "x-large": 24,
  "xx-large": 32,
};

/** A book's stylesheet: its addresses point into the book, nothing else is left to fetch. */
export function cleanCss(css: string, from: string, url: (path: string) => string) {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/@import[^;]*;?/gi, "")
    .replace(/@(charset|namespace)[^;]*;/gi, "")
    .replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi, (_, a, b, c) => {
      const to = inBook(from, String(a ?? b ?? c ?? "").trim());
      return to ? `url("${url(to.path)}")` : "none";
    })
    .replace(/(^|[\s,}>+~])(?:html|:root)(?=[\s,{.:#[>+~]|$)/gi, "$1.nx-html")
    .replace(/(^|[\s,}>+~])body(?=[\s,{.:#[>+~]|$)/gi, "$1.nx-body")
    .replace(/position\s*:\s*(fixed|sticky)/gi, "position:static")
    .replace(/(-webkit-|-epub-)?writing-mode\s*:[^;}]*/gi, "")
    .replace(/((?:font-size|line-height)\s*:\s*)([\d.]+(?:px|pt|pc|mm|cm|in)\b)/gi, "$1calc($2*var(--z,1))")
    .replace(
      /(font-size\s*:\s*)(xx-small|x-small|small|medium|large|x-large|xx-large)(?=\s*[;}!]|\s*$)/gi,
      (_, a, n) => `${a}calc(${NAMED[n.toLowerCase()]}px*var(--z,1))`,
    );
}

type Part = { el: HTMLElement; height: number; state: "" | "loading" | "in"; w: number; h: number };
type Flat = ReturnType<typeof flat>;

export class BookPage {
  readonly el = document.createElement("iframe");
  /** Pages laid out for good are always whole pages under each other. */
  readonly paged: () => boolean;
  /** Pages turn from right to left. Japanese and Chinese books are set in rows here, so theirs don't. */
  readonly rtl: boolean;
  private box!: HTMLElement;
  private parts: Part[] = [];
  private css = new Map<string, Promise<string>>();
  private faces = new Set<string>();
  private ready: Promise<void>;
  private due = 0;
  private closed = false;
  /** Pages: the chapter shown, which screen of it, and the sizes of one. */
  private cur = 0;
  private step = 0;
  private geo = { n: 1, col: 0, gap: 0, width: 0 };
  /** Screens each chapter takes; missing until counted. */
  private counts: number[] = [];
  private counting = 0;
  private countSoon = 0;
  /** The first page's size, for the ones not read yet (fixed pages). */
  private first = { w: 0, h: 0 };
  private texts = new Map<number, Flat>();
  private hits: Hit[] = [];
  private now = -1;
  private gliding = 0;
  private sized = "";
  /** A late picture or font changed a chapter's height: one above the screen doesn't move the text on it. */
  private grown = new ResizeObserver((all) => {
    if (this.paged()) return;
    for (const { target } of all) {
      const p = this.parts.find((x) => x.el === target);
      const height = p?.el.offsetHeight;
      if (!p || !height || p.state !== "in" || height === p.height) continue;
      const above = p.el.offsetTop + p.height <= this.scroller.scrollTop;
      if (above) this.scroller.scrollTop += height - p.height;
      p.height = height;
    }
  });
  private frame = new ResizeObserver(() => this.resized());

  constructor(
    readonly meta: Meta,
    private how: Look,
    private on: {
      moved(): void;
      /** Fingers, wheel, keys or a click on the text. */
      touched(): void;
      link(href: string, to: { path: string; anchor: string } | null): void;
      /** A pinch: `by` times bigger. */
      pinch(by: number): void;
    },
    private base = `${BASE}/~epub/${meta.id}/`,
  ) {
    this.paged = () => !meta.fixed && this.how.layout === "pages";
    this.rtl = meta.rtl && !/^(ja|zh)/i.test(meta.language);
    const from = new URL(base).origin === "null" ? "nxr:" : new URL(base).origin;
    this.el.setAttribute("sandbox", "allow-same-origin allow-scripts");
    this.el.title = meta.title;
    this.el.srcdoc = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${from} data:; font-src ${from} data:; style-src 'unsafe-inline'"><style>html,body{margin:0;height:100%}html{overflow:hidden;background:var(--bg);color:var(--fg)}body{overflow-y:auto;overflow-anchor:none;outline:0}main{max-width:36.5em;margin:0 auto;padding:44px 28px 60px;box-sizing:border-box}section{contain:layout paint;overflow:hidden}
.pages body{overflow:hidden}.pages main{max-width:none;padding:0}.pages section{display:none;width:var(--w);height:var(--h);margin:44px auto 0}.pages section.on{display:block}.pages section.count{display:block;visibility:hidden;position:absolute;left:0;top:0}
.fixed body{overflow:auto}.fixed main{max-width:none;padding:16px 0 0;width:max-content;min-width:100%}.fixed section{margin:0 auto;contain:layout;overflow:visible}${FLIP_CSS}</style><style id="faces"></style><body tabindex="-1"><main></main>`;
    this.ready = new Promise((ok) => this.el.addEventListener("load", () => (this.build(), ok()), { once: true }));
  }

  private get doc() {
    return this.el.contentDocument!;
  }
  private get scroller() {
    return this.doc.body;
  }
  url = (path: string) => this.base + path.split("/").map(encodeURIComponent).join("/");

  private build() {
    this.box = this.doc.querySelector("main")!;
    this.parts = this.meta.chapters.map((c) => {
      const height = Math.max(200, Math.round(c.size * PER_BYTE));
      return { el: this.blank(height), height, state: "", w: 0, h: 0 };
    });
    this.box.append(...this.parts.map((p) => p.el));
    this.leaf = new Leaf(this.doc, {
      rtl: this.rtl,
      copy: (i) => this.copy(i),
      put: (el, step) => this.shift(el, step),
    });
    this.arrange();
    this.scroller.addEventListener("scroll", () => this.look());
    this.box.addEventListener("click", (ev) => {
      const a = (ev.composedPath()[0] as Element).closest?.("a[data-to]");
      if (!a) return;
      ev.preventDefault();
      const s = this.parts.findIndex((p) => p.el === ev.target);
      const href = a.getAttribute("data-to")!;
      this.on.link(href, inBook(this.meta.chapters[s]?.path ?? "", href));
    });
    this.listen();
    this.fingers();
    this.frame.observe(this.el);
  }

  /* ---------- hands and keys ---------- */

  /** Words of the book are selected. */
  get words() {
    const s = this.doc?.getSelection();
    return s && s.type === "Range" ? String(s) : "";
  }

  /** The app's own listeners don't hear what happens in a frame: they get it again from the frame's element. */
  private listen() {
    const d = this.doc;
    d.addEventListener("keydown", (ev) => {
      if (ev.key !== "Escape") this.on.touched(); // Esc closes one thing at a time (bookview.ts)
      const mod = ev.metaKey || ev.ctrlKey;
      if (mod && !ev.altKey && ev.key.toLowerCase() === "c" && this.words) return; // copied by the web view
      const { key, code, metaKey, ctrlKey, altKey, shiftKey, repeat } = ev;
      const init = { key, code, metaKey, ctrlKey, altKey, shiftKey, repeat, bubbles: true, cancelable: true };
      if (!this.el.dispatchEvent(new KeyboardEvent("keydown", init))) ev.preventDefault();
    });
    // Nothing selected: ⌘C from the menu is about the file.
    d.addEventListener("copy", (ev) => {
      if (this.words) return;
      ev.preventDefault();
      document.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, cancelable: true }));
    });
    for (const type of ["pointerdown", "mousedown", "mousemove", "contextmenu"])
      d.addEventListener(type, (e) => {
        const ev = e as MouseEvent;
        if (type === "mousedown") this.on.touched();
        const b = this.el.getBoundingClientRect();
        const { button, buttons, metaKey, ctrlKey, altKey, shiftKey } = ev;
        const at = { clientX: ev.clientX + b.left, clientY: ev.clientY + b.top, bubbles: true, cancelable: true };
        const again = new MouseEvent(type, { ...at, button, buttons, metaKey, ctrlKey, altKey, shiftKey });
        if (!this.el.dispatchEvent(again) && type === "contextmenu") ev.preventDefault();
      });
    let sum = 0;
    let last = 0;
    let turned = -1; // when, by the events' clock
    let hands = 0;
    d.addEventListener(
      "wheel",
      (ev) => {
        this.on.touched();
        if (ev.ctrlKey) return (ev.preventDefault(), this.on.pinch(Math.exp(-ev.deltaY * 0.01)));
        if (!this.paged()) return;
        ev.preventDefault();
        // Sideways is swipe.ts's: the leaf follows the fingers (`fingers`).
        const { deltaX, deltaY, deltaMode, timeStamp } = ev;
        const b = this.el.getBoundingClientRect();
        const at = { clientX: ev.clientX + b.left, clientY: ev.clientY + b.top };
        const again = new WheelEvent("wheel", { deltaX, deltaY, deltaMode, ...at });
        Object.defineProperty(again, "timeStamp", { value: timeStamp });
        this.el.dispatchEvent(again);
        // Up and down: one page a swipe or a notch. What follows is the same one's momentum until the wheel
        // rests or fingers come down again; waiting for the rest alone lost every swipe made during the
        // momentum (maintainer, 2026-12-25). The news of the fingers may come a little after the first events.
        const rest = timeStamp - last > 160;
        last = timeStamp;
        const fresh = handsDown() !== hands && (turned < 0 || timeStamp - turned > 100);
        hands = handsDown();
        if (rest || fresh) ((sum = 0), (turned = -1));
        if (Math.abs(deltaX) > Math.abs(deltaY)) return;
        sum += deltaMode === 1 ? deltaY * 16 : deltaY;
        if (turned >= 0 || Math.abs(sum) < 24) return;
        turned = timeStamp;
        void this.turn(sum > 0 ? 1 : -1);
      },
      { passive: false },
    );
    // WebKit's own pinch.
    let scale = 1;
    const pinch = (e: Event) => {
      e.preventDefault();
      const s = (e as Event & { scale: number }).scale;
      if (e.type === "gesturechange") this.on.pinch(s / scale);
      scale = e.type === "gesturechange" ? s : 1;
    };
    for (const type of ["gesturestart", "gesturechange", "gestureend"])
      d.addEventListener(type, pinch, { passive: false });
  }
  focus() {
    this.el.contentWindow?.focus();
    this.doc?.body?.focus({ preventScroll: true });
  }
  selectAll() {
    const root = this.parts[this.place().chapter]?.el.shadowRoot?.querySelector(".nx-body");
    if (root) this.doc.getSelection()?.selectAllChildren(root);
  }

  /* ---------- how it looks ---------- */

  setLook(how: Look) {
    const count = this.shape(this.how) !== this.shape(how);
    if (!this.box) return void (this.how = how);
    void this.hold(() => {
      this.how = how;
      this.arrange();
    }, count);
  }
  /** What the lines and pages depend on, colors left out. */
  private shape = (h: Look) => `${h.font} ${h.space} ${h.layout} ${h.size}`;

  private held: Place | null = null;
  private holds = 0;
  /** `change` moves the text; the line at the top stays the line at the top. */
  private async hold(change: () => void, count: boolean) {
    // Another change before the last one's jump is done (a slider): still the same line.
    const at = (this.held ??= this.place(true));
    const mine = ++this.holds;
    change();
    await this.goTo(at.chapter, at);
    if (mine !== this.holds) return;
    this.held = null;
    if (count) this.recount();
  }
  private resized() {
    const now = `${this.scroller.clientWidth} ${this.scroller.clientHeight}`;
    if (now === this.sized || !this.scroller.clientWidth) return;
    const wide = now.split(" ")[0] !== this.sized.split(" ")[0];
    this.sized = now;
    if (wide || this.paged() || this.meta.fixed) void this.hold(() => this.arrange(), true);
    else this.look();
  }

  /** Sizes and styles for the window as it is and the look chosen. */
  private arrange() {
    this.pull = null;
    this.leaf.forget();
    const { how, meta } = this;
    const root = this.doc.documentElement;
    const [W, H] = [this.scroller.clientWidth, this.scroller.clientHeight];
    this.sized = `${W} ${H}`;
    const paged = this.paged();
    root.className = paged ? "pages" : meta.fixed ? "fixed" : "";
    const z = meta.fixed ? 1 : how.size;
    const set = (k: string, v: string) => root.style.setProperty(k, v);
    for (const [k, v] of Object.entries({ bg: how.bg, fg: how.fg, accent: how.accent, z: String(z) })) set(`--${k}`, v);
    root.style.colorScheme = how.dark ? "dark" : "light";
    root.style.fontSize = `${16 * z}px`;
    this.box.style.fontSize = `${17 * z}px`;
    this.leaf.fontSize = this.box.style.fontSize;
    if (paged) {
      const side = W < 760 ? 48 : 84;
      const n = W >= 1000 ? 2 : 1;
      const gap = 72;
      const col = Math.max(120, Math.floor(Math.min(33 * 17 * z, (W - 2 * side - (n - 1) * gap) / n)));
      this.geo = { n, col, gap, width: n * (col + gap) };
      const h = Math.max(120, H - 84);
      set("--w", `${n * col + (n - 1) * gap}px`);
      set("--h", `${h}px`);
      set("--n", String(n));
      set("--gap", `${gap}px`);
    }
    if (!paged && !meta.fixed) {
      this.step = 0;
      for (const p of this.parts) this.boxOf(p)?.style.removeProperty("transform");
    }
    for (const p of this.parts) {
      p.el.classList.toggle("on", paged && this.parts[this.cur] === p);
      if (meta.fixed) this.fit(p);
      else p.el.style.height = paged || p.state === "in" ? "" : `${p.height}px`;
      const s = p.el.shadowRoot?.querySelector("style.look");
      if (s) s.textContent = this.sheetOf();
      if (p.state === "in" && !paged) p.height = p.el.offsetHeight;
    }
  }
  private sheetOf() {
    const { how, meta } = this;
    const mark =
      "::highlight(nx-find){background-color:#ffe58a;color:#16181d}::highlight(nx-now){background-color:#ff9f43;color:#16181d}";
    if (meta.fixed)
      return `.nx-box{transform-origin:0 0;position:relative;overflow:hidden;background:#fff;color:#000;box-shadow:0 0 0 1px rgb(0 0 0/.14)}.nx-html,.nx-body{height:100%}${mark}`;
    const text = ".nx-body,.nx-body :is(p,li,dd,dt,div,blockquote,span,a,em,i,b,strong)";
    const line = how.space === "tight" ? 1.35 : how.space === "loose" ? 1.95 : 0;
    const face = FONTS[how.font];
    return `:host{line-height:1.6;font-family:${FONTS.serif};overflow-wrap:break-word}.nx-html{margin:0!important;padding:0!important}a[data-to]{color:var(--accent);cursor:pointer}img,svg{break-inside:avoid}h1,h2,h3,h4{break-after:avoid;line-height:1.25}pre{white-space:pre-wrap}
${how.plain ? ".nx-html,.nx-html :not(a,a *,img,svg,svg *){color:inherit!important;background-color:transparent!important;border-color:color-mix(in srgb,currentColor 35%,transparent)!important}" : ""}
${face ? `.nx-html,.nx-html :not(pre,code,kbd,samp,pre *,code *,math,math *){font-family:${face}!important}` : ""}${line ? `${text}{line-height:${line}!important}` : ""}
${this.paged() ? `.nx-box{height:var(--h);column-count:var(--n);column-gap:var(--gap);column-fill:auto;orphans:2;widows:2;${this.rtl ? "direction:rtl;" : ""}}img,svg{max-height:calc(var(--h) - 2.4em)!important}.nx-body{margin-top:0!important;margin-bottom:0!important}` : "img,svg{max-height:calc(100vh - 88px)}"}img{object-fit:contain}${mark}`;
  }

  /** A fixed page as big as the window lets a whole one be, times the zoom. */
  private fit(p: Part) {
    const [w, h] = [p.w || this.first.w || 800, p.h || this.first.h || 1100];
    const s = Math.min((this.scroller.clientWidth - 48) / w, (this.scroller.clientHeight - 32) / h, 4) * this.how.size;
    p.height = Math.round(h * s) + 16;
    p.el.style.cssText = `width:${Math.round(w * s)}px;height:${p.height}px`;
    const box = p.el.shadowRoot?.querySelector<HTMLElement>(".nx-box");
    if (box) box.style.cssText = `width:${w}px;height:${h}px;transform:scale(${s})`;
  }

  /* ---------- chapters come and go ---------- */

  /** Something moved: the place is told, and the chapters around it come in. */
  private look() {
    this.due ||= requestAnimationFrame(() => {
      this.due = 0;
      if (this.closed) return;
      this.on.moved();
      void this.fillNear();
    });
    clearTimeout(this.copySoon);
    if (this.paged()) this.copySoon = window.setTimeout(this.copies, 300);
  }
  /** Copies of the chapter for the next turns, one at a time while nothing else goes on. */
  private copies = () => {
    if (this.closed || !this.paged() || !this.leaf.prepare(this.cur)) return;
    if (this.hits.length) this.paint();
    this.copySoon = window.setTimeout(this.copies, 40);
  };

  /** The chapters near the screen are laid out, those far from it let go. */
  private async fillNear() {
    const jobs: Promise<unknown>[] = [];
    if (this.paged()) {
      this.parts.forEach((p, i) => {
        if (Math.abs(i - this.cur) <= 1) p.state || jobs.push(this.fill(i));
        else if (p.state === "in" && Math.abs(i - this.cur) > 3) this.drop(p);
      });
      return;
    }
    const view = this.scroller.clientHeight || 800;
    const top = this.scroller.scrollTop;
    let y = this.box.offsetTop + (this.meta.fixed ? 16 : 44);
    this.parts.forEach((p, i) => {
      const from = y - top;
      y += p.height;
      const to = y - top;
      if (to > -NEAR * view && from < (1 + NEAR) * view) p.state || jobs.push(this.fill(i));
      else if (p.state === "in" && (to < -KEEP * view || from > (1 + KEEP) * view)) this.drop(p);
    });
    if (!jobs.length) return;
    await Promise.all(jobs);
    this.look();
  }
  private drop(p: Part) {
    this.grown.unobserve(p.el);
    p.el.replaceWith((p.el = this.blank(p.height)));
    p.state = "";
    if (this.meta.fixed) this.fit(p);
  }
  private blank(height: number) {
    const el = this.doc.createElement("section");
    if (!this.paged()) el.style.height = `${height}px`;
    return el;
  }

  private async text(path: string) {
    const r = await fetch(this.url(path));
    if (!r.ok) throw new Error(await r.text());
    return r.text();
  }

  /** Chapter `i` laid out in its place. */
  private async fill(i: number) {
    const p = this.parts[i];
    if (p.state) return this.loads.get(i);
    p.state = "loading";
    const job = this.lay(i, p).finally(() => this.loads.delete(i));
    this.loads.set(i, job);
    return job;
  }
  private loads = new Map<number, Promise<void>>();
  private async lay(i: number, p: Part) {
    const made = await this.made(i);
    if (this.closed || !p.el.isConnected) return;
    const above = !this.paged() && p.el.offsetTop < this.scroller.scrollTop;
    p.el.attachShadow({ mode: "open" }).append(made.dom);
    p.state = "in";
    if (this.meta.fixed) {
      const was = this.first.w;
      [p.w, p.h] = [made.w, made.h];
      if (!was && p.w) {
        this.first = { w: p.w, h: p.h };
        const at = this.place();
        this.parts.forEach((x) => this.fit(x));
        this.scroller.scrollTop = this.parts[at.chapter].el.offsetTop + at.part * this.parts[at.chapter].height - 16;
      } else this.refit(p, above);
    } else if (!this.paged()) {
      p.el.style.height = "";
      const height = p.el.offsetHeight;
      // A chapter above the reader took another height than guessed: the text on the screen stays put.
      if (above) this.scroller.scrollTop += height - p.height;
      p.height = height;
      this.grown.observe(p.el);
    }
    this.paint();
  }
  private refit(p: Part, above: boolean) {
    const was = p.height;
    this.fit(p);
    if (above) this.scroller.scrollTop += p.height - was;
  }

  private async made(i: number) {
    const { path, piece } = this.meta.chapters[i];
    let got: { dom: DocumentFragment; w: number; h: number };
    try {
      got = await this.chapter(path, piece?.doc ?? parse(await this.text(path)), piece?.body);
    } catch {
      const dom = this.doc.createDocumentFragment();
      const note = this.doc.createElement("p");
      note.style.cssText =
        "margin:0 0 24px;padding:12px 14px;border:1px solid color-mix(in srgb,currentColor 25%,transparent);border-radius:8px;font:14px/1.4 system-ui,sans-serif";
      note.textContent = "This chapter can't be shown. The rest of the book is fine.";
      dom.append(note);
      got = { dom, w: this.first.w, h: this.first.h };
    }
    await Promise.race([
      Promise.all(
        [...got.dom.querySelectorAll("img[src]")].map((i) => (i as HTMLImageElement).decode().catch(() => {})),
      ),
      new Promise((ok) => setTimeout(ok, PICTURES_MS)),
    ]);
    return got;
  }

  private async chapter(path: string, doc: Document, piece?: Node) {
    const sheets: Promise<string>[] = [];
    for (const l of doc.querySelectorAll("link, style")) {
      if (l.localName === "style") sheets.push(this.css1(l.textContent ?? "", path));
      else if (/stylesheet/i.test(l.getAttribute("rel") ?? "") && !/alternate/i.test(l.getAttribute("rel")!)) {
        const to = inBook(path, l.getAttribute("href") ?? "");
        if (to) sheets.push(this.sheet(to.path));
      }
    }
    const dom = this.doc.createDocumentFragment();
    const css = await Promise.all(sheets);
    const style = this.doc.createElement("style");
    const { fixed } = this.meta;
    style.textContent = `:host{display:block}${fixed ? "" : "img,svg{max-width:100%;height:auto}"}${css.join("\n")}`;
    const look = this.doc.createElement("style");
    look.className = "look";
    look.textContent = this.sheetOf();
    const [box, html, body] = [0, 0, 0].map(() => this.doc.createElement("div"));
    box.className = "nx-box";
    html.className = `nx-html ${doc.documentElement.getAttribute("class") ?? ""}`;
    body.className = `nx-body ${doc.body?.getAttribute("class") ?? ""}`;
    for (const [to, was] of [
      [html, doc.documentElement],
      [body, doc.body],
    ] as const)
      for (const k of ["dir", "lang"]) {
        const v = was?.getAttribute(k) ?? was?.getAttribute(`xml:${k}`);
        if (v) to.setAttribute(k, v);
      }
    const from = piece ?? this.top(doc);
    for (const k of from.childNodes) this.clean(k, body, path);
    html.append(body);
    const end = this.doc.createElement("i");
    end.className = "nx-end";
    end.style.cssText = "display:block;height:1px;margin-top:-1px";
    box.append(html, end);
    dom.append(style, look, box);
    return { dom, ...(fixed ? pageSize(doc) : { w: 0, h: 0 }) };
  }
  /** A picture alone (an SVG as a chapter) is its own page. */
  private top(doc: Document): Node {
    if (doc.body) return doc.body;
    const f = doc.createDocumentFragment();
    f.append(doc.documentElement.cloneNode(true));
    return f;
  }
  private sheet(path: string, depth = 0): Promise<string> {
    let s = this.css.get(path);
    if (!s)
      this.css.set(
        path,
        (s = this.text(path).then(
          (t) => this.css1(t, path, depth),
          () => "",
        )),
      );
    return s;
  }
  /** One stylesheet ready to use, the ones it brings in first. Fonts are the whole frame's: a shadow root's
   *  own `@font-face` isn't heard. */
  private async css1(css: string, path: string, depth = 0) {
    const more: Promise<string>[] = [];
    if (depth < 4)
      for (const m of css.matchAll(/@import\s+(?:url\(\s*)?["']?([^"')\s;]+)/gi)) {
        const to = inBook(path, m[1]);
        if (to && to.path !== path) more.push(this.sheet(to.path, depth + 1));
      }
    const before = await Promise.all(more);
    const own = cleanCss(css, path, this.url).replace(/@font-face\s*\{[^}]*\}/gi, (f) => {
      if (!this.faces.has(f)) {
        this.faces.add(f);
        this.doc.getElementById("faces")!.append(f);
      }
      return "";
    });
    return [...before, own].join("\n");
  }

  /** `n` made again in our page with only what text needs. */
  private clean(n: Node, into: Element, path: string) {
    if (n.nodeType === 3 || n.nodeType === 4) return void into.append(this.doc.createTextNode(n.nodeValue ?? ""));
    if (n.nodeType !== 1) return;
    const e = n as Element;
    const name = e.localName.toLowerCase();
    if (GONE.has(name)) return;
    const svg = SVG.has(name) && (name === "svg" || into.namespaceURI === "http://www.w3.org/2000/svg");
    if (!svg && !TAGS.has(name) && !MATH.test(name)) {
      for (const k of e.childNodes) this.clean(k, into, path);
      return;
    }
    const ns = svg
      ? "http://www.w3.org/2000/svg"
      : TAGS.has(name)
        ? "http://www.w3.org/1999/xhtml"
        : "http://www.w3.org/1998/Math/MathML";
    const made = this.doc.createElementNS(ns, svg ? e.localName : name);
    for (const a of e.attributes) {
      const k = a.localName.toLowerCase();
      if (k === "style") made.setAttribute("style", cleanCss(a.value, path, this.url));
      else if (ATTRS.has(k)) made.setAttribute(a.localName, a.value);
      else if (name === "a" && k === "href") {
        made.setAttribute("data-to", a.value);
        made.setAttribute("role", "link");
      } else if ((name === "img" && k === "src") || (name === "image" && k === "href")) {
        const to = inBook(path, a.value);
        if (to) made.setAttribute(name === "img" ? "src" : "href", this.url(to.path));
      } else if (name === "use" && k === "href" && a.value.startsWith("#")) made.setAttribute("href", a.value);
    }
    if (name === "img") (made as HTMLImageElement).draggable = false;
    for (const k of e.childNodes) this.clean(k, made, path);
    into.append(made);
  }

  /* ---------- places ---------- */

  private boxOf = (p: Part) => p.el.shadowRoot?.querySelector<HTMLElement>(".nx-box") ?? null;
  /** Which screen of its chapter a box on the page is on (pages). */
  private screenOf(p: Part, r: DOMRect | undefined) {
    if (!r) return 0;
    const b = p.el.getBoundingClientRect();
    const x =
      (this.rtl ? b.right - r.right : r.left - b.left) + (p === this.parts[this.cur] ? this.step : 0) * this.geo.width;
    return Math.max(0, Math.floor((x + 2) / this.geo.width));
  }
  private screens(p: Part) {
    return this.screenOf(p, p.el.shadowRoot?.querySelector(".nx-end")?.getBoundingClientRect()) + 1;
  }

  /** Where the top of the screen is. `exact`: with the element there, for coming back after a change. */
  place(exact = false): Place {
    if (!this.box) return { chapter: 0, part: 0 };
    let at: Place;
    if (this.paged()) {
      const p = this.parts[this.cur];
      at = { chapter: this.cur, part: p.state === "in" ? this.step / this.screens(p) : 0 };
    } else {
      const i = this.at(this.scroller.scrollTop);
      const p = this.parts[i];
      const part = (this.scroller.scrollTop - p.el.offsetTop) / p.height;
      at = { chapter: i, part: Math.min(1, Math.max(0, part)) };
    }
    // The start of a chapter is just that, whatever its first line is.
    if (exact && !this.meta.fixed && at.part > 0.001) at.at = this.elementAt(at.chapter);
    return at;
  }
  /** The chapter at `y`. */
  private at(y: number) {
    let [a, b] = [0, this.parts.length - 1];
    while (a < b) {
      const m = (a + b + 1) >> 1;
      if (this.parts[m].el.offsetTop <= y + 1) a = m;
      else b = m - 1;
    }
    return a;
  }
  /** The chapter being read: one that starts at the top of the screen counts, though the last line of the one
   *  before may still show (as in `passed`). */
  reading() {
    return this.paged() || !this.box ? this.cur : this.at(this.scroller.scrollTop + 90);
  }
  /** The page in the middle of the screen (fixed pages). */
  middle() {
    return this.at(this.scroller.scrollTop + this.scroller.clientHeight / 2);
  }
  private elementAt(chapter: number): Place["at"] {
    const p = this.parts[chapter];
    const root = p.el.shadowRoot;
    if (!root) return undefined;
    const b = p.el.getBoundingClientRect();
    const paged = this.paged();
    const x = paged && this.rtl ? b.right - 12 : b.left + (paged ? 12 : b.width / 3);
    let el: Element | null = null;
    // Between two paragraphs there's only the page: a little further down is the next one.
    for (let y = Math.max(b.top, 0) + 4; y < Math.max(b.top, 0) + 160 && !el?.closest(".nx-body *"); y += 14)
      el = root.elementFromPoint(x, y);
    if (!el?.closest(".nx-body *")) return undefined;
    const n = [...root.querySelectorAll("*")].indexOf(el);
    const rects = [...el.getClientRects()];
    const all = rects.reduce((s, r) => s + r.height, 0) || 1;
    let before = 0;
    for (const r of rects) {
      if (paged) before += (this.rtl ? r.left >= b.right : r.right <= b.left) ? r.height : 0;
      else before += Math.min(r.height, Math.max(0, -r.top));
    }
    return [n, Math.round((before / all) * 1e4) / 1e4];
  }

  /** How far into the book the screen is, 0–1: 1 when its end is on it. */
  progress() {
    const sizes = this.meta.chapters.map((c) => Math.max(1, c.size));
    const all = sizes.reduce((a, b) => a + b, 0);
    const at = this.place();
    let part = at.part;
    if (this.paged() && this.parts[this.cur].state === "in")
      part = (this.step + 1) / this.screens(this.parts[this.cur]);
    else {
      const s = this.scroller;
      if (s.scrollTop + s.clientHeight >= s.scrollHeight - 4 && s.scrollTop > 0) return 1;
    }
    return (sizes.slice(0, at.chapter).reduce((a, b) => a + b, 0) + part * sizes[at.chapter]) / all;
  }

  /** `anchor` of a chapter on the screen is at the top of it or above. */
  passed(chapter: number, anchor: string) {
    const p = this.parts[chapter];
    const el = p?.el.shadowRoot?.getElementById(anchor);
    if (!el) return false;
    const r = el.getClientRects()[0] ?? el.getBoundingClientRect();
    return this.paged() ? this.screenOf(p, r) <= this.step : r.top <= 90;
  }

  /** To a chapter: an anchor in it, a part of the way down it, or the element a place names. */
  async goTo(
    chapter: number,
    to: { anchor?: string; part?: number; at?: Place["at"]; hit?: Hit; last?: boolean } = {},
  ) {
    await this.ready;
    const p = this.parts[chapter];
    if (!p || this.closed) return;
    this.gliding++;
    await this.fill(chapter);
    if (this.closed || p.state !== "in") return;
    const root = p.el.shadowRoot!;
    if (this.paged()) {
      this.leaf.finish();
      this.toChapter(chapter);
    }
    const named = to.anchor ? root.getElementById(to.anchor) : to.at ? root.querySelectorAll("*")[to.at[0]] : null;
    const range = to.hit && this.rangeOf(to.hit);
    let r: DOMRect | undefined = (range || named)?.getClientRects()[0] ?? named?.getBoundingClientRect();
    let down = 0;
    if (r && named && to.at) {
      // As far down the element as the reader was, over all the pages it runs on.
      const rects = [...named.getClientRects()];
      down = to.at[1] * rects.reduce((s, x) => s + x.height, 0);
      r = rects.find((x) => down < x.height - 1 || ((down -= x.height), false)) ?? rects.at(-1)!;
      if (down < 0) down = 0;
    }
    if (this.paged()) {
      const n = this.screens(p);
      this.setStep(Math.min(n - 1, to.last ? n - 1 : r ? this.screenOf(p, r) : Math.floor((to.part ?? 0) * n + 1e-6)));
    } else if (r) {
      const s = this.scroller;
      const air = range ? s.clientHeight / 3 : to.at ? 0 : 24;
      if (!range || r.top < 60 || r.bottom > s.clientHeight - 30) s.scrollTop += r.top + down - air;
    } else this.scroller.scrollTop = chapter || to.part ? p.el.offsetTop + (to.part ?? 0) * p.height : 0;
    this.look();
  }
  private setStep(n: number) {
    this.step = n;
    this.shift(this.parts[this.cur].el, n);
  }
  private shift(el: HTMLElement, n: number) {
    const box = el.shadowRoot?.querySelector<HTMLElement>(".nx-box");
    if (box) box.style.transform = n ? `translateX(${(this.rtl ? 1 : -1) * n * this.geo.width}px)` : "";
  }
  private toChapter(i: number) {
    if (this.cur !== i) {
      this.parts[this.cur].el.classList.remove("on");
      this.cur = i;
      this.setStep(0);
    }
    this.parts[i].el.classList.add("on");
  }

  /* ---------- moving ---------- */

  private turning: Promise<unknown> = Promise.resolve();
  private leaf!: Leaf;
  private copySoon = 0;
  private turnedAt = 0;
  /** The next page or the one before, over the end of a chapter too. */
  turn(d: 1 | -1) {
    this.turning = this.turning.then(async () => {
      if (this.closed || this.parts[this.cur]?.state !== "in") return;
      this.pull = null;
      this.leaf.finish();
      const next = this.cur + d;
      if (this.parts[next] && !this.inChapter(d)) await this.fill(next);
      const from = !this.closed && this.step1(d);
      if (!from) return;
      const now = performance.now();
      const quick = now - this.turnedAt < QUICK_MS || matchMedia("(prefers-reduced-motion: reduce)").matches;
      this.turnedAt = now;
      if (!quick) {
        if (this.lift(from, d)) this.leaf.go(true);
        else this.slide(d);
      }
      this.look();
    });
  }
  private inChapter(d: 1 | -1) {
    const n = this.step + d;
    return n >= 0 && n < this.screens(this.parts[this.cur]);
  }
  /** The page itself changes; returns where it was, or null when there's none that way yet. */
  private step1(d: 1 | -1): Spot | null {
    const from = { chapter: this.cur, step: this.step };
    if (this.inChapter(d)) this.setStep(this.step + d);
    else {
      const p = this.parts[this.cur + d];
      if (p?.state !== "in") return null;
      this.toChapter(this.cur + d);
      if (d < 0) this.setStep(this.screens(p) - 1);
    }
    return from;
  }
  /** The leaf over the page that `step1` just changed. */
  private lift(from: Spot, d: 1 | -1) {
    const to = { chapter: this.cur, step: this.step };
    const ready = this.leaf.all.length;
    const ok = this.leaf.begin(from, to, d, this.geo.n > 1, (over) => {
      if (over) return;
      this.toChapter(from.chapter);
      this.setStep(from.step);
      this.look();
    });
    if (this.hits.length && this.leaf.all.length > ready) this.paint();
    return ok;
  }
  /** Too much text to copy: the new page only slides in a little. */
  private slide(d: 1 | -1) {
    const x = (d > 0 !== this.rtl ? 1 : -1) * 36;
    this.parts[this.cur].el.animate([{ opacity: 0.15, transform: `translateX(${x}px)` }, {}], {
      duration: 200,
      easing: "ease-out",
    });
  }
  /** Chapter `i` once more, as it's laid out now. */
  private copy(i: number) {
    const root = this.parts[i].el.shadowRoot;
    if (!root || this.parts[i].state !== "in" || this.meta.chapters[i].size > LEAF_MAX) return null;
    const el = this.doc.createElement("section");
    el.className = "on";
    el.attachShadow({ mode: "open" }).append(...[...root.childNodes].map((n) => n.cloneNode(true)));
    return el;
  }

  /** The leaf the fingers hold; `plain`: it can't be drawn, the page turns when they let go. */
  private pull: { d: 1 | -1; plain: boolean } | null = null;
  private unbind = () => {};
  /** Sideways swipes turn the leaf along with the fingers (swipe.ts). */
  private fingers() {
    const way = (d: Dir): 1 | -1 => (d > 0 !== this.rtl ? 1 : -1);
    const width = () => Math.max(160, Math.min(620, this.el.clientWidth * 0.6));
    this.unbind = bindSwipe(this.el, {
      on: () => this.paged() && !this.closed,
      can: (d) => this.canTurn(way(d)),
      go: (d) => void this.turn(way(d)),
      follow: {
        width,
        move: (x, can) => {
          if (!x) return; // fingers down: a leaf still falling goes on
          const d = way(x < 0 ? 1 : -1);
          if (this.pull?.d !== d) {
            this.on.touched();
            this.pull = null;
            this.leaf.finish();
            if (!can) return;
            const from = this.step1(d);
            const plain = !from || !this.lift(from, d);
            if (from && plain) (this.toChapter(from.chapter), this.setStep(from.step));
            this.pull = { d, plain };
          }
          if (!this.pull.plain) this.leaf.at(Math.abs(x) / width());
        },
        release: () => {
          if (this.pull && !this.pull.plain) this.leaf.go(false);
          this.pull = null;
        },
        commit: (d) => {
          const held = this.pull && !this.pull.plain;
          this.pull = null;
          if (!held) return void this.turn(way(d));
          this.leaf.go(true);
          this.look();
        },
      },
    });
  }
  /** Pages: there's one that way. */
  canTurn(d: 1 | -1) {
    const p = this.parts[this.cur];
    return (
      !!this.parts[this.cur + d] || (p?.state === "in" && (d < 0 ? this.step > 0 : this.step < this.screens(p) - 1))
    );
  }
  /** A screen or some lines down (or up), softly. Added to where the page is on each frame: a chapter that
   *  comes in above meanwhile moves it too. */
  scroll(how: "line" | "screen", d: 1 | -1) {
    if (this.paged()) return this.turn(d);
    const s = this.scroller;
    let left = d * (how === "line" ? 56 : Math.max(80, s.clientHeight - 70));
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return void (s.scrollTop += left);
    const mine = ++this.gliding;
    const go = () => {
      if (mine !== this.gliding || this.closed) return;
      const by = Math.abs(left) < 4 ? left : left * 0.34;
      s.scrollTop += by;
      left -= by;
      if (left) requestAnimationFrame(go);
    };
    go();
  }
  async toEnd() {
    const last = this.parts.length - 1;
    await this.goTo(last, { last: true });
    if (!this.paged()) this.scroller.scrollTop = this.scroller.scrollHeight;
  }

  /* ---------- "Pages 61–62 of 160" ---------- */

  /** The pages on the screen and all of them; `sure` once every chapter was counted. */
  pages() {
    const p = this.parts[this.cur];
    if (p?.state === "in") this.counts[this.cur] = this.screens(p);
    let [steps, bytes] = [0, 0];
    this.counts.forEach((n, i) => ((steps += n), (bytes += this.meta.chapters[i].size)));
    const per = steps / Math.max(1, bytes);
    let sure = true;
    const of = this.meta.chapters.map(
      (c, i) => this.counts[i] ?? ((sure = false), Math.max(1, Math.round(c.size * per))),
    );
    const { n } = this.geo;
    const before = of.slice(0, this.cur).reduce((a, b) => a + b, 0) + this.step;
    return { from: before * n + 1, to: (before + 1) * n, total: of.reduce((a, b) => a + b, 0) * n, sure };
  }
  /** Two pages side by side. */
  get two() {
    return this.paged() && this.geo.n > 1;
  }
  private recount() {
    this.counts = [];
    const mine = ++this.counting;
    clearTimeout(this.countSoon);
    if (!this.paged() || this.meta.chapters.reduce((s, c) => s + c.size, 0) > COUNT_MAX) return;
    this.countSoon = window.setTimeout(() => void this.count(mine), 400);
  }
  /** Each chapter is laid out out of sight, one at a time, only to see how many pages it takes. */
  private async count(mine: number) {
    await this.doc.fonts.ready;
    for (let i = 0; i < this.parts.length; i++) {
      if (this.counts[i]) continue;
      const got = await this.made(i);
      if (this.closed || mine !== this.counting) return;
      const el = this.blank(0);
      el.className = "count";
      el.attachShadow({ mode: "open" }).append(got.dom);
      this.box.append(el);
      this.counts[i] = this.screens({ el } as Part);
      el.remove();
      await new Promise((ok) => setTimeout(ok));
      if (mine !== this.counting) return;
    }
    if (!this.closed) this.on.moved();
  }
  /** Starts counting once the first page shows. */
  counted() {
    this.recount();
  }

  /* ---------- find ---------- */

  private async words1(i: number) {
    let t = this.texts.get(i);
    if (!t) {
      const { path, piece } = this.meta.chapters[i];
      const src = piece ? "" : await this.text(path).catch(() => "");
      t = { text: piece || src ? flat(piece?.body ?? this.top(parse(src))).text : "", nodes: [] };
      this.texts.set(i, t);
    }
    return t.text;
  }
  /** Every place `q` is in the book, in its order. `go`: false once it's no longer wanted. */
  async find(q: string, go: () => boolean): Promise<Hit[]> {
    const re = pattern(q);
    const out: Hit[] = [];
    if (!re) return out;
    let t = performance.now();
    for (let i = 0; i < this.meta.chapters.length && out.length < HITS_MAX; i++) {
      const text = await this.words1(i);
      if (!go()) return [];
      re.lastIndex = 0;
      for (let m = re.exec(text); m && out.length < HITS_MAX; m = re.exec(text)) {
        const [from, to] = [m.index, m.index + m[0].length];
        const near = (s: string) => s.replace(/\s+/g, " ").replaceAll("\u00ad", "");
        const before = near(text.slice(Math.max(0, from - 28), from));
        out.push({
          chapter: i,
          from,
          to,
          before: from > 28 ? before.replace(/^\S*\s/, "") : before.trimStart(),
          words: near(m[0]),
          after: near(text.slice(to, to + 60)),
        });
      }
      if (performance.now() - t > 30) (await new Promise((ok) => setTimeout(ok)), (t = performance.now()));
    }
    return go() ? out : [];
  }
  private flats = new WeakMap<Element, Flat>();
  private rangeOf(h: Hit, el = this.parts[h.chapter].el) {
    const body = el.shadowRoot?.querySelector(".nx-body");
    if (!body) return null;
    let f = this.flats.get(body);
    if (!f) this.flats.set(body, (f = flat(body)));
    const at = (n: number, end: boolean) => {
      let [a, b] = [0, f.nodes.length - 1];
      while (a < b) {
        const m = (a + b + 1) >> 1;
        if (end ? f.nodes[m].from < n : f.nodes[m].from <= n) a = m;
        else b = m - 1;
      }
      const { node, from } = f.nodes[a];
      return [node, Math.min(node.length, Math.max(0, n - from))] as const;
    };
    if (!f.nodes.length) return null;
    const r = this.doc.createRange();
    r.setStart(...at(h.from, false));
    r.setEnd(...at(h.to, true));
    return r;
  }
  mark(hits: Hit[], now: number) {
    this.hits = hits;
    this.now = now;
    this.paint();
  }
  /** Colors what was found in the chapters laid out. */
  private paint() {
    const w = this.el.contentWindow as unknown as {
      CSS?: { highlights?: Map<string, unknown> };
      Highlight?: new (...r: Range[]) => unknown;
    } | null;
    const all = w?.CSS?.highlights;
    if (!all || !w?.Highlight) return;
    all.delete("nx-find");
    all.delete("nx-now");
    // In the copies a turn is drawn with too, unless there are so many that it would show.
    const copies = this.hits.length > 500 ? [] : this.leaf.all;
    const els = (i: number) => [
      ...(this.parts[i]?.state === "in" ? [this.parts[i].el] : []),
      ...copies.filter((c) => c.chapter === i).map((c) => c.el),
    ];
    const near = new Map(this.parts.map((_, i) => [i, els(i)] as const).filter(([, e]) => e.length));
    const ranges = (hits: Hit[]) =>
      hits.flatMap((h) => (near.get(h.chapter) ?? []).map((el) => this.rangeOf(h, el))).filter((r): r is Range => !!r);
    const rest = ranges(this.hits.filter((_, i) => i !== this.now));
    if (rest.length) all.set("nx-find", new w.Highlight(...rest));
    const at = ranges(this.hits.slice(this.now, this.now + 1));
    if (this.now >= 0 && at.length) all.set("nx-now", new w.Highlight(...at));
  }

  close() {
    this.closed = true;
    this.unbind();
    clearTimeout(this.copySoon);
    this.counting++;
    clearTimeout(this.countSoon);
    cancelAnimationFrame(this.due);
    this.grown.disconnect();
    this.frame.disconnect();
    void invoke("epub_close", { id: this.meta.id }).catch(() => {});
    this.el.remove();
  }
}

/** A fixed page's own size, as it says it. */
function pageSize(doc: Document) {
  const v = doc.querySelector('meta[name="viewport"]')?.getAttribute("content") ?? "";
  const n = (k: string) => Number(new RegExp(`${k}\\s*[=:]\\s*([\\d.]+)`, "i").exec(v)?.[1]) || 0;
  if (n("width") && n("height")) return { w: n("width"), h: n("height") };
  const [, , w, h] = (doc.querySelector("svg")?.getAttribute("viewBox") ?? "").split(/[\s,]+/).map(Number);
  return w > 0 && h > 0 ? { w, h } : { w: 0, h: 0 };
}
