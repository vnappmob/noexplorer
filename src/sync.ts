// Sync folders (experimental "sync", sync.rs): two-way pairs of a local folder and a remote folder,
// run by the backend on folder changes, every N minutes and at daily times, also while the window
// is hidden. This module is the window to add, edit and run pairs, and to answer deletions that
// wait for the user (a file deleted on one side is only deleted on the other after an OK).

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { icon } from "./icons";
import { local, remote } from "./panes";
import { openRemote } from "./settings";
import { app, exp } from "./state";
import type { SyncPair, SyncPairView } from "./types";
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

function triggers(p: SyncPair) {
  const t = [];
  if (p.on_change) t.push("on changes here");
  if (p.every_min) t.push(`every ${p.every_min} min`);
  if (p.at.length) t.push(`daily at ${p.at.join(", ")}`);
  return t.length ? t.join(" · ") : "only with Sync now";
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
          <div class="sy-name"><b>${esc(p.name)}</b><small>${esc(baseName(p.local))} ⇄ ${esc(remotePath(p))}</small></div>
          <label class="sy-on" title="${p.enabled ? "On" : "Paused"}"><input type="checkbox" class="switch" data-act="toggle" data-id="${p.id}"${p.enabled ? " checked" : ""} /></label>
        </div>
        <div class="sy-meta"><span>${icon("refresh")} ${esc(triggers(p))}</span>${last}</div>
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
      : `<p class="sy-empty">No sync pairs yet. Open a folder on the left and a remote folder on the right, then add them as a pair.</p>`
  }
    <div class="sy-foot"><button type="button" data-act="new">${icon("plus")} Add the current folders as a pair…</button></div>
    <p class="sy-note">Changed on one side → copied to the other. Changed on both → both kept (“name (conflict date)”). Deleted on one side → waits for your OK here. Replaced files on this computer go to the Trash; empty folders aren't synced.</p>`;
}

function renderForm(body: HTMLElement, p: SyncPair) {
  body.innerHTML = `<form class="sy-form" id="sy-form">
    <label class="set-row"><span>Name</span><input name="name" value="${esc(p.name)}" required spellcheck="false" /></label>
    <div class="sy-where">
      <div><small>This computer</small><code>${esc(p.local)}</code></div>
      <span>⇄</span>
      <div><small>Remote</small><code>${esc(remotePath(p))}</code></div>
    </div>
    <label class="set-row"><span>When files change here<small>Runs a few seconds after the last change</small></span><input type="checkbox" class="switch" name="on_change"${p.on_change ? " checked" : ""} /></label>
    <label class="set-row"><span>Every … minutes<small>Picks up changes on the server. 0 = off</small></span><input type="number" name="every_min" min="0" max="1440" value="${p.every_min}" /></label>
    <label class="set-row"><span>Daily at<small>Times like 08:00, 20:30 (this computer's time)</small></span><input name="at" value="${esc(p.at.join(", "))}" placeholder="08:00, 20:30" spellcheck="false" /></label>
    <div class="sy-btns">
      <span class="spacer"></span>
      <button type="button" data-act="cancel">Cancel</button>
      <button type="submit" class="primary">Save${p.id ? "" : " and sync"}</button>
    </div>
  </form>`;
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
    if (act === "new") return newFromPanes();
    if (act === "cancel") {
      editing = null;
      return render();
    }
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
  const f = ev.target as HTMLFormElement;
  const val = (n: string) => (f.elements.namedItem(n) as HTMLInputElement).value.trim();
  const at = val("at")
    .split(/[,\s]+/)
    .filter(Boolean);
  const bad = at.find((t) => !/^([01]?\d|2[0-3]):[0-5]\d$/.test(t));
  if (bad) return toast(`“${bad}” isn't a time like 08:00`, true);
  const pair: SyncPair = {
    ...editing,
    name: val("name") || editing.name,
    on_change: (f.elements.namedItem("on_change") as HTMLInputElement).checked,
    every_min: Math.max(0, Math.min(1440, Number(val("every_min")) || 0)),
    at: at.map((t) => t.padStart(5, "0")),
  };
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

function newFromPanes() {
  if (!remote.profile() || !remote.bucket || !local.cwd)
    return toast("Open a local folder on the left and a remote folder on the right first", true);
  editing = {
    id: "",
    name: `${baseName(local.cwd)} ⇄ ${remote.profile()!.name}${remote.cwd ? `/${baseName(remote.cwd)}` : ""}`,
    local: local.cwd,
    account: remote.account,
    bucket: remote.bucket,
    prefix: remote.cwd,
    enabled: true,
    on_change: true,
    every_min: 15,
    at: [],
  };
  render();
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
