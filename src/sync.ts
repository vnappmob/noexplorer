// Sync folders (experimental "sync", sync.rs): pairs of a local folder and a remote folder, run by
// the backend on folder changes, every N minutes and at daily times, also while the window is
// hidden. This module is the Sync window: the list of pairs, a pair's detail view (Overview,
// Problems, Activity, Versions), and the pair form in three steps (Folders with a server folder
// browser, Compare with "Choose what syncs", Rules). Also the left pane's right-click items for
// files in a pair and the ☁ rows of files kept only on the server.
//
// Look: icons first, few words. Every explanation lives in a [?] (`help()`) or an icon's tooltip
// (`data-tip`), shown by one tooltip element (`tipOn`), never as paragraphs in the window.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open as pickDir } from "@tauri-apps/plugin-dialog";
import { icon } from "./icons";
import { openMenu, type MenuItem as PopItem } from "./popover";
import { local, remote, remotes } from "./panes";
import { hasContainers } from "./providers";
import { openRemote } from "./settings";
import { app, exp } from "./state";
import { paneHooks, type Pane } from "./pane";
import type {
  BucketInfo,
  Item,
  LocalListing,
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
  Settings,
} from "./types";
import { $, askText, confirmAsk, esc, fail, fmtSize, listenHere, plural, toast } from "./util";
import { placeOf } from "./files";
import { favoritesMenuItems } from "./favorites";

let list: SyncPairView[] = [];
/** The pair being edited (form shown), or null for the list. */
let editing: SyncPair | null = null;
type Tab = "overview" | "problems" | "activity" | "versions";
/** The pair whose detail view is shown, its tab, and (Versions) one file or folder in it. */
let detail: { id: string; tab: Tab; rel: string } | null = null;
/** Runs expanded in the Activity tab (by start time). */
const openRuns = new Set<number>();

const profileOf = (id: string) => app.settings.profiles.find((p) => p.id === id);
const accountName = (id: string) => profileOf(id)?.name ?? "Removed account";
const baseName = (p: string) =>
  p
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop() || p;
const fileOf = (rel: string) => rel.split("/").pop() || rel;
const dirOf = (rel: string) => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");
/** The server side as one line: account · bucket / folder (no bucket for one-root accounts). */
const serverPath = (p: Pick<SyncPair, "account" | "bucket" | "prefix">) => {
  const box = hasContainers(profileOf(p.account)) && p.bucket ? `${p.bucket}/` : "/";
  return `${accountName(p.account)} · ${box}${p.prefix}`;
};
const pendingCount = () => list.reduce((n, p) => n + p.pending.length, 0);
const issueCount = () => list.reduce((n, p) => n + p.issues, 0);
const secs = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`);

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

// ---------- small building blocks ----------

/** A [?] that explains something on hover or focus. */
const help = (text: string) =>
  `<span class="sy-help" tabindex="0" role="img" aria-label="${esc(text)}" data-tip="${esc(text)}">${icon("help")}</span>`;

/** An icon-only button; its name is its tooltip. */
const ib = (act: string, ic: string, tip: string, extra = "") =>
  `<button type="button" class="ib" data-act="${act}" data-tip="${esc(tip)}" aria-label="${esc(tip)}" ${extra}>${icon(ic)}</button>`;

/** A section: icon, a word or two, a [?], and tools on the right. */
const sec = (ic: string, title: string, inner: string, o: { tip?: string; tools?: string; cls?: string } = {}) =>
  `<section class="sy-sec${o.cls ? ` ${o.cls}` : ""}">
    <header class="sy-sechead">${icon(ic)}<b>${title}</b>${o.tip ? help(o.tip) : ""}<span class="spacer"></span>${o.tools ?? ""}</header>
    ${inner}
  </section>`;

/** A count with an icon (a stat chip); its meaning is its tooltip. */
const stat = (ic: string, n: number | string, label: string, o: { cls?: string; sub?: string; short?: string } = {}) =>
  `<div class="sy-stat${o.cls ? ` ${o.cls}` : ""}" data-tip="${esc(label)}${o.sub ? ` · ${esc(o.sub)}` : ""}">
    <span class="sy-stat-ic">${icon(ic)}</span>
    <span class="sy-stat-t"><b>${typeof n === "number" ? n.toLocaleString() : esc(n)}</b><small>${esc(o.short ?? label)}</small></span>
  </div>`;

// ---------- the one tooltip ----------

let tipTimer = 0;
function tipOn(el: HTMLElement) {
  const tip = document.getElementById("sy-tip");
  const text = el.dataset.tip;
  if (!tip || !text) return;
  clearTimeout(tipTimer);
  tipTimer = window.setTimeout(
    () => {
      tip.textContent = text;
      tip.hidden = false;
      const r = el.getBoundingClientRect();
      const t = tip.getBoundingClientRect();
      const below = r.bottom + 8 + t.height < innerHeight;
      tip.style.left = `${Math.max(8, Math.min(r.left + r.width / 2 - t.width / 2, innerWidth - t.width - 8))}px`;
      tip.style.top = `${below ? r.bottom + 8 : r.top - t.height - 8}px`;
    },
    el.classList.contains("sy-help") ? 0 : 350,
  );
}
function tipOff() {
  clearTimeout(tipTimer);
  const tip = document.getElementById("sy-tip");
  if (tip) tip.hidden = true;
}

// ---------- status ----------

type Kind = "ok" | "warn" | "err" | "busy" | "off";
/** A pair's state in a few words, for its row and the detail header. One rule everywhere (DESIGN.md §2.2):
 *  warn (amber ▲) = it waits for you, err (red ✕) = something failed. The tray (sync.rs `tray_text`) and
 *  the top bar's dot follow it. */
function statusOf(p: SyncPairView): { kind: Kind; title: string; sub: string } {
  if (p.running) return { kind: "busy", title: "Syncing…", sub: "" };
  if (p.pending.length)
    return { kind: "warn", title: `${plural(p.pending.length, "deletion")} to confirm`, sub: "See Problems" };
  if (p.issues) return { kind: "err", title: `${plural(p.issues, "file")} failed`, sub: "Retried automatically" };
  if (p.last && !p.last.ok) return { kind: "err", title: "Last run failed", sub: p.last.text };
  if (!p.last) return { kind: "off", title: "Not synced yet", sub: "" };
  if (p.checked && p.check_problems)
    return { kind: "warn", title: `${plural(p.check_problems, "difference")} found`, sub: "See Problems" };
  const files = `${plural(p.files, "file")}`;
  if (p.checked && p.checked >= (p.changed ?? 0))
    return { kind: "ok", title: "100% in sync", sub: `${files} · verified ${when(p.checked)}` };
  return {
    kind: "ok",
    title: "In sync",
    sub: `${files} · ${p.checked ? `verified ${when(p.checked)}` : "not verified"}`,
  };
}
/** One status set everywhere (DESIGN.md §2.2): warn ▲ amber and err ✕ red differ in shape, not only color. */
const STATUS_ICON: Record<Kind, string> = { ok: "check", warn: "alert", err: "x", busy: "refresh", off: "pause" };

const DIRS = {
  both: ["Both ways", "swap", "Changes go both ways; edited on both sides → the newer edit wins"],
  up: ["Upload", "arrowRight", "This computer → server only; the server side is never changed here"],
  down: ["Download", "arrowLeft", "Server → this computer only; this computer's side is never changed"],
} as const;
const ARROW = { both: "⇄", up: "→", down: "←" };

/** This computer ⇄ server, one line: icons, folder names, full paths in the tooltips. */
function route(p: SyncPair) {
  const [label, ic] = DIRS[p.direction];
  return `<span class="sy-route">
    <span class="sy-end" data-tip="${esc(p.local)}">${icon("laptop")}<span>${esc(baseName(p.local))}</span></span>
    <span class="sy-dir" data-tip="${label}">${icon(ic)}</span>
    <span class="sy-end" data-tip="${esc(serverPath(p))}">${icon("cloud")}<span>${esc(serverPath(p))}</span></span>
  </span>`;
}

/** Server changes are watched on Nextcloud only (folder ETags, Client Push). */
const isNextcloud = (p: SyncPair) => profileOf(p.account)?.kind === "nextcloud";

/** When a pair runs, as small icons (what each means is its tooltip). */
function triggers(p: SyncPair) {
  const t: [string, string][] = [];
  if (p.on_change) t.push(["bolt", "When files change here"]);
  if (p.on_server && isNextcloud(p)) t.push(["cloud", "When files change on the server"]);
  if (p.every_min) t.push(["clock", `Every ${p.every_min} min`]);
  if (p.at.length) t.push(["calendar", `Daily at ${p.at.join(", ")}`]);
  if (!t.length) t.push(["play", "Only with Sync now"]);
  const chosen = Object.keys(p.modes ?? {}).length;
  if (chosen) t.push(["sliders", `${plural(chosen, "folder/file")} with its own place`]);
  if (p.skip.length) t.push(["filter", `Skips ${p.skip.join(", ")}`]);
  return `<span class="sy-trig">${t.map(([i, l]) => `<span data-tip="${esc(l)}" aria-label="${esc(l)}">${icon(i)}</span>`).join("")}</span>`;
}

const RULES =
  "Changed on one side → copied to the other. Changed on both → the newer edit wins. Deleted on one side → deleted on the other (many at once wait for you). Whatever is replaced or deleted is kept in Versions for 30 days. Empty folders aren't synced.";

// ---------- the window ----------

function dlg() {
  let d = document.getElementById("sync") as HTMLDialogElement | null;
  if (d) return d;
  d = document.createElement("dialog");
  d.id = "sync";
  d.setAttribute("aria-label", "Sync folders");
  d.tabIndex = -1; // focusable itself: showDlg() puts the focus here

  d.innerHTML = `<div class="sy">
    <header class="sy-head">
      <span class="sy-logo">${icon("syncFolder")}</span>
      <b class="sy-title">Sync folders</b>${help(RULES)}
      <span class="spacer"></span>
      <button type="button" class="ib" data-close data-tip="Close" aria-label="Close">${icon("x")}</button>
    </header>
    <div class="sy-body" id="sy-body"></div>
    <div class="sy-tip" id="sy-tip" role="tooltip" hidden></div>
  </div>`;
  document.body.append(d);
  d.querySelector("[data-close]")!.addEventListener("click", () => d!.close());
  d.addEventListener("click", onClick);
  d.addEventListener("submit", onSubmit);
  const tipped = (ev: Event) => (ev.target as HTMLElement).closest<HTMLElement>("[data-tip]");
  d.addEventListener("pointerover", (ev) => {
    const el = tipped(ev);
    if (el) tipOn(el);
    else tipOff();
  });
  // Keyboard focus only (Tab): focus that comes from a click or from opening shows no tooltip.
  d.addEventListener("focusin", (ev) => {
    const el = tipped(ev);
    if (el && (ev.target as HTMLElement).matches(":focus-visible")) tipOn(el);
  });
  d.addEventListener("pointerleave", tipOff);
  d.addEventListener("focusout", tipOff);
  d.addEventListener("pointerdown", tipOff);
  d.addEventListener("scroll", tipOff, true);
  d.addEventListener("close", tipOff);
  return d;
}

function render(): void | Promise<void> {
  paintPanes(); // a save or a switch may have changed a pair the panes show
  tipOff();
  const body = $("sy-body");
  if (editing) return renderForm(body, editing);
  if (detail) return renderDetail(body, detail);
  if (!list.length) {
    body.innerHTML = `<div class="sy-hello">
      <div class="sy-hello-art"><span>${icon("laptop")}</span><i>${icon("swap")}</i><span>${icon("cloud")}</span></div>
      <b>Keep a folder in sync with a server</b>
      <small>Or right-click a folder in either pane ${help("Right-click a folder → New sync pair with this folder…: that folder and the one the other pane shows start the pair.")}</small>
      <button type="button" class="primary" data-act="new">${icon("plus")}New pair</button>
    </div>`;
    return;
  }
  const rows = list
    .map((p) => {
      const s = statusOf(p);
      const last = p.running ? "now" : p.last ? when(p.last.at) : "";
      return `<li class="sy-pair s-${s.kind}${p.enabled ? "" : " off"}">
        <button type="button" class="sy-pair-main" data-act="details" data-id="${p.id}" aria-label="${esc(p.name)}: details">
          <span class="sy-ring">${icon(STATUS_ICON[s.kind])}</span>
          <span class="sy-pair-t">
            <b>${esc(p.name)}</b>
            ${route(p)}
            <span class="sy-pair-meta">
              <span class="sy-state" data-tip="${esc(s.sub || s.title)}">${esc(s.title)}${last ? ` · ${esc(last)}` : ""}</span>
              ${triggers(p)}
            </span>
          </span>
        </button>
        <span class="sy-pair-act">
          ${ib("now", "refresh", "Sync now", `data-id="${p.id}"${p.running ? " disabled" : ""}`)}
          ${ib("pair-menu", "more", "More", `data-id="${p.id}"`)}
          <label class="sy-on" data-tip="${p.enabled ? "On · click to pause" : "Paused · click to turn on"}"><input type="checkbox" class="switch" data-act="toggle" data-id="${p.id}" aria-label="Sync ${esc(p.name)}"${p.enabled ? " checked" : ""} /></label>
        </span>
      </li>`;
    })
    .join("");
  body.innerHTML = `<div class="sy-listbar">
      <b>Pairs</b><span class="sy-count">${list.length}</span>
      <span class="spacer"></span>
      <button type="button" class="primary sy-new" data-act="new" data-tip="New sync pair · or right-click a folder in either pane">${icon("plus")}New pair</button>
    </div>
    <ul class="sy-list">${rows}</ul>`;
}

/** A pair's ⋯ menu (list and detail view). */
function pairMenu(anchor: HTMLElement, p: SyncPairView) {
  openMenu(anchor, [
    { label: "Show both folders", icon: "folder", run: () => showBoth(p) },
    { label: "Edit", icon: "pencil", run: () => editPair(p) },
    { label: "Verify", icon: "shield", run: () => act("verify", p) },
    { label: "Versions", icon: "archive", run: () => openVersions(p.id) },
    { sep: true },
    { label: "Remove pair", icon: "trash", run: () => act("remove", p) },
  ]);
}

const showBoth = (p: SyncPair) => Promise.all([local.go(p.local), openRemote(p.account, p.bucket, p.prefix)]);

function editPair(p: SyncPair) {
  editing = { ...p, modes: { ...(p.modes ?? {}) } };
  detail = null;
  step = 1;
  rb.key = "";
  rb.open = false;
  rb.atBuckets = false;
  render();
}

async function refresh() {
  try {
    list = await invoke<SyncPairView[]>("sync_pairs");
  } catch (e) {
    return fail(e);
  }
  paintPanes();
  const n = pendingCount();
  const bad = issueCount();
  const b = $("btn-sync");
  const failed = list.some((p) => p.enabled && p.last && !p.last.ok);
  b.classList.toggle("badge", n + bad > 0 || failed);
  b.classList.toggle("badge-err", bad > 0 || failed);
  b.title = bad
    ? `Sync folders: ${plural(bad, "file")} failed`
    : failed
      ? "Sync folders: the last run failed"
      : n
        ? `Sync folders: ${plural(n, "deletion")} to confirm`
        : "Sync folders";
  // The form keeps its own state: only the list and the detail view follow the backend.
  if (document.getElementById("sync")?.hasAttribute("open") && !editing) render();
}

/** Actions on a pair that ask, run and report (buttons and menus). */
async function act(a: string, p: SyncPairView, t?: HTMLElement) {
  try {
    if (a === "now") toast(`“${p.name}”: ${await invoke<string>("sync_now", { id: p.id })}`);
    else if (a === "verify") {
      const run = invoke<SyncCheck>("sync_verify", { id: p.id });
      await refresh(); // shows "Syncing…"
      const c = await run;
      const bad = c.problems.length + c.more;
      toast(
        bad
          ? `“${p.name}”: ${plural(bad, "file")} not in sync (see Problems)`
          : `“${p.name}”: 100% in sync, ${plural(c.in_sync, "file")} checked`,
        bad > 0,
      );
      if (detail?.id === p.id) detail = { ...detail, tab: bad ? "problems" : "overview" };
    } else if (a === "repair" || a === "repair-all") {
      const rels =
        a === "repair"
          ? [t?.dataset.rel ?? ""]
          : (status?.check?.problems ?? []).filter((x) => x.kind === "differs").map((x) => x.rel);
      const what = rels.length === 1 ? `“${fileOf(rels[0])}”` : plural(rels.length, "file");
      if (
        !(await confirmAsk("The newer copy wins; the other is kept in Versions.", {
          title: `Compare ${what} again and sync?`,
          okLabel: "Sync",
        }))
      )
        return;
      await invoke("sync_repair", { id: p.id, rels });
      toast("Syncing those files again…");
    } else if (a === "reveal") {
      const dir = dirOf(t?.dataset.rel ?? "");
      dlg().close();
      await local.go(dir ? `${p.local.replace(/[\\/]+$/, "")}/${dir}` : p.local);
    } else if (a === "restore") {
      const v = (await invoke<SyncVersion[]>("sync_versions", { id: p.id })).find((x) => x.id === t?.dataset.v);
      if (!v) return;
      const at = new Date(v.at).toLocaleString();
      if (
        !(await confirmAsk("The copy there now is kept in Versions.", {
          title: `Restore “${fileOf(v.rel)}” from ${at}?`,
          okLabel: "Restore",
        }))
      )
        return;
      toast(await invoke<string>("sync_restore", { id: p.id, version: v.id }));
    } else if (a === "remove") {
      const stop = await confirmAsk("No files are deleted; its versions on this computer go to the Trash.", {
        title: `Stop syncing “${p.name}”?`,
        okLabel: "Stop syncing",
        danger: true,
      });
      if (!stop) return;
      list = await invoke("sync_remove", { id: p.id });
      if (detail?.id === p.id) detail = null;
    } else if (a === "delete" || a === "keep") {
      const msg =
        a === "delete"
          ? `Delete ${plural(p.pending.length, "file")} on the other side too? Their copies are kept in Versions for 30 days.`
          : `Copy ${plural(p.pending.length, "file")} back to where they were deleted?`;
      if (
        !(await confirmAsk(msg, {
          title: a === "delete" ? "Delete on the other side?" : "Copy them back?",
          okLabel: a === "delete" ? "Delete" : "Copy back",
          danger: a === "delete",
        }))
      )
        return;
      toast(`“${p.name}”: ${await invoke<string>("sync_resolve", { id: p.id, delete: a === "delete" })}`);
    }
  } catch (e) {
    fail(e);
  }
  await refresh();
  render();
}

async function onClick(ev: Event) {
  const t = (ev.target as HTMLElement).closest<HTMLElement>("[data-act]");
  if (!t) return;
  const p = list.find((x) => x.id === t.dataset.id);
  const a = t.dataset.act!;
  try {
    if (a === "new") return newPair();
    if (a === "cancel") {
      editing = null;
      return render();
    }
    if (a === "back") {
      detail = null;
      return render();
    }
    if (a === "tab" && detail) {
      detail = { ...detail, tab: t.dataset.tab as Tab, rel: "" };
      return render();
    }
    if (a === "run") {
      const at = Number(t.dataset.at);
      if (!openRuns.delete(at)) openRuns.add(at);
      return render();
    }
    // The form
    if (a === "step") return goStep(Number(t.dataset.step));
    if (a === "next") return goStep(step + 1);
    if (a === "prev") return goStep(step - 1);
    if (a === "rescan") return void ensureScan(true);
    if (a === "tree-toggle") return toggleTree(t.dataset.rel ?? "");
    if (a === "tree-mode") return setTreeMode(t.dataset.rel ?? "", t.dataset.mode as SyncMode);
    if (a === "only-diff") {
      tree.onlyDiff = !tree.onlyDiff;
      t.classList.toggle("on", tree.onlyDiff);
      t.setAttribute("aria-pressed", String(tree.onlyDiff));
      return drawTree();
    }
    if (a === "dir") return setDirection(t.dataset.dir as SyncPair["direction"]);
    if (a === "pick-local") return setBrowser(!(rb.open && rb.side === "local"), "local");
    if (a === "from-left" || a === "rb-system") return pickLocal(a);
    if (a === "pick-server") return serverMenu(t);
    if (a === "rb-go") return browseTo(t.dataset.key ?? "");
    if (a === "rb-up") return browseUp();
    if (a === "rb-buckets") return showBuckets();
    if (a === "rb-bucket") return pickBucket(t.dataset.key ?? "");
    if (a === "rb-done") return setBrowser(false);
    if (a === "rb-edit") return editServerPath();
    if (a === "rb-new") return newServerFolder();
    if (a === "rb-reload") return void loadBrowser(true);
    if (a === "rb-right") return fromRightPane();
    // Pairs
    if (!p) return;
    if (a === "toggle") {
      list = await invoke("sync_save", { pair: { ...p, enabled: (t as HTMLInputElement).checked } });
      return render();
    }
    if (a === "pair-menu") return pairMenu(t, p);
    if (a === "show-both") return (dlg().close(), void (await showBoth(p)));
    if (a === "edit") return editPair(p);
    if (a === "details") {
      detail = { id: p.id, tab: "overview", rel: "" };
      return render();
    }
    if (a === "all-versions") {
      detail = { id: p.id, tab: "versions", rel: "" };
      return render();
    }
    return act(a, p, t);
  } catch (e) {
    fail(e);
  }
}

// ---------- the pair form ----------

/** The form's step: 1 = the two folders (and that the server answers), 2 = how they compare and
 *  what syncs, 3 = the rules. Connection first, then the differences, then the rules. */
let step: 1 | 2 | 3 = 1;
const STEPS = [
  ["folder", "Folders", "Pick the folder on this computer and the one on the server"],
  ["compare", "Compare", "See what differs and choose what syncs"],
  ["sliders", "Rules", "Direction and when it runs"],
] as const;

function renderForm(body: HTMLElement, p: SyncPair) {
  const row = (ic: string, title: string, tip: string, control: string) =>
    `<label class="sy-row"><span class="sy-row-ic">${icon(ic)}</span><span class="sy-row-t">${title}</span>${help(tip)}<span class="spacer"></span>${control}</label>`;
  const sw = (name: string, on: boolean) =>
    `<input type="checkbox" class="switch" name="${name}"${on ? " checked" : ""} />`;
  body.innerHTML = `<form class="sy-form" id="sy-form" autocomplete="off">
    <input type="hidden" name="local" value="${esc(p.local)}" />
    <input type="hidden" name="account" value="${esc(p.account)}" />
    <input type="hidden" name="bucket" value="${esc(p.bucket)}" />
    <input type="hidden" name="prefix" value="${esc(p.prefix)}" />
    <input type="hidden" name="direction" value="${p.direction}" />
    <div class="sy-formtop">
      ${ib("cancel", "arrowLeft", "Back to the pairs")}
      <label class="sy-namebox" data-tip="Name (optional)"><input name="name" id="sy-name" value="${esc(p.name)}" placeholder="${esc(defaultName(p))}" spellcheck="false" aria-label="Name" />${icon("pencil")}</label>
      <ol class="sy-stepper">${STEPS.map(
        ([ic, l, tip], i) =>
          `<li data-step="${i + 1}"><button type="button" data-act="step" data-step="${i + 1}" data-tip="${tip}" aria-label="Step ${i + 1}: ${l}"><span class="sy-dot">${icon(ic)}</span><small>${l}</small></button></li>`,
      ).join("")}</ol>
    </div>

    <div class="sy-step" data-step="1">
      <div class="sy-ends" id="sy-ends">
        <div class="sy-endcard" id="sy-here"></div>
        <span class="sy-endsdir" id="sy-endsdir">${icon(DIRS[p.direction][1])}</span>
        <div class="sy-endcard" id="sy-there"></div>
      </div>
      <div class="sy-rb" id="sy-rb" hidden></div>
    </div>

    <div class="sy-step" data-step="2">
      <div id="sy-scan"></div>
      ${sec("tree", "What syncs", `<div class="sy-tree" id="sy-tree"></div>`, {
        tip: "Each row: Sync (both sides), Only on the server (the copy here goes to the Trash once the server copy is checked; it shows in the left pane with ☁), or Only on this computer (never uploaded; a server copy goes into Versions). A folder's choice applies to everything inside it.",
        tools: `<button type="button" class="ib${tree.onlyDiff ? " on" : ""}" data-act="only-diff" aria-pressed="${tree.onlyDiff}" data-tip="Only differences" aria-label="Only differences">${icon("filter")}</button>`,
      })}
      <label class="sy-skip">${icon("x")}<input name="skip" value="${esc(p.skip.join(", "))}" placeholder="Skip: *.tmp, node_modules" spellcheck="false" aria-label="Skip" />${help("Names or patterns never synced, comma-separated. With a slash they match from the top: build/*")}</label>
    </div>

    <div class="sy-step" data-step="3">
      ${sec(
        "swap",
        "Direction",
        `<div class="sy-dirs" role="radiogroup" aria-label="Direction">${(["both", "up", "down"] as const)
          .map(
            (d) =>
              `<button type="button" role="radio" class="sy-dirbtn" data-act="dir" data-dir="${d}" aria-checked="${p.direction === d}" data-tip="${DIRS[d][2]}">${icon(DIRS[d][1])}<small>${DIRS[d][0]}</small></button>`,
          )
          .join("")}</div>
        <div id="sy-first"></div>
        <div id="sy-keep"${p.direction === "up" ? "" : " hidden"}>${row("archive", "Keep on the server", "Files deleted or renamed here stay on the server, like a backup. Off: the server follows this computer, and what it deletes is kept in Versions for 30 days", sw("keep_on_server", p.keep_on_server))}</div>`,
        { tip: "Replaced or deleted files go to Versions for 30 days, on both sides." },
      )}
      ${sec(
        "clock",
        "When",
        `${row("bolt", "Changes here", "A few seconds after the last change on this computer", sw("on_change", p.on_change))}
        ${row("cloud", "Changes on the server", "Nextcloud: at once with its Client Push app, otherwise the folder is checked every 30 s", sw("on_server", p.on_server))}
        ${row("clock", "Every", "Minutes between full checks, which also pick up server changes · 0 = off", `<span class="sy-unit"><input type="number" name="every_min" min="0" max="1440" value="${p.every_min}" aria-label="Every … minutes" />min</span>`)}
        ${row("calendar", "Daily at", "Times like 08:00, 20:30 (this computer's time)", `<input name="at" value="${esc(p.at.join(", "))}" placeholder="08:00, 20:30" spellcheck="false" aria-label="Daily at" />`)}`,
        { tip: "Also when NoExplorer starts, and any time with Sync now." },
      )}
    </div>

    <div class="sy-formfoot">
      <button type="button" data-act="prev" id="sy-prev">${icon("arrowLeft")}Back</button>
      <span class="spacer"></span>
      <button type="button" class="primary" data-act="next" id="sy-next">Next${icon("arrowRight")}</button>
      <button type="submit" class="primary" id="sy-save">${icon("check")}${p.id ? "Save" : "Save and sync"}</button>
    </div>
  </form>`;
  const f = body.querySelector<HTMLFormElement>("#sy-form")!;
  (f.elements.namedItem("skip") as HTMLInputElement).onchange = () => step === 2 && ensureScan();
  // Enter in the name keeps the form open (it would submit it, even a step before the rules).
  $("sy-name").onkeydown = (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      (e.target as HTMLInputElement).blur();
    }
  };
  drawEnds();
  fillBuckets(p.bucket).then(foldersChanged);
  showStep();
}

/** Shows the current step and the buttons that fit it. */
function showStep() {
  const f = document.getElementById("sy-form") as HTMLFormElement | null;
  if (!f || !editing) return;
  f.querySelectorAll<HTMLElement>(".sy-step").forEach((el) => (el.hidden = Number(el.dataset.step) !== step));
  f.querySelectorAll<HTMLElement>(".sy-stepper li").forEach((el) => {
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
  $("sy-body").scrollTop = 0;
}

const formEl = () => document.getElementById("sy-form") as HTMLFormElement | null;
function setField(name: string, value: string) {
  const f = formEl();
  if (f) (f.elements.namedItem(name) as HTMLInputElement).value = value;
}

/** The two end cards on step 1: this computer's folder and the server's. */
function drawEnds() {
  const p = formPair();
  const here = document.getElementById("sy-here");
  const there = document.getElementById("sy-there");
  if (!p || !here || !there) return;
  const hereOpen = rb.open && rb.side === "local";
  const thereOpen = rb.open && rb.side === "server";
  here.classList.toggle("open", hereOpen);
  here.innerHTML = `<span class="sy-endlabel">${icon("laptop")}This computer</span>
    <button type="button" class="sy-endpick${p.local ? "" : " empty"}" data-act="pick-local" data-tip="${esc(p.local || "Choose a folder")}" aria-expanded="${hereOpen}">
      <span class="sy-endico">${icon(p.local ? "folder" : "plus")}</span>
      <span class="sy-endname"><b>${esc(p.local ? baseName(p.local) : "Choose a folder")}</b><small>${esc(p.local || "on this computer")}</small></span>
    </button>
    <span class="sy-endtools">${ib("from-left", "arrowLeft", "Use the folder the left pane shows")}</span>`;
  const prof = profileOf(p.account);
  there.classList.toggle("open", thereOpen);
  there.innerHTML = `<span class="sy-endlabel">${icon("cloud")}Server</span>
    <button type="button" class="sy-endpick${prof ? "" : " empty"}" data-act="pick-server" data-tip="${esc(prof ? "Change the server or its folder" : "Choose a server")}" aria-expanded="${thereOpen}">
      <span class="sy-endico">${icon(!prof ? "plus" : p.prefix ? "folder" : hasContainers(prof) ? "bucket" : "cloud")}</span>
      <span class="sy-endname"><b>${esc(!prof ? "Choose a server" : p.prefix ? baseName(p.prefix) : hasContainers(prof) ? p.bucket || "Choose a bucket" : "Top folder")}</b><small>${esc(prof ? serverPath(p) : "an account from Settings")}</small></span>
    </button>
    <span class="sy-endtools">${ib("rb-right", "arrowRight", "Use the folder the right pane shows")}</span>`;
  const name = document.getElementById("sy-name") as HTMLInputElement | null;
  if (name) name.placeholder = defaultName(p);
}

function setDirection(d: SyncPair["direction"]) {
  setField("direction", d);
  document
    .querySelectorAll<HTMLElement>(".sy-dirbtn")
    .forEach((b) => b.setAttribute("aria-checked", String(b.dataset.dir === d)));
  const end = document.getElementById("sy-endsdir");
  if (end) end.innerHTML = icon(DIRS[d][1]);
  const keep = document.getElementById("sy-keep");
  if (keep) keep.hidden = d !== "up";
  const p = formPair();
  const name = document.getElementById("sy-name") as HTMLInputElement | null;
  if (p && name) name.placeholder = defaultName(p);
  drawFirst();
}

/** The folder the left pane shows, or the system's folder picker (the panel's fallback, for places
 * the panel can't reach, like a network share that isn't mounted yet). */
async function pickLocal(a: string) {
  let dir: string | null = null;
  if (a === "from-left") dir = local.cwd ?? null;
  else
    dir = (await pickDir({
      directory: true,
      defaultPath: formPair()?.local || local.cwd || undefined,
      title: "Folder to sync",
    })) as string | null;
  if (!dir) return;
  setField("local", dir);
  foldersChanged();
}

// ---------- the folder pickers (step 1) ----------
//
// One panel under the cards, joined to the card it belongs to, for both ends. The Server card first
// asks which server (the accounts), then the panel shows the account's buckets (when it has them)
// and its folders. The This computer card opens it on this computer: the places of the left pane's
// "This computer" menu, then folders. The folder that's open is the one that syncs; Done closes it.

const rb = {
  side: "server" as "server" | "local",
  key: "",
  rows: [] as Item[],
  error: "",
  busy: false,
  editing: false,
  open: false,
  atBuckets: false,
  /** This computer: the last listing (crumbs, parent, places, cloud folders). */
  here: null as LocalListing | null,
};

const upOf = (prefix: string) => {
  const parts = prefix.split("/").filter(Boolean);
  parts.pop();
  return parts.length ? `${parts.join("/")}/` : "";
};

/** Opens or closes the panel, on the server's side or this computer's. */
function setBrowser(open: boolean, side = rb.side) {
  if (side !== rb.side) rb.key = "";
  rb.side = side;
  rb.open = open;
  rb.editing = false;
  const box = document.getElementById("sy-rb");
  if (box) box.hidden = !open;
  drawEnds();
  if (open) loadBrowser();
}

/** The listing is also the connection test: an error shows here, before anything is compared. */
async function loadBrowser(force = false) {
  const p = formPair();
  if (!p || !rb.open || !document.getElementById("sy-rb")) return;
  if (rb.side === "local") return loadHere(force);
  if (!p.account) return drawBrowser();
  if (rb.atBuckets) {
    rb.key = "";
    rb.error = "";
    rb.busy = !buckets.has(p.account);
    drawBrowser();
    if (force) buckets.delete(p.account);
    await fillBuckets(p.bucket);
    rb.busy = false;
    return drawBrowser();
  }
  const key = `${p.account}|${p.bucket}|${p.prefix}`;
  if (key !== rb.key || force) {
    rb.key = key;
    rb.busy = true;
    rb.error = "";
    drawBrowser();
    try {
      const rows = await invoke<Item[]>("list", { account: p.account, bucket: p.bucket, prefix: p.prefix });
      if (key !== rb.key) return;
      rb.rows = rows.filter((e) => e.dir && !e.name.startsWith(".")).sort((a, b) => a.name.localeCompare(b.name));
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
  box.hidden = !rb.open;
  if (!rb.open) return;
  box.classList.toggle("left", rb.side === "local");
  if (rb.side === "local") return drawHere(box, p);
  const prof = profileOf(p.account);
  const multi = !!prof && hasContainers(prof);
  const parts = p.prefix.split("/").filter(Boolean);
  const sep = `<span class="sy-crumbsep">${icon("chevRight")}</span>`;
  const crumb = (key: string, inner: string, tip = "") =>
    `<button type="button" class="sy-crumb" data-act="rb-go" data-key="${esc(key)}"${tip ? ` data-tip="${esc(tip)}"` : ""}>${inner}</button>`;
  const head = multi
    ? `<button type="button" class="sy-crumb" data-act="rb-buckets" data-tip="All buckets">${icon("bucket")}</button>${rb.atBuckets ? "" : `${sep}${crumb("", esc(p.bucket || "…"))}`}`
    : crumb("", icon("home"), "Top");
  const crumbs = rb.editing
    ? `<input class="sy-rb-path" id="sy-rb-path" value="${esc(p.prefix)}" placeholder="folder/sub-folder/" spellcheck="false" aria-label="Server folder path" />`
    : head +
      (rb.atBuckets ? "" : parts.map((n, i) => sep + crumb(`${parts.slice(0, i + 1).join("/")}/`, esc(n))).join(""));
  const line = (act: string, ic: string, name: string, key: string, on = false) =>
    `<button type="button" class="sy-rb-row${on ? " on" : ""}" data-act="${act}" data-key="${esc(key)}">${icon(ic)}<span>${esc(name)}</span>${icon("chevRight")}</button>`;
  const all = buckets.get(p.account) ?? [];
  const rows = rb.busy
    ? `<div class="sy-rb-msg"><span class="sy-spin">${icon("refresh")}</span>Connecting…</div>`
    : rb.atBuckets
      ? all.length
        ? all.map((b) => line("rb-bucket", "bucket", b.name, b.name, b.name === p.bucket)).join("")
        : `<div class="sy-rb-msg">${icon("bucket")}No buckets</div>`
      : rb.error === "new"
        ? `<div class="sy-rb-msg">${icon("plus")}New folder · made by the first sync</div>`
        : rb.error
          ? `<div class="sy-rb-msg err">${icon("alert")}<span>${esc(rb.error)}</span>${ib("rb-reload", "refresh", "Try again")}</div>`
          : rb.rows.length
            ? rb.rows.map((e) => line("rb-go", "folder", e.name.replace(/\/$/, ""), e.key)).join("")
            : `<div class="sy-rb-msg ok">${icon("check")}Connected · no folders inside</div>`;
  const top = !parts.length && (!multi || rb.atBuckets);
  box.innerHTML = `<div class="sy-rb-nav">
      ${ib("rb-up", "arrowUp", "Up one folder", top ? "disabled" : "")}
      <div class="sy-crumbs">${crumbs}</div>
      ${rb.atBuckets ? "" : `${ib("rb-edit", rb.editing ? "check" : "pencil", rb.editing ? "Go" : "Type a path")}${ib("rb-new", "folderPlus", "New folder here")}`}
      ${ib("rb-reload", "refresh", "Reload")}
    </div>
    <div class="sy-rb-list">${rows}</div>
    <div class="sy-rb-foot">
      ${
        rb.atBuckets
          ? `<span class="sy-rb-here">${icon("bucket")}<span>Pick a bucket</span></span>`
          : `<span class="sy-rb-here">${icon("check")}<span>Syncs with <b>${esc(serverPath(p))}</b></span>${help("The folder that's open is the one that syncs. A folder that isn't on the server yet is made by the first sync.")}</span>`
      }
      <button type="button" class="primary" data-act="rb-done"${rb.atBuckets ? " disabled" : ""}>${icon("check")}Done</button>
    </div>`;
  wirePath();
}

/** The typed path: Enter goes there, Escape goes back to the crumbs. */
function wirePath() {
  const path = document.getElementById("sy-rb-path") as HTMLInputElement | null;
  if (path) {
    path.focus();
    path.select();
    path.onkeydown = (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        editServerPath();
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        rb.editing = false;
        drawBrowser();
      }
    };
  }
}

/** Opens `key` in the browser; the open folder is the pair's server folder. */
function browseTo(key: string) {
  if (rb.side === "local") {
    if (key) setField("local", key);
    rb.editing = false;
    return foldersChanged();
  }
  const k = key.replace(/^\/+/, "");
  setField("prefix", k && !k.endsWith("/") ? `${k}/` : k);
  rb.editing = false;
  rb.atBuckets = false;
  foldersChanged();
}

/** Up: the parent folder, or the bucket list from a bucket's top. */
function browseUp() {
  const p = formPair();
  if (!p) return;
  if (rb.side === "local") return void (rb.here?.parent && browseTo(rb.here.parent));
  const prof = profileOf(p.account);
  if (!p.prefix && prof && hasContainers(prof)) return showBuckets();
  browseTo(upOf(p.prefix));
}

function showBuckets() {
  rb.atBuckets = true;
  rb.editing = false;
  loadBrowser();
}

function pickBucket(name: string) {
  setField("bucket", name);
  setField("prefix", "");
  rb.atBuckets = false;
  foldersChanged();
}

/** The pencil: type a path; again (or Enter) goes there. */
function editServerPath() {
  if (rb.editing) {
    const v = (document.getElementById("sy-rb-path") as HTMLInputElement | null)?.value.trim() ?? "";
    return browseTo(v);
  }
  rb.editing = true;
  drawBrowser();
}

async function newServerFolder() {
  if (rb.side === "local") return newLocalFolder();
  const p = formPair();
  if (!p?.account) return;
  const name = (await askText("New folder on the server"))?.trim();
  if (!name) return;
  try {
    await invoke("mkdir", { account: p.account, bucket: p.bucket, prefix: p.prefix, name });
    browseTo(`${p.prefix}${name.replace(/^\/+|\/+$/g, "")}/`);
  } catch (e) {
    fail(e);
  }
}

/** This computer: lists the pair's folder (Home when none yet); opening it makes it the pair's. */
async function loadHere(force: boolean) {
  const p = formPair()!;
  const key = `L|${p.local}`;
  if (key !== rb.key || force) {
    rb.key = key;
    rb.busy = true;
    rb.error = "";
    drawBrowser();
    try {
      const l = await invoke<LocalListing>("list_local", { path: p.local || null, hidden: false });
      if (key !== rb.key) return;
      rb.here = l;
      rb.rows = l.entries.filter((e) => e.dir).sort((a, b) => a.name.localeCompare(b.name));
      if (!p.local) {
        setField("local", l.path);
        rb.key = `L|${l.path}`;
        drawEnds();
        resetTree();
      }
    } catch (e) {
      if (key !== rb.key) return;
      rb.rows = [];
      rb.error = String(e);
    }
    rb.busy = false;
  }
  drawBrowser();
}

/** The service an online-only cloud folder at or above `path` belongs to ("OneDrive"), if any. */
function cloudOf(path: string) {
  const norm = (x: string) => x.replace(/\\/g, "/").replace(/\/+$/, "");
  const here = norm(path);
  const r = (rb.here?.roots ?? []).find(
    (r) => placeOf(r).cloud && (here === norm(r.path) || here.startsWith(`${norm(r.path)}/`)),
  );
  return r ? placeOf(r).label : "";
}

function drawHere(box: HTMLElement, p: SyncPair) {
  const l = rb.here;
  const norm = (x: string) => x.replace(/\\/g, "/").replace(/\/+$/, "");
  const at = norm(p.local);
  const sep = `<span class="sy-crumbsep">${icon("chevRight")}</span>`;
  const crumbs = rb.editing
    ? `<input class="sy-rb-path" id="sy-rb-path" value="${esc(p.local)}" placeholder="/Users/you/Folder" spellcheck="false" aria-label="Folder path on this computer" />`
    : (l?.crumbs ?? [])
        .map(
          (c, i) =>
            `${i ? sep : ""}<button type="button" class="sy-crumb" data-act="rb-go" data-key="${esc(c.path)}">${i || c.name.trim() ? esc(c.name) : icon("drive")}</button>`,
        )
        .join("");
  // Places: Favorites, then the "This computer" menu's places (Home, common folders, disks, cloud).
  const places = [
    ...favoritesMenuItems("local", () => {}).map((f) => ({ label: f.label, icon: "star", path: f.sub })),
    ...(l?.roots ?? []).map((r) => ({ ...placeOf(r), path: r.path })),
  ]
    .map(
      (x) =>
        `<button type="button" class="sy-place${norm(x.path) === at ? " on" : ""}" data-act="rb-go" data-key="${esc(x.path)}" data-tip="${esc(x.path)}">${icon(x.icon)}<span>${esc(x.label)}</span></button>`,
    )
    .join("");
  const cloud = l?.cloud ?? {};
  const rows = rb.busy
    ? `<div class="sy-rb-msg"><span class="sy-spin">${icon("refresh")}</span>Loading…</div>`
    : rb.error
      ? `<div class="sy-rb-msg err">${icon("alert")}<span>${esc(rb.error)}</span>${ib("rb-reload", "refresh", "Try again")}</div>`
      : rb.rows.length
        ? rb.rows
            .map(
              (e) =>
                `<button type="button" class="sy-rb-row" data-act="rb-go" data-key="${esc(e.key)}">${icon(cloud[e.key] ? "cloud" : "folder")}<span>${esc(e.name)}</span>${cloud[e.key] ? `<small class="sy-rb-tag">${esc(cloud[e.key])}</small>` : ""}${icon("chevRight")}</button>`,
            )
            .join("")
        : `<div class="sy-rb-msg ok">${icon("check")}No folders inside</div>`;
  const inCloud = p.local ? cloudOf(p.local) : "";
  box.innerHTML = `<div class="sy-rb-nav">
      ${ib("rb-up", "arrowUp", "Up one folder", l?.parent ? "" : "disabled")}
      <div class="sy-crumbs">${crumbs}</div>
      ${ib("rb-edit", rb.editing ? "check" : "pencil", rb.editing ? "Go" : "Type a path")}${ib("rb-new", "folderPlus", "New folder here")}
      ${ib("rb-reload", "refresh", "Reload")}
      ${ib("rb-system", "external", "Choose with the system's folder picker (network shares, other places)")}
    </div>
    <div class="sy-places">${places}</div>
    <div class="sy-rb-list">${rows}</div>
    <div class="sy-rb-foot">
      ${
        inCloud
          ? `<span class="sy-rb-here warn">${icon("cloud")}<span>In <b>${esc(inCloud)}</b>: files that are only online get downloaded to sync</span>${help("This folder is inside an online-only cloud folder. Syncing it reads every file, so the cloud app downloads the ones that are only online. Pick a folder outside it to keep the space.")}</span>`
          : `<span class="sy-rb-here">${icon("check")}<span>Syncs <b>${esc(p.local || "…")}</b></span>${help("The folder that's open is the one that syncs.")}</span>`
      }
      <button type="button" class="primary" data-act="rb-done">${icon("check")}Done</button>
    </div>`;
  wirePath();
}

async function newLocalFolder() {
  const p = formPair();
  if (!p?.local) return;
  const name = (await askText("New folder on this computer"))?.trim();
  if (!name) return;
  try {
    await invoke("mkdir_local", { path: p.local, name });
    const sep = p.local.includes("\\") && !p.local.includes("/") ? "\\" : "/";
    browseTo(`${p.local.replace(/[\\/]+$/, "")}${sep}${name}`);
  } catch (e) {
    fail(e);
  }
}

function fromRightPane() {
  const view = remote.profile() ? remote : remotes.find((v) => v.profile());
  if (!view) return toast("Open a remote folder on the right first", true);
  setField("account", view.account);
  setField("prefix", view.cwd);
  rb.atBuckets = false;
  fillBuckets(view.bucket).then(foldersChanged);
}

/** The Server card: which server first; the panel then opens on its buckets or folders. */
function serverMenu(anchor: HTMLElement) {
  const profiles = app.settings.profiles;
  if (!profiles.length) return toast("Add an account first (Settings → Accounts)", true);
  const cur = formPair()?.account;
  const items: PopItem[] = [{ header: "Server" }];
  for (const x of profiles)
    items.push({
      label: x.name,
      icon: "cloud",
      iconClass: "acct-ico",
      checked: x.id === cur,
      run: () => {
        if (x.id === cur) return setBrowser(true, "server");
        setField("account", x.id);
        setField("bucket", "");
        setField("prefix", "");
        rb.atBuckets = hasContainers(x);
        rb.key = "";
        fillBuckets("").then(() => {
          foldersChanged();
          setBrowser(true, "server");
        });
      },
    });
  if (rb.open && rb.side === "server")
    items.push({ sep: true }, { label: "Close the folder list", icon: "x", run: () => setBrowser(false) });
  openMenu(anchor, items, { width: 280, search: profiles.length > 8 ? "Find an account" : undefined });
}

/** Any folder changed: the cards and the browser follow, the comparison is out of date. */
function foldersChanged() {
  drawEnds();
  loadBrowser();
  resetTree();
}

const buckets = new Map<string, BucketInfo[]>();

/** Buckets of the chosen account; one-root providers always use their one root. */
async function fillBuckets(want: string) {
  const id = formPair()?.account ?? "";
  const prof = profileOf(id);
  if (!prof) return;
  try {
    if (!buckets.has(id)) buckets.set(id, await invoke<BucketInfo[]>("list_buckets", { account: id }));
  } catch (e) {
    return fail(e);
  }
  if (formPair()?.account !== id) return; // changed meanwhile
  const all = buckets.get(id)!;
  // Without containers the account has one root: always that, never a stale saved bucket name.
  setField("bucket", hasContainers(prof) ? want || prof.bucket || all[0]?.name || "" : (all[0]?.name ?? ""));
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
    keep_on_server: (f.elements.namedItem("keep_on_server") as HTMLInputElement).checked,
    skip: val("skip")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean),
  };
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
  const prof = profileOf(p.account);
  return `${baseName(p.local) || "Folder"} ${ARROW[p.direction]} ${prof?.name ?? "server"}${p.prefix ? `/${baseName(p.prefix)}` : ""}`;
};

/** A new pair, starting from the folders the panes show (all of it can be changed in the form). */
function newPair(draw = true) {
  step = 1;
  rb.key = "";
  rb.editing = false;
  rb.open = false;
  rb.atBuckets = false;
  detail = null;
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
    keep_on_server: false,
    skip: [],
    modes: {},
  };
  if (draw) render();
}

/** Opens the Sync folders window. */
export async function openSync() {
  editing = null;
  detail = null;
  await refresh();
  render();
  showDlg();
}

/** Opens the window with the focus on the dialog itself (WebKit and Chromium otherwise pick the
 *  first control, the header's [?], and its tooltip flashed up). */
function showDlg() {
  const d = dlg();
  if (!d.open) d.showModal();
  d.focus();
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
/** Backup pairs (an experiment until 0.4.50) were one-way sync pairs run by hand: each one still in
 *  this device's storage becomes a pair that sends this computer → server and keeps what's deleted
 *  here on the server, with no automatic runs (Sync now runs it). Sync folders is switched on when at least one moves, so they stay in reach.
 *  Ones that can't move yet (folder or account gone) stay stored and are tried at the next start. */
async function adoptBackupPairs() {
  const KEY = "backup-pairs";
  let old: { name?: string; local?: string; account?: string; bucket?: string; prefix?: string }[];
  try {
    old = JSON.parse(localStorage.getItem(KEY) ?? "[]");
  } catch {
    old = [];
  }
  if (!Array.isArray(old) || !old.length) return;
  const left: typeof old = [];
  let moved = 0;
  for (const b of old) {
    const pair: SyncPair = {
      id: "",
      name: b.name || "",
      local: b.local || "",
      account: b.account || "",
      bucket: b.bucket || "",
      prefix: b.prefix || "",
      enabled: true,
      on_change: false,
      on_server: false,
      every_min: 0,
      at: [],
      direction: "up",
      keep_on_server: true,
      skip: [],
      modes: {},
    };
    pair.name ||= defaultName(pair);
    try {
      if (!app.settings.profiles.some((a) => a.id === pair.account)) throw new Error("account removed");
      list = await invoke<SyncPairView[]>("sync_save", { pair });
      moved++;
    } catch {
      left.push(b);
    }
  }
  try {
    if (left.length) localStorage.setItem(KEY, JSON.stringify(left));
    else localStorage.removeItem(KEY);
  } catch {
    /* storage unavailable: they'd move again, harmless but duplicated; nothing better to do */
  }
  if (!moved) return;
  if (!exp("sync")) {
    const g = app.settings.general;
    try {
      app.settings = await invoke<Settings>("save_general", {
        general: { ...g, experimental: { ...g.experimental, sync: true } },
      });
      window.dispatchEvent(new Event("experimental"));
    } catch (e) {
      fail(e);
    }
  }
  toast(
    `Backup pairs are now Sync folders: ${plural(moved, "pair")} moved (this computer → server, run with Sync now)`,
  );
}

export function setupSync() {
  dlg();
  paneHooks.syncBadge = badge;
  paneHooks.crumbs = markCrumbs;
  // Right-click a synced level in the path bar: its pair's details (a click still goes there).
  document.addEventListener(
    "contextmenu",
    (ev) => {
      const c = (ev.target as Element).closest<HTMLElement>(".crumb.synced[data-pair]");
      if (!c) return;
      ev.preventDefault();
      ev.stopPropagation();
      openMenu(c, [{ label: "Sync details…", icon: "syncFolder", run: () => openPair(c.dataset.pair!) }]);
    },
    true,
  );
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
  listenHere("tray-open-sync", () => openSync());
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
  window.addEventListener("settings-loaded", () => void adoptBackupPairs(), { once: true });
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
    if (n > before) toast(`Sync: ${plural(n, "deletion")} to confirm (Sync folders)`);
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

/** One file in a list: icon, name (its folder in the tooltip), a short line and buttons. */
function fileRow(rel: string, why: string, o: { ic?: string; tone?: string; actions?: string; tip?: string } = {}) {
  return `<li class="sy-file${o.tone ? ` t-${o.tone}` : ""}">
    <span class="sy-file-ic"${o.tip ? ` data-tip="${esc(o.tip)}"` : ""}>${icon(o.ic ?? "doc")}</span>
    <span class="sy-file-t" data-tip="${esc(rel)}"><b>${esc(fileOf(rel))}</b><small>${esc(why)}</small></span>
    ${o.actions ? `<span class="sy-file-act">${o.actions}</span>` : ""}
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
    `<button type="button" role="tab" class="sy-tab${d.tab === t ? " on" : ""}" aria-selected="${d.tab === t}" data-act="tab" data-tab="${t}" data-id="${p.id}">${icon(ic)}<span>${label}</span>${n ? `<span class="sy-n${bad ? " bad" : ""}">${n.toLocaleString()}</span>` : ""}</button>`;
  const busy = p.running ? " disabled" : "";
  body.innerHTML = `<div class="sy-formtop">
      ${ib("back", "arrowLeft", "All pairs")}
      <b>${esc(p.name)}</b>
    </div>
    <div class="sy-hero s-${st.kind}">
      <span class="sy-ring big">${icon(STATUS_ICON[st.kind])}</span>
      <div class="sy-hero-t"><b>${esc(st.title)}</b><small>${esc(st.sub)}</small>${route(p)}</div>
    </div>
    <div class="sy-tabs" role="tablist">${tab("overview", "gauge", "Overview")}${tab("problems", "alert", "Problems", problems, true)}${tab("activity", "history", "Activity")}${tab("versions", "archive", "Versions", p.versions)}</div>
    <div class="sy-tabbody" id="sy-tab"></div>
    <div class="sy-formfoot sy-detailfoot">
      <button type="button" class="danger subtle" data-act="remove" data-id="${p.id}">${icon("trash")}Remove pair</button>
      <span class="spacer"></span>
      <button type="button" data-act="show-both" data-id="${p.id}" data-tip="Open the folder here on the left and the server folder on the right">${icon("folder")}Show folders</button>
      <button type="button" data-act="edit" data-id="${p.id}">${icon("pencil")}Edit</button>
      <button type="button" data-act="verify" data-id="${p.id}" data-tip="Compare every file on both sides without changing anything"${busy}>${icon("shield")}Verify</button>
      <button type="button" class="primary" data-act="now" data-id="${p.id}"${busy}>${icon("refresh")}Sync now</button>
    </div>`;
  const el = $("sy-tab");
  if (d.tab === "overview") el.innerHTML = overview(p, status);
  else if (d.tab === "problems") el.innerHTML = problemsTab(p, status);
  else if (d.tab === "activity") el.innerHTML = activity(p, status.runs);
  else await renderVersions(el, { id: p.id, rel: d.rel });
}

function overview(p: SyncPairView, s: SyncStatus) {
  const c = s.check;
  const stats = [
    stat("check", s.files, "in sync", { cls: "ok" }),
    stat("cloud", p.cloud, "only on the server"),
    stat("laptop", c ? c.only_here : "–", "only on this computer"),
    stat("alert", s.issues.length, "failed", { cls: s.issues.length ? "err" : "" }),
    stat("trash", p.pending.length, "deletions to confirm", { cls: p.pending.length ? "err" : "" }),
    stat("archive", p.versions, "versions kept"),
  ].join("");
  const bad = c ? c.problems.length + c.more : 0;
  const check = c
    ? sec(
        "shield",
        "Last check",
        `<div class="sy-bar">
          <i class="h" style="flex:${c.by_hash}" data-tip="${c.by_hash.toLocaleString()} confirmed by checksum"></i><i class="t" style="flex:${c.by_stamp}" data-tip="${c.by_stamp.toLocaleString()} by size and time"></i><i class="x" style="flex:${bad}" data-tip="${bad.toLocaleString()} not in sync"></i>
        </div>
        <div class="sy-legend">
          <span data-tip="The file here was read and matches the server's hash"><i class="h"></i>${icon("shield")}${c.by_hash.toLocaleString()}</span>
          <span data-tip="The server gives no hash for these; size and time match the last transfer"><i class="t"></i>${icon("clock")}${c.by_stamp.toLocaleString()}</span>
          <span data-tip="Not in sync"><i class="x"></i>${icon("alert")}${bad.toLocaleString()}</span>
          ${c.only_server ? `<span data-tip="Kept only on the server">${icon("cloud")}${c.only_server.toLocaleString()}</span>` : ""}
          ${c.only_here ? `<span data-tip="Kept only on this computer">${icon("laptop")}${c.only_here.toLocaleString()}</span>` : ""}
          ${c.one_way ? `<span data-tip="Left alone by the one-way rule">${icon("arrowRight")}${c.one_way.toLocaleString()}</span>` : ""}
        </div>`,
        {
          tip: "Verify compares every file on both sides without changing anything. Where the server gives a checksum, the file here is read and checked against it.",
          tools: `<small class="sy-when">${esc(when(c.at))} · ${secs(c.ms)}</small>`,
        },
      )
    : sec(
        "shield",
        "Not verified yet",
        `<button type="button" data-act="verify" data-id="${p.id}"${p.running ? " disabled" : ""}>${icon("shield")}Verify now</button>`,
        {
          tip: "Verify compares every file on both sides without changing anything. Where the server gives a checksum, the file here is read and checked against it.",
        },
      );
  const last = s.runs[0];
  return `<div class="sy-stats">${stats}</div>
    ${check}
    ${sec(
      "history",
      "Last run",
      `<div class="sy-lastrun"><span class="${last && !last.ok ? "sy-err" : ""}">${last ? esc(last.text) : "Never run"}</span>${triggers(p)}</div>`,
      {
        tools: last
          ? `<small class="sy-when" data-tip="${last.full ? "Whole folder compared" : "Only changes here"}">${esc(when(last.quiet ? last.quiet_at : last.at))}</small>`
          : "",
      },
    )}`;
}

function problemsTab(p: SyncPairView, s: SyncStatus) {
  const busy = p.running ? " disabled" : "";
  const parts: string[] = [];
  if (p.pending.length)
    parts.push(
      sec(
        "trash",
        `${plural(p.pending.length, "deletion")} to confirm`,
        `<ul class="sy-files">${p.pending
          .slice(0, 50)
          .map((x) =>
            fileRow(x.rel, `${x.side === "remote" ? "Deleted here" : "Deleted on the server"} · ${fmtSize(x.size)}`, {
              ic: x.side === "remote" ? "laptop" : "cloud",
              tone: "err",
              tip: x.side === "remote" ? "Deleted here, still on the server" : "Deleted on the server, still here",
            }),
          )
          .join("")}${p.pending.length > 50 ? `<li class="sy-more">+ ${p.pending.length - 50} more</li>` : ""}</ul>
        <div class="sy-btns">
          <button type="button" class="danger" data-act="delete" data-id="${p.id}">${icon("trash")}Delete on the other side</button>
          <button type="button" data-act="keep" data-id="${p.id}">${icon("history")}Copy them back</button>
        </div>`,
        {
          cls: "err",
          tip: "This many deleted at once usually means a disk or folder went missing, so they wait for you. Deleted copies are kept in Versions for 30 days.",
        },
      ),
    );
  if (s.issues.length)
    parts.push(
      sec(
        "alert",
        `${plural(s.issues.length, "file")} failed`,
        `<ul class="sy-files">${s.issues
          .map((i) =>
            fileRow(i.rel, `${i.error} · ${i.tries > 1 ? `${i.tries} tries since ${when(i.since)}` : when(i.at)}`, {
              ic: "alert",
              tone: "err",
              tip: `Couldn't ${i.what}`,
              actions: ib("reveal", "folder", "Show in its folder", `data-id="${p.id}" data-rel="${esc(i.rel)}"`),
            }),
          )
          .join("")}</ul>`,
        {
          cls: "err",
          tip: "Failed files are tried again after 1, 4 and 16 minutes, and by every run.",
          tools: ib("now", "refresh", "Try again now", `data-id="${p.id}"${busy}`),
        },
      ),
    );
  const c = s.check;
  if (c?.problems.length) {
    const differs = c.problems.filter((x) => x.kind === "differs").length;
    const stale = (p.changed ?? 0) > c.at;
    parts.push(
      sec(
        "shield",
        "Found by the check",
        `${stale ? `<div class="sy-stale">${icon("info")}<span>Synced since this check</span>${ib("verify", "refresh", "Check again", `data-id="${p.id}"${busy}`)}</div>` : ""}
        <ul class="sy-files">${c.problems
          .map((x) => {
            const [label, tone] = KIND[x.kind] ?? [x.kind, ""];
            return fileRow(x.rel, `${label} · ${x.detail}`, {
              ic: tone === "err" ? "alert" : "clock",
              tone,
              actions:
                x.kind === "differs"
                  ? ib(
                      "repair",
                      "check",
                      "Fix: compare again and keep the newer copy",
                      `data-id="${p.id}" data-rel="${esc(x.rel)}"`,
                    )
                  : "",
            });
          })
          .join("")}${c.more ? `<li class="sy-more">+ ${c.more} more</li>` : ""}</ul>
        ${differs > 1 ? `<div class="sy-btns"><button type="button" class="primary" data-act="repair-all" data-id="${p.id}">${icon("check")}Fix all ${differs}</button></div>` : ""}`,
        {
          cls: "warn",
          tip: "“Not synced yet” goes with the next run. “Content differs” means a copy changed without its size or time changing (a disk or server problem): Fix compares the two again and keeps the newer; the other goes into Versions.",
          tools: `<small class="sy-when">${esc(when(c.at))}</small>${ib("verify", "shield", "Check again", `data-id="${p.id}"${busy}`)}`,
        },
      ),
    );
  }
  return parts.length
    ? parts.join("")
    : `<div class="sy-allgood"><span>${icon("check")}</span><b>Nothing needs you</b>${help(s.check ? "Every file the last check saw is in sync." : "Verify checks every file.")}</div>`;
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
              return fileRow(i.rel, `${label}${detail ? `: ${detail}` : ""}`, { ic, tone, tip: label });
            })
            .join("")}${r.more ? `<li class="sy-more">+ ${r.more} more</li>` : ""}</ul>`
        : "";
      const info = `${new Date(r.at).toLocaleString()} · ${r.full ? "whole folder" : "changes here"} · ${secs(r.ms)}${r.quiet ? ` · then ${plural(r.quiet, "check")} with nothing to do, last ${when(r.quiet_at)}` : ""}`;
      return `<li class="sy-run ${r.ok ? (moved ? "moved" : "quiet") : "bad"}">
        <span class="sy-run-dot">${icon(r.ok ? (moved ? "refresh" : "check") : "alert")}</span>
        <div class="sy-run-body">
          <button type="button" class="sy-runhead" data-act="run" data-at="${r.at}" data-id="${p.id}"${n ? ` aria-expanded="${open}"` : " disabled"}>
            <span class="sy-runtext"><b>${esc(r.text)}</b><small data-tip="${esc(info)}">${esc(when(r.at))}${r.quiet ? ` · +${r.quiet}` : ""}</small></span>
            ${n ? `<span class="sy-n">${n.toLocaleString()}</span>${icon(open ? "chevDown" : "chevRight")}` : ""}
          </button>${items}
        </div>
      </li>`;
    })
    .join("")}</ol>`;
}

// ---------- Versions ----------

const WHY: Record<SyncVersion["why"], string> = {
  replaced: "Replaced",
  deleted: "Deleted",
  conflict: "Edited on both sides",
  "only here": "Server copy (kept only here)",
};

async function renderVersions(el: HTMLElement, v: { id: string; rel: string }) {
  el.innerHTML = `<div class="sy-vhead">${
    v.rel
      ? `<span class="sy-filter">${icon("filter")}<code>${esc(v.rel)}</code>${ib("all-versions", "x", "Show all", `data-id="${esc(v.id)}"`)}</span>`
      : ""
  }<span class="spacer"></span>${help("Versions are kept for 30 days. On this computer they are compressed (at most 2 GB per pair); on the server they are moved into the pair's hidden .noexplorer-versions folder.")}</div>
    <ul class="sy-files sy-vlist" id="sy-vlist"><li class="sy-more">Loading…</li></ul>`;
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
          fileRow(x.rel, `${WHY[x.why] ?? x.why} · ${when(x.at)} · ${fmtSize(x.size)}`, {
            ic: x.place === "here" ? "laptop" : "cloud",
            tip: x.place === "here" ? "Kept on this computer" : "Kept on the server",
            actions: ib("restore", "history", "Restore", `data-id="${esc(v.id)}" data-v="${esc(x.id)}"`),
          }),
        )
        .join("")
    : `<li class="sy-allgood idle"><span>${icon("archive")}</span><b>No versions${v.rel ? " of this" : ""} yet</b>${help("When a sync replaces or deletes something, the old copy shows up here.")}</li>`;
}

/** Opens the Versions list of a pair (or of one file or folder in it). */
export async function openVersions(id: string, rel = "") {
  editing = null;
  detail = { id, tab: "versions", rel };
  await refresh();
  render();
  showDlg();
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
const MODES: [SyncMode, string, string][] = [
  ["sync", "Sync", "syncFolder"],
  ["server", "Only on the server", "cloud"],
  ["local", "Only on this computer", "laptop"],
];

/** The pair as the form shows it (folders may have changed since it opened). */
function formPair(): SyncPair | null {
  const f = formEl();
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
  const tip =
    "Both folders are listed and compared; nothing is copied until you save. “Different” means both sides have the file with other content; the newer edit wins unless the direction says otherwise.";
  if (scan.busy) {
    box.innerHTML = sec("compare", "Comparing…", `<div class="sy-loadbar"></div>`, { tip });
    return;
  }
  if (scan.error) {
    box.innerHTML = sec(
      "alert",
      "Couldn't compare",
      `<p class="sy-errline">${esc(scan.error)}</p>
      <div class="sy-btns"><button type="button" data-act="step" data-step="1">${icon("arrowLeft")}Folders</button><button type="button" data-act="rescan">${icon("refresh")}Try again</button></div>`,
      { cls: "err" },
    );
    return;
  }
  if (!d) return void (box.innerHTML = "");
  const total = d.here + d.server + d.differ + d.same;
  box.innerHTML = sec(
    "compare",
    "Compare",
    `<div class="sy-stats sy-stats4">
      ${stat("check", d.same, "the same", { cls: "ok" })}
      ${stat("laptop", d.here, "only on this computer", { cls: "here", sub: fmtSize(d.here_bytes), short: `here · ${fmtSize(d.here_bytes)}` })}
      ${stat("cloud", d.server, "only on the server", { cls: "server", sub: fmtSize(d.server_bytes), short: `server · ${fmtSize(d.server_bytes)}` })}
      ${stat("compare", d.differ, "different", { cls: d.differ ? "warn" : "", sub: d.differ ? `${d.here_newer} newer here, ${d.differ - d.here_newer} newer on the server` : "" })}
    </div>`,
    {
      tip,
      tools: `<small class="sy-when">${plural(total, "file")}</small>${ib("rescan", "refresh", "Compare again")}`,
    },
  );
}

/** Step 3: what the first sync will do with the differences, by direction. */
function drawFirst() {
  const box = document.getElementById("sy-first");
  const p = formPair();
  if (!box || !p) return;
  const d = scan.key === scanKey(p) ? scan.diff : null;
  if (!d) return void (box.innerHTML = "");
  const up = p.direction !== "down";
  const down = p.direction !== "up";
  const line = (ic: string, text: string, tip: string) =>
    `<span class="sy-firstline" data-tip="${esc(tip)}">${icon(ic)}${text}</span>`;
  const lines = [
    d.here &&
      (up
        ? line(
            "arrowRight",
            `<b>${d.here.toLocaleString()}</b> ${fmtSize(d.here_bytes)}`,
            `${plural(d.here, "file")} uploaded`,
          )
        : line("laptop", `<b>${d.here.toLocaleString()}</b>`, `${plural(d.here, "file")} only here, left alone`)),
    d.server &&
      (down
        ? line(
            "arrowLeft",
            `<b>${d.server.toLocaleString()}</b> ${fmtSize(d.server_bytes)}`,
            `${plural(d.server, "file")} downloaded`,
          )
        : line(
            "cloud",
            `<b>${d.server.toLocaleString()}</b>`,
            `${plural(d.server, "file")} only on the server, left alone`,
          )),
    d.differ &&
      line(
        "compare",
        `<b>${d.differ.toLocaleString()}</b>`,
        p.direction === "both"
          ? `${plural(d.differ, "different file")}: the newer copy wins (${d.here_newer} from here, ${d.differ - d.here_newer} from the server); the other goes to Versions`
          : `${plural(d.differ, "different file")}: ${up ? "this computer's" : "the server's"} copy wins; the other goes to Versions`,
      ),
    d.same && line("check", `<b>${d.same.toLocaleString()}</b>`, `${plural(d.same, "file")} already the same`),
  ].filter(Boolean);
  box.innerHTML = `<div class="sy-first"><span class="sy-firstlabel" data-tip="What the first sync does">${icon("play")}</span>${lines.join("") || "<small>Nothing to do</small>"}</div>`;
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

/** A row's differences as small icon chips (a folder: everything inside it). */
function diffChips(r: SyncTreeRow) {
  const d = r.diff;
  const chip = (n: number, cls: string, ic: string, tip: string) =>
    `<small class="sy-d ${cls}" data-tip="${esc(tip)}">${icon(ic)}${r.dir ? n.toLocaleString() : ""}</small>`;
  if (!r.dir)
    return d.here
      ? chip(1, "here", "laptop", "Only on this computer")
      : d.server
        ? chip(1, "server", "cloud", "Only on the server")
        : d.differ
          ? chip(1, "differ", "compare", d.here_newer ? "Different · newer here" : "Different · newer on the server")
          : "";
  return (
    (d.here ? chip(d.here, "here", "laptop", `${plural(d.here, "file")} only on this computer`) : "") +
    (d.server ? chip(d.server, "server", "cloud", `${plural(d.server, "file")} only on the server`) : "") +
    (d.differ ? chip(d.differ, "differ", "compare", `${plural(d.differ, "file")} different`) : "") +
    (d.here + d.server + d.differ ? "" : `<small class="sy-d same" data-tip="All the same">${icon("check")}</small>`)
  );
}

function drawTree() {
  const box = document.getElementById("sy-tree");
  if (!box || !editing) return;
  const p = formPair();
  if (!p?.local || !p.account) {
    box.innerHTML = `<p class="sy-t-msg">Choose both folders first</p>`;
    return;
  }
  if (!scan.diff) {
    box.innerHTML = `<p class="sy-t-msg">${scan.busy ? "Comparing…" : "—"}</p>`;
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
            `<button type="button" class="${m === mode ? "on" : ""}" data-act="tree-mode" data-rel="${esc(r.rel)}" data-mode="${m}" data-tip="${by ? `Follows “${esc(by)}”` : l}" aria-label="${l}: ${name}" aria-pressed="${m === mode}"${by ? " disabled" : ""}>${icon(ic)}</button>`,
        ).join("");
        return `<div class="sy-t-row${set ? " set" : ""}${by ? " locked" : ""} m-${mode}" style="--d:${depth}">
          ${r.dir ? `<button type="button" class="sy-t-caret" data-act="tree-toggle" data-rel="${esc(r.rel)}" aria-label="${open ? "Close" : "Open"} ${name}">${icon(open ? "chevDown" : "chevRight")}</button>` : `<span class="sy-t-caret"></span>`}
          <span class="sy-t-name">${icon(r.dir ? "folder" : "doc")}<span data-tip="${esc(r.rel)}">${name}</span>${diffChips(r)}${by ? `<small class="sy-t-lock" data-tip="“${esc(by)}” decides for everything inside it">${icon("lock")}</small>` : ""}</span>
          <span class="sy-seg" role="group" aria-label="Where ${name} lives">${seg}</span>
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

// ---------- in the panes: badges on the pairs' folders, the path bar chip ----------

const remoteKey = (k: string) => norm(k).replace(/^\/+/, "");

/** The pair whose top folder this is: a path on the left, account + bucket + key in a remote view. */
function rootPair(pane: Pane, key: string) {
  if (!exp("sync")) return null;
  return (
    list.find((p) =>
      pane.isRemote
        ? p.account === pane.account && p.bucket === pane.bucket && remoteKey(p.prefix) === remoteKey(key)
        : norm(p.local) === norm(key),
    ) ?? null
  );
}

/** State, words and icon for the panes (paused pairs are off, whatever their last run said). */
function paneState(p: SyncPairView) {
  if (!p.enabled) return { kind: "off", title: "Paused", sub: "", ic: "pause" };
  const s = statusOf(p);
  return { ...s, ic: STATUS_ICON[s.kind] };
}

const DIR_WORDS = { both: "⇄", up: "→ server", down: "← server" };

function badge(pane: Pane, e: Item) {
  const p = rootPair(pane, e.key);
  if (!p) return "";
  const s = paneState(p);
  const other = pane.isRemote ? `this computer (${p.local})` : "the server";
  const tip = `Sync pair “${p.name}” with ${other} · ${s.title}${s.sub ? ` · ${s.sub}` : ""}`;
  return `<i class="ico-sync k-${s.kind}" title="${esc(tip)}">${icon(s.ic)}</i>`;
}

/** The path bar: each level that is a pair's folder is tinted with the pair's state (P3, P6). */
function markCrumbs(pane: Pane) {
  for (const c of pane.el.querySelectorAll<HTMLElement>(".crumb[data-p]")) {
    c.classList.remove("synced", "k-ok", "k-warn", "k-err", "k-busy", "k-off");
    c.dataset.path ??= c.title;
    const p = pane.search ? null : rootPair(pane, c.dataset.p!);
    if (!p) {
      delete c.dataset.pair;
      c.title = c.dataset.path;
      c.removeAttribute("aria-label");
      continue;
    }
    const s = paneState(p);
    const other = pane.isRemote ? `this computer (${p.local})` : "the server";
    c.classList.add("synced", `k-${s.kind}`);
    c.dataset.pair = p.id;
    c.title = `Synced by “${p.name}” (${DIR_WORDS[p.direction]}) with ${other}: ${s.title}${s.sub ? ` · ${s.sub}` : ""}. Right-click for sync details.`;
    c.setAttribute("aria-label", `${c.textContent}, synced: ${s.title}`);
  }
}

let painted = "";
/** Badges and chips follow the pairs' state: after every refresh or save, only when it changed. */
function paintPanes() {
  const sig = exp("sync")
    ? JSON.stringify(list.map((p) => [p.id, p.name, p.local, p.account, p.bucket, p.prefix, p.direction, paneState(p)]))
    : "";
  if (sig === painted) return;
  painted = sig;
  for (const v of [local, ...remotes]) {
    v.repaintRows();
    markCrumbs(v);
    v.fitCrumbs();
  }
}

/** The Sync folders window on one pair's details. */
async function openPair(id: string) {
  editing = null;
  detail = { id, tab: "overview", rel: "" };
  await refresh();
  render();
  showDlg();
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
  render();
  showDlg();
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
    if (
      ask &&
      !(await confirmAsk(ask, {
        title: mode === "server" ? "Keep only on the server?" : "Keep only on this computer?",
        okLabel: "Keep",
      }))
    )
      return;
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
