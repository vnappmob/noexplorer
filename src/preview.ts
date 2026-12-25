// The viewer over the panes (Space): the frame and what's in it are viewer.ts's, Office documents and PDFs
// officeui.ts's. This file knows which file of the pane is shown and which are beside it, slides
// between them (track.ts), and closes it: back to the files, asking first when something's unsaved.

import { askGo } from "./archives";
import { invoke } from "./ipc";
import { holdDoc, officeWhere } from "./dochold";
import { fileActs } from "./fileacts";
import { fileIconHtml, isBook, kindOf, localSrc, needsDecoder, readsAsDoc, readsAsOffice, viewKind } from "./files";
import { nameProblem, renameTo, undo } from "./fileops";
import { bindBars, bindFull, renameField } from "./frame";
import { dropStage } from "./gallery";
import { refreshMenu } from "./menubar";
import { mayEdit, type EditState } from "./officeedit";
import { closeDoc, type OpenDoc } from "./officeview";
import type { OfficeChrome, OfficeCommand } from "./officeui";
import type { Pane } from "./pane";
import { active } from "./panes";
import { openPalette } from "./palette";
import { NoPdfViewer } from "./pdf";
import { editingPhoto, editPhoto } from "./photoedit";
import type { Saved } from "./photosave";
import { menuPoint, openMenu } from "./popover";
import { printHere } from "./printhere";
import { goMade } from "./search";
import { syncAction } from "./sync";
import { coverUrl, fullId, fullUrl, fullUrls, loadPicture, posterUrl, postersLoaded } from "./thumbs";
import { canShare } from "./actions";
import { Track } from "./track";
import type { Item } from "./types";
import { $, esc, fail, toast } from "./util";
import { moreItems, openLabel, type FileActs } from "./viewcmds";
import { editVideo, shrinkVideos } from "./videoedit";
import { Viewer, type HandOff } from "./viewer";
import { viewerKey, type KeyHost } from "./viewkeys";
import { copyShown, viewerMenus } from "./viewmenu";
import { detachZoom, zoomed } from "./zoom";

export type { HandOff };

const box = () => $("preview").querySelector<HTMLElement>(".preview-box")!;
let made: Viewer | null = null;
/** The one viewer of this window; its bars are made when it's first needed. */
export const viewer = () =>
  (made ??= new Viewer({
    root: box(),
    own: false,
    step: previewStep,
    close: () => void leavePreview(),
    command: (id, anchor) => runAct(id, anchor),
    canShare: () => canShare(),
    edited: (s) => void (s && pv && textSaved(pv.pane, s)),
    menus: refreshMenu,
    ahead: (e) => {
      // Loaded ahead while its neighbor was shown: that element, finished or still coming.
      const img = warm.get(e.key);
      warm.delete(e.key);
      return img?.src && !(img.complete && !img.naturalWidth) ? img : undefined;
    },
  }));

/** What's open in the preview, or null when closed. */
export let pv: { pane: Pane; key: string } | null = null;

/** Tells the backend whether the preview is open: the window's close button then closes it (windows.rs). */
export const notePreview = (open: boolean) => void invoke("preview_open", { open }).catch(() => {});

/** The files the preview steps through: the pane's files in its order, folders left out. */
const files = () => (pv ? pv.pane.view.filter((f) => !f.dir) : []);

/* The preview's track (track.ts, K13): the file shown and the ones beside it slide with the fingers, a
   mouse drag, ← → and the ‹ › buttons, as in the gallery. The slides beside it are light (the full
   picture if it was loaded, else the thumbnail, else the file's icon); the one chosen gets the real
   thing (`fill`): the full picture with zoom, the video playing, the PDF, the text. */
let track: Track | null = null;
let trackWhere = "";
const whereOf = (p: Pane) => `${p.kind}|${p.account}|${p.bucket}|${p.cwd}`;

/** The file shown reads as an Office document, a PDF or a book. Fingers, drags and arrow keys belong to it (a sheet
 *  scrolls sideways, arrows move its cell), so none of them goes to another file: only ‹ › does, or
 *  closing it first (maintainer, 2026-12-22). True while it loads too, or a key held on the way
 *  through the folder would leave it again. */
export function inOffice() {
  const e = pvItem();
  return !!e && (readsAsDoc(e) || isBook(e.name));
}

/** The preview's track, for swipes (main.ts). None while a picture is zoomed (then a swipe pans) or
 *  on an Office document. */
export const previewTrack = () => (pv && !zoomed() && !inOffice() && !editingPhoto() ? track : null);

function makeSlide(i: number) {
  const el = document.createElement("div");
  el.className = "pv-slide";
  const p = pv?.pane;
  const e = files()[i];
  if (!p || !e) return el;
  const k = viewKind(e.name);
  el.classList.toggle("media", k === "image" || k === "video");
  const poster = posterUrl(p, e);
  const big = poster && postersLoaded.has(poster) ? poster : undefined;
  const pic = (k === "image" ? fullUrls.get(fullId(p, e)) : undefined) ?? big ?? coverUrl(p, e);
  el.innerHTML = pic
    ? `<img class="ph" src="${esc(pic)}" alt="" draggable="false" />`
    : `<div class="note"><span class="note-ico">${fileIconHtml(e.name)}</span>${esc(e.name)}</div>`;
  // A video's big still in place of its small one once it's in (the tile's 256 px looked blurred).
  if (poster && !big)
    void loadPicture(poster).then((img) => {
      if (!img) return;
      postersLoaded.add(poster);
      const ph = el.querySelector("img.ph");
      if (ph) (img.classList.add("ph"), ph.replaceWith(img));
    });
  return el;
}

let steppedAt = 0;
/** Files passed on the way (a key held, quick swipes) aren't read: only the one it stops at. */
const PASSING_MS = 180;

export async function openPreview(p: Pane, e: Item, hand?: HandOff) {
  const quick = !!pv && performance.now() - steppedAt < 350;
  steppedAt = performance.now();
  if (!pv) notePreview(true);
  pv = { pane: p, key: e.key };
  $("preview").hidden = false;
  if (!track || trackWhere !== whereOf(p)) {
    track?.drop();
    trackWhere = whereOf(p);
    track = new Track({
      frame: () => $("pv-body"),
      count: () => files().length,
      key: (i) => files()[i]?.key,
      make: makeSlide,
      at: () => files().findIndex((f) => f.key === pv?.key),
      choose: (i) => {
        const f = files()[i];
        if (f && pv) select(pv.pane, f);
      },
    });
  }
  const k = viewKind(e.name);
  const list = files();
  const at = list.findIndex((f) => f.key === e.key);
  goneAt = Math.max(0, at);
  if (office && office.key !== e.key) dropOffice();
  office?.chrome.setPlace(at, list.length);
  if (!p.isRemote) void openLabel(e.key, e.name); // ready for ⋯
  if (!office) viewer().show(p, e, at, list.length);
  // Pictures and video on a dark stage in both themes; the rest follows the theme.
  $("preview").classList.toggle("dark-stage", k === "image" || k === "video");
  track.sync();
  // Media in the slides beside it stops (a slide that leaves is removed, which stops it too).
  track.els.forEach(
    (el, key) => key !== e.key && el.querySelectorAll<HTMLMediaElement>("video, audio").forEach((m) => m.pause()),
  );
  refreshMenu();
  const slide = track.els.get(e.key);
  if (quick && !slide?.dataset.full) await new Promise((r) => setTimeout(r, PASSING_MS));
  if (pv?.key !== e.key) return;
  if (slide?.isConnected) await fill(p, e, slide, hand);
  if (pv?.key === e.key) warmBeside(p, at);
}

/* The full pictures beside the one shown, loaded ahead (design F12): one each side, the element kept
   so the next slide shows it at once (nxr:// answers aren't cached by the webview). Dropped, and their
   downloads stopped, once they're no longer beside it. */
const warm = new Map<string, HTMLImageElement>();

function warmBeside(p: Pane, at: number) {
  const list = files();
  const want = [list[at + 1], list[at - 1]].filter(
    (f): f is Item => !!f && kindOf(f.name) === "image" && !needsDecoder(f.name),
  );
  const keep = new Set(want.map((f) => f.key));
  for (const [k, img] of warm) if (!keep.has(k)) (img.removeAttribute("src"), warm.delete(k));
  for (const f of want) {
    if (warm.has(f.key) || track?.els.get(f.key)?.dataset.full) continue;
    const img = new Image();
    img.alt = "";
    img.draggable = false;
    warm.set(f.key, img);
    void fullUrl(p, f).then(
      (url) => {
        if (warm.get(f.key) === img) img.src = url;
      },
      () => warm.delete(f.key),
    );
  }
}

/** The chosen file's slide gets the real thing; until then it shows what it had. */
async function fill(p: Pane, e: Item, slide: HTMLElement, hand?: HandOff) {
  if (e.ghost)
    return viewer().card(slide, {
      name: e.name,
      icon: "cloud",
      title: "This file is only on the server",
      text: "Download it to this folder to open it. Sync keeps it up to date.",
      buttons: [
        {
          id: "get",
          text: "Download",
          primary: true,
          icon: "download",
          run: () => (void leavePreview(), syncAction(p, "sync-again", [e])),
        },
      ],
    });
  if (readsAsDoc(e) && !(plainPdf && !readsAsOffice(e))) {
    if (!slide.dataset.full) ((slide.dataset.full = "1"), await showOffice(p, e, slide));
    return;
  }
  if (kindOf(e.name) === "pdf") {
    // pdf.js can't run here: the webview's own way.
    if (slide.dataset.full) return;
    slide.dataset.full = "1";
    const f = document.createElement("iframe");
    f.src = p.isRemote
      ? await invoke<string>("presign", { ...p.where(), key: e.key, secs: 3600, inline: true })
      : localSrc(e.key);
    return slide.replaceChildren(f);
  }
  await viewer().fill(p, e, slide, hand);
}

/* An Office document (officeview.ts + its chrome, officeui.ts; design O, ADR-078): one open at a
   time, the one shown. Opening reads the file once (a remote one is downloaded, up to 100 MB) and
   keeps it open in office.rs while the preview shows it; stepping to another file or closing
   closes it. While it's shown its own toolbar and status bar replace the preview's floating bar. */
let office: { key: string; slide: HTMLElement; light: string; doc: OpenDoc; chrome: OfficeChrome } | null = null;

function dropOffice() {
  opening?.abort();
  opening = null;
  if (!office) return;
  const { slide, light, doc, chrome } = office;
  office = null;
  chrome.destroy();
  closeDoc(doc);
  $("preview").classList.remove("office");
  refreshMenu();
  // Back to its light slide (the first page's thumbnail); coming back to it opens it again.
  delete slide.dataset.full;
  slide.classList.remove("doc");
  slide.innerHTML = light;
}

/** pdf.js can't run here: PDFs show the webview's own way. */
let plainPdf = false;
/** Stops a PDF that's still opening (or waits for its password). */
let opening: AbortController | null = null;

async function showOffice(p: Pane, e: Item, slide: HTMLElement) {
  dropOffice();
  const stop = (opening = new AbortController());
  const light = slide.innerHTML;
  const same = () => pv?.key === e.key && slide.isConnected;
  const lost = (why: string) => {
    if (!same()) return;
    dropOffice();
    const list = files();
    viewer().show(
      p,
      e,
      list.findIndex((f) => f.key === e.key),
      list.length,
    );
    slide.dataset.full = "1";
    viewer().fail(p, e, slide, why);
  };
  let changed: EditState | null = null;
  try {
    const got = await holdDoc(
      p,
      e,
      slide,
      stop.signal,
      () => void leavePreview(),
      (doc) => ({
        preview: { step: previewStep },
        share: canShare(),
        more: openMore,
        command: runAct,
        tapSpace: () => office?.chrome.isEditing || void leavePreview(),
        edit:
          mayEdit(e.name) && !doc.pdf
            ? {
                where: { account: officeWhere(p)[0], container: officeWhere(p)[1], key: e.key },
                changed: (s) => ((changed = s), refreshMenu()),
                done: () => void doneEditing(p, e, changed),
              }
            : undefined,
        onError: lost,
      }),
    );
    if (!got || !same()) {
      if (got) (got.chrome.destroy(), closeDoc(got.doc));
      return void delete slide.dataset.full;
    }
    office = { key: e.key, slide, light, ...got };
  } catch (err) {
    if (err instanceof NoPdfViewer) {
      plainPdf = true;
      delete slide.dataset.full;
      return same() ? fill(p, e, slide) : undefined;
    }
    return lost(String(err));
  }
  const list = files();
  office.chrome.setPlace(
    list.findIndex((f) => f.key === e.key),
    list.length,
  );
  $("preview").classList.add("office");
  refreshMenu();
  office.chrome.view.focus();
}

/** Editing is over: the file as it is now is read again, or the copy it went on in. */
async function doneEditing(p: Pane, e: Item, s: EditState | null) {
  dropOffice();
  await p.load(true);
  if (!pv || pv.pane !== p) return;
  const now = p.view.find((x) => x.key === s?.key) ?? p.view.find((x) => x.key === e.key);
  if (!now) return closePreview();
  delete track?.els.get(now.key)?.dataset.full;
  select(p, now);
}

/* ---------- what can be done with the file shown (viewcmds.ts) ---------- */

/** A picture is known not to move, a video that this computer can encode. */
const canEditNow = () =>
  office ? !!office.chrome.editable : viewer().content.text ? !viewer().content.text!.why : !!viewer().content.editable;

export function acts(): FileActs | null {
  const e = pvItem();
  if (!pv || !e) return null;
  const p = pv.pane;
  const printable = !!office || !!viewer().content.image || !!viewer().content.text;
  return fileActs(
    p,
    e,
    {
      window: () => openDocWindow(p, e),
      info: () => (office ? office.chrome.toggleInfo() : viewer().toggleInfo()),
      rename: () => void rename(p, e),
      edit: canEditNow() ? () => editNow(p, e) : undefined,
      print: printable ? printHere : undefined,
      saveCopy: () => officeCommand("save-copy") || viewer().content.text?.run("save-copy"),
      extracted: (made) => void afterExtract(p, e, made),
      gone: () => afterGone(p, e),
    },
    !!office?.chrome.isEditing || editingText(),
  );
}
/** Only while the archive is still what's shown: the question is about it. */
async function afterExtract(p: Pane, e: Item, made: string) {
  if (pv?.pane !== p || pv.key !== e.key || !(await askGo(made)) || !(await leavePreview())) return;
  goMade(p, made).catch(fail);
}
const anchorNow = () =>
  (office?.chrome.el ?? box()).querySelector<HTMLElement>('.vf-always [data-a="more"]') ?? $("preview");

async function openMore(anchor: HTMLElement) {
  const e = pvItem();
  const a = acts();
  if (!e || !a) return;
  const label = await openLabel(pv!.pane.isRemote ? undefined : e.key, e.name);
  a.labels = { ...a.labels, open: label };
  openMenu(anchor, moreItems(a, anchorNow), { width: 260 });
}

function runAct(id: string, anchor: HTMLElement) {
  if (id === "more") return void openMore(anchor);
  void acts()?.run[id as keyof FileActs["run"]]?.(anchor);
}

function editNow(p: Pane, e: Item) {
  if (office) return office.chrome.command("edit");
  if (viewer().content.text) return void viewer().content.text!.startEdit();
  const video = viewer().content.player?.m;
  if (video) {
    if (!(video instanceof HTMLVideoElement && viewer().content.editable)) return;
    return editVideo(p, e, video, {
      root: box(),
      closed: () => refreshMenu(),
      show: (made, downloads) => void showMade(p, made, downloads),
    });
  }
  void editPhoto(p, e, {
    root: box(),
    closed: () => refreshMenu(),
    saved: async (s: Saved) => {
      await p.load(true);
      const now = s.downloads ? undefined : p.view.find((x) => x.key === s.key);
      if (now && pv?.pane === p) refreshPreview(p, now, s.replaced);
    },
  });
}

/** A copy of a video is ready: in the preview when that's open on its folder, else in the list. */
async function showMade(p: Pane, made: string, downloads: boolean) {
  if (downloads) return void invoke("show_place", { key: made }).catch(fail);
  if (pv?.pane === p) await p.load(true);
  const now = p.view.find((x) => x.key === made);
  if (pv?.pane === p && now) return select(p, now);
  if (await leavePreview()) goMade(p, made).catch(fail);
}
/** Reduce size… on videos in the list. */
export const shrinkFiles = (p: Pane, items: Item[]) =>
  void shrinkVideos(p, items, (made, downloads) => void showMade(p, made, downloads));

/** The text shown is being edited. */
const editingText = () => !office && !!viewer().content.text?.isEditing;
/** A text was saved from here: the list shows its new size and date, and a copy is what's open now. */
async function textSaved(p: Pane, s: { key: string }) {
  const was = pv?.key;
  await p.load(true);
  if (pv?.pane !== p || pv.key !== was) return;
  const now = p.view.find((x) => x.key === s.key) ?? p.view.find((x) => x.key === was);
  if (!now) return closePreview();
  if (now.key !== was) delete track?.els.get(was!)?.dataset.full;
  select(p, now);
}

/** Edit on a picture or a text in the list: the viewer opens on it, editing. */
export async function editFile(p: Pane, e: Item) {
  await openPreview(p, e);
  if (pv?.key === e.key && canEditNow()) editNow(p, e);
}

async function rename(p: Pane, e: Item) {
  const bar = office?.chrome.el ?? viewer().top;
  const name = await renameField(bar, e.name, (n) => nameProblem(p, e, n));
  const key = name && (await renameTo(p, e, name));
  if (!key || pv?.key !== e.key) return;
  const show = () => {
    const now = p.view.find((x) => x.key === key);
    if (!now || !pv) return false;
    dropOffice();
    select(p, now);
    return true;
  };
  if (show()) return;
  // A server renames in the background: it shows once its folder lists it.
  const seen = () => (show() || !pv) && p.el.removeEventListener("panechange", seen);
  p.el.addEventListener("panechange", seen);
}

/** The file left (Trash, a delete): the one after it, or the one before, or back to the files. */
function afterGone(p: Pane, e: Item) {
  if (pv?.key !== e.key) return;
  if (p.view.some((x) => x.key === e.key) && !p.pending.has(e.key)) return; // Not deleted after all.
  const left = files().filter((f) => f.key !== e.key && !p.pending.has(f.key));
  const next = left[Math.min(goneAt, left.length - 1)];
  if (next) select(p, next);
  else closePreview();
}
/** Where the file shown stood, for when it's no longer in the list. */
let goneAt = 0;

/* ---------- keys, and closing ---------- */

const host = (): KeyHost => ({
  viewer: viewer(),
  chrome: () => officeShown()?.chrome ?? null,
  acts,
  own: false,
  leave: () => void leavePreview(),
  step: previewStep,
  undo: () => void undo(),
  palette: openPalette,
});
export const previewKey = (ev: KeyboardEvent) => viewerKey(ev, host());
/** The menu bar's File, Edit, View and Go while a file is open (menubar.ts); null when none is. */
export const previewMenus = () => (pv ? viewerMenus(host()) : null);
/** ⌘C from the system menu while a file is open. */
export const previewCopy = () => copyShown(host());

/** Back to the files: Esc, Space, ⌘W, the window's close button. Unsaved changes are asked about. */
export async function leavePreview(): Promise<boolean> {
  const ed = editingPhoto();
  if (ed && !(await ed.cancel())) return false;
  if (office?.chrome.isEditing && !(await office.chrome.mayClose())) return false;
  const [p, text] = [pv?.pane, office ? undefined : viewer().content.text];
  if (text && !(await text.mayClose())) return false;
  closePreview();
  if (text?.untold) void p?.load(true);
  return true;
}

/** Once at start: the frame's own listeners, and the right-click menu (the same as ⋯). */
export function setupPreview() {
  bindBars();
  bindFull();
  $("pv-stage").addEventListener("contextmenu", (ev) => {
    // The words being typed have the system's own menu (menu.ts).
    if (officeShown() || editingPhoto() || editingText()) return;
    ev.preventDefault();
    menuPoint(ev.clientX, ev.clientY, (at) => void openMore(at));
  });
}

/** An Office document's own keys (Find, Go to, Print, sheets, Slide Show, typing in its fields);
 *  true when it took the event (keyboard.ts then leaves it alone). */
export const officeKey = (ev: KeyboardEvent) => !!officeShown()?.chrome.key(ev);
/** The menu bar's Office commands (menubar.ts); false when no document is shown. */
export function officeCommand(c: OfficeCommand) {
  const o = officeShown();
  o?.chrome.command(c);
  return !!o;
}
/** ↑ ↓ PgUp PgDn Home End scroll an Office document's pages, or move in its sheet (keyboard.ts);
 *  false when none is shown. `taken`: the viewer already handled the key. */
export const officeScroll = (ev: KeyboardEvent) => !!officeShown()?.chrome.view.scrollKey(ev);
/** ⌘C on an Office document: its selected text or cells (menubar.ts); false when there's none. */
export const officeCopy = () => !!officeShown()?.chrome.view.copy();
/** ⌘A on an Office document selects all of it; false when none is shown. */
export function officeSelectAll() {
  const o = officeShown();
  o?.chrome.view.selectAll();
  return !!o;
}
/** + − 0 zoom an Office document (keyboard.ts); false when none is shown. */
export function officeZoom(d: number) {
  if (!office || office.key !== pv?.key) return false;
  office.chrome.view.zoomStep(d);
  return true;
}
/** The Office document shown, for ⋯ (Open in New Window). */
export const officeShown = () => (office && office.key === pv?.key ? office : null);

/** A file a window of its own can show: any of them. */
export const canDocWindow = (e: Item | null | undefined): e is Item => !!e && !e.dir && !e.ghost;

/** Open in New Window (design O): `e` read in a window of its own (docwin.ts), or the one that
 *  already shows it brought forward. The preview closes: the window takes over. */
export async function openDocWindow(p: Pane, e: Item, editNow = false) {
  const [account, container] = officeWhere(p);
  const folder = e.key.slice(0, Math.max(0, e.key.lastIndexOf("/"))) || "/";
  const place = p.isRemote ? `${p.bucket} · ${p.profile()?.name ?? p.account}` : folder.replace(/^\/Users\/[^/]+/, "~");
  const init = { doc: { account, container, key: e.key, name: e.name, size: e.size, modified: e.modified, place } };
  if (p.isRemote) Object.assign(init.doc, { accountName: p.profile()?.name });
  Object.assign(init.doc, {
    office: readsAsOffice(e),
    edit: readsAsOffice(e) && mayEdit(e.name),
    editNow,
  });
  if (pv && !(await leavePreview())) return;
  await invoke("open_doc_window", {
    account,
    container,
    key: e.key,
    title: `${e.name} — ${place}`,
    init: JSON.stringify(init),
  }).catch((err) => toast(String(err), true));
}

export function closePreview() {
  if (pv) notePreview(false);
  // A video watched here: the gallery's stage, if it has it, waits at the same moment (paused).
  const watched = pv && track?.els.get(pv.key)?.querySelector("video");
  const there = pv?.pane.stage?.querySelector<HTMLVideoElement>(`.stage-pic[data-key="${CSS.escape(pv.key)}"] video`);
  if (watched && there) there.currentTime = watched.currentTime;
  pv = null;
  dropOffice();
  for (const img of warm.values()) img.removeAttribute("src");
  warm.clear();
  $("preview").hidden = true;
  document.body.classList.remove("vf-peek");
  made?.leave();
  detachZoom();
  track?.drop(); // stops media playback
  track = null;
  trackWhere = "";
  $("pv-body").innerHTML = "";
  refreshMenu();
  active.list.focus();
}

/** A picture was saved from here (photoedit.ts): shows `e`, read again when it's the same file. */
export function refreshPreview(p: Pane, e: Item, again: boolean) {
  if (again) {
    detachZoom();
    track?.drop();
    track = null;
    trackWhere = "";
    for (const img of warm.values()) img.removeAttribute("src");
    warm.clear();
    dropStage(p);
  }
  select(p, e);
}

/** The item currently previewed. */
export const pvItem = () => (pv ? pv.pane.view.find((e) => e.key === pv!.key) : undefined);

/** The file `d` steps from the one shown, in the pane's order. */
function stepTo(d: number) {
  if (!pv) return undefined;
  const files = pv.pane.view.filter((e) => !e.dir);
  return files[files.findIndex((e) => e.key === pv!.key) + d];
}

/** There's a file that way (a swipe shows its arrow only then). */
export const canStep = (d: number) => !!stepTo(d);

/** Previous / next file in the same pane (←/→ in the preview, a swipe, or ‹ ›). */
export function previewStep(d: number) {
  if (office?.chrome.isEditing || editingPhoto() || editingText()) return; // Not away from unsaved work.
  const next = stepTo(d);
  if (pv && next) select(pv.pane, next);
}

/** Chooses `e` in its pane too, and shows it (the track slides there when it's one step). */
function select(p: Pane, e: Item) {
  p.selected = new Set([e.key]);
  p.anchor = p.view.indexOf(e);
  p.paint();
  void openPreview(p, e);
}
