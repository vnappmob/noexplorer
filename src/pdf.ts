// Opening a PDF (design O18, ADR-080): the small half that's always loaded. pdf.js itself (pdfview.ts,
// ~2 MB with its worker) comes in the first time a PDF is opened. The PDF then reads in the Office
// viewer's chrome (officeui.ts) like a document; its bytes come through nxr://, in pieces, so a long
// one opens at once and a remote one isn't downloaded whole.

import { icon } from "./icons";
import type { OpenDoc } from "./officeview";
import { esc, passwordNote, type PasswordTry } from "./util";

/** pdf.js can't run in this webview (too old): show the PDF the webview's own way. */
export class NoPdfViewer extends Error {}

/** Opens the PDF at `url`. A locked one asks for its password in `host`; null when it's given up. */
export async function openPdf(
  url: string,
  name: string,
  host: HTMLElement,
  signal: AbortSignal,
): Promise<OpenDoc | null> {
  const m = await import("./pdfview").catch((e) => {
    console.error(e);
    throw new NoPdfViewer("This version of the system's web view is too old for NoExplorer's PDF viewer.");
  });
  const light: Node[] = [];
  const doc = await m.open(url, signal, (wrong) => {
    if (!light.length) light.push(...host.childNodes);
    return askPassword(host, name, wrong ? "wrong" : "first", signal);
  });
  if (light.length) host.replaceChildren(...light);
  return doc;
}

/** In the frame itself: the password opens it this once and isn't kept anywhere. */
export function askPassword(
  host: HTMLElement,
  name: string,
  last: PasswordTry,
  signal: AbortSignal,
  what = "file",
): Promise<string | null> {
  const f = document.createElement("form");
  f.className = "vf-card pdf-lock";
  f.innerHTML = `<span class="vf-tile">${icon("lock")}</span><b>This ${what} needs a password</b><p>${esc(name)}</p>
    <span class="pdf-pass"><input type="password" aria-label="Password" autocomplete="off" spellcheck="false" /><button class="primary" type="submit">Open</button></span>
    ${passwordNote(last)}`;
  host.replaceChildren(f);
  const input = f.querySelector("input")!;
  // Typing is the field's: no shortcut, no Space that closes the preview. Esc still closes it.
  input.addEventListener("keydown", (ev) => ev.key !== "Escape" && ev.stopPropagation());
  input.focus({ preventScroll: true });
  return new Promise((done) => {
    f.addEventListener("submit", (ev) => {
      ev.preventDefault();
      if (input.value) done(input.value);
    });
    signal.addEventListener("abort", () => done(null), { once: true });
  });
}
