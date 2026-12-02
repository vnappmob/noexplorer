// Sync folders (experimental "sync", sync.rs): pairs of a local folder and a remote folder, run by
// the backend on folder changes, every N minutes and at daily times, also while the window is
// hidden. This module is the window to add, edit and run pairs, "Choose what syncs" (a folder tree
// with Sync / Only on the server / Only on this computer), the Versions list with Restore, the
// left pane's right-click items for files in a pair, and the ☁ rows of files kept only on the
// server. Only a mass deletion waits for the user; everything else is decided and recoverable.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open as pickDir } from "@tauri-apps/plugin-dialog";
import { icon } from "./icons";
import { local, remote, remotes } from "./panes";
import { hasContainers } from "./providers";
import { openRemote } from "./settings";
import { app, exp } from "./state";
import type { Pane } from "./pane";
import type { BucketInfo, Item, SyncMode, SyncPair, SyncPairView, SyncTreeRow, SyncVersion } from "./types";
import { $, esc, fail, fmtSize, plural, toast } from "./util";

let list: SyncPairView[] = [];
/** The pair being edited (form shown), or null for the list. */
let editing: SyncPair | null = null;
/** The Versions list being shown (a pair, optionally one file or folder in it). */
let versionsOf: { id: string; rel: string } | null = null;

const accountName = (id: string) => app.settings.profiles.find((p) => p.id === id)?.name ?? "Removed account";
const baseName = (p: string) =>
  p
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop() || p;
const remotePath = (p: SyncPair) => `${accountName(p.account)} · ${p.bucket}/${p.prefix}`;
const pendingCount = () => list.reduce((n, p) => n + p.pending.length, 0);

function when(t: number) {
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1
    ? "just now"
    : m < 60
      ? `${m} min ago`
      : m < 1440
        ? `${Math.round(m / 60)} h ago`
        : new Date(t).toLocaleString();
}

const DIRS = {
  both: "Both ways",
  up: "Only upload (this computer → server)",
  down: "Only download (server → this computer)",
};
const ARROW = { both: "⇄", up: "→", down: "←" };

function triggers(p: SyncPair) {
  const t = [];
  if (p.on_change) t.push("on changes here");
  if (p.every_min) t.push(`every ${p.every_min} min`);
  if (p.at.length) t.push(`daily at ${p.at.join(", ")}`);
  return t.length ? t.join(" · ") : "only with Sync now";
}

function rules(p: SyncPair) {
  const r = [p.direction === "both" ? "two-way" : p.direction === "up" ? "upload only" : "download only"];
  const chosen = Object.keys(p.modes ?? {}).length;
  if (chosen) r.push(`${plural(chosen, "folder/file")} with its own place`);
  if (p.skip.length) r.push(`skips ${p.skip.join(", ")}`);
  return r.join(" · ");
}

function dlg() {
  let d = document.getElementById("sync") as HTMLDialogElement | null;
  if (d) return d;
  d = document.createElement("dialog");
  d.id = "sync";
  d.setAttribute("aria-label", "Sync folders");
  d.innerHTML = `<div class="sy">
    <header class="sy-head">
      <b class="sy-title">${icon("refresh")} Sync folders</b>
      <span class="spacer"></span>
      <button type="button" class="ib" data-close aria-label="Close">${icon("x")}</button>
    </header>
    <div class="sy-body" id="sy-body"></div>
  </div>`;
  document.body.append(d);
  d.querySelector("[data-close]")!.addEventListener("click", () => d!.close());
  d.addEventListener("click", onClick);
  d.addEventListener("submit", onSubmit);
  d.addEventListener("change", onTreeChange);
  return d;
}

function render() {
  const body = $("sy-body");
  if (versionsOf) return renderVersions(body, versionsOf);
  if (editing) return renderForm(body, editing);
  const items = list
    .map((p) => {
      const pend = p.pending.length
        ? `<div class="sy-pend">
            <b>${plural(p.pending.length, "file")} deleted on one side at once</b>
            <small>That many at once usually means a disk or folder went missing, so they wait for you.</small>
            <ul>${p.pending
              .slice(0, 50)
              .map(
                (x) =>
                  `<li><code>${esc(x.rel)}</code> <small>${x.side === "remote" ? "deleted here, still on the server" : "deleted on the server, still here"} · ${fmtSize(x.size)}</small></li>`,
              )
              .join(
                "",
              )}${p.pending.length > 50 ? `<li><small>… and ${p.pending.length - 50} more</small></li>` : ""}</ul>
            <div class="sy-btns">
              <button type="button" class="danger" data-act="delete" data-id="${p.id}">Delete them on the other side too</button>
              <button type="button" data-act="keep" data-id="${p.id}">Keep them (copy back)</button>
            </div>
            <small>Deleted copies are kept in Versions for 30 days.</small>
          </div>`
        : "";
      const last = p.running
        ? `<span class="sy-run">Syncing…</span>`
        : p.last
          ? `<span class="${p.last.ok ? "" : "sy-err"}">${esc(p.last.text)} · ${when(p.last.at)}</span>`
          : "Never run";
      return `<li class="sy-item${p.enabled ? "" : " off"}">
        <div class="sy-top">
          <div class="sy-name"><b>${esc(p.name)}</b><small title="${esc(p.local)}">${esc(baseName(p.local))} ${ARROW[p.direction]} ${esc(remotePath(p))}</small></div>
          <label class="sy-on" title="${p.enabled ? "On" : "Paused"}"><input type="checkbox" class="switch" data-act="toggle" data-id="${p.id}"${p.enabled ? " checked" : ""} /></label>
        </div>
        <div class="sy-meta"><span>${icon("refresh")} ${esc(triggers(p))}<br />${esc(rules(p))}${p.cloud ? ` · ☁ ${plural(p.cloud, "file")} only on the server` : ""}</span>${last}</div>
        ${pend}
        <div class="sy-btns">
          <button type="button" class="primary" data-act="now" data-id="${p.id}"${p.running ? " disabled" : ""}>Sync now</button>
          <button type="button" data-act="show" data-id="${p.id}">Show folders</button>
          <button type="button" data-act="edit" data-id="${p.id}">Edit</button>
          <button type="button" data-act="versions" data-id="${p.id}">Versions${p.versions ? ` (${p.versions})` : ""}</button>
          <span class="spacer"></span>
          <button type="button" class="ib" data-act="remove" data-id="${p.id}" title="Remove pair" aria-label="Remove pair">${icon("trash")}</button>
        </div>
      </li>`;
    })
    .join("");
  body.innerHTML = `${
    list.length
      ? `<ul class="sy-list">${items}</ul>`
      : `<p class="sy-empty">No sync pairs yet. Add one: pick a folder on this computer and a folder on a server, then when and how they sync.</p>`
  }
    <div class="sy-foot"><button type="button" class="primary" data-act="new">${icon("plus")} New sync pair…</button></div>
    <p class="sy-note">Changed on one side → copied to the other. Changed on both → the newer edit wins. Deleted on one side → deleted on the other. Whatever is replaced or deleted is kept in Versions for 30 days (compressed). Empty folders aren't synced.</p>`;
}

const opt = (v: string, label: string, on: boolean) =>
  `<option value="${esc(v)}"${on ? " selected" : ""}>${esc(label)}</option>`;

function renderForm(body: HTMLElement, p: SyncPair) {
  const accounts = app.settings.profiles.map((x) => opt(x.id, x.name, x.id === p.account)).join("");
  body.innerHTML = `<form class="sy-form" id="sy-form">
    <label class="set-row"><span>Name</span><input name="name" value="${esc(p.name)}" placeholder="Photos" spellcheck="false" /></label>

    <h4 class="sy-h">Folders</h4>
    <div class="sy-sec">
      <div class="sy-field">
        <small>On this computer</small>
        <div class="sy-line">
          <input name="local" value="${esc(p.local)}" placeholder="Choose a folder…" readonly />
          <button type="button" data-act="pick-local">Choose…</button>
          <button type="button" data-act="from-left" title="The folder the left pane shows">Left pane</button>
        </div>
      </div>
      <div class="sy-field">
        <small>On the server</small>
        <div class="sy-line">
          <select name="account" aria-label="Account">${accounts || opt("", "No accounts yet", true)}</select>
          <select name="bucket" aria-label="Bucket"><option>${esc(p.bucket)}</option></select>
        </div>
        <div class="sy-line">
          <input name="prefix" value="${esc(p.prefix)}" placeholder="Folder (empty = the top)" spellcheck="false" />
          <button type="button" data-act="from-right" title="The folder the focused remote view shows">Right pane</button>
        </div>
      </div>
    </div>

    <h4 class="sy-h">When</h4>
    <div class="sy-sec">
      <label class="set-row"><span>When files change here<small>A few seconds after the last change</small></span><input type="checkbox" class="switch" name="on_change"${p.on_change ? " checked" : ""} /></label>
      <label class="set-row"><span>Every … minutes<small>Picks up changes on the server. 0 = off</small></span><input type="number" name="every_min" min="0" max="1440" value="${p.every_min}" /></label>
      <label class="set-row"><span>Daily at<small>Times like 08:00, 20:30 (this computer's time)</small></span><input name="at" value="${esc(p.at.join(", "))}" placeholder="08:00, 20:30" spellcheck="false" /></label>
      <small class="sy-hint">Also when NoExplorer starts, and any time with Sync now.</small>
    </div>

    <h4 class="sy-h">Rules</h4>
    <div class="sy-sec">
      <label class="set-row"><span>Direction<small>One-way pairs never change the source side</small></span><select name="direction">${(["both", "up", "down"] as const).map((d) => opt(d, DIRS[d], p.direction === d)).join("")}</select></label>
      <label class="set-row"><span>Skip<small>Names or patterns, comma-separated; <code>build/*</code> = from the top</small></span><input name="skip" value="${esc(p.skip.join(", "))}" placeholder="*.tmp, node_modules" spellcheck="false" /></label>
      <small class="sy-hint">Edited on both sides → the newer edit wins. Deleted on one side → deleted on the other. What's replaced or deleted is kept in Versions for 30 days; over half the files deleted at once waits for you.</small>
    </div>

    <h4 class="sy-h">Choose what syncs</h4>
    <div class="sy-sec">
      <div class="sy-tree" id="sy-tree"></div>
      <small class="sy-hint"><b>Only on the server</b>: the copy here goes to the Trash once the server copy is checked; it still shows in the left pane with ☁. <b>Only on this computer</b>: never uploaded; a copy already on the server goes into Versions.</small>
    </div>

    <div class="sy-btns">
      <span class="spacer"></span>
      <button type="button" data-act="cancel">Cancel</button>
      <button type="submit" class="primary">Save${p.id ? "" : " and sync"}</button>
    </div>
  </form>`;
  const f = body.querySelector<HTMLFormElement>("#sy-form")!;
  const acct = f.elements.namedItem("account") as HTMLSelectElement;
  acct.onchange = () => {
    editing = { ...readForm(f), bucket: "", prefix: "" };
    (f.elements.namedItem("prefix") as HTMLInputElement).value = "";
    fillBuckets(f, "").then(resetTree);
  };
  fillBuckets(f, p.bucket).then(resetTree);
  (f.elements.namedItem("prefix") as HTMLInputElement).onchange = () => resetTree();
}

const buckets = new Map<string, BucketInfo[]>();

/** Buckets of the chosen account; hidden for providers without containers (one root). */
async function fillBuckets(f: HTMLFormElement, want: string) {
  const id = (f.elements.namedItem("account") as HTMLSelectElement).value;
  const sel = f.elements.namedItem("bucket") as HTMLSelectElement;
  const prof = app.settings.profiles.find((x) => x.id === id);
  sel.hidden = !hasContainers(prof);
  if (!prof) return;
  try {
    if (!buckets.has(id)) buckets.set(id, await invoke<BucketInfo[]>("list_buckets", { account: id }));
  } catch (e) {
    return fail(e);
  }
  if ((f.elements.namedItem("account") as HTMLSelectElement).value !== id) return; // changed meanwhile
  const list = buckets.get(id)!;
  // Without containers the account has one root: always that, never a stale saved bucket name.
  const pick = hasContainers(prof) ? want || prof.bucket || list[0]?.name || "" : (list[0]?.name ?? "");
  sel.innerHTML = list.map((b) => opt(b.name, b.name, b.name === pick)).join("");
  if (pick && !list.some((b) => b.name === pick)) sel.add(new Option(pick, pick, true, true));
}

/** The pair as the form shows it now. */
function readForm(f: HTMLFormElement): SyncPair {
  const val = (n: string) => (f.elements.namedItem(n) as HTMLInputElement).value.trim();
  const folder = val("prefix").replace(/^\/+/, "");
  return {
    ...editing!,
    name: val("name"),
    local: val("local"),
    account: val("account"),
    bucket: val("bucket"),
    prefix: folder && !folder.endsWith("/") ? `${folder}/` : folder,
    on_change: (f.elements.namedItem("on_change") as HTMLInputElement).checked,
    every_min: Math.max(0, Math.min(1440, Number(val("every_min")) || 0)),
    at: val("at")
      .split(/[,\s]+/)
      .filter(Boolean),
    direction: val("direction") as SyncPair["direction"],
    skip: val("skip")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean),
  };
}

async function refresh() {
  try {
    list = await invoke<SyncPairView[]>("sync_pairs");
  } catch (e) {
    return fail(e);
  }
  const n = pendingCount();
  const b = $("btn-sync");
  b.classList.toggle("badge", n > 0);
  b.title = n ? `Sync folders: ${plural(n, "deletion")} wait for you` : "Sync folders";
  if (document.getElementById("sync")?.hasAttribute("open")) render();
}

async function onClick(ev: Event) {
  const t = (ev.target as HTMLElement).closest<HTMLElement>("[data-act]");
  if (!t) return;
  const p = list.find((x) => x.id === t.dataset.id);
  const act = t.dataset.act;
  try {
    if (act === "new") return newPair();
    if (act === "cancel" || act === "back") {
      editing = null;
      versionsOf = null;
      return render();
    }
    if (act === "tree-toggle") return toggleTree(t.dataset.rel ?? "");
    const form = document.getElementById("sy-form") as HTMLFormElement | null;
    if (form && (act === "pick-local" || act === "from-left" || act === "from-right")) return fillFrom(form, act);
    if (!p) return;
    if (act === "toggle")
      list = await invoke("sync_save", { pair: { ...p, enabled: (t as HTMLInputElement).checked } });
    else if (act === "now") toast(`“${p.name}”: ${await invoke<string>("sync_now", { id: p.id })}`);
    else if (act === "show") await Promise.all([local.go(p.local), openRemote(p.account, p.bucket, p.prefix)]);
    else if (act === "edit") editing = { ...p, modes: { ...(p.modes ?? {}) } };
    else if (act === "versions") versionsOf = { id: p.id, rel: "" };
    else if (act === "restore") {
      const v = (await invoke<SyncVersion[]>("sync_versions", { id: p.id })).find((x) => x.id === t.dataset.v);
      if (!v) return;
      if (
        !confirm(
          `Restore “${fileOf(v.rel)}” from ${new Date(v.at).toLocaleString()}? The copy there now is kept in Versions.`,
        )
      )
        return;
      toast(await invoke<string>("sync_restore", { id: p.id, version: v.id }));
    } else if (act === "remove") {
      if (!confirm(`Stop syncing “${p.name}”? No files are deleted; its versions on this computer go to the Trash.`))
        return;
      list = await invoke("sync_remove", { id: p.id });
    } else if (act === "delete" || act === "keep") {
      const msg =
        act === "delete"
          ? `Delete ${plural(p.pending.length, "file")} on the other side too? Their copies are kept in Versions for 30 days.`
          : `Copy ${plural(p.pending.length, "file")} back to where they were deleted?`;
      if (!confirm(msg)) return;
      toast(`“${p.name}”: ${await invoke<string>("sync_resolve", { id: p.id, delete: act === "delete" })}`);
    }
  } catch (e) {
    fail(e);
  }
  await refresh();
  render();
}

async function onSubmit(ev: SubmitEvent) {
  ev.preventDefault();
  if (!editing) return;
  const pair = readForm(ev.target as HTMLFormElement);
  if (!pair.local) return toast("Choose a folder on this computer", true);
  if (!pair.account) return toast("Choose an account (add one in Settings → Accounts)", true);
  const bad = pair.at.find((t) => !/^([01]?\d|2[0-3]):[0-5]\d$/.test(t));
  if (bad) return toast(`“${bad}” isn't a time like 08:00`, true);
  pair.at = pair.at.map((t) => t.padStart(5, "0"));
  pair.name ||= defaultName(pair);
  const isNew = !pair.id;
  try {
    list = await invoke<SyncPairView[]>("sync_save", { pair });
    editing = null;
    render();
    if (isNew) {
      const saved = list[list.length - 1];
      toast(`“${saved.name}”: ${await invoke<string>("sync_now", { id: saved.id })}`);
    }
  } catch (e) {
    fail(e);
  }
  await refresh();
}

const defaultName = (p: SyncPair) => {
  const prof = app.settings.profiles.find((x) => x.id === p.account);
  return `${baseName(p.local) || "Folder"} ${ARROW[p.direction]} ${prof?.name ?? "server"}${p.prefix ? `/${baseName(p.prefix)}` : ""}`;
};

/** A new pair, starting from the folders the panes show (all of it can be changed in the form). */
function newPair() {
  const view = remote.profile() ? remote : remotes.find((v) => v.profile());
  editing = {
    id: "",
    name: "",
    local: local.cwd ?? "",
    account: view?.account ?? app.settings.profiles[0]?.id ?? "",
    bucket: view?.bucket ?? "",
    prefix: view?.cwd ?? "",
    enabled: true,
    on_change: true,
    every_min: 15,
    at: [],
    direction: "both",
    skip: [],
    modes: {},
  };
  render();
}

/** Choose… (system folder picker) or the folder a pane shows. */
async function fillFrom(f: HTMLFormElement, act: string) {
  const set = (n: string, v: string) => ((f.elements.namedItem(n) as HTMLInputElement).value = v);
  if (act === "pick-local") {
    const cur = (f.elements.namedItem("local") as HTMLInputElement).value;
    const dir = (await pickDir({
      directory: true,
      defaultPath: cur || local.cwd || undefined,
      title: "Folder to sync",
    })) as string | null;
    if (dir) set("local", dir);
  } else if (act === "from-left") {
    if (local.cwd) set("local", local.cwd);
  } else {
    const view = remote.profile() ? remote : remotes.find((v) => v.profile());
    if (!view) return toast("Open a remote folder on the right first", true);
    (f.elements.namedItem("account") as HTMLSelectElement).value = view.account;
    set("prefix", view.cwd);
    await fillBuckets(f, view.bucket);
  }
}

/** Opens the Sync folders window. */
export async function openSync() {
  editing = null;
  versionsOf = null;
  await refresh();
  render();
  dlg().showModal();
}

/** Pairs for ⌘K ("Sync now: …"). */
export const syncPairs = () => list;

export async function syncNow(id: string) {
  const p = list.find((x) => x.id === id);
  try {
    toast(`“${p?.name ?? "Sync"}”: ${await invoke<string>("sync_now", { id })}`);
  } catch (e) {
    fail(e);
  }
}

/** The topbar button (only while the experiment is on) and the backend's "sync" events. */
export function setupSync() {
  dlg();
  const show = () => {
    $("btn-sync").hidden = !exp("sync");
    // The left pane may have listed before settings (or the switch) arrived: add or drop ☁ rows.
    if (exp("sync"))
      refresh().then(() => {
        if (list.length) local.load(true);
      });
    else if (local.entries.some((e) => e.ghost)) local.load(true);
  };
  $("btn-sync").onclick = () => openSync();
  // Settings → Experimental → Sync folders → Open… (a button inside the row's label).
  document.addEventListener("click", (ev) => {
    if (!(ev.target as HTMLElement).closest("[data-open-sync]")) return;
    ev.preventDefault(); // don't flip the label's switch
    openSync();
  });
  window.addEventListener("experimental", () => {
    invoke("sync_restart").catch(fail);
    show();
  });
  window.addEventListener("settings-loaded", show);
  let before = 0;
  listen<string>("sync", async (ev) => {
    await refresh();
    // A finished run of the pair the left pane shows: files came, went or turned ☁.
    const p = list.find((x) => x.id === ev.payload);
    const here = norm(local.cwd);
    if (p && !p.running && (here === norm(p.local) || here.startsWith(`${norm(p.local)}/`))) local.load(true);
    const n = pendingCount();
    if (n > before) toast(`Sync: ${plural(n, "deletion")} wait for your OK (Sync folders)`);
    before = n;
  });
  show();
}

// ---------- Versions ----------

const fileOf = (rel: string) => rel.split("/").pop() || rel;
const WHY: Record<SyncVersion["why"], string> = {
  replaced: "Replaced by a newer copy",
  deleted: "Deleted",
  conflict: "Edited on both sides; the other edit won",
  "only here": "Server copy of something kept only here",
};

async function renderVersions(body: HTMLElement, v: { id: string; rel: string }) {
  const p = list.find((x) => x.id === v.id);
  body.innerHTML = `<div class="sy-vhead">
      <button type="button" data-act="back">${icon("arrowLeft")} Back</button>
      <b>Versions · ${esc(p?.name ?? "")}</b>${v.rel ? `<small>${esc(v.rel)}</small>` : ""}
    </div>
    <ul class="sy-vlist" id="sy-vlist"><li class="sy-empty">Loading…</li></ul>
    <p class="sy-note">Versions are kept for 30 days. On this computer they are compressed (at most 2 GB per pair); on the server they are moved into the pair's hidden <code>.noexplorer-versions</code> folder.</p>`;
  let all: SyncVersion[] = [];
  try {
    all = await invoke<SyncVersion[]>("sync_versions", { id: v.id });
  } catch (e) {
    return fail(e);
  }
  if (versionsOf !== v) return; // left meanwhile
  const mine = v.rel ? all.filter((x) => x.rel === v.rel || x.rel.startsWith(`${v.rel}/`)) : all;
  $("sy-vlist").innerHTML = mine.length
    ? mine
        .map((x) => {
          const dir = x.rel.includes("/") ? x.rel.slice(0, x.rel.lastIndexOf("/")) : "";
          return `<li class="sy-v">
            <div class="sy-v-name"><b>${esc(fileOf(x.rel))}</b>${dir ? `<small>${esc(dir)}</small>` : ""}</div>
            <small class="sy-v-meta">${esc(WHY[x.why] ?? x.why)} · ${esc(new Date(x.at).toLocaleString())} · ${fmtSize(x.size)} · ${x.place === "here" ? "on this computer" : "on the server"}</small>
            <button type="button" data-act="restore" data-id="${esc(v.id)}" data-v="${esc(x.id)}">Restore</button>
          </li>`;
        })
        .join("")
    : `<li class="sy-empty">No versions${v.rel ? " of this" : ""} yet. When a sync replaces or deletes something, the old copy shows up here.</li>`;
}

/** Opens the Versions list of a pair (or of one file or folder in it). */
export async function openVersions(id: string, rel = "") {
  editing = null;
  versionsOf = { id, rel };
  await refresh();
  render();
  const d = dlg();
  if (!d.open) d.showModal();
}

// ---------- Choose what syncs ----------

/** Where `rel` lives: the deepest setting on its path (sync.rs `mode_of`). */
export function modeOf(p: Pick<SyncPair, "modes">, rel: string): SyncMode {
  let best = "";
  let mode: SyncMode = "sync";
  for (const [k, m] of Object.entries(p.modes ?? {}))
    if ((rel === k || rel.startsWith(`${k}/`)) && k.length >= best.length) {
      best = k;
      mode = m;
    }
  return mode;
}

/** `rel` → `mode`, writing as little as needed (sync.rs `set_mode`). */
function setModeIn(p: SyncPair, rel: string, mode: SyncMode) {
  delete p.modes[rel];
  if (modeOf(p, rel) !== mode) p.modes[rel] = mode;
}

const tree = { rows: new Map<string, SyncTreeRow[]>(), open: new Set<string>(), loading: new Set<string>(), key: "" };
const MODES: [SyncMode, string][] = [
  ["sync", "Sync"],
  ["server", "Only on the server"],
  ["local", "Only on this computer"],
];

/** The pair as the form shows it (folders may have changed since it opened). */
function formPair(): SyncPair | null {
  const f = document.getElementById("sy-form") as HTMLFormElement | null;
  return f && editing ? readForm(f) : editing;
}

/** Starts the tree again from the top when the folders changed. */
function resetTree() {
  const p = formPair();
  if (!p) return;
  const key = `${p.local}|${p.account}|${p.bucket}|${p.prefix}`;
  if (key !== tree.key) {
    tree.key = key;
    tree.rows.clear();
    tree.open.clear();
  }
  if (p.local && p.account && !tree.rows.has("")) loadTree("");
  else drawTree();
}

async function loadTree(rel: string) {
  const p = formPair();
  if (!p) return;
  const key = tree.key;
  tree.loading.add(rel);
  drawTree();
  try {
    const rows = await invoke<SyncTreeRow[]>("sync_tree", { pair: p, rel });
    if (key === tree.key) tree.rows.set(rel, rows);
  } catch (e) {
    fail(e);
  }
  tree.loading.delete(rel);
  drawTree();
}

function toggleTree(rel: string) {
  if (tree.open.has(rel)) tree.open.delete(rel);
  else {
    tree.open.add(rel);
    if (!tree.rows.has(rel)) return void loadTree(rel);
  }
  drawTree();
}

function drawTree() {
  const box = document.getElementById("sy-tree");
  if (!box || !editing) return;
  const p = formPair();
  if (!p?.local || !p.account) {
    box.innerHTML = `<p class="sy-empty">Choose both folders first.</p>`;
    return;
  }
  const rowsOf = (rel: string, depth: number): string => {
    const rows = tree.rows.get(rel);
    if (!rows) return tree.loading.has(rel) ? `<div class="sy-t-msg" style="--d:${depth}">Loading…</div>` : "";
    if (!rows.length) return `<div class="sy-t-msg" style="--d:${depth}">Empty</div>`;
    return rows
      .map((r) => {
        const mode = modeOf(editing!, r.rel);
        const set = r.rel in (editing!.modes ?? {});
        const open = tree.open.has(r.rel);
        const where = !r.here ? "on the server" : !r.server ? "only here so far" : "";
        return `<div class="sy-t-row${set ? " set" : ""}${mode !== "sync" ? ` m-${mode}` : ""}" style="--d:${depth}">
          ${r.dir ? `<button type="button" class="sy-t-caret" data-act="tree-toggle" data-rel="${esc(r.rel)}" aria-label="${open ? "Close" : "Open"} ${esc(r.name)}">${icon(open ? "chevDown" : "chevRight")}</button>` : `<span class="sy-t-caret"></span>`}
          <span class="sy-t-name">${icon(r.dir ? "folder" : "doc")}<span>${esc(r.name)}</span>${where ? `<small>${where}</small>` : ""}</span>
          <select data-rel="${esc(r.rel)}" aria-label="Where ${esc(r.name)} lives">${MODES.map(([m, l]) => opt(m, l, m === mode)).join("")}</select>
        </div>${open ? rowsOf(r.rel, depth + 1) : ""}`;
      })
      .join("");
  };
  box.innerHTML = rowsOf("", 0) || `<div class="sy-t-msg">Loading…</div>`;
}

function onTreeChange(ev: Event) {
  const sel = (ev.target as HTMLElement).closest<HTMLSelectElement>("select[data-rel]");
  if (!sel || !editing) return;
  editing.modes ??= {};
  setModeIn(editing, sel.dataset.rel!, sel.value as SyncMode);
  drawTree();
}

// ---------- the left pane: right-click items and ☁ rows ----------

const norm = (s: string) => s.replace(/\\/g, "/").replace(/\/+$/, "");

/** The pair a local path is in (not its top folder), and the path inside it. */
export function pairOf(path: string): { p: SyncPairView; rel: string } | null {
  if (!exp("sync")) return null;
  const x = norm(path);
  for (const p of list) {
    const r = norm(p.local);
    if (x.startsWith(`${r}/`)) return { p, rel: x.slice(r.length + 1) };
  }
  return null;
}

type MenuItem = [action: string, label: string, iconName: string];

/** Right-click items for local items inside one sync pair. */
export function syncMenu(pane: Pane, sel: Item[]): MenuItem[] {
  if (pane.isRemote || !sel.length) return [];
  const where = sel.map((e) => pairOf(e.key));
  if (where.some((w) => !w) || new Set(where.map((w) => w!.p.id)).size > 1) return [];
  const modes = where.map((w) => modeOf(w!.p, w!.rel));
  const out: MenuItem[] = [];
  if (sel.length === 1 && sel[0].ghost && !sel[0].dir) out.push(["ghost-open", "Open a copy", "external"]);
  if (sel.length === 1 && sel[0].ghost) out.push(["ghost-show", "Show on the server", "cloud"]);
  if (modes.some((m) => m !== "server")) out.push(["sync-server", "Keep only on the server", "cloud"]);
  if (!sel.some((e) => e.ghost) && modes.some((m) => m !== "local"))
    out.push(["sync-local", "Keep only on this computer", "desktop"]);
  if (modes.some((m) => m !== "sync")) out.push(["sync-again", "Sync again", "refresh"]);
  if (sel.length === 1) out.push(["sync-versions", "Versions…", "archive"]);
  return out;
}

/** The right-click actions above (and ☁ rows' double-click). */
export async function syncAction(pane: Pane, act: string, sel: Item[]) {
  const where = sel.map((e) => pairOf(e.key)).filter((w) => !!w);
  const one = sel.length === 1 ? sel[0] : null;
  const what = one ? `“${one.name}”` : plural(sel.length, "item");
  try {
    if (act === "ghost-open" && one?.ghost) return openGhost(one);
    if (act === "ghost-show" && one?.ghost) {
      const k = one.ghost.remote_key.replace(/\/$/, "");
      return void (await openRemote(one.ghost.account, one.ghost.bucket, k.slice(0, k.lastIndexOf("/") + 1)));
    }
    if (act === "sync-versions" && where[0]) return void (await openVersions(where[0].p.id, where[0].rel));
    const mode: SyncMode | null =
      act === "sync-server" ? "server" : act === "sync-local" ? "local" : act === "sync-again" ? "sync" : null;
    if (!mode || !where.length) return;
    const ask =
      mode === "server"
        ? `Keep ${what} only on the server? After the next sync checks the server copy, the copy on this computer goes to the Trash. It stays in this list with ☁; double-click opens a copy.`
        : mode === "local"
          ? `Keep ${what} only on this computer? It won't be uploaded any more, and the copy on the server goes into Versions.`
          : null;
    if (ask && !confirm(ask)) return;
    for (const w of where) list = await invoke<SyncPairView[]>("sync_set_mode", { id: w.p.id, rel: w.rel, mode });
    toast(
      mode === "server"
        ? `${what}: only on the server after this sync`
        : mode === "local"
          ? `${what}: only on this computer`
          : `${what}: syncing again`,
    );
  } catch (e) {
    fail(e);
  }
  pane.load(true);
}

/** Double-click on a ☁ file: downloads a copy to a temporary folder and opens it. */
export function openGhost(e: Item) {
  const g = e.ghost;
  if (!g) return;
  if (g.dir) return void syncAction(local, "ghost-show", [e]);
  toast(`Opening a copy of “${g.name}” from the server…`);
  invoke("open_object", { account: g.account, bucket: g.bucket, key: g.remote_key }).catch(fail);
}
