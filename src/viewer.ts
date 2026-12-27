// The viewer around pictures, videos, sounds, text and archives (design X, ADR-082): the frame's two
// bars and the Info column (frame.ts, inforail.ts), and what goes between them. The preview
// (preview.ts) gives it the slide of the file shown; a window of its own (docwin.ts) one element for
// good. Office documents and PDFs bring their own bars (officeui.ts), of the same measures.

import { openUrl } from "@tauri-apps/plugin-opener";
import { ArchiveView, type Listing } from "./archiveview";
import { askInPlace, extracting, isArchive, onExtracting } from "./archives";
import { divide } from "./bookcut";
import { BookView } from "./bookview";
import { lockedCarton } from "./carton";
import type { Meta } from "./epubpage";
import {
  PLAYS_HTTP_ONLY,
  decodedUrl,
  docUrl,
  ext,
  isBook,
  isMarkdown,
  isRaw,
  kindOf,
  localMedia,
  needsDecoder,
  viewKind,
} from "./files";
import {
  alwaysHtml,
  barKey,
  cardEl,
  cardProgress,
  cycleParts,
  editHtml,
  hint,
  idHtml,
  navHtml,
  segHtml,
  setNav,
  setZoom,
  toolHtml,
  zoomHtml,
  type Card,
  type Tool,
  type Zoom,
} from "./frame";
import { infoOn, infoRail, setInfoOn } from "./inforail";
import { invoke } from "./ipc";
import { heicHelp, mediaHelp, ON_LINUX } from "./linuxhelp";
import { mediaInfo } from "./media";
import { askPassword } from "./pdf";
import { Pace } from "./pace";
import type { Pane } from "./pane";
import { canEditPhoto } from "./photosave";
import { pictureInfo } from "./photos";
import { clock, Player } from "./player";
import { icon } from "./icons";
import { openMenu } from "./popover";
import { SAMPLE_ID } from "./state";
import { type Saved, TextView } from "./textview";
import { fullUrl, posterUrl } from "./thumbs";
import type { Item } from "./types";
import { esc, fmtDate, fmtSize, IS_MAC, keys, listenHere, toast } from "./util";
import { canShrink } from "./videosize";
import { attachZoom, detachZoom, onZoom, zoomAt, zoomed, zoomFit, zoomPct, zoomState, zoomStep } from "./zoom";

/** Where a video handed over from the gallery carries on: its time, and whether it was playing. */
export type HandOff = { at: number; play: boolean };

export type ViewerHost = {
  /** Its element holds the bars; `.vf-mid` in it the stage. */
  root: HTMLElement;
  /** A window with only this file. */
  own: boolean;
  step(d: number): void;
  close(): void;
  /** The bars' buttons that act on the file: edit, print, share, window, more, open-with… */
  command(id: string, anchor: HTMLElement): void;
  canShare(p: Pane): boolean;
  /** A text was edited here; `saved`: what it is on the disk now, when that changed. */
  edited(saved: Saved | null): void;
  /** What the menus offer changed. */
  menus(): void;
  /** A full picture already loaded ahead. */
  ahead?(e: Item): HTMLImageElement | undefined;
};

type Content = {
  image?: HTMLImageElement;
  player?: Player;
  text?: TextView;
  zip?: ArchiveView;
  book?: BookView;
  /** Short facts at the left of the bar below. */
  facts?: string;
  chip?: string;
  editable?: boolean;
};

/** Whether a file of a type we don't know is text, from its first 8 KB: no control characters in it. */
async function looksLikeText(p: Pane, e: Item) {
  if (!e.size) return false;
  try {
    const { text } = await invoke<{ text: string }>("text_part", { ...at(p, e), start: 0, max: 8192 });
    return !!text && !/[\0-\x08\x0e-\x1a\x1c-\x1f\x7f-\x9f]/.test(text);
  } catch {
    return false; // the card says what kind of file it is
  }
}

const CARD_MS = 300;
/** Text files without a known ending are tried as text up to this size. */
const SMALL = 64 * 1024;
let tokens = 0;

const say = (e: unknown) => String(e).replace(/^Error: /, "");
/** The server didn't answer (rather than: said no). */
const OFFLINE = /timed? ?out|connect|unreachable|network|dns|resolve|offline|dispatch failure/i;

/** A file's address for the backend. */
const at = (p: Pane, e: Item) => ({
  account: p.isRemote ? p.account : "~local",
  container: p.isRemote ? p.bucket : "f",
  key: e.key,
});

/** What went wrong with a file, as a card. */
export function failCard(
  p: Pane,
  e: Item,
  why: string,
  o: { again: () => void; openWith: (anchor: HTMLElement) => void; info: () => void },
): Card {
  const again = { id: "again", text: "Try again", run: o.again };
  const withApp = {
    id: "with",
    text: "Open with…",
    primary: true,
    run: () => o.openWith(document.querySelector<HTMLElement>('.vf-card [data-c="with"]') ?? document.body),
  };
  const info = { id: "info", text: "Get info", run: o.info };
  const text = say(why);
  if (p.isRemote && OFFLINE.test(text))
    return {
      name: e.name,
      icon: "cloud",
      title: `Can't reach ${p.profile?.()?.name ?? "the server"}`,
      text,
      buttons: [{ ...again, primary: true }],
    };
  const decoder = /no HEIC decoder \((HEIF|HEVC)\)/.exec(text)?.[1];
  if (decoder) return heicCard(e, decoder, again, withApp);
  if (/^Too big/i.test(text))
    return {
      name: e.name,
      title: "Too big to preview",
      text: text.replace(/^Too big to preview:? ?/i, "").replace(/^this/, "This"),
      buttons: [withApp, info],
    };
  if (/locked by its store/i.test(text))
    return {
      name: e.name,
      icon: "lock",
      title: "This book is locked by its store",
      text: "Only an app that has your account with that store can open it.",
      buttons: [withApp, info],
    };
  if (isBook(e.name) && /damaged/i.test(text))
    return {
      name: e.name,
      icon: "alert",
      title: "This file is damaged",
      text: "Part of the book is missing. It may not have finished copying.",
      buttons: [
        { ...again, primary: true },
        { ...withApp, primary: false },
      ],
    };
  if (/password|encrypted/i.test(text))
    return {
      name: e.name,
      icon: "lock",
      title: "This file needs a password",
      text: "NoExplorer can't open this kind with one yet.",
      buttons: [withApp],
    };
  if (/damaged|corrupt|invalid|malformed|not a (zip|valid)|unexpected (end|eof)|checksum/i.test(text))
    return {
      name: e.name,
      icon: "alert",
      title: "This file is damaged",
      text: /^the file is damaged\.?$/i.test(text) ? "" : text,
      buttons: [withApp, again],
    };
  return { name: e.name, title: "NoExplorer can't show this file", text, buttons: [withApp, info] };
}

/** HEIC on a computer whose system can't read it (heicsys.rs): what to install, and where it is. */
type CardButton = NonNullable<Card["buttons"]>[number];
function heicCard(e: Item, part: string, again: CardButton, withApp: CardButton): Card {
  const get = (text: string, url: string) => ({
    id: "get",
    text,
    primary: true,
    run: () => void openUrl(url).catch((err) => toast(say(err), true)),
  });
  const open = { ...withApp, primary: false };
  if (/Windows/.test(navigator.userAgent))
    return {
      name: e.name,
      title: `Windows needs ${part} ${part === "HEIF" ? "Image" : "Video"} Extensions for this picture`,
      text: `It's from Microsoft, in the Microsoft Store${part === "HEVC" ? " (it may cost a small fee)" : " for free. HEIC pictures also need HEVC Video Extensions"}. Install it, then try again.`,
      buttons: [
        get(
          "Open the Store page",
          `https://apps.microsoft.com/detail/${part === "HEIF" ? "9PMMSR1CGPWG" : "9NMZLZ57R3T7"}`,
        ),
        again,
        open,
      ],
    };
  const h = heicHelp();
  return { name: e.name, ...h, buttons: [...h.buttons, open] };
}

/** "Downloading 38 of 96 MB" while `token`'s load runs; the card shows after a moment, not at once. */
export function loadCard(p: Pane, e: Item, slide: HTMLElement, token: string, cancel: () => void) {
  const far = p.isRemote || !!e.online;
  const from = p.isRemote ? `From ${p.profile?.()?.name ?? "the server"}` : e.online ? "From the cloud" : "";
  const card = cardEl({
    name: e.name,
    title: far ? "Downloading…" : "Opening…",
    text: from,
    progress: -1,
    buttons: [{ id: "cancel", text: "Cancel", run: cancel }],
  });
  let gone = false;
  const timer = setTimeout(() => {
    if (gone || !slide.isConnected) return;
    slide.classList.remove("media");
    slide.replaceChildren(card);
  }, CARD_MS);
  loads.set(token, (done, total) =>
    cardProgress(card, `Downloading ${fmtSize(done)} of ${fmtSize(total)}`, total ? done / total : -1),
  );
  return () => {
    gone = true;
    clearTimeout(timer);
    loads.delete(token);
  };
}
const loads = new Map<string, (done: number, total: number) => void>();
void listenHere<{ token: string; done: number; total: number }>("viewer-load", (e) =>
  loads.get(e.payload.token)?.(e.payload.done, e.payload.total),
);
export const newToken = () => `v${Date.now().toString(36)}-${++tokens}`;

export class Viewer {
  readonly top = document.createElement("header");
  readonly foot = document.createElement("footer");
  private mid: HTMLElement;
  private rail: HTMLElement | null = null;
  private p: Pane | null = null;
  private e: Item | null = null;
  private slide: HTMLElement | null = null;
  private made = new WeakMap<HTMLElement, Content>();
  private stop: (() => void) | null = null;
  /** What a book's slide showed before it: shown again when it's left. */
  private light = "";
  /** What has tools, facts and a zoom of its own. */
  private get doc() {
    return this.content.text ?? this.content.book;
  }

  constructor(private host: ViewerHost) {
    this.mid = host.root.querySelector<HTMLElement>(".vf-mid")!;
    this.top.className = "vf-top";
    this.top.dataset.tauriDragRegion = "";
    this.top.dataset.bar = "";
    this.top.setAttribute("role", "toolbar");
    this.top.setAttribute("aria-label", "File");
    this.foot.className = "vf-foot";
    this.foot.dataset.bar = "";
    this.foot.setAttribute("role", "toolbar");
    this.foot.setAttribute("aria-label", "View");
    host.root.prepend(this.top);
    host.root.append(this.foot);
    for (const bar of [this.top, this.foot])
      bar.addEventListener("click", (ev) => {
        const b = (ev.target as Element).closest<HTMLElement>("[data-a]");
        if (!b) return;
        ev.stopPropagation();
        this.act(b.dataset.a!, b);
      });
    this.foot.addEventListener("input", (ev) => {
      const r = ev.target as HTMLInputElement;
      if (r.matches(".vf-range")) this.zoomNow()?.to(Number(r.value) / 100);
    });
    onZoom(() => this.drawZoom());
    onExtracting(() => this.content.zip && this.draw());
  }

  /** The file shown now, or null. */
  get item() {
    return this.e;
  }
  get content(): Content {
    return (this.slide && this.made.get(this.slide)) || {};
  }
  private get kind() {
    return this.e ? viewKind(this.e.name) : "";
  }

  /** Another file: its bars at once, before anything of it is read. */
  show(p: Pane, e: Item, n: number, count: number) {
    if (this.e?.key !== e.key) this.leave();
    this.p = p;
    this.e = e;
    this.slide = null;
    this.top.innerHTML = `${this.host.own ? "" : navHtml()}${idHtml(e.name, e.size, this.host.own ? "" : "pv-title")}<div class="vf-tools"></div><div class="vf-always">${alwaysHtml({ print: true, share: this.host.canShare(p), window: !this.host.own })}</div><div class="ox-editing" hidden><i class="vf-sep"></i>${toolHtml({ id: "undo", icon: "undo", label: "Undo", key: "⌘Z" })}${toolHtml({ id: "redo", icon: "redo", label: "Redo", key: IS_MAC ? "⇧⌘Z" : "Ctrl+Y" })}<button type="button" class="ox-cancel" data-a="cancel">Cancel</button></div>${editHtml("E")}<button type="button" class="vf-edit ox-save" data-a="save" title="${esc(keys("Save (⌘S)"))}" hidden disabled>${icon("save")}<span>Save</span></button>`;
    setNav(this.top, n, count);
    this.draw();
    this.drawInfo();
  }

  /** The bars go (an Office document brings its own, or the viewer closes). */
  leave() {
    this.stop?.();
    this.stop = null;
    detachZoom();
    const c = this.content;
    c.player?.m.pause();
    c.text?.closeFindQuietly();
    c.text?.shown(false);
    if (c.book && this.slide) {
      // Read again when it's come back to: its place is kept.
      c.book.close();
      this.made.delete(this.slide);
      delete this.slide.dataset.full;
      this.slide.classList.remove("book");
      this.slide.innerHTML = this.light;
    }
    this.slide = null;
    this.e = null;
  }

  /* ---------- the bars ---------- */

  draw() {
    const e = this.e;
    if (!e) return;
    const c = this.content;
    const k = this.kind;
    const at0 = this.p!;
    c.zip?.working(extracting(at0.isRemote ? { ...at0.where(), key: e.key } : { key: e.key }));
    const doc = c.text ?? c.book;
    const tools: (Tool | "|")[] = doc
      ? doc.tools()
      : c.zip
        ? c.zip.busy
          ? [{ id: "stop-extract", icon: "x", text: "Cancel", label: "Stop extracting" }]
          : [{ id: "extract", icon: "archive", text: "Extract here", label: "Extract here" }]
        : [];
    const views = c.text?.edit?.seg;
    this.top.querySelector(".vf-tools")!.innerHTML =
      (views ? segHtml(views.label, views.items, views.on) : "") + tools.map(toolHtml).join("");
    const print = this.top.querySelector<HTMLElement>('[data-a="print"]')!;
    print.hidden = !(c.image || c.text);
    this.drawEdit();
    this.foot.classList.toggle("playing", !!c.player);
    if (c.player) {
      if (c.player.el.parentElement !== this.foot) this.foot.replaceChildren(c.player.el);
      return;
    }
    const facts = doc ? doc.facts() : c.zip ? c.zip.facts() : `<span>${esc(c.facts ?? this.kindLine(k, e))}</span>`;
    const seg = c.image
      ? {
          label: "Size",
          on: "",
          items: [
            { id: "fit", text: "Fit", key: "Z" },
            { id: "actual", text: "Actual size", key: "0" },
          ],
        }
      : c.text?.seg();
    this.foot.innerHTML = `<div class="vf-facts">${facts}</div><div class="vf-r">${seg ? segHtml(seg.label, seg.items, seg.on) : ""}${zoomHtml()}</div>`;
    this.drawZoom();
  }
  /** The Edit corner, as Office documents have it (officeui.ts `renderEdit`): Edit, or Undo · Redo ·
   *  Cancel · Save while a text is edited. */
  private drawEdit() {
    const c = this.content;
    const t = c.text;
    const on = t?.edit;
    const q = <T extends HTMLElement>(s: string) => this.top.querySelector<T>(s)!;
    const was = this.top.classList.contains("on-edit");
    this.top.classList.toggle("on-edit", !!on);
    const edit = q<HTMLButtonElement>('.vf-edit[data-a="edit"]');
    edit.hidden = !!on || !(t || c.editable);
    edit.disabled = !!t?.why;
    edit.title = t?.why || keys("Edit (E)");
    q(".ox-editing").hidden = !on;
    const save = q<HTMLButtonElement>(".ox-save");
    save.hidden = !on;
    const chip = q(".vf-chip");
    const says = on ? (on.dirty ? "Edited" : on.saved ? "Saved" : "Editing") : (c.chip ?? "");
    chip.hidden = !says;
    chip.textContent = says;
    chip.classList.toggle("dirty", !!on?.dirty);
    chip.title = !on
      ? ""
      : !on.dirty
        ? "Every change is saved"
        : on.unsafe
          ? "Not saved yet, and it couldn't be backed up on this computer"
          : "Not saved yet. A copy is kept on this computer in case NoExplorer closes";
    if (on) {
      save.disabled = !on.dirty;
      q<HTMLButtonElement>('[data-a="undo"]').disabled = !on.undo;
      q<HTMLButtonElement>('[data-a="redo"]').disabled = !on.redo;
      q(".ox-cancel").textContent = on.saved && !on.dirty ? "Done" : "Cancel";
      // Save a copy goes on with the copy.
      const name = q(".vf-name");
      if (name.textContent !== on.name) ((name.textContent = on.name), (name.title = on.name));
      if (on.size) q(".vf-size").textContent = fmtSize(on.size);
    }
    if (was !== !!on) (this.drawInfo(), this.host.menus());
  }
  /** The cursor moved or something was typed: only what the bars say about it. */
  private soon = 0;
  private typed() {
    this.soon ||= requestAnimationFrame(() => {
      this.soon = 0;
      const t = this.content.text;
      if (!t?.isEditing) return;
      this.drawEdit();
      this.foot.querySelector(".vf-facts")!.innerHTML = t.facts();
    });
  }
  private kindLine(k: string, e: Item) {
    const x = ext(e.name).toUpperCase();
    const what = { image: "picture", video: "video", audio: "audio", archive: "archive", book: "book" }[k];
    return [x && what ? `${x} ${what}` : x, fmtDate(e.modified)].filter(Boolean).join(" · ");
  }

  private zoomNow(): Zoom | null {
    const c = this.content;
    if (this.doc) return this.doc.zoom();
    const z = c.image && zoomState();
    return z ? { pct: z.pct, at: z.at, to: zoomAt } : null;
  }
  private drawZoom() {
    if (!this.foot.querySelector(".vf-zoom")) return;
    setZoom(this.foot, this.zoomNow());
    const z = this.content.image && zoomState();
    if (!z) return;
    const on = z.fit ? "fit" : Math.abs(z.pct - 100) < 0.5 ? "actual" : "";
    for (const b of this.foot.querySelectorAll<HTMLElement>(".vf-seg button")) {
      b.classList.toggle("on", b.dataset.a === on);
      b.setAttribute("aria-pressed", String(b.dataset.a === on));
    }
  }

  private drawInfo() {
    this.rail?.remove();
    this.rail = null;
    const b = this.top.querySelector<HTMLElement>('[data-a="info"]');
    const on = infoOn() && !this.content.text?.isEditing;
    b?.classList.toggle("on", on);
    b?.setAttribute("aria-pressed", String(on));
    if (!on || !this.p || !this.e) return;
    this.rail = infoRail(this.p, this.e, () => this.toggleInfo(), this.content.book?.info());
    this.mid.append(this.rail);
  }
  toggleInfo() {
    setInfoOn(!infoOn());
    this.drawInfo();
    window.dispatchEvent(new Event("resize")); // the picture fits its new stage
  }

  /** A button of the bars, or a key. */
  act(a: string, anchor: HTMLElement) {
    const c = this.content;
    if (a === "prev") this.host.step(-1);
    else if (a === "next") this.host.step(1);
    else if (a === "info") this.toggleInfo();
    else if (a === "zin") this.zoomStep(1);
    else if (a === "zout") this.zoomStep(-1);
    else if (a === "fit") zoomFit();
    else if (a === "actual") zoomStep(0);
    else if (a === "stop-extract") void invoke("cancel", { id: c.zip?.busy?.id });
    else if (a === "zmenu") this.zoomMenu(anchor);
    else if (a === "print" && c.text) c.text.run("print");
    else if (!this.doc?.run(a)) this.host.command(a, anchor);
  }
  private zoomMenu(anchor: HTMLElement) {
    const t = this.doc;
    const now = Math.round(this.zoomNow()?.pct ?? 100);
    const steps = t ? [50, 75, 100, 125, 150, 200, 300] : [25, 50, 100, 200, 400];
    openMenu(anchor, [
      ...(t ? [] : [{ label: "Fit", sub: "Z", checked: zoomState()?.fit, run: zoomFit }, { sep: true as const }]),
      ...steps.map((n) => ({
        label: `${n}%`,
        checked: now === n && !(!t && zoomState()?.fit),
        run: () => (t ? t.setZoom(n / 100) : zoomPct(n)),
      })),
    ]);
  }
  zoomStep(d: 1 | -1 | 0) {
    const t = this.doc;
    if (t) t.zoomStep(d);
    else zoomStep(d);
  }

  /** Keys while a text is being typed in; true when taken. */
  typingKey(ev: KeyboardEvent) {
    const mod = (ev.metaKey || ev.ctrlKey) && !ev.altKey;
    if (ev.key === "F6") {
      cycleParts(this.parts(), () => this.focus(), ev.shiftKey);
      return true;
    }
    if (mod && (ev.key === "+" || ev.key === "=")) return (this.zoomStep(1), true);
    if (mod && ev.key === "-") return (this.zoomStep(-1), true);
    if (mod && ev.key === "0") return (this.zoomStep(0), true);
    return !!this.content.text?.editKey(ev);
  }
  private parts = () => [
    this.top,
    this.content.book?.side,
    this.content.text?.el.querySelector<HTMLElement>(".vf-fmt"),
    this.rail,
    this.foot,
  ];

  /** The keys of what's shown; true when taken. */
  key(ev: KeyboardEvent) {
    const c = this.content;
    const mod = ev.metaKey || ev.ctrlKey;
    if (ev.key === "F6") {
      cycleParts(this.parts(), () => this.focus(), ev.shiftKey);
      return true;
    }
    if (barKey(ev, () => this.focus())) return true;
    if (c.text?.key(ev) || c.zip?.key(ev) || c.book?.key(ev)) return true;
    if (c.player?.key(ev)) return true;
    if (!ev.altKey && (ev.key === "+" || ev.key === "=")) return (this.zoomStep(1), true);
    if (!ev.altKey && ev.key === "-") return (this.zoomStep(-1), true);
    if (!ev.altKey && ev.key === "0") return (this.zoomStep(0), true);
    if (!mod && !ev.altKey && ev.key.toLowerCase() === "z" && c.image) {
      if (zoomed()) zoomFit();
      else zoomStep(0);
      return true;
    }
    if (mod && !ev.altKey && !ev.shiftKey && ev.key.toLowerCase() === "a") {
      this.doc?.run("select-all");
      return true;
    }
    return false;
  }
  focus() {
    const c = this.content;
    const el = c.zip?.list;
    if (this.doc) this.doc.focus();
    else if (el) el.focus({ preventScroll: true });
    else (document.activeElement as HTMLElement | null)?.blur();
  }
  /** Space in a window of its own. */
  playPause() {
    this.content.player?.toggle();
    return !!this.content.player;
  }
  hint(text: string) {
    hint(this.mid, text);
  }

  /* ---------- what goes in the middle ---------- */

  private set(slide: HTMLElement, c: Content) {
    this.made.set(slide, c);
    if (this.slide === slide) this.draw();
  }

  /** Something other than the file: loading, can't be read, only on the server. */
  card(slide: HTMLElement, c: Card) {
    slide.classList.remove("media", "text");
    slide.replaceChildren(cardEl(c));
    this.set(slide, {});
  }
  fail(p: Pane, e: Item, slide: HTMLElement, why: unknown) {
    if (!slide.isConnected) return;
    this.card(
      slide,
      failCard(p, e, say(why), {
        again: () => void this.fill(p, e, slide),
        openWith: (a) => this.host.command("open-with", a),
        info: () => !infoOn() && this.toggleInfo(),
      }),
    );
  }

  /** The file itself goes into `slide`; until it's there the slide keeps what it had. */
  async fill(p: Pane, e: Item, slide: HTMLElement, hand?: HandOff) {
    this.slide = slide;
    const have = this.made.get(slide);
    if (slide.dataset.full && have) {
      if (have.image) attachZoom(have.image);
      have.text?.shown(true);
      this.draw();
      if (have.book) this.drawInfo();
      return;
    }
    slide.dataset.full = "1";
    const k = this.kind;
    const same = () => this.slide === slide && slide.isConnected;
    try {
      if (k === "image") return await this.image(p, e, slide, same);
      if (k === "video" || k === "audio") return await this.media(p, e, slide, k, same, hand);
      if (k === "book") return await this.book(p, e, slide, same);
      if (isArchive(e.name)) return await this.archive(p, e, slide, false);
      if (k === "text" || (k === "other" && ((e.size < SMALL && !ext(e.name)) || (await looksLikeText(p, e))))) {
        if (!slide.isConnected) return;
        const done = loadCard(p, e, slide, newToken(), () => this.host.close());
        this.stop = done;
        const t = new TextView({ ...at(p, e), name: e.name, size: e.size }, () => same() && this.draw(), {
          typed: () => same() && this.typed(),
          outside: () => this.host.command("open", this.top),
          ended: (saved) => same() && (this.draw(), this.host.edited(saved)),
        });
        try {
          await t.open();
        } finally {
          done();
        }
        if (!slide.isConnected) return;
        slide.classList.remove("media");
        slide.classList.add("text");
        slide.replaceChildren(t.el);
        this.set(slide, { text: t });
        t.shown(same());
        if (same()) t.focus();
        return;
      }
      this.card(slide, {
        name: e.name,
        title: "NoExplorer can't show this kind of file",
        text: `${ext(e.name) ? `${ext(e.name).toUpperCase()} file` : "File"}, ${fmtSize(e.size)}`,
        buttons: [
          {
            id: "with",
            text: "Open with…",
            primary: true,
            run: () => this.host.command("open-with", slide.querySelector<HTMLElement>('[data-c="with"]') ?? this.top),
          },
          { id: "info", text: "Get info", run: () => !infoOn() && this.toggleInfo() },
        ],
      });
    } catch (err) {
      this.fail(p, e, slide, err);
    }
  }

  private async image(p: Pane, e: Item, slide: HTMLElement, same: () => boolean) {
    const file = { ...at(p, e), size: e.size, modified: e.modified };
    // No picture stands in while it loads: say so after a moment.
    const done = slide.querySelector("img.ph") ? () => {} : loadCard(p, e, slide, newToken(), () => this.host.close());
    let img = this.host.ahead?.(e) ?? new Image();
    const load = (url: string) =>
      new Promise<void>((ok, no) => {
        if (img.complete && img.naturalWidth && img.src === url) return ok();
        img.onload = () => ok();
        img.onerror = () => no(new Error("This file is damaged, or isn't really a picture."));
        if (img.src !== url) img.src = url;
      });
    img.alt = e.name;
    img.draggable = false;
    try {
      const own = needsDecoder(e.name);
      try {
        await load(own ? decodedUrl(file) : img.src || (await fullUrl(p, e)));
      } catch (err) {
        if (own || p.account === SAMPLE_ID || ext(e.name) === "svg")
          throw await reason(own ? decodedUrl(file) : "", err);
        // The web view can't read it: the app's own decoder may (AVIF, WebP, TIFF on older systems).
        img = new Image();
        img.alt = e.name;
        img.draggable = false;
        await load(decodedUrl(file)).catch(async (x) => Promise.reject(await reason(decodedUrl(file), x)));
      }
    } finally {
      done();
    }
    if (!slide.isConnected) return;
    slide.classList.add("media");
    slide.replaceChildren(img);
    const c: Content = {
      image: img,
      chip: isRaw(e.name) ? "Stored preview" : undefined,
      editable: canEditPhoto(e) && !["gif", "webp", "png", "avif"].includes(ext(e.name)),
      facts: `${img.naturalWidth.toLocaleString()} × ${img.naturalHeight.toLocaleString()} · ${ext(e.name).toUpperCase()}${e.modified ? ` · ${fmtDate(e.modified)}` : ""}`,
    };
    if (isRaw(e.name)) c.facts = `${ext(e.name).toUpperCase()} · ${c.facts!.replace(/ · .*?(?= · |$)/, "")}`;
    this.set(slide, c);
    if (same()) attachZoom(img);
    // Moving pictures can't be edited: known only from the file itself.
    if (canEditPhoto(e) && !c.editable)
      void pictureInfo(p, e).then((i) => {
        if (i.animated) return;
        c.editable = true;
        if (same()) this.draw();
      });
  }

  private async media(p: Pane, e: Item, slide: HTMLElement, k: "video" | "audio", same: () => boolean, hand?: HandOff) {
    const nxr = () =>
      !p.isRemote || PLAYS_HTTP_ONLY || p.account === SAMPLE_ID
        ? ""
        : docUrl({ ...at(p, e), size: e.size, modified: e.modified });
    const url = p.isRemote
      ? await invoke<string>("media_url", { ...p.where(), key: e.key, size: e.size })
      : await localMedia(e.key);
    if (!slide.isConnected) return;
    const el = document.createElement(k) as HTMLVideoElement | HTMLAudioElement;
    if (el instanceof HTMLVideoElement) {
      el.poster = posterUrl(p, e) ?? "";
      el.playsInline = true;
    }
    const play = same() && (hand?.play ?? true);
    // A big one from a server waits until it can play through (pace.ts); the rest start at once.
    const paced = el instanceof HTMLVideoElement && url.includes("?ahead=");
    el.autoplay = play && !paced;
    if (hand?.at) el.currentTime = hand.at;
    el.src = url;
    const player = new Player(el);
    if (k === "video") {
      slide.classList.add("media");
      slide.replaceChildren(el);
      // A click plays or pauses; a second one right after it is the double-click's.
      el.addEventListener("click", (ev) => (ev as MouseEvent).detail === 1 && player.toggle());
    } else {
      const art = document.createElement("div");
      art.className = "vf-audio";
      art.innerHTML = `<span></span><h2></h2><small></small>`;
      art.querySelector("span")!.innerHTML = cardEl({ name: e.name, icon: "music", title: "" }).querySelector(
        ".vf-tile",
      )!.innerHTML;
      art.querySelector("h2")!.textContent = e.name.replace(/\.[^.]+$/, "");
      const line = () =>
        (art.querySelector("small")!.textContent = [
          `${ext(e.name).toUpperCase()} audio`,
          Number.isFinite(el.duration) ? clock(el.duration) : "",
        ]
          .filter(Boolean)
          .join(", "));
      line();
      el.addEventListener("durationchange", line);
      slide.classList.remove("media");
      slide.replaceChildren(art, el);
    }
    if (paced) {
      const pace = new Pace(
        el as HTMLVideoElement,
        url,
        e.size,
        this.host.own ? null : () => this.host.command("transfer", this.top),
      );
      if (play) pace.start();
    }
    this.set(slide, {
      player,
      editable: k === "video" && canShrink(e) && !p.onDevice && !(p.isRemote && p.account === SAMPLE_ID),
    });
    let retried = false;
    el.addEventListener("error", async () => {
      if (!slide.isConnected) return;
      // If the webview won't play the loopback stream, fall back to nxr:// pieces.
      if (!retried && url.startsWith("http://127.0.0.1:") && nxr()) {
        retried = true;
        el.src = nxr();
        return;
      }
      void cant();
    });
    const cant = async () => {
      el.pause(); // taken out of the page it would play on
      player.destroy();
      const m = await mediaInfo(p, e);
      const h = ON_LINUX ? mediaHelp(k === "video" ? "video" : "sound", m?.codec ?? undefined) : null;
      this.card(slide, {
        name: e.name,
        title: h?.title ?? `This system can't play this ${k === "video" ? "video" : "sound"}`,
        text: h?.text ?? (m?.codec ? `It's ${m.codec}, which needs another app.` : "It needs another app."),
        command: h?.command,
        buttons: [
          ...(h?.buttons ?? []),
          {
            id: "with",
            text: "Open with…",
            primary: !h,
            run: () => this.host.command("open-with", slide.querySelector<HTMLElement>('[data-c="with"]') ?? this.top),
          },
          { id: "again", text: "Try again", run: () => void this.redo(p, e, slide) },
        ],
      });
    };
    if (!ON_LINUX) return;
    // GStreamer without the right decoder doesn't always say so: it plays the sound under a black picture,
    // or never gets going.
    if (el instanceof HTMLVideoElement)
      el.addEventListener(
        "playing",
        () =>
          setTimeout(async () => {
            if (!el.isConnected || el.videoWidth || !(await mediaInfo(p, e))?.codec) return;
            if (el.isConnected) void cant();
          }, 1500),
        { once: true },
      );
    if (!p.isRemote) setTimeout(() => el.isConnected && !el.readyState && !el.error && void cant(), 15000);
  }
  redo(p: Pane, e: Item, slide: HTMLElement) {
    delete slide.dataset.full;
    this.made.delete(slide);
    return this.fill(p, e, slide);
  }

  private async book(p: Pane, e: Item, slide: HTMLElement, same: () => boolean) {
    const light = slide.innerHTML;
    const token = newToken();
    const cancel = () => void invoke("viewer_cancel", { token });
    const done = loadCard(p, e, slide, token, () => (cancel(), this.host.close()));
    this.stop = () => (done(), cancel());
    let meta: Meta;
    try {
      meta = await divide(await invoke<Meta>("epub_open", { ...at(p, e), token }));
    } catch (err) {
      if (!same()) return void delete slide.dataset.full;
      throw err;
    } finally {
      done();
      if (same()) this.stop = null;
    }
    if (!same()) {
      delete slide.dataset.full;
      return void invoke("epub_close", { id: meta.id });
    }
    const book = new BookView(meta, {
      own: this.host.own,
      changed: () => same() && this.draw(),
      moved: () => {
        const f = same() && this.foot.querySelector(".vf-facts");
        if (f) f.innerHTML = book.facts();
      },
    });
    this.light = light;
    slide.classList.remove("media");
    slide.classList.add("book");
    slide.replaceChildren(book.el);
    this.set(slide, { book });
    this.drawInfo();
    this.host.menus();
    await book.start();
    if (same()) (this.draw(), book.focus());
  }

  private async archive(p: Pane, e: Item, slide: HTMLElement, yes: boolean): Promise<void> {
    if (p.isRemote && !yes)
      return this.card(slide, {
        name: e.name,
        title: "Look inside this archive?",
        text: `It's on ${p.profile?.()?.name ?? "the server"}: all ${fmtSize(e.size)} of it is downloaded to read its list.`,
        buttons: [
          {
            id: "go",
            text: "Download and open",
            primary: true,
            icon: "download",
            run: () => this.archive(p, e, slide, true).catch((err) => this.fail(p, e, slide, err)),
          },
        ],
      });
    const token = newToken();
    const cancel = () => void invoke("viewer_cancel", { token });
    let done = loadCard(p, e, slide, token, cancel);
    // A RAR or 7z can lock even its list: the password is asked for here, as a PDF's is.
    const left = new AbortController();
    const unask = askInPlace(token, async (q) => {
      done();
      if (left.signal.aborted || !slide.isConnected) return null;
      slide.classList.remove("media");
      const box = lockedCarton();
      slide.replaceChildren(box.el);
      this.set(slide, { facts: "Locked" });
      const password = await askPassword(box.slot, e.name, q.last, left.signal, "archive");
      if (password !== null) {
        this.set(slide, {});
        done = loadCard(p, e, slide, token, cancel);
      }
      return password;
    });
    this.stop = () => (done(), left.abort(), cancel());
    let list: Listing;
    try {
      list = await invoke<Listing>("archive_list", { ...at(p, e), token });
    } catch (err) {
      if (left.signal.aborted) return;
      if (say(err) === "Cancelled") return void (slide.isConnected && (await this.archive(p, e, slide, false)));
      throw err;
    } finally {
      done();
      unask();
    }
    if (!slide.isConnected) return;
    const zip = new ArchiveView(list, e.name, e.size);
    slide.classList.remove("media");
    slide.replaceChildren(zip.el);
    this.set(slide, { zip });
    if (this.slide === slide) zip.list.focus({ preventScroll: true });
  }
}

/** The decoder's own words for a picture that didn't show. */
async function reason(url: string, err: unknown) {
  if (!url) return err;
  const text = await fetch(url).then(
    (r) => (r.ok ? "" : r.text()),
    () => "",
  );
  return text ? new Error(text) : err;
}

/** Text, by its name or because it's a page of it (arrows then scroll). */
export const scrolls = (e: Item) =>
  kindOf(e.name) === "text" || isBook(e.name) || isMarkdown(e.name) || isArchive(e.name);
