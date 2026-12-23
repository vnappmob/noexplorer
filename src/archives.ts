// Zip and unzip (archive.rs, ADR-058): compress the selection to .zip or .tar.gz
// beside it, extract an archive beside itself (.rar too: reading only, rar.rs, ADR-086). Works on both panes; remote archives are processed
// in a temp folder by the backend. Progress shows as a "zip" / "unzip" job in the transfer ring.

import { listen } from "@tauri-apps/api/event";
import { invoke } from "./ipc";
import type { Pane } from "./pane";
import type { Item, JobEvent } from "./types";
import { askPassword, fail, listenHere, type PasswordTry } from "./util";

/** Archives the backend extracts. Mirrors `archive::kind_of`. */
export const isArchive = (name: string) => /.\.(zip|tar|tar\.gz|tgz|7z|rar)$/i.test(name);

/** Zip / unzip is on and fits this pane (a folder view, not search results). */
export const canArchive = (p: Pane) => !p.search && (!p.isRemote || !!p.bucket);

export function compress(p: Pane, items: Item[], format: "zip" | "tgz") {
  if (!items.length) return;
  const call = p.isRemote
    ? invoke("compress_remote", { ...p.where(), prefix: p.cwd, keys: items.map((e) => e.key), format })
    : invoke("compress_local", { paths: items.map((e) => e.key), format });
  call.catch(fail);
}

export function extract(p: Pane, item: Item) {
  const { account, bucket } = p.where();
  extractFile(p.isRemote ? { account, bucket, key: item.key } : { key: item.key });
}

/** An archive: on this computer when there's no bucket. */
type Where = { account?: string | null; bucket?: string; key: string };
const placeOf = (w: Where) => (w.bucket ? `${w.account}\n${w.bucket}\n${w.key}` : w.key);

export async function extractFile(w: Where) {
  try {
    const id = w.bucket
      ? await invoke<string>("extract_remote", { account: w.account, bucket: w.bucket, key: w.key })
      : await invoke<string>("extract_local", { path: w.key });
    if (over.delete(id)) return;
    running.set(placeOf(w), { id, part: 0, files: 0, total: 0, steps: !!w.bucket });
    watchers.forEach((f) => f());
  } catch (e) {
    fail(e);
  }
}

/** An extraction this window started, for the viewer: `part` 0–1. `steps`: a remote one downloads, extracts
 *  and uploads, and counts from 0 each time. */
export type Extracting = { id: string; part: number; files: number; total: number; steps: boolean };
const running = new Map<string, Extracting>();
/** Jobs that ended before `extract_…` had answered with their id. */
const over = new Set<string>();
const watchers = new Set<() => void>();
export const extracting = (w: Where) => running.get(placeOf(w)) ?? null;
export const onExtracting = (f: () => void) => void watchers.add(f);

void listen<JobEvent>("job", ({ payload: j }) => {
  if (j.kind !== "unzip") return;
  const at = [...running].find(([, x]) => x.id === j.id)?.[0];
  if (j.status !== "running") {
    if (at === undefined) return void over.add(j.id);
    running.delete(at);
  } else if (at === undefined) return;
  else {
    const part = j.bytes_total ? Math.min(1, j.bytes_done / j.bytes_total) : 0;
    running.set(at, { ...running.get(at)!, part, files: j.files_done, total: j.files_total });
  }
  watchers.forEach((f) => f());
});

/** The backend waits for an archive's password (passwords.rs `ask`): `id` is the job, or the viewer's token.
 *  `last` is what became of the last one; "doubt": wrong, or the archive is damaged. */
export type PasswordAsk = { id: string; name: string; last: PasswordTry };
const inPlace = new Map<string, (q: PasswordAsk) => Promise<string | null>>();

/** The viewer asks in its frame, not in a dialog, for the list it's loading. Returns what undoes it. */
export function askInPlace(id: string, f: (q: PasswordAsk) => Promise<string | null>) {
  inPlace.set(id, f);
  return () => void inPlace.delete(id);
}

/** Once per window. The password goes back to the waiting work and is kept nowhere. */
export const answerPasswords = () =>
  void listenHere<PasswordAsk>("archive-password", async ({ payload: q }) => {
    const password = await (inPlace.get(q.id)?.(q) ?? askPassword(q.name, q.last, "Extract"));
    invoke("archive_password", { id: q.id, password }).catch(fail);
  });
