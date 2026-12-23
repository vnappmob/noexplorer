// Stroke icons (24px grid, currentColor) used by the markup (`<span data-icon="name">`, filled in
// by `hydrateIcons`) and by menus/rows built in code (`icon("name")`). Keep them simple: one
// look for the whole app (see docs/DECISIONS.md ADR-019).

const svg = (body: string, extra = "") =>
  `<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${extra}>${body}</svg>`;

/** The folded page every document kind starts from (the `doc` icon). */
const PAGE = '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>';

export const ICONS: Record<string, string> = {
  search: svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>'),
  folderPlus: svg(
    '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 11v5M9.5 13.5h5"/>',
  ),
  refresh: svg('<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>'),
  // Sync folders: a folder with two-way arrows (not the circular arrow of refresh).
  syncFolder: svg(
    '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M8 12h8l-2-2M16 15H8l2 2"/>',
  ),
  more: `<svg class="i" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>`,
  chevDown: svg('<path d="m6 9 6 6 6-6"/>'),
  chevRight: svg('<path d="m9 6 6 6-6 6"/>'),
  chevLeft: svg('<path d="m15 6-6 6 6 6"/>'),
  chevUp: svg('<path d="m6 15 6-6 6 6"/>'),
  expand: svg('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
  shrink: svg('<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>'),
  zoomIn: svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4M11 8v6M8 11h6"/>'),
  zoomOut: svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4M8 11h6"/>'),
  arrowUp: svg('<path d="M12 19V5M6 11l6-6 6 6"/>'),
  arrowRight: svg('<path d="M5 12h14M13 6l6 6-6 6"/>'),
  arrowLeft: svg('<path d="M19 12H5M11 6l-6 6 6 6"/>'),
  arrowDown: svg('<path d="M12 5v14M6 13l6 6 6-6"/>'),
  copy: svg('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>'),
  sigma: svg('<path d="M18 5H6l6 7-6 7h12"/>'),
  gauge: svg('<path d="M4 18a8 8 0 1 1 16 0"/><path d="m12 14 4-5"/>'),
  compare: svg('<path d="M4 8h13l-3-3M20 16H7l3 3"/>'),
  split: svg('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 12h18"/>'),
  sliders: svg(
    '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
  ),
  eyeOff: svg(
    '<path d="M10.6 5.1A10.6 10.6 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-2.6 3.6M6.6 6.6C3.9 8.4 2 12 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2M3 3l18 18"/>',
  ),
  eye: svg('<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'),
  external: svg('<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/>'),
  link: svg(
    '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  ),
  share: svg(
    '<path d="M12 3v12M8 7l4-4 4 4"/><path d="M6 11H5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-1"/>',
  ),
  trash: svg('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/>'),
  check: svg('<path d="m5 12 5 5L20 7"/>'),
  x: svg('<path d="M6 6l12 12M18 6 6 18"/>'),
  // The viewer's frame (design X, frame.ts, player.ts, textview.ts).
  minus: svg('<path d="M5 12h14"/>'),
  wrapLines: svg('<path d="M4 6h16M4 12h13a3 3 0 0 1 0 6h-4M4 18h4"/><path d="m15 16-2 2 2 2"/>'),
  bullets: svg('<path d="M9 6h11M9 12h11M9 18h11"/><path d="M4.5 6h.01M4.5 12h.01M4.5 18h.01" stroke-width="2.6"/>'),
  tasks: svg(
    '<rect x="3.5" y="4" width="6" height="6" rx="1.2"/><path d="m5 7 1.2 1.2L8.3 6M13 7h8M13 17h8"/><rect x="3.5" y="14" width="6" height="6" rx="1.2"/>',
  ),
  quote: svg('<path d="M5 6v12M10 8h10M10 12h10M10 16h6"/>'),
  code: svg('<path d="m8 7-5 5 5 5M16 7l5 5-5 5"/>'),
  table: svg('<rect x="3.5" y="5" width="17" height="14" rx="1.5"/><path d="M3.5 10h17M3.5 14.5h17M12 5v14"/>'),
  rule: svg('<path d="M7 6h10M7 18h10"/><path d="M4 12h16" stroke-width="2.8"/>'),
  lineNumbers: svg('<path d="M10 6h10M10 12h10M10 18h10M4 5v3M4 11h2l-2 3h2M4 17h2v3H4"/>'),
  volume: svg('<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16.5 9a4 4 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11"/>'),
  muted: svg('<path d="M4 9v6h4l5 4V5L8 9z"/><path d="m17 9.5 5 5M22 9.5l-5 5"/>'),
  back10: svg(
    '<path d="M5 9a8 8 0 1 1-1 5"/><path d="M4 4v5h5"/><path d="M9.5 11v5M9.5 11l-1 .7" stroke-width="1.5"/><rect x="12" y="11" width="3.4" height="5" rx="1.6" stroke-width="1.5"/>',
  ),
  fwd10: svg(
    '<path d="M19 9a8 8 0 1 0 1 5"/><path d="M20 4v5h-5"/><path d="M9.5 11v5M9.5 11l-1 .7" stroke-width="1.5"/><rect x="12" y="11" width="3.4" height="5" rx="1.6" stroke-width="1.5"/>',
  ),
  rename: svg('<path d="M11 7H4v10h7M19 7h1v10h-1M15 4v16M13 4h4M13 20h4"/>'),
  path: svg('<path d="M9 19 15 5M5 12h.01M19 12h.01"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  home: svg('<path d="M4 11 12 4l8 7"/><path d="M6 10v9h12v-9"/>'),
  drive: svg('<rect x="3" y="13" width="18" height="7" rx="2"/><path d="M5 13 7.5 5h9L19 13"/><path d="M7 16.5h.01"/>'),
  // A memory card or USB stick (removable drives).
  sdcard: svg('<path d="M7 3h7l4 4v13a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M10 3v4M13 3v4"/>'),
  // A network share (a NAS mounted by the system).
  network: svg('<rect x="3" y="4" width="18" height="7" rx="2"/><path d="M7 7.5h.01M12 11v5M5 19h14M12 16v3"/>'),
  eject: svg('<path d="M12 5 5 13h14z"/><path d="M5 18h14"/>'),
  desktop: svg('<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>'),
  download: svg('<path d="M12 4v10M8 10l4 4 4-4M5 20h14"/>'),
  doc: svg('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>'),
  pause: svg('<path d="M9 5v14M15 5v14"/>'),
  print: svg('<path d="M7 9V3.5h10V9"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M7 14h10v6.5H7z"/>'),
  slides: svg('<rect x="3" y="4" width="18" height="12" rx="1.5"/><path d="M12 16v4M8.5 20h7"/>'),
  sorter: svg(
    '<rect x="3.5" y="4.5" width="7" height="6" rx="1"/><rect x="13.5" y="4.5" width="7" height="6" rx="1"/><rect x="3.5" y="13.5" width="7" height="6" rx="1"/><rect x="13.5" y="13.5" width="7" height="6" rx="1"/>',
  ),
  normal: svg('<rect x="3" y="4.5" width="18" height="15" rx="1.5"/><path d="M8 4.5v15"/>'),
  notes: svg('<rect x="4" y="3.5" width="16" height="17" rx="1.5"/><path d="M8 8.5h8M8 12h8M8 15.5h5"/>'),
  menu: svg('<path d="M4 7h16M4 12h16M4 17h16"/>'),
  play: svg('<path d="M8 5l11 7-11 7z"/>'),
  phone: svg('<rect x="6.5" y="2.5" width="11" height="19" rx="2.5"/><path d="M10.5 18.5h3"/>'),
  cloud: svg('<path d="M7 18a5 5 0 1 1 .9-9.9A6 6 0 0 1 19 10a4 4 0 0 1-1 8z"/>'),
  bucket: svg('<path d="M4 7h16l-2 12a2 2 0 0 1-2 1.7H8A2 2 0 0 1 6 19z"/><ellipse cx="12" cy="7" rx="8" ry="2.5"/>'),
  grid: svg('<path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"/>'),
  list: svg('<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>'),
  // Gallery view: one big picture over a strip of small ones.
  gallery: svg(
    '<rect x="3" y="3" width="18" height="12" rx="2"/><rect x="3" y="18" width="5" height="3" rx="1"/><rect x="9.5" y="18" width="5" height="3" rx="1"/><rect x="16" y="18" width="5" height="3" rx="1"/>',
  ),
  // Tile size slider ends: a small and a big square.
  tileS: svg('<rect x="8" y="8" width="8" height="8" rx="1.5"/>'),
  tileL: svg('<rect x="4" y="4" width="16" height="16" rx="2.5"/>'),
  star: svg('<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9 6.8 19.6l1-5.8-4.3-4.1 5.9-.9z"/>'),
  folder: svg('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
  // Several folders: one in front of another (the gallery's folder tile).
  folders: svg(
    '<path d="M2 10a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z"/><path d="M6 8V6a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2h-2"/>',
  ),
  image: svg(
    '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5L5 20"/>',
  ),
  film: svg('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m10 9 5 3-5 3z"/>'),
  music: svg('<path d="M9 18V6l11-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>'),
  archive: svg(
    '<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4"/>',
  ),
  rotateLeft: svg('<path d="M4 9a8 8 0 1 1-.5 5"/><path d="M4 4v5h5"/>'),
  rotateRight: svg('<path d="M20 9a8 8 0 1 0 .5 5"/><path d="M20 4v5h-5"/>'),
  flip: svg('<path d="M12 3v18" stroke-dasharray="2 3"/><path d="M9 7 3 18h6zM15 7l6 11h-6z"/>'),
  crop: svg('<path d="M7 2v15h15"/><path d="M2 7h15v15"/>'),
  pencil: svg('<path d="M4 20h4L19 9l-4-4L4 16z"/>'),
  undo: svg('<path d="M8 5 4 9l4 4"/><path d="M4 9h10a5.5 5.5 0 0 1 0 11h-4"/>'),
  redo: svg('<path d="m16 5 4 4-4 4"/><path d="M20 9H10a5.5 5.5 0 0 0 0 11h4"/>'),
  save: svg(
    '<path d="M5 4h11l4 4v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z"/><path d="M8 4v5h7V4M8 20v-6h8v6"/>',
  ),
  update: svg('<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/><path d="M12 8v5l3 2"/>'),
  tree: svg(
    '<path d="M5 4v12a2 2 0 0 0 2 2h3M5 9h5"/><rect x="12" y="6" width="8" height="5" rx="1.5"/><rect x="12" y="15" width="8" height="5" rx="1.5"/>',
  ),
  help: svg(
    '<circle cx="12" cy="12" r="9"/><path d="M9.6 9.3a2.5 2.5 0 0 1 4.8.9c0 1.7-2.4 2.2-2.4 3.6"/><path d="M12 17.2h.01"/>',
  ),
  info: svg('<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5h.01"/>'),
  flask: svg('<path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.8 3h10.4a2 2 0 0 0 1.8-3l-5-9V3"/><path d="M7.5 14h9"/>'),
  key: svg('<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M16 7l3 3"/>'),
  sun: svg(
    '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  ),
  lock: svg('<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'),
  bolt: svg('<path d="M13 3 5 13.5h6L10 21l8-10.5h-6z"/>'),
  clock: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  calendar: svg('<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/>'),
  shield: svg('<path d="M12 3 5 6v5c0 4.5 3 8.4 7 10 4-1.6 7-5.5 7-10V6z"/><path d="m9 12 2 2 4-4"/>'),
  alert: svg(
    '<path d="M10.3 4.2 2.6 17.5A2 2 0 0 0 4.3 20.5h15.4a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0z"/><path d="M12 10v4M12 17h.01"/>',
  ),
  history: svg('<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 8v4l3 2"/>'),
  filter: svg('<path d="M4 5h16l-6 7.5V19l-4 2v-8.5z"/>'),
  // Freeze panes: a sheet whose top row and first column stay.
  freeze: svg(
    '<rect x="3.5" y="4" width="17" height="16" rx="1.5"/><path d="M3.5 9.5h17M9 4v16"/><path d="M4 6.7h16M6.2 5v14" stroke-width="3" opacity=".35"/>',
  ),
  // The format bar of a sheet being edited (officebar.ts).
  cut: svg('<circle cx="6" cy="7" r="2.5"/><circle cx="6" cy="17" r="2.5"/><path d="M8.2 8.3 20 17M8.2 15.7 20 7"/>'),
  paste: svg('<rect x="5" y="5" width="14" height="16" rx="2"/><path d="M9 5V3.5h6V5M9 11h6M9 15h4"/>'),
  painter: svg('<path d="M5 4h12v5H5zM17 6.5h3V12h-8v3M10.5 15h3v6h-3z"/>'),
  bucketFill: svg(
    '<path d="m11 4 7 7-7 7-7-7zM11 4 9 2M4.5 11h13M20 15s-1.5 2-1.5 3a1.5 1.5 0 0 0 3 0c0-1-1.5-3-1.5-3z"/>',
  ),
  borders: svg('<rect x="4" y="4" width="16" height="16"/><path d="M4 12h16M12 4v16"/>'),
  alignLeft: svg('<path d="M4 6h16M4 11h10M4 16h16M4 21h8"/>'),
  alignCenter: svg('<path d="M4 6h16M7 11h10M4 16h16M8 21h8"/>'),
  alignRight: svg('<path d="M4 6h16M10 11h10M4 16h16M12 21h8"/>'),
  wrapText: svg('<path d="M4 6h16M4 12h13a3 3 0 0 1 0 6h-4l2-2M13 18l2 2M4 18h5"/>'),
  merge: svg(
    '<rect x="3.5" y="6" width="17" height="12" rx="1"/><path d="M7 12h3.5M9 10.5l1.5 1.5L9 13.5M17 12h-3.5M15 10.5 13.5 12l1.5 1.5"/>',
  ),
  sortAz: svg('<path d="M7 4v16M4 17l3 3 3-3M13 6h4M13 11h6M13 16h8"/>'),
  sortZa: svg('<path d="M7 4v16M4 17l3 3 3-3M13 6h8M13 11h6M13 16h4"/>'),
  swap: svg('<path d="M4 9h15l-4-4M20 15H5l4 4"/>'),
  window: svg('<rect x="3" y="4.5" width="18" height="15" rx="2.5"/><path d="M3 9h18"/>'),
  // Open in a new window: a window with a +, not the arrow of `external` (another app).
  windowPlus: svg(
    '<path d="M21 11V7a2.5 2.5 0 0 0-2.5-2.5h-13A2.5 2.5 0 0 0 3 7v10a2.5 2.5 0 0 0 2.5 2.5H12M3 9h18M18 14.5v7M14.5 18h7"/>',
  ),
  tabs: svg('<path d="M3 19V8a2 2 0 0 1 2-2h4.5a2 2 0 0 1 2 2v1H19a2 2 0 0 1 2 2v8"/><path d="M2 19h20"/>'),
  laptop: svg('<rect x="5" y="5" width="14" height="10" rx="1.5"/><path d="M3 19h18"/>'),
  // File kinds (design F14): drawn here, never another company's logo; the extension chip says the
  // exact type. Documents start from `doc`'s folded page.
  fDoc: svg(PAGE + '<path d="M8.5 11.5h4M8.5 14.5h7M8.5 17.5h7"/>'),
  fSheet: svg(PAGE + '<path d="M8 11h8v7H8zM8 14.5h8M12 11v7"/>'),
  fSlides: svg('<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M12 16v4M8.5 20h7M7 8.5h6M7 11.5h3.5"/>'),
  // A solid band with PDF knocked out: three stroked letters don't fit inside the page at 16 px.
  fPdf: svg(
    PAGE +
      '<rect x="3" y="12" width="14" height="6.4" rx="1.2" fill="currentColor" stroke="none"/><text x="10" y="16.8" text-anchor="middle" font-size="4.9" font-weight="800" font-family="system-ui,-apple-system,sans-serif" letter-spacing=".15" stroke="none" style="fill:var(--bg)">PDF</text>',
  ),
  fText: svg(PAGE + '<path d="M8.5 13h6M8.5 16h4"/>'),
  fCode: svg(PAGE + '<path d="m10 12-2 2.5 2 2.5M14 12l2 2.5-2 2.5"/>'),
  fData: svg(
    '<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3"/>',
  ),
  fFont: svg('<path d="m3.5 19 5-14 5 14M5.6 14h5.8"/><circle cx="17.5" cy="16" r="2.6"/><path d="M20.1 13v6"/>'),
  fBook: svg(
    '<path d="M5 5.5A2.5 2.5 0 0 1 7.5 3H19v15H7.5A2.5 2.5 0 0 0 5 20.5z"/><path d="M5 20.5A2.5 2.5 0 0 1 7.5 18H19v3H7.5A2.5 2.5 0 0 1 5 20.5"/>',
  ),
  fDesign: svg('<path d="m12 3 6 9-6 9-6-9z"/><circle cx="12" cy="12" r="1.6"/><path d="M12 3v7.4"/>'),
  fModel: svg('<path d="M12 3 4 7.5v9L12 21l8-4.5v-9z"/><path d="M4 7.5 12 12l8-4.5M12 12v9"/>'),
  fDisk: svg('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.5"/>'),
  fApp: svg('<path d="M12 3 4 7v10l8 4 8-4V7z"/><path d="m4 7 8 4 8-4M12 11v10"/>'),
};

export const icon = (name: string) => ICONS[name] ?? "";

/** Fills every `<… data-icon="name">` in `root` with its SVG (idempotent). */
export function hydrateIcons(root: ParentNode = document) {
  root.querySelectorAll<HTMLElement>("[data-icon]").forEach((el) => {
    if (!el.firstElementChild) el.innerHTML = icon(el.dataset.icon!);
  });
}
