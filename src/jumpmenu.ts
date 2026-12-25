// This window's part of the Dock icon's right-click menu (macOS) and the tray menu (jumpmenu.rs, design
// ref M7, 2026-12-12): its title, its panes in order (this computer, then each remote view) with the
// folder each one shows, and for each the folders around it that the folder tree knows (from two levels
// up, three levels deep, a few dozen per level, the one it shows checked). Plus the last folders opened
// here, which the backend merges with the other windows' into "Recent". Only what's already known:
// building the menus never asks a server or a disk. Every window sends its own part when it loses
// focus or hides (that's when the Dock and the tray get used), and once after launch: never per
// navigation, which rebuilt the tray menu on every folder once (0.5.11).
//
// Choosing a folder there sends this window "tray-open-folder": it opens in that pane.

import { invoke } from "./ipc";
import { openFavorite } from "./favorites";
import type { Pane } from "./pane";
import { local, remotes } from "./panes";
import { leavePreview } from "./preview";
import { goMade } from "./search";
import { isSample } from "./state";
import { foldersOf, known, rootOf } from "./tree";
import { windowTitle } from "./windows";
import { fail, listenHere } from "./util";

/** Levels of folders under the starting level. */
const DEPTH = 3;
/** Rows per level (more are left out; the window has them all). */
const PER = 20;
/** After launch: once the views have listed. */
const WAIT = 4000;
/** Recent folders this window remembers (the menus show five of all windows'). */
const RECENT = 5;

type Node = { label: string; bucket: string; prefix: string; on: boolean; kids: Node[] };
type PaneMenu = {
  pane: string;
  name: string;
  at: string;
  account: string;
  bucket: string;
  prefix: string;
  head: string;
  nodes: Node[];
};
type Recent = { label: string; pane: string; account: string; bucket: string; prefix: string; at: number };

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
const trim = (s: string) => s.replace(/[\\/]+$/, "");
/** A folder path's parent as the tree keys it ("" is the top). */
const up = (p: Pane, path: string) =>
  p.isRemote ? path.split("/").slice(0, -1).join("/") : path.replace(/[\\/][^\\/]*$/, "");
const segs = (path: string) => trim(path).split(/[\\/]/).filter(Boolean);

/** Where the pane shows, as the menus write it: "› media › Photos › 2026" (the last three levels). */
function where(p: Pane) {
  const parts = p.isRemote ? [p.bucket, ...segs(p.cwd)].filter(Boolean) : segs(p.cwd);
  return parts.length ? `› ${parts.slice(-3).join(" › ")}` : "";
}

const nameOf = (p: Pane) => (p.isRemote ? (p.profile()?.name ?? "") : p.drive.name || "This computer");
const paneId = (p: Pane) => (p.onRight ? String(remotes.indexOf(p)) : "local");
/** The path to open for a tree path: a remote prefix ends in "/", "" locally is "/". */
const target = (p: Pane, path: string) => (p.isRemote ? path && `${path}/` : path || "/");

/** The known folders under `path`, `left` levels deep; `here` is the pane's folder (checked). */
function walk(p: Pane, path: string, here: string, left: number): Node[] {
  if (left <= 0) return [];
  const list = known(rootOf(p)).get(path) ?? [];
  return [...list]
    .sort(byName)
    .slice(0, PER)
    .map((f) => ({
      label: f.name,
      bucket: p.bucket,
      prefix: target(p, f.path),
      on: f.path === here,
      kids: walk(p, f.path, here, left - 1),
    }));
}

function paneMenu(p: Pane): PaneMenu {
  foldersOf(p); // its kept tree, read from disk once
  const here = trim(p.cwd);
  // From two levels up: the folders beside the one above, that one open, the folder it shows checked.
  // Levels the tree hasn't listed are skipped: from the parent, or the folder itself.
  const tree = known(rootOf(p));
  const parent = here ? up(p, here) : "";
  const top = here ? up(p, parent) : "";
  const base = tree.has(top) ? top : tree.has(parent) ? parent : here;
  const head = base ? (segs(base).pop() ?? "") : p.isRemote ? p.bucket : "";
  return {
    pane: paneId(p),
    name: nameOf(p),
    at: where(p),
    account: p.account,
    bucket: p.bucket,
    prefix: p.cwd,
    head,
    nodes: walk(p, base, here, DEPTH),
  };
}

let recent: Recent[] = [];

/** A folder was opened in a pane (paneHooks.visited): it heads this window's recent folders. */
export function noteVisit(p: Pane) {
  if (!p.cwd || (p.isRemote && (!p.account || isSample(p.account)))) return;
  const parts = p.isRemote ? [p.bucket, ...segs(p.cwd)].filter(Boolean) : segs(p.cwd);
  const r: Recent = {
    label: [nameOf(p), ...parts.slice(-2)].filter(Boolean).join(" › "),
    pane: paneId(p),
    account: p.account,
    bucket: p.bucket,
    prefix: p.cwd,
    at: Date.now(),
  };
  const same = (a: Recent) => a.account === r.account && a.bucket === r.bucket && a.prefix === r.prefix;
  recent = [r, ...recent.filter((a) => !same(a))].slice(0, RECENT);
}

let timer = 0;
let sent = "";

function send() {
  const panes = [local, ...remotes].filter((p) => !p.isRemote || (p.account && !isSample(p.account) && p.profile()));
  const menu = { title: windowTitle(), panes: panes.map(paneMenu), recent };
  const json = JSON.stringify(menu);
  if (json === sent) return;
  sent = json;
  invoke("set_jump_menu", { menu }).catch(() => {});
}

function later(ms: number) {
  clearTimeout(timer);
  timer = window.setTimeout(send, ms);
}

export function setupJumpMenu() {
  window.addEventListener("settings-loaded", () => later(WAIT));
  window.addEventListener("blur", () => later(150));
  document.addEventListener("visibilitychange", () => document.hidden && later(0));
  listenHere<{ pane: string; account: string; bucket: string; prefix: string }>(
    "tray-open-folder",
    ({ payload: t }) => {
      if (t.pane === "local") return void local.go(t.prefix);
      const view = remotes[Number(t.pane)];
      const v = view?.account === t.account ? view : remotes.find((r) => r.account === t.account);
      void openFavorite({ account: t.account, bucket: t.bucket, path: t.prefix, name: "" }, v);
    },
  );
  // A window with one file extracted its archive (docwin.ts): the folder, or the file in its folder.
  listenHere<{ account: string | null; bucket: string | null; key: string }>("show-place", async ({ payload: t }) => {
    if (!(await leavePreview())) return;
    if (!t.account || !t.bucket) return void goMade(local, t.key, false).catch(fail);
    const dir = t.key.slice(0, t.key.lastIndexOf("/") + 1);
    const v = [local, ...remotes].find((r) => r.isRemote && r.account === t.account && r.bucket === t.bucket);
    if (v) return void goMade(v, t.key).catch(fail);
    void openFavorite({ account: t.account, bucket: t.bucket, path: dir, name: "" });
  });
}
