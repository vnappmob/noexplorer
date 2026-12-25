// The main window's side of viewcmds.ts: what each thing in the viewer's ⋯, right-click menu, ⌘K and keys
// does to the file shown. Windows with one file have their own shorter list (docwin.ts).

import {
  canShare,
  canShareLink,
  deleteLocalNow,
  deleteRemote,
  openItem,
  remoteName,
  shareItems,
  shareLink,
  transfer,
  transferLabel,
  trashLocal,
} from "./actions";
import { canArchive, extract, isArchive } from "./archives";
import { copyItems } from "./clipboard";
import { canEditText, readsAsDoc } from "./files";
import { openWith, openWithItems } from "./info";
import { invoke } from "./ipc";
import { canEdit, showVersions } from "./officeedit";
import type { Pane } from "./pane";
import { whereIs } from "./photos";
import { canEditPhoto, canReplace } from "./photosave";
import type { Item } from "./types";
import { fail, toast } from "./util";
import { familyOf, type FileActs } from "./viewcmds";

export type Hooks = {
  window: () => unknown;
  info: () => unknown;
  rename: () => unknown;
  /** Undefined: this file can't be edited, or printed. */
  edit?: () => unknown;
  print?: () => unknown;
  saveCopy?: () => unknown;
  /** An archive was extracted: what came out. */
  extracted: (made: string) => unknown;
  /** The file went to the Trash or is being deleted: the viewer goes to the next one. */
  gone: () => unknown;
};

export function fileActs(p: Pane, e: Item, h: Hooks, editing: boolean): FileActs {
  const run: FileActs["run"] = {
    "copy-path": () =>
      navigator.clipboard.writeText(p.isRemote ? `${p.bucket}/${e.key}` : e.key).then(() => toast("Copied")),
    info: h.info,
    print: h.print,
  };
  const acts: FileActs = { name: e.name, family: familyOf(e.name, readsAsDoc(e)), run };
  if (e.ghost) return acts;
  if (!p.isRemote) run.reveal = () => invoke("reveal", { path: e.key }).catch(fail);
  if (canShare()) run.share = () => shareItems(p, [e]);
  if (canEditPhoto(e) ? canReplace(e) : canEditText(e) || canEdit(e.name))
    run.versions = () => showVersions(whereIs(p, e), e.name);
  // The file under an unsaved document stays where it is, with its name.
  if (editing) {
    run["save-copy"] = h.saveCopy;
    return acts;
  }
  run.edit = h.edit;
  run.open = () => openItem(p, e);
  run["open-with"] = (anchor) => openWith(p, e, anchor);
  acts.sub = { "open-with": () => openWithItems(p, e) };
  run.window = h.window;
  run.copy = () => copyItems(p, false, [e]);
  run.rename = h.rename;
  run.transfer = () => transfer(p, [e]);
  if (canShareLink(p)) run["share-link"] = () => shareLink(p, e);
  if (isArchive(e.name) && canArchive(p)) run.extract = () => extract(p, e, h.extracted);
  const gone = async (f: Promise<unknown>) => (await f, h.gone());
  run.trash = () => gone(p.isRemote ? deleteRemote(p, [e]) : trashLocal([e], true));
  run["delete-now"] = () => gone(p.isRemote ? deleteRemote(p, [e]) : deleteLocalNow([e]));
  acts.labels = { transfer: transferLabel(p) };
  if (p.isRemote) acts.labels.trash = `Delete from ${remoteName(p)}…`;
  return acts;
}
