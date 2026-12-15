// Get info (design F9): ⌘I or Alt+↵ shows a small panel about the selection, on either side. One
// item: where it is, its size (a folder's is counted as it goes), dates and permissions on this
// computer. Several: how many and their total. Open With (the right-click menu) lists the apps the
// system offers; remote files come through a temp download first.

import { invoke } from "./ipc";
import { mediaInfo, mediaPlace, mediaRows } from "./media";
import { icon } from "./icons";
import type { Pane } from "./pane";
import { openMenu, type MenuItem } from "./popover";
import type { Item, SizeInfo } from "./types";
import { esc, fail, fmtDate, fmtSize, plural, toast } from "./util";

type LocalInfo = {
  size: number;
  dir: boolean;
  created: number | null;
  modified: number | null;
  accessed: number | null;
  permissions: string;
  readonly: boolean;
};

let dlg: HTMLDialogElement | null = null;
let seq = 0;

function dialog() {
  if (dlg) return dlg;
  dlg = document.createElement("dialog");
  dlg.id = "info";
  dlg.setAttribute("aria-labelledby", "info-title");
  dlg.addEventListener("click", (ev) => {
    if (ev.target === dlg || (ev.target as HTMLElement).closest("[data-close]")) dlg!.close();
  });
  document.body.append(dlg);
  return dlg;
}

const row = (label: string, value: string, id = "") =>
  `<div class="inf-r"><span>${esc(label)}</span><b${id ? ` id="${id}"` : ""}>${value}</b></div>`;

const where = (p: Pane, e: Item) => {
  if (!p.isRemote) return e.key.replace(/[\\/][^\\/]*[\\/]?$/, "") || e.key;
  const dir = e.key.replace(/\/?[^/]*\/?$/, "");
  return `${p.profile()?.name ?? "Remote"} · ${p.bucket}${dir ? `/${dir}` : ""}`;
};

/** ⌘I: the panel for `p`'s selection (or its folder when nothing is selected). */
export async function showInfo(p: Pane) {
  const sel = p.selectedItems().filter((e) => !e.ghost);
  const d = dialog();
  const my = ++seq;
  const sizeOf = (e: Item) =>
    p.isRemote
      ? invoke<SizeInfo>("remote_size", { ...p.where(), prefix: e.key })
      : invoke<SizeInfo>("local_size", { path: e.key });
  if (sel.length > 1) {
    const files = sel.filter((e) => !e.dir);
    const dirs = sel.filter((e) => e.dir);
    const known = files.reduce((s, e) => s + e.size, 0);
    d.innerHTML = frame(
      plural(sel.length, "item"),
      "copy",
      row("Files", files.length.toLocaleString()) +
        row("Folders", dirs.length.toLocaleString()) +
        row("Where", esc(where(p, sel[0]))) +
        row("Size", dirs.length ? `${esc(fmtSize(known))} + counting…` : esc(fmtSize(known)), "inf-size"),
    );
    d.showModal();
    if (dirs.length) {
      let total = known;
      let n = files.length;
      for (const e of dirs) {
        const s = await sizeOf(e).catch(() => null);
        if (my !== seq || !d.open) return;
        if (s) ((total += s.bytes), (n += s.files));
        const el = d.querySelector("#inf-size");
        if (el) el.textContent = `${fmtSize(total)} · ${plural(n, "file")}`;
      }
    }
    return;
  }
  const e: Item = sel[0] ?? {
    key: p.cwd,
    name: p.crumbs.at(-1)?.name ?? p.cwd,
    size: 0,
    modified: null,
    dir: true,
  };
  let body =
    row("Where", esc(where(p, e))) +
    row("Size", e.dir ? "Counting…" : `${esc(fmtSize(e.size))} (${e.size.toLocaleString()} bytes)`, "inf-size");
  if (!p.isRemote) {
    const i = await invoke<LocalInfo>("local_info", { path: e.key }).catch(() => null);
    if (my !== seq) return;
    if (i) {
      body +=
        row("Created", esc(fmtDate(i.created) || "—")) +
        row("Modified", esc(fmtDate(i.modified) || "—")) +
        row("Opened", esc(fmtDate(i.accessed) || "—")) +
        row("Permissions", `<code>${esc(i.permissions)}</code>${i.readonly ? " · read-only" : ""}`);
    }
  } else {
    body += row("Modified", esc(fmtDate(e.modified) || "—")) + row("Key", `<code>${esc(e.key)}</code>`);
  }
  d.innerHTML = frame(e.name, e.dir ? "folder" : "doc", body);
  d.showModal();
  if (!e.dir) void addMedia(d, my, mediaInfo(p, e));
  if (e.dir) {
    const s = await sizeOf(e).catch((err) => (fail(err), null));
    if (my !== seq || !d.open) return;
    const el = d.querySelector("#inf-size");
    if (el)
      el.textContent = s
        ? `${s.partial ? "≥ " : ""}${fmtSize(s.bytes)} · ${plural(s.files, "file")}`
        : "Couldn’t count it";
  }
}

/** The Photo / Video section (design F12), added when the file has told its story. */
async function addMedia(d: HTMLDialogElement, my: number, info: ReturnType<typeof mediaInfo>) {
  const m = await info;
  if (!m || my !== seq || !d.open) return;
  const place = mediaPlace(m);
  const rows = mediaRows(m)
    .map(([a, b]) => row(a, esc(b)))
    .join("");
  const loc = place
    ? row("Location", `${esc(place)} <button type="button" class="link" data-copy="${esc(place)}">Copy</button>`)
    : "";
  if (!rows && !loc) return;
  d.querySelector(".inf-b")?.insertAdjacentHTML(
    "beforeend",
    `<h4 class="inf-sec">${m.kind === "photo" ? "Photo" : "Video"}</h4>${rows}${loc}`,
  );
  d.querySelector<HTMLElement>("[data-copy]")?.addEventListener("click", (ev) => {
    const v = (ev.currentTarget as HTMLElement).dataset.copy!;
    void navigator.clipboard.writeText(v).then(() => toast("Copied"));
  });
}

const frame = (title: string, ico: string, body: string) => `<div class="inf">
  <div class="inf-h">${icon(ico)}<b id="info-title">${esc(title)}</b><button type="button" class="x" data-close aria-label="Close">${icon("x")}</button></div>
  <div class="inf-b">${body}</div>
</div>`;

/** Open With ▸ (right-click): the apps the system offers for this file, the default first. */
export async function openWith(p: Pane, e: Item, anchor: HTMLElement) {
  let path = e.key;
  try {
    if (p.isRemote) {
      toast(`Getting ${e.name}…`);
      path = (await invoke<string[]>("drag_out_prepare", { ...p.where(), keys: [e.key] }))[0];
    }
    const apps = await invoke<{ name: string; path: string; default: boolean }[]>("open_with_apps", { path });
    // Windows / Linux: the system's own chooser.
    if (!apps.length) return void (await invoke("open_with", { path, app: null }));
    const items: MenuItem[] = [{ header: "Open with" }];
    for (const a of apps)
      items.push({
        label: a.name,
        sub: a.default ? "Default" : undefined,
        run: () => invoke("open_with", { path, app: a.path }).catch(fail),
      });
    openMenu(anchor, items, { width: 260 });
  } catch (err) {
    fail(err);
  }
}
