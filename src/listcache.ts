// Remote folder listings kept in memory, so going back to a folder (or into one the pointer
// rested on) shows at once instead of waiting a server round trip. A remote view shows the kept
// listing first and asks the server again right after (stale-while-revalidate, pane.ts); the
// answer replaces it only if something changed. Our own writes drop a bucket's listings (jobs.ts).
//
// Prefetching costs one LIST request per folder (billed on S3 and the like), so it only follows
// intent: the folder row the pointer rests on, and the parent of the folder just opened.
//
// Listings are also kept on disk (IndexedDB, `DISK_MAX` folders, newest first), so the first visit
// after a launch shows at once too. Only this app's own storage holds them; removing an account
// drops its listings.

import { invoke } from "./ipc";
import { isSample } from "./state";
import type { Item } from "./types";

export type Where = { account: string | null; bucket: string; prefix: string };

/** Folders kept (an LRU); a listing of 10,000 files is ~2 MB of JS objects. */
const MAX = 300;
/** Prefetches skip folders listed this recently. */
const FRESH = 30_000;
/** Prefetches at once; a real open never waits behind them (it joins one already running). */
const PREFETCH_AT_ONCE = 2;

/** Folders kept on disk; folders with more entries than `DISK_ITEMS_MAX` aren't written. */
const DISK_MAX = 1000;
const DISK_ITEMS_MAX = 5000;
/** A disk read slower than this is skipped (the server is asked instead). */
const DISK_WAIT_MS = 150;

type Kept = { items: Item[]; at: number; sig: string };
const kept = new Map<string, Kept>();
const inflight = new Map<string, Promise<Item[]>>();
const queue: (Where & { then?: (items: Item[]) => void })[] = [];
let running = 0;

const keyOf = (w: Where) => `${w.account ?? ""}\u0000${w.bucket}\u0000${w.prefix}`;

/** What tells two listings apart: names, sizes and modified times, in order. */
export const sigOf = (l: Item[]) => l.map((e) => `${e.key}\u0000${e.size}\u0000${e.modified ?? ""}`).join("\u0001");

/** Entries are changed after listing (sizes, badges), so callers get fresh copies. */
const copy = (l: Item[]) => l.map((e) => ({ ...e }));

/** The kept listing of a folder, or null. */
export function cached(w: Where): { items: Item[]; sig: string } | null {
  const k = keyOf(w);
  const hit = kept.get(k);
  if (!hit) return null;
  kept.delete(k);
  kept.set(k, hit);
  return { items: copy(hit.items), sig: hit.sig };
}

/** Lists a folder from the server (joining a prefetch of it already on the way) and keeps it. */
export function list(w: Where): Promise<Item[]> {
  const k = keyOf(w);
  let p = inflight.get(k);
  if (!p) {
    p = invoke<Item[]>("list", { ...w });
    inflight.set(k, p);
    p.then(
      (items) => {
        if (inflight.get(k) !== p) return; // dropped (a write) while on the way: don't keep it
        inflight.delete(k);
        if (isSample(w.account ?? "")) return;
        const hit = { items: copy(items), at: Date.now(), sig: sigOf(items) };
        kept.delete(k);
        kept.set(k, hit);
        while (kept.size > MAX) kept.delete(kept.keys().next().value!);
        void toDisk(k, hit);
      },
      () => inflight.get(k) === p && inflight.delete(k),
    );
  }
  return p.then(copy);
}

/** Lists a folder in the background if it isn't kept fresh already; `then` gets the listing
 * (kept or new) once it's there. */
export function prefetch(w: Where, then?: (items: Item[]) => void) {
  if (!w.bucket || isSample(w.account ?? "")) return;
  const k = keyOf(w);
  const hit = kept.get(k);
  const on = inflight.get(k);
  if (hit && Date.now() - hit.at < FRESH) return then?.(copy(hit.items));
  if (on)
    return void on.then(
      (l) => then?.(copy(l)),
      () => {},
    );
  if (queue.some((q) => keyOf(q) === k)) return;
  queue.push(then ? { ...w, then } : w);
  // Only the latest intents matter: the pointer moved on from older ones.
  if (queue.length > 4) queue.shift();
  pump();
}

function pump() {
  while (running < PREFETCH_AT_ONCE && queue.length) {
    const w = queue.pop()!;
    running++;
    const { then, ...where } = w;
    list(where)
      .then(
        (l) => then?.(l),
        () => {},
      )
      .finally(() => {
        running--;
        pump();
      });
  }
}

/** Our own change in a bucket (upload, delete, move…): its kept listings may be out of date. */
export function dropBucket(account: string | null, bucket: string) {
  const pre = `${account ?? ""}\u0000${bucket}\u0000`;
  for (const k of [...kept.keys()]) if (k.startsWith(pre)) kept.delete(k);
  for (const k of [...inflight.keys()]) if (k.startsWith(pre)) inflight.delete(k);
  void dropDisk(pre);
}

/** An account was removed: nothing of it stays, in memory or on disk. */
export function dropAccount(account: string) {
  const pre = `${account}\u0000`;
  for (const k of [...kept.keys()]) if (k.startsWith(pre)) kept.delete(k);
  void dropDisk(pre);
}

/** The kept listing from memory, else from disk (then kept in memory too), else null. */
export async function cachedOrDisk(w: Where): Promise<{ items: Item[]; sig: string } | null> {
  const hit = cached(w);
  if (hit || isSample(w.account ?? "")) return hit;
  const k = keyOf(w);
  const got = await Promise.race([fromDisk(k), new Promise<null>((r) => setTimeout(() => r(null), DISK_WAIT_MS))]);
  if (!got || kept.has(k)) return cached(w);
  kept.set(k, got);
  while (kept.size > MAX) kept.delete(kept.keys().next().value!);
  return { items: copy(got.items), sig: got.sig };
}

// ---- disk (IndexedDB) ----

let db: Promise<IDBDatabase | null> | null = null;
let writes = 0;

function open(): Promise<IDBDatabase | null> {
  db ??= new Promise((resolve) => {
    try {
      const r = indexedDB.open("listings", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("folders").createIndex("at", "at");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return db;
}

const done = (r: IDBRequest | IDBTransaction) =>
  new Promise<void>((resolve) => {
    if (r instanceof IDBTransaction) r.oncomplete = r.onerror = r.onabort = () => resolve();
    else r.onsuccess = r.onerror = () => resolve();
  });

async function fromDisk(k: string): Promise<Kept | null> {
  const d = await open();
  if (!d) return null;
  return new Promise((resolve) => {
    const r = d.transaction("folders").objectStore("folders").get(k);
    r.onsuccess = () => resolve((r.result as Kept | undefined) ?? null);
    r.onerror = () => resolve(null);
  });
}

async function toDisk(k: string, v: Kept) {
  if (v.items.length > DISK_ITEMS_MAX) return;
  const d = await open();
  if (!d) return;
  const t = d.transaction("folders", "readwrite");
  t.objectStore("folders").put(v, k);
  await done(t);
  if (++writes % 50 === 1) void trim(d);
}

/** Keeps the newest `DISK_MAX` folders. */
async function trim(d: IDBDatabase) {
  const t = d.transaction("folders", "readwrite");
  const store = t.objectStore("folders");
  const n = store.count();
  await done(n);
  let extra = n.result - DISK_MAX;
  if (extra <= 0) return;
  const c = store.index("at").openKeyCursor();
  c.onsuccess = () => {
    const cur = c.result;
    if (!cur || extra-- <= 0) return;
    store.delete(cur.primaryKey);
    cur.continue();
  };
  await done(t);
}

async function dropDisk(pre: string) {
  const d = await open();
  if (!d) return;
  const t = d.transaction("folders", "readwrite");
  t.objectStore("folders").delete(IDBKeyRange.bound(pre, pre + "\uffff"));
  await done(t);
}
