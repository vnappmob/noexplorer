// Copy, cut and paste files (design F1, Q13, Q18): ⌘C / ⌘X / ⌘V on both sides, ⌥⌘V pastes as a move.
// Cut items stay dimmed until pasted; Esc cancels the cut. A paste on the same side copies (or moves)
// there; on the other side it uploads, downloads or copies between accounts. This computer's files
// also go on the system clipboard both ways, so Finder / File Explorer paste them and NoExplorer
// pastes theirs (clipboard.rs; macOS and Windows).

import { copyLocal, transfer } from "./actions";
import { copyWithin, moveItems } from "./fileops";
import { invoke } from "./ipc";
import { cutKeys, type Pane } from "./pane";
import { local, remotes } from "./panes";
import type { Item } from "./types";
import { fail, plural, toast } from "./util";

type Clip = {
  items: Item[];
  cut: boolean;
  /** Where they come from, as it was then (the pane may have moved on since). */
  remote: boolean;
  account: string;
  bucket: string;
  cwd: string;
  /** The system clipboard's change count right after we wrote it (this computer's files). */
  sys: number;
};
let clip: Clip | null = null;

const repaint = () => [local, ...remotes].forEach((v) => v.repaintRows());

/** ⌘C / ⌘X: the selection goes on the clipboard. */
export async function copyItems(p: Pane, cut: boolean, list = p.selectedItems()) {
  const items = list.filter((e) => !e.ghost);
  if (!items.length || p.atDrives) return;
  cutKeys.clear();
  clip = { items, cut, remote: p.isRemote, account: p.account, bucket: p.bucket, cwd: p.cwd, sys: -1 };
  if (cut) items.forEach((e) => cutKeys.add(e.key));
  repaint();
  // Remember the system clipboard's change count: something copied elsewhere later wins at ⌘V.
  const mine = clip;
  try {
    if (!p.isRemote) await invoke("clip_files_set", { paths: items.map((e) => e.key), cut });
    mine.sys = (await invoke<[[string, boolean][], boolean, number]>("clip_files_get"))[2];
  } catch {
    /* the app's own clipboard still works */
  }
  const what = items.length === 1 ? `“${items[0].name}”` : plural(items.length, "item");
  toast(cut ? `${what} cut: ⌘V moves ${items.length === 1 ? "it" : "them"}, Esc cancels` : `Copied ${what}`);
}

/** Esc: forget a cut (nothing moved yet). True when there was one. */
export function cancelCut() {
  if (!clip?.cut) return false;
  clip = null;
  cutKeys.clear();
  repaint();
  return true;
}

/** What ⌘V would paste, for menus ("Paste 2 items"); null when nothing. */
export const clipCount = () => clip?.items.length ?? 0;

/** A pane as it was when the items were copied: the source folder, account and bucket. */
function sourceOf(c: Clip): Pane {
  const live = c.remote ? (remotes.find((v) => v.account === c.account && v.bucket === c.bucket) ?? remotes[0]) : local;
  return Object.create(live, {
    cwd: { value: c.cwd },
    account: { value: c.account },
    bucket: { value: c.bucket },
  }) as Pane;
}

/** ⌘V (⌥⌘V: `move`): pastes into `p`'s folder. */
export async function paste(p: Pane, move = false) {
  if (p.atDrives) return toast("Open a drive first", true);
  // Files copied in Finder / File Explorer since our own ⌘C win (this computer's side only).
  let c = clip;
  try {
    const [paths, sysCut, n] = await invoke<[[string, boolean][], boolean, number]>("clip_files_get");
    if (paths.length && n !== clip?.sys) {
      const items = paths.map(([key, dir]): Item => ({
        key,
        name:
          key
            .replace(/[\\/]+$/, "")
            .split(/[\\/]/)
            .pop() || key,
        size: 0,
        modified: null,
        dir,
      }));
      const cwd = paths[0][0].replace(/[\\/][^\\/]*$/, "");
      c = { items, cut: sysCut, remote: false, account: "", bucket: "", cwd, sys: n };
    }
  } catch {
    /* no system clipboard here: ours only */
  }
  if (!c?.items.length) return toast("Nothing to paste");
  const mv = move || c.cut;
  const from = sourceOf(c);
  try {
    if (!c.remote && !p.isRemote) await copyLocal(c.items, p.cwd, mv);
    else if (c.remote && p.isRemote && c.account === p.account && c.bucket === p.bucket)
      await (mv ? moveItems(p, c.items, p.cwd) : copyWithin(p, c.items, p.cwd));
    else {
      // Between this computer and a remote, or two accounts: a copy (the originals stay).
      await transfer(from, c.items, p.cwd, p);
      if (mv) toast("Copied: moving between places keeps the originals", false);
    }
  } catch (e) {
    fail(e);
  }
  // A cut is pasted once; a copy can be pasted again.
  if (c.cut) {
    clip = null;
    cutKeys.clear();
    repaint();
  }
}
