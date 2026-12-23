// Opening an Office document or a PDF for its chrome (officeui.ts), for the preview and for windows of
// their own: the Downloading card with Cancel while a file comes from a server (viewer.rs), the
// document's memory given back when it closes.

import { kindOf } from "./files";
import { infoRail } from "./inforail";
import { invoke } from "./ipc";
import { closeDoc, openDoc, type OpenDoc } from "./officeview";
import { OfficeChrome, type ChromeOpts } from "./officeui";
import type { Pane } from "./pane";
import { openPdf } from "./pdf";
import { pixelsUrl } from "./thumbs";
import type { Item } from "./types";
import { loadCard, newToken } from "./viewer";

/** Where a pane's file is for the backend: an account + container, or this computer. */
export const officeWhere = (p: Pane) => (p.isRemote ? [p.account, p.bucket] : ["~local", "f"]);

export type Held = { doc: OpenDoc; chrome: OfficeChrome };

/** Null when `signal` stopped it. Throws why it can't be read. */
export async function holdDoc(
  p: Pane,
  e: Item,
  slide: HTMLElement,
  signal: AbortSignal,
  cancel: () => void,
  opts: (doc: OpenDoc) => Omit<ChromeOpts, "name" | "size" | "localPath" | "info">,
): Promise<Held | null> {
  const [account, container] = officeWhere(p);
  const token = newToken();
  const stop = () => void invoke("viewer_cancel", { token }).catch(() => {});
  let doc: OpenDoc | null;
  if (kindOf(e.name) !== "pdf") {
    const done = loadCard(p, e, slide, token, cancel);
    signal.addEventListener("abort", () => (done(), stop()), { once: true });
    try {
      doc = await openDoc(account, container, e.key, token);
    } catch (err) {
      if (signal.aborted) return null;
      throw err;
    } finally {
      done();
    }
  } else doc = await openPdf(await pixelsUrl(p, e), e.name, slide, signal);
  if (!doc) return null;
  if (signal.aborted || !slide.isConnected) return (closeDoc(doc), null);
  slide.replaceChildren();
  slide.classList.remove("media", "text");
  slide.classList.add("doc");
  const chrome = new OfficeChrome(slide, doc, {
    ...opts(doc),
    name: e.name,
    size: e.size,
    localPath: p.isRemote ? undefined : e.key,
    info: (close) => infoRail(p, e, close),
  });
  return { doc, chrome };
}
