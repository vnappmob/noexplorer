---
title: Experimental features
description: Features you can try in Settings → Experimental. They're off until you turn them on.
sidebar:
  order: 6
---

New features arrive in **Settings → Experimental** first. They're off until you turn them on, and may still change.

## Office previews

Thumbnails of Word, Excel and PowerPoint files in the grid: the first page of a
document, the first slide of a deck, the first printed page of a workbook. NoExplorer draws them
itself: nothing is uploaded, no Office app is needed, and the files are only read. Fonts come from
your system, so fonts and layout can differ from Office. It reads .docx, .xlsx and .pptx, their macro
and template twins (.docm, .xlsm, .pptm, .dotx, .xltx, .potx, .ppsx…; macros never run), .xlsb, and
the Office 97–2003 formats (.doc, .xls, .ppt). .csv and .tsv files open as a sheet too, showing their
text exactly as written; their thumbnails stay plain icons.

Two switches below it choose where:

- **Thumbnails on this computer** (on): files up to 100 MB.
- **Thumbnails on remotes** (off): a document's first page is stored inside the whole file, so each
  thumbnail downloads it. That uses data and, on some providers, paid requests. When on, only files
  up to the size you pick (5, 20 or 50 MB), and only for tiles on screen. OneDrive and Nextcloud
  send their own thumbnail when they have one.

A file that can't be drawn (protected with a password, damaged, or too slow) keeps its icon until it
changes.

**Space** (or a double-click; **⌘O** still opens the default app) reads the whole document, framed
the way Office frames it, read only:

- **The toolbar**: ‹ 3 of 12 ›, the file, **Find**, **Filter** and **Freeze** in a sheet, **Slide Show** in a deck,
  **Print**, **Info**, **⋯** (Open in the default app, Rename, Copy…), and its own window.
- **A workbook** shows Excel's cell bar under the toolbar: the name box (type `B12`, `A1:C9` or
  `Sheet2!A1` and ↵ to go there), **fx** and the selected cell's formula or value. A value NoExplorer
  worked out itself because the file stored none is marked **Calculated**. Below the grid are the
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

## Edit Office files

Needs Office previews. Open an Excel, Word or PowerPoint file and press **Edit** (<kbd>F2</kbd>) at the top right: it's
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

## Sync folders

Two-way and one-way folder sync between this computer and a server, with 30-day versions. It has its own page: [Sync folders](/docs/sync/).

## Bucket access policies

Decide who can read an S3 bucket's files **without a key**. Open it from the bucket menu (**Access policy for “…”**), the right-click menu or <kbd>⌘ K</kbd>:

- **Private**: no policy. Only access keys can read or write.
- **Public read: whole bucket**: anyone with a file's address can download it.
- **Public read: some folders**: only files in the folders you list (one per line) are public. Right-click a folder to suggest it.
- **Custom policy**: edit the policy JSON yourself, for listing, uploads, conditions or other users.

Nobody can list a public bucket's files unless a custom policy allows it. **Copy public link** in the right-click menu copies a file's plain address, the one that opens once the file is public; unlike **Share link…**, it never expires.

Your access key needs permission to read and change bucket policies. Works with AWS S3, MinIO, Wasabi, DigitalOcean Spaces, Ceph, SeaweedFS and other servers that support S3 bucket policies. On AWS, **Block Public Access** (on by default for new buckets) refuses public policies: turn it off for the bucket in the AWS console first. Cloudflare R2, Google Cloud Storage and Oracle Cloud manage public access in their own consoles instead.

## iPhone and iPad

Plug in an iPhone or iPad and it shows up by itself in this computer's folder tree (the tree button on the left tab), under **Devices**, like a memory card. There's no account to add. Unplugging it takes it out of the list again, unless NoExplorer has a backup of it (below): then it stays there as **Not connected**, and you can still read that backup. Pick it, and it opens on this computer's side like a drive (the tab takes its name), with these folders at the top. A card at the bottom of the pane shows its name, model, iOS version, battery and how much space is used and available, where a disk shows its storage bar. Copy from it to the remote side, or drag files onto it from the remote side or from Finder / File Explorer:

- **Media**: the phone's media area, the one Image Capture and Windows see. Photos and videos are in `DCIM`, along with `Downloads`, `Books` and others. You can copy files out, preview them and delete them. Files copied *into* it don't appear in the Photos app (only importing does that); use an app's folder for files you want to open on the phone.
- **Apps**: a folder per app that shares files, such as VLC or Documents: the files you see under Files → On My iPhone → that app, or in Finder's **Files** tab. Copy files in and out, make folders, rename and delete.

Over the cable iOS only shares these two areas. For the files of **any** app, back the phone up (below).

### Apps' files from a backup

Most apps (WhatsApp, Notes…) don't share their files. Their data is in the phone's backup, so NoExplorer can make one: right-click at the top of the iPhone and choose **Back up iPhone to read app files…** (or <kbd>⌘ K</kbd> → **Back up iPhone**). It's the same full backup Finder or Apple Devices makes, kept in NoExplorer's own folder.

Afterwards a **Backup** folder appears next to Media and Apps, with a folder per app (its shared app groups and extensions inside) and **Other** for the rest. These are read-only copies from the time of the backup: copy files out and preview them, even with the phone unplugged. Backing up again (right-click at the top or in Backup) brings them up to date: only what changed is copied. **Delete backup…** moves it to the Trash.

- The first backup can take a while and needs about as much free space as the data on the phone. Keep the phone connected and unlocked; if it asks for its passcode, enter it.
- **Encrypted backups can't be read yet.** If “Encrypt local backup” is on for this phone in Finder or Apple Devices, NoExplorer says so before starting; turning it off there asks for the backup password.
- If the backup stops (the cable comes out, the phone stops answering for 10 minutes, this computer's disk gets down to its last GB, or you cancel), it says why. iOS only keeps a backup once it finishes, so backing up again **starts over** (a later backup after a finished one only copies what changed). Until then the previous finished backup stays readable; a first backup that never finished takes space but can't be read: delete it from the right-click menu.
- **“Multiple errors uploading files” (104)**: the iPhone couldn't read some of its files. NoExplorer asks the iPhone to open its protected files for the backup, as Finder does; if it still happens, keep the iPhone unlocked on its Home Screen, close busy apps, restart it if needed, and back up again.
- Files that apps keep out of backups (caches, some downloads) aren't there.

**The first time**, unlock the phone and tap **Trust** when it asks about this computer. NoExplorer uses the trust your system already keeps: on macOS it's built in; on Windows, install **Apple Devices** from the Microsoft Store (or iTunes) and, if the phone doesn't ask, open it once with the phone connected; on Linux, install `usbmuxd`. Unplugging the phone stops what was going on within a few seconds and shows **Try again** in its view; a download continues where it stopped once the phone is back.

Not yet tried on a real iPhone: please report what works and what doesn't.

## Self-signed HTTPS

Lets an account trust its server's own certificate, after you compare its fingerprint. See [Connect your storage](/docs/accounts/#self-signed-https-experimental).
