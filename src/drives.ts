// This computer's drives (design W5/W6): the ▾ menu on this computer's tab (drives first, with how
// full each is and ⏏ for the ones that eject, then Home and the common folders, favorites, cloud),
// ejecting, and Windows' This PC page. The tab itself is named after the drive in pane.ts.
// Network shares mounted by the system aren't listed here: a NAS belongs on the remote side, so the
// menu ends with a way to add it there instead. iPhones and iPads by cable are listed (Devices), and
// open in this computer's pane like a memory card (pane.ts `onDevice`).

import { driveIcon, driveSpace, placeOf } from "./files";
import { cameFromPlace } from "./tree";
import { invoke } from "./ipc";
import { favoritesMenuItems } from "./favorites";
import { local } from "./panes";
import { openMenu, type MenuItem } from "./popover";
import { addAccount } from "./settings";
import type { Drive } from "./types";
import { $, DRIVES, fail, fmtSize, IS_WIN, toast } from "./util";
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

/** One drive as a menu row: free space and a bar under the name, ⏏ at the end when it ejects. */
function driveItem(d: Drive, on: string): MenuItem {
  return {
    label: d.name,
    icon: driveIcon(d),
    sub: driveSpace(d, fmtSize) || d.path,
    meter: used(d),
    title: d.path,
    checked: d.path === on,
    run: () => (cameFromPlace(local, ""), local.go(d.path)),
    side: d.eject ? { icon: "eject", title: `Eject ${d.name}`, run: () => ejectDrive(d), always: true } : undefined,
  };
}

const dateOf = (ms: number) => new Date(ms).toLocaleDateString(undefined, { dateStyle: "medium" });

/** iPhones and iPads (experimental, devices.rs): plugged in now, or with a backup here. They open on
 *  this computer's side like a memory card; anything reached over the network belongs on the remote side. */
function deviceItems(): MenuItem[] {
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
      icon: "phone",
      iconClass: d.connected ? undefined : "off",
      checked: local.account === id,
      run: () => local.go(devicePlace(id)),
    };
  });
}

/** This computer's ▾, like a remote tab's account menu. */
export function openDrivesMenu() {
  const on = local.drive.path;
  const drives: MenuItem[] = ownDrives().map((d) => driveItem(d, on));
  // Windows: the page of all drives, which is also what's above a drive's top (local.rs DRIVES).
  if (IS_WIN)
    drives.unshift({
      label: "This PC",
      icon: "drive",
      sub: "All drives",
      checked: on === DRIVES,
      run: () => local.go(DRIVES),
    });
  const places = local.roots
    .filter((r) => !/^💽/u.test(r.name))
    .map((r) => ({ ...placeOf(r), path: r.path, run: () => (cameFromPlace(local, r.path), local.go(r.path)) }));
  const folders = places.filter((m) => !m.cloud).map((m) => ({ ...m, sub: m.path, checked: local.cwd === m.path }));
  const cloud = places.filter((m) => m.cloud).map((m) => ({ ...m, title: m.path, checked: m.path === on }));
  const favs = favoritesMenuItems("local", (f) => local.go(f.path));
  const devices = deviceItems();
  const all: MenuItem[] = [
    { header: "Drives" },
    ...drives,
    ...(devices.length ? [{ sep: true as const }, { header: "Devices" }, ...devices] : []),
    ...(folders.length ? [{ sep: true as const }, ...folders] : []),
    ...(favs.length ? [{ sep: true as const }, { header: "Favorites" }, ...favs] : []),
    ...(cloud.length ? [{ sep: true as const }, { header: "Cloud" }, ...cloud] : []),
    { sep: true },
    { label: "Add a NAS or server as remote…", icon: "plus", run: addAccount },
  ];
  openMenu($("tab-local"), all, { width: 300 });
}
