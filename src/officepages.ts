// Changing a Word document's paragraphs and a deck's slides on the pages themselves (design O17):
// point at a text and it's outlined, click and it becomes a field in its own fonts, sizes and
// colors; the format bar acts on what's selected in it. One field at a time: clicking elsewhere,
// ⌘↵ or a save puts it into the document as one step of undo, Esc drops it. Also the slides'
// order (their column), notes and pictures. What an act does to the file is officetext.rs's.
//
// The page viewer draws glyphs and knows no paragraphs: where they are comes from the backend
// (`office_edit_places`), their look from the page's own drawing (`runsOf`).

import { open as pickFile } from "@tauri-apps/plugin-dialog";
import type { DisplayList } from "amba-office-render";
import { icon } from "./icons";
import { b, drop, FONTS, openPalette, SEP, SIZES } from "./officebar";
import type { Box4, Editing, EmptyAt, Look, Mark, ParaAt, PictureAt, Places, Spot, TextAct } from "./officeedit";
import type { OfficeView } from "./officeview";
import { openMenu, type MenuItem } from "./popover";
import { IS_MAC, toast } from "./util";

const MOD = IS_MAC ? "⌘" : "Ctrl+";
/** Shown for a line break inside a paragraph, before the new line: ↵ alone starts a new paragraph. */
const BR = "\u21b5";

/** The format bar over a document or a deck. */
export const textBar = (
  kind: "word" | "slides",
) => `<div class="ox-fmt" data-bar role="toolbar" aria-label="Format" hidden>
  ${kind === "word" ? `<button type="button" class="ox-pick" data-f="style" title="Paragraph style" style="width:112px"${drop}><span></span>${icon("chevDown")}</button>` : ""}
  <button type="button" class="ox-pick" data-f="font" title="Font" style="width:112px"${drop}><span></span>${icon("chevDown")}</button>
  <button type="button" class="ox-pick" data-f="size" title="Font size" style="width:50px"${drop}><span></span>${icon("chevDown")}</button>
  ${b("bold", "<b>B</b>", `Bold (${MOD}B)`)}${b("italic", "<i>I</i>", `Italic (${MOD}I)`)}${b("underline", "<u>U</u>", `Underline (${MOD}U)`)}${b("strike", "<s>S</s>", "Strikethrough")}
  ${b("color", '<span class="ox-ink">A</span>', "Text color", drop)}${kind === "word" ? b("highlight", `<span class="ox-ink">${icon("bucketFill")}</span>`, "Highlight", drop) : ""}${SEP}
  ${b("align", icon("alignLeft"), "Alignment", drop)}${b("bullet", icon("list"), "Bullets")}${kind === "word" ? b("number", "<small>1.<br>2.</small>", "Numbering") : ""}
  ${kind === "slides" ? `${SEP}<button type="button" class="ox-pick" data-f="slide" title="This slide"${drop}><span>Slide</span>${icon("chevDown")}</button>` : ""}
  <span class="ox-clickhint">Click a text to change it</span>
</div>`;

const chars = (s: string) => [...s].length;

/* ---------- the look of a text, from the page's drawing ---------- */

type Run = {
  text: string;
  x: number;
  y: number;
  /** These two follow the zoom: set apart from `css`. */
  size: number;
  gap: number;
  css: string;
  underline?: boolean;
  strike?: boolean;
};

/** The glyph runs of a page whose baseline is inside `box`, top to bottom. */
function runsOf(list: DisplayList, box: Box4): Run[] {
  type M = [number, number, number, number, number, number];
  let m: M = [1, 0, 0, 1, 0, 0];
  const stack: (M | null)[] = [];
  const out: Run[] = [];
  const bars: { x: number; y: number; w: number }[] = [];
  const at = (x: number, y: number) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  for (const it of list.items) {
    if (it.kind === "pushTransform") {
      stack.push(m);
      const t = it.transform as unknown as M | Record<string, number>;
      const [a, b2, c, d, e, f] = Array.isArray(t) ? t : [t.a, t.b, t.c, t.d, t.e, t.f];
      m = [
        m[0] * a + m[2] * b2,
        m[1] * a + m[3] * b2,
        m[0] * c + m[2] * d,
        m[1] * c + m[3] * d,
        m[0] * e + m[2] * f + m[4],
        m[1] * e + m[3] * f + m[5],
      ];
    } else if (it.kind.startsWith("push")) stack.push(null);
    else if (it.kind === "pop") m = stack.pop() ?? m;
    else if (it.kind === "fillRect" && it.rect.h < 4 && it.rect.w > 1) {
      const [x, y] = at(it.rect.x, it.rect.y);
      bars.push({ x, y, w: it.rect.w });
    } else if (it.kind === "glyphs") {
      const [x, y] = at(it.x, it.y);
      if (x < box[0] - 40 || x > box[0] + box[2] + 2 || y < box[1] - 1 || y > box[1] + box[3] + 1) continue;
      const f = list.fonts[it.font];
      const c = it.color >>> 0;
      out.push({
        text: it.text,
        x,
        y,
        size: it.size * Math.hypot(m[0], m[1]),
        gap: it.letterSpacing * Math.hypot(m[0], m[1]),
        css: `font-family:"${f.family.replace(/["\\]/g, "")}";font-weight:${f.weight};font-style:${f.italic ? "italic" : "normal"};color:#${(c >>> 8).toString(16).padStart(6, "0")}`,
      });
    }
  }
  for (const r of out)
    for (const l of bars) {
      if (r.x < l.x - 1 || r.x > l.x + l.w - 0.5) continue;
      if (l.y > r.y && l.y < r.y + r.size * 0.3) r.underline = true;
      if (l.y < r.y - r.size * 0.15 && l.y > r.y - r.size * 0.45) r.strike = true;
    }
  return out.sort((a, z) => (Math.abs(a.y - z.y) > 1 ? a.y - z.y : a.x - z.x));
}

/** Which run draws each character of `text`; a run that isn't its text (a bullet) is left out. */
function dress(text: string, runs: Run[]): { of: (Run | null)[]; used: Run[] } {
  const of: (Run | null)[] = Array(text.length).fill(null);
  const used: Run[] = [];
  const low = text.toLowerCase();
  let pos = 0;
  for (const r of runs) {
    const t = r.text.trim().toLowerCase();
    if (!t) continue;
    const i = low.indexOf(t, pos);
    // Only white space may be between: anything else is another text's run.
    if (i < 0 || /[^\s\u21b5]/.test(text.slice(pos, i))) continue;
    for (let k = i; k < i + t.length; k++) of[k] = r;
    pos = i + t.length;
    used.push(r);
  }
  // Spaces and what wasn't found look like what's before them.
  let last = of.find(Boolean) ?? null;
  for (let i = 0; i < of.length; i++) last = of[i] ??= last;
  return { of, used };
}

/** The look of a text with nothing drawn yet. */
function plain(l: Look | null) {
  const font = l?.font ? `font-family:"${l.font.replace(/["\\;]/g, "")}",sans-serif;` : "";
  const color = l?.color && /^[0-9a-f]{6}$/i.test(l.color) ? `#${l.color}` : "#000";
  return `${font}color:${color};font-weight:${l?.bold ? 700 : 400};font-style:${l?.italic ? "italic" : "normal"}`;
}

/* ---------- the field ---------- */

/** What the field is about: a paragraph, a shape's or a cell's text, an empty placeholder. */
type At =
  | { kind: "para"; page: number; para: ParaAt }
  | { kind: "body"; page: number; shape: number; cell: [number, number] | null; rect: Box4; lines: Box4 }
  | { kind: "empty"; page: number; hole: EmptyAt };
type Hit = At | { kind: "picture"; page: number; pic: PictureAt };

const rectOf = (h: Hit): Box4 =>
  h.kind === "para" ? h.para.rect : h.kind === "empty" ? h.hole.rect : h.kind === "picture" ? h.pic.rect : h.rect;

/** A selection in the field, in characters of its text. */
type Sel = { from: number; to: number };

class Field {
  readonly el = document.createElement("div");
  /** What it started with, as shown. */
  private first: string;
  look: Look | null = null;
  busy = false;
  /** Box of the text on the page, and its first baseline (points). */
  private left: number;
  private width: number;
  private top: number;
  private tall: number;

  constructor(
    readonly at: At,
    /** One string per paragraph. */
    readonly was: string[],
    /** The line break inside a paragraph, as the backend writes it. */
    private lb: string,
    list: DisplayList | null,
    ground: string,
    look: Look | null,
  ) {
    const align = look?.align ?? null;
    this.first = was.map((t) => t.replaceAll(lb, `${BR}\n`)).join("\n");
    const rect = at.kind === "body" ? at.lines : rectOf(at);
    const { of, used } = dress(this.first, list ? runsOf(list, rect) : []);
    const main = used[0] ?? null;
    const size = main?.size ?? look?.size ?? (at.kind === "empty" ? (at.hole.size ?? 18) : 11);
    // One line to the next: the drawing's, or the usual one.
    const ys = [...new Set(used.map((r) => Math.round(r.y * 10) / 10))].sort((a, z) => a - z);
    const gaps = ys
      .slice(1)
      .map((y, i) => y - ys[i])
      .sort((a, z) => a - z);
    const line = gaps.length ? gaps[gaps.length >> 1] : Math.max(size * 1.17, Math.min(rect[3], size * 1.6));
    // Where a cell's own edges are isn't known, only where its text starts.
    const mid = (align === "center" || align === "right") && !(at.kind === "body" && at.cell);
    const box = at.kind === "body" && mid ? at.rect : rect;
    const x =
      mid || !used.length ? ((at.kind === "para" ? at.para.textX : null) ?? box[0]) : Math.min(...used.map((r) => r.x));
    this.left = x;
    const outer = at.kind === "body" ? at.rect : rect;
    this.width = Math.max(size * 2, outer[0] + outer[2] - x);
    // Text sits in the middle of its line's height; ~0.35 em is half of an x-height's way down.
    this.top = used.length ? ys[0] - line / 2 - size * 0.35 : rect[1];
    this.tall = Math.max(line, rect[1] + rect[3] - this.top);
    const el = this.el;
    el.className = "ox-tbox";
    el.setAttribute("role", "textbox");
    el.setAttribute("aria-multiline", "true");
    el.setAttribute("aria-label", at.kind === "para" ? "Paragraph text" : "Slide text");
    el.contentEditable = "plaintext-only";
    // Older engines know only "true": what's pasted is made plain anyway.
    if (el.contentEditable !== "plaintext-only") el.contentEditable = "true";
    el.spellcheck = false;
    el.style.cssText = `${main?.css ?? plain(look)};font-size:calc(${size}px * var(--z));line-height:calc(${line}px * var(--z));background:${ground};text-align:${mid || align === "justify" ? align : "left"}`;
    // One span per look.
    for (let i = 0; i < this.first.length;) {
      let j = i + 1;
      while (j < this.first.length && of[j] === of[i]) j++;
      const r = of[i];
      const s = document.createElement("span");
      s.textContent = this.first.slice(i, j);
      if (r)
        s.style.cssText = `${r.css};font-size:calc(${r.size}px * var(--z));letter-spacing:calc(${r.gap}px * var(--z));text-decoration:${[r.underline && "underline", r.strike && "line-through"].filter(Boolean).join(" ") || "none"}`;
      el.append(s);
      i = j;
    }
    // The last line shows even when it's empty; never part of the text.
    el.append(document.createElement("br"));
  }

  /** Its place on screen: `page` is the page's box, `z` px per point. */
  place(page: DOMRect | null, host: DOMRect, z: number) {
    this.el.style.visibility = page ? "" : "hidden";
    if (!page) return;
    this.el.style.setProperty("--z", String(z));
    this.el.style.left = `${page.left - host.left + this.left * z - 2}px`;
    this.el.style.top = `${page.top - host.top + this.top * z}px`;
    this.el.style.width = `${this.width * z + 4}px`;
    this.el.style.minHeight = `${this.tall * z}px`;
  }

  /** The text as shown, from its start to `end` (all of it: null). */
  private shown(end: { node: Node; offset: number } | null = null): string {
    let out = "";
    const range = document.createRange();
    range.selectNodeContents(this.el);
    if (end) range.setEnd(end.node, end.offset);
    const bits = range.cloneContents();
    const walk = document.createTreeWalker(bits, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    let br = 0;
    while (walk.nextNode()) {
      const n = walk.currentNode;
      if (n.nodeName === "BR") (br++, (out += "\n"));
      else if (n.nodeType === Node.TEXT_NODE) out += n.textContent ?? "";
      else if (n.nodeName === "DIV" && out && !out.endsWith("\n")) out += "\n";
    }
    // The one at the end is ours.
    if (!end && br && this.el.lastChild?.nodeName === "BR") out = out.slice(0, -1);
    return out.replaceAll("\u00a0", (c) => (this.first.includes(c) ? c : " ")).replaceAll("\r", "");
  }
  /** The paragraphs of it. */
  private cut(t: string) {
    return t
      .replaceAll(`${BR}\n`, "\0")
      .replaceAll(BR, "")
      .split("\n")
      .map((l) => l.replaceAll("\0", this.lb));
  }
  text() {
    return this.cut(this.shown());
  }
  get changed() {
    return this.shown() !== this.first;
  }

  /** What's selected, as characters of the text shown. */
  sel(): Sel {
    const s = getSelection();
    if (!s?.rangeCount || !this.el.contains(s.anchorNode)) return { from: 0, to: 0 };
    const r = s.getRangeAt(0);
    return {
      from: this.shown({ node: r.startContainer, offset: r.startOffset }).length,
      to: this.shown({ node: r.endContainer, offset: r.endOffset }).length,
    };
  }
  /** A place in the text shown as (paragraph, character). */
  mark(i: number): Mark {
    const lines = this.cut(this.shown().slice(0, i));
    return [lines.length - 1, chars(lines[lines.length - 1])];
  }
  select({ from, to }: Sel) {
    const find = (i: number): [Node, number] => {
      const walk = document.createTreeWalker(this.el, NodeFilter.SHOW_TEXT);
      let last: Node | null = null;
      while (walk.nextNode()) {
        last = walk.currentNode;
        const n = last.textContent!.length;
        if (i <= n) return [last, i];
        i -= n;
      }
      return last ? [last, last.textContent!.length] : [this.el, 0];
    };
    const r = document.createRange();
    r.setStart(...find(from));
    r.setEnd(...find(to));
    this.el.focus({ preventScroll: true });
    const s = getSelection();
    s?.removeAllRanges();
    s?.addRange(r);
  }
  /** The caret to the point clicked. */
  caretAt(x: number, y: number) {
    this.el.focus({ preventScroll: true });
    const r = document.caretRangeFromPoint?.(x, y);
    if (!r || !this.el.contains(r.startContainer)) return this.select({ from: 1e9, to: 1e9 });
    const s = getSelection();
    s?.removeAllRanges();
    s?.addRange(r);
  }
}

/* ---------- the layer over the pages ---------- */

export class PageText {
  private field: Field | null = null;
  private hot: Hit | null = null;
  private outline = document.createElement("div");
  /** Places by page, of the document as it is now. */
  private places = new Map<number, Promise<Places | null>>();
  /** Bumped by each change of the document, and each field opened: a slower answer is dropped. */
  private turn = 0;
  private rev = 0;
  private lookTimer = 0;
  private noteTimer = 0;
  /** The slide the notes field is about, and what it said. */
  private note: { slide: number; was: string } | null = null;
  private off = new AbortController();
  private working: Promise<unknown> = Promise.resolve();

  constructor(
    private el: HTMLElement,
    private view: () => OfficeView,
    private edit: Editing,
    /** The slide or page in the middle of the window. */
    private page: () => number,
  ) {
    const signal = this.off.signal;
    const doc = this.doc;
    this.outline.className = "ox-mark";
    this.outline.hidden = true;
    doc.append(this.outline);
    doc.classList.add("texting");
    let down: { x: number; y: number } | null = null;
    let frame = 0;
    doc.addEventListener(
      "pointermove",
      (ev) => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => void this.point(ev));
      },
      { signal },
    );
    doc.addEventListener("pointerleave", () => this.mark(null), { signal });
    // The viewer's own selection starts on mousedown: a drag still selects, to copy.
    doc.addEventListener(
      "pointerdown",
      (ev) => (down = ev.button === 0 && !doc.matches(".pan-ready") ? { x: ev.clientX, y: ev.clientY } : null),
      { signal, capture: true },
    );
    doc.addEventListener(
      "click",
      (ev) => {
        const d = down;
        if (!d || Math.hypot(ev.clientX - d.x, ev.clientY - d.y) > 4 || this.inField(ev.target)) return;
        void this.click(ev.clientX, ev.clientY);
      },
      { signal },
    );
    doc.addEventListener("dblclick", (ev) => this.hot?.kind === "picture" && this.menu(ev), { signal });
    doc.addEventListener("contextmenu", (ev) => !this.inField(ev.target) && this.menu(ev), { signal });
    // Anything pressed outside the field and the bar: what's typed goes in.
    document.addEventListener(
      "pointerdown",
      (ev) => {
        const t = ev.target as Element;
        if (this.field && !this.inField(t) && !t.closest(".ox-fmt, .ox-pal, #pop, dialog, .ox-doc")) void this.commit();
      },
      { signal, capture: true },
    );
    document.addEventListener("selectionchange", () => this.readLook(), { signal });
    const bar = this.bar;
    bar.hidden = false;
    bar.addEventListener("mousedown", (ev) => ev.preventDefault(), { signal });
    bar.addEventListener(
      "click",
      (ev) => {
        const x = (ev.target as Element).closest<HTMLElement>("[data-f]");
        if (!x) return;
        ev.stopPropagation();
        this.press(x.dataset.f!, x);
      },
      { signal },
    );
    const notes = this.notes;
    if (notes) {
      notes.parentElement!.hidden = false;
      notes.addEventListener("blur", () => void this.commitNotes(), { signal });
      notes.addEventListener(
        "keydown",
        (ev) => {
          if (ev.key === "Escape") (ev.preventDefault(), (notes.value = this.note?.was ?? ""), notes.blur());
          ev.stopPropagation();
        },
        { signal },
      );
      this.wireThumbs(signal);
    }
    this.showLook(null);
    this.changed();
  }

  private get doc() {
    return this.el.querySelector<HTMLElement>(".ox-doc")!;
  }
  private get bar() {
    return this.el.querySelector<HTMLElement>(".ox-fmt")!;
  }
  private get notes() {
    return this.el.querySelector<HTMLTextAreaElement>(".ox-notes textarea");
  }
  private get slides() {
    return this.view().kind === "slides";
  }
  private inField(t: EventTarget | null) {
    return !!this.field?.el.contains(t as Node);
  }

  /** Something typed isn't in the document yet. */
  get unsaved() {
    return !!this.field?.changed || (!!this.notes && !!this.note && this.notes.value !== this.note.was);
  }

  /** The document is another one now (an edit, undo): its places are asked again. */
  changed() {
    this.turn++;
    this.rev++;
    this.places.clear();
    this.mark(null);
    this.shown(this.page());
  }

  /** Page or slide `i` is the one looked at: its notes, and how many pages there are. */
  shown(i: number) {
    void this.at(i).then((p) => {
      if (p?.kind === "word") this.view().countPages(p.pages);
    });
    if (!this.notes) return;
    if (this.note && this.note.slide !== i) void this.commitNotes();
    clearTimeout(this.noteTimer);
    const rev = this.rev;
    this.noteTimer = window.setTimeout(async () => {
      const p = await this.at(i);
      const n = this.notes;
      if (!n || p?.kind !== "slides" || rev !== this.rev || document.activeElement === n) return;
      this.note = { slide: i, was: p.notes };
      n.value = p.notes;
    }, 60);
  }

  private at(page: number): Promise<Places | null> {
    let p = this.places.get(page);
    if (!p) this.places.set(page, (p = this.edit.places(page).then(widen, () => null)));
    return p;
  }

  private pageBox(i: number): DOMRect | null {
    const p = this.view().pages?.element.querySelector(`.amba-page[data-page="${i}"]`);
    return p?.getBoundingClientRect() ?? null;
  }
  private get z() {
    return this.view().pages?.zoom() ?? 1;
  }

  /** The pages scrolled or their zoom changed. */
  draw() {
    const host = this.doc.getBoundingClientRect();
    // While the pages are read again after an edit, the field stays where it is.
    if (this.field && !this.view().covered) this.field.place(this.pageBox(this.field.at.page), host, this.z);
    this.mark(this.hot);
  }

  private mark(h: Hit | null) {
    this.hot = h;
    const page = h && this.pageBox(h.page);
    const o = this.outline;
    o.hidden = !page || (!!this.field && this.field.at.kind === h!.kind && same(this.field.at, h!));
    if (!page || !h) return;
    const host = this.doc.getBoundingClientRect();
    const [x, y, w, t] = rectOf(h);
    const z = this.z;
    o.style.cssText = `left:${page.left - host.left + x * z - 3}px;top:${page.top - host.top + y * z - 2}px;width:${w * z + 6}px;height:${t * z + 4}px`;
    o.classList.toggle("pic", h.kind === "picture");
    o.textContent = h.kind === "empty" ? `Click to add ${h.hole.role === "body" ? "text" : `a ${h.hole.role}`}` : "";
  }

  /** What's under a point of the screen. */
  private async hit(x: number, y: number): Promise<Hit | null> {
    const el = document
      .elementsFromPoint(x, y)
      .map((e) => e.closest<HTMLElement>(".amba-page"))
      .find(Boolean);
    if (!el) return null;
    const page = Number(el.dataset.page);
    const r = el.getBoundingClientRect();
    const [px, py] = [(x - r.left) / this.z, (y - r.top) / this.z];
    const p = await this.at(page);
    if (!p) return null;
    const all: Hit[] =
      p.kind === "word"
        ? p.paras.map((para) => ({ kind: "para", page, para }))
        : [
            ...p.pictures.map((pic): Hit => ({ kind: "picture", page, pic })),
            ...p.empty.map((hole): Hit => ({ kind: "empty", page, hole })),
            ...p.bodies.map((bd): Hit => ({ kind: "body", page, ...bd })),
          ];
    // The smallest one there: a caption over a picture, a cell in its table.
    const area = (h: Hit) => rectOf(h)[2] * rectOf(h)[3];
    return (
      all
        .filter((h) => {
          const [l, t, w, k] = rectOf(h);
          return px >= l - 2 && px <= l + w + 2 && py >= t - 1 && py <= t + k + 1;
        })
        .sort((a, z) => area(a) - area(z))[0] ?? null
    );
  }

  private async point(ev: PointerEvent) {
    if (ev.buttons || this.inField(ev.target)) return this.mark(null);
    const turn = this.turn;
    const h = await this.hit(ev.clientX, ev.clientY);
    if (turn === this.turn) this.mark(h);
  }

  private async click(x: number, y: number) {
    // What was typed before goes in first; the page may move a little under the pointer.
    if (!(await this.commit())) return;
    await this.view().settled();
    const h = await this.hit(x, y);
    if (!h) return;
    if (h.kind === "picture") return this.mark(h);
    await this.open(h, (f) => f.caretAt(x, y));
  }

  /* ---------- the field ---------- */

  private spot(at: At): Spot | null {
    if (at.kind === "para") return { p: at.para.p, was: at.para.text };
    if (at.kind === "body") return { slide: at.page + 1, shape: at.shape, cell: at.cell };
    return at.hole.shape === null ? null : { slide: at.page + 1, shape: at.hole.shape, cell: null };
  }

  private async open(at: At, then: (f: Field) => void) {
    const turn = ++this.turn;
    await this.view().settled();
    if (turn !== this.turn) return;
    const spot = this.spot(at);
    let was = [""];
    let look: Look | null = null;
    let list: DisplayList | null = null;
    try {
      const [r, l] = await Promise.all([
        spot ? this.edit.read(spot) : null,
        this.view()
          .pageList(at.page)
          .catch(() => null),
      ]);
      if (turn !== this.turn) return;
      if (r?.locked) return toast(r.locked, true);
      if (r) [was, look] = [r.text, r.format];
      list = l;
    } catch (e) {
      return toast(String(e).replace(/^Error: /, ""), true);
    }
    this.close();
    // A placeholder that has a shape is an ordinary text, still empty.
    const f = new Field(at, was, this.slides ? "\v" : "\n", list, this.ground(at), look);
    this.field = f;
    f.look = look;
    f.el.addEventListener("keydown", (ev) => this.key(ev, f));
    f.el.addEventListener("paste", (ev) => {
      ev.preventDefault();
      const t = ev.clipboardData?.getData("text/plain").replace(/\r\n?/g, "\n").replace(/\n$/, "") ?? "";
      t.split("\n").forEach((l, i) => {
        if (i) document.execCommand("insertLineBreak");
        if (l) document.execCommand("insertText", false, l);
      });
    });
    f.el.addEventListener("input", () => {
      if (f.el.lastChild?.nodeName !== "BR") f.el.append(document.createElement("br"));
    });
    this.doc.append(f.el);
    this.draw();
    this.showLook(look);
    then(f);
    this.readLook(0);
  }

  private close() {
    this.field?.el.remove();
    this.field = null;
    this.showLook(null);
  }

  /** The page's color beside the text: the field covers the words drawn under it. */
  private ground(at: At): string {
    const c = this.view().pages?.element.querySelector<HTMLCanvasElement>(`.amba-page[data-page="${at.page}"] canvas`);
    const ctx = c?.getContext("2d");
    if (!c || !ctx || !c.offsetWidth) return "#fff";
    const [x, y, w] = at.kind === "body" ? at.lines : rectOf(at);
    const k = (this.z * c.width) / c.offsetWidth;
    try {
      const d = ctx.getImageData(Math.max(0, (x + w) * k - 2), Math.max(0, y * k + 1), 1, 1).data;
      return d[3] ? `rgb(${d[0]} ${d[1]} ${d[2]})` : "#fff";
    } catch {
      return "#fff";
    }
  }

  private act(f: Field, part: { from?: Mark; to?: Mark; look?: Record<string, unknown> } = {}): TextAct | null {
    const { at, was } = f;
    const text = f.text();
    if (at.kind === "para") return { do: "para", p: at.para.p, was: at.para.text, text, ...part };
    if (at.kind === "body")
      return { do: "body", slide: at.page + 1, shape: at.shape, cell: at.cell, was, text, ...part };
    const { shape, phType, idx } = at.hole;
    if (shape !== null) return { do: "body", slide: at.page + 1, shape, cell: null, was, text, ...part };
    return text.join("") ? { do: "fill", slide: at.page + 1, phType, idx, text } : null;
  }

  /** Runs one act while the field waits. False when it was refused: the field stays, with its text. */
  private async run(f: Field | null, act: TextAct): Promise<boolean> {
    if (f) {
      if (f.busy) return false;
      f.busy = true;
      f.el.classList.add("busy");
    }
    const go = this.edit.text(act);
    this.working = go;
    const r = await go;
    if (f) {
      f.busy = false;
      f.el.classList.remove("busy");
    }
    return !!r;
  }

  /** What's typed goes into the document. False when it couldn't: it's still in the field. */
  async commit(): Promise<boolean> {
    await this.commitNotes();
    const f = this.field;
    if (!f) return true;
    if (f.busy) return (await this.working, this.field !== f || !f.changed);
    const act = f.changed ? this.act(f) : null;
    if (act && !(await this.run(f, act))) {
      if (this.field === f) f.el.focus({ preventScroll: true });
      return false;
    }
    if (this.field === f) this.close();
    return true;
  }

  private key(ev: KeyboardEvent, f: Field) {
    const mod = IS_MAC ? ev.metaKey : ev.ctrlKey;
    const k = ev.key.toLowerCase();
    const mine = (go: () => unknown) => (ev.preventDefault(), ev.stopPropagation(), void go());
    if (f.busy && !mod) return mine(() => {});
    if (ev.isComposing) return ev.stopPropagation();
    if (ev.key === "Escape") return mine(() => (this.close(), this.view().focus()));
    if (ev.key === "Enter") {
      if (mod) return mine(async () => (await this.commit()) && this.view().focus());
      if (!ev.shiftKey) return mine(() => document.execCommand("insertLineBreak"));
      if (!this.slides) return mine(() => toast("NoExplorer can't add a line break here: ↵ starts a new paragraph"));
      return mine(() => {
        document.execCommand("insertText", false, BR);
        document.execCommand("insertLineBreak");
      });
    }
    if (ev.key === "Tab")
      return mine(() => (this.slides ? this.commit() : document.execCommand("insertText", false, "\t")));
    if (mod && k === "a") return mine(() => f.select({ from: 0, to: 1e9 }));
    if (mod && !ev.altKey && !ev.shiftKey && ["b", "i", "u"].includes(k))
      return mine(() => this.press({ b: "bold", i: "italic", u: "underline" }[k]!, this.bar));
    if (f.at.kind !== "para" || mod || ev.altKey || ev.shiftKey) return;
    // A caret going out of the paragraph goes into the next one, as if the page were one text.
    const s = f.sel();
    if (s.from !== s.to) return;
    const end = f.text().join("\n").length;
    if (ev.key === "Backspace" && s.from === 0) return mine(() => this.join(f));
    if (s.from === 0 && (ev.key === "ArrowUp" || ev.key === "ArrowLeft")) return mine(() => this.go(f, -1));
    if (s.from >= end && (ev.key === "ArrowDown" || ev.key === "ArrowRight")) return mine(() => this.go(f, 1));
  }

  /** The paragraph `d` after this one, when it's drawn on this page or the one beside. */
  private async go(f: Field, d: 1 | -1) {
    if (f.at.kind !== "para") return;
    // New paragraphs typed here come before the next one.
    const p = f.at.para.p + (d > 0 ? f.text().length : -1);
    const page = f.at.page;
    if (!(await this.commit())) return;
    await this.goTo(p, [page, page + d], (x) => x.select(d > 0 ? { from: 0, to: 0 } : { from: 1e9, to: 1e9 }));
  }
  private async goTo(p: number, pages: number[], then: (f: Field) => void) {
    for (const page of pages) {
      const at = page < 0 ? null : await this.at(page);
      const para = at?.kind === "word" ? at.paras.find((x) => x.p === p) : null;
      if (!para) continue;
      await this.open({ kind: "para", page, para }, then);
      this.field?.el.scrollIntoView({ block: "nearest" });
      this.draw();
      return;
    }
  }

  /** ⌫ at the start: this paragraph goes on the end of the one before. */
  private async join(f: Field) {
    if (f.at.kind !== "para") return;
    const { p, text: was } = f.at.para;
    const page = f.at.page;
    const text = f.text();
    if (text.length > 1) return; // Paragraphs typed here and not in the document yet.
    let before: string | null = null;
    for (const i of [page, page - 1]) {
      const at = i < 0 ? null : await this.at(i);
      if (at?.kind === "word") before ??= at.paras.find((x) => x.p === p - 1)?.text ?? null;
    }
    if (before === null) return;
    if (!(await this.run(f, { do: "join", p, was, text: text[0] }))) return f.el.focus({ preventScroll: true });
    const caret = before.length;
    await this.goTo(p - 1, [page, page - 1], (x) => x.select({ from: caret, to: caret }));
    if (this.field === f) this.close();
  }

  /* ---------- the format bar ---------- */

  private readLook(wait = 150) {
    const f = this.field;
    if (!f || !f.el.contains(getSelection()?.anchorNode ?? null)) return;
    clearTimeout(this.lookTimer);
    this.lookTimer = window.setTimeout(async () => {
      if (this.field !== f || f.changed || f.busy) return;
      const spot = this.spot(f.at);
      const s = f.sel();
      if (!spot || s.from === s.to) return this.showLook(f.look);
      const r = await this.edit.read(spot, f.mark(s.from), f.mark(s.to)).catch(() => null);
      if (r && this.field === f && !f.changed) this.showLook(r.format);
    }, wait);
  }

  private now: Look | null = null;
  private showLook(l: Look | null) {
    this.now = l;
    const at = (n: string) => this.bar.querySelector<HTMLElement>(`[data-f="${n}"]`);
    const text = (n: string, t: string) => at(n) && (at(n)!.querySelector("span")!.textContent = t);
    const on = (n: string, v: boolean) => (
      at(n)?.classList.toggle("on", v),
      at(n)?.setAttribute("aria-pressed", String(v))
    );
    text("font", l?.font ?? "");
    text("size", l?.size ? String(l.size) : "");
    text("style", l?.styles?.find((s) => s.id === l.style)?.name ?? "");
    for (const n of ["bold", "italic", "underline", "strike"] as const) on(n, !!l?.[n]);
    on("bullet", l?.list === "bullet" || !!l?.bullet);
    on("number", l?.list === "number");
    const hex = (c?: string | null) => (c && /^[0-9a-f]{6}$/i.test(c) ? `#${c}` : "");
    at("color")?.style.setProperty("--ink", hex(l?.color) || "currentColor");
    at("highlight")?.style.setProperty("--ink", hex(l?.highlight) || "transparent");
    at("align")!.innerHTML = icon(
      l?.align === "center" ? "alignCenter" : l?.align === "right" ? "alignRight" : "alignLeft",
    );
    for (const x of this.bar.querySelectorAll<HTMLButtonElement>("[data-f]:not([data-f=slide])"))
      x.disabled = !this.field;
    this.bar.querySelector<HTMLElement>(".ox-clickhint")!.hidden = !!this.field;
  }

  /** `look` for what's selected, or the whole text when nothing is. The field opens again there. */
  private async style(look: Record<string, unknown>) {
    const f = this.field;
    if (!f || f.busy) return;
    const s = f.sel();
    const part = s.from === s.to ? {} : { from: f.mark(s.from), to: f.mark(s.to) };
    const act = this.act(f, { ...part, look });
    if (!act || act.do === "fill") return toast("Type the text first, then format it", true);
    const at = f.at;
    if (!(await this.run(f, act))) return;
    // Several paragraphs now: the one the selection starts in.
    const from = f.mark(s.from);
    const paras = f.text();
    const page = at.page;
    if (at.kind === "para") {
      const skip = paras.slice(0, from[0]).reduce((n, t) => n + t.length + 1, 0);
      const len = paras[from[0]].length;
      const to = { from: Math.min(len, s.from - skip), to: Math.min(len, s.to - skip) };
      await this.goTo(at.para.p + from[0], [page, page + 1, page - 1], (x) => x.select(to));
      if (this.field === f) this.close();
      return;
    }
    const p = await this.at(page);
    const shape = at.kind === "body" ? at.shape : at.hole.shape;
    const cell = at.kind === "body" ? at.cell : null;
    const again = p?.kind === "slides" && p.bodies.find((x) => x.shape === shape && String(x.cell) === String(cell));
    if (again) await this.open({ kind: "body", page, ...again }, (x) => x.select(s));
    else this.close();
  }

  private press(a: string, at: HTMLElement) {
    if (a === "slide") return void openMenu(at, this.slideItems(this.page()));
    const l = this.now;
    if (!this.field) return;
    const word = !this.slides;
    switch (a) {
      case "style":
        return void openMenu(
          at,
          (l?.styles ?? []).map((s) => ({
            label: s.name,
            checked: s.id === l?.style,
            run: () => this.style({ style: s.id }),
          })),
          { search: (l?.styles?.length ?? 0) > 12 ? "Find a style" : undefined },
        );
      case "font": {
        const all = l?.font && !FONTS.includes(l.font) ? [l.font, ...FONTS] : FONTS;
        return void openMenu(
          at,
          all.map((n) => ({ label: n, checked: n === l?.font, run: () => this.style({ font: n }) })),
          { search: "Find a font" },
        );
      }
      case "size":
        return void openMenu(
          at,
          SIZES.map((n) => ({
            label: String(n),
            checked: n === l?.size,
            // A slide's sizes are written in hundredths of a point.
            run: () => this.style({ size: word ? n : n * 100 }),
          })),
        );
      case "bold":
      case "italic":
      case "underline":
      case "strike":
        return void this.style({ [a]: !l?.[a] });
      case "color":
        return openPalette(
          this.el,
          at,
          word ? "Automatic" : "Black",
          (x) => void this.style({ color: x ?? (word ? "auto" : "000000") }),
          () => this.field?.el.focus({ preventScroll: true }),
        );
      case "highlight":
        return openPalette(
          this.el,
          at,
          "No highlight",
          (x) => void this.style({ highlight: x ?? "none" }),
          () => this.field?.el.focus({ preventScroll: true }),
        );
      case "align":
        return void openMenu(
          at,
          ["left", "center", "right", "justify"].map((v) => ({
            label: v[0].toUpperCase() + v.slice(1),
            checked: l?.align === v,
            run: () => this.style({ align: v }),
          })),
        );
      case "bullet":
        return void this.style(word ? { list: l?.list === "bullet" ? "none" : "bullet" } : { bullet: !l?.bullet });
      case "number":
        return void this.style({ list: l?.list === "number" ? "none" : "number" });
    }
  }

  /** Replace all, from the find bar. */
  async replace(find: string, w: string, match: boolean) {
    if (!(await this.commit())) return;
    const r = await this.edit.text({ do: "replace", find, with: w, case: match });
    if (r && !r.note) toast(r.count ? `Replaced ${r.count.toLocaleString()}` : "Nothing to replace");
    else if (r) toast(`Replaced ${(r.count ?? 0).toLocaleString()}. ${r.note}`);
  }

  /* ---------- menus, pictures, slides ---------- */

  private async menu(ev: MouseEvent) {
    ev.preventDefault();
    const [x, y] = [ev.clientX, ev.clientY];
    if (!(await this.commit())) return;
    const h = await this.hit(x, y);
    this.mark(h);
    const items: MenuItem[] = [];
    const picked = this.view().selection();
    if (picked)
      items.push({
        label: "Copy",
        icon: "copy",
        badge: `${MOD}C`,
        run: () => void navigator.clipboard.writeText(picked).then(() => toast("Copied")),
      });
    if (h?.kind === "picture")
      items.push({ label: "Replace picture…", icon: "image", run: () => void this.picture(h.page, h.pic) });
    else if (h)
      items.push({ label: "Edit text", icon: "pencil", run: () => void this.open(h, (f) => f.caretAt(x, y)) });
    if (h?.kind === "para")
      items.push({
        label: "Delete paragraph",
        icon: "trash",
        run: () => void this.run(null, { do: "deletePara", p: h.para.p, was: h.para.text }),
      });
    if (this.slides)
      items.push(...(items.length ? [{ sep: true } as MenuItem] : []), ...this.slideItems(h?.page ?? this.page()));
    if (items.length) this.menuAt(x, y, items);
  }
  private menuAt(x: number, y: number, items: MenuItem[]) {
    const at = document.createElement("span");
    at.style.cssText = `position:fixed;left:${x}px;top:${y - 4}px;width:0;height:0`;
    this.el.append(at);
    openMenu(at, items);
    setTimeout(() => at.remove());
  }

  private async picture(page: number, pic: PictureAt) {
    const file = await pickFile({
      multiple: false,
      title: "Replace picture",
      filters: [{ name: "Pictures", extensions: ["png", "jpg", "jpeg", "gif"] }],
    });
    if (typeof file === "string") await this.run(null, { do: "picture", slide: page + 1, shape: pic.shape, file });
  }

  private slideItems(i: number): MenuItem[] {
    const n = this.view().pageCount();
    return [
      {
        label: `Duplicate slide ${i + 1}`,
        icon: "copy",
        run: () => void this.slide({ do: "duplicate", slide: i + 1 }, i + 1),
      },
      { label: "Move up", icon: "arrowUp", disabled: i === 0, run: () => void this.moveSlide(i, i - 1) },
      { label: "Move down", icon: "arrowDown", disabled: i >= n - 1, run: () => void this.moveSlide(i, i + 1) },
      { sep: true },
      {
        label: `Delete slide ${i + 1}`,
        icon: "trash",
        disabled: n < 2,
        run: () => void this.slide({ do: "deleteSlide", slide: i + 1 }, Math.min(i, n - 2)),
      },
    ];
  }
  /** An act on whole slides, then slide `to` shows. */
  private async slide(act: TextAct, to: number) {
    if ((await this.commit()) && (await this.run(null, act))) this.view().goToPage(to);
  }
  private moveSlide(i: number, to: number) {
    return this.slide({ do: "moveSlide", slide: i + 1, to: to + 1 }, to);
  }

  private async commitNotes() {
    const n = this.notes;
    const was = this.note;
    if (!n || !was || n.value === was.was) return;
    const text = n.value;
    this.note = { ...was, was: text };
    if (!(await this.run(null, { do: "notes", slide: was.slide + 1, text }))) this.note = was;
  }

  /** The slides' column: its menu, Delete and ⌘D, and dragging a slide to another place. */
  private wireThumbs(signal: AbortSignal) {
    const col = this.el.querySelector<HTMLElement>(".ox-thumbs")!;
    const of = (t: EventTarget | null) => (t as Element | null)?.closest<HTMLElement>(".ox-th, .ox-so");
    for (const host of [col, this.el.querySelector<HTMLElement>(".ox-sorter")!])
      host.addEventListener(
        "contextmenu",
        (ev) => {
          ev.preventDefault();
          const th = of(ev.target);
          if (th) this.menuAt(ev.clientX, ev.clientY, this.slideItems(Number(th.dataset.i)));
        },
        { signal },
      );
    col.addEventListener(
      "keydown",
      (ev) => {
        const i = this.page();
        const mod = IS_MAC ? ev.metaKey : ev.ctrlKey;
        const act: (() => unknown) | null =
          ev.key === "Delete" || ev.key === "Backspace"
            ? () =>
                this.slide({ do: "deleteSlide", slide: i + 1 }, Math.max(0, Math.min(i, this.view().pageCount() - 2)))
            : mod && ev.key.toLowerCase() === "d"
              ? () => this.slide({ do: "duplicate", slide: i + 1 }, i + 1)
              : null;
        if (act) (ev.preventDefault(), ev.stopPropagation(), act());
      },
      { signal },
    );
    // Mouse events, as every drag of the app (ADR-003).
    let drag: { i: number; y: number; to: number | null } | null = null;
    const clear = () =>
      col.querySelectorAll(".drop-before, .drop-after").forEach((x) => x.classList.remove("drop-before", "drop-after"));
    col.addEventListener(
      "mousedown",
      (ev) => {
        const th = of(ev.target);
        if (th && ev.button === 0) drag = { i: Number(th.dataset.i), y: ev.clientY, to: null };
      },
      { signal },
    );
    window.addEventListener(
      "mousemove",
      (ev) => {
        if (!drag || (drag.to === null && Math.abs(ev.clientY - drag.y) < 6)) return;
        const all = [...col.querySelectorAll<HTMLElement>(".ox-th")];
        const mid = (x: HTMLElement) => x.getBoundingClientRect().top + x.offsetHeight / 2;
        const gap = all.filter((x) => mid(x) < ev.clientY).length;
        drag.to = gap > drag.i ? gap - 1 : gap;
        clear();
        col.classList.add("dragging");
        if (drag.to !== drag.i) all[drag.to]?.classList.add(drag.to > drag.i ? "drop-after" : "drop-before");
        const r = col.getBoundingClientRect();
        if (ev.clientY < r.top + 30) col.scrollTop -= 12;
        else if (ev.clientY > r.bottom - 30) col.scrollTop += 12;
      },
      { signal },
    );
    window.addEventListener(
      "mouseup",
      () => {
        const d = drag;
        drag = null;
        clear();
        col.classList.remove("dragging");
        if (!d || d.to === null) return;
        // The click that ends the drag isn't a click on a slide.
        const swallow = (ev: Event) => ev.stopPropagation();
        window.addEventListener("click", swallow, { capture: true, once: true });
        setTimeout(() => window.removeEventListener("click", swallow, { capture: true }));
        if (d.to !== d.i) void this.moveSlide(d.i, d.to);
      },
      { signal },
    );
  }

  destroy() {
    clearTimeout(this.lookTimer);
    clearTimeout(this.noteTimer);
    this.off.abort();
    this.field?.el.remove();
    this.outline.remove();
  }
}

/** A slide's table cells come as wide as their text: they reach to the next column here. */
function widen(p: Places): Places {
  if (p.kind !== "slides") return p;
  for (const c of p.bodies) {
    if (!c.cell) continue;
    const [row, col] = c.cell;
    const at = (n: number) =>
      p.bodies.find((x) => x.shape === c.shape && x.cell?.[0] === row && x.cell[1] === n)?.lines[0];
    const [next, before] = [at(col + 1), at(col - 1)];
    const pitch = next !== undefined ? next - c.lines[0] : before !== undefined ? c.lines[0] - before : 0;
    c.rect = [c.lines[0], c.rect[1], Math.max(c.rect[2], pitch - 10), c.rect[3]];
  }
  return p;
}

const same = (a: At, h: Hit) =>
  a.page === h.page &&
  (a.kind === "para"
    ? h.kind === "para" && a.para.p === h.para.p
    : a.kind === "body"
      ? h.kind === "body" && a.shape === h.shape && String(a.cell) === String(h.cell)
      : h.kind === "empty" && a.hole.idx === h.hole.idx);
