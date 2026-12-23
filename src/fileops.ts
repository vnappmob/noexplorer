// Rename, move, duplicate and undo / redo, in either pane (design F5, F11).
// Local operations return at once (fileops.rs); remote ones run as a background job ("move" /
// "dup") whose end refreshes the views (jobs.ts) and arms the undo. ⌘Z walks back up to 10 steps,
// Move to Trash included (trash.rs restore_trashed); ⇧⌘Z redoes.

import { invoke } from "./ipc";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { pickMoveTarget } from "./movepick";
import type { Pane } from "./pane";
import { local, remotes } from "./panes";
import type { Item, JobEvent } from "./types";
import { confirmAsk, DRIVES, fail, plural, toast } from "./util";
import { planFor } from "./actions";

type OpResult = { done: [string, string][]; errors: string[]; copy?: string[] };

/** One step ⌘Z can reverse. `pairs` are [before, after]; for "trash", [original, place in the Trash]. */
export type Undo =
  | { side: "local"; kind: "rename" | "move" | "dup" | "trash"; pairs: [string, string][] }
  | { side: "remote"; kind: "rename" | "move" | "dup"; pairs: [string, string][]; account: string; bucket: string };

const UNDO_STEPS = 10;
const undos: Undo[] = [];
const redos: Undo[] = [];

/** Records a finished operation: it becomes the next ⌘Z, and the redo list starts over. */
export function push(u: Undo) {
  undos.push(u);
  if (undos.length > UNDO_STEPS) undos.shift();
  redos.length = 0;
}

/** What ⌘Z / ⇧⌘Z would do, for menus ("Undo Move to Trash"); null when there's nothing. */
export function undoLabel(redo = false) {
  const u = (redo ? redos : undos).at(-1);
  if (!u) return null;
  const bin = navigator.userAgent.includes("Windows") ? "Move to Recycle Bin" : "Move to Trash";
  return { rename: "Rename", move: "Move", dup: "Duplicate", trash: bin }[u.kind];
}
/** Remote jobs still running → the undo they arm when they finish. */
const pendingUndo = new Map<string, Undo>();

const sep = (p: string) => (p.includes("\\") && !p.includes("/") ? "\\" : "/");
const parentOf = (p: string) => p.slice(0, Math.max(p.replace(/[\\/]+$/, "").lastIndexOf(sep(p)), 0)) || sep(p);
const baseName = (p: string) =>
  p
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop() ?? p;

/** Remote key of `name` next to `key` (folders keep their trailing slash). */
const siblingKey = (key: string, name: string, dir: boolean) => {
  const k = key.replace(/\/$/, "");
  const i = k.lastIndexOf("/");
  return `${i >= 0 ? k.slice(0, i + 1) : ""}${name}${dir ? "/" : ""}`;
};

/** "name (2).ext", "name (3).ext", … — the first one not in `taken`. One naming everywhere (design F0):
 * duplicates, Keep both and downloads all use it (fileops.rs `keep_both_name`, transfer.rs). */
export function copyName(name: string, dir: boolean, taken: Set<string>) {
  const dot = dir ? -1 : name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  const lower = new Set([...taken].map((t) => t.toLowerCase()));
  for (let i = 2; ; i++) {
    const n = `${stem} (${i})${ext}`;
    if (!lower.has(n.toLowerCase())) return n;
  }
}

/** Characters no name may hold on any of the platforms, so files keep working when they move to
 * another computer or a remote (design F5: one rule everywhere). */
const BAD_CHARS = /[/\\:*?"<>|\u0000-\u001f]/;

/** Why `name` can't be used in `p`'s folder for `e`, or "". */
export function nameProblem(p: Pane, e: Item, name: string) {
  if (!name) return "A name is needed";
  if (name === "." || name === "..") return "That name can't be used";
  if (BAD_CHARS.test(name)) return 'Names can’t contain / \\ : * ? " < > |';
  const lower = name.toLowerCase();
  // Case-only renames of the same item are fine (most disks ignore case).
  if (p.entries.some((x) => x !== e && x.name.toLowerCase() === lower)) return `“${name}” already exists here`;
  return "";
}

/** Changing a file's extension asks first, like Finder: true = go on with `name`. */
async function extensionOk(e: Item, name: string) {
  if (e.dir) return true;
  const ext = (n: string) => (n.lastIndexOf(".") > 0 ? n.slice(n.lastIndexOf(".")) : "");
  const [a, b] = [ext(e.name), ext(name)];
  if (a.toLowerCase() === b.toLowerCase()) return true;
  return confirmAsk(
    b
      ? `The file may open in another app or not at all with “${b}”.`
      : `Without “${a}”, the file may not open in its app any more.`,
    {
      title: b ? `Use “${b}”?` : `Remove “${a}”?`,
      okLabel: b ? `Use ${b}` : "Remove",
      cancelLabel: a ? `Keep ${a}` : "Cancel",
    },
  );
}

function report(r: OpResult, verb: string, canUndo = false) {
  if (r.errors.length) fail(`${r.errors.length} not ${verb}. ${r.errors[0]}`);
  else if (r.done.length > 1 || (canUndo && r.done.length))
    toast(
      `${r.done.length > 1 ? plural(r.done.length, "item") : "1 item"} ${verb}`,
      false,
      canUndo ? { label: "Undo", run: undo } : undefined,
    );
}

/** Copies remote items into another folder of the same container (paste, ⌥-drag; a server-side copy job). */
export function copyWithin(v: Pane, items: Item[], dir: string) {
  const pairs = items
    .map((e): [string, string] => [e.key, `${dir}${e.name}${e.dir ? "/" : ""}`])
    .filter(([a, b]) => a !== b);
  return pairs.length ? runRemote(v, "dup", pairs) : undefined;
}

async function runRemote(v: Pane, kind: "rename" | "move" | "dup", pairs: [string, string][]) {
  try {
    const id = await invoke<string>("remote_move", { ...v.where(), pairs, copy: kind === "dup" });
    pendingUndo.set(id, { side: "remote", kind, pairs, account: v.account, bucket: v.bucket });
  } catch (e) {
    fail(e);
  }
}

/** Renames `e` in its row (F2, a click on a selected name, New folder). Tab confirms and moves on
 * to the next row, as in Finder. */
export async function renameItem(p: Pane, e: Item) {
  const r = await p.editName(e, (n) => nameProblem(p, e, n));
  if (!r || !(await extensionOk(e, r.name))) return;
  const at = p.view.indexOf(e);
  const next = r.next ? p.view[at + 1] : undefined;
  if (p.isRemote) {
    await runRemote(p, "rename", [[e.key, siblingKey(e.key, r.name, e.dir)]]);
  } else {
    try {
      const to = await invoke<string>("rename_local", { path: e.key, name: r.name });
      push({ side: "local", kind: "rename", pairs: [[e.key, to]] });
      await p.load(true);
      p.selectIndex(p.view.findIndex((x) => x.key === to));
    } catch (err) {
      return fail(err);
    }
  }
  if (next) {
    const n = p.view.find((x) => x.key === next.key);
    if (n) void renameItem(p, n);
  }
}

/** Renames `e` from the viewer's bar; the key it has now, or null. A remote one gets it once the
 *  server is done (its folder then lists it). */
export async function renameTo(p: Pane, e: Item, name: string): Promise<string | null> {
  if (!(await extensionOk(e, name))) return null;
  if (p.isRemote) {
    const to = siblingKey(e.key, name, e.dir);
    await runRemote(p, "rename", [[e.key, to]]);
    return to;
  }
  try {
    const to = await invoke<string>("rename_local", { path: e.key, name });
    push({ side: "local", kind: "rename", pairs: [[e.key, to]] });
    await p.load(true);
    return to;
  } catch (err) {
    fail(err);
    return null;
  }
}

export async function moveItems(p: Pane, items: Item[], dest?: string) {
  if (!items.length) return;
  if (!p.isRemote && (dest ?? p.cwd) === DRIVES) return toast("Open a drive first", true);
  if (p.isRemote) {
    const target = dest ?? (await pickMoveTarget(p, items));
    if (target == null) return;
    const dir = target.trim().replace(/^\/+/, "").replace(/\/?$/, "/").replace(/^\/$/, "");
    const pairs = items
      .map((e): [string, string] => [e.key, `${dir}${e.name}${e.dir ? "/" : ""}`])
      .filter(([a, b]) => a !== b);
    return pairs.length ? runRemote(p, "move", pairs) : undefined;
  }
  const to = dest ?? ((await open({ directory: true, defaultPath: p.cwd, title: "Move to folder" })) as string | null);
  if (!to) return;
  // Same names there are asked about first (design F3); a move into its own folder does nothing.
  const plan = await planFor(items, p, to, p);
  if (!plan?.send.length) return;
  if (plan.replace.length) {
    const t = await invoke<OpResult>("trash_local", { paths: plan.replace.map((e) => e.key) });
    if (t.done.length) push({ side: "local", kind: "trash", pairs: t.done });
    if (t.errors.length) return fail(`Couldn’t replace: ${t.errors[0]}`);
  }
  const names = Object.keys(plan.names).length ? plan.names : null;
  const r = await invoke<OpResult>("move_local", { paths: plan.send.map((e) => e.key), dest: to, names });
  if (r.done.length) push({ side: "local", kind: "move", pairs: r.done });
  report(r, "moved", true);
  // Another disk, or a folder merged into: copied, checked, then the originals (design F2).
  if (r.copy?.length) {
    const left = new Set(r.copy);
    const sub = names ? Object.fromEntries(Object.entries(names).filter(([k]) => left.has(k))) : null;
    await invoke("copy_local", { paths: r.copy, dest: to, mv: true, names: sub }).catch(fail);
  }
  await p.load(true);
}

export async function duplicateItems(p: Pane, items: Item[]) {
  if (!items.length) return;
  if (p.isRemote) {
    const taken = new Set(p.view.map((e) => e.name));
    const pairs = items.map((e): [string, string] => {
      const n = copyName(e.name, e.dir, taken);
      taken.add(n);
      return [e.key, siblingKey(e.key, n, e.dir)];
    });
    return runRemote(p, "dup", pairs);
  }
  const r = await invoke<OpResult>("duplicate_local", { paths: items.map((e) => e.key) });
  if (r.done.length) push({ side: "local", kind: "dup", pairs: r.done });
  report(r, "duplicated");
  await p.load(true);
}

/** Runs `u` backwards (`redo` false) or forwards again; resolves with the step that undoes what it did. */
async function apply(u: Undo, redo: boolean): Promise<Undo | null> {
  // Pairs as this run sees them: [where it is now, where it goes].
  const pairs = u.pairs.map(([a, b]): [string, string] => (redo ? [a, b] : [b, a]));
  if (u.side === "local") {
    let r: OpResult;
    if (u.kind === "trash") {
      if (redo) {
        r = await invoke<OpResult>("trash_local", { paths: u.pairs.map(([a]) => a) });
        report(r, "moved to the Trash");
        return r.done.length ? { ...u, pairs: r.done } : null;
      }
      r = await invoke<OpResult>("restore_trashed", { pairs: u.pairs });
      report(r, "put back");
      return r.done.length ? { ...u, pairs: r.done.map(([at, orig]): [string, string] => [orig, at]) } : null;
    }
    if (u.kind === "dup") {
      if (redo) {
        r = await invoke<OpResult>("duplicate_local", { paths: u.pairs.map(([a]) => a) });
        report(r, "duplicated");
        return r.done.length ? { ...u, pairs: r.done } : null;
      }
      // Undoing a duplicate moves the copies to the Trash: never deleted for good.
      r = await invoke<OpResult>("trash_local", { paths: u.pairs.map(([, b]) => b) });
      report(r, "moved to the Trash");
      return r.done.length ? u : null;
    }
    // Rename and move: each item goes back to its own folder (drops can gather items from many).
    const done: [string, string][] = [];
    for (const [from, to] of pairs) {
      try {
        const at =
          u.kind === "rename" || parentOf(from) === parentOf(to)
            ? await invoke<string>("rename_local", { path: from, name: baseName(to) })
            : ((await invoke<OpResult>("move_local", { paths: [from], dest: parentOf(to) })).done[0]?.[1] ?? "");
        if (at) done.push([from, at]);
      } catch (e) {
        fail(e);
      }
    }
    return done.length ? { ...u, pairs: done.map(([a, b]): [string, string] => (redo ? [a, b] : [b, a])) } : null;
  }
  const v = remotes.find((x) => x.account === u.account && x.bucket === u.bucket);
  const where = { account: u.account, bucket: u.bucket };
  if (u.kind === "dup" && !redo) await invoke("delete", { ...where, keys: u.pairs.map(([, to]) => to) });
  else await invoke("remote_move", { ...where, pairs, copy: u.kind === "dup" });
  v?.load(true);
  return u;
}

/** ⌘Z: reverses the last operation (up to 10 back). Remote duplicates are deleted on the server
 * (no Trash there); local ones go to the Trash. */
export async function undo() {
  const u = undos.pop();
  if (!u) return toast("Nothing to undo");
  try {
    const back = await apply(u, false);
    if (back) redos.push(back);
    toast(`Undid ${undoName(u)}`);
  } catch (e) {
    fail(e);
  }
  await local.load(true);
}

/** ⇧⌘Z / Ctrl+Y: does the last undone operation again. */
export async function redo() {
  const u = redos.pop();
  if (!u) return toast("Nothing to redo");
  try {
    const again = await apply(u, true);
    if (again) undos.push(again);
    toast(`Redid ${undoName(u)}`);
  } catch (e) {
    fail(e);
  }
  await local.load(true);
}

const undoName = (u: Undo) =>
  ({
    rename: "rename",
    move: "move",
    dup: "duplicate",
    trash: navigator.userAgent.includes("Windows") ? "delete" : "Move to Trash",
  })[u.kind];

export function setupFileOps() {
  // A remote operation arms ⌘Z only once it finished cleanly.
  listen<JobEvent>("job", ({ payload: j }) => {
    const u = pendingUndo.get(j.id);
    if (!u || j.status === "running") return;
    pendingUndo.delete(j.id);
    if (j.status === "done") push(u);
  });
}
