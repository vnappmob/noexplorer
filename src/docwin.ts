// A window with one file (design O, X8; windows.rs `open_doc_window`), as Preview does on macOS, so several
// can sit side by side and the Window menu / ⌘` switch between them. It loads doc.html, not the whole
// UI: the frame with the file in it (viewer.ts; officeui.ts for documents and PDFs), without ‹ ›.
// The file comes in `window.__NX_INIT.doc`; closing the window closes the document in office.rs.
// Nothing here may import the panes (panes.ts builds them when it's loaded).

import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { applyAppearance } from "./appearance";
import { answerPasswords, askGo, extractFile, isArchive } from "./archives";
import { holdDoc, type Held } from "./dochold";
import { docUrl, readsAsDoc, viewKind } from "./files";
import { bindBars, bindFull, renameField } from "./frame";
import { hydrateIcons } from "./icons";
import { openWith, openWithItems } from "./info";
import { invoke } from "./ipc";
import { ask, showVersions } from "./officeedit";
import { closeDoc } from "./officeview";
import type { Pane } from "./pane";
import { chosenApp } from "./opening";
import { NoPdfViewer } from "./pdf";
import { editingPhoto, editPhoto } from "./photoedit";
import { canEditPhoto, canReplace } from "./photosave";
import { printPictures } from "./photoprint";
import type { Saved } from "./textview";
import { menuPoint, openMenu, setupPopover, closeMenu } from "./popover";
import { setupMenuRow } from "./menurow";
import { app } from "./state";
import type { Item, Settings } from "./types";
import { $, IS_MAC, IS_WIN, listenHere, toast } from "./util";
import { familyOf, moreItems, openLabel, type FileActs } from "./viewcmds";
import { editVideo } from "./videoedit";
import { Viewer } from "./viewer";
import { viewerKey, type KeyHost } from "./viewkeys";
import { copyShown, nativeMenus, runNative, viewerMenus } from "./viewmenu";
import { bindZoom } from "./zoom";

/** What the window shows (preview.ts `openDocWindow` writes it). */
export type DocInit = {
  account: string;
  container: string;
  key: string;
  name: string;
  size: number;
  modified?: number | null;
  /** The Office viewer opens it (files.ts `readsAsOffice`). */
  office?: boolean;
  /** Editing Office files is switched on; `editNow`: Edit was pressed elsewhere. */
  edit?: boolean;
  editNow?: boolean;
  /** Where it is, for the title ("~/Work", "acme · MinIO home"), and the account's name. */
  place: string;
  accountName?: string;
};

const LOCAL = "~local";
const NOW = "nx-doc";
/** After a rename or an edit the page loads again with the file as it is now. */
const read = () => {
  try {
    const s = sessionStorage.getItem(NOW);
    if (s) return JSON.parse(s) as DocInit;
  } catch {
    /* the one it was opened with */
  }
  return (window as { __NX_INIT?: { doc?: DocInit } | null }).__NX_INIT?.doc;
};
const init = read();
const fail = (e: unknown) => toast(String(e).replace(/^Error: /, ""), true);

let held: Held | null = null;
let viewer: Viewer;
/** It's being replaced or closed for good: nothing to ask any more. */
let leaving = false;

const item = (d: DocInit): Item =>
  ({ key: d.key, name: d.name, size: d.size, modified: d.modified ?? null, dir: false }) as Item;
/** The little of a pane that reading one file takes. */
const paneOf = (d: DocInit) => {
  const isRemote = d.account !== LOCAL;
  const e = item(d);
  return {
    isRemote,
    account: isRemote ? d.account : "",
    bucket: isRemote ? d.container : "",
    where: () => ({ account: d.account, bucket: d.container }),
    profile: () => (d.accountName ? { name: d.accountName } : undefined),
    view: [e],
    entries: [e],
  } as unknown as Pane;
};

function again(d: DocInit) {
  leaving = true;
  try {
    sessionStorage.setItem(NOW, JSON.stringify({ ...d, editNow: false }));
  } catch {
    /* it shows the file it was opened with */
  }
  location.reload();
}
/** The file as it is on the disk now, after it was saved. */
async function fresh(d: DocInit) {
  if (d.account !== LOCAL) return d;
  const i = await invoke<{ size: number; modified: number | null }>("local_info", { path: d.key }).catch(() => null);
  return i ? { ...d, size: i.size, modified: i.modified } : d;
}

async function boot() {
  applyAppearance();
  hydrateIcons();
  setupPopover(); // Without it a menu opens but its rows do nothing.
  bindBars();
  bindFull();
  bindZoom();
  if (/Mac/.test(navigator.userAgent)) document.body.classList.add("mac"); // room for the traffic lights
  if (!init) return;
  const p = paneOf(init);
  const e = item(init);
  void invoke("set_title", { title: IS_MAC ? `${init.name} — ${init.place}` : init.name }).catch(() => {});
  viewer = new Viewer({
    root: $("own"),
    own: true,
    step: () => {},
    close: () => void getCurrentWindow().close(),
    command: runAct,
    canShare: () => IS_MAC,
    edited: (s) => void (s && edited(s)),
    menus: () => void sendMenu(),
  });
  keys.viewer = viewer;
  await askBeforeClosing();
  // Which app opens this type (opening.ts); this window has no settings of its own otherwise.
  const learn = (s: Settings) => (app.settings = s);
  const learned = invoke<Settings>("get_settings").then(learn, () => {});
  void listen<Settings>("settings", (ev) => learn(ev.payload));
  document.addEventListener("keydown", (ev) => {
    if (document.querySelector("dialog[open]") || editingPhoto()) return;
    if (ev.key === "Escape") closeMenu();
    viewerKey(ev, keys);
  });
  answerPasswords();
  if (IS_MAC) {
    window.addEventListener("focus", sendMenu);
    void listenHere<string>("menu", (ev) => {
      if (editingPhoto())
        return ["undo", "redo"].includes(ev.payload) ? editingPhoto()!.undo(ev.payload === "redo") : 0;
      void runNative(viewerMenus(keys), ev.payload);
    });
  } else setupMenuRow(() => (editingPhoto() ? null : viewerMenus(keys)));
  document.addEventListener("copy", (ev) => {
    const at = document.activeElement;
    if (at?.matches("input, textarea, [contenteditable]") || !getSelection()?.isCollapsed) return;
    ev.preventDefault();
    copyShown(keys);
  });
  $("pv-stage").addEventListener("contextmenu", (ev) => {
    ev.preventDefault();
    if (!held && !editingPhoto() && !viewer.content.text?.isEditing)
      menuPoint(ev.clientX, ev.clientY, (at) => void openMore(at));
  });
  const k = viewKind(e.name);
  $("own").classList.toggle("dark-stage", k === "image" || k === "video");
  if (k === "book") await learned; // whether it scrolls or turns pages
  await show(p, e, init);
  sendMenu();
}

let plainPdf = false;
async function show(p: Pane, e: Item, d: DocInit) {
  const body = $("pv-body");
  viewer.show(p, e, 0, 1);
  const slide = document.createElement("div");
  slide.className = "pv-slide";
  body.replaceChildren(slide);
  if (!readsHere(e) || plainPdf) {
    if (plainPdf) {
      const f = document.createElement("iframe");
      f.src = docUrl(d);
      return slide.replaceChildren(f);
    }
    await viewer.fill(p, e, slide);
    if (d.editNow && (viewer.content.editable || viewer.content.text)) editNow();
    return;
  }
  const lost = (why: unknown) => {
    drop();
    $("own").classList.remove("office");
    viewer.show(p, e, 0, 1);
    const s = document.createElement("div");
    s.className = "pv-slide";
    body.replaceChildren(s);
    viewer.fail(p, e, s, why);
  };
  try {
    held = await holdDoc(
      p,
      e,
      slide,
      new AbortController().signal,
      () => void getCurrentWindow().close(),
      (doc) => ({
        share: IS_MAC,
        more: (a) => void openMore(a),
        command: runAct,
        tapSpace: (shift) => void held?.chrome.view.scrollKey({ key: shift ? "PageUp" : "PageDown" }),
        edit:
          d.edit && !doc.pdf
            ? {
                where: { account: d.account, container: d.container, key: d.key },
                changed: (s) => {
                  // Save a copy goes on with the new file: so do the title and ⋯.
                  if (s.key !== d.key || s.account !== d.account) {
                    if (s.account !== d.account) d.place = "Downloads";
                    Object.assign(d, { account: s.account, container: s.container, key: s.key, name: s.name });
                    void invoke("set_title", { title: IS_MAC ? `${d.name} — ${d.place}` : d.name }).catch(() => {});
                  }
                  sendMenu();
                },
                done: () => void fresh(d).then(again),
              }
            : undefined,
        onError: lost,
      }),
    );
  } catch (err) {
    if (err instanceof NoPdfViewer) {
      plainPdf = true;
      return show(p, e, d);
    }
    return lost(err);
  }
  if (!held) return;
  $("own").classList.add("office");
  held.chrome.view.focus();
  if (d.edit && d.editNow) held.chrome.command("edit");
}
/** `readsAsDoc` asks a setting this window doesn't load: it comes with the file. */
const readsHere = (e: Item) => readsAsDoc(e) || !!init?.office;

function drop() {
  held?.chrome.destroy();
  if (held) closeDoc(held.doc);
  held = null;
}

/** The close button and ⌘W wait for an answer when there's something unsaved. */
async function askBeforeClosing() {
  const w = getCurrentWindow();
  let asking = false;
  await w.onCloseRequested(async (ev) => {
    const photo = editingPhoto();
    const text = held ? undefined : viewer.content.text;
    if (leaving || (!held?.chrome.unsaved && !photo && !text?.isEditing)) return;
    ev.preventDefault();
    if (asking) return;
    asking = true;
    const go = await (photo ? photo.cancel() : text ? text.mayClose() : held!.chrome.mayClose()).finally(
      () => (asking = false),
    );
    if (go) await w.destroy();
  });
}

/** A text was saved here: the window goes on with the file as it is now, or with its copy. */
async function edited(s: Saved) {
  if (!init) return;
  if (s.account !== init.account) init.place = "Downloads";
  Object.assign(init, { account: s.account, container: s.container, key: s.key, name: s.name, size: s.size });
  Object.assign(init, await fresh(init));
  void invoke("set_title", { title: IS_MAC ? `${init.name} — ${init.place}` : init.name }).catch(() => {});
  again(init);
}

/* ---------- what can be done with the file (viewcmds.ts) ---------- */

function editNow() {
  if (!init) return;
  if (held) return held.chrome.command("edit");
  if (viewer.content.text) return void viewer.content.text.startEdit();
  const video = viewer.content.player?.m;
  if (video) {
    if (!(video instanceof HTMLVideoElement && viewer.content.editable)) return;
    const { account, container: bucket } = init;
    return editVideo(paneOf(init), item(init), video, {
      root: $("own"),
      closed: () => sendMenu(),
      // This window has no folders: a NoExplorer window goes there.
      show: (key, downloads) =>
        void invoke("show_place", account === LOCAL || downloads ? { key } : { account, bucket, key }).catch(fail),
    });
  }
  void editPhoto(paneOf(init), item(init), {
    root: $("own"),
    closed: () => sendMenu(),
    saved: async (s) => {
      // Downloads or a new picture: this window goes on with what was made.
      if (s.downloads) return;
      again(await fresh({ ...init, key: s.key, name: s.name }));
    },
  });
}

function acts(): FileActs | null {
  if (!init) return null;
  const d = init;
  const p = paneOf(d);
  const e = item(d);
  const local = d.account === LOCAL;
  const c = held?.chrome;
  const pic = viewer.content.image;
  const run: FileActs["run"] = {
    "copy-path": () =>
      navigator.clipboard.writeText(local ? d.key : `${d.container}/${d.key}`).then(() => toast("Copied")),
    info: () => (c ? c.toggleInfo() : viewer.toggleInfo()),
  };
  if (c || pic || viewer.content.text)
    run.print = () => (c ? c.command("print") : pic ? printPictures(p, [e]) : viewer.content.text?.run("print"));
  if (local) run.reveal = () => invoke("reveal", { path: d.key }).catch(fail);
  if (IS_MAC)
    run.share = async () => {
      const paths = local ? [d.key] : await fetched(d);
      await invoke("share_local", { paths }).catch(fail);
    };
  const text = c ? undefined : viewer.content.text;
  if (c ? !!d.edit : text ? !text.why : canEditPhoto(e) && canReplace(e))
    run.versions = () => showVersions({ account: d.account, container: d.container, key: d.key }, d.name);
  const a: FileActs = { name: d.name, family: familyOf(d.name, readsHere(e)), run };
  if (c?.isEditing) {
    run["save-copy"] = () => c.command("save-copy");
    return a;
  }
  if (text?.isEditing) {
    run["save-copy"] = () => text.run("save-copy");
    return a;
  }
  if (c ? c.editable : text ? !text.why : viewer.content.editable) run.edit = editNow;
  run.open = () => {
    if (!local) toast(`Opening ${d.name}…`);
    const own = chosenApp(d.name);
    if (own)
      return (local ? Promise.resolve([d.key]) : fetched(d))
        .then(([path]) => invoke("open_with", { path, app: own }))
        .catch(fail);
    return invoke(
      local ? "open_local" : "open_object",
      local ? { path: d.key } : { account: d.account, bucket: d.container, key: d.key },
    ).catch(fail);
  };
  run["open-with"] = (anchor) => openWith(p, e, anchor);
  a.sub = { "open-with": () => openWithItems(p, e) };
  if (isArchive(d.name)) {
    const where = local ? { key: d.key } : { account: d.account, bucket: d.container, key: d.key };
    // This window has no folders: a NoExplorer window goes there.
    const go = async (made: string) =>
      (await askGo(made)) && (await invoke("show_place", { ...where, key: made }).catch(fail));
    run.extract = () => void extractFile(where, go);
  }
  if (!local) return a;
  run.copy = () =>
    invoke("clip_files_set", { paths: [d.key], cut: false }).then(() => toast(`Copied “${d.name}”`), fail);
  run.rename = async () => {
    const bar = c?.el ?? viewer.top;
    const name = await renameField(bar, d.name, (n) =>
      !n ? "A name is needed" : /[\\/:*?"<>|]/.test(n) ? 'Names can’t contain / \\ : * ? " < > |' : "",
    );
    if (!name) return;
    await invoke<string>("rename_local", { path: d.key, name }).then((key) => again({ ...d, key, name }), fail);
  };
  run.trash = async () => {
    const bin = IS_WIN ? "Recycle Bin" : "Trash";
    const r = await ask("trash", `Move this file to the ${bin}?`, `<p class="ox-note">The window closes too.</p>`, [
      ["cancel", "Cancel"],
      ["ok", IS_WIN ? "Delete" : "Move to Trash", true],
    ]);
    if (r.value !== "ok") return;
    const out = await invoke<{ errors: string[] }>("trash_local", { paths: [d.key] }).catch((err) => fail(err));
    if (!out) return;
    if (out.errors.length) return fail(out.errors[0]);
    leaving = true;
    await getCurrentWindow().close();
  };
  return a;
}
const fetched = (d: DocInit) => {
  toast(`Getting ${d.name}…`);
  return invoke<string[]>("drag_out_prepare", { account: d.account, bucket: d.container, keys: [d.key] });
};

async function openMore(anchor: HTMLElement) {
  const a = acts();
  if (!a || !init) return;
  a.labels = { ...a.labels, open: await openLabel(init.account === LOCAL ? init.key : undefined, init.name) };
  openMenu(anchor, moreItems(a, moreBtn), { width: 260 });
}
const moreBtn = () =>
  (held?.chrome.el ?? $("own")).querySelector<HTMLElement>('.vf-always [data-a="more"]') ?? $("own");
function runAct(id: string, anchor: HTMLElement) {
  if (id === "more") return void openMore(anchor);
  void acts()?.run[id as keyof FileActs["run"]]?.(anchor);
}

const keys: KeyHost = {
  viewer: undefined as unknown as Viewer, // boot() makes it
  chrome: () => held?.chrome ?? null,
  acts,
  own: true,
  leave: () => void getCurrentWindow().close(),
};

let sends = 0;
/** macOS: this window's own menu bar while it's in front (the folder windows send theirs on focus). */
async function sendMenu() {
  if (!IS_MAC || !document.hasFocus() || !viewer) return;
  const system = (...names: string[]) => names.map((s) => (s ? { system: s } : ("-" as const)));
  const mine = ++sends;
  const menus = await nativeMenus([
    { title: "NoExplorer", items: system("hide", "hide_others", "show_all", "", "quit") },
    ...viewerMenus(keys),
    { title: "Window", items: system("minimize", "zoom") },
  ]);
  if (mine === sends && document.hasFocus()) void invoke("set_app_menu", { menus }).catch(() => {});
}

// The document's memory goes with the window (office.rs also closes the oldest past six).
window.addEventListener("pagehide", () => (drop(), viewer?.leave()));
void boot();
