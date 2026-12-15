// This computer's drives (design W5/W6/W7): ejecting, and what the folder tree on this computer's tab
// (tree.ts) needs from outside it: ⏏, iPhones and iPads by cable (Devices, opened in this computer's
// pane like a memory card, pane.ts `onDevice`) and a way to add a NAS. Network shares mounted by the
// system aren't listed: a NAS belongs on the remote side. The tab is named after the drive in pane.ts.

import { favorites } from "./favorites";
import { treeHooks } from "./tree";
import { invoke } from "./ipc";
import { local } from "./panes";
import { addAccount } from "./settings";
import type { Drive } from "./types";
import { fail, IS_WIN, toast } from "./util";
import { app, DEVICE_PREFIX, devicePlace, exp } from "./state";

/** The drives the lists show: this computer's own disks, not network shares. */
export const ownDrives = () => local.drives.filter((d) => d.kind !== "network");

/** How full a drive is, 0..1 (undefined when its size is unknown). */
export const used = (d: Drive) => (d.total > 0 ? Math.max(0, d.total - d.available) / d.total : undefined);

/** Ejects a drive; a pane inside it goes Home first, so nothing holds it open. */
export async function ejectDrive(d: Drive) {
  const norm = (p: string) => p.replace(/[\\/]+$/, "");
  const inside = norm(local.cwd) === norm(d.path) || local.cwd.startsWith(norm(d.path) + (IS_WIN ? "\\" : "/"));
  try {
    if (inside && d.path !== "/") await local.go("");
    await invoke("eject_drive", { path: d.path });
    toast(`Ejected ${d.name}`);
    await local.load();
  } catch (e) {
    fail(e);
  }
}

const dateOf = (ms: number) => new Date(ms).toLocaleDateString(undefined, { dateStyle: "medium" });

/** iPhones and iPads (experimental, devices.rs): plugged in now, or with a backup here. They open on
 *  this computer's side like a memory card; anything reached over the network belongs on the remote side. */
function devices() {
  if (!exp("iphone")) return [];
  return app.devices.map((d) => {
    const id = DEVICE_PREFIX + d.udid;
    return {
      label: d.name,
      sub: !d.connected
        ? `Not connected${d.backup ? ` · backup of ${dateOf(d.backup)}` : ""}`
        : !d.trusted
          ? "Unlock it and tap Trust"
          : `${d.model || d.class} · ${d.usb ? "cable" : "Wi-Fi"}`,
      place: devicePlace(id),
      here: local.account === id,
      off: !d.connected,
    };
  });
}

// This computer's tab button and the path bar's tree button open the whole tree (design W7, tree.ts);
// what it can't do on its own comes from here.
treeHooks.eject = (path) => {
  const d = local.drives.find((x) => x.path.replace(/[\\/]+$/, "") === path.replace(/[\\/]+$/, ""));
  if (d) return ejectDrive(d);
};
treeHooks.addNas = addAccount;
treeHooks.devices = devices;
treeHooks.favorites = () => favorites().filter((f) => f.account === undefined);
