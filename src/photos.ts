// What a picture file says about itself that printing and editing need (photoedit.rs).

import { invoke } from "./ipc";
import type { Pane } from "./pane";
import type { Item } from "./types";

/** `photoedit::PhotoInfo`. */
export type PictureInfo = {
  /** Dots an inch the file asks to be printed at (72 when it says nothing). */
  dpi: number;
  animated: boolean;
  hdr: boolean;
  /** There's a date or camera, a location, to keep. */
  taken: boolean;
  location: boolean;
};

export const NO_INFO: PictureInfo = { dpi: 72, animated: false, hdr: false, taken: false, location: false };

/** Where a pane's file is for the backend: an account + container, or this computer. */
export const whereIs = (p: Pane, e: Item) => ({
  account: p.isRemote ? p.account : "~local",
  container: p.isRemote ? p.bucket : "f",
  key: e.key,
});

export const pictureInfo = (p: Pane, e: Item) => invoke<PictureInfo>("photo_info", whereIs(p, e)).catch(() => NO_INFO);
