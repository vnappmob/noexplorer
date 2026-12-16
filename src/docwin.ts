// A document window (design O, windows.rs `open_doc_window`): one Office document read in a window
// of its own, as Preview does on macOS, so several can sit side by side and the Window menu / ⌘`
// switch between them. It loads doc.html, not the whole UI: the pages (officeview.ts) and the bar.
// The file comes in `window.__NX_INIT.doc`; closing the window closes the document in office.rs.

import { getCurrentWindow } from "@tauri-apps/api/window";
import { applyAppearance } from "./appearance";
import { fileIcon } from "./files";
import { hydrateIcons, icon } from "./icons";
import { invoke } from "./ipc";
import { closeDoc, OfficeView, openDoc, type OpenDoc } from "./officeview";
import { closeMenu, openMenu, type MenuItem } from "./popover";
import { $, esc, fmtDate, fmtSize, IS_MAC, listenHere, toast } from "./util";

/** What a document window shows (preview.ts / menu.ts `openDocWindow` writes it). */
export type DocInit = {
  account: string;
  container: string;
  key: string;
  name: string;
  size: number;
  modified?: number | null;
  /** Where it is, for the title ("~/Work", "acme · MinIO home"). */
  place: string;
};

const init = (window as { __NX_INIT?: { doc?: DocInit } | null }).__NX_INIT?.doc;
let view: OfficeView | null = null;
let doc: OpenDoc | null = null;
const LOCAL = "~local";

async function boot() {
  applyAppearance();
  hydrateIcons();
  if (!init) return card("Nothing to show.");
  $("pv-title").textContent = init.name;
  $("pv-meta").textContent = fmtSize(init.size);
  void invoke("set_title", { title: `${init.name} — ${init.place}` }).catch(() => {});
  try {
    doc = await openDoc(init.account, init.container, init.key);
  } catch (e) {
    return card(String(e));
  }
  view = new OfficeView($("pv-body"), doc, {
    onChange: (st) => {
      $("pv-pos").textContent = st.pos;
      $("pv-zoomv").textContent = `${st.zoom}%`;
      $("pv-fit").classList.toggle("on", st.fit);
      $("pv-simple").hidden = !st.simplified;
    },
    onError: (why) => (drop(), card(why)),
  });
  $("pv-office").hidden = false;
  view.focus();
}

function drop() {
  view?.destroy();
  view = null;
  if (doc) closeDoc(doc.id);
  doc = null;
}

/** It can't be shown: why, and Open with default app (as the preview's card). */
function card(why: string) {
  $("pv-office").hidden = true;
  $("pv-simple").hidden = true;
  const name = init?.name ?? "";
  $("pv-body").innerHTML = `<div class="note office"><span class="note-ico">${icon(fileIcon(name))}</span>
    <div>${esc(name)}</div>
    ${init ? `<small>${fmtSize(init.size)} · ${fmtDate(init.modified ?? null)}</small>` : ""}
    <div class="why">${esc(why.replace(/^Error: /, ""))}</div>
    ${init ? `<button class="primary">${icon("external")}Open with default app</button>` : ""}</div>`;
  const b = $("pv-body").querySelector("button");
  if (b) b.onclick = openDefault;
}

function openDefault() {
  if (!init) return;
  const go =
    init.account === LOCAL
      ? invoke("open_local", { path: init.key })
      : (toast(`Opening ${init.name}…`),
        invoke("open_object", { account: init.account, bucket: init.container, key: init.key }));
  go.catch((e) => toast(String(e), true));
}

function more() {
  if (!init) return;
  const items: MenuItem[] = [{ label: "Open with default app", icon: "external", run: openDefault }];
  if (init.account === LOCAL)
    items.push({
      label: "Show in Finder / Explorer",
      icon: "search",
      run: () => invoke("reveal", { path: init.key }).catch((e) => toast(String(e), true)),
    });
  items.push({ sep: true });
  items.push({
    label: "Copy path",
    icon: "copy",
    run: () =>
      navigator.clipboard
        .writeText(init.account === LOCAL ? init.key : `${init.container}/${init.key}`)
        .then(() => toast("Copied")),
  });
  openMenu($("pv-more"), items);
}

const zoom = (d: number) => view?.zoomStep(d);

/** The selected text or cells to the clipboard; false when nothing is selected. */
function copy() {
  const t = view?.selection();
  if (t) void navigator.clipboard.writeText(t).then(() => toast("Copied"));
  return !!t;
}

function onKey(ev: KeyboardEvent) {
  const mod = ev.metaKey || ev.ctrlKey;
  if (ev.key === "Escape") return closeMenu();
  if (mod && ev.key.toLowerCase() === "w") return void (ev.preventDefault(), getCurrentWindow().close());
  if (ev.key === "+" || ev.key === "=") return void (ev.preventDefault(), zoom(1));
  if (ev.key === "-") return void (ev.preventDefault(), zoom(-1));
  if (ev.key === "0") return void (ev.preventDefault(), zoom(0));
  if (mod && ev.key.toLowerCase() === "c" && !IS_MAC) return void (copy() && ev.preventDefault());
  const key = ev.key === " " ? (ev.shiftKey ? "PageUp" : "PageDown") : ev.key;
  if (!mod && view?.scrollKey(key, ev.defaultPrevented)) ev.preventDefault();
}

/** macOS: this window's own menu bar while it's in front (the folder windows send theirs on focus). */
function sendMenu() {
  if (!IS_MAC || !document.hasFocus()) return;
  const item = (id: string, label: string, accel: string | null) => ({
    id,
    label,
    accel,
    enabled: true,
    checked: null,
  });
  const menus = [
    {
      title: "NoExplorer",
      items: [
        { system: "hide", label: "" },
        { system: "hide_others", label: "" },
        { system: "show_all", label: "" },
        { sep: true },
        { system: "quit", label: "" },
      ],
    },
    {
      title: "File",
      items: [
        item("open-default", "Open with Default App", null),
        { sep: true },
        { system: "close_window", label: "" },
      ],
    },
    {
      title: "Edit",
      items: [item("copy", "Copy", "CmdOrCtrl+C"), item("select-all", "Select All", "CmdOrCtrl+A")],
    },
    {
      title: "View",
      items: [
        item("zoom-in", "Zoom In", "CmdOrCtrl+="),
        item("zoom-out", "Zoom Out", "CmdOrCtrl+-"),
        item("zoom-fit", "Fit Width", "CmdOrCtrl+0"),
        { sep: true },
        { system: "fullscreen", label: "" },
      ],
    },
    {
      title: "Window",
      items: [
        { system: "minimize", label: "" },
        { system: "zoom", label: "" },
      ],
    },
  ];
  void invoke("set_app_menu", { menus }).catch(() => {});
}

function onMenu(id: string) {
  if (id === "zoom-in") zoom(1);
  else if (id === "zoom-out") zoom(-1);
  else if (id === "zoom-fit") zoom(0);
  else if (id === "open-default") openDefault();
  else if (id === "copy") copy();
  else if (id === "select-all") view?.selectAll();
}

document.addEventListener("keydown", onKey);
$("pv-zin").onclick = () => zoom(1);
$("pv-zout").onclick = () => zoom(-1);
$("pv-fit").onclick = () => zoom(0);
$("pv-more").onclick = (ev) => (ev.stopPropagation(), more());
document.addEventListener("click", () => closeMenu());
window.addEventListener("focus", sendMenu);
void listenHere<string>("menu", (ev) => onMenu(ev.payload));
// The document's memory goes with the window (office.rs also closes the oldest past six).
window.addEventListener("pagehide", drop);
sendMenu();
void boot();
