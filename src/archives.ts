// Zip and unzip (experimental "archives", archive.rs): compress the selection to .zip or .tar.gz
// beside it, extract an archive beside itself. Works on both panes; remote archives are processed
// in a temp folder by the backend. Progress shows as a "zip" / "unzip" job in the activity card.

import { invoke } from "@tauri-apps/api/core";
import type { Pane } from "./pane";
import { exp } from "./state";
import type { Item } from "./types";
import { fail } from "./util";

/** Archives the backend extracts. Mirrors `archive::kind_of`. */
export const isArchive = (name: string) => /.\.(zip|tar|tar\.gz|tgz|7z)$/i.test(name);

/** Zip / unzip is on and fits this pane (a folder view, not search results). */
export const canArchive = (p: Pane) => exp("archives") && !p.search && (!p.isRemote || !!p.bucket);

export function compress(p: Pane, items: Item[], format: "zip" | "tgz") {
  if (!items.length) return;
  const call = p.isRemote
    ? invoke("compress_remote", { ...p.where(), prefix: p.cwd, keys: items.map((e) => e.key), format })
    : invoke("compress_local", { paths: items.map((e) => e.key), format });
  call.catch(fail);
}

export function extract(p: Pane, item: Item) {
  const call = p.isRemote
    ? invoke("extract_remote", { ...p.where(), key: item.key })
    : invoke("extract_local", { path: item.key });
  call.catch(fail);
}
