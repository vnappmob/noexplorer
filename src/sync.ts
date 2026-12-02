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
import { local, remote, remotes } from "./panes";
import { hasContainers } from "./providers";
import { openRemote } from "./settings";
import { app, exp } from "./state";
import type { Pane } from "./pane";
import type {
  BucketInfo,
  Item,
  SyncCheck,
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

const STATUS_ICON = { ok: "check", warn: "info", err: "x", busy: "refresh", idle: "info" } as const;
function statusChip(p: SyncPairView) {
  const s = statusOf(p);
  return `<span class="sy-st ${s.kind}" title="${esc(s.sub)}">${icon(STATUS_ICON[s.kind])} ${esc(s.title)}</span>`;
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

const pendBlock = (p: SyncPairView) =>
  p.pending.length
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

function render(): void | Promise<void> {
  const body = $("sy-body");
  if (editing) return renderForm(body, editing);
  if (detail) return renderDetail(body, detail);
  const items = list
    .map((p) => {
      const last = p.running
        ? ""
        : p.last
          ? `<span class="${p.last.ok ? "" : "sy-err"}">${esc(p.last.text)} · ${when(p.last.at)}</span>`
          : "";
      return `<li class="sy-item${p.enabled ? "" : " off"}">
        <div class="sy-top">
          <button type="button" class="sy-name sy-open" data-act="details" data-id="${p.id}"><b>${esc(p.name)}</b><small title="${esc(p.local)}">${esc(baseName(p.local))} ${ARROW[p.direction]} ${esc(remotePath(p))}</small></button>
          ${statusChip(p)}
          <label class="sy-on" title="${p.enabled ? "On" : "Paused"}"><input type="checkbox" class="switch" data-act="toggle" data-id="${p.id}"${p.enabled ? " checked" : ""} /></label>
        </div>
        <div class="sy-meta"><span>${icon("refresh")} ${esc(triggers(p))}<br />${esc(rules(p))}${p.cloud ? ` · ☁ ${plural(p.cloud, "file")} only on the server` : ""}</span>${last}</div>
        <div class="sy-btns">
          <button type="button" class="primary" data-act="now" data-id="${p.id}"${p.running ? " disabled" : ""}>Sync now</button>
          <button type="button" data-act="details" data-id="${p.id}">Details</button>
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
    const form = document.getElementById("sy-form") as HTMLFormElement | null;
    if (form && (act === "pick-local" || act === "from-left" || act === "from-right")) return fillFrom(form, act);
    if (!p) return;
    if (act === "toggle")
      list = await invoke("sync_save", { pair: { ...p, enabled: (t as HTMLInputElement).checked } });
    else if (act === "now") toast(`“${p.name}”: ${await invoke<string>("sync_now", { id: p.id })}`);
    else if (act === "show") await Promise.all([local.go(p.local), openRemote(p.account, p.bucket, p.prefix)]);
    else if (act === "edit") editing = { ...p, modes: { ...(p.modes ?? {}) } };
    else if (act === "details") detail = { id: p.id, tab: "overview", rel: "" };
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

// ---------- Detail view ----------

/** The status shown in the detail view (fetched on each render of it). */
let status: SyncStatus | null = null;

const ITEM: Record<SyncRunItem["what"], [string, string]> = {
  uploaded: ["↑", "Uploaded"],
  downloaded: ["↓", "Downloaded"],
  "kept-here": ["⇄", "Edited on both sides: this computer's newer copy kept"],
  "kept-server": ["⇄", "Edited on both sides: the server's newer copy kept"],
  moved: ["→", "Moved"],
  "deleted-server": ["✕", "Deleted on the server (deleted here)"],
  "deleted-here": ["✕", "Deleted here (deleted on the server)"],
  "removed-server": ["✕", "Removed from the server (kept only here)"],
  freed: ["☁", "Now only on the server"],
  same: ["=", "Already identical, nothing copied"],
  waits: ["…", "Waits: still being written"],
  held: ["!", "Deletion waits for you"],
  failed: ["!", "Failed"],
};
const KIND: Record<string, string> = {
  differs: "Content differs",
  failed: "Failed",
  held: "Waits for you",
  pending: "Not synced yet",
  busy: "Being written",
};

const secs = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`);
const dirOf = (rel: string) => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");
const fileRow = (rel: string, right = "") =>
  `<span class="sy-f" title="${esc(rel)}"><b>${esc(fileOf(rel))}</b>${dirOf(rel) ? `<small>${esc(dirOf(rel))}</small>` : ""}</span>${right}`;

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
  const tab = (t: Tab, label: string, n = 0) =>
    `<button type="button" role="tab" class="sy-tab${d.tab === t ? " on" : ""}" aria-selected="${d.tab === t}" data-act="tab" data-tab="${t}" data-id="${p.id}">${label}${n ? ` <span class="sy-n">${n}</span>` : ""}</button>`;
  body.innerHTML = `<div class="sy-vhead">
      <button type="button" data-act="back">${icon("arrowLeft")} All pairs</button>
      <div class="sy-name"><b>${esc(p.name)}</b><small title="${esc(p.local)}">${esc(p.local)} ${ARROW[p.direction]} ${esc(remotePath(p))}</small></div>
    </div>
    <div class="sy-banner ${st.kind}">
      <span class="sy-bicon">${icon(STATUS_ICON[st.kind])}</span>
      <div><b>${esc(st.title)}</b><small>${esc(st.sub)}</small></div>
      <span class="spacer"></span>
      <button type="button" data-act="verify" data-id="${p.id}"${p.running ? " disabled" : ""}>Verify</button>
      <button type="button" class="primary" data-act="now" data-id="${p.id}"${p.running ? " disabled" : ""}>Sync now</button>
    </div>
    <div class="sy-tabs" role="tablist">${tab("overview", "Overview")}${tab("problems", "Problems", problems)}${tab("activity", "Activity")}${tab("versions", "Versions", p.versions)}</div>
    <div class="sy-tabbody" id="sy-tab"></div>`;
  const el = $("sy-tab");
  if (d.tab === "overview") el.innerHTML = overview(p, status);
  else if (d.tab === "problems") el.innerHTML = problemsTab(p, status);
  else if (d.tab === "activity") el.innerHTML = activity(p, status.runs);
  else await renderVersions(el, { id: p.id, rel: d.rel });
}

function overview(p: SyncPairView, s: SyncStatus) {
  const c = s.check;
  const stat = (n: number | string, label: string, cls = "") =>
    `<div class="sy-stat ${cls}"><b>${typeof n === "number" ? n.toLocaleString() : esc(n)}</b><small>${label}</small></div>`;
  const stats = [
    stat(s.files, "in sync", "ok"),
    stat(p.cloud, "☁ only on the server"),
    stat(c ? c.only_here : "–", "only on this computer"),
    stat(s.issues.length, "failed", s.issues.length ? "err" : ""),
    stat(p.pending.length, "deletions waiting", p.pending.length ? "err" : ""),
    stat(p.versions, "versions kept"),
  ].join("");
  const check = c
    ? `<div class="sy-sec">
        <b>Last check · ${esc(when(c.at))}</b>
        <div class="sy-bar" title="${c.by_hash} by checksum, ${c.by_stamp} by size and time, ${c.problems.length + c.more} not in sync">
          <i class="h" style="flex:${c.by_hash}"></i><i class="t" style="flex:${c.by_stamp}"></i><i class="x" style="flex:${c.problems.length + c.more}"></i>
        </div>
        <ul class="sy-legend">
          <li><i class="h"></i>${c.by_hash.toLocaleString()} confirmed by checksum <small>the file here was read and matches the server's hash</small></li>
          <li><i class="t"></i>${c.by_stamp.toLocaleString()} by size and time <small>the server gives no hash for these; size and time match the last transfer</small></li>
          <li><i class="x"></i>${(c.problems.length + c.more).toLocaleString()} not in sync${c.problems.length + c.more ? ` <button type="button" class="link" data-act="tab" data-tab="problems" data-id="${p.id}">See Problems</button>` : ""}</li>
        </ul>
        <small class="sy-hint">${[
          c.only_server && `${plural(c.only_server, "file")} kept only on the server`,
          c.only_here && `${plural(c.only_here, "file")} kept only here`,
          c.one_way && `${plural(c.one_way, "file")} left alone by the one-way rule`,
        ]
          .filter(Boolean)
          .join(" · ")}${c.only_server || c.only_here || c.one_way ? " · " : ""}took ${secs(c.ms)}</small>
      </div>`
    : `<div class="sy-sec"><b>Not verified yet</b><small class="sy-hint">Verify compares every file on both sides without changing anything. Where the server gives a checksum, the file here is read and checked against it.</small></div>`;
  const last = s.runs[0];
  return `<div class="sy-stats">${stats}</div>
    ${check}
    <div class="sy-sec">
      <b>Last run${last ? ` · ${esc(when(last.quiet ? last.quiet_at : last.at))}` : ""}</b>
      <small class="sy-hint">${last ? `${esc(last.text)} · ${last.full ? "whole folder compared" : "changes here only"}` : "Never run"}</small>
      <small class="sy-hint">${esc(triggers(p))} · ${esc(rules(p))}</small>
    </div>`;
}

function problemsTab(p: SyncPairView, s: SyncStatus) {
  const parts: string[] = [];
  if (p.pending.length) parts.push(pendBlock(p));
  if (s.issues.length)
    parts.push(`<div class="sy-sec">
      <b>${plural(s.issues.length, "file")} couldn't sync</b>
      <small class="sy-hint">Each run tries them again; NoExplorer also retries by itself after 1, 4 and 16 minutes.</small>
      <ul class="sy-files">${s.issues
        .map(
          (i) => `<li>${fileRow(i.rel)}
            <small class="sy-why err">Couldn't ${esc(i.what)}: ${esc(i.error)}</small>
            <small class="sy-why">${i.tries > 1 ? `${i.tries} tries since ${esc(when(i.since))}` : `failed ${esc(when(i.at))}`}</small>
            <button type="button" class="link" data-act="reveal" data-id="${p.id}" data-rel="${esc(i.rel)}">Show</button></li>`,
        )
        .join("")}</ul>
      <div class="sy-btns"><button type="button" class="primary" data-act="now" data-id="${p.id}"${p.running ? " disabled" : ""}>Try again now</button></div>
    </div>`);
  const c = s.check;
  if (c?.problems.length) {
    const differs = c.problems.filter((x) => x.kind === "differs").length;
    const stale = (p.changed ?? 0) > c.at;
    parts.push(`<div class="sy-sec">
      <b>Found by the check ${esc(when(c.at))}</b>
      ${stale ? `<small class="sy-hint sy-stale">Files were synced since this check, so some of these may be done already. <button type="button" class="link" data-act="verify" data-id="${p.id}"${p.running ? " disabled" : ""}>Check again</button></small>` : ""}
      <ul class="sy-files">${c.problems
        .map(
          (x) => `<li>${fileRow(x.rel)}
            <small class="sy-why ${x.kind === "differs" || x.kind === "failed" ? "err" : ""}"><b>${esc(KIND[x.kind] ?? x.kind)}</b>: ${esc(x.detail)}</small>
            ${x.kind === "differs" ? `<button type="button" data-act="repair" data-id="${p.id}" data-rel="${esc(x.rel)}">Fix</button>` : ""}</li>`,
        )
        .join("")}${c.more ? `<li><small>… and ${c.more} more</small></li>` : ""}</ul>
      <div class="sy-btns">
        ${differs > 1 ? `<button type="button" class="primary" data-act="repair-all" data-id="${p.id}">Fix all ${differs}</button>` : ""}
        <button type="button" data-act="now" data-id="${p.id}"${p.running ? " disabled" : ""}>Sync now</button>
        <button type="button" data-act="verify" data-id="${p.id}"${p.running ? " disabled" : ""}>Check again</button>
      </div>
      <small class="sy-hint">“Not synced yet” goes with the next run. “Content differs” means a copy changed without its size or time changing (a disk or server problem): Fix compares the two again and keeps the newer, the other goes into Versions.</small>
    </div>`);
  }
  return parts.length
    ? parts.join("")
    : `<p class="sy-empty sy-good">${icon("check")} Nothing needs your attention.${s.check ? "" : " Verify checks every file."}</p>`;
}

function activity(p: SyncPairView, runs: SyncRun[]) {
  if (!runs.length) return `<p class="sy-empty">No runs yet.</p>`;
  return `<ul class="sy-runs">${runs
    .map((r) => {
      const open = openRuns.has(r.at);
      const n = r.items.length + r.more;
      const items = open
        ? `<ul class="sy-files">${r.items
            .map((i) => {
              const [mark, label] = ITEM[i.what] ?? ["·", i.what];
              const detail = i.what === "moved" ? `from ${i.detail}` : (i.detail ?? "");
              return `<li class="w-${i.what}"><span class="sy-mark">${esc(mark)}</span>${fileRow(i.rel)}<small class="sy-why${i.what === "failed" ? " err" : ""}">${esc(label)}${detail ? `: ${esc(detail)}` : ""}</small></li>`;
            })
            .join("")}${r.more ? `<li><small>… and ${r.more} more</small></li>` : ""}</ul>`
        : "";
      return `<li class="sy-runrow${r.ok ? "" : " bad"}">
        <button type="button" class="sy-runhead" data-act="run" data-at="${r.at}" data-id="${p.id}"${n ? ` aria-expanded="${open}"` : " disabled"}>
          <span class="sy-mark">${r.ok ? icon("check") : icon("x")}</span>
          <span class="sy-runtext"><b>${esc(r.text)}</b><small>${esc(new Date(r.at).toLocaleString())} · ${r.full ? "whole folder" : "changes here"} · ${secs(r.ms)}${r.quiet ? ` · then ${plural(r.quiet, "more check")} with nothing to do, last ${esc(when(r.quiet_at))}` : ""}</small></span>
          ${n ? `<small class="sy-n">${n}</small>${icon(open ? "chevDown" : "chevRight")}` : ""}
        </button>${items}</li>`;
    })
    .join("")}</ul>`;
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
  el.innerHTML = `${v.rel ? `<div class="sy-filter">Only <code>${esc(v.rel)}</code> <button type="button" class="link" data-act="all-versions" data-id="${esc(v.id)}">Show all</button></div>` : ""}
    <ul class="sy-vlist" id="sy-vlist"><li class="sy-empty">Loading…</li></ul>
    <p class="sy-note">Versions are kept for 30 days. On this computer they are compressed (at most 2 GB per pair); on the server they are moved into the pair's hidden <code>.noexplorer-versions</code> folder.</p>`;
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
  detail = { id, tab: "versions", rel };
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
