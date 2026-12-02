// Sync folders (experimental "sync", sync.rs): two-way pairs of a local folder and a remote folder,
// run by the backend on folder changes, every N minutes and at daily times, also while the window
// is hidden. This module is the window to add, edit and run pairs, and to answer deletions that
// wait for the user (a file deleted on one side is only deleted on the other after an OK).

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open as pickDir } from "@tauri-apps/plugin-dialog";
import { icon } from "./icons";
import { local, remote, remotes } from "./panes";
import { hasContainers } from "./providers";
import { openRemote } from "./settings";
import { app, exp } from "./state";
import type { BucketInfo, SyncPair, SyncPairView } from "./types";
import { $, esc, fail, fmtSize, plural, toast } from "./util";

let list: SyncPairView[] = [];
/** The pair being edited (form shown), or null for the list. */
let editing: SyncPair | null = null;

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
  r.push(p.auto_delete ? "deletions follow" : "deletions ask");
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
  return d;
}

function render() {
  const body = $("sy-body");
  if (editing) return renderForm(body, editing);
  const items = list
    .map((p) => {
      const pend = p.pending.length
        ? `<div class="sy-pend">
            <b>${plural(p.pending.length, "file")} deleted on one side</b>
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
            <small>Files deleted on this computer go to the Trash.</small>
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
        <div class="sy-meta"><span>${icon("refresh")} ${esc(triggers(p))}<br />${esc(rules(p))}</span>${last}</div>
        ${pend}
        <div class="sy-btns">
          <button type="button" class="primary" data-act="now" data-id="${p.id}"${p.running ? " disabled" : ""}>Sync now</button>
          <button type="button" data-act="show" data-id="${p.id}">Show folders</button>
          <button type="button" data-act="edit" data-id="${p.id}">Edit</button>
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
    <p class="sy-note">Changed on one side → copied to the other. Changed on both → both kept (“name (conflict date)”). Deleted on one side → waits for your OK here. Replaced files on this computer go to the Trash; empty folders aren't synced.</p>`;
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
      <label class="set-row"><span>Deleted on one side<small>Over half the files at once always waits for you</small></span><select name="auto_delete">${opt("ask", "Ask me each time", !p.auto_delete)}${opt("auto", "Delete on the other side too", p.auto_delete)}</select></label>
      <label class="set-row"><span>Skip<small>Names or patterns, comma-separated; <code>build/*</code> = from the top</small></span><input name="skip" value="${esc(p.skip.join(", "))}" placeholder="*.tmp, node_modules" spellcheck="false" /></label>
      <small class="sy-hint">Changed on both sides → both kept (“name (conflict date)”). Replaced or deleted files on this computer go to the Trash.</small>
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
    fillBuckets(f, "");
  };
  fillBuckets(f, p.bucket);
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
    auto_delete: val("auto_delete") === "auto",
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
    if (act === "cancel") {
      editing = null;
      return render();
    }
    const form = document.getElementById("sy-form") as HTMLFormElement | null;
    if (form && (act === "pick-local" || act === "from-left" || act === "from-right")) return fillFrom(form, act);
    if (!p) return;
    if (act === "toggle")
      list = await invoke("sync_save", { pair: { ...p, enabled: (t as HTMLInputElement).checked } });
    else if (act === "now") toast(`“${p.name}”: ${await invoke<string>("sync_now", { id: p.id })}`);
    else if (act === "show") await Promise.all([local.go(p.local), openRemote(p.account, p.bucket, p.prefix)]);
    else if (act === "edit") editing = { ...p };
    else if (act === "remove") {
      if (!confirm(`Stop syncing “${p.name}”? No files are deleted.`)) return;
      list = await invoke("sync_remove", { id: p.id });
    } else if (act === "delete" || act === "keep") {
      const msg =
        act === "delete"
          ? `Delete ${plural(p.pending.length, "file")} on the other side too? Files on this computer go to the Trash; files on the server are deleted.`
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
    auto_delete: false,
    skip: [],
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
    if (exp("sync")) refresh();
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
  listen<string>("sync", async () => {
    await refresh();
    const n = pendingCount();
    if (n > before) toast(`Sync: ${plural(n, "deletion")} wait for your OK (Sync folders)`);
    before = n;
  });
  show();
}
