// Settings dialog (Accounts / General / Appearance / About tabs), the account picker and the
// bucket picker in the remote pane header.

import { dropAccount } from "./listcache";
import { forgetTrees } from "./tree";
import { canManagePolicy, openPolicy } from "./policy";
import { favoritesMenuItems, openFavorite } from "./favorites";
import { getVersion } from "@tauri-apps/api/app";
import { homeDir, join } from "@tauri-apps/api/path";
import { invoke } from "./ipc";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { fileIconHtml } from "./files";
import {
  appearance,
  setFileIcons,
  setGuides,
  setTextSize,
  setTheme,
  setUnits,
  type FileIcons,
  type Guides,
  type Theme,
} from "./appearance";
import {
  addView,
  forgetPlace,
  lastPlace,
  local,
  MAX_VIEWS,
  remote,
  remotes,
  savedViews,
  saveViews,
  switchTo,
  type ViewState,
} from "./panes";
import { type Pane, paneHooks } from "./pane";
import {
  azureEndpoint,
  badge,
  canMakeContainers,
  describeAccount,
  LOOK,
  PICKER_GROUPS,
  EXPERIMENTAL_PROVIDERS,
  guessProvider,
  hasContainers,
  PRESETS,
  SETUP,
  type ProviderId,
} from "./providers";
import { activeProfile, app, DEVICE_PREFIX, exp, isDevice, isSample, profileOf, rememberDevices } from "./state";
import { icon } from "./icons";
import { accountColor, accountColorVars, providerIcon, swatchesHtml } from "./colors";
import { openMenu, type MenuItem } from "./popover";
import type { BucketInfo, Experimental, General, IPhoneDevice, OpenInApp, Profile, Settings } from "./types";
import { renderExperimental } from "./experimental";
import { appName, setChoice } from "./opening";
import { accountWindow } from "./windows";
import { requestSizes, stopSizes } from "./sizes";
import { checkForUpdates } from "./updater";
import { remoteListed } from "./remotesizes";
import { $, IS_MAC, askText, confirmAsk, esc, fail, fmtSize, listenHere, plural, toast } from "./util";

const dialog = () => $<HTMLDialogElement>("settings");
const form = () => $<HTMLFormElement>("acct-form");
const FIELDS = ["name", "endpoint", "region", "access_key", "secret_key", "bucket", "project", "key_file"] as const;

/** Id of the account in the form; "" = a new, unsaved account. */
let editing = "";

// ---------- dialog ----------

/** The pages, as in the sidebar (index.html); ⌘K lists them too. */
export const PAGES = {
  accounts: ["Accounts", "cloud"],
  general: ["General", "sliders"],
  appearance: ["Appearance", "sun"],
  browsing: ["Browsing", "folder"],
  opening: ["Opening files", "eye"],
  office: ["Office files", "fSheet"],
  transfers: ["Transfers", "swap"],
  experimental: ["Experimental", "flask"],
  about: ["About", "info"],
} as const;
export type Tab = keyof typeof PAGES;

export function openSettings(tab: Tab = "accounts", profileId?: string) {
  showTab(tab);
  const id = profileId ?? activeProfile()?.id ?? "";
  editAccount(app.settings.profiles.find((p) => p.id === id) ?? null);
  if (!dialog().open) dialog().showModal();
}

function showTab(tab: string) {
  dialog()
    .querySelectorAll<HTMLElement>(".tabs [data-tab]")
    .forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
  dialog()
    .querySelectorAll<HTMLElement>("section.tab")
    .forEach((s) => (s.hidden = s.dataset.tab !== tab));
  if (tab === "appearance") syncAppearanceControls();
  if (generalForm().querySelector(`[data-tab="${tab}"]`)) void syncGeneralControls();
  if (tab === "experimental") renderExperimental();
  if (tab === "about") getVersion().then((v) => ($("about-version").textContent = v));
}

// ---------- accounts tab ----------

function renderAccountList() {
  const active = activeProfile()?.id;
  $("acct-items").innerHTML = app.settings.profiles
    .map(
      (
        p,
      ) => `<button type="button" class="acct${p.id === editing ? " on" : ""}" data-id="${esc(p.id)}" title="${esc(p.name)} · drag or ⌥↑ ⌥↓ to reorder">
        ${badge(guessProvider(p), true)}
        <span class="acct-txt"><b>${esc(p.name)}</b><small title="${esc(p.endpoint)}">${esc(describeAccount(p))}</small></span>
        ${p.id === active ? '<span class="in-use" title="Default account (new views, tray)" aria-label="Default account">✓</span>' : ""}</button>`,
    )
    .join("");
  if (!editing)
    $("acct-items").insertAdjacentHTML(
      "beforeend",
      `<button type="button" class="acct on"><span class="pbadge sm new" aria-hidden="true">+</span><span class="acct-txt"><b>New account</b><small>Not saved yet</small></span></button>`,
    );
}

// ---------- account order: drag a row (mouse events, ADR-003), or ⌥↑ / ⌥↓ on a focused one ----------

/** A drag just ended: the click it ends in doesn't open the account. */
let dragged = false;

function saveOrder() {
  const ids = [...$("acct-items").querySelectorAll<HTMLElement>(".acct[data-id]")].map((b) => b.dataset.id!);
  if (ids.join() === app.settings.profiles.map((p) => p.id).join()) return;
  invoke<Settings>("reorder_profiles", { ids }).then(
    (s) => (app.settings = s),
    (e) => (fail(e), renderAccountList()),
  );
}

function bindAccountOrder() {
  const list = $("acct-items");
  list.addEventListener("mousedown", (down) => {
    const row = (down.target as HTMLElement).closest<HTMLElement>(".acct[data-id]");
    if (!row || down.button !== 0) return;
    const y0 = down.clientY;
    let moving = false;
    const move = (ev: MouseEvent) => {
      if (!moving && Math.abs(ev.clientY - y0) < 5) return;
      if (!moving) ((moving = true), row.classList.add("dragging"), list.classList.add("ordering"));
      // The row goes before the first other row whose middle is below the pointer.
      const others = [...list.querySelectorAll<HTMLElement>(".acct[data-id]")].filter((r) => r !== row);
      const next = others.find((r) => {
        const b = r.getBoundingClientRect();
        return ev.clientY < b.top + b.height / 2;
      });
      if (next) {
        if (row.nextElementSibling !== next) list.insertBefore(row, next);
      } else if (others.length) others[others.length - 1].after(row);
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      if (!moving) return;
      dragged = true;
      setTimeout(() => (dragged = false), 0);
      row.classList.remove("dragging");
      list.classList.remove("ordering");
      saveOrder();
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  });
  list.addEventListener("keydown", (ev) => {
    const row = (ev.target as HTMLElement).closest<HTMLElement>(".acct[data-id]");
    if (!row || !ev.altKey || (ev.key !== "ArrowUp" && ev.key !== "ArrowDown")) return;
    ev.preventDefault();
    const to = ev.key === "ArrowUp" ? row.previousElementSibling : row.nextElementSibling;
    if (!to?.matches(".acct[data-id]")) return;
    if (ev.key === "ArrowUp") to.before(row);
    else to.after(row);
    row.focus();
    saveOrder();
  });
}

// ---------- provider dropdown (in the form, so the dialog's top layer isn't a problem) ----------

const provMenu = () => $("acct-prov-menu");

function renderProvButton(id: ProviderId) {
  $("acct-prov-btn").innerHTML =
    `${badge(id, true)}<span class="prov-name"><b>${esc(LOOK[id].name)}</b><small>${esc(LOOK[id].blurb)}</small></span>${icon("chevDown")}`;
}

function openProvMenu() {
  const current = $<HTMLSelectElement>("acct-provider").value as ProviderId;
  const allowed = (id: ProviderId) => {
    const key = EXPERIMENTAL_PROVIDERS[id];
    return !key || exp(key) || id === current;
  };
  provMenu().innerHTML = PICKER_GROUPS.map((g) => {
    const ids = g.ids.filter(allowed);
    if (!ids.length) return "";
    return `<div class="prov-h">${esc(g.title)}</div>${ids
      .map(
        (id) =>
          `<button type="button" class="prov-opt${id === current ? " on" : ""}" role="option" aria-selected="${id === current}" data-provider="${id}">${badge(id, true)}<span class="prov-name"><b>${esc(LOOK[id].name)}</b><small>${esc(LOOK[id].blurb)}</small></span>${id === current ? icon("check") : ""}</button>`,
      )
      .join("")}`;
  }).join("");
  provMenu().hidden = false;
  $("acct-prov-btn").setAttribute("aria-expanded", "true");
  provMenu().querySelector<HTMLElement>(".prov-opt.on")?.focus();
}

function closeProvMenu() {
  provMenu().hidden = true;
  $("acct-prov-btn").setAttribute("aria-expanded", "false");
}

function chooseProvider(id: ProviderId) {
  closeProvMenu();
  const sel = $<HTMLSelectElement>("acct-provider");
  if (!sel.querySelector(`option[value="${id}"]`)) sel.add(new Option(PRESETS[id].label, id));
  if (sel.value === id) return $("acct-prov-btn").focus();
  sel.value = id;
  applyPreset(id, true);
  renderCert();
  // A new S3 account usually needs its region; AWS and GCS find theirs.
  ($("acct-more") as HTMLDetailsElement).open = false;
  firstField().focus();
}

function bindProvMenu() {
  $("acct-prov-btn").onclick = () => (provMenu().hidden ? openProvMenu() : closeProvMenu());
  provMenu().addEventListener("click", (ev) => {
    const id = (ev.target as HTMLElement).closest<HTMLElement>("[data-provider]")?.dataset.provider;
    if (id) chooseProvider(id as ProviderId);
  });
  provMenu().addEventListener("keydown", (ev) => {
    const opts = [...provMenu().querySelectorAll<HTMLElement>(".prov-opt")];
    const i = opts.indexOf(document.activeElement as HTMLElement);
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      opts[Math.max(0, Math.min(opts.length - 1, i + (ev.key === "ArrowDown" ? 1 : -1)))]?.focus();
    } else if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation(); // close the list, not the dialog
      closeProvMenu();
      $("acct-prov-btn").focus();
    }
  });
  dialog().addEventListener("mousedown", (ev) => {
    const t = ev.target as HTMLElement;
    if (!provMenu().hidden && !t.closest("#acct-prov-menu, #acct-prov-btn")) closeProvMenu();
  });
}

/** Loads `p` into the form (null = blank form for a new account). */
function editAccount(p: Profile | null) {
  editing = p?.id ?? "";
  const f = form();
  const v: Partial<Profile> = p ?? { region: "us-east-1", path_style: true };
  for (const k of FIELDS) (f.elements.namedItem(k) as HTMLInputElement).value = String(v[k] ?? "");
  (f.elements.namedItem("path_style") as HTMLInputElement).checked = v.path_style ?? true;
  // Its color, or for a new account the least-used one (colors.ts).
  const sw = $("acct-swatches");
  if (!sw.childElementCount) sw.innerHTML = swatchesHtml();
  const color = accountColor({ id: p?.id ?? "", color: p?.color, kind: p?.kind });
  sw.querySelectorAll<HTMLInputElement>("input").forEach((i) => (i.checked = i.value === color));
  // The backend never sends a saved secret back: leave the field empty to keep it.
  const secret = f.elements.namedItem("secret_key") as HTMLInputElement;
  secret.required = !p;
  secret.placeholder = p
    ? p.keychain
      ? "Saved in your system keychain · type to replace"
      : p.kind === "sftp"
        ? "None: your SSH keys or agent"
        : "Saved · type to replace"
    : "";
  const provider = p ? guessProvider(p) : "custom";
  syncProviderOptions();
  if (EXPERIMENTAL_PROVIDERS[provider] && !$("acct-provider").querySelector(`option[value="${provider}"]`))
    $<HTMLSelectElement>("acct-provider").add(new Option(PRESETS[provider].label, provider));
  $<HTMLSelectElement>("acct-provider").value = provider;
  applyPreset(provider, false);
  // Nextcloud can sign in through the browser instead: no password to type.
  secret.required = !p && provider !== "nextcloud" && provider !== "onedrive" && provider !== "iphone";
  $<HTMLButtonElement>("acct-delete").hidden = !p;
  input("cert_pin").value = p?.cert_pin ?? "";
  renderCert();
  setMsg("");
  renderAccountList();
  ($("acct-more") as HTMLDetailsElement).open = false;
  closeProvMenu();
  // A new account starts on the storage list; an existing one on its name.
  if (p) (f.elements.namedItem("name") as HTMLInputElement).focus();
  else openProvMenu();
}

const input = (name: string) => form().elements.namedItem(name) as HTMLInputElement;

/** Azure: the endpoint field shows the address the account name gives (it's optional). */
function syncAzurePlaceholder() {
  if (readForm().kind !== "azure") return;
  const name = input("access_key").value.trim();
  input("endpoint").placeholder = name
    ? `${azureEndpoint({ endpoint: "", access_key: name })} (automatic)`
    : PRESETS.azure.endpointPlaceholder;
}

/** Updates hints/placeholders for a provider. `fill` = the user just picked it: also reset
 * fields that belong to another provider and set the provider's defaults. */
function applyPreset(id: ProviderId, fill: boolean) {
  const pr = PRESETS[id];
  $("acct-badge").innerHTML = badge(id);
  renderProvButton(id);
  $("acct-kind").textContent = LOOK[id].name;
  const s3 = pr.kind === "s3";
  $("acct-hint").textContent = pr.hint;
  $("acct-hint").hidden = !pr.hint;
  const endpoint = input("endpoint");
  endpoint.placeholder = pr.endpointPlaceholder;
  endpoint.required = pr.endpointRequired;
  input("region").placeholder = pr.regionPlaceholder;
  $("acct-project-row").hidden = id !== "gcs";
  form()
    .querySelectorAll<HTMLElement>(".s3-only")
    .forEach((el) => (el.hidden = !s3));
  // OneDrive: signing in is all there is (NoExplorer's own Microsoft app, onedrive.rs).
  const od = pr.kind === "onedrive";
  $("acct-signin").hidden = pr.kind !== "nextcloud" && !od;
  $("acct-nc-login").textContent = od
    ? editing
      ? "Sign in again…"
      : "Sign in with Microsoft…"
    : "Sign in with Nextcloud…";
  $("acct-signin-hint").textContent = od
    ? editing
      ? `Signed in as ${input("access_key").value || "your Microsoft account"}. Sign in again to renew access or switch accounts.`
      : "Opens your browser to sign in to Microsoft and allow NoExplorer to read and write your files."
    : "Opens your browser. Or enter a user name and an app password below.";
  // iPhone: pick the device; no address or keys (the system pairs it, iphone.rs).
  const ip = pr.kind === "iphone";
  $("acct-conn").hidden = od;
  $("acct-test").hidden = od && !editing; // nothing to test before signing in
  $("acct-cred").hidden = od || ip;
  $("acct-endpoint-row").hidden = od || ip;
  $("acct-device-row").hidden = !ip;
  endpoint.required = pr.endpointRequired;
  const azure = pr.kind === "azure";
  const sftp = pr.kind === "sftp";
  $("lbl-endpoint").textContent = s3
    ? "Endpoint"
    : pr.kind === "nextcloud" || sftp
      ? "Server address"
      : azure
        ? "Blob endpoint"
        : "WebDAV URL";
  $("lbl-access").textContent = s3
    ? "Access key"
    : azure
      ? "Storage account name"
      : sftp
        ? "User name (optional)"
        : "User name";
  $("lbl-secret").textContent = s3
    ? "Secret key"
    : azure
      ? "Account key"
      : pr.kind === "nextcloud"
        ? "App password"
        : sftp
          ? "Password or key passphrase (optional)"
          : "Password";
  input("access_key").required = pr.kind !== "nextcloud" && !sftp && !od && !ip;
  // A new account needs its secret, except where signing in (or SSH keys) replaces it.
  input("secret_key").required = !editing && pr.kind !== "nextcloud" && !sftp && !od && !ip;
  syncAzurePlaceholder();
  // SFTP: SSH keys / agent by default; a password or key passphrase only when the server needs it.
  $("acct-key-row").hidden = !sftp;
  if (sftp) {
    input("secret_key").required = false;
    if (!editing) input("secret_key").placeholder = "Empty = your SSH keys or agent";
  }
  if (fill) {
    if (guessProvider({ endpoint: endpoint.value }) !== id || !s3) endpoint.value = "";
    input("region").value = pr.region;
    input("path_style").checked = pr.pathStyle;
  }
  // The simple fields when the endpoint is one they can show; a custom one stays as typed.
  const parsed = SETUP[id]?.parse(endpoint.value) ?? null;
  rawEndpoint = !!SETUP[id] && !parsed;
  renderSetup(parsed ?? {});
  if (ip) loadDevices();
  if (fill) firstField().focus();
}

// ---------- iPhone / iPad (experimental): which device ----------

let devices: IPhoneDevice[] = [];

const deviceLabel = (d: IPhoneDevice) =>
  `${d.name}${d.model ? ` (${d.model})` : ""}${d.usb ? "" : " · Wi-Fi"}${d.trusted ? "" : " · not trusted yet"}`;

/** Fills the device list from what's connected; the saved UDID stays selectable when it isn't. */
async function loadDevices() {
  const sel = $<HTMLSelectElement>("acct-device");
  const note = $("acct-device-note");
  note.textContent = "Looking for devices…";
  try {
    devices = await invoke<IPhoneDevice[]>("iphone_devices");
    note.textContent = "";
  } catch (e) {
    devices = [];
    note.textContent = String(e);
  }
  if (providerId() !== "iphone") return; // switched away meanwhile
  const saved = input("endpoint").value.trim();
  const opts = [`<option value="">Any connected iPhone or iPad</option>`]
    .concat(devices.map((d) => `<option value="${esc(d.udid)}">${esc(deviceLabel(d))}</option>`))
    .concat(
      saved && !devices.some((d) => d.udid === saved)
        ? [`<option value="${esc(saved)}">This account's device (not connected)</option>`]
        : [],
    );
  sel.innerHTML = opts.join("");
  // A new account: the only device, or the saved one.
  sel.value = saved || (!editing && devices.length === 1 ? devices[0].udid : "");
  onDeviceChange();
  if (!devices.length && !note.textContent)
    note.textContent = "No iPhone or iPad found. Connect it with a cable, unlock it, then Look again.";
}

function onDeviceChange() {
  const udid = $<HTMLSelectElement>("acct-device").value;
  input("endpoint").value = udid;
  const d = devices.find((x) => x.udid === udid);
  // A new account is named after its device until the user names it.
  const name = input("name");
  if (!editing && d && (!name.value || devices.some((x) => x.name === name.value))) name.value = d.name;
  if (d && !d.trusted) $("acct-device-note").textContent = "Unlock it and tap Trust when it asks, then Look again.";
  else if (d) $("acct-device-note").textContent = "";
}

// ---------- simple setup: the endpoint built from a few fields (providers.ts SETUP) ----------

/** The user chose to type the endpoint (or a saved one is custom): no simple fields. */
let rawEndpoint = false;
const providerId = () => $<HTMLSelectElement>("acct-provider").value as ProviderId;
const setupInputs = () => [...$("acct-setup").querySelectorAll<HTMLInputElement>("input[data-setup]")];

function setupValues() {
  const v: Record<string, string> = {};
  for (const i of setupInputs()) v[i.dataset.setup!] = i.value;
  return v;
}

/** Where typing starts: the first simple field, else the endpoint when it's needed, else the key. */
function firstField(): HTMLElement {
  if (providerId() === "iphone") return $("acct-device");
  const ep = input("endpoint");
  return setupInputs()[0] ?? ($("acct-endpoint-row").hidden !== false || !ep.required ? input("access_key") : ep);
}

/** Draws the provider's simple fields (or shows the raw endpoint) and the line under them. */
function renderSetup(values: Record<string, string>) {
  const id = providerId();
  const st = SETUP[id];
  const simple = !!st && !rawEndpoint;
  const box = $("acct-setup");
  box.innerHTML = simple
    ? st.fields
        .map((f) => {
          const list = f.options ? ` list="setup-${f.name}"` : "";
          const opts = f.options
            ? `<datalist id="setup-${f.name}">${f.options.map((o) => `<option value="${esc(o)}"></option>`).join("")}</datalist>`
            : "";
          return `<label>${esc(f.label)} <input data-setup="${esc(f.name)}" value="${esc(values[f.name] ?? "")}" placeholder="${esc(f.placeholder)}" required spellcheck="false" autocomplete="off"${list} />${opts}</label>`;
        })
        .join("")
    : "";
  box.hidden = !simple || !st.fields.length;
  $("acct-endpoint-row").hidden = simple || id === "onedrive" || id === "iphone";
  input("endpoint").required = !simple && PRESETS[id].endpointRequired;
  syncSetup();
}

/** Simple fields → the endpoint, shown under them with a way out to a custom one. */
function syncSetup() {
  const st = SETUP[providerId()];
  const note = $("acct-ep-note");
  note.hidden = !st;
  if (!st) return;
  if (rawEndpoint) {
    note.innerHTML = `<button type="button" class="ep-link" data-ep="simple">Use the simple form</button>`;
    return;
  }
  const ep = st.endpoint(setupValues());
  input("endpoint").value = ep;
  const shown = ep
    ? `<code>${esc(ep)}</code>`
    : providerId() === "aws"
      ? "automatic, for each bucket's region"
      : "fills in as you type";
  note.innerHTML = `<span>Endpoint: ${shown}</span><button type="button" class="ep-link" data-ep="raw">Custom endpoint…</button>`;
  renderCert();
}

/** A pasted endpoint (in a simple field or the endpoint box): switch to its provider and fill
 * the simple fields from it. False when it isn't one the simple form knows. */
function adoptEndpoint(text: string): boolean {
  const ep = text.trim();
  if (!/[./]/.test(ep)) return false;
  const id = guessProvider({ endpoint: ep });
  const parsed = SETUP[id]?.parse(ep);
  if (!parsed || !Object.keys(parsed).length) return false;
  if (id !== providerId()) {
    $<HTMLSelectElement>("acct-provider").value = id;
    input("endpoint").value = ep;
    applyPreset(id, true); // keeps the endpoint: it's this provider's
  }
  rawEndpoint = false;
  renderSetup(parsed);
  // On to the first thing still missing.
  (setupInputs().find((i) => !i.value) ?? input("access_key")).focus();
  return true;
}

function bindSetup() {
  $("acct-setup").addEventListener("input", (ev) => {
    if (!adoptEndpoint((ev.target as HTMLInputElement).value)) syncSetup();
  });
  input("endpoint").addEventListener("input", () => {
    if (providerId() === "custom" || !SETUP[providerId()]) adoptEndpoint(input("endpoint").value);
  });
  $("acct-ep-note").addEventListener("click", (ev) => {
    const a = (ev.target as HTMLElement).closest<HTMLElement>("[data-ep]")?.dataset.ep;
    if (a === "raw") {
      rawEndpoint = true;
      renderSetup({});
      input("endpoint").focus();
      input("endpoint").select();
    } else if (a === "simple") {
      const parsed = SETUP[providerId()]?.parse(input("endpoint").value);
      rawEndpoint = false;
      renderSetup(parsed ?? {});
      firstField().focus();
    }
  });
}

function readForm(): Profile {
  const f = new FormData(form());
  const v = (k: string) => String(f.get(k) ?? "").trim();
  return {
    id: editing,
    kind: PRESETS[$<HTMLSelectElement>("acct-provider").value as ProviderId].kind,
    name: v("name"),
    endpoint: v("endpoint"),
    region: v("region"),
    access_key: v("access_key"),
    secret_key: v("secret_key"),
    bucket: v("bucket"),
    path_style: f.get("path_style") === "on",
    cert_pin: v("cert_pin"),
    project: v("project"),
    key_file: v("key_file"),
    color: v("color"),
  };
}

// ---------- experimental providers ----------

/** Adds or removes experimental providers in the picker (Safari can't hide <option>s). */
function syncProviderOptions() {
  const sel = $<HTMLSelectElement>("acct-provider");
  for (const [id, key] of Object.entries(EXPERIMENTAL_PROVIDERS) as [ProviderId, keyof Experimental][]) {
    const on = exp(key);
    const opt = sel.querySelector<HTMLOptionElement>(`option[value="${id}"]`);
    // Keep an option the open account already uses, even with the experiment off.
    if (!on && opt && sel.value !== id) opt.remove();
    if (on && !opt) sel.add(new Option(`${PRESETS[id].label} (beta)`, id));
  }
}

// ---------- self-signed HTTPS (experimental) ----------

/** The "Certificate" row of the account form: shown for https:// servers when the experiment is
 * on (or when the account already trusts a certificate, so it can be removed). */
function renderCert() {
  const pin = input("cert_pin").value;
  const https = /^https:\/\//i.test(input("endpoint").value.trim());
  $("acct-cert").hidden = !pin && !(exp("self_signed") && https);
  $("acct-cert-text").textContent = pin
    ? `Trusts the certificate ${pin.slice(0, 11)}…${pin.slice(-5)}`
    : "Self-signed certificate? Trust it after checking its fingerprint.";
  $("acct-cert-text").title = pin;
  $("acct-cert-btn").textContent = pin ? "Stop trusting" : "Trust certificate…";
}

async function onCertButton() {
  if (input("cert_pin").value) {
    input("cert_pin").value = "";
    return renderCert();
  }
  const endpoint = input("endpoint").value.trim();
  try {
    const fp = await invoke<string>("cert_fingerprint", { endpoint });
    const host = endpoint.replace(/^https:\/\//i, "").split("/")[0];
    const ok = await confirmAsk(
      `Trust the certificate of ${host}?\n\nSHA-256 fingerprint:\n${fp}\n\nCompare it with the fingerprint your server shows (for example in its admin page). Only trust it if they match.`,
      { title: "Trust certificate", danger: true, okLabel: "Trust", cancelLabel: "Cancel" },
    );
    if (ok) input("cert_pin").value = fp;
    renderCert();
  } catch (e) {
    fail(e);
  }
}

function setMsg(text: string, cls = "") {
  const m = $("acct-msg");
  m.textContent = text;
  m.className = cls;
}

async function testAccount(): Promise<boolean> {
  if (!form().reportValidity()) return false;
  setMsg("Testing…");
  try {
    const b = await invoke<string[]>("test_profile", { profile: readForm() });
    const what = hasContainers(readForm())
      ? `${plural(b.length, readForm().kind === "azure" ? "container" : "bucket")}: ${b.slice(0, 8).join(", ")}${b.length > 8 ? "…" : ""}`
      : "files are reachable";
    setMsg(`✓ Connected · ${what}`, "ok");
    return true;
  } catch (e) {
    setMsg(`✗ ${e}`, "err");
    return false;
  }
}

/** Save = test first, then persist and switch the remote pane to this account. */
async function saveAccount(ev: Event) {
  ev.preventDefault();
  // New OneDrive accounts are created by signing in (that's where the tokens come from).
  if (readForm().kind === "onedrive" && !editing) return oneDriveSignIn();
  if (!(await testAccount())) return;
  try {
    const s = await invoke<Settings>("save_profile", { profile: readForm() });
    await applySettings(s, s.active);
    dialog().close();
  } catch (e) {
    setMsg(`✗ ${e}`, "err");
  }
}

/** OneDrive: Microsoft's sign-in page in the browser; the backend saves the account and its
 * refresh token (keychain). */
async function oneDriveSignIn() {
  const btn = $<HTMLButtonElement>("acct-nc-login");
  btn.disabled = true;
  $("acct-nc-cancel").hidden = false;
  setMsg("Sign in to Microsoft in the browser window that just opened…");
  try {
    const s = await invoke<Settings>("onedrive_login", { id: editing || null, name: input("name").value });
    await applySettings(s, s.active);
    dialog().close();
  } catch (e) {
    setMsg(`✗ ${e}`, "err");
  } finally {
    btn.disabled = false;
    $("acct-nc-cancel").hidden = true;
  }
}

/** Nextcloud Login Flow v2: the browser approves, the backend saves the account (and its app
 * password, straight into the keychain). */
async function nextcloudSignIn() {
  const server = input("endpoint").value.trim();
  if (!server) return (setMsg("Enter your Nextcloud address first.", "err"), input("endpoint").focus());
  const btn = $<HTMLButtonElement>("acct-nc-login");
  btn.disabled = true;
  $("acct-nc-cancel").hidden = false;
  setMsg("Approve NoExplorer in the browser window that just opened…");
  try {
    const s = await invoke<Settings>("nextcloud_login", { server, id: editing || null, name: input("name").value });
    await applySettings(s, s.active);
    dialog().close();
  } catch (e) {
    setMsg(`✗ ${e}`, "err");
  } finally {
    btn.disabled = false;
    $("acct-nc-cancel").hidden = true;
  }
}

async function deleteAccount() {
  const p = app.settings.profiles.find((x) => x.id === editing);
  if (!p) return;
  const ok = await confirmAsk(`Remove the account "${p.name}" from NoExplorer?\nNothing on the server is deleted.`, {
    title: "Remove account",
    danger: true,
    okLabel: "Remove",
    cancelLabel: "Cancel",
  });
  if (!ok) return;
  try {
    const s = await invoke<Settings>("delete_profile", { id: p.id });
    dropAccount(p.id);
    forgetPlace(p.id);
    void forgetTrees(p.id);
    await applySettings(s);
    editAccount(activeProfile());
  } catch (e) {
    fail(e);
  }
}

// ---------- the pages of #general-form: general, browsing, opening, office, transfers ----------

const generalForm = () => $<HTMLFormElement>("general-form");
const box = (name: string) => generalForm().elements.namedItem(name) as HTMLInputElement;

async function syncGeneralControls() {
  const g = app.settings.general;
  box("run_in_background").checked = g.run_in_background;
  box("check_updates").checked = g.check_updates;
  box("auto_sizes").checked = g.auto_sizes;
  box("remote_sizes").checked = g.remote_sizes;
  drawRemoteSizesCost();
  box("speed_limit").value = g.speed_limit_kbps ? String(g.speed_limit_kbps) : "";
  for (const k of OPEN_KINDS) box(`open_${k}`).checked = g.open_in_app?.[k] !== false;
  box("edit_office").checked = g.edit_office !== false;
  box("csv_as_sheet").checked = g.csv_as_sheet !== false;
  box("book_layout").value = g.book_layout === "pages" ? "pages" : "scroll";
  drawOpenTypes();
  box("swipe_panes").checked = g.swipe_panes;
  box("swipe_media").checked = g.swipe_media;
  box("keep_in_dock").checked = g.keep_in_dock;
  box("move_originals").value = g.move_originals === "keep" ? "keep" : "trash";
  // Windows calls it the Recycle Bin.
  if (!IS_MAC && navigator.userAgent.includes("Windows"))
    box("move_originals").querySelector("option")!.textContent = "Move originals to the Recycle Bin";
  // The Dock is macOS's; elsewhere only the tray has these menus.
  $("keep-dock-row").hidden = !IS_MAC;
  $("jump-h").textContent = IS_MAC ? "Dock and tray menus" : "Tray menu";
  box("jump_windows").checked = g.jump_menu.windows;
  box("jump_folders").checked = g.jump_menu.folders;
  box("jump_folders").disabled = !g.jump_menu.windows;
  box("jump_recent").checked = g.jump_menu.recent;
  box("thumb_cache").value = String(g.thumb_cache_mb || 512);
  void drawThumbCache();
  box("launch_at_login").checked = await invoke<boolean>("autostart_enabled").catch(() => false);
}

async function onGeneralChange(ev: Event) {
  const name = (ev.target as HTMLInputElement).name;
  try {
    if (name === "launch_at_login") {
      await invoke("set_autostart", { enabled: box(name).checked });
      return;
    }
    const general: General = {
      ...app.settings.general,
      run_in_background: box("run_in_background").checked,
      check_updates: box("check_updates").checked,
      auto_sizes: box("auto_sizes").checked,
      remote_sizes: box("remote_sizes").checked,
      speed_limit_kbps: Math.max(0, Math.floor(Number(box("speed_limit").value) || 0)),
      open_in_app: Object.fromEntries(OPEN_KINDS.map((k) => [k, box(`open_${k}`).checked])) as unknown as OpenInApp,
      thumb_cache_mb: Number(box("thumb_cache").value) || 512,
      swipe_panes: box("swipe_panes").checked,
      swipe_media: box("swipe_media").checked,
      keep_in_dock: box("keep_in_dock").checked,
      move_originals: box("move_originals").value === "keep" ? "keep" : "trash",
      edit_office: box("edit_office").checked,
      csv_as_sheet: box("csv_as_sheet").checked,
      book_layout: box("book_layout").value === "pages" ? "pages" : "scroll",
      jump_menu: {
        windows: box("jump_windows").checked,
        folders: box("jump_folders").checked,
        recent: box("jump_recent").checked,
      },
    };
    box("jump_folders").disabled = !general.jump_menu.windows;
    app.settings = await invoke<Settings>("save_general", { general });
    if (name === "auto_sizes") general.auto_sizes ? requestSizes() : stopSizes();
    if (name === "thumb_cache") void drawThumbCache(); // a smaller one is emptied down to its size
    if (name === "remote_sizes") {
      drawRemoteSizesCost();
      if (general.remote_sizes) remotes.forEach((v) => v.bucket && remoteListed(v));
    }
  } catch (e) {
    fail(e);
    syncGeneralControls();
  }
}

const OPEN_KINDS = ["image", "video", "audio", "pdf", "text", "book", "archive", "office"] as const;

/** File types with an app of their own (Open with… → Always open), each with a × to forget it. */
function drawOpenTypes() {
  const list = Object.entries(app.settings.general.open_with ?? {});
  $("open-types").innerHTML = list
    .map(
      ([t, c]) =>
        `<span class="open-type">.${esc(t)}<i>${esc(appName(c))}</i><button type="button" class="x" data-type="${esc(t)}" title="Forget this choice" aria-label="Forget the choice for .${esc(t)} files">${icon("x")}</button></span>`,
    )
    .join("");
}

/** "Uses 120 MB · 4,812 pictures" under Thumbnail cache. */
async function drawThumbCache() {
  const [bytes, files] = await invoke<[number, number]>("thumb_cache_info").catch(() => [0, 0] as [number, number]);
  $("thumb-cache-used").textContent = files ? `Uses ${fmtSize(bytes)} · ${plural(files, "picture")}` : "Empty";
}

/** Providers that bill listing requests (free tiers aside): the warning shown while remote sizes are on. */
const BILLED: Partial<Record<ProviderId, string>> = {
  aws: "AWS S3",
  azure: "Azure",
  gcs: "Google Cloud",
  r2: "Cloudflare R2 (after its free requests)",
  b2: "Backblaze B2 (after its free requests)",
  oci: "Oracle Cloud",
};

/** While "Count remote folder sizes automatically" is on: which of your accounts may be charged for it. */
function drawRemoteSizesCost() {
  const out = $("remote-sizes-cost");
  const billed = app.settings.profiles.filter((p) => BILLED[guessProvider(p)]);
  out.hidden = !app.settings.general.remote_sizes;
  out.innerHTML = billed.length
    ? `${icon("alert")}<span>May add request charges on ${billed.map((p) => `<b>${esc(p.name)}</b> (${esc(BILLED[guessProvider(p)]!)})`).join(", ")}: each folder counted is at least one listing request, a big one many. Self-hosted servers, Wasabi and DigitalOcean don't charge per request.</span>`
    : `${icon("alert")}<span>On AWS S3, Azure, Google Cloud, Oracle, and R2 or B2 past their free requests, each folder counted is at least one billed listing request. None of your accounts is on these now.</span>`;
}

// ---------- appearance tab ----------

function syncAppearanceControls() {
  const check = (name: string, value: string) =>
    dialog()
      .querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)
      .forEach((i) => (i.checked = i.value === value));
  check("theme", appearance.theme);
  check("size", appearance.size);
  check("units", appearance.units);
  check("guides", appearance.guides);
  check("file-icons", appearance.fileIcons);
}

// ---------- account + bucket pickers (each remote view's header) ----------

/** Updates a remote view's two chips. */
export function renderPickers(v: Pane) {
  const p = v.profile();
  const seg = v.tab!;
  seg.querySelector(".profile-label")!.textContent = p ? p.name : "Add account";
  // The tab shows the account's name only; its provider is in the hover title. The tour's Sample
  // storage still says so on its tab (tour.ts).
  const sub = seg.querySelector<HTMLElement>(".profile-sub")!;
  sub.textContent = p && isSample(p.id) ? "SAMPLE" : "";
  sub.classList.toggle("sample-badge", !!p && isSample(p.id));
  seg.title = p ? `${p.name} · ${describeAccount(p)} · double-click to expand` : "Add a remote account";
  // The account's own color, on the tab's icon only (v2, W2): never a state.
  seg.style.cssText = p ? accountColorVars(p) : "";
  const ico = seg.querySelector<HTMLElement>(".tab-ico")!;
  const want = p ? providerIcon(p) : "cloud";
  if (ico.dataset.icon !== want) ((ico.dataset.icon = want), (ico.innerHTML = icon(want)));
  v.q(".bucket-label").textContent = v.bucket || (p ? "No bucket" : "—");
  // WebDAV/Nextcloud/OneDrive/SFTP have a single container: no bucket picker to show.
  v.q(".bucket-chip").hidden = !(!!p && hasContainers(p));
  v.el.classList.toggle("has-buckets", !!p && hasContainers(p));
}

/** Shows account `id` in view `v`. It also becomes the default account (tray ✓, new views). */
export async function setViewAccount(v: Pane, id: string) {
  paneHooks.leaving(v);
  v.account = id;
  // Back where this account was last (kept if the bucket still exists, else its default bucket).
  const last = lastPlace(id);
  v.bucket = last?.bucket ?? "";
  v.cwd = last?.prefix ?? "";
  // Saving the default (config + tray menu) doesn't need to hold up the listing. Devices aren't
  // saved accounts: they never become the default.
  if (!isDevice(id)) invoke<Settings>("set_active_profile", { id }).then((s) => (app.settings = s), fail);
  await loadBuckets(v, true);
}

/** Shows `bucket/prefix` of `account`: in a view already on it, else in the focused view. */
export async function openRemote(account: string, bucket: string, prefix: string) {
  const v = remotes.find((x) => x.account === account && x.bucket === bucket) ?? remote;
  if (v.account === account && v.bucket === bucket) return v.go(prefix);
  paneHooks.leaving(v);
  v.account = account;
  v.bucket = bucket;
  v.cwd = prefix;
  await loadBuckets(v, true); // keeps the bucket and folder when they exist
}

/** Palette / tray: show `id` in the focused remote view. */
export const switchProfile = (id: string) => setViewAccount(remote, id);

export function selectBucket(v: Pane, name: string) {
  paneHooks.leaving(v);
  v.bucket = name;
  renderPickers(v);
  v.go("");
}

export function addAccount() {
  openSettings("accounts", "");
  editAccount(null);
}

export function openProfileMenu(v: Pane, anchor: HTMLElement = v.tab!) {
  const items: MenuItem[] = [{ header: "Accounts" }];
  for (const p of app.settings.profiles) {
    items.push({
      label: p.name,
      sub: describeAccount(p),
      icon: "cloud",
      iconClass: "acct-ico",
      iconStyle: accountColorVars(p),
      checked: p.id === v.account,
      run: () => p.id !== v.account && setViewAccount(v, p.id),
      side: { icon: "windowPlus", title: "Open in new window (⌘↵)", run: () => accountWindow(p.id) },
    });
  }
  const favs = favoritesMenuItems("remote", (f) => openFavorite(f, v));
  if (favs.length) items.push({ header: "Favorites" }, ...favs);
  if (app.settings.profiles.length) items.push({ sep: true });
  if (v.account && remotes.length < MAX_VIEWS)
    items.push({ label: "Add view below", icon: "split", badge: "⌘\\", run: () => splitView(v) });
  items.push({ label: "Add account…", icon: "plus", run: addAccount });
  items.push({ label: "Manage accounts", icon: "sliders", badge: "⌘,", run: () => openSettings("accounts") });
  openMenu(anchor, items, { width: 300 });
}

// ---------- devices (experimental): connected iPhones / iPads, no account to add (devices.rs) ----------
// They open on this computer's side, from its folder tree (tree.ts, drives.ts), like a memory card.

/** Applies a new device list: views on a device that came or went list again (a device that left
 * still shows its backup, if any), and a device plugged in says so. */
function applyDevices(list: IPhoneDevice[], announce: boolean) {
  const before = new Map(app.devices.map((d) => [d.udid, !!d.connected]));
  app.devices = list;
  rememberDevices(list);
  for (const d of list)
    if (announce && d.connected && !before.get(d.udid)) toast(`${d.name} connected · in this computer's folder tree`);
  // This computer's pane on a device that came or went lists again (drives.ts).
  if (
    local.onDevice &&
    (before.get(local.account.slice(DEVICE_PREFIX.length)) ?? false) !==
      !!list.find((x) => DEVICE_PREFIX + x.udid === local.account)?.connected
  )
    void local.load();
  for (const v of remotes) {
    if (!isDevice(v.account)) continue;
    const d = list.find((x) => DEVICE_PREFIX + x.udid === v.account);
    if ((before.get(v.account.slice(DEVICE_PREFIX.length)) ?? false) !== !!d?.connected) {
      knownBuckets.delete(v.account);
      loadBuckets(v);
    } else renderPickers(v);
  }
}

async function loadDeviceList(announce = false) {
  const list = exp("iphone") ? await invoke<IPhoneDevice[]>("iphone_connected").catch(() => []) : [];
  applyDevices(list, announce);
}

/** Creates a bucket (or Azure container) on `v`'s account and opens it. */
export async function newBucket(v: Pane) {
  const azure = v.profile()?.kind === "azure";
  const name = (await askText(azure ? "New container name" : "New bucket name"))?.trim();
  if (!name) return;
  try {
    await invoke("create_bucket", { account: v.account, name });
    knownBuckets.delete(v.account);
    v.bucket = name;
    v.cwd = "";
    toast(`Created “${name}”`);
    await loadBuckets(v, true);
  } catch (e) {
    fail(e);
  }
}

export const canCreateBuckets = (v: Pane) => canMakeContainers(v.profile());

export async function openBucketMenu(v: Pane, anchor = v.q(".bucket-chip")) {
  const item = (b: BucketInfo, label = b.name): MenuItem => ({
    label,
    icon: "bucket",
    iconClass: "bucket-ico",
    badge: b.region ?? undefined,
    checked: b.name === v.bucket,
    run: () => b.name !== v.bucket && selectBucket(v, b.name),
  });
  const items: MenuItem[] = v.buckets.map((b) => item(b));
  if (!items.length) items.push({ header: "No buckets visible with this key" });
  if (canCreateBuckets(v)) {
    const azure = v.profile()?.kind === "azure";
    items.push(
      { sep: true },
      { label: azure ? "New container…" : "New bucket…", icon: "plus", run: () => newBucket(v) },
    );
  }
  if (canManagePolicy(v))
    items.push({ label: `Access policy for “${v.bucket}”…`, icon: "key", run: () => openPolicy(v) });
  openMenu(anchor, items, { width: 300, search: v.buckets.length > 6 ? "Find bucket…" : undefined });
}

/** Wires a new remote view's chips (called through `paneHooks.created`). */
export function bindPickers(v: Pane) {
  v.tab!.querySelector<HTMLElement>(".profile-chip")!.onclick = (ev) => {
    ev.stopPropagation(); // not a click on the tab itself
    if (app.settings.profiles.length) openProfileMenu(v);
    else addAccount();
  };
  v.q(".bucket-chip").onclick = () => openBucketMenu(v);
}

/**
 * Adopts settings returned by the backend and reloads the views. `show` = an account that was
 * just added or signed in: the focused view switches to it.
 */
export async function applySettings(s: Settings, show?: string) {
  app.settings = s;
  knownBuckets.clear(); // an account's endpoint or key may have changed
  if (show) {
    remote.account = show;
    remote.bucket = "";
    remote.cwd = "";
  }
  // Views on a removed account (or a device, with the experiment off) fall back to the default one.
  for (const v of remotes)
    if (!v.profile()) {
      v.account = s.active;
      v.bucket = "";
      v.cwd = "";
    }
  if (dialog().open) renderAccountList();
  await Promise.all(remotes.map((v) => loadBuckets(v)));
}

/** Each account's containers, from the last time they were listed. Switching back to an account
 * lists its folder straight away and refreshes this in the background: one round trip instead of
 * two (for Nextcloud/WebDAV/OneDrive, listing containers is only a connection check). */
const knownBuckets = new Map<string, BucketInfo[]>();

/** Picks the view's bucket from `buckets`: keeps it, else the account's default, else the first. */
function useBuckets(v: Pane, buckets: BucketInfo[]) {
  const names = buckets.map((b) => b.name);
  // A key limited to some buckets often can't list them all: a bucket the view already had (the
  // remembered one at launch) stays, and its folder with it. If it's really gone, its listing says so.
  if (v.bucket && !names.includes(v.bucket) && hasContainers(v.profile())) {
    buckets = [...buckets, { name: v.bucket, region: null }];
    names.push(v.bucket);
  }
  const keep = names.includes(v.bucket);
  v.buckets = buckets;
  v.bucket = keep ? v.bucket : names.includes(v.profile()?.bucket ?? "") ? v.profile()!.bucket : (names[0] ?? "");
  if (!keep) v.cwd = "";
  renderPickers(v);
  return keep;
}

/** Fills a view's bucket picker, keeps its bucket (or the account's default), and lists it. */
export async function loadBuckets(v: Pane, resetScroll = false) {
  const t = ++v.token;
  const p = v.profile();
  renderPickers(v); // the chip shows the new account right away
  if (resetScroll) v.list.scrollTop = v.list.scrollLeft = 0;
  if (!p) return void (useBuckets(v, []), v.load());
  const fetch = invoke<BucketInfo[]>("list_buckets", { account: v.account });
  const cached = knownBuckets.get(v.account);
  if (cached) {
    useBuckets(v, cached);
    const listing = v.load();
    fetch.then(
      (b) => {
        knownBuckets.set(p.id, b);
        // The bucket went away (or this view moved on): pick again and re-list.
        if (t === v.token && !useBuckets(v, b)) v.load();
      },
      () => {}, // the listing reports connection problems
    );
    return listing;
  }
  if (!v.entries.length || resetScroll) v.showConnecting();
  let buckets: BucketInfo[];
  try {
    buckets = await fetch;
  } catch (e) {
    if (t === v.token) v.showError(e);
    return;
  }
  knownBuckets.set(p.id, buckets);
  if (t !== v.token) return; // switched to another account meanwhile
  useBuckets(v, buckets);
  await v.load();
}

/** Boot: settings, then the saved views (or one view on the default account). */
export async function initSettings() {
  app.settings = await invoke<Settings>("get_settings");
  window.dispatchEvent(new Event("settings-loaded"));
  await loadDeviceList();
  // A view saved on a device (before devices moved to this computer's side) isn't brought back.
  const saved = savedViews().filter((v) => !!profileOf(v.account) && !isDevice(v.account));
  const views = saved.length ? saved : [{ account: app.settings.active, bucket: "", prefix: "" }];
  for (const v of views) addView(v);
  if (app.settings.profiles.length) await Promise.all(remotes.map((v) => loadBuckets(v)));
  else {
    // First run: the tour's welcome card comes next (main.ts → tour.ts), not Settings.
    remotes.forEach((v) => (renderPickers(v), v.render()));
  }
}

/** ⌘\ / the split button: a new view below `after`, on the same account. */
export async function splitView(after: Pane = remote) {
  if (remotes.length >= MAX_VIEWS) return;
  const v = addView({ account: after.account || app.settings.active, bucket: after.bucket, prefix: "" }, after);
  switchTo(v);
  await loadBuckets(v);
  saveViews();
}

/** A remote view torn off another window and let go over this one (tearoff.ts): a view here, or a window
 *  of its own when this one already has all its views. */
export async function takeView(state: ViewState) {
  if (remotes.length >= MAX_VIEWS) {
    const at = { account: state.account, bucket: state.bucket, prefix: state.prefix };
    return void invoke("open_window", { init: JSON.stringify({ views: [at], expand: "remote" }) }).catch(fail);
  }
  const v = addView({ ...state, grow: 1 }, remotes.at(-1));
  switchTo(v);
  await loadBuckets(v);
  saveViews();
}

export function setupSettings() {
  // The version badge in the top bar, beside Speed test.
  getVersion().then((v) => v && ($("ver-badge").textContent = `v${v}`), fail);
  $("ver-badge").onclick = () => openSettings("about");
  // "Try again" in a view's error: reconnect from scratch.
  paneHooks.retry = (v) => {
    knownBuckets.delete(v.account);
    loadBuckets(v);
  };
  // Tray menu → open the window on that account (tray.rs).
  listenHere<string>("tray-open-account", async (ev) => {
    if (dialog().open) dialog().close();
    if (remote.account !== ev.payload) await switchProfile(ev.payload);
    switchTo(remote);
  });
  listenHere("tray-add-account", addAccount);
  // Another window (windows.ts) changed the settings: accounts, experiments… follow here too.
  listen<Settings>("settings", (ev) => {
    const was = JSON.stringify(app.settings.general.experimental);
    app.settings = ev.payload;
    remotes.forEach((v) => renderPickers(v));
    if (dialog().open) drawOpenTypes();
    if (JSON.stringify(ev.payload.general.experimental) !== was) {
      if (dialog().open) renderExperimental();
      window.dispatchEvent(new Event("experimental"));
    }
  });
  // An iPhone backup finished or was deleted: its "Backup · …" containers changed, and the device
  // may have joined or left the Devices group.
  window.addEventListener("iphone-backup", (ev) => {
    const account = (ev as CustomEvent<string>).detail;
    knownBuckets.delete(account);
    for (const v of remotes) if (v.account === account) loadBuckets(v);
    loadDeviceList();
  });
  // Plugged in / out (devices.rs watches usbmuxd).
  listen<IPhoneDevice[]>("iphone-devices", (ev) => exp("iphone") && applyDevices(ev.payload, true));
  // The experiment turned on: list devices; off: views on devices go back to the default account.
  window.addEventListener("experimental", async () => {
    await loadDeviceList();
    if (!exp("iphone")) await applySettings(app.settings);
  });
  form().addEventListener("submit", saveAccount);
  $("acct-test").onclick = testAccount;
  input("access_key").addEventListener("input", syncAzurePlaceholder);
  $("acct-key-choose").onclick = async () => {
    const ssh = await join(await homeDir(), ".ssh").catch(() => undefined);
    const f = await open({ title: "Private key file", defaultPath: ssh, multiple: false, directory: false });
    if (typeof f === "string") input("key_file").value = f;
  };
  $("acct-nc-login").onclick = () => {
    const kind = readForm().kind;
    return kind === "onedrive" ? oneDriveSignIn() : nextcloudSignIn();
  };
  $("acct-nc-cancel").onclick = () => invoke("cancel_login");
  $("acct-delete").onclick = deleteAccount;
  $("acct-device").addEventListener("change", onDeviceChange);
  $("acct-device-refresh").onclick = loadDevices;
  $("acct-add").onclick = () => editAccount(null);
  bindProvMenu();
  bindSetup();
  // Self-signed HTTPS (experimental): the certificate row follows the address and provider.
  input("endpoint").addEventListener("input", renderCert);
  $("acct-provider").addEventListener("change", renderCert);
  $("acct-cert-btn").onclick = onCertButton;
  window.addEventListener("experimental", syncProviderOptions);
  $<HTMLSelectElement>("acct-provider").addEventListener("change", (ev) =>
    applyPreset((ev.target as HTMLSelectElement).value as ProviderId, true),
  );
  bindAccountOrder();
  $("acct-items").addEventListener("click", (ev) => {
    if (dragged) return void (dragged = false);
    const id = (ev.target as HTMLElement).closest<HTMLElement>("[data-id]")?.dataset.id;
    if (id) editAccount(app.settings.profiles.find((p) => p.id === id) ?? null);
  });
  $("settings-close").onclick = () => dialog().close();
  generalForm().addEventListener("change", onGeneralChange);
  $("open-types").addEventListener("click", async (ev) => {
    const type = (ev.target as HTMLElement).closest<HTMLElement>("[data-type]")?.dataset.type;
    if (type && (await setChoice(type, null))) drawOpenTypes();
  });
  $("clear-thumbs").onclick = () =>
    invoke("clear_thumb_cache")
      .then(() => (drawThumbCache(), toast("Thumbnails cleared")))
      .catch(fail);
  dialog()
    .querySelectorAll<HTMLElement>(".check-updates")
    .forEach((b) => (b.onclick = () => checkForUpdates(true)));
  // The diagnostic log (diag.rs), shown in Finder / Explorer so it can be attached to a report.
  $("open-log").onclick = () =>
    invoke<string>("log_file")
      .then((path) => invoke("reveal", { path }))
      .catch(fail);
  // About tab links open in the default browser.
  dialog().addEventListener("click", (ev) => {
    const url = (ev.target as HTMLElement).closest<HTMLElement>("[data-url]")?.dataset.url;
    if (url) openUrl(url).catch(fail);
  });
  dialog()
    .querySelectorAll<HTMLElement>(".tabs [data-tab], [data-goto]")
    .forEach((b) => (b.onclick = () => showTab(b.dataset.tab ?? b.dataset.goto!)));
  $("ap-theme").addEventListener("change", (ev) => setTheme((ev.target as HTMLInputElement).value as Theme));
  $("ap-size").addEventListener("change", (ev) => setTextSize((ev.target as HTMLInputElement).value));
  $("ap-units").addEventListener("change", (ev) =>
    setUnits((ev.target as HTMLInputElement).value as "system" | "decimal" | "binary"),
  );
  $("ap-icons").addEventListener("change", (ev) => setFileIcons((ev.target as HTMLInputElement).value as FileIcons));
  document.querySelector(".ft-sample")!.innerHTML = ["a.docx", "a.xlsx", "a.pptx", "a.pdf", "a.js"]
    .map(fileIconHtml)
    .join("");
  $("ap-guides").addEventListener("change", (ev) => setGuides((ev.target as HTMLInputElement).value as Guides));

  $("btn-settings").onclick = () => openSettings();
}
