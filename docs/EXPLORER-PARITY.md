# Explorer parity: NoExplorer vs Finder and File Explorer

**Goal.** NoExplorer stays a dual explorer, this computer on the left and remote storage on the right. On
both sides, people should find the habits they already have from Finder (macOS) and File Explorer (Windows
11): local files handled like a native explorer, and pictures and videos on a remote browsed as fast and
smoothly as on a local disk.

This is a read-only audit of the code as of 0.5.16 (2026-12-14), with a roadmap draft. File references are
`path:line` in this repo. Marks: ✅ have · ◐ partial · ❌ missing · n/a.

Invariants every item below must respect (AGENTS.md):
**[T]** never overwrite or permanently delete local files: Replace means "old one to the Trash" (ADR-006/023) ·
**[S]** `safe_rel()` on every key that becomes a local path · **[M]** in-app drags use mouse events, not
HTML5 DnD (ADR-003) · **[E]** `esc()` before `innerHTML` · **[N]** no system notifications ·
**[R]** remote access only through `state.remote()` → `Remote` (ADR-025) · **[H]** nothing ticks while hidden
(ADR-057).

> **Built (Unreleased, 2026-12-14):** F1 + Q13/Q18, F2 + Q15, F3 + Q14, F4 + Q19, F5 + Q17, F6, F8 + Q20,
> F9, F11 + Q21, F13 + Q22 (see CHANGELOG and ADR-072…075); 2026-12-15: F7, F12 + photo / video details
> (ADR-077). F10/Q16 decided: Back stays up a level. F0 is the principles page. The table
> below is the audit as it was before that work.

## 1. Parity table

### Clipboard, undo, file operations

| Feature | Finder | Explorer | NoExplorer local | NoExplorer remote |
|---|---|---|---|---|
| Copy / cut / paste files (⌘C ⌘V, ⌥⌘V move; Ctrl+C/X/V) | ✅ | ✅ | ❌ no file clipboard at all. `"paste"` is listed in `WRITES` (`src/actions.ts:281`) but no paste action exists. ⌘C in a list does nothing | ❌ (paste = upload/download would be natural) |
| Paste files copied in Finder/Explorer; copy out to them | ✅ | ✅ | ❌ (only Copy path text, `src/actions.ts:300`) | ❌ |
| Undo file operations | ✅ multi-level, incl. trash | ✅ multi-level | ◐ one step, rename/move/duplicate only, no redo, no undo of Move to Trash (`src/fileops.ts:17-149`) | ◐ same; undoing a duplicate deletes the copies on the server (`src/fileops.ts:141`) |
| New folder | ✅ "untitled folder", inline name | ✅ "New folder", inline | ◐ asks a name in a dialog first, new folder not selected after (`src/actions.ts:206-216`) | ◐ same |
| New file (empty / text) | ❌ (Finder has none) | ✅ New ▸ Text document… | ❌ | ❌ |
| New folder with selection | ✅ ⌃⌘N | ❌ | ❌ | ❌ |
| Rename | ✅ ↵ / click name, inline | ✅ F2, inline | ◐ F2 or menu, dialog not inline (`src/keyboard.ts:65`, `src/fileops.ts:65`); ↵ opens instead of renaming on macOS | ◐ same (server-side job) |
| Batch rename | ✅ Rename N items… | ◐ F2 on many → name (1)(2) | ❌ | ❌ |
| Duplicate | ✅ ⌘D | ◐ Ctrl+C/V in place | ◐ menu only, no ⌘D; copies synchronously with no progress/cancel; symlinks inside are silently skipped (`src-tauri/src/fileops.rs:85-118`) | ✅ server-side job (`src-tauri/src/fileops.rs:123`) |
| Move to… folder picker | ◐ (drag) | ✅ Move to ▸ | ◐ opens the OS folder dialog (`src/fileops.ts:91`), not the in-app tree | ✅ in-app tree picker (`src/movepick.ts`) |
| Move to Trash / Recycle Bin | ✅ ⌘⌫ | ✅ Del | ✅ native trash on all 3 OSes (`src-tauri/src/trash.rs:1-27`); no confirm, like the OS. Plain ⌫ also trashes on macOS (`src/keyboard.ts:147`), Finder needs ⌘⌫ | ✅ permanent delete with confirm (`src/actions.ts:176`) |
| Put Back / Restore from trash | ✅ | ✅ | ❌ in app (Finder's Put Back works on what we trashed) | n/a (no remote trash) |
| Conflict dialog (Keep both / Replace / Skip / Apply to all) | ✅ | ✅ | ❌ moves fail on a taken name (`src-tauri/src/fileops.rs:34-46`); downloads always "keep both" `name (n)` (`src-tauri/src/transfer.rs:196-219`) | ❌ **uploads silently overwrite** on every provider (`src-tauri/src/sftp.rs:471` says so); server moves/copies refuse a taken name |
| Progress / pause / cancel for local copies | ✅ | ✅ | ❌ no local copy job exists; duplicate blocks with no progress | ✅ transfer ring, pause, resume, speed limit (`src/jobs.ts`, `src-tauri/src/resume.rs`) |

### Drag and drop

| Feature | Finder | Explorer | NoExplorer local | NoExplorer remote |
|---|---|---|---|---|
| Drag within a pane onto a folder | ✅ | ✅ | ◐ always moves, same disk only (`src/dnd.ts:281-294`) | ✅ server-side move |
| Same volume moves, other volume copies | ✅ | ✅ | ❌ cross-disk move fails: "Moving to another disk isn't supported yet" (`src-tauri/src/fileops.rs:42`); no copy fallback | n/a |
| ⌥ / Ctrl = copy, ⌘ / Shift = move modifiers | ✅ | ✅ | ❌ modifiers ignored during drags (`src/dnd.ts:257-297`) | ❌ |
| Drop onto the same folder | no-op | no-op | ◐ "Already in this folder" toast (`src/dnd.ts:434,506,546`) | — |
| Spring-loaded folders (hover opens) | ✅ | ✅ | ◐ only over "…" crumbs, collapsed tabs, local tabs, tree rows (600 ms, `src/dnd.ts:84-113`); not over folder rows in the list or grid | ◐ same |
| Drop on sidebar / tabs / breadcrumbs | ✅ | ✅ | ✅ tree rows, tabs, crumbs, "…" menu (`src/dnd.ts:37-69`) | ✅ |
| Drag in from Finder/Explorer | ✅ | ✅ | ◐ **moves** them (Finder copies across disks; a USB stick or another disk fails) (`src/dnd.ts:523-553`) | ✅ uploads, but first navigates the left pane to the files' folder (`src/dnd.ts:494`) |
| Drag out to Finder/Explorer/other apps | ✅ | ✅ | ◐ macOS, Linux (`src/dnd.ts`, ADR-053) | ◐ macOS, Linux, ≤ 200 MB, downloaded to temp first (`src/dnd.ts:156`) |
| Between two local folders (two tabs / windows) | ✅ | ✅ | ◐ via tabs or windows, moves only (`src/dnd.ts:45-47,429-435`) | — |
| Local ↔ remote, remote ↔ remote | — | — | ✅ upload/download by drag or F5 (`src/actions.ts:33-75`) | ✅ copy between views/accounts (`src/actions.ts:44`) |

### Info, open, preview

| Feature | Finder | Explorer | NoExplorer local | NoExplorer remote |
|---|---|---|---|---|
| Get Info / Properties (⌘I, Alt+Enter) | ✅ | ✅ | ❌ (gallery has a details column for media only, `src/gallery.ts`) | ❌ (no metadata/headers/storage class view) |
| Open with default app | ✅ | ✅ | ✅ ⌘O / double-click (`src/actions.ts:78`) | ✅ via temp download |
| Open With ▸ app list | ✅ | ✅ | ❌ | ❌ |
| Show in Finder / Explorer | — | — | ✅ (`src/menu.ts:56`, `src-tauri/src/local.rs:632`) | n/a |
| Quick Look / preview (Space) | ✅ most types, Office, 3D | ◐ preview pane | ◐ image/video/audio/pdf/text (`src/files.ts:36-41`), zoom, slides; no Office, no mkv/avi | ◐ same, streamed (ADR-052) |
| Share… | ✅ | ✅ | ✅ macOS only (`src/actions.ts:98`) | ✅ + Share link (`src/actions.ts:125`) |

### Views, columns, sorting

| Feature | Finder | Explorer | NoExplorer local | NoExplorer remote |
|---|---|---|---|---|
| List columns Name / Size / Date modified | ✅ | ✅ | ✅ fixed (`index.html:156-158`) | ✅ |
| Kind / Type column | ✅ | ✅ | ❌ | ❌ |
| Date created / added, other columns | ✅ | ✅ | ❌ `Entry` has only key/name/size/modified/dir (`src-tauri/src/local.rs:406-416`) | ❌ |
| Resizable / reorderable columns, column chooser (header right-click) | ✅ | ✅ | ❌ fixed `grid-template-columns: minmax(0,1fr) 7em 10em` (`src/styles.css:1203`) | ❌ |
| Sort per column | ✅ | ✅ | ◐ name/size/modified, folders always first (`src/pane.ts:745-759`) | ◐ same |
| Folders-first option / mixed | ✅ setting | ✅ default | ◐ always first, no option | ◐ |
| Group by (kind, date…) | ✅ | ✅ | ❌ | ❌ |
| View options remembered per folder | ✅ | ✅ | ❌ per side (`local`/`remote`) only (`src/pane.ts:211-216`) | ❌ |
| Icon / grid view and sizes | ✅ | ✅ | ✅ 4 sizes, ⌘+ ⌘−, pinch (`src/gallery.ts`) | ✅ |
| Gallery view | ✅ | ◐ | ✅ (`src/gallery.ts`, `src/track.ts`) | ✅ |
| Column view (Miller columns) | ✅ | ❌ | ❌ (side tree instead, `src/tree.ts`) | ❌ |
| Status: item count, selection size, free space | ◐ | ✅ | ✅ header count + selection size (`src/pane.ts:1099-1150`), storage bar (`src/sizes.ts`) | ◐ no free space (n/a on most) |
| Folder sizes | ◐ | ❌ | ✅ live, faster than du (ADR-022) | ✅ on demand, capped auto (ADR-048) |

### Navigation, places, windows

| Feature | Finder | Explorer | NoExplorer local | NoExplorer remote |
|---|---|---|---|---|
| Breadcrumbs, click and drop | ✅ | ✅ | ✅ (`src/main.ts:194-200`) | ✅ |
| Type a path (⌘⇧G, Ctrl+L) | ✅ | ✅ | ✅ ⌘L (`src/keyboard.ts`, `src/palette.ts`) | ✅ |
| Back / Forward history | ✅ real history | ✅ real history | ◐ "Back" = up a level, Forward = back down (`src/history.ts:1-8`); going Back after jumping from a favorite doesn't return there | ◐ same |
| Sidebar Places: Home, Desktop, Documents, Downloads | ✅ | ✅ | ✅ (`src-tauri/src/local.rs:68-93`) | n/a |
| Pictures, Music, Movies / Videos | ✅ | ✅ | ❌ hardcoded list (`src-tauri/src/local.rs:82`) | n/a |
| Favorites in the sidebar | ✅ | ✅ Quick access | ◐ star in the path bar; shown in the drives menu and ⌘K, not in the side tree (`src/drives.ts:94-101`, `src/favorites.ts`) | ◐ account menu |
| Recents | ✅ | ✅ | ◐ recent folders in the Dock/tray menu only (`src/jumpmenu.ts:100-115`); no recent files | ❌ |
| Tags / colors | ✅ | ❌ | ❌ | ❌ |
| Drives, eject | ✅ | ✅ | ✅ (`src/drives.ts`, `eject_drive` `src-tauri/src/local.rs:252`) | n/a |
| Network locations (SMB, NAS) | ✅ | ✅ | ◐ by design on the remote side (WebDAV/SFTP); mounted shares are left out of local lists | ◐ no SMB provider |
| Tabs | ✅ | ✅ | ✅ (`src/localtabs.ts`), tear-off (`src/tearoff.ts`) | ◐ split views instead (ADR-061) |
| Multiple windows | ✅ | ✅ | ✅ (`src/windows.ts`, ADR-060; not yet run with several windows for real) | ✅ |
| Live refresh on disk changes | ✅ | ✅ | ◐ through the size watcher; off when "auto sizes" is off (`src/sizes.ts:19,32`), Linux top level only | ◐ server push on Nextcloud (sync), else cache + revalidate (`src/listcache.ts`) |

### Search

| Feature | Finder | Explorer | NoExplorer local | NoExplorer remote |
|---|---|---|---|---|
| Name search below folder | ✅ | ✅ | ✅ words, globs, `ext:` streamed (`src-tauri/src/search.rs:1-12`) | ✅ via full listing |
| Kind / date / size filters | ✅ | ✅ | ❌ | ❌ |
| Content search (Spotlight / Windows Search index) | ✅ | ✅ | ❌ | n/a |
| Filter current folder as you type | ◐ | ◐ | ✅ ⌘F (`src/pane.ts:613`) | ✅ |

### Keyboard and selection

| Feature | Finder | Explorer | NoExplorer local | NoExplorer remote |
|---|---|---|---|---|
| Type-to-select (type a name to jump) | ✅ | ✅ | ❌ list has none (tree has one, `src/tree.ts:456`) | ❌ |
| Arrows, Shift+arrows | ✅ | ✅ | ✅ (`src/keyboard.ts:109-137`) | ✅ |
| Home / End / PgUp / PgDn move selection | ✅ (⌥↑↓) | ✅ | ❌ in the list (tree only, `src/tree.ts:424-427`) | ❌ |
| ↵: rename (mac) / open (Win) | ✅ | ✅ | ◐ opens on both (`src/keyboard.ts:109`) | ◐ |
| ⌘↓ open, ⌘↑ up, Space preview | ✅ | — | ✅ (`src/keyboard.ts:109,130,142`) | ✅ |
| ⌘⌫ / Delete trash, F2 rename, Alt+Enter properties | ✅ | ✅ | ◐ no Alt+Enter / ⌘I (no Get Info) | ◐ |
| ⌘A, invert selection, ⌘/Shift-click, rubber band | ✅ | ✅ | ◐ no invert (`src/keyboard.ts:154`, `src/main.ts:156-165`, `src/marquee.ts`) | ◐ |
| Accessible list (screen reader, focus ring) | ✅ | ✅ | ◐ listbox/option roles (`src/pane.ts:209,884`); no active-descendant, virtualized rows | ◐ |

### Files and formats

| Feature | Finder | Explorer | NoExplorer local | NoExplorer remote |
|---|---|---|---|---|
| Compress / extract | ✅ zip | ✅ zip, 7z, tar | ✅ zip/tar.gz create, zip/tar/tgz/7z extract (`src/archives.ts`, ADR-058) | ✅ through temp |
| Hidden files toggle | ✅ ⌘⇧. | ✅ | ✅ (`src/keyboard.ts`, `src-tauri/src/local.rs:20-37`) | ◐ no toggle (dotfiles always shown) |
| Show / hide extensions | ✅ | ✅ | ❌ always shown | ❌ |
| Symlinks / aliases / shortcuts marked | ✅ arrow badge | ✅ | ❌ links are followed silently, not marked (`src-tauri/src/local.rs:385-387`); `.app` bundles show as folders | n/a |
| Permissions / owner | ✅ Get Info | ✅ Properties | ❌ | ❌ |
| Online-only cloud files | ✅ | ✅ | ✅ ☁ marks (ADR-049, `src-tauri/src/local.rs:39-60`) | n/a |

### Remote pictures and videos (speed)

| Feature | Local disk (expected baseline) | NoExplorer remote |
|---|---|---|
| Thumbnails in grid / gallery | instant | ✅ one queue, visible first, memory + disk cache, warmed on hover/idle (`src/thumbs.ts:1-18`, ADR-064..067); measured p90 17 ms warm |
| Large pictures (RAW, big JPEG/HEIC) | thumbnail from embedded preview | ❌ over 25 MB a remote picture keeps its icon (`src/thumbs.ts:28,68`); no Range read of the embedded JPEG/EXIF thumbnail |
| Video frames | instant | ◐ macOS AVFoundation frame; elsewhere live element ≤ 25 MB (`src/thumbs.ts:287`) |
| Server-side thumbnails | — | ◐ OneDrive / Nextcloud only (`Remote::server_thumb`) |
| Listing speed | instant | ✅ memory (300) + IndexedDB (1,000) cache, revalidate, hover/parent prefetch (`src/listcache.ts`) |
| Big folders (100k objects) | streaming | ◐ full listing before showing (Tier 2 "pagination UX" in ROADMAP) |
| Preview next/previous prefetch | instant | ◐ slides beside are light placeholders (`src/preview.ts`); no prefetch of the next full picture noted |

## 2. Known gaps confirmed by the maintainer

1. **No copy / cut / paste for local files** (and none between local and remote).
2. **Drag and drop moves only, and fails across disks**: `rename_no_clobber` maps `CrossesDevices` to
   "Moving to another disk isn't supported yet: copy it instead" (`src-tauri/src/fileops.rs:42`), yet the app
   offers no way to copy. No copy modifier. Dropping into the same folder only says "Already in this folder".
3. **List columns are fixed**: `grid-template-columns: minmax(0,1fr) 7em 10em` (`src/styles.css:1203`); no Kind
   column, no resizing, no column chooser.
4. **Places are hardcoded** in `local_roots` (`src-tauri/src/local.rs:68-93`): Home, Desktop, Documents,
   Downloads. No Pictures, Music, Movies / Videos.

## 3. Bugs and inconsistencies found

- **Undo after dropping files from several folders** (Finder Recents, search results) moves them all back to the
  first file's folder: `undo()` uses `parentOf(u.pairs[0][0])` for every pair (`src/fileops.ts:130-133`), while
  `moveDropped` accepts files from many parents (`src/dnd.ts:504-513`).
- **Remote uploads overwrite silently** while every other path in the app refuses or renames. Surprising next to
  "never overwrite"; worth a conflict check before upload (one listing of the target prefix).
- **Drop from Finder onto the left pane moves** files out of their original place, unlike Finder/Explorer which
  copy across disks; from a USB stick it fails with the cross-disk error. The docs say so (`site/.../transfers.md`),
  but it's the opposite of the habit.
- **Dropping Finder files on a remote navigates the left pane** to their folder (`src/dnd.ts:494`): the user loses
  the folder they were in (no real Back to return).
- **`rename_no_clobber` checks `exists()` then renames** (`src-tauri/src/fileops.rs:35-41`): on Unix `rename`
  replaces, so a file created in between is overwritten. Use `renameat2(RENAME_NOREPLACE)` / `renamex_np(RENAME_EXCL)`
  on Linux/macOS (Windows `MoveFileEx` already refuses).
- **Duplicate leaves a partial copy** when it fails midway (`copy_tree`, `src-tauri/src/fileops.rs:85-100`) and
  silently drops symlinks inside folders.
- **⌘K "Move to Trash" / "Delete selection"** use `local` / `remote` regardless of the active pane or an iPhone on the
  left (`src/palette.ts:58-59`), while the keyboard and menu use `p.isRemote` (`src/keyboard.ts:147-150`).
- **`trash_local` stops at the first failure** (`src-tauri/src/trash.rs:17-21`): later items are not tried and the
  toast reports only the error.
- **Windows trash uses `FOF_WANTNUKEWARNING`** (`src-tauri/src/trash.rs:5-6`): Windows may offer a permanent delete
  when an item can't be recycled. The OS asks, but it's the one road to a permanent local delete; worth an ADR note.
- **Live refresh depends on the auto-sizes setting**: with it off, `requestSizes` returns before any watcher exists
  (`src/sizes.ts:19`), so the folder no longer updates when files change.
- `drives()` is enumerated on every local listing (`src-tauri/src/local.rs:440`); with slow network mounts it may
  delay every folder open. Worth measuring with perf.jsonl.
- ROADMAP Tier 1 item 1 (local copy/move, ⌘C/⌘V, conflict dialog, Put Back) is still open and overlaps this doc.

## 4. Roadmap

Ordered so items that share code ship together. Sizes: S ≤ 1 day, M a few days, L a week or more.

### P0: what a Finder / Explorer user hits in the first minutes

**P0.1 Local copy engine** (M) — `src-tauri/src/fileops.rs` (or a new `localcopy.rs`), `jobs.rs`, `src/jobs.ts`.
A background `Job` of kind `"copy"` / `"lmove"`: walks folders, copies with `Job::flow` (progress, pause, cancel,
speed limit), uses clones where cheap (`std::fs::copy` already clones on APFS; `CopyFileEx` on Windows),
writes through `.part` then renames without replacing, keeps mtimes. Cross-disk **move = copy, verify, then
originals to the Trash** (never `remove_file`). Why: every item below needs it. Invariants: [T], [H], no
system notifications [N]; progress in the transfer ring.

**P0.2 Conflict dialog** (M) — `src/util.ts` (`#ask`), `fileops.rs`, `transfer.rs`. One question per batch:
*Keep both* (`name 2.ext` / `name (1).ext`), *Replace* (old local file to the Trash first; on a remote, a
real overwrite, said plainly), *Skip*, with *Apply to all*. Used by paste, drag, Finder drops and uploads
(which overwrite silently today). Invariant: [T].

**P0.3 Copy / cut / paste** (M) — `keyboard.ts`, `menu.ts`, `palette.ts`, `actions.ts` (the missing `"paste"`),
a small `clipboard.ts`. ⌘C / ⌘X / ⌘V and ⌥⌘V (move) on macOS, Ctrl+C/X/V on Windows. Paste dispatches:
local→local = P0.1, local→remote = upload, remote→local = download, remote→remote = `copy_remote`.
OS file clipboard interop both ways (read: `NSPasteboard` file URLs / `CF_HDROP`; write: same) is a backend
command per OS (S–M each); start with the in-app clipboard plus reading the OS one. Why: the most common
file habit there is. Invariants: [S] on downloads, [T].

**P0.4 Drag rules like the OS** (S, after P0.1) — `dnd.ts`. Same disk moves, other disk copies; ⌥ (macOS) /
Ctrl (Windows) forces copy, ⌘ / Shift forces move; ghost shows "+" when copying. Drops from Finder/Explorer on
the left pane copy across disks instead of failing. Drop into the same folder with ⌥ = duplicate. Invariant: [M].

**P0.5 Inline rename and Finder keys** (S) — `pane.ts`, `keyboard.ts`, `fileops.ts`. Rename in the row (name
selected without the extension), ↵ renames on macOS and opens on Windows, ⌘D duplicate, new folder created as
"untitled folder" / "New folder" and put straight into inline rename. Invariant: [E].

**P0.6 Type-to-select and list keys** (S) — `keyboard.ts`, `pane.ts`. Typing letters jumps to the matching name
(reset after ~1 s); Home / End / PgUp / PgDn (⌥↑ ⌥↓ on macOS) move the selection; ⌘⇧A / invert selection.

**P0.7 More Places** (S) — `src-tauri/src/local.rs` `local_roots`, `src/files.ts` `placeOf` icons. Add Pictures,
Music, Movies / Videos (`dirs::picture_dir`, `audio_dir`, `video_dir`), and show favorites in the side tree's
Places group. Later: let the user hide or reorder them. Invariant: keep scans out of protected folders (ADR-022).

**P0.8 Fix the bugs in §3** (S) — undo with several parents, palette delete target, `RENAME_NOREPLACE`, partial
duplicate cleanup, trash continuing past one failure.

### P1: expected daily

**P1.1 Columns** (M) — `index.html`, `pane.ts`, `styles.css`, `local.rs`, `provider.rs` `Entry`. Kind/Type
column (from `files.ts` kinds, no extra I/O), Date created/added (local; optional on remotes), resizable by
dragging, header right-click column chooser, reorder; widths per side in localStorage. "Folders first" toggle
for the Explorer habit, off/on per platform default. Rows must keep one height (ADR-021).

**P1.2 Get Info / Properties** (M) — new `info.ts`, `local.rs` (`stat`: created, modified, size on disk,
permissions, owner, link target, kind), remote `head` (Content-Type, ETag, storage class, metadata).
⌘I / Alt+Enter, a side panel or `#ask`-style dialog. Overlaps ROADMAP's Inspector. Invariant: [E].

**P1.3 Real Back / Forward history** (M) — `history.ts`. Keep the remembered scroll/selection, but make ⌘[ ⌘]
walk the folders actually visited (Finder and Explorer both do), with ⌘↑ staying "up". Needs a maintainer call
(ADR-038 removed history once; §5).

**P1.4 Spring-loaded folders in the list and grid** (S) — `dnd.ts`. Holding a drag over a folder row or tile for
600 ms opens it, as tree rows already do. Invariant: [M].

**P1.5 Live refresh independent of folder sizes** (S) — `sizes.rs` / `sizes.ts`. Watch the shown folder even when
auto sizes are off; still nothing while hidden. Invariant: [H].

**P1.6 Put Back / Undo trash** (M) — `trash.rs`, `fileops.ts`. ⌘Z after Move to Trash puts the items back (macOS:
the trashed URL is returned by `trashItemAtURL`; Windows: `IFileOperation` with undo; freedesktop: `.trashinfo`).
Multi-step undo stack (10 operations) with redo ⇧⌘Z.

**P1.7 Open With ▸** (S–M) — `local.rs` (macOS `LSCopyApplicationURLsForURL`, Windows `SHAssocEnumHandlers`,
Linux `gio`), `menu.ts`. Remote files through the existing temp download.

**P1.8 Symlinks, aliases, packages** (S) — `local.rs` marks links (`is_symlink` on the entry), shows an arrow
badge; macOS `.app` / `.bundle` / `.photoslibrary` shown as files (open, don't enter).

**P1.9 Remote picture speed** (M) — `thumbs.rs`, `provider.rs`. For JPEG/HEIC/RAW over 25 MB, Range-read the
first 64–256 KB and use the embedded EXIF/preview JPEG; prefetch the next and previous full picture in the
preview and gallery. Respect request-cost rules (no idle warming on billed providers, ADR-067).

**P1.10 Remote conflict check before upload** (S, with P0.2) — one listing of the target prefix, then the same
dialog. Hidden-files toggle on remotes (dotfiles).

### P2: power features

- **Batch rename** (M): find/replace, add text, numbering, preview table; local and remote. `fileops.ts`, new dialog.
- **Search filters** (M): kind, size, date in `search.rs` `Matcher` (`kind:image size:>10MB modified:<7d`); a chip row
  under the filter box.
- **Content search via the OS index** (M–L): `mdfind -onlyin` on macOS, Windows Search (`SystemIndex` via OLE DB),
  nothing on Linux at first.
- **Group by** kind / date / size (M), view options remembered per folder (S).
- **OS clipboard write** (copy files in NoExplorer, paste in Finder/Explorer) if not done in P0.3; remote items
  as file promises on macOS (L).
- **Drag out on Windows and Linux** (L, ROADMAP Tier 2): `IDropSource` / GTK.
- **Tags and colors** (M, macOS only: `com.apple.metadata:_kMDItemUserTags` xattr); show and filter.
- **Recent files** (M): macOS `kMDItemLastUsedDate` query, Windows `Recent` folder.
- **New file ▸ text / from template** (S), **New folder with selection** (S, uses P0.1 move).
- **Show / hide extensions** setting (S).
- **Accessibility pass** (M): `aria-activedescendant` on the virtualized list, focus ring, announcements of job
  results through a live region (not system notifications [N]).

### Later / maybe

- Column view (Miller columns) (L): the side tree covers much of it.
- SMB as a remote provider (L) for NAS users who expect Network.
- Office/other Quick Look types through the OS (macOS `QLPreviewPanel`) (M).
- Streaming huge remote listings into the virtualized list (M, ROADMAP Tier 2).
- Remote "trash" where the provider has one (Nextcloud trashbin, OneDrive recycle bin, S3 versions) (M).

### Suggested order

1. P0.8 bug fixes (small, independent).
2. P0.1 local copy engine → P0.2 conflict dialog → P0.4 drag rules → P0.3 copy/cut/paste (in-app first, then OS
   read) → P1.10 upload conflicts. One engine and one dialog serve paste, cross-disk drag, Finder drops and
   remote↔local paste.
3. P0.5 + P0.6 keyboard and inline rename together (`keyboard.ts`, `pane.ts`).
4. P0.7 Places, then P1.1 columns and P1.2 Get Info (both extend `Entry` / `local.rs` stat).
5. P1.4, P1.5, P1.8 small polish; P1.6 undo stack + Put Back; P1.3 history after the maintainer's call.
6. P1.9 remote picture speed; then P2.

## 5. Open questions for the maintainer

1. **Finder drops on the left pane**: keep "move", or copy like Finder/Explorer (move only on the same disk, ⌘ to
   force)?
2. **Replace in the conflict dialog**: for local files, is "old file to the Trash, then copy" acceptable under
   ADR-006? For remote uploads, should Replace stay a silent default, or always ask?
3. **Cross-disk move**: copy, verify (size, or hash), then originals to the Trash: is the Trash the right end
   for the originals, or should they stay and the operation become a copy?
4. **History**: bring back real Back/Forward (ADR-038 removed it), or keep "Back = up"?
5. **↵ on macOS**: rename like Finder, or keep "open" on both platforms?
6. **OS clipboard**: is reading/writing the system file clipboard in scope for P0, or in-app only first?
7. **Columns**: which extra columns are wanted (Kind, Date created, Date added, Permissions), and are remote
   columns (storage class, ETag) welcome?
8. **Windows Recycle Bin fallback** (`FOF_WANTNUKEWARNING`): keep the OS's offer to delete permanently, or refuse
   items that can't be recycled?
