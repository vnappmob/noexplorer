// The Info column (design X2): what the file is, at the right of any file in the viewer: where it is,
// its size and dates, and what a photo or video says about itself (media.rs). Text can be selected.

import { invoke } from "./ipc";
import { icon } from "./icons";
import { mediaInfo, mediaPlace, mediaRows } from "./media";
import type { Pane } from "./pane";
import type { Item } from "./types";
import { esc, fmtDate, fmtSize, store } from "./util";

const KEY = "viewer-info";
/** Open or not is remembered, for every kind of file. */
export const infoOn = () => store.get(KEY) === "1";
export const setInfoOn = (on: boolean) => store.set(KEY, on ? "1" : "0");

type LocalInfo = { created: number | null; modified: number | null; permissions: string };

const rows = (list: [string, string][]) =>
  `<dl>${list.map(([a, b]) => `<dt>${esc(a)}</dt><dd>${esc(b)}</dd>`).join("")}</dl>`;

/** The column for `e`, filled in as answers come. `book`: what an open book says about itself. */
export function infoRail(
  p: Pane,
  e: Item,
  close: () => void,
  book?: { cover: string | null; rows: [string, string][] },
) {
  const el = document.createElement("aside");
  el.className = "vf-info";
  el.dataset.bar = "";
  el.setAttribute("aria-label", "Info");
  const folder = e.key.replace(/[\\/][^\\/]*$/, "");
  const where = p.isRemote
    ? [p.profile?.()?.name, p.bucket, folder === e.key ? "" : folder].filter(Boolean).join(" / ")
    : folder || "/";
  const base: [string, string][] = [
    ["Where", where],
    ["Size", `${fmtSize(e.size)} (${e.size.toLocaleString()} bytes)`],
  ];
  const draw = (list: [string, string][]) =>
    (el.innerHTML = `<header><b>Info</b><button type="button" class="vf-ib" data-close aria-label="Close Info" title="Close Info">${icon("x")}</button></header>${book ? `${book.cover ? `<img class="vf-cover" src="${esc(book.cover)}" alt="Cover" draggable="false" />` : ""}<div><h4>Book</h4>${rows(book.rows)}</div><div><h4>File</h4>${rows(list)}</div>` : rows(list)}<div class="more"></div>`);
  draw([...base, ["Modified", fmtDate(e.modified) || "—"]]);
  el.addEventListener("click", (ev) => (ev.target as Element).closest("[data-close]") && close());
  void (async () => {
    if (!p.isRemote) {
      const i = await invoke<LocalInfo>("local_info", { path: e.key }).catch(() => null);
      if (i)
        draw([
          ...base,
          ["Created", fmtDate(i.created) || "—"],
          ["Modified", fmtDate(i.modified) || "—"],
          ["Permissions", i.permissions],
        ]);
    }
    const m = await mediaInfo(p, e);
    if (!m) return;
    const place = mediaPlace(m);
    const list = mediaRows(m);
    if (place) list.push(["Location", place]);
    if (list.length)
      el.querySelector(".more")!.innerHTML = `<h4>${m.kind === "photo" ? "Photo" : "Video"}</h4>${rows(list)}`;
  })();
  return el;
}
