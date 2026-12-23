// DOM helpers, formatting and small UI primitives (toast, text prompt). No app state here.

export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

/** This window's label: "main", or "w2", "w3"… for the extra windows (windows.ts). */
export const WIN: string = (() => {
  try {
    return getCurrentWebviewWindow().label;
  } catch {
    return "main";
  }
})();

/** A localStorage key kept per window (folders, views, split): the main window keeps the plain key. */
export const wkey = (k: string) => (WIN === "main" ? k : `${WIN}:${k}`);

/** Listens to events for this window only (the tray's and drags between windows); app-wide events
 * reach it too. The plain `listen` hears events sent to any window. */
export const listenHere = <T>(event: string, f: (e: { payload: T }) => void) =>
  getCurrentWebviewWindow().listen<T>(event, f);

/** localStorage wrapper that never throws (private windows, blocked storage). */
export const store = {
  get: (k: string) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set: (k: string, v: string) => {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* ignore */
    }
  },
};

export const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The local page above every drive ("This PC", Windows): its rows are the drives (local.rs `DRIVES`). */
export const DRIVES = "::drives";

export const IS_MAC = navigator.userAgent.includes("Mac");
export const IS_WIN = navigator.userAgent.includes("Windows");

/** A shortcut written the Mac way ("⌘W", "⌃⌘↓", "⌥⌘C") as this platform says it: unchanged on macOS,
 *  "Ctrl+W", "Ctrl+Alt+↓", "Ctrl+Alt+C" elsewhere. ⌘ and ⌃ are both Ctrl there; ⌃⌘ together is
 *  Ctrl+Alt (Win+Ctrl+arrows belong to Windows' virtual desktops), and ⌘⌫ is the Delete key. Works on
 *  whole sentences too, so labels, tooltips and help text go through it as they are. */
export function keys(s: string): string {
  if (IS_MAC) return s;
  return s.replace(/([⌃⌥⇧⌘]+)\s?(Tab|[^\s⌃⌥⇧⌘])?/g, (_, m: string, k = "") => {
    if (m === "⌘" && k === "⌫") return "Del";
    const ctrl = m.includes("⌘") || m.includes("⌃");
    const alt = m.includes("⌥") || (m.includes("⌘") && m.includes("⌃"));
    const mods = [ctrl && "Ctrl", alt && "Alt", m.includes("⇧") && "Shift"].filter(Boolean).join("+");
    const key = ({ "↵": "Enter", "⌫": "Backspace" } as Record<string, string>)[k] ?? k;
    return key ? `${mods}+${key}` : mods;
  });
}

/** Once at boot: the shortcuts written into index.html (tooltips, <kbd>, help text) as this platform says them. */
export function localizeKeys(root: ParentNode = document.body) {
  if (IS_MAC) return;
  // Templates (a remote view's markup) hold their own fragment, which the walk below doesn't enter.
  for (const t of root.querySelectorAll("template")) localizeKeys(t.content);
  const glyph = /[⌃⌥⇧⌘]/;
  for (const el of root.querySelectorAll<HTMLElement>("[title], [aria-label], [placeholder]"))
    for (const a of ["title", "aria-label", "placeholder"]) {
      const v = el.getAttribute(a);
      if (v && glyph.test(v)) el.setAttribute(a, keys(v));
    }
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) if (glyph.test(n.nodeValue!)) n.nodeValue = keys(n.nodeValue!);
}

export const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;

/** Size units: "decimal" = 1 KB is 1000 bytes (macOS Finder and Storage, most Linux file
 * managers), "binary" = 1024 (Windows Explorer); "system" = whatever this OS shows. Set in
 * Settings → Appearance (appearance.ts), kept on this computer. */
export type SizeUnits = "system" | "decimal" | "binary";
let unitBase = 1024;

export function setSizeUnits(u: SizeUnits) {
  const decimal = u === "decimal" || (u === "system" && !navigator.userAgent.includes("Windows"));
  unitBase = decimal ? 1000 : 1024;
}
setSizeUnits((store.get("sizeUnits") as SizeUnits | null) ?? "system");

export function fmtSize(n: number) {
  if (n < unitBase) return `${n} B`;
  const u = ["KB", "MB", "GB", "TB", "PB"];
  let i = -1;
  do {
    n /= unitBase;
    i++;
  } while (n >= unitBase && i < u.length - 1);
  return `${n.toFixed(n < 10 ? 1 : 0)} ${u[i]}`;
}

const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "short" });
export const fmtDate = (ms: number | null) => (ms ? dateFmt.format(new Date(ms)) : "");

let toastTimer = 0;
/** A short message at the bottom. `action` adds a button (Undo after Move to Trash, design F11);
 * the message then stays longer, and while the pointer is over it. */
export function toast(msg: string, isErr = false, action?: { label: string; run: () => unknown }) {
  const t = $("toast");
  t.textContent = msg;
  t.className = isErr ? "err" : "";
  if (action) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = action.label;
    b.onclick = () => ((t.hidden = true), action.run());
    t.append(b);
  }
  t.hidden = false;
  clearTimeout(toastTimer);
  const ms = isErr ? 6000 : action ? 6000 : 2200;
  const hide = () => (toastTimer = window.setTimeout(() => (!t.matches(":hover") ? (t.hidden = true) : hide()), ms));
  hide();
}
export const fail = (e: unknown) => toast(String(e), true);

/** Text prompt using the #ask dialog (window.prompt isn't available in every webview). */
export function askText(title: string, value = "", selectStem = false): Promise<string | null> {
  const d = $<HTMLDialogElement>("ask");
  const input = $<HTMLInputElement>("ask-input");
  setupAsk(title, "", "OK", "Cancel", false);
  input.hidden = false;
  input.value = value;
  d.showModal();
  input.focus();
  // Renaming: select the name without its extension, like Finder.
  const dot = value.lastIndexOf(".");
  if (selectStem) input.setSelectionRange(0, dot > 0 ? dot : value.length);
  return new Promise((resolve) => {
    d.addEventListener("close", () => resolve(d.returnValue === "ok" ? input.value : null), { once: true });
  });
}

function setupAsk(title: string, message: string, okLabel: string, cancelLabel: string, danger: boolean) {
  const d = $<HTMLDialogElement>("ask");
  $("ask-title").textContent = title;
  $("ask-msg").textContent = message;
  $("ask-msg").hidden = !message;
  const ok = d.querySelector<HTMLButtonElement>("button[value=ok]")!;
  ok.textContent = okLabel;
  ok.classList.toggle("danger-fill", danger);
  $("ask-cancel").textContent = cancelLabel;
  $("ask-cancel").onclick = () => d.close("cancel");
  $("ask-choice").hidden = true;
  d.returnValue = "";
}

export type PasswordTry = "first" | "wrong" | "doubt";
/** The line under a password field. */
export const passwordNote = (last: PasswordTry) =>
  last === "first"
    ? "<small>NoExplorer doesn't save it.</small>"
    : `<small class="bad" role="alert">${last === "wrong" ? "Wrong password." : "Wrong password, or the archive is damaged."} Try again.</small>`;

/** A locked file's password, in a dialog of its own: the question comes from a job, whenever it gets
 *  there, and #ask may be open. Null on Cancel. */
export function askPassword(name: string, last: PasswordTry, okLabel: string): Promise<string | null> {
  const d = document.createElement("dialog");
  d.className = "ask-pass";
  d.innerHTML = `<form method="dialog" class="ask-form"><b>This archive needs a password</b><p>${esc(name)}</p>
    <input type="password" aria-label="Password" autocomplete="off" spellcheck="false" />
    ${passwordNote(last)}
    <div class="buttons"><span class="spacer"></span><button type="button">Cancel</button><button value="ok" class="primary">${esc(okLabel)}</button></div></form>`;
  const input = d.querySelector("input")!;
  const ok = d.querySelector<HTMLButtonElement>("button.primary")!;
  ok.disabled = true;
  input.addEventListener("input", () => (ok.disabled = !input.value));
  d.querySelector<HTMLButtonElement>("button[type=button]")!.onclick = () => d.close("cancel");
  d.addEventListener("keydown", (ev) => ev.stopPropagation());
  document.body.append(d);
  d.showModal();
  input.focus();
  return new Promise((done) =>
    d.addEventListener("close", () => {
      d.remove();
      done(d.returnValue === "ok" ? input.value : null);
    }),
  );
}

/** One choice from a few (segmented buttons) in the #ask dialog: the picked value, or null on Cancel. */
export function askChoice(
  message: string,
  o: { title: string; okLabel: string; options: { label: string; value: string }[]; pick: string },
): Promise<string | null> {
  const d = $<HTMLDialogElement>("ask");
  setupAsk(o.title, message, o.okLabel, "Cancel", false);
  $("ask-input").hidden = true;
  const box = $("ask-choice");
  box.innerHTML = o.options
    .map(
      (c) =>
        `<label><input type="radio" name="ask-choice" value="${esc(c.value)}"${c.value === o.pick ? " checked" : ""} />${esc(c.label)}</label>`,
    )
    .join("");
  box.hidden = false;
  d.showModal();
  d.querySelector<HTMLButtonElement>("button[value=ok]")!.focus();
  return new Promise((resolve) => {
    d.addEventListener(
      "close",
      () =>
        resolve(d.returnValue === "ok" ? (box.querySelector<HTMLInputElement>("input:checked")?.value ?? null) : null),
      { once: true },
    );
  });
}

/** Yes/no question in the app's own #ask dialog (DESIGN.md: never the OS dialog or window.confirm).
 *  `danger`: a destructive answer: red OK, and Cancel has the focus so Enter doesn't do it by accident. */
export function confirmAsk(
  message: string,
  o: { title: string; okLabel: string; cancelLabel?: string; danger?: boolean },
): Promise<boolean> {
  const d = $<HTMLDialogElement>("ask");
  setupAsk(o.title, message, o.okLabel, o.cancelLabel ?? "Cancel", !!o.danger);
  $("ask-input").hidden = true;
  d.showModal();
  (o.danger ? $("ask-cancel") : d.querySelector<HTMLButtonElement>("button[value=ok]")!).focus();
  return new Promise((resolve) => {
    d.addEventListener("close", () => resolve(d.returnValue === "ok"), { once: true });
  });
}
