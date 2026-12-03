#!/usr/bin/env node
// Renders the tray menu's icons (src-tauri/icons/menu/*.png) from the app's own stroke icons in
// src/icons.ts, so the menu and the window share one look. macOS only (uses `sips`); run it again
// after changing an icon used here, and commit the PNGs.
//
// Native menus don't recolor images for light/dark, so plain icons use a mid gray that reads on
// both, and status icons a color (blue = running, green = done, amber = needs you, red = failed).

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const GRAY = "#8E8E93";
const BLUE = "#0A84FF";
const GREEN = "#34C759";
const AMBER = "#FF9F0A";
const RED = "#FF3B30";
/** 18 pt in the menu, drawn at 2× for Retina. */
const PX = 36;

// file → [icon name in icons.ts (or inline SVG body), color]
const WANT = {
  up: ["arrowUp", GRAY],
  down: ["arrowDown", GRAY],
  delete: ["trash", GRAY],
  copy: ["swap", GRAY],
  move: ["arrowRight", GRAY],
  dup: ["copy", GRAY],
  done: ["check", GREEN],
  failed: ["alert", RED],
  cancelled: ["x", GRAY],
  transfers: ["swap", GRAY],
  "transfers-on": ["swap", BLUE],
  account: ["cloud", GRAY],
  "account-on": ["check", BLUE],
  add: ["plus", GRAY],
  "sync-run": ["refresh", BLUE],
  "sync-ok": ["check", GREEN],
  "sync-warn": ["alert", AMBER],
  "sync-fail": ["alert", RED],
  "sync-paused": ["pause", GRAY],
  "sync-new": ["clock", GRAY],
  "sync-open": ["syncFolder", GRAY],
  show: ["laptop", GRAY],
  updates: ["update", GRAY],
  quit: ['<path d="M12 3v8"/><path d="M6.3 6.8a8 8 0 1 0 11.4 0"/>', GRAY],
};

const src = readFileSync(new URL("../src/icons.ts", import.meta.url), "utf8");
/** The SVG body of `name: svg('…')` (one or more lines). */
function body(name) {
  const m = src.match(new RegExp(`\\n  ${name}: svg\\(\\s*'([^']*)'`));
  if (!m) throw new Error(`icon "${name}" not found in src/icons.ts (or not a plain svg('…') icon)`);
  return m[1];
}

const out = new URL("../src-tauri/icons/menu/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), "menu-icons-"));
try {
  for (const [file, [name, color]] of Object.entries(WANT)) {
    const inner = name.startsWith("<") ? name : body(name);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${PX}" height="${PX}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
    const s = join(tmp, `${file}.svg`);
    writeFileSync(s, svg);
    execFileSync("sips", ["-s", "format", "png", s, "--out", join(out, `${file}.png`)], { stdio: "ignore" });
  }
  console.log(`${Object.keys(WANT).length} icons → ${out}`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
