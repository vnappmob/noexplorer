// Text in the viewer (design X5): lines with numbers and wrapping, Find, zoom and Print; a Markdown file
// or HTML file also as a page (markdown.ts, htmlpage.ts). The first 512 KB is read, then more on request (viewer.rs `text_part`). Arrows
// scroll the text: they never leave for another file. Edit (design X12) puts a session (textsession.ts)
// in its place until Done or Cancel; code has its colors in both (textlang.ts).

import { openUrl } from "@tauri-apps/plugin-opener";
import { invoke } from "./ipc";
import { ext, isHtml, isMarkdown, langOf, TEXT_EDIT_MAX } from "./files";
import type { Tool, Zoom } from "./frame";
import { HtmlPage, type Allowed } from "./htmlpage";
import { icon } from "./icons";
import { markdown } from "./markdown";
import type { Where } from "./officeedit";
import { pageRule, printBox, printNow } from "./printing";
import { SAMPLE_ID } from "./state";
import type { Mode, TextSession } from "./textsession";
import { confirmAsk, esc, fmtSize, plural, store, toast } from "./util";

const PART = 512 * 1024;
/** More than this many lines at once would be slow to draw: they come in with Load more. */
const LINES_MAX = 60_000;
const [Z_MIN, Z_MAX] = [0.5, 3];

type Part = { text: string; next: number; total: number; encoding: string };
export type Saved = Where & { name: string; size: number };
export type TextSrc = { account: string; container: string; key: string; name: string; size: number };

const NAMES: Record<string, string> = {
  txt: "Plain text",
  md: "Markdown",
  markdown: "Markdown",
  js: "JavaScript",
  ts: "TypeScript",
  py: "Python",
  rs: "Rust",
  rb: "Ruby",
  kt: "Kotlin",
  sh: "Shell script",
  yml: "YAML",
  htm: "HTML",
  conf: "Configuration",
  cfg: "Configuration",
  env: "Configuration",
  properties: "Configuration",
  log: "Log",
  cs: "C#",
  cpp: "C++",
  hpp: "C++ header",
  h: "C header",
  go: "Go",
  java: "Java",
  swift: "Swift",
  vue: "Vue",
  dart: "Dart",
  gitignore: "Git ignore list",
  dockerfile: "Dockerfile",
};
const kindName = (name: string) => NAMES[ext(name)] ?? (ext(name).toUpperCase() || "Plain text");

const highlights = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
const Hl = (window as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;

export class TextView {
  readonly el = document.createElement("div");
  private lines = document.createElement("div");
  private page: HTMLElement | null = null;
  private text = "";
  private count = 0;
  private next = 0;
  private total = 0;
  private encoding = "";
  private z = 1;
  private source: boolean;
  private wrap = store.get("text-wrap") !== "0";
  private nums = store.get("text-nums") !== "0";
  private finder: HTMLElement | null = null;
  private hits: Range[] = [];
  private at = -1;
  private findTimer = 0;
  private busy = false;
  readonly md: boolean;
  private readonly html: boolean;
  private web: HtmlPage | null = null;
  private allowed: Allowed;
  private session: TextSession | null = null;
  private starting = false;
  /** Why it can only be read; "" when Edit works. */
  why: string;
  /** Saved while it was edited, and not told to the host yet. */
  private told = true;
  private colors: { draw: () => void; clear: () => void } | null = null;
  private painting = 0;
  private shownNow = true;

  constructor(
    private src: TextSrc,
    /** The bars should be drawn again. */
    private changed: () => void,
    private host: {
      /** Only what they say about the edit changed: the cursor moved, something was typed. */
      typed: () => void;
      /** Editing is over. `saved`: the file as it is now, when it was saved. */
      ended: (saved: Saved | null) => void;
      /** Opens the file in its own app. */
      outside: () => void;
    },
  ) {
    this.why =
      src.account === SAMPLE_ID
        ? "Sample storage can only be looked at"
        : src.account.startsWith("iphone:")
          ? "Files on an iPhone or iPad can only be read here"
          : src.size > TEXT_EDIT_MAX
            ? "Files over 5 MB can only be read here"
            : "";
    this.md = isMarkdown(src.name);
    // A bigger page would hold the window up while it's drawn.
    this.html = isHtml(src.name) && src.size <= TEXT_EDIT_MAX;
    this.allowed = this.locked();
    this.source = this.md ? store.get("md-source") === "1" : !this.html || store.get("html-source") === "1";
    this.el.className = "vf-text";
    this.el.tabIndex = 0;
    this.lines.className = "vf-lines";
    this.el.append(this.lines);
    this.el.addEventListener("scroll", () => this.recolor(), { passive: true });
    new ResizeObserver(() => this.recolor()).observe(this.el);
    this.el.addEventListener("click", (ev) => {
      const a = (ev.target as Element).closest<HTMLElement>("a[data-to]");
      if (a) void this.follow(a.dataset.to!);
    });
    this.el.addEventListener("keydown", (ev) => {
      const a = (ev.target as Element).closest<HTMLElement>("a[data-to]");
      if (a && ev.key === "Enter") (ev.stopPropagation(), void this.follow(a.dataset.to!));
    });
  }

  private part(start: number) {
    const { account, container, key } = this.src;
    return invoke<Part>("text_part", {
      account,
      container,
      key,
      start,
      max: PART,
      encoding: this.encoding || null,
    });
  }

  async open() {
    const p = await this.part(0);
    this.encoding = p.encoding;
    this.append(p);
    if (!this.source && this.html) await this.readAll();
    this.show();
  }
  /** A page can't be shown by halves. */
  private async readAll() {
    while (this.more) this.append(await this.part(this.next));
  }
  /** What a page may have when a file is opened; files on this computer cost nothing to show. */
  private locked = (): Allowed => ({ scripts: false, web: false, beside: this.src.account === "~local" });

  /** Lines are elements, so the browser wraps, numbers and skips drawing those off screen. */
  private append(p: Part) {
    this.next = p.next;
    this.total = p.total;
    const text = p.text.replace(/\r\n?/g, "\n");
    this.text += text;
    const parts = text.split("\n");
    const last = this.lines.lastElementChild;
    const f = document.createDocumentFragment();
    parts.forEach((t, i) => {
      // The part before may have stopped in the middle of a line.
      if (!i && last) return void (last.textContent += t);
      const d = document.createElement("div");
      d.textContent = t;
      // Not a CSS counter: WebKit starts one over in every line it may skip drawing.
      d.dataset.n = String(++this.count);
      f.append(d);
    });
    this.lines.append(f);
    void this.paintColors();
  }

  /* ---------- colors ---------- */

  /** The words are on screen first; their colors come after. */
  private async paintColors() {
    const mine = ++this.painting;
    this.colors = null;
    if (!langOf(this.src.name)) return;
    await new Promise((r) => setTimeout(r));
    const { paintCode } = await import("./textlang");
    const got = await paintCode(
      this.src.name,
      this.el,
      this.lines,
      this.text,
      () => mine !== this.painting || !this.shownNow,
    ).catch(() => null);
    if (mine === this.painting) this.colors = got;
  }
  private colorSoon = 0;
  private recolor() {
    if (!this.colors || this.colorSoon) return;
    this.colorSoon = requestAnimationFrame(() => {
      this.colorSoon = 0;
      if (this.shownNow) this.colors?.draw();
    });
  }
  /** This file is the one shown, or not any more (its colors are the whole window's). */
  shown(on: boolean) {
    if (this.shownNow === on) return;
    this.shownNow = on;
    if (!on) {
      (this.colors?.clear(), (this.colors = null), this.painting++);
      this.web?.destroy();
      this.web = null;
      this.allowed = this.locked();
    } else {
      void this.paintColors();
      if (this.html && !this.source) this.show();
    }
  }

  private get more() {
    return this.total > this.next;
  }

  async loadMore() {
    if (this.busy || !this.more) return;
    this.busy = true;
    try {
      this.append(await this.part(this.next));
      if (!this.source) this.show();
      if (this.finder) this.find(false);
      if (this.count > LINES_MAX && this.more) toast("Long file: open it in an app to see all of it at once");
    } catch (e) {
      toast(String(e), true);
    } finally {
      this.busy = false;
      this.changed();
    }
  }

  private show() {
    this.lines.classList.toggle("wrap", this.wrap);
    this.lines.classList.toggle("nums", this.nums);
    this.page?.remove();
    this.page = null;
    if (this.md && !this.source) this.el.append((this.page = markdown(this.text)));
    this.showWeb(this.html && !this.source && this.shownNow && !this.session);
    this.lines.hidden = !this.source;
    this.el.style.setProperty("--z", String(this.z));
    this.recolor();
    this.changed();
  }

  private showWeb(on: boolean) {
    this.el.classList.toggle("html", on);
    if (!on) return (this.web?.destroy(), void (this.web = null));
    if (this.web) return this.web.draw(this.text);
    const web = (this.web = new HtmlPage(this.src, this.allowed, {
      changed: () => this.paint(),
      openOutside: this.host.outside,
    }));
    this.el.append(web.el);
    web.zoom(this.z);
    web.open(this.text).catch((e) => toast(String(e), true));
  }
  /** Words selected in a page, which the window itself knows nothing of; true when there were some. */
  copyWords() {
    const words = this.web?.words || this.session?.words;
    if (words) void navigator.clipboard.writeText(words).catch((e) => toast(String(e), true));
    return !!words;
  }

  private async follow(to: string) {
    const web = !to.startsWith("mailto:");
    const ok = await confirmAsk(to, {
      title: web ? "Open this link in your browser?" : "Write to this address?",
      okLabel: "Open",
    });
    if (ok) void openUrl(to).catch((e) => toast(String(e), true));
  }

  /* ---------- editing ---------- */

  get isEditing() {
    return !!this.session;
  }
  /** What the frame's Edit corner says (viewer.ts). */
  get edit() {
    const s = this.session;
    if (!s) return null;
    const f = s.file;
    return {
      name: f.at.name,
      size: f.size,
      dirty: f.dirty,
      saved: !!f.saved,
      unsafe: f.unsafe,
      undo: s.ed.canUndo,
      redo: s.ed.canRedo,
      seg: s.seg(),
    };
  }

  /** The line at the top of what's being read, and the cursor when a click left one on screen. */
  private place() {
    const box = this.el.getBoundingClientRect();
    if (this.web) return { top: 1 + Math.floor(this.web.at * (this.count - 1)), cursor: null };
    if (!this.source) {
      let line = 1;
      for (const b of (this.page?.children ?? []) as Iterable<HTMLElement>) {
        if (b.getBoundingClientRect().top > box.top + 4) break;
        line = Number(b.dataset.line) || line;
      }
      return { top: this.el.scrollTop < 4 ? 1 : line, cursor: null };
    }
    const rows = this.lines.children;
    let [a, b] = [0, rows.length - 1];
    while (a < b) {
      const m = (a + b) >> 1;
      if (rows[m].getBoundingClientRect().bottom <= box.top + 1) a = m + 1;
      else b = m;
    }
    const s = getSelection();
    const row = s?.focusNode && this.lines.contains(s.focusNode) ? rowOf(s.focusNode) : null;
    const r = row?.getBoundingClientRect();
    const seen = r && r.bottom > box.top && r.top < box.bottom;
    const cursor =
      row && seen
        ? { line: [...rows].indexOf(row) + 1, col: s!.focusNode!.nodeType === Node.TEXT_NODE ? s!.focusOffset : 0 }
        : null;
    return { top: a + 1, cursor };
  }

  /** Edit: the file is read whole, and typed in from where it was being read. */
  async startEdit() {
    if (this.session || this.starting) return;
    if (this.why) return void toast(this.why);
    this.starting = true;
    try {
      const { TextSession } = await import("./textsession");
      const { account, container, key, name } = this.src;
      const s = await TextSession.open({
        at: { account, container, key, name },
        md: this.md,
        html: this.html ? { ...this.allowed, scripts: false } : null,
        wrap: this.wrap,
        nums: this.nums,
        ...this.place(),
        kind: kindName(name),
        changed: (all) => (all ? this.changed() : this.host.typed()),
        saved: () => ((this.told = false), this.host.typed()),
      });
      if (!this.el.isConnected || !this.shownNow) return (s.destroy(), void s.file.end());
      this.closeFindQuietly();
      this.session = s;
      s.z = this.z;
      this.lines.hidden = true;
      if (this.page) this.page.hidden = true;
      this.showWeb(false);
      this.colors?.draw(); // none while the lines are hidden
      this.el.classList.add("editing");
      this.el.scrollTo(0, 0);
      this.el.append(s.el);
      s.begin();
    } catch (e) {
      this.why = String(e).replace(/^Error: /, "");
      // A server that didn't answer may the next time.
      const forGood = /only be (read|looked)/.test(this.why);
      toast(this.why, !forGood);
      if (!forGood) this.why = "";
      this.changed();
    } finally {
      this.starting = false;
    }
  }

  /** Back to reading, at the same line. Returns the file as it is now when it was saved. */
  private stopEdit(): Saved | null {
    const s = this.session!;
    const f = s.file;
    const top = Math.floor(s.top);
    const saved = f.saved ? { ...f.at, size: f.size } : null;
    const all = !this.more;
    this.session = null;
    this.told = true;
    s.destroy();
    this.el.classList.remove("editing");
    // What's on the disk now; of a long file, its first part is read again.
    if (all || saved) {
      this.lines.replaceChildren();
      [this.text, this.count] = ["", 0];
      if (all) this.append({ text: f.disk, next: f.size || this.total, total: f.size || this.total, encoding: "" });
      else void this.open().catch((e) => toast(String(e), true));
      this.encoding = f.encoding;
    }
    this.show();
    if (this.web) return (this.web.to((top - 1) / Math.max(1, this.count - 1)), saved);
    const at = this.source
      ? this.lines.children[top - 1]
      : [...(this.page?.children ?? [])].findLast((b) => Number((b as HTMLElement).dataset.line) <= top);
    if (at && top > 1) this.el.scrollTop += at.getBoundingClientRect().top - this.el.getBoundingClientRect().top;
    return saved;
  }
  /** Cancel, or Done once it's saved. */
  private async endEdit() {
    const s = this.session!;
    if (!(await s.file.mayClose())) return s.focus();
    if (this.session !== s) return;
    const saved = this.stopEdit();
    this.host.ended(saved);
    this.focus();
  }
  /** The viewer closes: false when the user stays. `saved`: something on the disk changed. */
  async mayClose() {
    const s = this.session;
    if (!s) return true;
    if (!(await s.file.mayClose())) return (s.focus(), false);
    this.session = null;
    s.destroy();
    return true;
  }
  /** Something was saved that the folder's list doesn't show yet. */
  get untold() {
    return !this.told;
  }
  get unsaved() {
    return !!this.session?.file.dirty;
  }
  private async save(copy: boolean) {
    const s = this.session;
    if (!s) return;
    await (copy ? s.file.saveCopy() : s.file.save());
    if (this.session !== s) return;
    this.changed();
    s.focus();
  }
  /** Undo in the menus and the bar; false: not for the text being edited. */
  undo(redoing: boolean) {
    if (!this.session || this.session.inFind) return false;
    this.session.ed.undo(redoing);
    return true;
  }
  focus() {
    if (this.session) this.session.focus();
    else this.el.focus({ preventScroll: true });
  }
  /** Keys that work while typing; true when taken. */
  editKey(ev: KeyboardEvent) {
    const s = this.session;
    if (!s) return false;
    const mod = ev.metaKey || ev.ctrlKey;
    const k = ev.key.toLowerCase();
    if (k === "escape") return (s.closeFind(), true);
    if (k === "f3" || (mod && !ev.altKey && k === "g")) return (s.findStep(ev.shiftKey ? -1 : 1), true);
    if (!mod || ev.altKey) return false;
    if (k === "s") return (ev.repeat || void this.save(ev.shiftKey), true);
    if (ev.shiftKey) return false;
    if (k === "f") return (s.openFind(), true);
    if (k === "p") return (void this.print(), true);
    // The file list's keys would act out of sight.
    return ["o", "d", "r", "l", "i", "b"].includes(k);
  }
  private runEdit(a: string) {
    const s = this.session!;
    if (a === "find") s.openFind();
    else if (a === "find-next" || a === "find-prev") s.findStep(a === "find-next" ? 1 : -1);
    else if (a === "select-all") s.ed.selectAll();
    else if (a === "undo" || a === "redo") (s.ed.undo(a === "redo"), s.focus());
    else if (a === "save" || a === "save-copy") void this.save(a === "save-copy");
    else if (a === "cancel") void this.endEdit();
    else if (a.startsWith("md-")) s.setMode(a.slice(3) as Mode);
    else if (a === "wrap" || a === "nums") {
      if (a === "wrap") s.setWrap((this.wrap = !this.wrap));
      else s.setNums((this.nums = !this.nums));
      store.set(`text-${a}`, this[a] ? "1" : "0");
      this.changed();
      s.focus();
    } else if (a === "print") void this.print();
    else return false;
    return true;
  }

  tools(): (Tool | "|")[] {
    if (this.session) return this.session.tools();
    return [
      { id: "find", icon: "search", label: "Find", key: "⌘F", on: !!this.finder },
      ...(this.source
        ? ([
            { id: "wrap", icon: "wrapLines", label: "Wrap lines", on: this.wrap },
            { id: "nums", icon: "lineNumbers", label: "Line numbers", on: this.nums },
          ] as Tool[])
        : []),
    ];
  }

  facts() {
    if (this.session) return this.session.facts();
    const lines = this.text && this.text.endsWith("\n") ? this.count - 1 : this.count;
    const part = this.more
      ? `First ${fmtSize(this.next)} of ${fmtSize(this.total)}`
      : `${plural(this.text ? lines : 0, "line")}`;
    return `<span>${esc(`${part} · ${this.encoding} · ${kindName(this.src.name)}`)}</span>${this.more ? `<button type="button" data-a="load-more">Load more</button>` : ""}`;
  }

  seg() {
    return (this.md || this.html) && !this.session
      ? {
          label: "View",
          on: this.source ? "md-source" : "md-page",
          items: [
            { id: "md-page", text: "Page" },
            { id: "md-source", text: "Source" },
          ],
        }
      : null;
  }

  zoom(): Zoom {
    return {
      pct: this.z * 100,
      at: Math.log(this.z / Z_MIN) / Math.log(Z_MAX / Z_MIN),
      to: (at) => this.setZoom(Z_MIN * (Z_MAX / Z_MIN) ** at),
    };
  }
  setZoom(z: number) {
    const top = this.el.scrollTop / Math.max(1, this.el.scrollHeight);
    this.z = Math.min(Z_MAX, Math.max(Z_MIN, z));
    this.el.style.setProperty("--z", String(this.z));
    this.web?.zoom(this.z);
    if (this.session) this.session.zoomed(this.z);
    else this.el.scrollTop = top * this.el.scrollHeight;
    this.recolor();
    this.changed();
  }
  zoomStep(d: number) {
    this.setZoom(d ? Math.round((this.z + d * 0.1) * 10) / 10 : 1);
  }

  run(a: string) {
    if (this.session) return this.runEdit(a);
    if (a === "find") this.openFind();
    else if (a === "find-next") this.step(1);
    else if (a === "find-prev") this.step(-1);
    else if (a === "wrap") (store.set("text-wrap", (this.wrap = !this.wrap) ? "1" : "0"), this.show());
    else if (a === "nums") (store.set("text-nums", (this.nums = !this.nums) ? "1" : "0"), this.show());
    else if (a === "load-more") void this.loadMore();
    else if (a === "md-page" || a === "md-source") {
      this.source = a === "md-source";
      store.set(this.md ? "md-source" : "html-source", this.source ? "1" : "0");
      void this.flip();
    } else if (a === "print") void this.print();
    else if (a === "select-all" && this.web) this.web.selectAll();
    else if (a === "select-all") getSelection()?.selectAllChildren(this.source ? this.lines : this.page!);
    else return false;
    return true;
  }

  private async flip() {
    try {
      if (this.html && !this.source) await this.readAll();
    } catch (e) {
      this.source = true;
      toast(String(e), true);
    }
    if (this.session) return;
    this.show();
    if (this.finder) this.find(true);
  }

  /* ---------- find ---------- */

  openFind() {
    if (!this.finder) {
      const f = (this.finder = document.createElement("div"));
      f.className = "vf-find";
      f.setAttribute("role", "search");
      f.innerHTML = `${icon("search")}<input type="text" placeholder="Find" aria-label="Find" spellcheck="false" autocomplete="off" /><small></small>
        <button type="button" class="vf-ib" data-d="-1" title="Previous" aria-label="Previous">${icon("chevUp")}</button><button type="button" class="vf-ib" data-d="1" title="Next" aria-label="Next">${icon("chevDown")}</button><button type="button" class="vf-ib" data-d="0" title="Close (Esc)" aria-label="Close">${icon("x")}</button>`;
      const input = f.querySelector("input")!;
      input.addEventListener("input", () => {
        clearTimeout(this.findTimer);
        this.findTimer = window.setTimeout(() => this.find(true), 120);
      });
      f.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape") this.closeFind();
        else if (ev.key === "Enter") this.step(ev.shiftKey ? -1 : 1);
        else if (ev.metaKey || ev.ctrlKey || /^F\d/.test(ev.key)) return;
        else return ev.stopPropagation();
        ev.preventDefault();
        ev.stopPropagation();
      });
      f.addEventListener("click", (ev) => {
        const d = (ev.target as Element).closest<HTMLElement>("[data-d]")?.dataset.d;
        if (d === "0") this.closeFind();
        else if (d) this.step(Number(d));
      });
      this.el.parentElement?.append(f);
      this.changed();
    }
    const input = this.finder.querySelector("input")!;
    const sel = String(getSelection() ?? "");
    if (sel && !sel.includes("\n") && sel.length < 200) ((input.value = sel), this.find(true));
    input.focus();
    input.select();
  }
  closeFind() {
    this.finder?.remove();
    this.finder = null;
    this.hits = [];
    this.at = -1;
    this.web?.find("", false);
    this.paint();
    this.el.focus({ preventScroll: true });
    this.changed();
  }
  /** Another file is shown: the find bar goes with this one, without taking the focus. */
  closeFindQuietly() {
    this.finder?.remove();
    this.finder = null;
    this.hits = [];
    this.paint();
  }
  private find(go: boolean) {
    const q = this.finder?.querySelector("input")!.value.toLowerCase() ?? "";
    this.hits = [];
    if (this.web) return this.web.find(q, go);
    if (q) {
      const walk = document.createTreeWalker(this.source ? this.lines : this.page!, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n && this.hits.length < 10_000; n = walk.nextNode()) {
        const t = n.nodeValue!.toLowerCase();
        for (let i = t.indexOf(q); i >= 0 && this.hits.length < 10_000; i = t.indexOf(q, i + q.length)) {
          if (i + q.length > n.nodeValue!.length) break; // a letter whose small form is longer
          const r = document.createRange();
          r.setStart(n, i);
          r.setEnd(n, i + q.length);
          this.hits.push(r);
        }
      }
    }
    if (go) {
      const top = this.el.getBoundingClientRect().top;
      this.at = Math.max(
        0,
        this.hits.slice(0, 2000).findIndex((r) => r.getBoundingClientRect().bottom >= top),
      );
      this.reveal();
    }
    this.paint();
  }
  private step(d: number) {
    if (!this.finder) return this.openFind();
    if (this.web) return this.web.step(d);
    if (!this.hits.length) return;
    this.at = (this.at + d + this.hits.length) % this.hits.length;
    this.reveal();
    this.paint();
  }
  private reveal() {
    const r = this.hits[this.at];
    if (!r) return;
    r.startContainer.parentElement?.scrollIntoView({ block: "nearest" });
    const [b, v] = [r.getBoundingClientRect(), this.el.getBoundingClientRect()];
    if (b.top < v.top + 60 || b.bottom > v.bottom - 20) this.el.scrollTop += b.top - v.top - v.height / 2;
    if (b.left < v.left || b.right > v.right) this.el.scrollLeft += b.left - v.left - v.width / 2;
  }
  private paint() {
    const n = this.finder?.querySelector("small");
    const q = this.finder?.querySelector("input")!.value;
    const found = this.web?.hits ?? { n: this.hits.length, at: this.at };
    if (n)
      n.textContent = !q
        ? ""
        : found.n
          ? `${found.at + 1} of ${found.n.toLocaleString()}${found.n >= 10_000 ? "+" : ""}`
          : "Not found";
    if (highlights && Hl) {
      highlights.delete("vf-find");
      highlights.delete("vf-now");
      if (this.hits.length) {
        highlights.set("vf-find", new Hl(...this.hits));
        if (this.hits[this.at]) highlights.set("vf-now", new Hl(this.hits[this.at]));
      }
    } else if (this.hits[this.at]) {
      const s = getSelection();
      s?.removeAllRanges();
      s?.addRange(this.hits[this.at]);
    }
  }

  /* ---------- print ---------- */

  private async print() {
    const box = printBox();
    const web = this.session ? this.session.web : this.web;
    if (web) {
      const us = /-(US|CA|MX|PH|CL|CO)\b/i.test(navigator.language);
      pageRule(`size: ${us ? "letter" : "A4"}; margin: 12mm`);
      await web.print(box, us ? "191.9mm" : "186mm", us ? "254mm" : "272mm");
      return void (await printNow());
    }
    pageRule("margin: 15mm");
    const h = document.createElement("h4");
    h.className = "vf-print-h";
    h.textContent = this.src.name;
    const text = this.session?.ed.doc.toString() ?? this.text;
    const plain = this.source || !this.md;
    const body = plain ? document.createElement("pre") : markdown(text);
    body.classList.add(plain ? "vf-print-t" : "vf-print-md");
    if (plain) body.textContent = text;
    box.append(h, body);
    if (this.more && !this.session)
      toast(`Printing the part that's loaded (${fmtSize(this.next)} of ${fmtSize(this.total)})`);
    await printNow();
  }

  /** ⌘F ⌘G F3 and the keys that scroll; true when taken. */
  key(ev: KeyboardEvent) {
    if (this.session) return this.editKey(ev);
    const mod = ev.metaKey || ev.ctrlKey;
    if (mod && !ev.altKey && ev.key.toLowerCase() === "f") this.openFind();
    else if ((mod && ev.key.toLowerCase() === "g" && this.finder) || ev.key === "F3") this.step(ev.shiftKey ? -1 : 1);
    else if (ev.key === "Escape" && this.finder) this.closeFind();
    else if (ev.altKey) return false;
    else {
      const page = this.el.clientHeight * 0.9;
      const by: Record<string, [number, number]> = {
        ArrowDown: [0, 44],
        ArrowUp: [0, -44],
        ArrowRight: [60, 0],
        ArrowLeft: [-60, 0],
        PageDown: [0, page],
        PageUp: [0, -page],
      };
      const w = this.web;
      if (w && (ev.key === "Home" || (mod && ev.key === "ArrowUp"))) w.to(0);
      else if (w && (ev.key === "End" || (mod && ev.key === "ArrowDown"))) w.to(1);
      else if (w && by[ev.key] && !mod) w.by(...by[ev.key]);
      else if (ev.key === "Home" || (mod && ev.key === "ArrowUp")) this.el.scrollTo({ top: 0 });
      else if (ev.key === "End" || (mod && ev.key === "ArrowDown")) this.el.scrollTo({ top: this.el.scrollHeight });
      else if (mod || !by[ev.key]) return false;
      else this.el.scrollBy(...by[ev.key]);
    }
    return true;
  }
}

const rowOf = (n: Node) => (n instanceof Element ? n : n.parentElement)?.closest(".vf-lines > div") ?? null;
