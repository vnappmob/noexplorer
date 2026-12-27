# Office: from viewer to editor

Plan, 2026-12-22. O12 is approved and built (`src/officemove.ts`), O13 is approved and built
(`src/officefilter.ts`, `src/officefilterui.ts`), O14 is approved and built (`src/officenotes.ts`,
`src/officefindall.ts`, `src-tauri/src/officesheet.rs`), O15 is approved and built (`src/officeedit.ts`,
`src-tauri/src/officeedit.rs`, ADR-079), O16 is approved and built (`src/officecells.ts`, `src/officebar.ts`,
`src-tauri/src/officecells.rs`, `src-tauri/src/officeformula.rs`). O17 is approved and has its
prototype (`src/officepages.ts`, `src-tauri/src/officetext.rs`). Answers (design mockup, chapter
O): Q26 an Edit button; Q27 always ask where the old file goes; Q28 Excel, Word and PowerPoint; Q29 ask what
an .xls becomes.
It continues ADR-078 and design O5–O11 (the light viewer). Based on amba-office
0.10.2 and amba-office-render 0.4.1.

**Goal.** Someone used to Office opens a file here, moves around it, filters it and fixes a number without
leaving the app, and never loses a file to us.

## 1. What's wrong today

| Reported | Cause | Fix |
|---|---|---|
| Scrolling goes one way at a time | `GridViewer` is a native `overflow: auto` element, and WebKit locks a native scroll to one axis. Tested in a WKWebView, 2026-12-22: a 45° swipe of 240 × 240 px moved it 0 × 240, while the page's `wheel` events carried both deltas | Our own `wheel` listener moves both axes and stops the native scroll. Same test: 240 × 240 |
| No pinch zoom | officeui.ts listens for ⌃-wheel only. WebKit on macOS sends `gesturestart` / `gesturechange` (gallery.ts already handles them) | Listen to both |
| Zoom jumps away from what you look at | `setZoom` keeps the top left corner | Keep the point under the pointer still |
| No panning | Never built | Space + drag, or the middle mouse button |
| No filter | Never built. amba works out filters (`xlsx::view::filter_plan`), but its preview `Document` doesn't expose it | See wave 2 |
| No freeze tools | A freeze saved in the file already shows; there is no command to change it | The layout's `frozen` field, changed in the view |

## 2. What amba already has

| Area | State in amba 0.9 / render 0.3 | For us |
|---|---|---|
| Sheet editing engine | Stable: cells, formats, rows / columns, sheets, merges, tables, charts, filter, freeze. Every edit goes through a gate that rejects changes outside what was asked | Host commands |
| Sheet editing UI logic | Headless and framework-free: cell editor, undo, paste, fill, formulas, sort, filter, format, tabs, pivots | Draw the UI, answer `EditTransport` |
| Recalculation | Experimental, common functions; others keep their old value | Must be visible to the user |
| Word / PowerPoint editing | Stable engine, by paragraph / table / slide. **No caret on the page**: the page viewer is read-only | Limited edits only |
| .xls, .doc | Saved back in their own format, labelled preview | Q29 |
| .ppt, .xlsb, .ods | Experimental; .ods isn't readable through the preview `Document` | View only |

So Excel editing is mostly host work and UI. A Word that you type in like Word needs a page editor that
amba doesn't have; that would be a project of its own.

## 3. Waves

Each wave can be released by itself.

### Wave 1 · Movement (O12): built, to be tried on a real trackpad

- Both axes at once in sheets and zoomed pages; Shift + wheel stays sideways.
- Pinch and ⌘ + wheel zoom around the pointer, one redraw a frame.
- Space + drag and middle-button drag pan sheets, pages and slides.
- Done when: checked on the maintainer's trackpad, momentum included, and in the Windows VM with a mouse.
- Risk: sheets beyond the browser's scroll limit use amba's scaled scrolling. If zooming around the pointer
  drifts there, ask amba for an anchor in `setZoom`.

### Wave 2 · Reading tools (O13, O14)

**Filter and freeze, in the view only.** The file isn't touched, and a chip says "Filtered: 42 of 1,310 rows · Clear".

- Freeze: at the selected cell, top row, first column, unfreeze. Right-click, View menu.
- Filter: ▾ on the header row (⇧⌘L), a list of values with search and counts, number / text / date rules,
  top 10, clear. The file's own filters and tables show their buttons.
- Stats, find, copy and print skip the hidden rows.
- Built 2026-12-22 without new amba calls: a column is read whole from its tiles (50,000 rows: under
  0.1 s) and the filtered rows are hidden in the layout the grid gets.
- Still needs amba: the filter a file saved on a plain range (only tables' filters are in the layout), and
  which hidden rows a saved filter hides. Until then such a file shows no ▾ before ⇧⌘L, and rows its own
  filter hides can't be brought back here.

**The rest of reading.** Built 2026-12-22, except .ods.

- Notes and links (`sheet_notes`, already there): a mark, a pop-up, click to follow; web links ask first.
- Find in the whole workbook (`workbook_find`), with a list of results.
- Stats of any size of selection (`sheet_stats`) instead of our 48-tile limit.
- Print sheets from amba's own pages (`sheet_page_display`): the file's page setup, and charts, which are left out today.
- .csv and .tsv (edited too since 2026-12-24, ADR-091). .ods once amba's `Document` reads it.

### Wave 3 · Safe saving (O15)

Built 2026-12-22 (ADR-079). Editing so far is one cell at a time in the formula bar, for .xlsx, .xlsm and .xls;
the backend already takes .docx and .pptx operations. Checked by tests (a changed file, a full disk, a crash
mid-save, a refused gate, a WebDAV round trip) and the real code behind a browser page. Not checked yet: saved
files opened in Excel, the app itself, Windows, Linux, cloud accounts.

No editing UI is released before this works.

- Since design X6 (ADR-082): editing happens in place, and only the first save of a file asks where the old one goes.
- A document opens for reading. **Edit** switches it on; `Read only` becomes `Edited`.
- Edits change a copy in memory, each checked by amba's gate, with undo and redo.
- ⌘S on this computer: check the file on disk is still the one we opened, keep the old version (Q27), write
  a temporary file beside it, then swap them. If the disk's file changed: Save a copy, or Replace.
- ⌘S on a remote: compare size, date and ETag first, then upload. A server without conditional writes
  leaves a short gap between check and upload; Save a copy is offered on any doubt.
- Closing with unsaved edits asks. A recovery copy is kept until saved.
- Open in Office at the same time (lock files `~$name`): a warning, and Save a copy by default.
- Password-protected and read-only files stay view only.
- This changes the "never overwrites local files" invariant for one named action, so it needs its own ADR.
- Done when: tests cover a changed file, a full disk, a crash mid-save and a refused gate, and saved files
  open in Excel without a repair prompt.

### Wave 4 · Excel editing (O16)

Built 2026-12-22, points 1–5. One act of the user (`Act` in `officecells.rs`) becomes one or more amba operations
and one undo step. Checked by tests and by using it in a browser page on the real code, up to a saved file whose
filter, hidden rows and frozen row are there when it's opened again. Not checked yet: saved files in Excel, paste
from and to the real Excel, the app itself, Windows, Linux.

- What Excel wouldn't open isn't written: a formula is read by `officeformula.rs` first (amba checks only quotes
  and parentheses). Typed: refused with the reason. Pasted from another app: kept as text. Replace: left as it was.
- Numbers are shown and read as 1,234.5; dates in the user's own order.
- While editing, filters and freeze go into the file; the reading ones (O13) are dropped.
- amba refuses to copy a sheet that holds a table, and to format a workbook without `xl/styles.xml`.

1. Type in cells, formulas with hints and coloured references, delete, undo.
2. Copy / cut / paste with Excel, fill handle, find and replace.
3. Format: font, bold / italic, colors, borders, alignment, number formats, format painter.
4. Rows and columns: insert, delete, resize, hide. Sort. Filter and freeze saved to the file.
5. Sheet tabs: add, rename, move, color, hide, delete.
6. Later: tables, notes, chart move / resize, pivots.

A formula amba can't calculate keeps its old value; the window says how many ("N not recalculated").

### Wave 5 · Word and PowerPoint, small edits (O17)

- Word: click a paragraph or table cell, change its text in a box over it, basic formatting, find and
  replace, optional tracked changes.
- PowerPoint: change text, reorder / duplicate / delete slides, replace a picture, speaker notes.
- Not planned: typing freely on the page, new layouts, animations.
- Start with a prototype on real documents. If editing by paragraph feels wrong, keep Word view only.

Prototype built 2026-12-22. `officetext.rs` says where each paragraph, text body, picture and empty placeholder is
and turns what the user did (`TextAct`) into amba's edits, one undo step each; `officepages.ts` puts a field over the
text, in the fonts, sizes and colors the page itself draws. Checked by tests and in a browser page on the real code
with amba's own test documents (contract, report, two decks): typing, ↵ and ⌫ across paragraphs, table cells, a
header, looks, lists, replace, slides moved / duplicated, notes, a picture. An edit takes 2–20 ms and laying the
document out again 40–60 ms in a debug build (two pages, four slides). Not checked: long documents, saved files in
Word and PowerPoint, the app itself, Windows, Linux.

- What it does well: small fixes. A paragraph is a field, arrows and ⌫ go from one to the next.
- What it doesn't: a selection across paragraphs can only be copied; text after the field moves only once it's
  applied; Word's line breaks (⇧↵) can't be added (amba); a look with nothing selected is for the whole paragraph.
- Replace is for the whole document at once. Links, fields and tracked changes are left as they are, and counted.
- Tracked changes aren't in: the page doesn't draw their marks, so the user couldn't see what was tracked.
- A slide's table cells that are empty can't be clicked yet.

## 4. Order and why

1 → 2 → 3 → 4 → 5. Wave 1 needs nothing from amba. The filter request goes to amba while wave 1 is built.
Wave 3 comes before any editing UI, because saving is where a user can lose work.

## 5. Kept as is

- Our own UI, no Vue, no extensions. No upload, no Office app needed.
- Macros never run. External links and data connections aren't followed.
- Standard since 2026-12-24 (ADR-089): Settings → Office files, on by default.
