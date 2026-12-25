// ⌘K command palette: one search box for commands, accounts, buckets, places and the files in
// both panes' current folders. Entries are built fresh each time it opens, so they always reflect
// the current state; actions reuse the same functions as buttons and shortcuts.

import { clipCount } from "./clipboard";
import { acts, canDocWindow, previewMenus, pv } from "./preview";
import { paletteItems } from "./viewcmds";
import { redo, undo, undoLabel } from "./fileops";
import { stepTile, VIEW_KEYS } from "./gallery";
import { expand, expandedSide } from "./tabs";
import { printable } from "./photoprint";
import { canEditText } from "./files";
import { canEditPhoto } from "./photosave";
import { canShrink } from "./videosize";
import { newWindow } from "./windows";
import { canReopen, closeTab, currentTab, openTab, reopenTab, selectTab, tabCount, tabList } from "./localtabs";
import { canSpeedTest, openSpeedTest } from "./speedtest";
import { canArchive, isArchive } from "./archives";
import { openSync, syncNow, syncPairs } from "./sync";
import { canManagePolicy, openPolicy } from "./policy";
import { favorites, openFavorite } from "./favorites";
import { invoke } from "./ipc";
import {
  calcSize,
  DELETE_NOW_KEY,
  DELETE_NOW_LABEL,
  deleteLocalNow,
  deleteRemote,
  mkdir,
  paneAction,
  remoteName,
  transfer,
  trashLocal,
  TRASH_LABEL,
} from "./actions";
import { describeAccount } from "./providers";
import { accountColorVars, providerIcon } from "./colors";
import { openCompare } from "./compare";
import { backUp, canBackUp, deleteBackup } from "./iphonebackup";
import { setTextSize, setTheme, appearance } from "./appearance";
import { icon } from "./icons";
import type { Pane } from "./pane";
import { openTree } from "./tree";
import { active, closeView, local, MAX_VIEWS, remote, remotes, switchTo } from "./panes";
import {
  addAccount,
  canCreateBuckets,
  newBucket,
  openSettings,
  PAGES,
  type Tab,
  selectBucket,
  splitView,
  switchProfile,
} from "./settings";
import { app, exp } from "./state";
import { startTour } from "./tour";
import { checkForUpdates } from "./updater";
import { $, esc, fail, keys, plural, toast } from "./util";

type Entry = {
  group: string;
  label: string;
  sub?: string;
  icon: string;
  iconStyle?: string;
  aliases?: string;
  run: () => unknown;
};

const dlg = () => $<HTMLDialogElement>("palette");
const input = () => $<HTMLInputElement>("pal-q");
let entries: Entry[] = [];
let shown: Entry[] = [];
let hl = 0;

/** Where Office keeps things: people type the ribbon's words. */
const OFFICE_WORDS: Record<string, string> = {
  "freeze-at": "view freeze panes",
  "freeze-row": "view freeze panes",
  "freeze-col": "view freeze panes",
  unfreeze: "view freeze panes unfreeze",
  filter: "data sort autofilter",
  show: "slide show present",
  "show-here": "slide show present",
  find: "search replace",
  goto: "name box",
};

function build(): Entry[] {
  const out: Entry[] = [];
  const cmd = (label: string, ic: string, run: () => unknown, sub?: string) =>
    out.push({ group: "Commands", label, sub: sub && keys(sub), icon: ic, run });
  // A file is open: what can be done with it, and nothing about the list behind it.
  if (pv) {
    const a = acts();
    const done = new Set<string>();
    for (const x of a ? paletteItems(a, () => $("preview")) : []) {
      done.add(x.label);
      out.push({ group: "Commands", ...x });
    }
    for (const m of previewMenus() ?? [])
      for (const x of m.items)
        if (
          typeof x === "object" &&
          "id" in x &&
          x.enabled !== false &&
          x.id !== "palette" &&
          !done.has(x.label) &&
          !x.id.startsWith("v-")
        )
          out.push({
            group: "Commands",
            label: x.label,
            sub: x.key && keys(x.key),
            icon: m.title === "Edit" ? "pencil" : m.title === "Go" ? "arrowRight" : "eye",
            aliases: OFFICE_WORDS[x.id],
            run: x.run,
          });
    cmd("Settings", "sliders", () => openSettings(), "⌘,");
    return out;
  }
  const sel = active.selectedItems();
  if (local.selectedItems().length)
    cmd(`Upload selection to ${remoteName()}`, "arrowRight", () => transfer(local, local.selectedItems()), "F5");
  if (remote.selectedItems().length)
    cmd("Download selection to this computer", "arrowLeft", () => transfer(remote, remote.selectedItems()), "F5");
  if (sel.length === 1 && !sel[0].dir)
    cmd(`Preview “${sel[0].name}”`, "eye", () => paneAction(active, "preview"), "Space");
  if (remote.selectedItems().length) cmd(`Delete selection from ${remoteName()}`, "trash", () => deleteRemote(), "⌘⌫");
  if (local.selectedItems().length) cmd(TRASH_LABEL, "trash", () => trashLocal(), "⌘⌫");
  if (local.selectedItems().length) cmd(DELETE_NOW_LABEL, "trash", () => deleteLocalNow(), DELETE_NOW_KEY);
  if (sel.length && canArchive(active)) {
    cmd("Compress selection to .zip", "archive", () => paneAction(active, "zip"));
    cmd("Compress selection to .tar.gz", "archive", () => paneAction(active, "tgz"));
    if (sel.length === 1 && !sel[0].dir && isArchive(sel[0].name))
      cmd(`Extract “${sel[0].name}” here`, "archive", () => paneAction(active, "extract"));
  }
  cmd("New folder", "folderPlus", () => mkdir(active));
  if (sel.length) {
    cmd("Copy", "copy", () => paneAction(active, "copy"), "⌘C");
    cmd("Cut", "copy", () => paneAction(active, "cut"), "⌘X");
  }
  if (clipCount()) {
    cmd(
      `Paste ${clipCount() === 1 ? "1 item" : `${clipCount()} items`}`,
      "copy",
      () => paneAction(active, "paste"),
      "⌘V",
    );
    cmd("Move here (paste as move)", "folder", () => paneAction(active, "paste-move"), "⌥⌘V");
  }
  cmd("Get info", "info", () => paneAction(active, "info"), "⌘I");
  const doc = active.selectedItems();
  if (doc.length === 1 && canDocWindow(doc[0]))
    cmd(`Open ${doc[0].name} in a new window`, "window", () => paneAction(active, "doc-window"), "⇧↵");
  if (printable(doc).length)
    cmd(`Print ${plural(printable(doc).length, "picture")}…`, "print", () => paneAction(active, "print"), "⌘P");
  if (doc.length === 1 && (canEditPhoto(doc[0]) || canEditText(doc[0])))
    cmd(`Edit ${doc[0].name}`, "pencil", () => paneAction(active, "edit-photo"));
  if (doc.length && !active.onDevice && doc.every(canShrink))
    cmd(`Reduce the size of ${plural(doc.length, "video")}…`, "film", () => paneAction(active, "shrink"));
  if (undoLabel()) cmd(`Undo ${undoLabel()}`, "history", () => undo(), "⌘Z");
  if (undoLabel(true)) cmd(`Redo ${undoLabel(true)}`, "history", () => redo(), "⇧⌘Z");
  for (const [m, label, ic] of [
    ["list", "View as List", "list"],
    ["grid", "View as Grid", "grid"],
    ["gallery", "View as Gallery", "gallery"],
  ] as const)
    if (active.mode !== m) cmd(label, ic, () => active.setMode(m), VIEW_KEYS[m]);
  if (active.mode === "grid") {
    if (active.tile < 3) cmd("Bigger tiles", "zoomIn", () => stepTile(active, 1), "⌘+");
    if (active.tile > 0) cmd("Smaller tiles", "zoomOut", () => stepTile(active, -1), "⌘−");
  }
  if (canCreateBuckets(remote))
    cmd(remote.profile()?.kind === "azure" ? "New container…" : "New bucket…", "plus", () => newBucket(remote));
  if (canBackUp(remote)) {
    cmd("Back up iPhone to read app files…", "archive", () => backUp(remote));
    cmd("Delete iPhone backup…", "trash", () => deleteBackup(remote));
  }
  if (canManagePolicy(remote)) cmd(`Access policy for “${remote.bucket}”…`, "key", () => openPolicy(remote));
  if (canSpeedTest())
    cmd("Speed test…", "gauge", () =>
      openSpeedTest(remote.bucket ? { account: remote.account, bucket: remote.bucket, cwd: remote.cwd } : undefined),
    );
  if (exp("sync")) {
    cmd("Sync folders…", "refresh", openSync);
    for (const p of syncPairs()) cmd(`Sync now: ${p.name}`, "refresh", () => syncNow(p.id));
  }
  cmd("New window", "window", () => newWindow(), "⌘N");
  cmd("Take the tour", "play", startTour);
  // This computer's tabs (W4): open the folder in another tab, close, reopen, and each tab to switch to.
  if (local.cwd) cmd("Open this computer's folder in a new tab", "tabs", () => openTab(local.place));
  if (tabCount() > 1) cmd("Close tab", "x", () => closeTab(), "⌘W");
  if (canReopen()) cmd("Reopen closed tab", "tabs", reopenTab, "⇧⌘T");
  if (tabCount() > 1)
    for (const t of tabList())
      if (t.i !== currentTab())
        out.push({ group: "Tabs", label: t.name, sub: t.path, icon: "folder", run: () => selectTab(t.i) });
  const side = expandedSide();
  if (side !== "local") cmd("Expand This computer", "window", () => expand("local"), "⌃⌘←");
  if (side !== "remote") cmd("Expand the remote side", "window", () => expand("remote"), "⌃⌘→");
  if (side) cmd("Show both side by side", "split", () => expand(""), "⌃⌘↓");
  cmd("Refresh", "refresh", () => active.load(true), "⌘R");
  cmd("Folder size (Σ)", "sigma", () => calcSize(active));
  if (remote.bucket) cmd("Compare this computer ⇄ remote (find differences, checksums)", "compare", openCompare);
  cmd("Go to path…", "pencil", () => editPath(active), "⌘L");
  cmd("Copy current path", "copy", () => copyPath(active), "⌥⌘C");
  // The tree button can be folded away on a narrow pane (P2): then the menu hangs from Back.
  cmd("Folder tree…", "tree", () => {
    const up = active.q<HTMLElement>(".up");
    openTree(active, up.offsetParent ? up : active.q<HTMLElement>(".back"));
  });
  cmd(app.showHidden ? "Hide hidden files" : "Show hidden files", "eye", () => paneAction(local, "hidden"));
  if (remotes.length < MAX_VIEWS) cmd("Split view: another account below", "split", () => splitView(remote), "⌘\\");
  if (remotes.length > 1) cmd("Close this remote view", "x", () => closeView(remote), "⌘W");
  for (const f of favorites())
    out.push({
      group: "Favorites",
      label: f.name,
      sub: f.account === undefined ? f.path : `${f.bucket}/${f.path}`,
      icon: "star",
      run: () => openFavorite(f),
    });
  cmd("Settings", "sliders", () => openSettings(), "⌘,");
  for (const [tab, [name, ic]] of Object.entries(PAGES)) cmd(`Settings: ${name}`, ic, () => openSettings(tab as Tab));
  cmd("Add account (S3, Nextcloud, WebDAV)", "plus", addAccount);
  cmd("Check for updates", "update", () => checkForUpdates(true));
  const t = appearance.theme;
  for (const th of ["light", "dark", "system"] as const)
    if (th !== t) cmd(`Theme: ${th[0].toUpperCase()}${th.slice(1)}`, "sun", () => setTheme(th));
  const size = +appearance.size;
  if (size < 18) cmd("Larger text", "plus", () => setTextSize(String(size < 14 ? 14 : size < 16 ? 16 : 18)));
  if (size > 13) cmd("Smaller text", "sigma", () => setTextSize(String(size > 16 ? 16 : size > 14 ? 14 : 13)));

  const current = remote.account;
  for (const p of app.settings.profiles)
    if (p.id !== current)
      out.push({
        group: "Accounts",
        label: `Switch to ${p.name}`,
        sub: describeAccount(p),
        icon: providerIcon(p),
        iconStyle: accountColorVars(p), // the account's color, as on its tab (W2)
        run: () => switchProfile(p.id),
      });
  for (const b of remote.buckets)
    if (b.name !== remote.bucket)
      out.push({
        group: "Buckets",
        label: b.name,
        sub: b.region ?? undefined,
        icon: "bucket",
        run: () => selectBucket(remote, b.name),
      });
  for (const r of local.roots)
    out.push({
      group: "Places",
      label: r.name.replace(/^\p{Extended_Pictographic}\s*/u, ""),
      sub: r.path,
      icon: "drive",
      run: () => (switchTo(local), local.go(r.path)),
    });
  for (const p of [local, ...remotes]) {
    for (const e of p.entries) {
      out.push({
        group: p.isRemote ? `In ${p.profile()?.name ?? ""} · ${p.bucket}` : "On this computer",
        label: e.name,
        icon: e.dir ? "folder" : "doc",
        run: () => (e.dir ? (switchTo(p), p.go(e.key)) : reveal(p, e.key)),
      });
    }
  }
  return out;
}

/** Selects a file in its pane and scrolls it into view. */
function reveal(p: Pane, key: string) {
  switchTo(p);
  p.q<HTMLInputElement>(".filter").value = "";
  p.render();
  const i = p.view.findIndex((e) => e.key === key);
  if (i >= 0) p.selectIndex(i);
}

export function copyPath(p: Pane) {
  const path = p.fullPath();
  if (path) navigator.clipboard.writeText(path).then(() => toast("Path copied"), fail);
}

/** Swaps the crumbs for a text box (⌘L or a click on empty path-bar space). Enter goes there. */
export function editPath(p: Pane) {
  const box = p.q<HTMLInputElement>(".path-input");
  const crumbs = p.q(".crumbs");
  box.value = p.isRemote ? p.cwd : p.cwd;
  box.placeholder = p.isRemote ? "folder/sub/ (in this bucket)" : "/Users/me/Documents";
  crumbs.hidden = true;
  box.hidden = false;
  box.focus();
  box.select();
  const done = (go: boolean) => {
    box.removeEventListener("keydown", onKey);
    box.removeEventListener("blur", onBlur);
    box.hidden = true;
    crumbs.hidden = false;
    if (!go) return;
    let v = box.value.trim();
    if (p.isRemote) {
      // Accept "s3://bucket/a/b", "bucket/a/b" (current bucket) or "a/b".
      v = v.replace(/^s3:\/\//, "");
      if (p.bucket && (v === p.bucket || v.startsWith(p.bucket + "/"))) v = v.slice(p.bucket.length + 1);
      v = v.replace(/^\/+/, "");
      if (v && !v.endsWith("/")) v += "/";
      p.go(v);
    } else if (v) {
      if (v.startsWith("~")) v = v.replace(/^~/, homeOf());
      invoke("list_local", { path: v, hidden: app.showHidden }).then(
        () => p.go(v),
        (e) => fail(e),
      );
    }
  };
  const onKey = (ev: KeyboardEvent) => {
    if (ev.key === "Enter") done(true);
    else if (ev.key === "Escape") done(false);
    else return;
    ev.preventDefault();
    ev.stopPropagation();
  };
  const onBlur = () => done(false);
  box.addEventListener("keydown", onKey);
  box.addEventListener("blur", onBlur);
}

function homeOf() {
  return local.roots.find((r) => /Home$/.test(r.name))?.path ?? "";
}

// ---------- rendering ----------

function score(e: Entry, q: string) {
  if (!q) return e.group === "Commands" ? 1 : 0;
  const s = e.label.toLowerCase();
  if (s.startsWith(q)) return 4;
  if (s.includes(q)) return 3;
  if ((e.sub ?? "").toLowerCase().includes(q) || e.aliases?.includes(q)) return 2;
  let i = 0; // subsequence ("nwf" → "New folder")
  for (const ch of s) if (ch === q[i]) i++;
  return i === q.length ? 1 : 0;
}

function render() {
  const q = input().value.trim().toLowerCase();
  shown = entries
    .map((e, i) => ({ e, s: score(e, q), i }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, 60)
    .map((x) => x.e);
  hl = Math.min(hl, Math.max(0, shown.length - 1));
  let group = "";
  $("pal-list").innerHTML =
    shown
      .map((e, i) => {
        const head = e.group !== group ? `<div class="mh">${esc((group = e.group))}</div>` : "";
        return `${head}<div class="mi${i === hl ? " hl" : ""}" role="option" data-i="${i}"><span class="mi-ico${e.iconStyle ? " acct-ico" : ""}"${e.iconStyle ? ` style="${esc(e.iconStyle)}"` : ""}>${icon(e.icon)}</span><span>${esc(e.label)}</span>${e.sub ? `<span class="mi-sub">${esc(e.sub)}</span>` : ""}</div>`;
      })
      .join("") || `<div class="none">No matches</div>`;
  $("pal-list").querySelector(".mi.hl")?.scrollIntoView({ block: "nearest" });
}

function run(i: number) {
  const e = shown[i];
  dlg().close();
  if (e) Promise.resolve(e.run()).catch(fail);
}

export function openPalette() {
  entries = build();
  hl = 0;
  input().value = "";
  render();
  if (!dlg().open) dlg().showModal();
  input().focus();
}

export function setupPalette() {
  $("palette-btn").onclick = openPalette;
  input().addEventListener("input", () => ((hl = 0), render()));
  input().addEventListener("keydown", (ev) => {
    if (ev.key === "ArrowDown") hl = Math.min(hl + 1, shown.length - 1);
    else if (ev.key === "ArrowUp") hl = Math.max(hl - 1, 0);
    else if (ev.key === "Enter") return (ev.preventDefault(), run(hl));
    else return;
    ev.preventDefault();
    render();
  });
  $("pal-list").addEventListener("click", (ev) => {
    const el = (ev.target as HTMLElement).closest<HTMLElement>(".mi");
    if (el) run(+el.dataset.i!);
  });
  dlg().addEventListener("mousedown", (ev) => {
    if (ev.target === dlg()) dlg().close(); // click on the backdrop
  });
}
