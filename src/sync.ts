// Sync folders (experimental "sync", sync.rs): pairs of a local folder and a remote folder, run by
// the backend on folder changes, every N minutes and at daily times, also while the window is
// hidden. This module is the window to add, edit and run pairs, "Choose what syncs" (a folder tree
// with Sync / Only on the server / Only on this computer), the Versions list with Restore, the
// left pane's right-click items for files in a pair, and the ☁ rows of files kept only on the
// server. Only a mass deletion waits for the user; everything else is decided and recoverable.
// Each pair has a detail view: Overview (is it 100% in sync? Verify), Problems (failed files,
// waiting deletions, differences the check found, with Fix), Activity (every run, file by file)
// and Versions.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open as pickDir } from "@tauri-apps/plugin-dialog";
import { icon } from "./icons";
import { openMenu, type MenuItem as PopItem } from "./popover";
import { local, remote, remotes } from "./panes";
import { hasContainers } from "./providers";
import { openRemote } from "./settings";
import { app, exp } from "./state";
import type { Pane } from "./pane";
import type {
  BucketInfo,
  Item,
  SyncCheck,
  SyncDiff,
  SyncMode,
  SyncPair,
  SyncPairView,
  SyncRun,
  SyncRunItem,
  SyncStatus,
  SyncTreeRow,
  SyncVersion,
} from "./types";
import { $, esc, fail, fmtSize, plural, toast } from "./util";

let list: SyncPairView[] = [];
/** The pair being edited (form shown), or null for the list. */
let editing: SyncPair | null = null;
type Tab = "overview" | "problems" | "activity" | "versions";
/** The pair whose detail view is shown, its tab, and (Versions) one file or folder in it. */
let detail: { id: string; tab: Tab; rel: string } | null = null;
/** Runs expanded in the Activity tab (by start time). */
const openRuns = new Set<number>();

const accountName = (id: string) => app.settings.profiles.find((p) => p.id === id)?.name ?? "Removed account";
const baseName = (p: string) =>
  p
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop() || p;
const remotePath = (p: SyncPair) => `${accountName(p.account)} · ${p.bucket}/${p.prefix}`;
const pendingCount = () => list.reduce((n, p) => n + p.pending.length, 0);
const issueCount = () => list.reduce((n, p) => n + p.issues, 0);

/** A pair's state in a few words, for its card and the detail header. */
function statusOf(p: SyncPairView): { kind: "ok" | "warn" | "err" | "busy" | "idle"; title: string; sub: string } {
  if (p.running) return { kind: "busy", title: "Syncing…", sub: "" };
  if (p.pending.length)
    return { kind: "err", title: `${plural(p.pending.length, "deletion")} wait for you`, sub: "See Problems" };
  if (p.issues)
    return { kind: "err", title: `${plural(p.issues, "file")} couldn't sync`, sub: "Retried automatically" };
  if (p.last && !p.last.ok) return { kind: "err", title: "Last run failed", sub: p.last.text };
  if (!p.last) return { kind: "idle", title: "Never synced", sub: "" };
  if (p.checked && p.check_problems)
    return { kind: "warn", title: `Last check found ${plural(p.check_problems, "difference")}`, sub: "See Problems" };
  const files = `${plural(p.files, "file")} in sync`;
  if (p.checked && p.checked >= (p.changed ?? 0))
    return { kind: "ok", title: "100% in sync", sub: `${files} · verified ${when(p.checked)}` };
  return {
    kind: "ok",
    title: "In sync",
    sub: p.checked ? `${files} · last verified ${when(p.checked)}` : `${files} · not verified yet`,
  };
}

const STATUS_ICON = { ok: "check", warn: "info", err: "alert", busy: "refresh", idle: "clock" } as const;
function statusChip(p: SyncPairView) {
  const s = statusOf(p);
  return `<span class="sy-st ${s.kind}" title="${esc(s.sub)}">${icon(STATUS_ICON[s.kind])}${esc(s.title)}</span>`;
}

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
  both: ["Both ways", "swap", "Changes go both ways"],
  up: ["Upload only", "arrowRight", "This computer → server; the server side is never changed"],
  down: ["Download only", "arrowLeft", "Server → this computer; this side is never changed"],
} as const;
const ARROW = { both: "⇄", up: "→", down: "←" };

/** This computer → server, as two end chips with the direction between them. */
function route(p: SyncPair, full = false) {
  const [label, ic] = DIRS[p.direction];
  return `<div class="sy-route">
    <span class="sy-end" title="${esc(p.local)}">${icon("laptop")}<span>${esc(full ? p.local : baseName(p.local))}</span></span>
    <span class="sy-dir" title="${label}">${icon(ic)}</span>
    <span class="sy-end" title="${esc(remotePath(p))}">${icon("cloud")}<span>${esc(remotePath(p))}</span></span>
  </div>`;
}

/** Server changes are watched on Nextcloud only (folder ETags, Client Push). */
function isNextcloud(p: SyncPair) {
  return app.settings.profiles.find((x) => x.id === p.account)?.kind === "nextcloud";
}

/** When a pair runs, as chips. */
function triggers(p: SyncPair) {
  const t: [string, string][] = [];
  if (p.on_change) t.push(["bolt", "On changes here"]);
  if (p.on_server && isNextcloud(p)) t.push(["cloud", "On changes on the server"]);
  if (p.every_min) t.push(["clock", `Every ${p.every_min} min`]);
  if (p.at.length) t.push(["calendar", `Daily ${p.at.join(", ")}`]);
  if (!t.length) t.push(["play", "Only with Sync now"]);
  const chosen = Object.keys(p.modes ?? {}).length;
  if (chosen) t.push(["sliders", `${plural(chosen, "folder/file")} with its own place`]);
  if (p.skip.length) t.push(["filter", `Skips ${p.skip.join(", ")}`]);
  return t.map(([i, l]) => `<span class="sy-chip">${icon(i)}${esc(l)}</span>`).join("");
}

function dlg() {
  let d = document.getElementById("sync") as HTMLDialogElement | null;
  if (d) return d;
  d = document.createElement("dialog");
  d.id = "sync";
  d.setAttribute("aria-label", "Sync folders");
  d.innerHTML = `<div class="sy">
    <header class="sy-head">
      <span class="sy-logo">${icon("syncFolder")}</span>
      <div class="sy-title"><b>Sync folders</b><small>Folders on this computer kept in step with a server</small></div>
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

const pendBlock = (p: SyncPairView) =>
  p.pending.length
    ? `<section class="sy-card-sec err">
        <h5>${icon("alert")} ${plural(p.pending.length, "file")} deleted on one side at once</h5>
        <p class="sy-hint">That many at once usually means a disk or folder went missing, so they wait for you. Deleted copies are kept in Versions for 30 days.</p>
        <ul class="sy-files">${p.pending
          .slice(0, 50)
          .map((x) =>
            fileRow(
              x.rel,
              `${x.side === "remote" ? "Deleted here, still on the server" : "Deleted on the server, still here"} · ${fmtSize(x.size)}`,
            ),
          )
          .join("")}${p.pending.length > 50 ? `<li class="sy-more">… and ${p.pending.length - 50} more</li>` : ""}</ul>
        <div class="sy-btns">
          <button type="button" class="danger" data-act="delete" data-id="${p.id}">${icon("trash")} Delete them on the other side too</button>
          <button type="button" data-act="keep" data-id="${p.id}">${icon("history")} Keep them (copy back)</button>
        </div>
      </section>`
    : "";

function render(): void | Promise<void> {
  const body = $("sy-body");
  if (editing) return renderForm(body, editing);
  if (detail) return renderDetail(body, detail);
  if (!list.length) {
    body.innerHTML = `<div class="sy-hello">
      <div class="sy-hello-art"><span>${icon("laptop")}</span><i>${icon("swap")}</i><span>${icon("cloud")}</span></div>
      <b>Keep a folder in sync with a server</b>
      <p>Pick a folder on this computer and one on a server. Changes on either side are copied to the other, on changes, on a timer or at set times.</p>
      <button type="button" class="primary" data-act="new">${icon("plus")} New sync pair</button>
    </div>
    ${note()}`;
    return;
  }
  const items = list
    .map((p) => {
      const s = statusOf(p);
      const last = p.running ? "Syncing now…" : p.last ? `${p.last.text} · ${when(p.last.at)}` : "Never synced";
      return `<li class="sy-pair${p.enabled ? "" : " off"}">
        <div class="sy-pair-top">
          <span class="sy-avatar ${s.kind}">${icon(STATUS_ICON[s.kind])}</span>
          <button type="button" class="sy-open" data-act="details" data-id="${p.id}" title="Details">
            <b>${esc(p.name)}</b>${route(p)}
          </button>
          <label class="sy-on" title="${p.enabled ? "On" : "Paused"}"><input type="checkbox" class="switch" data-act="toggle" data-id="${p.id}" aria-label="Sync ${esc(p.name)}"${p.enabled ? " checked" : ""} /></label>
        </div>
        <div class="sy-pair-state">
          ${statusChip(p)}
          <small class="${p.last && !p.last.ok ? "sy-err" : ""}">${icon("history")}${esc(last)}</small>
        </div>
        <div class="sy-pair-foot">
          <div class="sy-chips">${triggers(p)}</div>
          <span class="spacer"></span>
          <button type="button" class="ib" data-act="show" data-id="${p.id}" title="Show both folders" aria-label="Show both folders">${icon("folder")}</button>
          <button type="button" class="ib" data-act="edit" data-id="${p.id}" title="Edit" aria-label="Edit">${icon("pencil")}</button>
          <button type="button" class="ib" data-act="remove" data-id="${p.id}" title="Remove pair" aria-label="Remove pair">${icon("trash")}</button>
          <button type="button" class="primary sy-sm" data-act="now" data-id="${p.id}"${p.running ? " disabled" : ""}>${icon("refresh")}Sync now</button>
        </div>
      </li>`;
    })
    .join("");
  body.innerHTML = `<div class="sy-listhead">
      <b>${plural(list.length, "pair")}</b>
      <span class="spacer"></span>
      <button type="button" class="primary sy-sm" data-act="new">${icon("plus")}New sync pair</button>
    </div>
    <ul class="sy-list">${items}</ul>
    ${note()}`;
}

const note = () =>
  `<p class="sy-note">${icon("info")}<span>Changed on one side → copied to the other. Changed on both → the newer edit wins. Deleted on one side → deleted on the other. Whatever is replaced or deleted is kept in Versions for 30 days (compressed). Empty folders aren't synced.</span></p>`;

const opt = (v: string, label: string, on: boolean) =>
  `<option value="${esc(v)}"${on ? " selected" : ""}>${esc(label)}</option>`;

/** The form's step: 1 = the two folders (and that the server answers), 2 = how they compare and
 *  what syncs, 3 = the rules. Connection first, then the differences, then the rules. */
let step: 1 | 2 | 3 = 1;
const STEPS = [
  ["folder", "Folders"],
  ["compare", "Compare"],
  ["sliders", "Rules"],
] as const;

function renderForm(body: HTMLElement, p: SyncPair) {
  const accounts = app.settings.profiles.map((x) => opt(x.id, x.name, x.id === p.account)).join("");
  const sec = (ic: string, title: string, inner: string, sub = "") =>
    `<section class="sy-card-sec"><h5>${icon(ic)} ${title}${sub ? `<small>${sub}</small>` : ""}</h5>${inner}</section>`;
  const row = (ic: string, title: string, sub: string, control: string) =>
    `<label class="sy-row"><span class="sy-row-ic">${icon(ic)}</span><span class="sy-row-t">${title}<small>${sub}</small></span>${control}</label>`;
  body.innerHTML = `<form class="sy-form" id="sy-form">
    <div class="sy-formhead">
      <button type="button" class="ib" data-act="cancel" aria-label="Back">${icon("arrowLeft")}</button>
      <input name="name" class="sy-namein" value="${esc(p.name)}" placeholder="Name this pair (e.g. Photos)" spellcheck="false" aria-label="Name" />
    </div>
    <nav class="sy-tabs sy-steps" aria-label="Steps">${STEPS.map(
      ([ic, l], i) =>
        `<button type="button" class="sy-tab" data-act="step" data-step="${i + 1}"><span class="sy-stepn">${i + 1}</span>${icon(ic)}${l}</button>`,
    ).join("")}</nav>

    <div class="sy-step" data-step="1">
    ${sec(
      "laptop",
      "This computer",
      `<div class="sy-endbox">
        <input name="local" value="${esc(p.local)}" placeholder="Choose a folder…" readonly />
        <div class="sy-btns">
          <button type="button" data-act="pick-local">${icon("folder")}Choose…</button>
          <button type="button" data-act="from-left" title="The folder the left pane shows">${icon("arrowLeft")}Left pane</button>
        </div>
      </div>`,
    )}
    ${sec(
      "cloud",
      "Server",
      `<div class="sy-endbox">
        <div class="sy-line">
          <select name="account" aria-label="Account">${accounts || opt("", "No accounts yet", true)}</select>
          <select name="bucket" aria-label="Bucket"><option>${esc(p.bucket)}</option></select>
        </div>
        <div class="sy-line">
          <input name="prefix" value="${esc(p.prefix)}" placeholder="Folder (empty = the top)" spellcheck="false" aria-label="Folder on the server" />
          <button type="button" data-act="from-right" title="The folder the focused remote view shows">${icon("arrowRight")}Right pane</button>
        </div>
        <div class="sy-rb" id="sy-rb"></div>
      </div>`,
      "Pick the folder below, or type its path",
    )}
    </div>

    <div class="sy-step" data-step="2">
      <div id="sy-scan"></div>
      ${sec(
        "tree",
        "Choose what syncs",
        `<div class="sy-treebar">
          <div class="sy-legend-modes">${MODES.map(([, l, ic, d]) => `<span title="${d}">${icon(ic)}${l}</span>`).join("")}</div>
          <span class="spacer"></span>
          <label class="sy-onlydiff"><input type="checkbox" id="sy-onlydiff"${tree.onlyDiff ? " checked" : ""} /> Only differences</label>
        </div>
        <div class="sy-tree" id="sy-tree"></div>
        ${row("filter", "Skip", "Names or patterns, comma-separated; <code>build/*</code> = from the top", `<input name="skip" value="${esc(p.skip.join(", "))}" placeholder="*.tmp, node_modules" spellcheck="false" />`)}
        <p class="sy-hint">A folder's choice applies to everything inside it. <b>Only on the server</b>: the copy here goes to the Trash once the server copy is checked; it still shows in the left pane with ☁. <b>Only on this computer</b>: never uploaded; a copy already on the server goes into Versions.</p>`,
      )}
    </div>

    <div class="sy-step" data-step="3">
    ${sec(
      "sliders",
      "Direction",
      `<div class="sy-seg sy-dirs" role="radiogroup" aria-label="Direction">${(["both", "up", "down"] as const)
        .map(
          (d) =>
            `<label title="${DIRS[d][2]}"><input type="radio" name="direction" value="${d}"${p.direction === d ? " checked" : ""} />${icon(DIRS[d][1])}<span>${DIRS[d][0]}</span></label>`,
        )
        .join("")}</div>
      <div id="sy-first"></div>`,
      "Edited on both sides → the newer edit wins; replaced or deleted files go to Versions for 30 days",
    )}
    ${sec(
      "clock",
      "When",
      `${row("bolt", "When files change here", "A few seconds after the last change", `<input type="checkbox" class="switch" name="on_change"${p.on_change ? " checked" : ""} />`)}
      ${row("cloud", "When files change on the server", "Nextcloud: at once with Client Push, else checked every 30 s", `<input type="checkbox" class="switch" name="on_server"${p.on_server ? " checked" : ""} />`)}
      ${row("clock", "Every … minutes", "Picks up changes on the server · 0 = off", `<input type="number" name="every_min" min="0" max="1440" value="${p.every_min}" />`)}
      ${row("calendar", "Daily at", "Times like 08:00, 20:30 (this computer's time)", `<input name="at" value="${esc(p.at.join(", "))}" placeholder="08:00, 20:30" spellcheck="false" />`)}`,
      "Also when NoExplorer starts, and any time with Sync now",
    )}
    </div>

    <div class="sy-btns sy-formfoot">
      <button type="button" data-act="prev" id="sy-prev">${icon("arrowLeft")}Back</button>
      <span class="spacer"></span>
      <button type="button" data-act="cancel">Cancel</button>
      <button type="button" class="primary" data-act="next" id="sy-next">Next${icon("arrowRight")}</button>
      <button type="submit" class="primary" id="sy-save">${icon("check")}Save${p.id ? "" : " and sync"}</button>
    </div>
  </form>`;
  const f = body.querySelector<HTMLFormElement>("#sy-form")!;
  const acct = f.elements.namedItem("account") as HTMLSelectElement;
  acct.onchange = () => {
    editing = { ...readForm(f), bucket: "", prefix: "" };
    (f.elements.namedItem("prefix") as HTMLInputElement).value = "";
    fillBuckets(f, "").then(foldersChanged);
  };
  (f.elements.namedItem("bucket") as HTMLSelectElement).onchange = () => {
    (f.elements.namedItem("prefix") as HTMLInputElement).value = "";
    foldersChanged();
  };
  fillBuckets(f, p.bucket).then(foldersChanged);
  (f.elements.namedItem("prefix") as HTMLInputElement).onchange = () => foldersChanged();
  (f.elements.namedItem("skip") as HTMLInputElement).onchange = () => step === 2 && ensureScan();
  ($("sy-onlydiff") as HTMLInputElement).onchange = (e) => {
    tree.onlyDiff = (e.target as HTMLInputElement).checked;
    drawTree();
  };
  // The arrow between the two folders follows the direction; so does what the first sync does.
  f.querySelectorAll<HTMLInputElement>('input[name="direction"]').forEach((r) => (r.onchange = () => drawFirst()));
  showStep();
}

/** Shows the current step and the buttons that fit it. */
function showStep() {
  const f = document.getElementById("sy-form") as HTMLFormElement | null;
  if (!f || !editing) return;
  f.querySelectorAll<HTMLElement>(".sy-step").forEach((el) => (el.hidden = Number(el.dataset.step) !== step));
  f.querySelectorAll<HTMLElement>(".sy-steps .sy-tab").forEach((el) => {
    const n = Number(el.dataset.step);
    el.classList.toggle("on", n === step);
    el.classList.toggle("done", n < step);
  });
  $("sy-prev").hidden = step === 1;
  $("sy-next").hidden = step === 3;
  // A saved pair can be saved from any step; a new one after its rules.
  $("sy-save").hidden = !editing.id && step !== 3;
  if (step === 2) ensureScan();
  if (step === 3) drawFirst();
}

/** Goes to step `n`; leaving step 1 needs both folders. */
function goStep(n: number) {
  const p = formPair();
  if (!p) return;
  if (n > 1 && !p.local) return toast("Choose a folder on this computer", true);
  if (n > 1 && !p.account) return toast("Choose an account (add one in Settings → Accounts)", true);
  if (n > 2 && !scan.diff && !editing?.id)
    return toast(scan.error ? "Fix the folders first" : "Wait for the comparison", true);
  step = Math.max(1, Math.min(3, n)) as 1 | 2 | 3;
  showStep();
  document.querySelector(".sy-form")?.scrollIntoView({ block: "start" });
}

/** The server folder browser on step 1: its sub-folders, to click through. Listing it is also
 *  the connection test: an error shows here, before anything is compared. */
const rb = { key: "", rows: [] as Item[], error: "", busy: false };

async function loadBrowser() {
  const box = document.getElementById("sy-rb");
  const p = formPair();
  if (!box || !p) return;
  if (!p.account) return void (box.innerHTML = "");
  const key = `${p.account}|${p.bucket}|${p.prefix}`;
  if (key !== rb.key) {
    rb.key = key;
    rb.busy = true;
    rb.error = "";
    drawBrowser();
    try {
      const rows = await invoke<Item[]>("list", { account: p.account, bucket: p.bucket, prefix: p.prefix });
      if (key !== rb.key) return;
      rb.rows = rows.filter((e) => e.dir);
    } catch (e) {
      if (key !== rb.key) return;
      rb.rows = [];
      // A folder that isn't there yet is fine: the first sync makes it.
      rb.error = /404|not found|NoSuchKey/i.test(String(e)) ? "new" : String(e);
    }
    rb.busy = false;
  }
  drawBrowser();
}

function drawBrowser() {
  const box = document.getElementById("sy-rb");
  const p = formPair();
  if (!box || !p) return;
  const parts = p.prefix.split("/").filter(Boolean);
  const crumbs = [`<button type="button" class="link" data-act="rb-go" data-key="">${icon("home")}Top</button>`]
    .concat(
      parts.map(
        (n, i) =>
          `<button type="button" class="link" data-act="rb-go" data-key="${esc(`${parts.slice(0, i + 1).join("/")}/`)}">${esc(n)}</button>`,
      ),
    )
    .join(`<span class="sy-rb-sep">/</span>`);
  const list = rb.busy
    ? `<div class="sy-t-msg">Connecting…</div>`
    : rb.error === "new"
      ? `<div class="sy-t-msg">${icon("plus")} This folder isn't on the server yet: the first sync makes it.</div>`
      : rb.error
        ? `<div class="sy-t-msg sy-err">${icon("alert")} ${esc(rb.error)}</div>`
        : rb.rows.length
          ? rb.rows
              .map(
                (e) =>
                  `<button type="button" class="sy-rb-row" data-act="rb-go" data-key="${esc(e.key)}">${icon("folder")}<span>${esc(e.name.replace(/\/$/, ""))}</span>${icon("chevRight")}</button>`,
              )
              .join("")
          : `<div class="sy-t-msg">${icon("check")} Connected · no folders inside</div>`;
  box.innerHTML = `<div class="sy-rb-crumbs">${crumbs}</div><div class="sy-rb-list">${list}</div>`;
}

/** The server folder browser: open `key` (also sets the pair's server folder). */
function browseTo(key: string) {
  const f = document.getElementById("sy-form") as HTMLFormElement | null;
  if (!f) return;
  (f.elements.namedItem("prefix") as HTMLInputElement).value = key;
  foldersChanged();
}

/** Any folder changed: the browser follows, the comparison is out of date. */
function foldersChanged() {
  loadBrowser();
  resetTree();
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
    on_server: (f.elements.namedItem("on_server") as HTMLInputElement).checked,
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
  const bad = issueCount();
  const b = $("btn-sync");
  b.classList.toggle("badge", n + bad > 0);
  b.title = n
    ? `Sync folders: ${plural(n, "deletion")} wait for you`
    : bad
      ? `Sync folders: ${plural(bad, "file")} couldn't sync`
      : "Sync folders";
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
    if (act === "back") {
      detail = null;
      return render();
    }
    if (act === "tab" && detail) {
      detail = { ...detail, tab: t.dataset.tab as Tab, rel: "" };
      return render();
    }
    if (act === "run") {
      const at = Number(t.dataset.at);
      if (!openRuns.delete(at)) openRuns.add(at);
      return render();
    }
    if (act === "tree-toggle") return toggleTree(t.dataset.rel ?? "");
    if (act === "step") return goStep(Number(t.dataset.step));
    if (act === "next") return goStep(step + 1);
    if (act === "prev") return goStep(step - 1);
    if (act === "rescan") return void ensureScan(true);
    if (act === "rb-go") return browseTo(t.dataset.key ?? "");
    if (act === "tree-mode") return setTreeMode(t.dataset.rel ?? "", t.dataset.mode as SyncMode);
    const form = document.getElementById("sy-form") as HTMLFormElement | null;
    if (form && (act === "pick-local" || act === "from-left" || act === "from-right")) return fillFrom(form, act);
    if (!p) return;
    if (act === "toggle")
      list = await invoke("sync_save", { pair: { ...p, enabled: (t as HTMLInputElement).checked } });
    else if (act === "now") toast(`“${p.name}”: ${await invoke<string>("sync_now", { id: p.id })}`);
    else if (act === "show") await Promise.all([local.go(p.local), openRemote(p.account, p.bucket, p.prefix)]);
    else if (act === "edit") {
      editing = { ...p, modes: { ...(p.modes ?? {}) } };
      step = 1;
      rb.key = "";
    } else if (act === "details") detail = { id: p.id, tab: "overview", rel: "" };
    else if (act === "all-versions") detail = { id: p.id, tab: "versions", rel: "" };
    else if (act === "verify") {
      const run = invoke<SyncCheck>("sync_verify", { id: p.id });
      await refresh(); // shows "Checking…"
      const c = await run;
      const bad = c.problems.length + c.more;
      toast(
        bad
          ? `“${p.name}”: ${plural(bad, "file")} not in sync (see Problems)`
          : `“${p.name}”: 100% in sync, ${plural(c.in_sync, "file")} checked`,
        bad > 0,
      );
      if (detail?.id === p.id) detail = { ...detail, tab: bad ? "problems" : "overview" };
    } else if (act === "repair" || act === "repair-all") {
      const rels =
        act === "repair"
          ? [t.dataset.rel ?? ""]
          : (status?.check?.problems ?? []).filter((x) => x.kind === "differs").map((x) => x.rel);
      if (
        !confirm(
          `Compare ${rels.length === 1 ? `“${fileOf(rels[0])}”` : plural(rels.length, "file")} again and sync? Identical content stays; otherwise the newer copy wins and the other is kept in Versions.`,
        )
      )
        return;
      await invoke("sync_repair", { id: p.id, rels });
      toast("Syncing those files again…");
    } else if (act === "reveal") {
      const rel = t.dataset.rel ?? "";
      const dir = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
      dlg().close();
      await local.go(dir ? `${p.local.replace(/[\\/]+$/, "")}/${dir}` : p.local);
    } else if (act === "restore") {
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
function newPair(draw = true) {
  step = 1;
  rb.key = "";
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
    on_server: true,
    every_min: 15,
    at: [],
    direction: "both",
    skip: [],
    modes: {},
  };
  if (draw) render();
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
  detail = null;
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

/** The sync button's right-click menu: every pair with its state; choosing one syncs it now. */
function quickMenu(): PopItem[] {
  const pairs: PopItem[] = list.map((p) => {
    const s = statusOf(p);
    const last = p.running ? "Syncing now…" : p.last ? `${s.title} · ${when(p.last.at)}` : s.title;
    return {
      label: p.name,
      sub: p.enabled ? last : `Paused · ${last}`,
      icon: STATUS_ICON[s.kind],
      run: () => (p.pending.length ? openSync() : p.running ? undefined : syncNow(p.id)),
    };
  });
  return [
    ...(pairs.length ? [{ header: "Sync now" } as PopItem, ...pairs, { sep: true } as PopItem] : []),
    { label: pairs.length ? "Open Sync Folders…" : "New sync pair…", icon: "syncFolder", run: () => openSync() },
  ];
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
  // Right-click: the pairs at a glance, each one a click away from syncing.
  $("btn-sync").addEventListener("contextmenu", async (ev) => {
    ev.preventDefault();
    await refresh();
    openMenu($("btn-sync"), quickMenu(), { width: 300 });
  });
  // Tray menu → Open Sync Folders… (or a pair whose deletions wait for an answer).
  listen("tray-open-sync", () => openSync());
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
  // When each pair's runs last changed something, to reload the remote views only then.
  const changedAt = new Map<string, number | null>();
  listen<string>("sync", async (ev) => {
    await refresh();
    // A finished run of the pair the left pane shows: files came, went or turned ☁.
    const p = list.find((x) => x.id === ev.payload);
    const here = norm(local.cwd);
    if (p && !p.running && (here === norm(p.local) || here.startsWith(`${norm(p.local)}/`))) local.load(true);
    // Remote views inside the pair's folder (or above it) show what the run uploaded, moved or
    // removed. The job's own refresh only covers views at or above the pair's folder, and quiet
    // runs have no job at all.
    if (p && !p.running) {
      // The first event of a pair since launch reloads once (its earlier runs aren't known here).
      const moved = p.changed !== (changedAt.get(p.id) ?? null);
      changedAt.set(p.id, p.changed);
      if (moved)
        for (const v of remotes)
          if (
            v.account === p.account &&
            v.bucket === p.bucket &&
            (v.cwd.startsWith(p.prefix) || p.prefix.startsWith(v.cwd))
          )
            v.load(true);
    }
    const n = pendingCount();
    if (n > before) toast(`Sync: ${plural(n, "deletion")} wait for your OK (Sync folders)`);
    before = n;
  });
  show();
}

// ---------- Detail view ----------

/** The status shown in the detail view (fetched on each render of it). */
let status: SyncStatus | null = null;

/** Icon, label and tone of each thing a run did to a file. */
const ITEM: Record<SyncRunItem["what"], [string, string, string]> = {
  uploaded: ["arrowUp", "Uploaded", "acc"],
  downloaded: ["arrowDown", "Downloaded", "acc"],
  "kept-here": ["swap", "Edited on both sides: this computer's newer copy kept", "warn"],
  "kept-server": ["swap", "Edited on both sides: the server's newer copy kept", "warn"],
  moved: ["arrowRight", "Moved", "acc"],
  "deleted-server": ["trash", "Deleted on the server (deleted here)", ""],
  "deleted-here": ["trash", "Deleted here (deleted on the server)", ""],
  "removed-server": ["trash", "Removed from the server (kept only here)", ""],
  freed: ["cloud", "Now only on the server", ""],
  same: ["check", "Already identical, nothing copied", "ok"],
  waits: ["clock", "Waits: still being written", "warn"],
  held: ["alert", "Deletion waits for you", "err"],
  failed: ["alert", "Failed", "err"],
};
const KIND: Record<string, [string, string]> = {
  differs: ["Content differs", "err"],
  failed: ["Failed", "err"],
  held: ["Waits for you", "warn"],
  pending: ["Not synced yet", "warn"],
  busy: ["Being written", "warn"],
};

const secs = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`);
const dirOf = (rel: string) => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");

/** One file in a list: icon, name, its folder, a line about it and buttons on the right. */
function fileRow(
  rel: string,
  why: string,
  o: { ic?: string; tone?: string; actions?: string; whyHtml?: boolean } = {},
) {
  return `<li class="sy-file${o.tone ? ` t-${o.tone}` : ""}">
    <span class="sy-file-ic">${icon(o.ic ?? "doc")}</span>
    <span class="sy-file-t" title="${esc(rel)}"><b>${esc(fileOf(rel))}</b>${dirOf(rel) ? `<small>${esc(dirOf(rel))}</small>` : ""}</span>
    ${o.actions ? `<span class="sy-file-act">${o.actions}</span>` : ""}
    <small class="sy-file-why">${o.whyHtml ? why : esc(why)}</small>
  </li>`;
}

async function renderDetail(body: HTMLElement, d: { id: string; tab: Tab; rel: string }): Promise<void> {
  const p = list.find((x) => x.id === d.id);
  if (!p) {
    detail = null;
    return render();
  }
  try {
    status = await invoke<SyncStatus>("sync_status", { id: p.id });
  } catch (e) {
    return fail(e);
  }
  if (detail !== d) return; // left (or re-rendered) meanwhile
  const st = statusOf(p);
  const problems = p.pending.length + status.issues.length + (status.check?.problems.length ?? 0);
  const tab = (t: Tab, ic: string, label: string, n = 0, bad = false) =>
    `<button type="button" role="tab" class="sy-tab${d.tab === t ? " on" : ""}" aria-selected="${d.tab === t}" data-act="tab" data-tab="${t}" data-id="${p.id}">${icon(ic)}${label}${n ? `<span class="sy-n${bad ? " bad" : ""}">${n.toLocaleString()}</span>` : ""}</button>`;
  const busy = p.running ? " disabled" : "";
  body.innerHTML = `<div class="sy-dhead">
      <button type="button" class="ib" data-act="back" title="All pairs" aria-label="All pairs">${icon("arrowLeft")}</button>
      <div class="sy-dtitle"><b>${esc(p.name)}</b>${route(p, true)}</div>
      <button type="button" class="ib" data-act="show" data-id="${p.id}" title="Show both folders" aria-label="Show both folders">${icon("folder")}</button>
      <button type="button" class="ib" data-act="edit" data-id="${p.id}" title="Edit" aria-label="Edit">${icon("pencil")}</button>
    </div>
    <div class="sy-hero ${st.kind}">
      <span class="sy-hero-ic">${icon(STATUS_ICON[st.kind])}</span>
      <div class="sy-hero-t"><b>${esc(st.title)}</b><small>${esc(st.sub)}</small></div>
      <div class="sy-btns">
        <button type="button" data-act="verify" data-id="${p.id}"${busy} title="Compare every file on both sides without changing anything">${icon("shield")}Verify</button>
        <button type="button" class="primary" data-act="now" data-id="${p.id}"${busy}>${icon("refresh")}Sync now</button>
      </div>
    </div>
    <div class="sy-tabs" role="tablist">${tab("overview", "gauge", "Overview")}${tab("problems", "alert", "Problems", problems, true)}${tab("activity", "history", "Activity")}${tab("versions", "archive", "Versions", p.versions)}</div>
    <div class="sy-tabbody" id="sy-tab"></div>`;
  const el = $("sy-tab");
  if (d.tab === "overview") el.innerHTML = overview(p, status);
  else if (d.tab === "problems") el.innerHTML = problemsTab(p, status);
  else if (d.tab === "activity") el.innerHTML = activity(p, status.runs);
  else await renderVersions(el, { id: p.id, rel: d.rel });
}

function overview(p: SyncPairView, s: SyncStatus) {
  const c = s.check;
  const stat = (ic: string, n: number | string, label: string, cls = "") =>
    `<div class="sy-stat ${cls}"><span class="sy-stat-ic">${icon(ic)}</span><b>${typeof n === "number" ? n.toLocaleString() : esc(n)}</b><small>${label}</small></div>`;
  const stats = [
    stat("check", s.files, "in sync", "ok"),
    stat("cloud", p.cloud, "only on the server"),
    stat("laptop", c ? c.only_here : "–", "only on this computer"),
    stat("alert", s.issues.length, "failed", s.issues.length ? "err" : ""),
    stat("trash", p.pending.length, "deletions waiting", p.pending.length ? "err" : ""),
    stat("archive", p.versions, "versions kept"),
  ].join("");
  const bad = c ? c.problems.length + c.more : 0;
  const check = c
    ? `<section class="sy-card-sec">
        <h5>${icon("shield")} Last check<small>${esc(when(c.at))} · took ${secs(c.ms)}</small></h5>
        <div class="sy-bar" title="${c.by_hash} by checksum, ${c.by_stamp} by size and time, ${bad} not in sync">
          <i class="h" style="flex:${c.by_hash}"></i><i class="t" style="flex:${c.by_stamp}"></i><i class="x" style="flex:${bad}"></i>
        </div>
        <ul class="sy-legend">
          <li><i class="h"></i><b>${c.by_hash.toLocaleString()}</b> confirmed by checksum <small>the file here was read and matches the server's hash</small></li>
          <li><i class="t"></i><b>${c.by_stamp.toLocaleString()}</b> by size and time <small>the server gives no hash for these; size and time match the last transfer</small></li>
          <li><i class="x"></i><b>${bad.toLocaleString()}</b> not in sync${bad ? ` <button type="button" class="link" data-act="tab" data-tab="problems" data-id="${p.id}">See Problems</button>` : ""}</li>
        </ul>
        ${
          c.only_server || c.only_here || c.one_way
            ? `<p class="sy-hint">${[
                c.only_server && `${plural(c.only_server, "file")} kept only on the server`,
                c.only_here && `${plural(c.only_here, "file")} kept only here`,
                c.one_way && `${plural(c.one_way, "file")} left alone by the one-way rule`,
              ]
                .filter(Boolean)
                .join(" · ")}</p>`
            : ""
        }
      </section>`
    : `<section class="sy-card-sec"><h5>${icon("shield")} Not verified yet</h5><p class="sy-hint">Verify compares every file on both sides without changing anything. Where the server gives a checksum, the file here is read and checked against it.</p></section>`;
  const last = s.runs[0];
  return `<div class="sy-stats">${stats}</div>
    ${check}
    <section class="sy-card-sec">
      <h5>${icon("history")} Last run${last ? `<small>${esc(when(last.quiet ? last.quiet_at : last.at))}</small>` : ""}</h5>
      <p class="sy-hint">${last ? `${esc(last.text)} · ${last.full ? "whole folder compared" : "changes here only"}` : "Never run"}</p>
      <div class="sy-chips">${triggers(p)}</div>
    </section>`;
}

function problemsTab(p: SyncPairView, s: SyncStatus) {
  const busy = p.running ? " disabled" : "";
  const parts: string[] = [];
  if (p.pending.length) parts.push(pendBlock(p));
  if (s.issues.length)
    parts.push(`<section class="sy-card-sec err">
      <h5>${icon("alert")} ${plural(s.issues.length, "file")} couldn't sync<small>retried after 1, 4 and 16 minutes, and by every run</small></h5>
      <ul class="sy-files">${s.issues
        .map((i) =>
          fileRow(
            i.rel,
            `Couldn't ${i.what}: ${i.error} · ${i.tries > 1 ? `${i.tries} tries since ${when(i.since)}` : `failed ${when(i.at)}`}`,
            {
              ic: "alert",
              tone: "err",
              actions: `<button type="button" class="ib" data-act="reveal" data-id="${p.id}" data-rel="${esc(i.rel)}" title="Show in its folder" aria-label="Show in its folder">${icon("folder")}</button>`,
            },
          ),
        )
        .join("")}</ul>
      <div class="sy-btns"><button type="button" class="primary" data-act="now" data-id="${p.id}"${busy}>${icon("refresh")}Try again now</button></div>
    </section>`);
  const c = s.check;
  if (c?.problems.length) {
    const differs = c.problems.filter((x) => x.kind === "differs").length;
    const stale = (p.changed ?? 0) > c.at;
    parts.push(`<section class="sy-card-sec warn">
      <h5>${icon("shield")} Found by the check<small>${esc(when(c.at))}</small></h5>
      ${stale ? `<p class="sy-hint sy-stale">${icon("info")}Files were synced since this check, so some of these may be done already. <button type="button" class="link" data-act="verify" data-id="${p.id}"${busy}>Check again</button></p>` : ""}
      <ul class="sy-files">${c.problems
        .map((x) => {
          const [label, tone] = KIND[x.kind] ?? [x.kind, ""];
          return fileRow(x.rel, `<b>${esc(label)}</b> · ${esc(x.detail)}`, {
            ic: tone === "err" ? "alert" : "clock",
            tone,
            whyHtml: true,
            actions:
              x.kind === "differs"
                ? `<button type="button" class="sy-sm" data-act="repair" data-id="${p.id}" data-rel="${esc(x.rel)}">Fix</button>`
                : "",
          });
        })
        .join("")}${c.more ? `<li class="sy-more">… and ${c.more} more</li>` : ""}</ul>
      <div class="sy-btns">
        ${differs > 1 ? `<button type="button" class="primary" data-act="repair-all" data-id="${p.id}">${icon("check")}Fix all ${differs}</button>` : ""}
        <button type="button" data-act="now" data-id="${p.id}"${busy}>${icon("refresh")}Sync now</button>
        <button type="button" data-act="verify" data-id="${p.id}"${busy}>${icon("shield")}Check again</button>
      </div>
      <p class="sy-hint">“Not synced yet” goes with the next run. “Content differs” means a copy changed without its size or time changing (a disk or server problem): Fix compares the two again and keeps the newer, the other goes into Versions.</p>
    </section>`);
  }
  return parts.length
    ? parts.join("")
    : `<div class="sy-allgood"><span>${icon("check")}</span><b>Nothing needs your attention</b><small>${s.check ? "Every file the last check saw is in sync." : "Verify checks every file."}</small></div>`;
}

function activity(p: SyncPairView, runs: SyncRun[]) {
  if (!runs.length) return `<div class="sy-allgood idle"><span>${icon("history")}</span><b>No runs yet</b></div>`;
  return `<ol class="sy-timeline">${runs
    .map((r) => {
      const open = openRuns.has(r.at);
      const n = r.items.length + r.more;
      const moved = r.items.some((i) => i.what !== "same");
      const items = open
        ? `<ul class="sy-files">${r.items
            .map((i) => {
              const [ic, label, tone] = ITEM[i.what] ?? ["doc", i.what, ""];
              const detail = i.what === "moved" ? `from ${i.detail}` : (i.detail ?? "");
              return fileRow(i.rel, `${label}${detail ? `: ${detail}` : ""}`, { ic, tone });
            })
            .join("")}${r.more ? `<li class="sy-more">… and ${r.more} more</li>` : ""}</ul>`
        : "";
      return `<li class="sy-run ${r.ok ? (moved ? "moved" : "quiet") : "bad"}">
        <span class="sy-run-dot">${icon(r.ok ? (moved ? "refresh" : "check") : "alert")}</span>
        <div class="sy-run-body">
          <button type="button" class="sy-runhead" data-act="run" data-at="${r.at}" data-id="${p.id}"${n ? ` aria-expanded="${open}"` : " disabled"}>
            <span class="sy-runtext"><b>${esc(r.text)}</b><small>${esc(new Date(r.at).toLocaleString())} · ${r.full ? "whole folder" : "changes here"} · ${secs(r.ms)}${r.quiet ? ` · then ${plural(r.quiet, "more check")} with nothing to do, last ${esc(when(r.quiet_at))}` : ""}</small></span>
            ${n ? `<span class="sy-n">${n.toLocaleString()}</span>${icon(open ? "chevDown" : "chevRight")}` : ""}
          </button>${items}
        </div>
      </li>`;
    })
    .join("")}</ol>`;
}

// ---------- Versions ----------

const fileOf = (rel: string) => rel.split("/").pop() || rel;
const WHY: Record<SyncVersion["why"], string> = {
  replaced: "Replaced by a newer copy",
  deleted: "Deleted",
  conflict: "Edited on both sides; the other edit won",
  "only here": "Server copy of something kept only here",
};

async function renderVersions(el: HTMLElement, v: { id: string; rel: string }) {
  el.innerHTML = `${v.rel ? `<div class="sy-filter">${icon("filter")}Only <code>${esc(v.rel)}</code> <button type="button" class="link" data-act="all-versions" data-id="${esc(v.id)}">Show all</button></div>` : ""}
    <ul class="sy-files sy-vlist" id="sy-vlist"><li class="sy-more">Loading…</li></ul>
    <p class="sy-note">${icon("info")}<span>Versions are kept for 30 days. On this computer they are compressed (at most 2 GB per pair); on the server they are moved into the pair's hidden <code>.noexplorer-versions</code> folder.</span></p>`;
  let all: SyncVersion[] = [];
  try {
    all = await invoke<SyncVersion[]>("sync_versions", { id: v.id });
  } catch (e) {
    return fail(e);
  }
  const ul = document.getElementById("sy-vlist");
  if (!ul || !el.contains(ul)) return; // left meanwhile
  const mine = v.rel ? all.filter((x) => x.rel === v.rel || x.rel.startsWith(`${v.rel}/`)) : all;
  ul.innerHTML = mine.length
    ? mine
        .map((x) =>
          fileRow(
            x.rel,
            `${WHY[x.why] ?? x.why} · ${new Date(x.at).toLocaleString()} · ${fmtSize(x.size)} · ${x.place === "here" ? "on this computer" : "on the server"}`,
            {
              ic: x.place === "here" ? "laptop" : "cloud",
              actions: `<button type="button" class="sy-sm" data-act="restore" data-id="${esc(v.id)}" data-v="${esc(x.id)}">${icon("history")}Restore</button>`,
            },
          ),
        )
        .join("")
    : `<li class="sy-more">No versions${v.rel ? " of this" : ""} yet. When a sync replaces or deletes something, the old copy shows up here.</li>`;
}

/** Opens the Versions list of a pair (or of one file or folder in it). */
export async function openVersions(id: string, rel = "") {
  editing = null;
  detail = { id, tab: "versions", rel };
  await refresh();
  render();
  const d = dlg();
  if (!d.open) d.showModal();
}

// ---------- Choose what syncs ----------

const within = (rel: string, dir: string) => rel === dir || rel.startsWith(`${dir}/`);

/** The setting `rel` follows: the outermost one on its path, since a folder decides for
 *  everything inside it (sync.rs `mode_entry`). */
function modeEntry(p: Pick<SyncPair, "modes">, rel: string): [string, SyncMode] | null {
  let best: [string, SyncMode] | null = null;
  for (const [k, m] of Object.entries(p.modes ?? {}))
    if (within(rel, k.normalize("NFC")) && (!best || k.length < best[0].length)) best = [k.normalize("NFC"), m];
  return best;
}

/** Where `rel` lives (sync.rs `mode_of`). */
export function modeOf(p: Pick<SyncPair, "modes">, rel: string): SyncMode {
  return modeEntry(p, rel)?.[1] ?? "sync";
}

/** The folder above `rel` that decides for it, if any: `rel` can't choose by itself. */
export function lockedBy(p: Pick<SyncPair, "modes">, rel: string): string | null {
  const e = modeEntry(p, rel);
  return e && e[0] !== rel ? e[0] : null;
}

/** `rel` → `mode` (sync.rs `set_mode`): the choices inside it go; "sync" is the default. */
function setModeIn(p: SyncPair, rel: string, mode: SyncMode) {
  if (lockedBy(p, rel)) return;
  for (const k of Object.keys(p.modes)) if (within(k.normalize("NFC"), rel)) delete p.modes[k];
  if (mode !== "sync") p.modes[rel] = mode;
}

const tree = {
  rows: new Map<string, SyncTreeRow[]>(),
  open: new Set<string>(),
  loading: new Set<string>(),
  key: "",
  onlyDiff: false,
};
const MODES: [SyncMode, string, string, string][] = [
  ["sync", "Sync", "syncFolder", "Here and on the server"],
  ["server", "Only on the server", "cloud", "Not kept on this computer (☁ in the left pane)"],
  ["local", "Only on this computer", "laptop", "Never uploaded"],
];

/** The pair as the form shows it (folders may have changed since it opened). */
function formPair(): SyncPair | null {
  const f = document.getElementById("sy-form") as HTMLFormElement | null;
  return f && editing ? readForm(f) : editing;
}

/** What a comparison depends on (sync.rs `scan_key`). */
const scanKey = (p: SyncPair) => `${p.local}|${p.account}|${p.bucket}|${p.prefix}|${p.skip.join(",")}`;

/** The last comparison of the form's folders (step 2). */
const scan = { key: "", diff: null as SyncDiff | null, error: "", busy: false };

/** Compares the two folders when they changed since the last time (step 2 shows it). */
async function ensureScan(force = false) {
  const p = formPair();
  if (!p?.local || !p.account) return drawScan();
  const key = scanKey(p);
  if (key === scan.key && !force && (scan.diff || scan.busy)) return drawScan();
  scan.key = key;
  scan.diff = null;
  scan.error = "";
  scan.busy = true;
  tree.rows.clear();
  tree.open.clear();
  tree.key = key;
  drawScan();
  drawTree();
  try {
    const d = await invoke<SyncDiff>("sync_scan", { pair: p });
    if (key !== scan.key) return;
    scan.diff = d;
  } catch (e) {
    if (key !== scan.key) return;
    scan.error = String(e);
  }
  scan.busy = false;
  drawScan();
  if (scan.diff) loadTree("");
  else drawTree();
  drawFirst();
}

function drawScan() {
  const box = document.getElementById("sy-scan");
  if (!box) return;
  const d = scan.diff;
  if (scan.busy) {
    box.innerHTML = `<section class="sy-card-sec"><h5>${icon("compare")} Comparing the two folders…<small>Listing this computer and the server</small></h5><div class="loadbar sy-loadbar"></div></section>`;
    return;
  }
  if (scan.error) {
    box.innerHTML = `<section class="sy-card-sec err"><h5>${icon("alert")} Couldn't compare<small>${esc(scan.error)}</small></h5>
      <div class="sy-btns"><button type="button" data-act="step" data-step="1">${icon("arrowLeft")}Check the folders</button><button type="button" data-act="rescan">${icon("refresh")}Try again</button></div></section>`;
    return;
  }
  if (!d) return void (box.innerHTML = "");
  const stat = (ic: string, n: number, label: string, sub: string, cls = "") =>
    `<div class="sy-stat ${cls}" title="${esc(sub)}"><span class="sy-stat-ic">${icon(ic)}</span><b>${n.toLocaleString()}</b><small>${label}${sub ? `<br>${esc(sub)}` : ""}</small></div>`;
  const total = d.here + d.server + d.differ + d.same;
  box.innerHTML = `<section class="sy-card-sec">
    <h5>${icon("compare")} How the two folders compare<small>${plural(total, "file")} in all</small>
      <span class="spacer"></span><button type="button" class="link sy-rescan" data-act="rescan">${icon("refresh")}Compare again</button></h5>
    <div class="sy-stats sy-stats4">
      ${stat("check", d.same, "the same", "", "ok")}
      ${stat("laptop", d.here, "only on this computer", fmtSize(d.here_bytes))}
      ${stat("cloud", d.server, "only on the server", fmtSize(d.server_bytes))}
      ${stat("compare", d.differ, "different", d.differ ? `${d.here_newer} newer here · ${d.differ - d.here_newer} newer on the server` : "", d.differ ? "warn" : "")}
    </div>
  </section>`;
}

/** Step 3: what the first sync will do with the differences, by direction. */
function drawFirst() {
  const box = document.getElementById("sy-first");
  const p = formPair();
  if (!box || !p) return;
  const end = document.querySelector(".sy-endsdir");
  if (end) end.innerHTML = icon(DIRS[p.direction][1]);
  const d = scan.key === scanKey(p) ? scan.diff : null;
  if (!d) return void (box.innerHTML = "");
  const up = p.direction !== "down";
  const down = p.direction !== "up";
  const lines = [
    d.here &&
      (up
        ? `${icon("arrowRight")}<b>${plural(d.here, "file")}</b> (${fmtSize(d.here_bytes)}) uploaded`
        : `${icon("laptop")}<b>${plural(d.here, "file")}</b> only here, left alone`),
    d.server &&
      (down
        ? `${icon("arrowLeft")}<b>${plural(d.server, "file")}</b> (${fmtSize(d.server_bytes)}) downloaded`
        : `${icon("cloud")}<b>${plural(d.server, "file")}</b> only on the server, left alone`),
    d.differ &&
      (p.direction === "both"
        ? `${icon("compare")}<b>${plural(d.differ, "different file")}</b>: the newer copy wins (${d.here_newer} from here, ${d.differ - d.here_newer} from the server), the other goes to Versions`
        : `${icon("compare")}<b>${plural(d.differ, "different file")}</b>: ${up ? "this computer's" : "the server's"} copy wins, the other goes to Versions`),
    d.same && `${icon("check")}<b>${plural(d.same, "file")}</b> already the same`,
  ].filter(Boolean);
  const modes = Object.keys(p.modes ?? {}).length;
  box.innerHTML = `<div class="sy-first"><b>The first sync</b>${lines.map((l) => `<div>${l}</div>`).join("") || "<div>Nothing to do: both folders are empty</div>"}${modes ? `<small>Plus what you chose in Compare for ${modes} ${modes === 1 ? "folder or file" : "folders or files"}.</small>` : ""}</div>`;
}

/** The comparison is out of date (a folder changed): compare again on step 2. */
function resetTree() {
  const p = formPair();
  if (!p) return;
  if (scanKey(p) !== scan.key) {
    scan.key = "";
    scan.diff = null;
    scan.error = "";
    tree.rows.clear();
    tree.open.clear();
  }
  if (step === 2) ensureScan();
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

/** A row's differences as small chips (a folder: everything inside it). */
function diffChips(r: SyncTreeRow) {
  const d = r.diff;
  if (!r.dir) {
    const [cls, t] = d.here
      ? ["here", "only here"]
      : d.server
        ? ["server", "only on the server"]
        : d.differ
          ? ["differ", d.here_newer ? "different · newer here" : "different · newer on the server"]
          : ["same", ""];
    return t ? `<small class="sy-d ${cls}">${t}</small>` : "";
  }
  const chip = (n: number, cls: string, ic: string, title: string) =>
    n ? `<small class="sy-d ${cls}" title="${title}">${icon(ic)}${n.toLocaleString()}</small>` : "";
  return (
    chip(d.here, "here", "laptop", "only on this computer") +
    chip(d.server, "server", "cloud", "only on the server") +
    chip(d.differ, "differ", "compare", "different") +
    (d.here + d.server + d.differ ? "" : `<small class="sy-d same">${icon("check")}same</small>`)
  );
}

function drawTree() {
  const box = document.getElementById("sy-tree");
  if (!box || !editing) return;
  const p = formPair();
  if (!p?.local || !p.account) {
    box.innerHTML = `<p class="sy-t-msg">Choose both folders first.</p>`;
    return;
  }
  if (!scan.diff) {
    box.innerHTML = `<p class="sy-t-msg">${scan.busy ? "Comparing…" : "Compare the folders first."}</p>`;
    return;
  }
  const rowsOf = (rel: string, depth: number): string => {
    let rows = tree.rows.get(rel);
    if (!rows) return tree.loading.has(rel) ? `<div class="sy-t-msg" style="--d:${depth}">Loading…</div>` : "";
    if (tree.onlyDiff) rows = rows.filter((r) => r.diff.here + r.diff.server + r.diff.differ > 0);
    if (!rows.length)
      return `<div class="sy-t-msg" style="--d:${depth}">${tree.onlyDiff ? "No differences" : "Empty"}</div>`;
    return rows
      .map((r) => {
        const mode = modeOf(editing!, r.rel);
        const by = lockedBy(editing!, r.rel);
        const set = !by && mode !== "sync";
        const open = tree.open.has(r.rel);
        const name = esc(r.name);
        const seg = MODES.map(
          ([m, l, ic]) =>
            `<button type="button" class="${m === mode ? "on" : ""}" data-act="tree-mode" data-rel="${esc(r.rel)}" data-mode="${m}" title="${by ? `Follows “${esc(by)}”` : l}" aria-label="${l}: ${name}" aria-pressed="${m === mode}"${by ? " disabled" : ""}>${icon(ic)}</button>`,
        ).join("");
        return `<div class="sy-t-row${set ? " set" : ""}${by ? " locked" : ""} m-${mode}" style="--d:${depth}">
          ${r.dir ? `<button type="button" class="sy-t-caret" data-act="tree-toggle" data-rel="${esc(r.rel)}" aria-label="${open ? "Close" : "Open"} ${name}">${icon(open ? "chevDown" : "chevRight")}</button>` : `<span class="sy-t-caret"></span>`}
          <span class="sy-t-name">${icon(r.dir ? "folder" : "doc")}<span>${name}</span>${diffChips(r)}${by ? `<small class="sy-t-lock" title="“${esc(by)}” decides for everything inside it">${icon("lock")}</small>` : ""}</span>
          <span class="sy-seg sy-t-seg" role="group" aria-label="Where ${name} lives">${seg}</span>
        </div>${open ? rowsOf(r.rel, depth + 1) : ""}`;
      })
      .join("");
  };
  box.innerHTML = rowsOf("", 0) || `<div class="sy-t-msg">Loading…</div>`;
}

function setTreeMode(rel: string, mode: SyncMode) {
  if (!editing) return;
  editing.modes ??= {};
  setModeIn(editing, rel, mode);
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
  if (!exp("sync")) return [];
  const start = newPairMenu(pane, sel);
  if (pane.isRemote || !sel.length) return start;
  const where = sel.map((e) => pairOf(e.key));
  if (where.some((w) => !w) || new Set(where.map((w) => w!.p.id)).size > 1) return start;
  const modes = where.map((w) => modeOf(w!.p, w!.rel));
  // Inside a folder that chose for everything in it: change that folder instead.
  const free = !where.some((w) => lockedBy(w!.p, w!.rel));
  const out: MenuItem[] = [];
  if (sel.length === 1 && sel[0].ghost && !sel[0].dir) out.push(["ghost-open", "Open a copy", "external"]);
  if (sel.length === 1 && sel[0].ghost) out.push(["ghost-show", "Show on the server", "cloud"]);
  if (free && modes.some((m) => m !== "server")) out.push(["sync-server", "Keep only on the server", "cloud"]);
  if (free && !sel.some((e) => e.ghost) && modes.some((m) => m !== "local"))
    out.push(["sync-local", "Keep only on this computer", "desktop"]);
  if (free && modes.some((m) => m !== "sync")) out.push(["sync-again", "Sync again", "refresh"]);
  if (sel.length === 1) out.push(["sync-versions", "Versions…", "archive"]);
  return out;
}

/** "New sync pair…" on a folder (or a pane's own folder when nothing is selected): that folder and
 *  the one the other side shows start the pair. Not inside a pair that exists already. */
function newPairMenu(pane: Pane, sel: Item[]): MenuItem[] {
  if (pane.search || sel.length > 1 || (sel[0] && (!sel[0].dir || sel[0].ghost))) return [];
  if (pane.isRemote ? !pane.account : !(sel[0]?.key ?? pane.cwd)) return [];
  if (!pane.isRemote) {
    const path = norm(sel[0]?.key ?? pane.cwd ?? "");
    if (list.some((p) => norm(p.local) === path) || pairOf(path)) return [];
  }
  return [["sync-new", sel.length ? "New sync pair with this folder…" : "Sync this folder…", "syncFolder"]];
}

/** Opens the pair form on the folder right-clicked in `pane` and the folder the other side shows.
 *  With both known it starts at Compare: the folders are what the right-click said. */
async function newPairFrom(pane: Pane, item: Item | null) {
  await refresh();
  newPair(false);
  if (!editing) return;
  if (pane.isRemote) {
    editing.account = pane.account;
    editing.bucket = pane.bucket;
    editing.prefix = item?.key ?? pane.cwd;
  } else {
    editing.local = item?.key ?? pane.cwd ?? "";
  }
  if (editing.local && editing.account) step = 2;
  detail = null;
  render();
  if (!dlg().open) dlg().showModal();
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
    if (act === "sync-new") return void (await newPairFrom(pane, one));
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
