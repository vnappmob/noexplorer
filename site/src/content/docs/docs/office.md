---
title: "Open and edit Word, Excel and PowerPoint files"
description: "Read and edit .docx, .xlsx, .pptx and .csv files in NoExplorer on Mac, Windows and Linux, with no Office app and no upload."
sidebar:
  label: "Office files"
  order: 4.5
---

## Read

Read Word, Excel and PowerPoint files in NoExplorer. It draws them
itself: nothing is uploaded and no Office app is needed. Fonts come from
your system, so fonts and layout can differ from Office. It reads .docx, .xlsx and .pptx, their macro
and template twins (.docm, .xlsm, .pptm, .dotx, .xltx, .potx, .ppsx…; macros never run), .xlsb, and
the Office 97–2003 formats (.doc, .xls, .ppt). LibreOffice spreadsheets (.ods) can be read, not edited. .csv and .tsv files open as a sheet too, showing their
text exactly as written.

**Settings → Office files** has the switches, all on: **Open Office files in NoExplorer** (off: a double-click opens them
in your default app), **Show .csv and .tsv files as a sheet** (off: as plain text; both can be edited) and **Edit Office files**.

**Space** (or a double-click; **⌘O** still opens the default app) reads the whole document, framed
the way Office frames it:

- **The toolbar**: ‹ 3 of 12 ›, the file, **Find**, **Filter** and **Freeze** in a sheet, **Slide Show** in a deck,
  **Print**, **Info**, **⋯** (Open in the default app, Rename, Copy…), and its own window.
- **A workbook** shows Excel's cell bar under the toolbar: the name box (type `B12`, `A1:C9` or
  `Sheet2!A1` and ↵ to go there), **fx** and the selected cell's formula or value. A value NoExplorer
  worked out itself because the file stored none is marked **Calculated**. A cell with an amber corner **may be
  out of date**: the file was edited and NoExplorer can't calculate that formula again, so it shows the last value until
  Excel opens the file. Below the grid are the
  sheet tabs (‹ › for the previous and next sheet, ≡ for the list) and, for two or more cells,
  **Average · Count · Sum**; ▾ adds Numerical count, Minimum and Maximum, and a click on a figure
  copies it. Its charts, pictures and shapes are drawn over the cells. ⌘C copies the selection as a
  table you can paste into another spreadsheet.
- **A document** shows **Page n of N** (click it to go to a page), **Fit width** and **Whole page**.
- **A deck** shows its slides in a column on the left, **Normal** and **Slide Sorter**, and **Slide
  Show** (⌘↵ from the start, ⇧⌘↵ from the slide you're on): full screen, → or a click forward, ←
  back, Esc to end.
- **Zoom** with the slider at the bottom right, ⌘+ ⌘− (⌘0 is 100 %), pinch or ⌘ + scroll (around the pointer); the zoom
  menu also has Zoom to selection and Fit all columns. A sheet opens at the zoom it was saved with.
- **Move** in any direction with two fingers, or hold **Space** and drag (the middle mouse button works too).
- **Filter** a sheet with the funnel button or <kbd>⇧ ⌘ L</kbd> (<kbd>Ctrl Shift L</kbd>): click ▾ on a header cell to
  search and tick values, or set a rule (contains, greater than, between two dates, top 10…). **Freeze** the top row, the
  first column or everything above and left of the selected cell from the button beside it or by right-clicking.
  Both only change what you see, never the file.
- **Find** (⌘F) floats at the top right: ↵ / ⌘G next, ⇧↵ / ⇧⌘G back, **Aa** to match case, **Whole
  cell** in a sheet. It searches the sheet you're on; **All sheets** lists the matches of the whole
  workbook, and ↵ walks through them from sheet to sheet.
- **Notes and links**: a red corner marks a cell with a note (gray once resolved). Point at the cell or
  select it to read the note and its replies. A link shows its address the same way: click it, or
  <kbd>⌘</kbd>-click the cell (Ctrl on Windows and Linux). Web and mail links ask first and show the whole
  address; links to files and programs aren't opened.
- **Go to** (⌃G, Ctrl+G on Windows and Linux): a cell or sheet, or a page or slide.
- **Print** (⌘P): a document goes straight to the system's print dialog. A sheet asks first: this
  sheet, the selection or the whole workbook, on the file's own pages (its margins, breaks and scaling,
  with charts and pictures) or as a plain table (fit all columns or actual size, portrait or
  landscape, gridlines). Rows you filtered out are left out of the table only. A deck prints full
  slides or handouts with 2, 3 or 6 slides a page.

**↑ ↓ PgUp PgDn Home End** scroll the pages; in a sheet the arrows move the
cell, and typing says that **Edit** is needed. Swipes and arrow keys never leave the document: go to the previous or next file with **‹ ›** in its
toolbar, or <kbd>Esc</kbd> to go back to the files. Pages are
drawn as you reach them, so a long document opens at once, and stay sharp at any zoom. Drag across
text to select it (double-click a word, triple-click a line) and **⌘C** to copy it. A remote file is
downloaded first (up to 100 MB).

**Open in new window** (**⇧↵**, the right-click menu, **⋯** in the preview, or ⌘K) opens any file in
a window of its own, as Preview does on macOS, so you can put two side by side. Opening one that's
already open brings its window forward. On macOS the **Window** menu lists every open window; ⌘\`
goes from one to the next.

A document that can't be read (protected with a password, damaged, too big) says why, with **Open
with default app**.

## Edit

Open an Excel, Word or PowerPoint file and press **Edit** (<kbd>F2</kbd>) at the top right: it's
edited where it is, and **Save** takes the button's place. In a workbook the tools are in **Home**, **Insert** and
**Data**. While you edit, ‹ ›, swipes, Space and Esc don't leave the file; **Cancel** or **Done** does.

### Excel

- **Cells.** Select one and type, or <kbd>F2</kbd> to change what's there. <kbd>↵</kbd> or <kbd>Tab</kbd> keeps it
  and moves on, <kbd>Esc</kbd> puts the old text back, <kbd>⌥ ↵</kbd> starts a new line, <kbd>⌘ ↵</kbd> fills the
  whole selection. <kbd>⌘ Z</kbd> and <kbd>⇧ ⌘ Z</kbd> undo and redo.
- **Formulas.** Function names and their values are suggested as you type, and clicking or dragging over cells
  puts their range in. Values are separated with commas. A formula Excel couldn't read isn't accepted.
- **Copy, cut, paste** within the file and with Excel; <kbd>⇧ ⌘ V</kbd> pastes values only. Drag the corner of
  the selection to fill (<kbd>⌘ D</kbd> down, <kbd>⌘ R</kbd> right). <kbd>⌘ F</kbd> also replaces.
- **Format bar.** Font, size, colors, borders, alignment, wrap, merge, number formats and the format painter.
- **Rows and columns.** Right-click to insert, delete or hide, drag a header's edge to resize, double-click it to
  fit. **Sort**, **Filter** and **Freeze** are saved in the file.
- **Sheets.** **+** adds one; right-click a tab to rename, copy, move, color, hide or delete it. A sheet that
  holds a table can't be copied yet.

### .csv and .tsv

A .csv or .tsv file is edited in the same grid. It holds text and nothing else, so what you type is what's written:
`007` keeps its zeros, `1.50` its last digit, and `=A1+B1` stays text instead of becoming a formula.

- Type, paste, cut, clear, undo, drag the corner to go on with a series, and find and replace, as in a workbook.
- **Rows** and **Columns** insert and delete. **Sort** always moves whole rows, and leaves the header on top.
- The encoding, the separator (comma, semicolon or tab) and the line ends stay as they were, and lines you didn't
  touch aren't rewritten. A character the file's old encoding doesn't have is refused, not turned into `?`.
- Colors, bold, merged cells and more sheets aren't there, because the file can't keep them. Filters work while
  you're only viewing. Column widths and frozen rows are for this window only.

### Word and PowerPoint

A first version, for small fixes. Point at a text and it's outlined; click it and type where it stands.

- **Text.** <kbd>⌘ ↵</kbd> or a click elsewhere keeps it, <kbd>Esc</kbd> drops it. <kbd>↵</kbd> starts a new
  paragraph; in a document the arrows go on to the next paragraph and <kbd>⌫</kbd> at the start joins it with the one
  before. Table cells, headers and footers work too. On a slide, <kbd>⇧ ↵</kbd> starts a new line.
- **Format bar.** Font, size, bold, italic, underline, strikethrough, color, alignment, bullets; in Word also styles,
  highlight and numbers. It changes what's selected, or the whole paragraph when nothing is.
- **Slides.** Drag one in the column to move it, <kbd>⌘ D</kbd> duplicates it, <kbd>Delete</kbd> removes it.
  Double-click a picture to replace it. Speaker notes are under the slide.
- **Replace.** <kbd>⌘ F</kbd>, then **Replace all**: the whole document at once.
- Not yet: tracked changes, new pictures, tables or shapes, line breaks inside a Word paragraph. Text that a field
  or tracked changes make up can't be changed here, and says so.

### Your files stay yours

- **Nothing is written until you save** (<kbd>⌘ S</kbd>). The first save of a file asks where the old one goes:
  kept in NoExplorer for 30 days (**⋯ → Old versions**), the Trash, or beside the new one with the date in its
  name. Later saves do the same without asking, until you close the file.
  **Save a copy…** (<kbd>⇧ ⌘ S</kbd>) leaves the file alone.
- **If the file changed** since you opened it, or looks open in Office, NoExplorer says so and suggests a copy.
  On a server, a change made in the very moment of saving can't be seen.
- **An old .xls** asks first: a new .xlsx, or the same .xls. A .doc or .ppt becomes a new .docx or .pptx; the
  old file stays as it is.
- **Closing asks** about unsaved changes. If NoExplorer quits or crashes, they're offered at the next launch.
- **"N not recalculated"** means some formulas (named ranges, some functions) can't be calculated here and show
  their last value. Excel calculates them when it opens the file.
