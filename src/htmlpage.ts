// An HTML file as a page (design X15, ADR-095), in the text viewer and beside its source while it's
// edited. A file from anywhere is a stranger's program, so it's shown behind three walls:
//  - two frames without an origin (sandbox): the page can't reach the app, its commands or its storage;
//  - a policy (CSP) that lets in only what was agreed to: pictures, styles and fonts of its own folder
//    (webpage.rs), the web's after Load it, its scripts after Run scripts…;
//  - the outer frame's `frame-src about:`: the page can't take itself to another address, which would
//    carry off what it knows even with everything else closed.
// Scripts are off each time a file is opened, and can only be turned on where a page made to get out was
// seen to stay in (`page_open` says; scripts/qa-html-page has that page).

import { BASE } from "./bookcut";
import { cardEl } from "./frame";
import { bridge } from "./htmlbridge";
import { icon } from "./icons";
import { invoke } from "./ipc";
import { SAMPLE_ID } from "./state";
import { confirmAsk, esc, plural, toast } from "./util";

/** What the person let this page have; nothing is remembered once the file is left. */
export type Allowed = { scripts: boolean; web: boolean; beside: boolean };
export type PageSrc = { account: string; container: string; key: string; name: string };
type Host = {
  /** Something the bars say changed: words found. */
  changed(): void;
  scrolled?(at: number): void;
  openOutside?(): void;
  /** While it's edited its scripts stay off, and nothing offers them. */
  editing?: boolean;
};
type Needs = { scripts: boolean; web: string[]; beside: string[]; kinds: Set<string> };

const JS = /^(|module|text\/(java|ecma)script|application\/(x-)?(java|ecma)script)$/i;
const WEB = /^https?:/i;
/** With its scripts on the page can speak for the bridge: only keys that do no harm are heard. */
const TAME = (m: { key: string; metaKey: boolean; ctrlKey: boolean }) =>
  m.key === "Escape" || m.key === "F3" || ((m.metaKey || m.ctrlKey) && "fgw+=-0".includes(m.key.toLowerCase()));

/** The page's own text with what the frame needs put first in it, and what it asks for. */
export function prepare(text: string, allowed: Allowed, folder: string, nonce: string) {
  const doc = new DOMParser().parseFromString(text, "text/html"); // runs and fetches nothing
  const had = doc.querySelector("base[href]")?.getAttribute("href") ?? "";
  const base = WEB.test(had) ? had : folder;
  const needs: Needs = { scripts: false, web: [], beside: [], kinds: new Set() };
  const ask = (kind: string, url: string | null | undefined) => {
    const u = url?.trim();
    if (!u || /^(data|blob|about|javascript|#)/i.test(u)) return;
    const full = u.startsWith("//") ? `https:${u}` : u;
    if (WEB.test(full) || (WEB.test(base) && !/^\w[\w+.-]*:/.test(full))) {
      let host = "";
      try {
        host = new URL(full, base).host;
      } catch {
        return;
      }
      if (!needs.web.includes(host)) needs.web.push(host);
      needs.kinds.add(kind);
    } else if (!/^\w[\w+.-]*:|^[\\/]|(^|\/)\.\.(\/|$)/.test(full)) {
      const name = full.replace(/[?#].*$/, "");
      if (name && !needs.beside.includes(name)) needs.beside.push(name);
    }
  };
  const css = (s: string | null) => {
    for (const m of (s ?? "").matchAll(/@import\s+(?:url\()?\s*["']?([^"')\s;]+)|url\(\s*["']?([^"')]+)/gi))
      ask(
        m[1] || /\.css\b/.test(m[2]) ? "style" : /\.(woff2?|ttf|otf)\b/i.test(m[2]) ? "font" : "picture",
        m[1] ?? m[2],
      );
  };
  for (const el of doc.querySelectorAll("*")) {
    const tag = el.localName;
    if (tag === "script") {
      if (!JS.test(el.getAttribute("type") ?? "")) continue;
      needs.scripts = true;
      if (allowed.scripts) ask("script", el.getAttribute("src"));
      continue;
    }
    if (tag === "img" || tag === "source" || tag === "video" || tag === "audio" || tag === "input") {
      ask(tag === "img" || tag === "input" ? "picture" : "file", el.getAttribute("src"));
      ask("picture", el.getAttribute("poster"));
      const set = el.getAttribute("srcset");
      if (set && !el.getAttribute("src")) ask("picture", set.trim().split(/\s/)[0]);
    } else if (tag === "link" && /\bstylesheet\b/i.test(el.getAttribute("rel") ?? ""))
      ask("style", el.getAttribute("href"));
    else if (tag === "style") css(el.textContent);
    else if (tag === "image") ask("picture", el.getAttribute("href") ?? el.getAttribute("xlink:href"));
    if (el.hasAttribute("style")) css(el.getAttribute("style"));
    if (el.hasAttribute("background")) ask("picture", el.getAttribute("background"));
    if (!needs.scripts && el.getAttributeNames().some((n) => n.startsWith("on"))) needs.scripts = true;
  }
  // Pages that go elsewhere by themselves, and connections made ahead.
  for (const el of doc.querySelectorAll(
    'base, meta[http-equiv="refresh" i], meta[http-equiv="x-dns-prefetch-control" i], link[rel~="preconnect" i], link[rel~="dns-prefetch" i], link[rel~="prefetch" i], link[rel~="manifest" i], script[type="speculationrules" i]',
  ))
    el.remove();
  // The frame counts as one with scripts (the bridge's), so it would hide what's meant for their absence.
  if (!allowed.scripts) for (const el of doc.querySelectorAll("noscript")) el.replaceWith(...el.childNodes);

  const near = allowed.beside ? folder : "";
  const web = allowed.web ? "https:" : "";
  const seen = `data: blob: ${near} ${web}`;
  const policy = [
    "default-src 'none'",
    allowed.scripts
      ? `script-src 'unsafe-inline' 'unsafe-eval' data: blob: ${near} ${web}`
      : `script-src 'nonce-${nonce}'`,
    `style-src 'unsafe-inline' ${near} ${web}`,
    `img-src ${seen}`,
    `media-src ${seen}`,
    `font-src data: ${near} ${web}`,
    allowed.scripts ? "connect-src data: blob:; worker-src data: blob:" : "",
    "form-action 'none'",
  ]
    .filter(Boolean)
    .join("; ")
    .replace(/ +(;|$)/g, "$1")
    .replace(/ +/g, " ");
  const meta = (p: string) => `<meta http-equiv="Content-Security-Policy" content="${p}" data-nx>`;
  // The base before the policy, which allows no other. A page's own meta charset says nothing here.
  const first = `<base href="${esc(base)}" data-nx>${meta(`${policy}; base-uri 'none'`)}<meta name="referrer" content="no-referrer" data-nx><style data-nx>html{background:#fff;color-scheme:light}::highlight(nx-f){background:#ffe48a;color:#000}::highlight(nx-n){background:#ff9f1c;color:#000}</style>`;
  const script = `<script${allowed.scripts ? "" : ` nonce="${nonce}"`} data-nx>${bridge(allowed.scripts)}</script>`;
  const type = doc.doctype ? new XMLSerializer().serializeToString(doc.doctype) : "";
  const attrs = [...doc.documentElement.attributes].map((a) => ` ${a.name}="${esc(a.value)}"`).join("");
  const rest = doc.head.innerHTML + "</head>" + doc.body.outerHTML;
  const html = `${type}<html${attrs}><head>${first}${script}${rest}</html>`;
  // A frame in a frame has its parent's policy too, so the outer one repeats it, but for the base: refusing
  // any there would refuse the one inside.
  const outer = `<!doctype html>${meta(`${policy}; frame-src about:`)}<style>html,body{margin:0;height:100%;overflow:hidden;background:#fff}iframe{display:block;border:0;width:100%;height:100%}</style><iframe sandbox="${sandbox(allowed)}" srcdoc="${esc(html)}"></iframe>`;
  return { outer, html, needs };
}
/** Forms answer their page's scripts, and are sent nowhere (`form-action 'none'`). */
const sandbox = (a: Allowed) => `allow-scripts${a.scripts ? " allow-forms" : ""}`;

const listing = (names: string[], max = 2) =>
  names.length > max + 1 ? `${names.slice(0, max).join(", ")} and ${names.length - max} others` : names.join(", ");

export class HtmlPage {
  readonly el = document.createElement("div");
  private bars = document.createElement("div");
  private stage = document.createElement("div");
  private frame: HTMLIFrameElement | null = null;
  private card: HTMLElement | null = null;
  private id = 0;
  private canScript = false;
  private folder = "";
  private text = "";
  private needs: Needs | null = null;
  private z = 1;
  private over = false;
  private loaded = false;
  /** How far down it is, 0–1. */
  at = 0;
  hits = { n: 0, at: -1 };
  /** The words selected in it. */
  words = "";

  constructor(
    private src: PageSrc,
    readonly allowed: Allowed,
    private host: Host,
  ) {
    this.el.className = "vf-html";
    this.bars.className = "vf-html-bars";
    this.stage.className = "vf-html-stage";
    this.el.append(this.bars, this.stage);
    this.bars.addEventListener("click", (ev) => {
      const a = (ev.target as Element).closest<HTMLElement>("[data-h]")?.dataset.h;
      if (a === "scripts") void this.runScripts();
      else if (a === "off") this.scriptsOff();
      else if (a === "load") void this.load();
    });
    window.addEventListener("message", this.heard);
  }

  async open(text: string) {
    if (this.src.account !== SAMPLE_ID) {
      const { account, container, key } = this.src;
      const got = await invoke<{ id: number; scripts: boolean }>("page_open", { account, container, key });
      this.id = got.id;
      this.canScript = got.scripts;
      if (this.over) return this.destroy();
    }
    this.folder = `${BASE}/~page/${this.id}/`;
    this.draw(text);
  }
  destroy() {
    this.over = true;
    window.removeEventListener("message", this.heard);
    this.el.remove();
    this.frame = null;
    if (this.id) void invoke("page_close", { id: this.id });
    this.id = 0;
  }

  /** The whole page again: another file on disk, or something more let in. */
  draw(text = this.text) {
    this.text = text;
    const nonce = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const made = prepare(text, this.allowed, this.folder, nonce);
    this.needs = made.needs;
    this.back = this.at;
    this.loaded = false;
    this.words = "";
    const f = document.createElement("iframe");
    f.setAttribute("sandbox", sandbox(this.allowed));
    f.title = this.src.name;
    f.srcdoc = made.outer;
    this.frame?.remove();
    this.card?.remove();
    this.card = null;
    this.stage.append((this.frame = f));
    this.drawBars();
  }
  /** Typed in beside it: the page changes where the text did. */
  put(text: string) {
    if (!this.loaded || this.card) return this.draw(text);
    this.text = text;
    const { html, needs } = prepare(text, this.allowed, this.folder, "x");
    this.needs = needs;
    this.drawBars();
    this.tell({ do: "put", html, z: this.z });
  }
  private back = 0;

  /* ---------- to and from the frame ---------- */

  private get inner() {
    return this.frame?.contentWindow?.[0] ?? null;
  }
  private tell(m: Record<string, unknown>) {
    this.inner?.postMessage(m, "*");
  }
  private refusals = 0;
  private heard = (ev: MessageEvent) => {
    const m = ev.data as { nx?: number; k?: string; [x: string]: unknown };
    if (!m || m.nx !== 1 || !ev.source || ev.source !== this.inner || !this.frame) return;
    const num = (v: unknown) => (Number.isFinite(v) ? (v as number) : 0);
    if (m.k === "ready") {
      this.loaded = true;
      if (this.z !== 1) this.tell({ do: "zoom", z: this.z });
      if (this.back) this.tell({ do: "to", at: this.back });
      if (this.query) this.tell({ do: "find", q: this.query, go: false });
    } else if (m.k === "at") {
      this.at = Math.min(1, Math.max(0, num(m.at)));
      this.host.scrolled?.(this.at);
    } else if (m.k === "hits") {
      this.hits = { n: num(m.n), at: num(m.at) };
      this.host.changed();
    } else if (m.k === "sel") this.words = String(m.text ?? "").slice(0, 1e6);
    else if (m.k === "blank") this.blank();
    else if (m.k === "link") void this.link(String(m.to ?? ""), String(m.text ?? "").slice(0, 80));
    else if (m.k === "down") {
      for (const type of ["pointerdown", "mousedown"])
        this.frame.dispatchEvent(new MouseEvent(type, { bubbles: true }));
    } else if (m.k === "key") {
      const { key, code, metaKey, ctrlKey, altKey, shiftKey, repeat } = m as unknown as KeyboardEvent;
      const k = { key: String(key), metaKey: !!metaKey, ctrlKey: !!ctrlKey };
      if (this.allowed.scripts && !TAME(k)) return;
      const init = { ...k, code: String(code), altKey: !!altKey, shiftKey: !!shiftKey, repeat: !!repeat };
      this.frame.dispatchEvent(new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true }));
    } else if (m.k === "menu" && !this.allowed.scripts) {
      const b = this.frame.getBoundingClientRect();
      const at = { clientX: b.left + num(m.x), clientY: b.top + num(m.y), button: 2 };
      this.frame.dispatchEvent(new MouseEvent("contextmenu", { ...at, bubbles: true, cancelable: true }));
    }
  };

  private asking = false;
  private async link(to: string, text: string) {
    // A page with scripts could ask without end.
    if (this.asking || document.querySelector("dialog[open]") || this.refusals > 2) return;
    if (!/^(https?|mailto):/i.test(to) || to.startsWith(BASE)) {
      if (to.startsWith(this.folder))
        toast("Links to other files don't open here. Open the page in your browser for that");
      return;
    }
    this.asking = true;
    const mail = /^mailto:/i.test(to);
    const says = text && !to.includes(text) ? `The page calls it “${text}”. It goes to ` : "";
    const ok = await confirmAsk(says + to, {
      title: mail ? "Write to this address?" : "Open this link in your browser?",
      okLabel: "Open",
    });
    this.asking = false;
    this.refusals = ok || !this.allowed.scripts ? 0 : this.refusals + 1;
    if (!ok) return;
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    void openUrl(to).catch((e) => toast(String(e), true));
  }

  /* ---------- what it may have ---------- */

  private drawBars() {
    const n = this.needs!;
    const { scripts, web, beside } = this.allowed;
    const bar = (i: string, text: string, small: string, id: string, label: string) =>
      `<div class="vf-html-bar" role="status">${icon(i)}<span>${esc(text)} <small>${esc(small)}</small></span>${id ? `<button type="button" data-h="${id}">${esc(label)}</button>` : ""}</div>`;
    let out = "";
    if (scripts)
      out += bar(
        "alert",
        "Scripts are on for this page.",
        web ? "It can send what it shows, and what you type, to the web." : "They turn off when you close it.",
        "off",
        "Turn off",
      );
    else if (n.scripts && !this.host.editing && !this.card)
      out += this.canScript
        ? bar("alert", "This page has scripts.", "They're off, so some parts may not work.", "scripts", "Run scripts…")
        : bar("alert", "This page has scripts.", "They don't run here, so some parts may not work.", "", "");
    if (!beside && n.beside.length)
      out += bar(
        "download",
        n.beside.length === 1
          ? "This page uses a file beside it."
          : `This page uses ${plural(n.beside.length, "file")} beside it.`,
        listing(n.beside),
        "load",
        n.beside.length === 1 ? "Load it" : "Load them",
      );
    else if (!web && n.web.length) {
      const what = n.kinds.size === 1 && n.kinds.has("picture") ? "Pictures" : "Parts";
      out += bar(
        "cloud",
        `${what} of this page are on the web, not in this file.`,
        `Loading them tells ${listing(n.web)} that you opened the page.`,
        "load",
        "Load them",
      );
    }
    if (this.bars.innerHTML !== out) this.bars.innerHTML = out;
  }
  private async load() {
    const n = this.needs!;
    if (!this.allowed.beside && n.beside.length) this.allowed.beside = true;
    else {
      if (this.allowed.scripts && !(await this.leaky("Load from the web while scripts are on?", "Load them"))) return;
      this.allowed.web = true;
    }
    if (!this.over) this.draw();
  }
  private leaky = (title: string, okLabel: string) =>
    confirmAsk(
      "With both, this page can send what it shows, what's in it and what you type in it to anyone on the web. Go on only if you know who made this file.",
      { title, okLabel, cancelLabel: "Cancel", danger: true },
    );
  /** Always asked, never remembered. */
  async runScripts() {
    if (!this.canScript || this.allowed.scripts || this.host.editing) return;
    const title = `Run the scripts in “${this.src.name}”?`;
    const ok = this.allowed.web
      ? await this.leaky(title, "Run scripts")
      : await confirmAsk(
          "Scripts are small programs. A bad one can show fake messages, ask for passwords or make this window slow. Run them only if you know who made this file.\n\nThey can't open your other files or your accounts in NoExplorer, and the web stays off.",
          { title, okLabel: "Run scripts", cancelLabel: "Keep them off", danger: true },
        );
    if (!ok || this.over) return;
    this.allowed.scripts = true;
    this.refusals = 0;
    this.draw();
  }
  private scriptsOff() {
    this.allowed.scripts = false;
    this.draw();
  }
  private blank() {
    if (this.card || !this.needs?.scripts || this.allowed.scripts || this.host.editing) return;
    const run = this.canScript
      ? [{ id: "run", text: "Run scripts…", primary: true, run: () => this.runScripts() }]
      : [];
    const out = this.host.openOutside;
    this.card = cardEl({
      name: this.src.name,
      title: "This page needs its scripts",
      text: this.canScript
        ? "It's empty without them. They're off until you turn them on."
        : "It's empty without them, and they don't run here.",
      buttons: [...run, ...(out ? [{ id: "out", text: "Open in browser", primary: !run.length, run: out }] : [])],
    });
    const over = document.createElement("div");
    over.className = "vf-html-over";
    over.append(this.card);
    this.stage.append((this.card = over));
    this.drawBars();
  }

  /* ---------- what the viewer asks of it ---------- */

  private query = "";
  find(q: string, go: boolean) {
    this.query = q;
    if (!q) this.hits = { n: 0, at: -1 };
    this.tell({ do: "find", q, go });
  }
  step(d: number) {
    this.tell({ do: "step", d });
  }
  zoom(z: number) {
    this.z = z;
    this.tell({ do: "zoom", z });
  }
  by(x: number, y: number) {
    this.tell({ do: "by", x, y });
  }
  to(at: number) {
    this.at = this.back = at;
    this.tell({ do: "to", at });
  }
  selectAll() {
    this.tell({ do: "all" });
  }
  focus() {
    this.inner?.focus();
  }

  /** The page on paper, into `box`: a frame per sheet, as high as the sheet, each at its own part. */
  async print(box: HTMLElement, w: string, h: string) {
    const nonce = "p" + Math.random().toString(36).slice(2);
    const { outer } = prepare(this.text, this.allowed, this.folder, nonce);
    const sheet = (i: number) =>
      new Promise<number>((ok) => {
        const d = document.createElement("div");
        d.className = "ox-pp vf-print-page";
        d.style.width = w;
        d.style.height = h;
        const f = document.createElement("iframe");
        f.setAttribute("sandbox", sandbox(this.allowed));
        f.srcdoc = outer;
        const end = (n: number) => (window.removeEventListener("message", on), clearTimeout(late), ok(n));
        // A picture that never comes doesn't hold up the paper for good.
        const late = setTimeout(() => end(1), 15_000);
        const on = (ev: MessageEvent) => {
          if (ev.source !== f.contentWindow?.[0] || ev.data?.nx !== 1) return;
          if (ev.data.k === "load")
            f.contentWindow![0].postMessage({ do: "paper", h: f.getBoundingClientRect().height, i }, "*");
          else if (ev.data.k === "paper") end(Math.max(1, Math.min(1e5, Number(ev.data.n) || 1)));
        };
        window.addEventListener("message", on);
        d.append(f);
        box.append(d);
      });
    const n = await sheet(0);
    const some = Math.min(n, SHEETS);
    for (let i = 1; i < some; i += 6)
      await Promise.all(Array.from({ length: Math.min(6, some - i) }, (_, k) => sheet(i + k)));
    if (n > some) toast(`Printing the first ${some} of ${n.toLocaleString()} pages`);
  }
}
const SHEETS = 100;
