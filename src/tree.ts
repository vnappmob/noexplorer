// Folder tree: the ↑ button opens a tree of the folders this pane has
// seen, to jump anywhere in one click. Every listing records the folder's subfolders (folders only,
// in memory, per local disk or remote account + bucket), so the tree grows as you browse.
//
// The tree shows the path you're on, expanded, with the siblings seen at each level; other folders
// that were listed get a ▸ to open them in place. The box at the top filters every known folder.

import { icon } from "./icons";
import type { Pane } from "./pane";
import { esc } from "./util";

export type Folder = { name: string; path: string };

/** Folders recorded per root, at most this many listings (oldest forgotten first). */
const MAX = 5000;
const cache = new Map<string, Map<string, Folder[]>>();

const trim = (s: string) => s.replace(/[\\/]+$/, "");
/** The cache a pane's folders live in: the local disk, or one remote account + bucket. */
export const rootOf = (p: Pane) => (p.isRemote ? `${p.account}|${p.bucket}` : "local");
/** A path as the pane navigates to it: remote prefixes end in "/" (the bucket root is ""). */
const target = (p: Pane, path: string) => (p.isRemote && path ? `${trim(path)}/` : path);

/** Folder path (no trailing slash; a remote bucket's top is "") → its subfolders, for one root.
 * Shared with the Move to picker (movepick.ts), which also fills it. */
export function known(root: string) {
  let m = cache.get(root);
  if (!m) cache.set(root, (m = new Map()));
  return m;
}
const folders = (p: Pane) => known(rootOf(p));

/** Remember the subfolders of `path` from one listing of it. */
export function remember(root: string, path: string, entries: { key: string; name: string; dir: boolean }[]) {
  const m = known(root);
  const k = trim(path);
  m.delete(k);
  m.set(
    k,
    entries.filter((e) => e.dir).map((e) => ({ name: e.name, path: trim(e.key) })),
  );
  if (m.size > MAX) m.delete(m.keys().next().value!);
}

/** After every listing: remember this folder's subfolders. */
export const record = (p: Pane) => remember(rootOf(p), p.cwd, p.entries);

// ---------- the dropdown ----------

let pane: Pane | null = null;
let anchor: HTMLElement | null = null;
/** Folders the user opened (▸) or closed (▾) in the tree; the current path starts open. */
const open = new Set<string>();
const closed = new Set<string>();

function pop() {
  let el = document.getElementById("tree-pop");
  if (!el) {
    el = document.createElement("div");
    el.id = "tree-pop";
    el.className = "tree-pop";
    el.hidden = true;
    el.innerHTML = `<label class="menu-search">${icon("search")}<input id="tree-q" placeholder="Find a folder you've opened…" spellcheck="false" autocomplete="off" /></label><div id="tree-rows" role="tree"></div>`;
    document.body.append(el);
    el.querySelector("#tree-q")!.addEventListener("input", draw);
    el.addEventListener("click", onClick);
    el.addEventListener("keydown", onKey);
  }
  return el;
}

/** The chain from the top of the path to the current folder: the pane's breadcrumbs. */
const chainOf = (p: Pane): Folder[] => {
  const chain = p.crumbs.map((c) => ({ name: c.name, path: trim(c.path) }));
  // A remote's top has no crumb of its own: the bucket (or the account) is the tree's root.
  if (p.isRemote && chain[0]?.path !== "") chain.unshift({ name: p.bucket || p.profile()?.name || "Home", path: "" });
  return chain;
};

function children(p: Pane, path: string, chainNext?: Folder): Folder[] {
  const kids = [...(folders(p).get(path) ?? [])];
  if (chainNext && !kids.some((k) => k.path === chainNext.path)) kids.push(chainNext);
  return kids.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
}

/** While drawing a side tree that lists buckets: the bucket's root row gets the bucket icon. */
let bucketTop = false;

function row(p: Pane, n: Folder, depth: number, expanded: boolean, expandable: boolean) {
  const here = n.path === trim(p.cwd);
  const tog = expandable
    ? `<span class="tw" data-toggle="${esc(n.path)}">${icon(expanded ? "chevDown" : "chevRight")}</span>`
    : `<span class="tw"></span>`;
  const top = bucketTop && n.path === "";
  return `<button type="button" class="tree-row${here ? " here" : ""}${top ? " bucket open" : ""}" role="treeitem" aria-expanded="${expanded}" data-go="${esc(n.path)}" style="--d:${depth}">${tog}${top ? `<span class="bucket-ico">${icon("bucket")}</span>` : icon("folder")}<span class="tn">${esc(n.name || n.path || "/")}</span></button>`;
}

function drawTree(p: Pane): string {
  const chain = chainOf(p);
  if (!chain.length) return "";
  const onChain = new Map(chain.map((c, i) => [c.path, i]));
  const out: string[] = [];
  const walk = (n: Folder, depth: number) => {
    const i = onChain.get(n.path);
    const next = i !== undefined ? chain[i + 1] : undefined;
    const kids = children(p, n.path, next);
    const expanded = !closed.has(n.path) && (i !== undefined || open.has(n.path));
    out.push(row(p, n, depth, expanded && kids.length > 0, kids.length > 0));
    if (expanded) for (const k of kids) walk(k, depth + 1);
  };
  // The top of the chain, with its siblings when its parent was listed too.
  const top = chain[0];
  const parentPath = p.isRemote ? null : trim(top.path.slice(0, top.path.length - top.name.length)) || "/";
  const tops = parentPath && folders(p).has(parentPath) ? children(p, parentPath, top) : [top];
  for (const t of tops) walk(t, 0);
  return out.join("");
}

function drawFound(p: Pane, q: string): string {
  const s = q.toLowerCase();
  const seen = new Map<string, Folder>();
  for (const kids of folders(p).values())
    for (const k of kids) if (k.name.toLowerCase().includes(s)) seen.set(k.path, k);
  const hits = [...seen.values()].sort((a, b) => a.path.length - b.path.length).slice(0, 100);
  if (!hits.length) return `<p class="tree-empty">No folder you've opened matches “${esc(q)}”.</p>`;
  return hits
    .map(
      (n) =>
        `<button type="button" class="tree-row found" data-go="${esc(n.path)}"><span class="tw"></span>${icon("folder")}<span class="tn">${esc(n.name)}<small>${esc(n.path)}</small></span></button>`,
    )
    .join("");
}

function draw() {
  if (!pane) return;
  const q = (document.getElementById("tree-q") as HTMLInputElement).value.trim();
  document.getElementById("tree-rows")!.innerHTML = q ? drawFound(pane, q) : drawTree(pane);
}

export function closeTree() {
  const el = document.getElementById("tree-pop");
  if (el) el.hidden = true;
  anchor?.setAttribute("aria-expanded", "false");
  pane = anchor = null;
}

export function openTree(p: Pane, button: HTMLElement) {
  if (pane === p && !pop().hidden) return closeTree();
  pane = p;
  anchor = button;
  for (const c of chainOf(p)) closed.delete(c.path); // where you are is always shown on opening
  const el = pop();
  (el.querySelector("#tree-q") as HTMLInputElement).value = "";
  draw();
  el.hidden = false;
  button.setAttribute("aria-expanded", "true");
  const r = button.getBoundingClientRect();
  el.style.left = `${Math.max(8, Math.min(r.left, innerWidth - el.offsetWidth - 8))}px`;
  el.style.top = `${r.bottom + 6}px`;
  el.style.maxHeight = `${Math.max(160, innerHeight - r.bottom - 24)}px`;
  // The current folder in the middle; typing goes straight to the filter (↓ moves into the tree).
  const here = el.querySelector<HTMLElement>(".tree-row.here");
  if (here) el.scrollTop = here.offsetTop - el.clientHeight / 2;
  (el.querySelector("#tree-q") as HTMLElement).focus({ preventScroll: true });
}

function setOpen(path: string, on: boolean) {
  if (on) (open.add(path), closed.delete(path));
  else (open.delete(path), closed.add(path));
}

function onClick(ev: MouseEvent) {
  if (!pane) return;
  const t = ev.target as HTMLElement;
  const tog = t.closest<HTMLElement>("[data-toggle]");
  if (tog) {
    const k = tog.dataset.toggle!;
    setOpen(k, tog.closest(".tree-row")?.getAttribute("aria-expanded") !== "true");
    return draw();
  }
  const go = t.closest<HTMLElement>("[data-go]")?.dataset.go;
  if (go === undefined) return;
  const p = pane;
  closeTree();
  if (go !== trim(p.cwd)) p.go(target(p, go));
}

function onKey(ev: KeyboardEvent) {
  const rows = [...document.querySelectorAll<HTMLElement>("#tree-rows .tree-row")];
  const i = rows.indexOf(document.activeElement as HTMLElement);
  if (ev.key === "Escape") return (ev.preventDefault(), anchor?.focus(), closeTree());
  if (ev.key === "Enter" && i < 0) return (ev.preventDefault(), rows[0]?.click());
  if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
    ev.preventDefault();
    // From the filter box, ↓ starts at the current folder (or the first match).
    const from = i < 0 ? rows.findIndex((r) => r.classList.contains("here")) : i;
    const to = i < 0 && from >= 0 ? from : from + (ev.key === "ArrowDown" ? 1 : -1);
    rows[Math.max(0, Math.min(rows.length - 1, to))]?.focus();
  } else if ((ev.key === "ArrowRight" || ev.key === "ArrowLeft") && i >= 0) {
    const k = rows[i].dataset.go!;
    setOpen(k, ev.key === "ArrowRight");
    ev.preventDefault();
    draw();
    document.querySelector<HTMLElement>(`#tree-rows [data-go="${CSS.escape(k)}"]`)?.focus();
  }
}

// ---------- the side tree (an expanded side, tabs.ts) ----------
//
// On a remote with buckets the tree's top level is the buckets (v2, comments 2026-12-06): the open
// bucket unfolds in place, the others stay folded; picking another bucket folds the one before.

const sideSig = new WeakMap<HTMLElement, string>();

/** What the side tree asks of the bucket picker (settings.ts fills these in, main.ts). */
export const treeHooks = {
  selectBucket: (_p: Pane, _name: string): unknown => undefined,
  newBucket: (_p: Pane): unknown => undefined,
  canNewBucket: (_p: Pane): boolean => false,
};

/** The view's account has buckets (the bucket box shows): the side tree lists them on top. */
const listsBuckets = (p: Pane) => p.isRemote && p.el.classList.contains("has-buckets");

function bucketRows(p: Pane): string {
  const azure = p.profile()?.kind === "azure";
  const head = `<div class="tree-head">${azure ? "Containers" : "Buckets"}<span>${p.buckets.length}</span></div>`;
  bucketTop = true;
  const rows = p.buckets
    .map((b) =>
      b.name === p.bucket
        ? drawTree(p)
        : `<button type="button" class="tree-row bucket" role="treeitem" aria-expanded="false" data-bucket="${esc(b.name)}" style="--d:0"><span class="tw">${icon("chevRight")}</span><span class="bucket-ico">${icon("bucket")}</span><span class="tn">${esc(b.name)}</span></button>`,
    )
    .join("");
  bucketTop = false;
  const add = treeHooks.canNewBucket(p)
    ? `<button type="button" class="tree-row add" data-new-bucket="1" style="--d:0"><span class="tw"></span>${icon("plus")}<span class="tn">${azure ? "New container…" : "New bucket…"}</span></button>`
    : "";
  return head + rows + add;
}

/** Draws `p`'s folder tree into `el` (the pane's aside), when something it shows changed. */
export function sideTree(p: Pane, el: HTMLElement) {
  const withBuckets = listsBuckets(p);
  const sig = `${rootOf(p)}|${p.cwd}|${folders(p).size}|${open.size}|${closed.size}|${withBuckets ? p.buckets.map((b) => b.name).join("/") : ""}`;
  if (sideSig.get(el) === sig) return;
  sideSig.set(el, sig);
  if (!el.dataset.bound) {
    el.dataset.bound = "1";
    el.addEventListener("click", (ev) => {
      const t = ev.target as HTMLElement;
      const bucket = t.closest<HTMLElement>("[data-bucket]")?.dataset.bucket;
      if (bucket !== undefined) return void treeHooks.selectBucket(p, bucket);
      if (t.closest("[data-new-bucket]")) return void treeHooks.newBucket(p);
      const tog = t.closest<HTMLElement>("[data-toggle]");
      if (tog) {
        setOpen(tog.dataset.toggle!, tog.closest(".tree-row")?.getAttribute("aria-expanded") !== "true");
        sideSig.delete(el);
        return sideTree(p, el);
      }
      const go = t.closest<HTMLElement>("[data-go]")?.dataset.go;
      if (go !== undefined && go !== trim(p.cwd)) p.go(target(p, go));
    });
  }
  for (const c of chainOf(p)) closed.delete(c.path);
  el.innerHTML = withBuckets ? bucketRows(p) : drawTree(p) || `<p class="tree-empty">Folders you open show here.</p>`;
  el.querySelector<HTMLElement>(".tree-row.here")?.scrollIntoView({ block: "nearest" });
}

/** ↑ opens the tree (⌘↑, Backspace and the ← button go up). */
export function bindTree(p: Pane) {
  const up = p.q<HTMLButtonElement>(".up"); // markup: tree icon, "Folder tree" (index.html)
  up.onclick = () => openTree(p, up);
}

document.addEventListener("mousedown", (ev) => {
  const el = document.getElementById("tree-pop");
  if (!el || el.hidden) return;
  const t = ev.target as globalThis.Node;
  if (!el.contains(t) && !anchor?.contains(t)) closeTree();
});
