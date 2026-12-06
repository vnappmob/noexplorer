// Sample storage: the tour's made-up remote account (tour.ts, design K11). It lives only in memory
// while the tour runs: no profile in config.json, no network. `ipc.ts` routes every command that
// names it here; browsing and dropping files on it work (an upload only pretends: the names appear,
// nothing is read or sent), everything else says it's a sample.

import { setInvokeShim } from "./ipc";
import { fakeJob } from "./jobs";
import { local } from "./panes";
import { SAMPLE_ID, app, isSample, sampleMode } from "./state";
import type { BucketInfo, Item, JobEvent } from "./types";

export const SAMPLE_BUCKET = "team-files";

const DAY = 86_400_000;
const MB = 1024 * 1024;
/** path → size (files) or -1 (folders), relative to the bucket. */
const SEED: [string, number, number][] = [
  ["Photos/", -1, 3],
  ["Photos/beach.jpg", 3.2 * MB, 12],
  ["Photos/mountains.jpg", 4.1 * MB, 12],
  ["Photos/team-dinner.jpg", 2.7 * MB, 30],
  ["Photos/city-night.png", 5.6 * MB, 41],
  ["Projects/", -1, 2],
  ["Projects/Website/", -1, 2],
  ["Projects/Website/index.html", 12_400, 2],
  ["Projects/Website/style.css", 4_100, 2],
  ["Projects/Launch plan.md", 9_200, 6],
  ["Reports/", -1, 9],
  ["Reports/2026-Q3.pdf", 1.4 * MB, 70],
  ["Reports/2026-Q4.pdf", 1.6 * MB, 9],
  ["Reports/budget.xlsx", 88_000, 15],
  ["Videos/", -1, 20],
  ["Videos/intro.mp4", 48 * MB, 20],
  ["README.md", 2_100, 1],
  ["notes.txt", 940, 4],
];

let files = new Map<string, { size: number; modified: number }>();

function reset() {
  const now = Date.now();
  files = new Map(SEED.map(([k, size, days]) => [k, { size: Math.round(size), modified: now - days * DAY }]));
}

function list(prefix: string): Item[] {
  const out: Item[] = [];
  for (const [key, f] of files) {
    if (!key.startsWith(prefix) || key === prefix) continue;
    const rest = key.slice(prefix.length);
    const slash = rest.indexOf("/");
    if (slash >= 0 && slash !== rest.length - 1) continue; // deeper down
    const dir = key.endsWith("/");
    out.push({ key, name: dir ? rest.slice(0, -1) : rest, size: dir ? 0 : f.size, modified: f.modified, dir });
  }
  return out;
}

let jobN = 0;

/** An upload that only pretends: a job runs in the ring for a moment, then the names appear. */
function pretendUpload(prefix: string, paths: string[]): string {
  const id = `sample-${++jobN}`;
  const byPath = new Map(local.entries.map((e) => [e.key, e]));
  const items = paths.map((p) => {
    const e = byPath.get(p);
    const name = p.split(/[\\/]/).filter(Boolean).pop() ?? p;
    return { name, dir: !!e?.dir, size: e?.dir ? 0 : (e?.size ?? 0) };
  });
  const total = items.reduce((s, e) => s + e.size, 0) || 1;
  const base: JobEvent = {
    id,
    kind: "up",
    label: items.length === 1 ? items[0].name : `${items.length} items`,
    account: SAMPLE_ID,
    bucket: SAMPLE_BUCKET,
    prefix,
    files_done: 0,
    files_total: items.length,
    bytes_done: 0,
    bytes_total: total,
    status: "running",
    error: null,
    dest: null,
    local_dir: local.cwd,
    src_account: null,
    src_bucket: null,
    src_dir: local.cwd,
    paused: false,
  };
  const STEPS = 8;
  for (let i = 0; i <= STEPS; i++)
    setTimeout(
      () => {
        if (!sampleMode.on) return;
        if (i === STEPS) {
          for (const e of items)
            files.set(prefix + e.name + (e.dir ? "/" : ""), { size: e.size, modified: Date.now() });
          window.dispatchEvent(new CustomEvent("sample-upload", { detail: items.length }));
        }
        fakeJob({
          ...base,
          files_done: Math.round((items.length * i) / STEPS),
          bytes_done: Math.round((total * i) / STEPS),
          status: i === STEPS ? "done" : "running",
        });
      },
      120 + i * 160,
    );
  return id;
}

const NOPE = "This is the tour's sample storage: add an account (Settings → Accounts) to do that for real";

function answer(cmd: string, a: Record<string, unknown>): Promise<unknown> | undefined {
  const named =
    [a.account, a.srcAccount, a.dstAccount].some((x) => isSample(x as string)) ||
    (cmd === "set_active_profile" && isSample(a.id as string));
  if (!named) return undefined;
  if (!sampleMode.on) return Promise.reject("Sample storage is gone: choose an account");
  switch (cmd) {
    case "list_buckets":
      return Promise.resolve<BucketInfo[]>([{ name: SAMPLE_BUCKET, region: null }]);
    case "list":
      return Promise.resolve(list(String(a.prefix ?? "")));
    case "set_active_profile":
      return Promise.resolve(app.settings);
    case "upload":
      return Promise.resolve(pretendUpload(String(a.prefix ?? ""), (a.paths as string[]) ?? []));
    case "mkdir": {
      const key = `${a.prefix ?? ""}${a.name}/`;
      files.set(key, { size: 0, modified: Date.now() });
      return Promise.resolve();
    }
    default:
      return Promise.reject(NOPE);
  }
}

/** Sample storage appears (fresh, as seeded) for the tour. */
export function startSample() {
  reset();
  sampleMode.on = true;
  setInvokeShim(answer);
}

/** …and goes away with it. */
export function stopSample() {
  sampleMode.on = false;
  setInvokeShim(null);
  files.clear();
}
