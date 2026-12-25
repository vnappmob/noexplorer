// Auto-update (OTA). Installed apps poll `latest.json` on GitHub Releases (see
// tauri.conf.json → plugins.updater); bundles are verified against the embedded public key.
// Flow: check at startup (+ every 6 h) when enabled → a chip in the top bar's right corner ("↑ 0.6.0",
// design ref M6) → its card: What's new · Later · "Install & restart". Later hides both until the next check.
// Manual checks come from Settings (General/About) and the tray menu ("tray-check-updates").

import { openUrl } from "@tauri-apps/plugin-opener";
import { invoke } from "./ipc";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { activeJobCount } from "./jobs";
import { app } from "./state";
import { $, confirmAsk, fail, fmtSize, listenHere, plural, toast } from "./util";

const EVERY = 6 * 60 * 60 * 1000;
let pending: Update | null = null;
let busy = false;

/** Checks GitHub for a newer version. `manual` = user asked: report "up to date" and errors. */
export async function checkForUpdates(manual = false) {
  if (busy) return;
  busy = true;
  try {
    const u = await check();
    if (u) showBanner(u);
    else if (manual) toast("NoExplorer is up to date");
  } catch (e) {
    if (manual) fail(`Update check failed: ${e}`);
    else console.warn("update check failed", e);
  } finally {
    busy = false;
  }
}

function showBanner(u: Update) {
  pending = u;
  $("upd-text").textContent = `NoExplorer ${u.version} is available (you have ${u.currentVersion}).`;
  $<HTMLButtonElement>("upd-install").disabled = false;
  $("upd-install").textContent = "Install & restart";
  setChip(u.version);
  $("upd-chip").hidden = false;
}

function setChip(text: string) {
  $("upd-chip-text").textContent = text;
  $("upd-chip").title = pending ? `NoExplorer ${pending.version} is available` : "";
}

function toggleCard(open = $("update-bar").hidden !== false) {
  $("update-bar").hidden = !open;
  $("upd-chip").setAttribute("aria-expanded", String(open));
}

async function install() {
  const u = pending;
  if (!u) return;
  const running = activeJobCount();
  if (running) {
    const ok = await confirmAsk(
      `${plural(running, "transfer")} still running. Restarting will stop them. Update anyway?`,
      {
        title: "Update NoExplorer",
        okLabel: "Update now",
        cancelLabel: "Later",
      },
    );
    if (!ok) return;
  }
  const btn = $<HTMLButtonElement>("upd-install");
  btn.disabled = true;
  let total = 0;
  let got = 0;
  try {
    await u.downloadAndInstall((ev) => {
      if (ev.event === "Started") total = ev.data.contentLength ?? 0;
      if (ev.event === "Progress") {
        got += ev.data.chunkLength;
        btn.textContent = total ? `Downloading… ${Math.floor((got / total) * 100)}%` : `Downloading… ${fmtSize(got)}`;
        setChip(total ? `${Math.floor((got / total) * 100)}%` : fmtSize(got));
      }
      if (ev.event === "Finished") ((btn.textContent = "Installing…"), setChip("Installing…"));
    });
    // Relaunch reuses this run's arguments; a login start (--hidden) would come back hidden (tray.rs).
    await invoke("show_after_relaunch").catch(() => {});
    // macOS: opened again once this copy is gone, or the Dock shows a second icon (tray.rs).
    if (!(await invoke<boolean>("relaunch_updated"))) await relaunch();
  } catch (e) {
    btn.disabled = false;
    btn.textContent = "Install & restart";
    setChip(u.version);
    fail(`Update failed: ${e}`);
  }
}

export async function setupUpdater() {
  $("upd-install").onclick = install;
  $("upd-chip").onclick = (ev) => (ev.stopPropagation(), toggleCard());
  $("upd-later").onclick = () => (toggleCard(false), ($("upd-chip").hidden = true));
  // The card closes like a menu: a click elsewhere or Esc (the chip stays).
  document.addEventListener("mousedown", (ev) => {
    const t = ev.target as HTMLElement;
    if (!$("update-bar").hidden && !t.closest("#update-bar, #upd-chip")) toggleCard(false);
  });
  document.addEventListener("keydown", (ev) => ev.key === "Escape" && !$("update-bar").hidden && toggleCard(false));
  $("upd-notes").onclick = () =>
    pending && openUrl(`https://github.com/vnappmob/noexplorer/releases/tag/v${pending.version}`).catch(fail);
  await listenHere("tray-check-updates", () => checkForUpdates(true));
  const auto = () => app.settings.general.check_updates && checkForUpdates(false);
  setTimeout(auto, 4000); // let the UI settle first
  setInterval(auto, EVERY);
}
