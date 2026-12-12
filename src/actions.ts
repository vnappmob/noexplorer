// User actions that talk to the backend: transfer, open, link, delete, mkdir.
// `paneAction` maps the context-menu / palette action names to these.

import { newWindow } from "./windows";
import { openTab } from "./localtabs";
import { compress, extract } from "./archives";
import { syncAction } from "./sync";
import { backUp, deleteBackup } from "./iphonebackup";
import { openSpeedTest } from "./speedtest";
import { rememberRemote } from "./remotesizes";
import { copyPublicLink, openPolicy } from "./policy";
import { invoke } from "./ipc";
import { openCompare } from "./compare";
import { duplicateItems, moveItems, renameItem } from "./fileops";
import { noteJobItems } from "./jobs";
import { requestSizes } from "./sizes";
import { showInFolder } from "./search";
import type { Pane } from "./pane";
import { closeView, local, remote } from "./panes";
import { splitView } from "./settings";
import { openPreview } from "./preview";
import { copyPath } from "./palette";
import { app } from "./state";
import type { Item, SizeInfo } from "./types";
import { askChoice, askText, confirmAsk, DRIVES, fail, fmtSize, plural, store, toast } from "./util";

/**
 * Copies `items` from `from` to `to`: local → remote uploads, remote → local downloads, and
 * remote → another remote view copies between accounts (server-side when possible). `to` defaults
 * to the other side (the focused remote view for local items); `targetDir` to its current folder.
 * Progress arrives later through `"job"` events (jobs.ts).
 */
export async function transfer(from: Pane, items: Item[], targetDir?: string, to?: Pane) {
  items = items.filter((e) => !e.ghost); // ☁ rows: only on the server, nothing here to send
  if (!items.length) return;
  const dest = to ?? (from.onRight ? local : remote);
  if (from === dest) return;
  if (!dest.isRemote && (targetDir ?? dest.cwd) === DRIVES) return toast("Open a drive first", true);
  for (const v of [from, dest])
    if (v.isRemote && (!v.profile() || !v.bucket)) return toast("Add a remote account first", true);
  const list = items.map((e) => ({ key: e.key, size: e.size }));
  try {
    let id: string;
    if (from.isRemote && dest.isRemote) {
      id = await invoke<string>("copy_remote", {
        srcAccount: from.account || null,
        srcBucket: from.bucket,
        srcPrefix: from.cwd,
        items: list,
        dstAccount: dest.account || null,
        dstBucket: dest.bucket,
        dstPrefix: targetDir ?? dest.cwd,
      });
    } else if (dest.isRemote) {
      id = await invoke<string>("upload", {
        ...dest.where(),
        prefix: targetDir ?? dest.cwd,
        paths: items.map((e) => e.key),
      });
    } else {
      id = await invoke<string>("download", {
        ...from.where(),
        prefix: from.cwd,
        items: list,
        dest: targetDir ?? local.cwd,
      });
    }
    noteJobItems(
      id,
      items.map((e) => e.key),
    ); // the beam starts at these rows
  } catch (e) {
    fail(e);
  }
}

/** Opens a file with the OS default app (remote files are downloaded to a temp dir first). */
export async function openItem(p: Pane, e: Item) {
  try {
    if (p.isRemote) {
      toast(`Opening ${e.name}…`);
      await invoke("open_object", { ...p.where(), key: e.key });
    } else {
      await invoke("open_local", { path: e.key });
    }
  } catch (err) {
    fail(err);
  }
}

/** Providers that make links, and the longest a link may last: S3 (and GCS) sign for at most 7 days. */
function linkDays(p: Pane): number {
  const kind = p.profile()?.kind ?? "s3";
  if (kind === "s3") return 7;
  return ["azure", "nextcloud", "onedrive"].includes(kind) ? 30 : 0;
}
/** Share…: the system share sheet (AirDrop, Mail, Messages…), on both sides; macOS for now (dragout.rs). */
export const canShare = () => navigator.userAgent.includes("Mac");
/** Share link…: a link that expires, on providers that make links. */
export const canShareLink = (p: Pane) => p.isRemote && linkDays(p) > 0;

/** Remote items are fetched into the temp folder first, as for dragging out: no more than this. */
const SHARE_MAX = 200 * 1024 * 1024;

/** Share…: `items` to the share sheet at the pointer. Remote ones are downloaded to temp first
 *  (`drag_out_prepare`, wiped at launch), since the sheet only takes files that exist. */
export async function shareItems(p: Pane, items: Item[]) {
  if (!items.length) return;
  try {
    let paths = items.map((e) => e.key);
    if (p.isRemote) {
      // Folder sizes are usually unknown here; the backend checks their real total after listing them.
      if (items.reduce((s, e) => s + (e.dir ? 0 : e.size), 0) > SHARE_MAX)
        return toast("Over 200 MB to share: download it first, or use Share link…", true);
      toast(`Getting ${items.length === 1 ? `“${items[0].name}”` : plural(items.length, "item")} ready to share…`);
      paths = await invoke<string[]>("drag_out_prepare", { ...p.where(), keys: paths });
    }
    await invoke("share_local", { paths });
  } catch (err) {
    fail(err);
  }
}

/** Share link…: pick how long the link lasts, then copy it (presigned on S3/Azure, a server share elsewhere). */
export async function shareLink(p: Pane, e: Item) {
  const max = linkDays(p);
  const options = [
    { label: "1 hour", value: "3600" },
    { label: "1 day", value: "86400" },
    { label: "7 days", value: "604800" },
    ...(max >= 30 ? [{ label: "30 days", value: "2592000" }] : []),
  ];
  const picked = await askChoice("Anyone with the link can download it until it expires.", {
    title: `Share a link to “${e.name}”`,
    okLabel: "Copy link",
    options,
    pick: store.get("shareSecs") ?? "604800",
  });
  if (!picked) return;
  store.set("shareSecs", picked);
  try {
    const url = await invoke<string>("presign", { ...p.where(), key: e.key, secs: +picked, inline: false });
    await navigator.clipboard.writeText(url);
    toast(`Link copied (expires in ${options.find((o) => o.value === picked)!.label})`);
  } catch (err) {
    fail(err);
  }
}

/** A remote view's account name, for labels ("Upload to Home NAS"). */
export const remoteName = (v: Pane = remote) => v.profile()?.name || "the remote";

/** The right-click menu's transfer row: to the other side (an iPhone on this computer's side copies). */
export const transferLabel = (p: Pane) =>
  p.onRight ? "Download to this computer" : p.isRemote ? `Copy to ${remoteName()}` : `Upload to ${remoteName()}`;

/** "Move to Trash" / "Recycle Bin" on Windows: the label the OS uses. */
export const TRASH_LABEL = navigator.userAgent.includes("Windows") ? "Delete (to Recycle Bin)" : "Move to Trash";

/** Local selection → the OS Trash (recoverable, so no confirmation, like Finder/Explorer). */
export async function trashLocal(list = local.selectedItems()) {
  if (!list.length) return;
  try {
    const n = await invoke<number>("trash_local", { paths: list.map((e) => e.key) });
    const bin = navigator.userAgent.includes("Windows") ? "the Recycle Bin" : "the Trash";
    toast(`Moved ${list.length === 1 ? `“${list[0].name}”` : plural(n, "item")} to ${bin}`);
  } catch (e) {
    fail(e);
  }
  // Pick the row after the trashed ones, so ⌘⌫ can be repeated.
  const next = local.view.findIndex((e) => list.some((x) => x.key === e.key));
  await local.load(true);
  if (next >= 0) local.selectIndex(Math.min(next, local.view.length - 1));
}

export async function deleteRemote(v: Pane = remote, list = v.selectedItems()) {
  if (!list.length) return;
  const dirs = list.filter((e) => e.dir).length;
  const what = list.length === 1 ? `“${list[0].name}”` : plural(list.length, "item");
  // The question is the title, with the account named as on its tab (design ref H3).
  const ok = await confirmAsk(
    `${dirs ? "Folders are deleted on the server with everything inside them." : "Deleted on the server."} This can’t be undone.`,
    {
      title: `Delete ${what} from ${remoteName(v)}?`,
      danger: true,
      okLabel: "Delete",
      cancelLabel: "Cancel",
    },
  );
  if (!ok) return;
  // A background job (progress in the transfer ring); the rows stay, dimmed, until it's done and
  // the folder refreshes (jobs.ts).
  const keys = list.map((e) => e.key);
  keys.forEach((k) => v.pending.add(k));
  v.selected.clear();
  v.render();
  try {
    noteJobItems(await invoke<string>("delete", { ...v.where(), keys }), keys);
  } catch (e) {
    keys.forEach((k) => v.pending.delete(k));
    v.render();
    fail(e);
  }
}

export async function mkdir(p: Pane) {
  const name = await askText("New folder name");
  if (!name?.trim()) return;
  try {
    if (p.isRemote) await invoke("mkdir", { ...p.where(), prefix: p.cwd, name });
    else await invoke("mkdir_local", { path: p.cwd, name });
    await p.load();
  } catch (e) {
    fail(e);
  }
}

async function sizeOf(p: Pane, key: string) {
  return p.isRemote
    ? invoke<SizeInfo>("remote_size", { ...p.where(), prefix: key })
    : invoke<SizeInfo>("local_size", { path: key });
}

/**
 * "Σ Size": selected folders get their recursive size in the Size column; with no folder
 * selected, the current folder's total goes into the column header (P4).
 */
export async function calcSize(p: Pane) {
  // Local: one full scan of the folder fills every subfolder's size and the total (sizes.ts).
  if (!p.isRemote) return requestSizes(true);
  const dirs = p.selectedItems().filter((e) => e.dir);
  if (!dirs.length) return calcCurrentDir(p);
  p.countingSel = true;
  p.updateStatus();
  try {
    await Promise.all(
      dirs.map(async (d) => {
        const s = await sizeOf(p, d.key);
        rememberRemote(p, d.key, s);
        d.size = s.bytes;
        d.calc = true;
        d.partial = false;
        d.stale = false;
      }),
    );
  } catch (e) {
    fail(e);
  }
  p.countingSel = false;
  p.render();
}

async function calcCurrentDir(p: Pane) {
  const where = p.cwd;
  p.setTotal({ busy: true });
  try {
    const s = await sizeOf(p, where);
    if (p.isRemote) rememberRemote(p, where, s);
    if (p.cwd === where)
      p.setTotal({
        bytes: s.bytes,
        files: s.files,
        title: `${fmtSize(s.bytes)} in ${plural(s.files, "file")}, this folder and all subfolders`,
      });
  } catch (e) {
    if (p.cwd === where) p.setTotal(null);
    fail(e);
  }
}

/** Runs a named action on `p`'s selection (footer buttons and context menu). */
export function paneAction(p: Pane, act: string) {
  const sel = p.selectedItems();
  const one = sel.length === 1 ? sel[0] : null;
  if (act.startsWith("sync-") || act.startsWith("ghost-")) return void syncAction(p, act, sel);
  // ☁ rows aren't on this disk: nothing but the sync actions can work on them.
  if (sel.some((e) => e.ghost) && !["refresh", "mkdir", "hidden", "end-search"].includes(act))
    return toast("Only on the server: choose Sync again (right-click) to bring it here", true);
  // The page of drives (Windows) is no folder: the drives themselves can't be renamed, trashed or
  // zipped, and nothing can be made in it.
  const WRITES = ["delete", "rename", "move", "duplicate", "zip", "tgz", "extract", "mkdir", "paste"];
  if (!p.isRemote && p.cwd === DRIVES && WRITES.includes(act)) return toast("Open a drive first", true);
  const actions: Record<string, () => unknown> = {
    transfer: () => transfer(p, sel),
    preview: () => one && !one.dir && openPreview(p, one),
    open: () => one && !one.dir && openItem(p, one),
    "open-dir": () => one && p.go(one.key),
    "new-window": () => newWindow({ pane: p, dir: one?.dir ? one.key : p.cwd }),
    "new-tab": () => !p.onRight && openTab(p.placeOf(one?.dir ? one.key : p.cwd)),
    "show-in-folder": () => one && showInFolder(p, one),
    "end-search": () => p.load(),
    share: () => canShare() && shareItems(p, sel),
    "share-link": () => one && !one.dir && canShareLink(p) && shareLink(p, one),
    "iphone-backup": () => backUp(p),
    "iphone-delete-backup": () => deleteBackup(p),
    "public-link": () => one && copyPublicLink(p, one),
    // A selected folder is the one to suggest for "Public read: some folders".
    policy: () => openPolicy(p, one?.dir ? one.key : p.cwd),
    "speed-test": () => openSpeedTest({ account: p.account, bucket: p.bucket, cwd: p.cwd }),
    "copy-path": () =>
      one
        ? navigator.clipboard.writeText(p.isRemote ? `${p.bucket}/${one.key}` : one.key).then(() => toast("Copied"))
        : copyPath(p),
    reveal: () => invoke("reveal", { path: one ? one.key : p.cwd }).catch(fail),
    delete: () => (p.isRemote ? deleteRemote(p, sel) : trashLocal(sel)),
    size: () => calcSize(p),
    compare: () => openCompare(),
    rename: () => one && renameItem(p, one),
    move: () => moveItems(p, sel),
    duplicate: () => duplicateItems(p, sel),
    zip: () => compress(p, sel, "zip"),
    tgz: () => compress(p, sel, "tgz"),
    extract: () => one && extract(p, one),
    split: () => splitView(p),
    "close-view": () => closeView(p),
    mkdir: () => mkdir(p),
    refresh: () => p.load(true),
    hidden: () => {
      app.showHidden = !app.showHidden;
      store.set("hidden", app.showHidden ? "1" : "0");
      local.load(true);
    },
  };
  actions[act]?.();
}
