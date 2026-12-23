// The PDF viewer (design O18, ADR-080): Mozilla's pdf.js, wrapped so the Office viewer (officeview.ts)
// drives it like a document's pages: the same zoom, find, go to, two-axis scroll and print. Loaded
// only when a PDF opens (pdf.ts). What a PDF could do on its own stays off: no scripts, no forms to
// fill in, no attachments opened; a web link asks first, with its whole address.

import * as pdfjs from "pdfjs-dist/legacy/build/pdf.min.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type {
  EventBus as Bus,
  PDFFindController as Finder,
  PDFLinkService as Links,
  PDFViewer as Viewer,
} from "pdfjs-dist/legacy/web/pdf_viewer.mjs";
import type { OpenDoc } from "./officeview";
import { openAddress } from "./officenotes";
import { toast } from "./util";

/** Points to CSS pixels at 100 %. */
const PT = 96 / 72;
/** How much is read at a time, and up to which size the rest is read ahead (the file is near). */
const CHUNK = 256 * 1024;
const AHEAD = 30 * 1024 * 1024;

export type Outline = { title: string; dest: unknown; url: string | null; items: Outline[] };
type Count = { total: number; current: number };

/** The viewer half reads pdf.js from where the first half left it: it loads second. */
const parts = import("pdfjs-dist/legacy/web/pdf_viewer.mjs");

/** The PDF's pieces, read from nxr:// as pdf.js asks for them. */
class Pieces extends pdfjs.PDFDataRangeTransport {
  private stop = new AbortController();
  constructor(
    private url: string,
    size: number,
    first: Uint8Array,
    private failed: (e: Error) => void,
  ) {
    super(size, first);
  }
  override requestDataRange(begin: number, end: number) {
    void this.read(begin, end).then(
      (b) => !this.stop.signal.aborted && this.onDataRange(begin, b),
      (e) => !this.stop.signal.aborted && this.failed(e as Error),
    );
  }
  /** One piece; the backend may answer with less than asked for (it caps an answer's size). */
  private async read(begin: number, end: number) {
    const out = new Uint8Array(end - begin);
    let at = begin;
    let tries = 0;
    while (at < end) {
      try {
        const got = await range(this.url, at, end, this.stop.signal);
        if (!got.bytes.length || got.whole) throw new Error("The file changed while it was being read");
        out.set(got.bytes.subarray(0, end - at), at - begin);
        at += got.bytes.length;
      } catch (e) {
        if (this.stop.signal.aborted || ++tries > 2) throw e;
        await new Promise((r) => setTimeout(r, 400 * tries));
      }
    }
    return out;
  }
  override abort() {
    this.stop.abort();
  }
}

async function range(url: string, from: number, to: number, signal: AbortSignal) {
  const r = await fetch(url, { headers: { Range: `bytes=${from}-${to - 1}` }, signal });
  if (!r.ok) throw new Error((await r.text().catch(() => "")).slice(0, 300) || `The file can't be read (${r.status})`);
  const size = Number(/\/(\d+)$/.exec(r.headers.get("content-range") ?? "")?.[1] ?? 0);
  return { bytes: new Uint8Array(await r.arrayBuffer()), size, whole: r.status !== 206 || !size };
}

const asset = (dir: string) => new URL(`/pdfjs/${dir}/`, location.href).href;

/** Opens the PDF at `url`. `ask` answers for a password (null: given up → null). */
export async function open(
  url: string,
  signal: AbortSignal,
  ask: (wrong: boolean) => Promise<string | null>,
): Promise<OpenDoc | null> {
  const first = await range(url, 0, CHUNK, signal);
  let broke: Error | null = null;
  let onBreak = (e: Error): void => {
    broke = e;
  };
  const src =
    first.whole || first.size <= first.bytes.length
      ? { data: first.bytes }
      : { range: new Pieces(url, first.size, first.bytes, (e) => onBreak(e)), length: first.size };
  // Ours, not pdf.js's own: it only starts one from an http(s) page, and the app's is tauri://.
  const thread = new Worker(workerUrl, { type: "module" });
  const worker = new pdfjs.PDFWorker({ port: thread } as unknown as ConstructorParameters<typeof pdfjs.PDFWorker>[0]);
  const task = pdfjs.getDocument({
    ...src,
    worker,
    rangeChunkSize: CHUNK,
    disableStream: true,
    disableAutoFetch: !(url.includes("/~local/") && first.size <= AHEAD),
    cMapUrl: asset("cmaps"),
    standardFontDataUrl: asset("standard_fonts"),
    wasmUrl: asset("wasm"),
    iccUrl: asset("iccs"),
    useWorkerFetch: false,
    enableXfa: false,
    verbosity: 0,
  } as Parameters<typeof pdfjs.getDocument>[0]);
  const end = () => {
    void task.destroy().catch(() => {});
    worker.destroy();
    thread.terminate();
  };
  let given = false;
  try {
    const pdf = await new Promise<PDFDocumentProxy | null>((ok, no) => {
      onBreak = (e) => {
        broke = e;
        no(e);
      };
      thread.addEventListener("error", (e) => no(new Error(e.message || "The PDF viewer didn't start")));
      signal.addEventListener("abort", () => ok(null), { once: true });
      if (signal.aborted) return ok(null);
      if (broke) return no(broke);
      task.onPassword = (answer: (p: string) => void, why: number) =>
        void ask(why === pdfjs.PasswordResponses.INCORRECT_PASSWORD).then((p) =>
          p === null ? ((given = true), ok(null)) : answer(p),
        );
      task.promise.then(ok, no);
    });
    if (!pdf || given) return (end(), null);
    const page = await pdf.getPage(1);
    const v = page.getViewport({ scale: 1 });
    const outline = ((await pdf.getOutline().catch(() => null)) ?? []) as unknown as Outline[];
    const inner = await parts;
    return {
      id: 0,
      kind: "pdf",
      pages: pdf.numPages,
      exact: true,
      width: v.width,
      height: v.height,
      sizes: [],
      simplified: false,
      pdf: new Pdf(pdf, inner, outline, end, (f) => (onBreak = f)),
    };
  } catch (e) {
    end();
    const n = (e as Error)?.name;
    if (n === "InvalidPDFException") throw new Error("This file isn't a PDF, or it's damaged.");
    throw e;
  }
}

/** An open PDF: its viewer, its pages as pictures, its outline. */
export class Pdf {
  constructor(
    private pdf: PDFDocumentProxy,
    private inner: Awaited<typeof parts>,
    readonly outline: Outline[],
    private end: () => void,
    private onBreak: (f: (e: Error) => void) => void,
  ) {}
  private text: Promise<boolean> | null = null;

  viewer(root: HTMLElement, failed: (why: string) => void) {
    this.onBreak((e) => failed(e.message));
    return new PdfPages(root, this.pdf, this.inner);
  }

  /** Page `i`'s size in points, turned as it's shown. */
  async size(i: number) {
    const v = (await this.pdf.getPage(i + 1)).getViewport({ scale: 1 });
    return { width: v.width, height: v.height };
  }

  /** Paints page `i` into `canvas`, `w` CSS px wide. */
  async paint(i: number, canvas: HTMLCanvasElement, w: number, dpr: number, print = false) {
    const page = await this.pdf.getPage(i + 1);
    const one = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: (w * dpr) / one.width });
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${(w * one.height) / one.width}px`;
    await page.render({ canvas, viewport, intent: print ? "print" : "display" }).promise;
    if (print) page.cleanup();
    return true;
  }

  /** Whether any page has text (a scan has none). */
  hasText() {
    return (this.text ??= (async () => {
      for (let i = 1; i <= this.pdf.numPages; i++) {
        const t = await (await this.pdf.getPage(i)).getTextContent();
        if (t.items.some((x) => "str" in x && x.str.trim())) return true;
      }
      return false;
    })().catch(() => true));
  }

  close() {
    this.end();
  }
}

/** pdf.js's viewer with the methods and events of amba's PageViewer (officeview.ts `Pages`). */
export class PdfPages extends EventTarget {
  readonly element = document.createElement("div");
  private viewer: Viewer;
  private links: Links;
  private finder: Finder;
  private bus: Bus;
  private off = new AbortController();
  private ready = false;
  private want: number | "fit-width" | "fit-page" = PT;
  private two = false;
  private query: { text: string; o: { caseSensitive?: boolean; wholeWord?: boolean } } | null = null;
  private count: Count = { total: 0, current: -1 };
  private found: ((c: Count) => void) | null = null;
  private all: Promise<string> | null = null;

  constructor(
    root: HTMLElement,
    private pdf: PDFDocumentProxy,
    inner: Awaited<typeof parts>,
  ) {
    super();
    const signal = this.off.signal;
    this.element.className = "px";
    this.element.tabIndex = 0;
    this.element.innerHTML = `<div class="pdfViewer"></div>`;
    root.append(this.element);
    this.bus = new inner.EventBus();
    this.links = new inner.PDFLinkService({
      eventBus: this.bus,
      externalLinkRel: "noopener noreferrer",
      ignoreDestinationZoom: true,
    });
    this.finder = new inner.PDFFindController({ eventBus: this.bus, linkService: this.links });
    // Its own way scrolls every box around the page, the preview included.
    const f = this.finder as unknown as {
      _scrollMatches: boolean;
      _selected: { pageIdx: number; matchIdx: number };
      scrollMatchIntoView: (o: { element?: HTMLElement; pageIndex?: number; matchIndex?: number }) => void;
    };
    f.scrollMatchIntoView = ({ element, pageIndex, matchIndex }) => {
      const at = f._selected;
      if (!f._scrollMatches || !element || matchIndex !== at.matchIdx || pageIndex !== at.pageIdx) return;
      f._scrollMatches = false;
      this.reveal(element);
    };
    this.viewer = new inner.PDFViewer({
      container: this.element,
      eventBus: this.bus,
      linkService: this.links,
      findController: this.finder,
      annotationMode: pdfjs.AnnotationMode.ENABLE,
      annotationEditorMode: pdfjs.AnnotationEditorType.DISABLE,
      imageResourcesPath: "/pdfjs/images/",
      removePageBorders: true,
      supportsPinchToZoom: false,
      abortSignal: signal,
    } as unknown as ConstructorParameters<typeof inner.PDFViewer>[0]);
    this.links.setViewer(this.viewer);
    const fire = (name: string, detail?: unknown) => this.dispatchEvent(new CustomEvent(name, { detail }));
    this.bus.on("pagesinit", () => {
      this.ready = true;
      this.element.querySelectorAll<HTMLElement>(".page").forEach((p, i) => {
        p.classList.add("amba-page"); // What the zoom looks for to keep its place (officeview.ts).
        p.dataset.page = String(i);
      });
      this.applyZoom();
      fire("pagechange");
    });
    this.bus.on("pagechanging", () => fire("pagechange"));
    this.bus.on("scalechanging", () => fire("zoomchange"));
    const counted = (m?: { current: number; total: number }) => {
      if (!m) return;
      this.count = { total: m.total, current: m.current - 1 };
      fire("findcount", this.count);
    };
    this.bus.on("updatefindmatchescount", (e: { matchesCount: { current: number; total: number } }) =>
      counted(e.matchesCount),
    );
    this.bus.on("updatefindcontrolstate", (e: { state: number; matchesCount: { current: number; total: number } }) => {
      counted(e.matchesCount);
      if (e.state === inner.FindState.PENDING) return;
      this.found?.(this.count);
      this.found = null;
    });
    this.element.addEventListener("click", (ev) => this.follow(ev), { capture: true, signal });
    this.element.addEventListener("auxclick", (ev) => this.follow(ev), { capture: true, signal });
    // Everything stays selected until something else is.
    this.element.addEventListener("mousedown", () => (this.all = null), { signal });
    this.viewer.setDocument(pdf);
    this.links.setDocument(pdf, null);
  }

  /** A web or mail link asks first; one inside the PDF is pdf.js's; anything else goes nowhere. */
  private follow(ev: MouseEvent) {
    const a = (ev.target as Element).closest?.("a");
    const to = a?.getAttribute("href");
    if (!a || to === undefined || to === null) return;
    if (to === "" || to.startsWith("#") || to.startsWith(`${location.origin}${location.pathname}#`)) {
      if (ev.type === "auxclick") ev.preventDefault();
      return;
    }
    ev.preventDefault();
    ev.stopImmediatePropagation();
    if (ev.button <= 1) void openAddress(to);
  }

  goTo(o: Outline) {
    if (o.url) return void openAddress(o.url);
    if (o.dest) void this.links.goToDestination(o.dest as string | unknown[]);
  }

  /** `el` near the middle, scrolling the pages only. */
  private reveal(el: HTMLElement) {
    const box = this.element.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (r.top < box.top + 60 || r.bottom > box.bottom - 40)
      this.element.scrollTop += r.top - box.top - box.height * 0.35;
    if (r.left < box.left || r.right > box.right) this.element.scrollLeft += r.left - box.left - box.width / 2;
  }

  pageCount() {
    return this.pdf.numPages;
  }
  currentPage() {
    return this.viewer.currentPageNumber - 1;
  }
  /** Pixels a point, as amba's. */
  zoom() {
    return (this.ready ? this.viewer.currentScale : 1) * PT;
  }
  setZoom(z: number | "fit-width" | "fit-page") {
    this.want = z;
    if (this.ready) this.applyZoom();
  }
  private applyZoom() {
    const z = this.want;
    if (z === "fit-width") this.viewer.currentScaleValue = "page-width";
    else if (z === "fit-page") this.viewer.currentScaleValue = "page-fit";
    else {
      const now = this.viewer.currentScale;
      // Drawn sharp once a pinch rests; until then the pages are the ones there, scaled.
      if (Math.abs(z / PT - now) > 0.004) this.viewer.updateScale({ scaleFactor: z / PT / now, drawingDelay: 150 });
    }
  }
  get spread() {
    return this.two;
  }
  setSpread(on: boolean) {
    this.two = on;
    this.viewer.spreadMode = on ? 1 : 0;
    this.applyZoom();
  }
  scrollToPage(i: number) {
    this.viewer.currentPageNumber = i + 1;
  }

  find(text: string, o: { caseSensitive?: boolean; wholeWord?: boolean }): Promise<Count> {
    this.query = { text, o };
    this.found?.({ total: 0, current: -1 });
    this.count = { total: 0, current: -1 };
    return new Promise((ok) => {
      this.found = ok;
      this.look("", false);
    });
  }
  private look(type: "" | "again", back: boolean) {
    if (!this.query) return this.count;
    const { text, o } = this.query;
    this.bus.dispatch("find", {
      source: this,
      type,
      query: text,
      caseSensitive: !!o.caseSensitive,
      entireWord: !!o.wholeWord,
      highlightAll: true,
      findPrevious: back,
      matchDiacritics: false,
    });
    return this.count;
  }
  findNext() {
    return this.look("again", false);
  }
  findPrev() {
    return this.look("again", true);
  }
  clearFind() {
    this.query = null;
    this.count = { total: 0, current: -1 };
    this.found?.(this.count);
    this.found = null;
    this.bus.dispatch("findbarclose", { source: this });
  }

  getSelectionText() {
    const s = document.getSelection();
    if (!s || s.isCollapsed || !this.element.contains(s.anchorNode)) return "";
    return pdfjs.normalizeUnicode(s.toString().replaceAll("\0", ""));
  }
  /** ⌘A: the pages on screen show as selected; Copy takes the text of all of them. */
  selectAll() {
    document.getSelection()?.selectAllChildren(this.element);
    this.all = this.viewer.getAllText().then((t: string | null) => t ?? "");
    this.all.catch(() => {});
  }
  /** Copies every page's text after ⌘A; false when only a part is selected. */
  copyAll() {
    const all = this.all;
    if (!all) return false;
    // The text of a long PDF takes a moment: the clipboard waits for it, still within the key press.
    const blob = all.then((t) => new Blob([t], { type: "text/plain" }));
    void navigator.clipboard
      .write([new ClipboardItem({ "text/plain": blob })])
      .then(() => toast("Copied"))
      .catch((e) => toast(`Can't copy: ${String(e)}`, true));
    return true;
  }

  /** Only a document being edited is read again. */
  reset(_: unknown) {}
  destroy() {
    this.off.abort();
    this.finder.setDocument(null as unknown as PDFDocumentProxy);
    this.viewer.setDocument(null as unknown as PDFDocumentProxy);
    this.links.setDocument(null as unknown as PDFDocumentProxy);
    this.element.remove();
  }
}
