# NoExplorer design reference

> The UI standard. Read it before adding any button, chip, badge, menu item or dialog.
> It describes what the app already does well (v0.3 redesign, ADR-019; v2 window, ADR-061) and fixes
> the places where it drifted. When code and this file disagree, this file wins; fix the code or update
> this file in the same change. Section 9 lists the known violations.

## 1. Principles

1. **Content first, quiet chrome.** Files are the product. Chrome is gray (`--fg2`/`--muted`),
   borderless icon buttons (`.ib`), and gets color only when something is wrong or selected.
2. **One accent, one meaning.** `--accent` means "you / selected / in progress / where it goes".
   Status uses the status set (§2.2), never new one-off hues. The one exception: file icons are
   colored by type (`--ft-*`, eight hues, the rest gray), and Settings → Appearance can turn it off.
3. **Each row of chrome has a job and a cap.** Header row 1 = *where* (account, bucket) + view
   tools. Row 2 = *path*. Neither grows. A new feature gets a menu item, a shortcut and a ⌘K
   entry first; an always-visible control only if it passes the checklist (§10).
4. **Status is a badge on the thing it describes, not a chip next to it.** A sync pair's state
   sits on its folder icon (rows) or after the folder's crumb (path bar). Words go in the tooltip
   and in the detail view.
5. **Three ways in for every action:** right-click (and ⋯, the same menu), keyboard, ⌘K.
   Buttons are shortcuts to those, not the only door.
6. **Progress lives in the transfer ring, the beam and the tray.** No system notifications, no
   modal progress. Errors belong to the view they happened in (`Pane.notice`), toasts only for
   results of an action the user just took.
7. **Idle is idle** (ADR-057). Nothing animates unless work is running, and nothing animates
   while the window is hidden.

## 2. Tokens

All tokens live on `:root` in `src/styles.css` and are redefined twice for dark (the
`prefers-color-scheme` block and `[data-theme="dark"]`). A new token goes in all three places.

### 2.1 Surfaces and text

| Token | Light | Dark | Use |
|---|---|---|---|
| `--ground` | #edeff3 | #0d0f14 | Window background behind the pane cards |
| `--bg` | #ffffff | #14171e | Pane cards, dialogs, menus, inputs |
| `--bg2` | #f4f5f8 | #1a1e26 | Path bar, disk bar, quiet fills, secondary buttons |
| `--hover` | #eef0f4 | #232833 | Hover fill for rows, `.ib`, menu rows; neutral icon tiles |
| `--fg` | #16181d | #f1f3f7 | Primary text, the current crumb |
| `--fg2` | #4b5160 | #a9b0bf | Secondary text, icon buttons at rest (≥ 7:1) |
| `--muted` | #6b7180 | #8a91a0 | Tertiary text, counts, sublabels, `off` status (≥ 4.5:1) |
| `--faint` | #a0a5b1 | #5c6372 | Separators, chevrons, [?] glyphs. Never for text people must read |
| `--line` / `--line2` | #e1e4ea / #c9cdd6 | #232833 / #2e3441 | Borders at rest / on hover and on the active pane |
| `--accent` | #2f5bea | #8faeff | Selection ring, focus, primary button, drop target, `busy` |
| `--accent-soft` | #e8eeff | #22325e | Toggled `.ib.on`, account icon tile, checked menu row, search strip |
| `--accent-ring` | 18% accent | 20% accent | Focus halo on inputs and open chips |
| `--sel` / `--sel-ring` | #e8eeff / #c7d5ff | #1f2a44 / #34508f | Selected rows (full in the active pane, 60% in the other) |
| `--folder-fill` | #dce5ff | #22325e | Folder icon fill |
| `--bucket-soft` / `--bucket-ink` | #fff4de / #a15c00 | #3a2a12 / #ffb547 | Bucket identity only (chip tile, menu tile). Not a status color |
| `--dock` / `--dock-fg` | #16181d / #e9ecf3 | #262b36 / #f1f3f7 | Dark floating surfaces: custom tooltips (`.sy-tip`) |

### 2.2 Status set (one system for rows, path bar, tray, Sync window)

| State | Token | Light | Dark | Meaning | Glyph |
|---|---|---|---|---|---|
| ok | `--ok` | #1f9d55 | #4ade80 | In sync, done, verified | `check` |
| busy | `--busy` (= `--accent`) | | | Running, syncing, scanning | `refresh` (spins) |
| warn | `--warn` | #b26b00 | #ffb547 | Differences, held deletions, needs a look | `alert` |
| err | `--err` (= `--danger`) | #d92d20 | #ff6b5e | Failed, waiting for you | `x` |
| off | `--off` (= `--muted`) | | | Paused, not synced yet, not connected | `pause` |

- `--warn`, `--busy`, `--err`, `--off` live in `:root` (both themes; built 2026-12-04). Components set one
  local variable `--k` (as `.ico-sync` does) from a `k-<state>` class and read only `--k`. warn ▲ and
  err ✕ differ in shape as well as color; "not synced yet" is off, not a state of its own.
- A row's badge hangs 4px below the folder icon; `.row .name` has `padding-block: 4px` so its
  `overflow: hidden` doesn't cut the badge off.
- Text and glyphs drawn **on** a status or accent fill use `--on-fill`: #fff light,
  #0d0f14 dark. It replaces the `button.primary` color duplication and `.ico-sync { color: #fff }`.
- Tints: `color-mix(in srgb, var(--k) 14%, transparent)` at rest, 24% on hover. No other mixes.
- The favorite star uses `--star`: #f5b301 light, #ffc83d dark.

### 2.3 Spacing, radii, elevation, layers

- **Spacing scale (px):** 2 · 4 · 6 · 8 · 10 · 12 · 16 · 24. Gaps inside a control 6–8, between
  controls in a row 2 (path bar) or 6 (header), card padding 12–16, dialog padding 16–24.
  Off-scale values in use (1, 3, 5, 7, 14, 18) round to the nearest step when touched.
- **Radii** (built 2026-12-05): `--r-sm: 6px` (crumbs, kbd, small tags), `--r: 8px` (buttons, inputs, `.ib`,
  menu rows, toast), `--r-md: 10px` (chips, path bar, strips), `--r-lg: 12px` (menus, dialogs,
  cards, disk bar, Sync sections; replaces `--sy-r`), `--r-xl: 16px` (pane cards, Sync and
  Settings windows), `999px` (pills, dots, progress bars). 2/3/4/7/9/14/20/99 px are drift.
- **Elevation:** level 0 flat (`--ground`, path bar); level 1 `--shadow` (pane cards; none in
  dark); level 2 `--shadow-pop` (menus, popovers, the transfer ring panel, tooltips, toast, dialogs).
  Dialogs add the backdrop `rgba(0,0,0,.4)`. No third shadow value.
- **Layers (z-index):** pane internals 0–7 · beam 10 · transfer ring panel 20 · menus and
  popovers 60 · drop overlay 70–80 · toast 90. Dialogs use the top layer (`showModal`), so
  anything shown inside a dialog is built inside it (as the provider dropdown is).

### 2.4 Type

| Token | Value | Use |
|---|---|---|
| `--fs` | 14px default (Settings → Appearance) | Body, rows, menus, buttons |
| `--fs-sm` | `--fs` − 1 | Path input, search strip, secondary lines |
| `--fs-xs` | `--fs` − 2 | Counts, column header (uppercase, 600, 0.04em), tags, badges, tooltips |
| `calc(var(--fs) + 2px)` | | Dialog and section titles (600) |
| `calc(var(--fs) + 6px)` | | Big numbers (stat tiles, speed test) |
| `--sans` / `--mono` | Geist / Geist Mono | Mono only for paths being typed, URIs, sizes in tables, kbd |

- Every font size derives from `--fs`. Fixed px sizes are a bug, monogram badges included
  (use `em` inside a box sized from `--fs`).
- Weights: 400 body, 500 controls and crumbs, 600 current item, titles, headers. No 700.

### 2.5 Motion

| Kind | Duration | Easing |
|---|---|---|
| Hover / color / border | 120–150 ms | ease |
| Enter, expand, menus | 200–250 ms | ease-out |
| Bars and sizes (disk, progress width) | 300–350 ms | ease |
| Spinner | `spin` 1.2 s linear (one keyframe for the app; drop `sy-spin`, 0.8/1/1.4 s variants) | |

- An endless animation is allowed only on an element that exists **because** work is running
  (busy badge, loading bar, transfer ring, beam) and is removed or stopped when it ends.
- Every endless animation must be listed in the `prefers-reduced-motion` block and stop under
  `html[data-asleep]` (ADR-057).

## 3. Window anatomy

The v2 window (ADR-061, 0.5.3 onwards). Drawings of every part, and the proposals still under
review, are in the design reference artifact "NoExplorer v2 Rework"; chapter F there holds the
0.6 explorer work (copy / paste, conflicts, drag rules, inline rename, columns, Get Info).

Chapter F as built (Unreleased): the conflict dialog `#conflict` (conflict.ts: two compare rows,
three pictogram tiles Skip / Replace / Keep both, Merge for folders, "All N"), the inline rename
`input.rename` with its hint line, the type-to-select bubble `.typesel`, Get info `#info` (info.ts),
cut rows at 45 % opacity, the drag label's `op-copy` tint, column headers with grips and a ✓ menu
(columns.ts), and on Windows / Linux the menu row `#menubar` left of the search box (menubar.ts;
min 280 px kept for the search, menus that don't fit fold into ⋯ from the right). Items that can't
run are dimmed (`.mi.disabled`), never hidden.

```
┌ topbar 48px: [traffic lights | menu row (Win/Linux)] ── [⌘K search, max 480] ── [↑ update][speed][sync][settings] ┐
│ tab row: [▾ This computer tabs…]        (transfer ring)        [remote view tab ▾] │
│ ┌ this computer ─────────────────────┐ ┊ ┌ remote view 1 ───────────────────────────┐ │
│ │ line: ← [tree] crumbs ★ · tools ⋯  │ ┊ │ line: ← [bucket ▾] [tree] crumbs ★ · tools ⋯│ │
│ │ (context strip, if a mode)         │ ┊ │ cols  NAME · count/total   SIZE  MODIFIED  │ │
│ │ cols                               │ ┊ │ list / grid / gallery (virtualized)       │ │
│ │ list / grid / gallery              │ ┊ ├ view 2, 3: own tab on their top edge ────┤ │
│ │ footer: storage bar or device card │ ┊ │                                           │ │
└─┴────────────────────────────────────┴─┴─┴───────────────────────────────────────────┴─┘
Expanded (double-click a tab): one side fills the window, its folder tree on the outer edge.
```

| Area | Belongs here | Cap | Goes elsewhere |
|---|---|---|---|
| Topbar right (`.top-right`) | The update chip when one waits; Speed test, Sync folders, Settings; a dot badge on them for alerts | **3** icon buttons + the update chip | Any other global tool: ⌘K, Settings, tray menu |
| Topbar center | ⌘K search field only | 1 | |
| Tab row (`#tabs`) | This computer's tabs (▾ = drives and places), the top remote view's tab (▾ = accounts); the transfer ring in the middle while jobs exist | | Lower remote views carry their own tab on their top edge (W3) |
| Pane line (`header.src`) | ←, the folder tree button, crumbs (sync state on the crumb), ★, then filter, List · Grid · Gallery, details, new folder, ⋯ | Path part per §4; tools **4** + ⋯. Narrow: view switch and details fold into ⋯ | New pane-level actions: ⋯ menu (it is the right-click menu), ⌘K, shortcut |
| Context strip (under the line) | A temporary mode with an exit: search results (`.search-bar`) | **1** at a time, only while the mode is on | Persistent status: badges |
| Column header (`.cols`) | Sort headers; count + total (`.count`), selection summary, loading bar | Text only + the count button | |
| List / grid / gallery | Rows, tiles, notices (`Pane.notice`), empty state | | |
| Footer (this computer only) | The disk's storage bar, or the iPhone / iPad card on a device | 1 | |
| Transfer ring panel | Running and finished transfers, resume banner, each with its route | | Never per-pane errors |

## 4. Path bar (row 2) — the spec

Approved by the maintainer on 2026-12-04 (design reference P1, P2, P3, P6; P4 drawn, Q4/Q5
settled) and built the same day: `index.html`, `pane.ts` (`renderCrumbs`, `fitCrumbs`,
`updateStatus`, `setTotal`), `sync.ts` (`markCrumbs`), `styles.css`.

### 4.1 What stays, what moves

| Before | Decision | New home |
|---|---|---|
| ← Back | **Stays**, always visible | |
| Folder tree (`.up`) | **Stays** | ⌘K "Folder tree…" |
| `s3://` scheme | **Removed** from the bar | The account chip says what this is; path edit mode may show the full URI later |
| Crumbs | **Stay**, with folding (§4.3) | |
| Sync pair chip (`.sync-here`) | **Removed** | The pair's folder is a tinted crumb (§4.4) |
| ★ Favorite | **Stays**, the only thing on the right | |
| Copy path | **Moved** | ⌥⌘C, background right-click "Copy folder path", ⌘K "Copy current path" |
| Σ Size | **Moved** to the column header count (§4.5) | Right-click "Size of this folder" and ⌘K stay |

### 4.2 Layout

```
Normal:
[←][⌥]  ⌂ › Users › kris › ●Work › Q4                                        [☆]
 28 28   └──────────────── crumbs, flex: 1 ────────────────┘                  28
Long path / narrow pane:
[←][⌥]  ⌂ › … › acme › photos › raw-selects                                  [☆]
```

- Height `calc(var(--fs) * 2.9)`, background `--bg2`, radius 10px, margin `0 10px`, gap 2px.
  Buttons are `.ib` at `calc(var(--fs) * 2)`.
- Order is fixed, both panes alike: Back, tree, crumbs, empty space (click = type a path), ★.
  Nothing else is ever inserted into `.pathbar`; feature modules only add classes to crumbs
  through `paneHooks.crumbs`.
- Clicking empty crumb space or ⌘L swaps the crumbs for the path input; Esc restores.

### 4.3 Crumb folding (`Pane.fitCrumbs`, on a ResizeObserver)

Fold in this order, stopping as soon as the crumbs fit (measured with the current crumb not
shrinking):

1. **Middle levels → `…`**, nearest the root first; the root and the levels nearest the current
   folder stay. `…` opens a popover of the hidden levels, deepest first; choosing one goes there.
2. **Remote root → bucket icon** (the name stays in the tooltip and the bucket chip).
3. **Parent → into `…`** (root › … › current).
4. **★ hides** unless the folder is a favorite.
5. **Tree button hides.**

Never hidden: Back, the root, the current crumb. Only when everything is folded does the current
crumb's name get cut (`min-width: 6ch`, end ellipsis in `.ct`, full path in the tooltip). Other
crumbs `max-width: 200px` (120px when the pane is ≤ 560px). Visible crumbs stay drop targets;
`…` is one too: dropping on it goes to the deepest hidden level, and holding a drag on it for
600 ms opens its list, whose rows then take the drop (`dnd.ts` `dropTargetAt` / `highlight`).

### 4.4 Sync state on the crumb

A level that is a sync pair's folder (`rootPair`) gets `.crumb.synced.k-<state>`, on this computer
and on the server side, and in every folder below it:

- Background `color-mix(in srgb, var(--k) 14%, transparent)` (24% on hover), text `--k` at 600,
  and a 6px `--k` dot before the name so the state never relies on color alone.
- `--k`: ok `--ok`, busy `--accent`, warn `--warn` (#b26b00 / #ffb547), err `--danger`,
  off and idle `--muted`.
- Nested pairs: each level carries its own pair's state. A synced level folded into `…`: the `…`
  takes the worst state among the hidden ones (err > warn > busy > off > ok).
- Click goes to the folder like any crumb; right-click → "Sync details…" (`openPair`).
- Tooltip: `Synced by “Work” (⇄) with the server: 2 files failed · Retried automatically.
  Right-click for sync details.`; `aria-label` is the name plus the state.
- An online-only cloud folder is not a state: its crumb starts with a cloud icon (`.crumb .cl`),
  tooltip `<path> · OneDrive: online-only cloud folder`, like its rows and the Places menu.

### 4.5 Folder total in the column header

`.count` is a `<button>` beside "Name", outside the sort target (text style, `--fs-xs`,
`--muted`, dashed underline on hover). Words stay minimal (maintainer, 2026-12-04): no "in all".

| State | Text |
|---|---|
| Not counted yet | `· 7 items · 1.2 GB · Σ Size` (files here only, muted; Σ Size never truncated) |
| Counting | `· 7 items · ` + spinner + `Calculating…` |
| Counted | `· 7 items · 12.4 GB` in `--accent` |
| Remembered or partly counted | `· 7 items · ≈ 12.4 GB`, faded (Q4: ≈ for both, never ≥) |
| Selection | `· 2 of 7 selected · 3.1 GB` |

The tooltip says what the number covers. Click = Σ (`calcSize`). Sources: `sizes.ts` (local
scans), `remotesizes.ts` (remembered and automatic remote sizes), `calcSize`, all through
`Pane.setTotal`.

## 5. Components

### Buttons

| Kind | Class | Look | Rules |
|---|---|---|---|
| Icon button | `.ib` | 2.3em (header) / 2em (path bar, dialog heads), transparent, `--fg2`, `--hover` on hover, radius `--r` | Must have `title` and `aria-label`. Toggled: `.ib.on` (accent-soft + accent) |
| Secondary | `button` | `--bg2` fill, 1px `--line`, padding 5px 12px | Default for everything that isn't the main action |
| Primary | `.primary` | `--accent` fill, `--on-fill` text | **One per dialog/view**, rightmost in the footer |
| Danger | `.danger` | Secondary at rest, `--danger` text + border on hover | Leftmost in the footer (e.g. Delete account); destructive confirm asks in `#ask` |
| Link | `.link` | Accent text, no box | Inline actions in text (What's new, Clear finished) |

Disabled: `opacity: .4`, no hover change, still has a tooltip saying why when possible.

### Chips, tags, segmented controls, switches, inputs

- **Chip** (`.chip`): only for the *where* pickers that open a dropdown (places, account, bucket).
  Icon tile + label + optional sub + chevron. Max 46% of the row; sub hides first. Not for
  status, not for actions.
- **Tag** (`.cloud-tag` style): small `--bg2` pill with `--fs-xs` `--muted` text inside a row.
  Max one per row.
- **Segmented control**: text size, theme, grid sort buttons. 2–5 options, one selected
  (`--bg` raised on a `--bg2` track).
- **Switch** (`input.switch`): on/off that applies at once. Use a checkbox only inside forms
  that are saved with a button.
- **Inputs**: `--bg`, 1px `--line`, radius `--r`, focus = accent border + 3px `--accent-ring`.
  Placeholder says what to type, not a label substitute in forms.

### Dropdown menus (`#popover`, `popover.ts`)

- Opened by a chip or `.ib`; anchored under it, 6px gap; chip shows `aria-expanded` ring.
- **One highlight** (`.mi.hl`, `--hover`). Pointer and keyboard share it. **None by default**
  when opened by mouse; the first row when opened by keyboard. `mouseleave` clears it.
- The current value is `.checked` (`--accent-soft`), which is not a highlight.
- Groups: `.mh` uppercase header (`--fs-xs`, 600) and `<hr>`. Rows: icon tile `.mi-ico`
  (account = accent tile, bucket = bucket tile, others neutral) + text + optional sub.

### Right-click menu (`#ctx`, `menu.ts`; ⋯ opens the same menu)

Order, separated by `<hr>`:

1. Open (folder, new window, preview, open with default app, reveal)
2. Copy (link, public link, path)
3. Change (rename…, move to…, duplicate, compress, extract)
4. Inspect (size, compare…)
5. Feature groups (sync pair items, access policy…, iPhone backup…), one group each
6. Delete (always last of the selection items, `.danger`)
7. Pane (new folder, refresh, show hidden, split view, close view, speed test…)

- **Max 16 rows** for any one context. Beyond that, a feature contributes **one** row that opens
  its own submenu or dialog (e.g. "Sync…" instead of four sync rows).
- Rows are verb-first, sentence case, `…` when they open a dialog or ask for more.
- Context-dependent: show only what applies to this selection; don't show disabled rows.

### Dialogs

| Size | Width | Use |
|---|---|---|
| S | `min(360px, 90vw)` | Ask / confirm / name (`#ask`) |
| M | `min(560px, 94vw)` | Pickers and small tools (Move to…, access policy) |
| L | `min(760px, 94vw)` | Tool windows: Compare, Sync folders, Speed test |
| XL | `min(900px, 95vw)` | Settings |

- Head: title (`--fs` + 2px, 600) left, optional [?], close `.ib` right. Foot: danger left,
  secondary then primary right. Radius `--r-lg` (S/M) or `--r-xl` (L/XL), `--shadow-pop`.
- **Settings** = sidebar of sections, each a page of cards. **Sync folders** = list → detail →
  form, with its tabs inside. Both are windows, not wizards: Esc closes, state survives reopening.
- Explanations go in `[?]` tooltips, not paragraphs (as Sync does).

### Toasts, notices, empty states, loading

- **Toast** (`#toast`): one at a time, bottom center, ≤ 1 line, for the result of an action the
  user just took ("Copied path"). `.err` for an action that failed with nowhere else to show it.
  Never for listing errors (those are `Pane.notice` with Try again).
- **Empty state** (`.empty`): one bold line + one muted line + at most one action.
- **Loading**: the 2px loading bar under `.cols` after 150 ms (`BUSY_AFTER`); inline 1em
  spinners only inside the thing being worked on; job progress only in the transfer ring and the beam.

### Badges and status dots

| Where | Size | Glyph | Border |
|---|---|---|---|
| List row icon (`.ico-sync`) | 12px circle, bottom-right of icon | 8px, stroke 3 | 1.5px `--bg` ring |
| Path bar status slot | 16px | 10px, stroke 2.6 | none |
| Grid tile icon | 22px | 13px, stroke 2.6 | 2.5px `--bg` ring |
| Topbar `.ib` alert (`.badge`) | 7px dot, top-right | none | |
| Online-only placeholder (`.ico-online`) | 10px glyph on `--bg` disc | cloud | |

All take their color from `--k` (§2.2). Sizes are written as `calc(var(--fs) * n)` when touched.

### Tooltips

- **Native `title`** for every icon button and truncated text in the main window. Format:
  `Action (shortcut)` — `Refresh (⌘R)`.
- **Custom `data-tip`** (`.sy-tip`, dark `--dock` box) only inside dialogs for `[?]` help and
  for icon-only status that needs a sentence. Don't build a second tooltip system elsewhere.

## 6. States

| State | Treatment |
|---|---|
| Hover (row) | `--hover` at 60% |
| Hover (`.ib`, crumb, menu row) | `--hover`, text to `--fg` |
| Selected, active pane | `--sel` + inset 1px `--sel-ring` |
| Selected, other pane | `--sel` at 60%, no ring |
| Selected, anywhere else | `--sel` for whatever you picked: tree row, tile, a list's current item, Settings / Compare tab, picked card or option (cards keep their accent border). Never `--accent-soft` |
| Keyboard cursor (menu, ⌘K, list) | `--hover`, the same as the pointer |
| Checked menu option | ✓ only, no fill: a menu shows choices, not a selection |
| Pressed tool (`.ib.on`) | `--accent-soft` + `--accent` icon: a toggle, not a selection |
| Active pane | Border `--line2`. With several remote views, the target view also gets an inset 3px accent left edge (`.current`) |
| Focus-visible | 2px `--accent` outline, offset 2px; list rows: inset 2px accent. Never remove without a replacement |
| Disabled | Opacity .4 (split button .35 → .4) |
| Drop target (row, crumb) | `--sel` (row) / `--accent` fill + `--on-fill` text (crumb) |
| Drop target (pane) | 2px dashed accent border + 6% accent wash (`.drop-pane`) |
| Dragging | `body.dragging` cursor; ghost `#ghost` follows the mouse (mouse events, ADR-003) |
| Being deleted | `.row.deleting`: dimmed, struck name, not selectable |
| Ghost (☁ only on the server) | Name, size, date at opacity .55; icon normal; tooltip says it isn't on this computer |
| Online-only item | Icon at .75 with the cloud glyph; folder never scanned |
| Remembered / stale value | Opacity .55 until refreshed |

## 7. Iconography

- One set, `src/icons.ts`: 24px grid, stroke **1.8**, round caps and joins, `currentColor`,
  no fills (exceptions: `more` dots, status discs, star when on).
- Sizes: `.i` = 1.2em default; 1em in chip tiles, menu tiles and inline text; 0.85em crumb
  separators. Badge glyphs follow §5 and may use stroke 2.6–3 to survive small sizes.
- Color: inherit. `--fg2` at rest, `--fg` on hover, accent when toggled, status `--k` in badges.
- **Icon only** for universal actions: back, search/filter, refresh, grid/list, ⋯, close,
  favorite, split, settings. **Icon + label** for primary buttons and anything a new user can't
  guess (New pair, Install & restart). Never text glyphs as icons (`✕`, `↗`); arrows `⇄ → ←`
  are allowed only inside compact direction text.
- A new icon must be drawn in the same style; if it's used in the tray menu, rerun
  `scripts/menu-icons.mjs`.

## 8. Writing

- English, **sentence case** everywhere (buttons, menus, titles): "New folder", "Copy 7-day link".
- Verb first for actions; nouns for places and windows ("Sync folders", "Settings").
- `…` (the single character) when an action opens a dialog or asks for more input before it
  runs: "Rename…", "Move to…", "Compare with remote…". Not for actions that run at once.
- Short: menu rows ≤ 4 words where possible, tooltips one sentence, no "Please", no "!",
  no "successfully".
- Name things the way the user sees them: "this computer", "the server", the account's name;
  not "local FS", "remote", "endpoint" (except in the account form).
- Errors: what happened + what to do: "Couldn't open media. Check the endpoint, then Try again."
  Server details go in the log (`diag.rs`), not the message.
- Numbers through the helpers: `plural()`, `fmtSize()` (system units, ADR-051), relative times
  ("2 min ago"). Shortcuts in tooltips use the platform glyphs (⌘, ⌥, ⇧).
- Every string set as HTML goes through `esc()`.

## 9. Audit (2026-12-04)

| # | P | Where | Problem | Fix per this spec |
|---|---|---|---|---|
| 1 | P1 | `index.html:46-54`, `:108-116`; `sync.ts:1912-1933` | Path bar holds 8 kinds of control (←, tree, scheme, crumbs, sync chip, ★, copy, Σ). At 820px the crumbs get ~150px | §4: keep ←, tree, crumbs, status slot, ★; move scheme, copy, Σ; stop inserting chips  **Done 2026-12-04.** |
| 2 | P1 | `sync.ts:1930-1932`, `styles.css:833-877` | Sync chip repeats the folder name next to the crumb (the mock shows "Work › [Work]"), colored text chip, fixed 24px / 13px | Status badge in the slot (§4.4); name in the tooltip; delete `.sync-here`  **Done 2026-12-04.** |
| 3 | P1 | `pane.ts:405-416`, `styles.css:530-560` | Crumbs overflow by scrolling to the end: the root vanishes with no sign that levels are hidden | Collapse with `…` popover (§4.3)  **Done 2026-12-04.** |
| 4 | P1 | `styles.css:810` (#e8a200), `:869` (#c98a00), `:3619` (`--sy-warn: var(--bucket-ink)`) | Three different ambers for one "warn" state; warn borrows the bucket color | `--warn` token (§2.2), `k-warn` sets `--k: var(--warn)` everywhere **Done 2026-12-04.** |
| 5 | P1 | `index.html:53`, `actions.ts:177-198`, `pane.ts:650` | Σ Size duplicates the column header count and takes ~70px of path bar | Count button with total + spinner (§4.5)  **Done 2026-12-04.** |
| 6 | P2 | `styles.css:795` | Row badge glyph is `#fff` on `--ok` #4ade80 in dark: low contrast | `--on-fill` **Done 2026-12-04.** |
| 7 | P2 | `styles.css:1822-1835` vs `:807`, `:866`, `:1021`, `:3520`, `:3801`, `:4512` | Reduced-motion list misses busy badges, loading bars, tree and Sync spinners | Add them; one `spin` 1.2 s keyframe (§2.5) **Done 2026-12-05.** |
| 8 | P2 | `menu.ts:37-76` + sync items | Right-click menu can reach ~25 rows for one selection | Groups and 16-row cap (§5); features contribute one row **Done 2026-12-05.** |
| 9 | P2 | `styles.css:1874`, `:1941`, `:3369` | Preview, dialog and toast shadows hard-coded, not `--shadow-pop` (dark gets a different depth than menus) | Use `--shadow-pop` **Done 2026-12-05.** |
| 10 | P2 | `styles.css:2840-2878` (`.pbadge`) | Provider badges use fixed px font sizes (9–16px) that ignore Text size | `em` inside a box sized from `--fs` **Done 2026-12-05.** |
| 11 | P2 | `index.html:139-140` | Preview head uses text glyphs `↗ Open` and `✕` | `external` and `x` icons, `.ib` close **Done 2026-12-05.** |
| 12 | P2 | `styles.css:206-211`, `index.html:16-19` | `.top-right` is a fixed 90px holding 2 buttons; a third would collide with the omni box | Cap at 2 (§3); new global tools go to ⌘K / tray **Done 2026-12-05.** |
| 13 | P3 | `styles.css` radii | 21 distinct radius values (2, 3, 4, 7, 9, 14, 20, 99px…) plus `--sy-r` | `--r-*` scale (§2.3) when touched **Done 2026-12-05.** |
| 14 | P3 | `styles.css:1156`, `:1045`, `:151-160` | One-off `#f5b301` star, `var(--danger, #d64545)` fallback, primary text color repeated per theme block | `--star`, drop the fallback, `--on-fill` **Done 2026-12-04.** |
| 15 | P3 | `index.html:48`, `:110` vs `main.ts:143` | Tree button markup says "Up one folder (⌫)" with an up arrow; JS retitles it "Folders…" | Fix the markup title/icon so it's right before JS runs **Done 2026-12-05.** |
| 16 | P3 | `sync.ts:83-213` vs everywhere else | Two tooltip systems | Rule in §5: `data-tip` only inside dialogs **Done 2026-12-05** (already true: `data-tip` only in the Sync dialog). |
## 10. Checklist before adding UI

1. **Does it need an always-visible control?** Usually no. Start with a right-click/⋯ row, a
   shortcut and a ⌘K entry. Ask for a button only for something used most days by most people.
2. **Which row owns it?** Check the caps in §3. If the row is full, something must leave or it
   goes in a menu. Never add to the path bar (§4.2).
3. **Is it status?** Then it's a badge on the thing it describes, using the status set (§2.2),
   with words in the tooltip and details one click away. No new chips.
4. **Is it a mode?** Then it gets the context strip under the path bar with an exit, and only
   one mode at a time.
5. **Colors and sizes from tokens only.** No hex, no fixed px font sizes; check light **and** dark,
   and Text size at its smallest and largest.
6. **Works at 820px** (pane ≈ 390px) and with 3 stacked remote views; decide what hides first.
7. **Keyboard and screen reader:** reachable by Tab, visible focus, `aria-label` on icon-only
   controls, menus keep the one-highlight rule.
8. **Idle stays idle:** no endless animation unless work runs; add it to reduced-motion and
   `data-asleep`; nothing ticks while hidden.
9. **Copy follows §8**, strings go through `esc()`, and docs follow (shortcut tables,
   `site/src/content/docs/docs/`, `CHANGELOG.md`).
10. **Check it in the browser mock** (`mock.html`), light and dark, list and grid.
