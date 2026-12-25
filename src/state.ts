// Global app state shared across modules. Pane-specific state lives on each `Pane`.

import type { Experimental, IPhoneDevice, Profile, Settings } from "./types";
import { store } from "./util";

export const app = {
  /** Saved accounts (from the backend's config.json). */
  settings: {
    profiles: [],
    active: "",
    download_dir: "",
    general: {
      run_in_background: true,
      check_updates: true,
      auto_sizes: true,
      remote_sizes: false,
      experimental: {} as Experimental,
      speed_limit_kbps: 0,
      open_in_app: {
        image: true,
        video: true,
        pdf: true,
        audio: true,
        text: true,
        book: true,
        archive: true,
        office: true,
      },
      open_with: {},
      thumb_cache_mb: 512,
      swipe_panes: true,
      swipe_media: true,
      keep_in_dock: true,
      move_originals: "trash",
      edit_office: true,
      csv_as_sheet: true,
      book_layout: "scroll",
      jump_menu: { windows: true, folders: true, recent: false },
    },
  } as Settings,
  /** iPhones / iPads (experimental): connected, or with a backup here (devices.rs). */
  devices: [] as IPhoneDevice[],
  /** Show dotfiles in the local pane. */
  showHidden: store.get("hidden") === "1",
};

/** The default account (tray ✓, new views), or null before the first account is added. Each remote
 * view has its own account: use `pane.profile()` for anything about a view. */
export function activeProfile(): Profile | null {
  const s = app.settings;
  return s.profiles.find((p) => p.id === s.active) ?? s.profiles[0] ?? null;
}

/** Account ids of devices: `iphone:<UDID>` (devices.rs). */
export const DEVICE_PREFIX = "iphone:";
export const isDevice = (account: string | null | undefined) => !!account?.startsWith(DEVICE_PREFIX);

/** An iPhone / iPad opened on this computer's side (drives.ts), as tabs, windows and the saved layout
 *  keep it: `::device/<UDID>/<folder>`. The device's one container is iphone.rs `ROOT`. */
const DEVICE_PLACE = "::device/";
export const DEVICE_ROOT = "iPhone";
export const devicePlace = (account: string, prefix = "") =>
  `${DEVICE_PLACE}${account.slice(DEVICE_PREFIX.length)}/${prefix}`;
export function parseDevicePlace(path: string): { account: string; prefix: string } | null {
  if (!path.startsWith(DEVICE_PLACE)) return null;
  const rest = path.slice(DEVICE_PLACE.length);
  const i = rest.indexOf("/");
  const udid = i < 0 ? rest : rest.slice(0, i);
  return udid ? { account: DEVICE_PREFIX + udid, prefix: i < 0 ? "" : rest.slice(i + 1) } : null;
}
/** A path of this computer's file system (or its page of drives), not a folder on a device. */
export const isFsPath = (p: string) => /^([/\~]|[A-Za-z]:|::)/.test(p);

/** The tour's Sample storage (sample.ts): an account that lives only in memory, while `on`. */
export const SAMPLE_ID = "sample:storage";
export const sampleMode = { on: false };
export const isSample = (account: string | null | undefined) => account === SAMPLE_ID;
const SAMPLE_PROFILE: Profile = {
  id: SAMPLE_ID,
  kind: "s3",
  name: "Sample storage",
  endpoint: "sample",
  region: "",
  access_key: "",
  secret_key: "",
  bucket: "",
  path_style: true,
  color: "teal",
};

/** A saved account, or a device's (no saved profile: built from the Devices list). Null when it's
 * gone, or a device while the iPhone experiment is off. */
export function profileOf(id: string | null | undefined): Profile | null {
  if (!id) return null;
  if (isSample(id)) return sampleMode.on ? SAMPLE_PROFILE : null;
  if (!isDevice(id)) return app.settings.profiles.find((p) => p.id === id) ?? null;
  if (!exp("iphone")) return null;
  const udid = id.slice(DEVICE_PREFIX.length);
  const d = app.devices.find((x) => x.udid === udid);
  return {
    id,
    kind: "iphone",
    name: d?.name ?? deviceNames()[udid] ?? "iPhone",
    endpoint: udid,
    region: "",
    access_key: "",
    secret_key: "",
    bucket: "",
    path_style: true,
    cert_pin: "",
    project: "",
    key_file: "",
  };
}

/** Device names seen before, for a view on a device that isn't listed any more. */
export function deviceNames(): Record<string, string> {
  try {
    return JSON.parse(store.get("deviceNames") ?? "{}");
  } catch {
    return {};
  }
}

export function rememberDevices(list: IPhoneDevice[]) {
  const names = deviceNames();
  for (const d of list) names[d.udid] = d.name;
  store.set("deviceNames", JSON.stringify(names));
}

/** Is experimental feature `k` turned on (Settings → Experimental)? */
export const exp = (k: keyof Experimental) => !!app.settings.general.experimental?.[k];
