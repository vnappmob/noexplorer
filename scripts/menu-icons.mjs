#!/usr/bin/env node
// Renders the tray menu's icons (src-tauri/icons/menu/*.png) from the app's own stroke icons in
// src/icons.ts, so the menu and the window share one look. macOS only (uses `sips`); run it again
// after changing an icon used here, and commit the PNGs.
//
// Like the macOS Battery / Control Center menus: a white glyph on a filled circle. Native menus
// don't recolor images for light/dark, and a filled circle reads on both. Gray = plain, blue =
// running or in use, green = done, amber = needs you, red = failed. Accounts: their own color.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const GRAY = "#8E8E93";
const WHITE = "#FFFFFF";
const BLUE = "#0A84FF";
const GREEN = "#34C759";
const AMBER = "#FF9F0A";
const RED = "#FF3B30";
/** 18 pt in the menu, drawn at 2× for Retina. */
const PX = 36;

// file → [icon name in icons.ts (or inline SVG body), circle color]
const WANT = {
  up: ["arrowUp", BLUE],
  down: ["arrowDown", BLUE],
  delete: ["trash", BLUE],
  copy: ["swap", BLUE],
  move: ["arrowRight", BLUE],
  dup: ["copy", BLUE],
  done: ["check", GREEN],
  failed: ["alert", RED],
  cancelled: ["x", GRAY],
  transfers: ["swap", GRAY],
  "transfers-on": ["swap", BLUE],
  add: ["plus", GRAY],
  "sync-run": ["refresh", BLUE],
  "sync-ok": ["check", GREEN],
  "sync-warn": ["alert", AMBER],
  "sync-fail": ["x", RED],
  "sync-paused": ["pause", GRAY],
  "sync-new": ["pause", GRAY],
  "sync-open": ["syncFolder", GRAY],
  show: ["laptop", GRAY],
  window: ["window", GRAY],
  "window-new": ['<rect x="3" y="4.5" width="18" height="15" rx="2.5"/><path d="M3 9h18"/><path d="M12 12v5M9.5 14.5h5"/>', GRAY],
  updates: ["update", GRAY],
  quit: ['<path d="M12 3v8"/><path d="M6.3 6.8a8 8 0 1 0 11.4 0"/>', GRAY],
};

// Accounts (v2, M5): each account's own color (src/colors.ts, light values); the open one shows ✓.
const ACCOUNT_COLORS = { violet: "#7c5cd6", cyan: "#0e9bb5", pink: "#cf4f93", teal: "#14907a", olive: "#7f8a1c", slate: "#5f6b7d" };
for (const [key, color] of Object.entries(ACCOUNT_COLORS)) {
  WANT[`account-${key}`] = ["cloud", color];
  WANT[`account-${key}-on`] = ["check", color];
}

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
    // The 24-unit glyph shrunk into the circle; a thicker stroke keeps it legible that small.
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${PX}" height="${PX}" viewBox="0 0 24 24"><circle cx="12" cy="12" r="12" fill="${color}"/><g transform="translate(5.5 5.5) scale(0.54)" fill="none" stroke="${WHITE}" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round">${inner}</g></svg>`;
    const s = join(tmp, `${file}.svg`);
    writeFileSync(s, svg);
    execFileSync("sips", ["-s", "format", "png", s, "--out", join(out, `${file}.png`)], { stdio: "ignore" });
  }
  console.log(`${Object.keys(WANT).length} icons → ${out}`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
