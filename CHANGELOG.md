# Changelog

All notable user-visible changes. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
versions: [SemVer](https://semver.org/).

## [Unreleased]

## [0.6.7] - 2026-12-27

### Added
- HTML files open as a page, with **Page** and **Source** at the bottom; the last choice is kept. Find, zoom, print and
  copy work on the page, and editing shows the source and the page side by side.
- Scripts in an HTML file are off, and nothing is fetched from the web until you say so. On macOS **Run scripts…** turns
  them on for that opening, after a warning; Windows and Linux show the page without them for now.
- Excel files: a cell whose value may be out of date, because NoExplorer can't work its formula out again after an
  edit, has an amber corner, and says so beside the formula when it's selected. Excel calculates it when it opens the
  file.
- Typing `#N/A` or another of Excel's errors into a cell writes the error itself, no longer a formula.

### Changed
- The Office engine is amba-office 0.10. After an edit it recalculates more formulas and gets several right that it
  had wrong: percentages (`=A1%`), numbers stored as text in a sum, dates and percentages in `COUNTIF` / `SUMIF`,
  empty cells as a criterion, rounding (`=ROUND(2.4999999999,0)` is 2), and dates in workbooks that count from 1904.

### Fixed
- Text files on macOS: every line had the number 0.
- Excel files: a formula from an older file that is copied, moved, filled or changed by a replace keeps its form. It
  could turn into an array formula and fill the cells beside it.
- Office files: a damaged or crafted file of a few megabytes could take gigabytes of memory when it was opened. Both
  its size in memory and the time it takes are now limited.
- A very large .ods file could open with its last sheets empty.
- Excel files: text copied in another app that happened to be the same as the last copied cells was pasted as those
  cells, formulas and formats included. It's pasted as what it is.
- PowerPoint files: a slide with a video or a button to the next slide can be edited, and changing a slide's text
  keeps its animations. Bold and links in speaker notes stay when the notes are edited.

## [0.6.6] - 2026-12-25

### Added
- macOS: make a video smaller. **Edit** on a video, or right-click one or several → **Reduce size…**: pick 1080p, 720p,
  the same picture packed tighter, or "Fit in 25 MB", and see what each will weigh before you start. It saves a copy
  beside the original, which isn't changed, on a remote too, while you go on working.
- Read EPUB books: a double-click or Space opens one, on this computer or a remote. Contents at the side, scrolling or
  turning pages like paper, along with your fingers on a trackpad (two side by side in a wide window), font, line spacing, page color and text size, find through the whole
  book, footnotes with Back, and the place you stopped at. Books of fixed pages show them whole. The grid shows covers.
  Books locked by a store (DRM) can't be opened, and say so.
- Open and extract .tar.xz, .tar.bz2 and .tar.zst, and single compressed files (.gz, .xz, .bz2, .zst: `access.log.gz`
  gives `access.log`). Space also looks inside .jar, .apk, .ipa, .cbz, .cbr and .cb7; a double-click still opens those
  in their own app.
- Many more text and code files open as text, subtitles (.srt, .vtt) and scripts among them. A file of a type
  NoExplorer doesn't know opens as text when it is text.
- LibreOffice spreadsheets (.ods) open as a sheet, to read.
- After **Extract here** in the viewer, NoExplorer asks whether to go to the new folder.
- .m4b, .aiff and .3gp play where the system can.

### Fixed
- Remote files opened in another app, dragged out or shared no longer pile up in the temporary folder while NoExplorer
  keeps running: a copy is removed a day after its last use, unless an app has it open or you changed it.
- Quitting while an archive is being made or extracted no longer leaves a hidden half-made file behind: it's removed
  the next time NoExplorer starts.

## [0.6.5] - 2026-12-25

### Added
- Linux: a video, sound or HEIC picture the system can't decode shows the command that adds the decoder on your
  distribution, with Copy command and a guide. Also when only the sound of a video plays. The .deb recommends the
  packages. In the AppImage, which can't use the computer's decoders, it points to the .deb and .rpm.

### Fixed
- macOS: after an update, NoExplorer comes back under its own Dock icon instead of adding a second one. The fix works
  from the next update on: the one that brings it still restarts the old way.
- Linux: videos and sounds on this computer play in the viewer and the gallery, and videos show a frame in the grid.
  They were handed to the player through a link it can't open, whatever their format.

## [0.6.4] - 2026-12-24

### Added
- Edit .csv and .tsv files as a table: type, paste many cells, fill, insert and delete rows and columns, sort, find and
  replace, undo. What you type is written as it is (`007` and `=A1+B1` stay text), the file keeps its encoding,
  separator and line ends, and lines you didn't touch aren't rewritten. The old file is kept, as with Excel files.

## [0.6.3] - 2026-12-24

### Changed
- Big videos on a server (64 MB and up: S3, Azure, WebDAV, Nextcloud, OneDrive) are read ahead over several
  connections, up to 112 MB, and start once they can play through: at once on a fast line, after "Buffering…" when
  it's close. When the connection is slower than the video, NoExplorer says so and offers Play now or Download.

### Fixed
- The knobs of the player's position and volume, of the zoom and of the picture editor's sliders reach both ends, and
  the colored line ends under them.

## [0.6.2] - 2026-12-24

### Added
- Linux: drag files out of NoExplorer into other apps (a mail's attachments, a browser's upload box, Files), as on
  macOS. Drag them past the edge of the window; remote files and folders up to 200 MB are downloaded first.
- A smaller thumbnail cache, 128 MB (Settings → Browsing → Thumbnails). Choosing a smaller size frees the space at once.

### Changed
- Both two-finger swipes are on by default: between folders in a pane, and between pictures and videos. The update
  turns them on for you too; Settings → Browsing → Gestures turns them off.
- Adding an account: "MinIO & self-hosted" is now "Self-hosted S3" (VersityGW, SeaweedFS, Garage, Ceph, MinIO…).
  MinIO's open-source project was archived in 2026; servers still running it work as before.

### Fixed
- Linux: one two-finger swipe goes up (or back down) one folder, not several. On Windows too when the computer is
  busy opening the folder.

## [0.6.1] - 2026-12-24

### Changed
- Word, Excel and PowerPoint files open in NoExplorer, and can be edited, without turning anything on: they're no
  longer experimental. Settings → Office files has the switches. Saving still asks where the old file goes.
- Settings has more pages: Browsing, Opening files, Office files and Transfers have moved out of General. ⌘K opens
  each one ("Settings: Transfers").

### Added
- .csv and .tsv files open as a sheet with filters, sums and find. To edit them as text, turn off Settings →
  Office files → Show .csv and .tsv files as a sheet.

### Removed
- Thumbnails of Office files in the grid, and their two switches: these files show their icon again.

### Fixed
- Swiping or dragging to the next picture slides it with your fingers also when the system's animations are
  off (Windows: Animation effects), instead of jumping there at the end.

## [0.6.0] - 2026-12-23

### Added
- **One viewer for every file.** Pictures, video, audio, text, PDFs, Office documents and archives open in the same
  frame: ‹ 3 of 12 ›, the name and the tools on top, facts and zoom below, **Edit** in the corner. ⋯, right-click,
  ⌘K and the menus list the same things with the same keys. Any file can have a window of its own.
- **TIFF and AVIF pictures** on Windows and Linux too, and the stored preview of camera RAW files. **HEIC pictures**
  open there with the system's own decoder; without one, NoExplorer says what to install.
- **A player** for video and audio: 10-second steps, volume, speed (K, J, L, M).
- **Text files** with line numbers, wrapping, find, print and Load more; **Markdown** as a page; **archives** list
  their files, with Extract here.
- **Edit text and Markdown files**: Edit (or E) on an open text file, here or on a server. Undo, find and replace, line
  numbers, wrapping; a Markdown file has its source and its page side by side, with buttons for headings, bold, lists,
  links and tables. The file's encoding and line endings stay as they were, the first save asks where the old file goes,
  and changes left by a crash are offered at the next launch.
- **File icons in color** by type: documents blue, sheets green, slides orange, PDF red, code violet and so on.
  Settings → Appearance → File icons has One color for the look from before.
- **Code in color** (JSON, YAML, JavaScript, TypeScript, HTML, CSS, Python, SQL, XML, shell, TOML), reading and editing.
- **RAR archives**: look inside and Extract here, also with a password or split into parts (.part1.rar, .r00).
  NoExplorer reads RAR files, it doesn't make them.
- **.zip and .7z files with a password** open too: NoExplorer asks for it and doesn't save it.
- **An open archive stands in a carton**, at any window size; one with a password is a closed carton with a padlock.
  While it's extracted the tape along the edge shows how far it is, and Cancel stops it.
- **An Info column** (⌘I) beside any open file, rename in the viewer's bar, and F to hide both bars.
- Windows and Linux: Alt or F10 shows the menus while a file is open.
- **Office documents look like Office** (Office previews, experimental): a toolbar with zoom, Find,
  Print and Open in the default app; for workbooks Excel's cell bar (name box, fx, the cell's
  formula), sheet tabs at the bottom and Average · Count · Sum for a selection; Page n of N, Fit
  width and Whole page for documents; a slide column, Slide Sorter and full-screen Slide Show for
  decks; a zoom slider, ⌘F find, ⌃G go to and ⌘P print (sheets and decks ask what to print first).
- **Older and other Office files**: .doc, .xls, .ppt, .xlsb and the macro / template formats
  (.docm, .xlsm, .pptm, .dotx, .xltx, .potx, .ppsx…) get thumbnails and open in the preview.
- **Edit Office files** (experimental, its own switch, off by default): Edit on an open Excel file edits it in
  place, with its tools in Home, Insert and Data. Type in cells, with formula hints and ranges picked with the mouse; copy, cut and paste with
  Excel, the fill handle, replace; fonts, colors, borders, alignment, number formats, merged cells and a format
  painter; insert, delete, hide and resize rows and columns; sort, filter and freeze; add, rename, copy, move,
  color, hide and delete sheets; undo and redo for all of it. Nothing is written until
  you save. The first save asks where the old file goes (kept 30 days, the Trash, or beside it); later saves do the same.
  A file changed meanwhile is never replaced without telling you; closing asks about unsaved changes, and
  changes left by a crash are offered at the next launch.
- **Edit Word and PowerPoint files**, a first version (same switch): click a paragraph, a table cell, a header or a
  slide's text and change it where it stands; font, size, bold, italic, underline, colors, alignment, bullets,
  numbers and Word's styles; replace everywhere. Slides: drag to reorder, duplicate, delete, replace a picture,
  speaker notes. Undo and saving work as they do for Excel.
- **A new PDF viewer** in the Office viewer's frame, standard: page pictures and the outline on the side, page
  number, Fit width / Whole page / Two pages, zoom, Find with a count, select and copy, Print (⌘P), a window
  of its own. PDFs with a password ask for it (it isn't saved); links ask before they open; scripts never run.
- **Print pictures** (⌘P): one or many, 1, 2, 4 or 9 on a page, whole, filled or at actual size, with names.
- **Edit pictures** (E in the preview, or right-click → Edit picture): crop, turn, flip, straighten, resize,
  and color: looks, light, saturation, warmth, tint, Auto and a before / after line.
- **Saving an edited picture makes a new one** beside the original. Replacing the original is a choice, and
  asks every time where the old one goes: 30 days in NoExplorer, or the Trash. Date and camera are kept if you
  want them, the location only when you tick it.

### Changed
- **Open with is a menu beside the menu**, as in Finder: right-click, ⋯ and the menu bar list the apps there, and
  "Always open .md files with" opens one more. → and ← go in and out.
- The round ‹ › buttons over the sides of an open file are gone: ‹ › in the bar on top do the same.
- **A double-click opens every file NoExplorer can show in NoExplorer**: text, code, Markdown, audio, archives and RAW
  pictures too, not only pictures, videos and PDFs. Settings → General → Open in NoExplorer turns that off by kind. One
  file type can have its own app: Open with → Always open, or Opens with in Get info. ⌘O always opens an app.
- The preview has no close button of its own: the window's close button, Esc or Space go back to the files.
- `0` shows a picture at 100 % and `Z` fits it (they were the other way round).
- Swiping between pictures and videos is on by default on macOS.
- The window can be as narrow as 500 px; narrow lists keep the names.
- Swipes and arrow keys no longer leave an Office document in the preview: they scroll it or move in the
  sheet. ‹ 3 of 12 › in its toolbar goes to the previous or next file.
- Office previews move freely: two fingers scroll a sheet both ways at once (macOS), a pinch or
  ⌘ + scroll zooms around the pointer, and Space + drag or the middle mouse button pans.
- Filter and freeze a sheet you're only reading: ▾ on the header cells (⇧⌘L) with search, counts and
  number, text or date rules, and Freeze top row / first column / at the selected cell. The file
  doesn't change; sums, find, copy and print skip the rows a filter hides.
- Read a workbook's notes and links: a red corner marks a note, and pointing at the cell shows it with its
  replies. Links open from the same card or with ⌘-click; web and mail addresses ask first and show
  the whole address.
- Find in **All sheets** lists every matching cell by sheet; ↵ walks through them.
- Average · Count · Sum are exact for a selection of any size.
- Print a sheet on the pages the file sets up, with its charts and pictures, or as a plain table.
- .csv and .tsv files open as a sheet, with their text exactly as written (`1.234,50`, `007`), sums,
  find and filters.
- One look for "selected" everywhere: what you picked (rows, tiles, the folder tree, Settings and
  Compare tabs, picked options) uses the same light fill; the item under the pointer or the
  keyboard in a menu or ⌘K uses the hover fill; a ticked menu option shows only its ✓.
- Office previews read with amba-office 0.9.0: in a big workbook, switching to a sheet read in the
  background no longer reads it a second time (a 38 MB workbook's large sheet: 2.2 s → under 1 ms).

### Fixed
- The list of a long archive no longer leaves an empty space at the top after scrolling down and back up quickly.
- Esc on a question over the preview closed the preview under it, not the question.
- Office documents with spaced-out letters no longer draw the text after them too wide, nor mark found words
  beside themselves.
- Windows: the panes behind the transfer list are blurred as on macOS; their text no longer shows through it.
- Making the window larger while a file was open could leave the file before it over the left side.

## [0.5.19] - 2026-12-17

### Added
- **Office previews (experimental)**: thumbnails of Word, Excel and PowerPoint files (.docx, .xlsx,
  .pptx) in the grid, drawn by NoExplorer itself with amba-office: nothing is uploaded and no Office
  app is needed. Settings → Experimental → Office previews, with one switch for this computer (files
  up to 100 MB) and one for remotes (off by default, since each one downloads the whole file; up to
  5, 20 or 50 MB, only for tiles on screen). Space or a double-click reads the whole document: its pages one under
  the other (slides for a deck), drawn sharp at any zoom, "Page 3 of 12", zoom with + − or the bar,
  Fit width with 0, ↑ ↓ PgUp PgDn to scroll; drag to select text and ⌘C to copy it. A workbook
  opens at once as a spreadsheet grid (big ones finish reading behind it) with a tab per sheet (the other sheets are read behind the first, so switching is instant and each keeps its scroll, zoom and selection; charts, pictures and shapes are drawn over the cells): click or drag to select cells, arrows to move,
  ⌘C copies them as a table. **Open in new window** (⇧↵, right-click, ⋯ in the
  preview, ⌘K) reads it in a window of its own, like Preview on macOS; macOS lists every window
  under Window. A file that can't be read shows why, with Open with default app.

## [0.5.18] - 2026-12-15

### Added
- **Photo and video details** in Get info (⌘I): for photos, the camera, lens, exposure, when it was taken
  and where (coordinates with Copy, nothing looked up); for videos, length, resolution and frame rate, codec, bit
  rate and audio. The gallery's details show a short version. Read from the start of the file only, on
  this computer and on remotes.
- **Thumbnails of big pictures and camera RAW files on remotes** (and RAW files on Windows / Linux), from
  the preview the camera stored inside: a few hundred KB read instead of the whole file.
- **Remote dot files** (`.DS_Store`, `desktop.ini`…) are hidden like local ones; ⌘⇧. / Ctrl+H shows them dimmed.
- **The preview loads the pictures beside the one shown**, so the next one appears at once.
- **Pictures, Music and Movies (Videos on Windows and Linux) in Places**, found where the system keeps them (moved to
  another disk or into OneDrive too); a missing one isn't listed.
- **Favorites in the folder tree**: folders starred in the path bar are a group after Places.

### Changed
- **The gallery's details open from the line on the picture** and close with a × in their column; the ⓘ beside the
  view switch is gone, so the switch no longer moves when you change views.
- **This computer's tab opens the folder tree** instead of a menu: the drives (each saying how much is free, ⏏ for
  ones that eject, the one you're on unfolded down to the current folder), places, cloud, devices, and Add a NAS at
  the end. The path bar's tree button on this side opens the same tree.
- **The folder tree on Windows looks like the one on macOS**: the drives sit at the same depth, under a heading
  that reads This PC and opens the page of all drives.

## [0.5.17] - 2026-12-15

### Added
- **Delete Immediately**: ⌥⌘⌫ on macOS, Shift+Delete on Windows and Linux, or hold ⌥ / Shift in the right-click
  menu. Removes files on this computer for good, without the Trash, after asking. Runs in the background with
  progress in the ring.
- **Copy, cut and paste files** with ⌘C, ⌘X and ⌘V (Ctrl on Windows and Linux), and ⌥⌘V to paste as a move. Cut
  files are dimmed until you paste; Esc cancels. Files on this computer go through the system's clipboard on macOS
  and Windows, so you can copy in Finder or File Explorer and paste in NoExplorer, or the other way round.
- **Copies and moves on this computer run in the background** with progress in the ring. Moving to another disk
  copies, checks every file arrived whole, then puts the originals in the Trash (Settings → General → Moving to
  another disk can keep them).
- **NoExplorer always asks when a name is taken**: Skip, Replace or Keep both (the default, “name (2).ext”), with
  both files side by side and the newer one marked; Merge for folders; All for every clash. Replace on this
  computer puts the old file in the Trash first.
- **Rename in the list**: F2 or a click on the selected file's name; the name without its extension is selected,
  Tab goes on to the next file. Changing the extension asks first. New folder starts ready to be renamed.
- **Type a name to jump to it** (accents and case ignored), Home / End / Page Up / Page Down and ⌥↑ / ⌥↓, ⌥⌘A to
  select none, ⌘D to duplicate.
- **Columns**: Date created (this computer), extension chips (also on picture thumbnails in the grid), resizable
  columns (the line between two columns follows the pointer), and a ⚙ button before Name (or a right-click on the
  header) to choose them. Grid and gallery sort from one dropdown.
- **Icons for kinds of files**: documents, spreadsheets, slides, PDFs, plain text, code, databases, fonts, books,
  design files, 3D models, disk images, installers, keys and shortcuts each get their own icon.
- **Get info** (⌘I, Alt+Enter on Windows and Linux) and **Open with…** (macOS lists the apps; Windows and Linux open
  the system's chooser).
- **Undo up to 10 steps, Move to Trash included** (the files come back from the Trash), redo with ⇧⌘Z (Ctrl+Y),
  and an Undo button in the message after each one.
- **A menu bar**: File, Edit, View, Go, Window, Help, in the macOS menu bar and as a row at the top of the window
  on Windows and Linux (Alt or F10; folds into ⋯ when the window is narrow).

### Changed
- The Delete key asks before moving files to the Trash, and Backspace while typing a name to jump to it only
  removes a letter: a delete meant for the typed name used to trash the folder it had picked.
- Two-finger swipes go back or forward one folder per swipe again; a busy moment after a step made the rest of
  the swipe count as new ones, all the way up to the top.
- **Dragging inside a side follows the system**: on the same disk files move, to another disk they're copied; ⌥
  (Ctrl on Windows) copies, ⇧ moves, and the label under the pointer says which. Holding files over a folder opens
  it. Drops from Finder or Explorer follow the same rule.
- **Copies are named “name (2).ext”** (was “name copy.ext”).
- **Windows: a drive with no Recycle Bin refuses to delete** and says why, instead of deleting for good.

## [0.5.16] - 2026-12-13

### Added
- **Show hidden files with ⌘⇧.** (Ctrl+H on Windows and Linux), as in Finder; they're dimmed while shown.
- **Put your accounts in your own order**: drag them in Settings → Accounts (or ⌥↑ / ⌥↓ on one). The account menu,
  ⌘K and the tray menu follow that order.
- **An iPhone or iPad gets its own card under the pane**, where a disk shows its storage bar: its name, model and
  iOS version, the battery (charging or not), and how much space is used and available, as Finder counts it.

### Changed
- **The folder tree unfolds the way you came**: open Downloads from Places (in the tree or the drives menu) and its
  folders unfold under Places → Downloads; walk down from Macintosh HD → Users → you and they unfold there. A folder
  on a memory card unfolds under the card's own drive.
- **Closing the last window keeps NoExplorer in the Dock** (macOS): the icon keeps its dot and its right-click menu
  of windows and folders, and a click brings the window back. Settings → General → Keep in the Dock turns it off
  (menu bar only, as before).
- **Choose what the Dock and tray menus show**: Settings → General → Dock and tray menus has open windows, their
  folders and recent folders, each on its own switch. Recent folders are now off by default: anyone who
  right-clicks the Dock icon would see where you've been.

### Fixed
- **What the system hides stays hidden on this computer's side**: folders macOS marks hidden (~/Library, and /usr,
  /bin, /Volumes… at the top of Macintosh HD) and files with Windows's Hidden attribute were listed like any other.
  Now they're left out, in the list, the folder tree and search, unless you show hidden files. On Linux a folder's
  `.hidden` list is read too.
- **A memory card or external disk shows once in the folder tree** (macOS): it was also listed under Macintosh HD →
  Volumes, unfolded twice.

## [0.5.15] - 2026-12-12

### Added
- **Drag a tab out to give it a window of its own**: drag one of this computer's tabs, or a remote view's tab when
  the remote side is split, out of the tab row: the window behind shrinks and blurs, and the tab becomes a small
  window showing its folder. Let go and a new window opens there with that folder or view, and it leaves this
  window. Over another NoExplorer window (outlined green) it moves into that one; back over the tab row it all
  runs backwards, and Esc cancels. A view's right-click menu also has **Move to new window**.
- **Jump to a folder from the Dock and the tray**: right-click NoExplorer's Dock icon (macOS), or open the tray menu,
  for every open window with its panes (this computer and each remote view) and the folder each one shows. Each
  pane opens the folders around it, a few levels deep, and choosing one opens it in that pane of that window.
  **Recent** lists the last five folders opened in any window. The lists hold what NoExplorer has already seen;
  nothing is asked of a server or the disk.
- **Gallery: a folder tile at the start of the strip**: when a folder has folders inside, the tile shows them. With
  only one, it shows that folder's name and a click opens it. With more, it shows a stack of folders; rest the
  pointer on it or click it for those folders as a grid of cards, with how many pictures each has (⌥↓
  opens it; ⌥↑ goes up). It replaces the folder bar over the gallery. A folder with no pictures shows its folders in the strip
  instead, as folder icons with their names; one click opens one (no preview of the folder above, nothing slides). Folders no longer show their pictures as
  covers.
- **Gallery: ⓘ in the pane's line**, beside the view switch, shows or hides the details (it no longer covers a
  corner of the picture). The line with the name and size shows while the pointer is over the picture.
- **Videos play in the gallery**: click ▶ on a video to play it right there; it stops when you move on. Before
  you press ▶, the gallery and the preview show a sharp still of the video (macOS) instead of its blurred tile. Double-click a
  video that's playing to watch it in the full-window preview, where it carries on from the same moment; close the
  preview and the gallery waits there.

### Changed
- **iPhones and iPads open on this computer's side** (experimental), like a memory card: they're under **Devices** in
  this computer's drives menu (the ▾ on its tab) instead of the account menu, the tab is named after the device, and
  copying goes to the remote side. Anything reached over the network stays on the remote side.
- **Pictures slide in the gallery**: over the big picture a two-finger swipe moves it with your fingers, the next
  one coming in beside it at full size (soft until the full picture loads). Nothing changes while your fingers are
  on the trackpad; when they lift it slides on if it's past a third of the way or your fingers were still moving
  (a flick), at their speed, otherwise back. On macOS the momentum after a swipe no longer moves it on a second
  picture. Touching the trackpad in the middle of a slide catches the picture where it is, and a new swipe,
  back the other way too, carries on from there; it can't be left half way. On macOS it reads the trackpad
  itself, as the Photos app does, instead of the page's scroll events. Press and drag with the mouse does the same, and a quick throw is enough. At the first
  or last picture it pulls like a rubber band. ← → and clicks on the strip slide too (not with reduced motion). The swipe follows the files setting in Settings →
  General → Gestures; over the strip it only scrolls the strip, and in the gallery a swipe no longer changes
  folders.
- **Pictures slide in the preview too**, the same way as in the gallery: with two fingers, a mouse drag, ← → and
  the ‹ › buttons. The file beside it shows its thumbnail as it slides in, then the full picture, the video or the
  text once it's chosen.
- **Fewer hints**: the gallery no longer shows "Double-click or Space to preview" and "Space: preview · Enter:
  open" over every picture.
- **120 frames a second on ProMotion screens** (macOS): the app used to draw at 60 like every web view, so slides
  and scrolling looked less smooth than in Apple's own apps.

## [0.5.14] - 2026-12-08

### Changed
- **The gallery shows pictures and videos only**: no folders, no other files (the count says "+N in List" when there
  are some). Move between folders with the folder tree when the side is expanded.
- **A folder bar over the gallery when both sides are shown**: ‹ the previous folder beside this one, this folder's
  name and its picture count, the next one ›, then its subfolders with a cover each. Click the name for a menu with
  up a level, the folders beside it and the ones inside, each with a cover and a count. <kbd>⌥</kbd><kbd>←</kbd>
  <kbd>⌥</kbd><kbd>→</kbd> go to the folder beside, <kbd>⌥</kbd><kbd>↑</kbd> up a level, <kbd>⌥</kbd><kbd>↓</kbd>
  into the first subfolder; folders known to have no pictures are skipped.
- **A folder with no pictures** shows its subfolders as cards with their first pictures, and a link to the List.
- **The gallery's details are hidden when both sides are shown**: a line on the picture gives its name, size and
  dimensions instead. Show them with ⓘ in the folder bar, <kbd>I</kbd>, or **Show details** in the view menu; an
  expanded side shows them. Each side and layout remembers its choice.

## [0.5.13] - 2026-12-08

### Changed
- **The gallery's strip is one row that scrolls sideways**, thumbnails only (the name is the tooltip), and a
  mouse wheel scrolls it too. Two edges resize the gallery: between the picture and its details (the details'
  width) and above the strip (its thumbnail size); double-click resets them, and each side remembers its own.
- **Swipes in the gallery**: over the big picture a two-finger swipe goes up a level or back down, as in the
  list; over the strip it only scrolls the strip.
- **No swipe over the folder tree**: a sideways swipe there no longer goes up or back down a folder.
- **Clicking the Add account tab** (a remote view with no account yet) opens Settings → Accounts at the provider
  step; its ▾ still opens the account menu.

### Fixed
- **The tile size slider** (right-click on the List · Grid · Gallery switch) no longer leaves its blue fill behind
  while you drag; it's drawn by the app now, with a mark for each of the four sizes.

## [0.5.12] - 2026-12-08

### Added
- **Open an account in a new window** from the account menu (▾ on a remote tab): the window button at the end of an
  account's row, or <kbd>⌘</kbd><kbd>↵</kbd> on it. This window keeps its own account. The menu also has **Add view below** (⌘\).
- **The version you're running** in the top bar, beside Speed test; click it for Settings → About.
- **This PC** (Windows): going up from the top of a drive, or **This PC** in the drives menu, lists every drive in one
  place, each with a bar for how full it is and its free space.
- **Eject external drives and memory cards** with ⏏ beside them in the drives menu; a tab inside the drive goes Home
  first.
- **How full each drive is** in the drives menu: a thin bar and "X free of Y" under its name.
- **Gallery view**: the chosen file big with its details (kind, size, date, a picture's dimensions), the folder's
  tiles in a strip below; ← → step through, Space opens the preview. The view switch is now **List · Grid · Gallery**
  (<kbd>⌥</kbd><kbd>⌘</kbd><kbd>1</kbd>…<kbd>3</kbd>).
- **Tile size for the grid**: Small, Medium, Large or Extra large, from a right-click on the view switch, ⌘+ / ⌘−,
  or a pinch. Each side remembers its view and tile size.

### Changed
- **Remote tabs show the account's name only**; the provider (S3, Nextcloud…) and its server are in the tab's tooltip.
- **This computer's tab is named after the drive you're on** (Macintosh HD, T7 Shield, C:) instead of "This computer ·
  Home", and its ▾ (now at the tab's left edge) lists the drives first, the one you're on ticked. The startup disk is no
  longer listed twice on macOS.
- **The folder tree starts with the drives** when this computer's side is expanded (on Windows under This PC), the
  drive you're on unfolded down to the current folder, then Places and Cloud.
- **Network shares mounted by the system (a NAS, SMB) are no longer listed as drives**: they belong on the remote side,
  and the drives menu ends with **Add a NAS or server as remote…**.

### Fixed
- Grid tiles stay square: with few columns they used to stretch wide and flat, with small icons inside.
- Clicking the startup disk ("/") in the folder tree opened Home instead of the disk's top.
- **Windows and Linux show their own shortcuts**: menus, ⌘K, tooltips, the tour and Settings said ⌘, ⌥ and ⌃ there
  too; they now say Ctrl, Alt and Del. Expanding a side is Ctrl+Alt+← → ↓ there, since Windows keeps Win+Ctrl+arrows
  for its virtual desktops.

## [0.5.11] - 2026-12-07

### Added
- **Pinch to zoom pictures in the preview**, or double-click and + − 0; drag or scroll
  with two fingers to move around a zoomed picture. <kbd>Z</kbd> (actual size) now zooms the same way.
- **Swipe gestures** (Settings → General → Gestures, both off by default): swipe right with two fingers in a pane to go
  up a level and left to go back into the folder you came from; in the preview, swipe for the previous or next file.
  An arrow at the edge shows where the swipe goes.
- **Forward**: ⌘] and the mouse's forward button go back down into the folder you came up out of.

### Changed
- Opening a folder no longer rebuilds the menu-bar menu each time when only one window is open.
- The performance log can be turned on in a release build with `NOEXPLORER_PERF=1`, to measure the optimized app.

## [0.5.10] - 2026-12-07

### Fixed
- **The window opens in place at launch**, at the size and place it had last time, instead of
  sliding there from the default spot (it's now put in place before it's shown).

## [0.5.9] - 2026-12-07

### Changed
- **The transfer ring sits over the line between the two panes** (the window's middle when one
  side fills it), instead of drifting with the widths of the tabs around it.
- **The transfers panel is frosted glass**, and the panes behind it fade under a light veil instead
  of turning grey (solid surfaces when the system asks for less transparency).

## [0.5.8] - 2026-12-07

### Changed
- **Remote folders open at once when you've been there before**, Back included: NoExplorer shows the
  listing it already has and checks the server right after, updating the list in place if anything
  changed. Resting the pointer on a remote folder lists it ahead, so it opens at once too.
  Listings are kept on disk too, so this works right after a launch.
- **Grid thumbnails come faster and never stall**: the tiles on screen load first (nearest the
  middle first), tiles you've scrolled past are skipped, more pictures download at once, the
  screens ahead in the direction you scroll are fetched early, and pictures already seen show
  without fading in. After browsing a few big remote folders, thumbnails used to stop coming:
  every tile ever drawn waited its turn, about 100 s for the ones on screen.

- **Thumbnails on macOS are made by the system's ImageIO**: about 70× faster (a 12 MP photo in
  16 ms instead of 1.2 s in a dev build), and iPhone HEIC photos (and RAW) get thumbnails too.
  A picture the app can't shrink keeps its icon instead of loading the whole original into the
  grid, which froze scrolling for seconds and left blank tiles.
- **Video thumbnails on macOS are a still frame made once** (by AVFoundation, reading only that
  frame's part of the file) and kept like pictures, instead of a live video per tile that kept
  reading from the server. Big remote videos get thumbnails too.
- **OneDrive and Nextcloud thumbnails come from the server**: a few KB from its own cache instead
  of downloading each original.
- Thumbnails hold at most 128 MB of originals in memory while they're made.
- **Folders open with their thumbnails ready**: in the grid, resting the pointer on a folder fetches
  its first screen of thumbnails, and while nothing else is loading the rest of the folder you're
  in is prepared (on this computer and servers that don't charge per request: self-hosted S3,
  WebDAV, Nextcloud, SFTP; never while the window is hidden).

### Fixed
- **Switching back to an S3 (or Azure, GCS) account returns to the bucket and folder you were last
  in there**, instead of its default bucket or the first one by name.
- **The folder tree is as you left it after a relaunch**: the folders you've opened and unfolded are
  remembered, not only the way to the last folder.

### Added
- **Settings → General → Thumbnails**: how much disk the grid's thumbnails may use (512 MB by default,
  up from 48 MB; 256 MB to 4 GB), what it holds now, and Clear. When it's full, the pictures you
  haven't looked at for the longest make room.

## [0.5.7] - 2026-12-07

### Fixed
- **Dragging files out from the grid view** crashed the app or said the button was released: the
  thumbnails started a drag of their own underneath. Pictures and links in the app no longer drag
  by themselves, and a drag-out that can't start says so instead of quitting.

## [0.5.6] - 2026-12-07

### Fixed
- **Hold a drag and switch apps with ⌘Tab** (as in Finder): the files now go along to the app you
  switch to. Losing focus used to cancel the drag.

## [0.5.5] - 2026-12-06

### Changed
- **The folder tree works like the ones you know.** Tighter indent (12 px a level) with faint guide
  lines, a ▸ on every folder that may have subfolders (unfolding one you haven't opened lists it
  right there), one Tab stop with ↑ ↓ Home End, → / ← to unfold, fold or move between levels, ↵ to
  open and type-to-jump. Drop files on a folder in the side tree; hold them over a folded one to
  unfold it.
- **Right-click a folder in the folder tree** (or ⇧F10): open it, in a new tab or window, show it in
  Finder / Explorer, copy its path, upload or download it, or delete it (not the folder you're in or
  one above it).
- **Settings → Appearance → Folder tree → Indent guides**: on hover (the default), always, or off.
- The icon inside the transfer ring is centered and upright again (it was turned on its side).
- **Speed test, redone**: its own gauge button in the top bar; set up by picture (two ends with a live
  track, → or ⇄, three size tiles, a round Start) instead of a form; a needle gauge and step chips while
  it runs; one result card per direction; History filters by route. Right-click → **Speed test from
  here…** fills in that folder. The last setup is remembered.
- Speed test History scrolls again when it has more runs than fit.

### Added
- **A tour on the first launch**: seven steps over the real window, each lighting up one part and
  asking you to try it (double-click a tab, drag a file, right-click, the transfer ring, ⌘K, Speed
  test and Sync). New users take it with **Sample storage**, a made-up account that only pretends
  (nothing is read or sent) and is gone afterwards; then **Add account…** or **Not now** to use
  NoExplorer for this computer only. People coming from an earlier version get a "What's new" card
  once. ⌘K → **Take the tour** or Settings → About shows it again.

### Fixed
- **Dragging files out onto another app's window that covers NoExplorer** (a mail composer over
  this window) works: the drag used to wait for the pointer to leave NoExplorer's frame, so the
  other app never got it. Letting go while remote files are still downloading now says so, and
  dragging the same files again starts at once.

## [0.5.4] - 2026-12-06

### Changed
- **Quick look is now called Preview** in the right-click menu and ⌘K (Space still opens it).
- New website: a home page with real screenshots, sync docs on their own page, and a Trademarks page.

## [0.5.3] - 2026-12-06

### Added
- **Tabs on this computer's side.** Right-click a folder → **Open in new tab** (or empty space → Open this
  folder in a new tab, or ⌘K). Each tab keeps its folder, selection and scroll. ⌃Tab / ⌃⇧Tab and ⌘1…⌘9
  switch, ⌘W closes, ⌘⇧T reopens; drag files onto a tab to drop them in its folder (hold to open it).
  The remote side keeps its split views.
- **Share…** in the right-click menu and quick look's ⋯ (macOS): the system share sheet (AirDrop, Mail,
  Messages…) for the selected files and folders, on both sides; remote ones (up to 200 MB) are fetched
  to a temp folder first. **Share link…** on a remote file: choose how long the link lasts (1 hour,
  1 day, 7 days; 30 days on Azure, Nextcloud and OneDrive), then copy it. It replaces **Copy 7-day link** (the dialog remembers your last choice). In the same menu, Download / Upload now sits right below Copy path.
- **Account colors**: six colors, one per account (chosen automatically, changeable in Settings →
  Accounts), shown on the remote tab, in the account menu and in the tray (✓ marks the open account).
  A color never means a state.

### Fixed
- Windows open at the size and place they had last time, maximized or full screen too (they used to
  start at the default size).
- The app opens where you left it again: this computer's folder (the window's focus at launch listed
  Home and saved it over the last folder), and the remote view's bucket and folder when the key can't
  list every bucket.

### Changed
- **More windows** is a standard feature, no longer in Settings → Experimental: ⌘N, the tray's New Window,
  Open in new window and dragging between windows are always there.
- **Speed test** redesigned: From / To cards with the account and one bucket / folder field, size and
  direction in one card, the Run button in a footer, results in aligned rows (with a bar against the
  fastest route), and History as a table with column headings.
- New sync pair, step 1: click the **Server** card to open its folder list, as on This computer; a small
  chip in its corner changes the account. The “use the folder the pane shows” buttons are gone.
- Settings → Experimental → **Sync folders** is just a switch now (open it from the Sync button, the tray or ⌘K).
- **Updates** show as a small chip (↑ 0.6.0) in the top bar's right corner instead of a bar across
  the window; click it for What's new, Later and Install & restart.
- **Quick look toolbar** is shorter: Actual size, Open with default app, Share…, the 7-day link and Copy path are in ⋯, Download /
  Upload is gone, and the expand button (F) now hides the toolbar instead of going full screen. For a
  real full screen use the window's own green button. While quick look is open, the window's close
  button closes the preview instead of the window.
- **New window layout (v2 rework, part 1)**: two tabs under the search box, **This computer** on
  the left and the remote account on the right. When the remote side is split, each lower view has
  its own tab on its top edge, with × to close it.
  They replace the This computer and account chips. Click a tab to work there (a click on the small tab of the
  hidden side shows both again), double-click to give that side the whole window (with a folder tree on its outer edge), double-click again for both.
  Right-click a tab for Open in new window, Places / Switch account and Copy path; ⌃⌘← ⌃⌘→ ⌃⌘↓ and
  ⌘K do the same. Dragging files onto the other side's tab while one side is expanded opens both
  after 600 ms.
- **One line per pane**: ←, the bucket box (S3, Azure, GCS), the path, then Filter, a List / Grid
  switch, New folder and ⋯. Refresh, Split view and Close view moved into ⋯ (and keep their
  shortcuts). A remote's top folder shows as ⌂.
- **Expanded side**: the path stays in the line next to the folder tree, the tree's on/off button
  leads the tools, and the tree's width can be dragged (180–400 px, double-click resets). On S3,
  Azure and GCS the tree starts with the buckets: the open bucket unfolds in place, picking another
  folds the old one, and the bucket box gives way to the bucket's name at the start of the path.
- **Transfers live in one ring** in the middle of the tab row instead of the activity card and the
  lanes above the panes. It shows overall progress (red when a transfer failed); hover or click it
  for the list, which grows out of the ring and greys the panes. Each transfer shows where it goes
  from and to, and a click on either end opens that folder.
- **Expanding a side, and coming back to both, slides** (150 ms; instant with reduced motion).
- **Double-click opens pictures, videos and PDFs in NoExplorer's preview**, on this computer too.
  Settings → General → Opening files turns that off per kind; ⌘O still opens the default app.

### Removed
- The faint computer and cloud watermarks in the panes.

## [0.5.2] - 2026-12-05

### Changed
- **Quick look fills the window**: pictures and video sit on a dark stage with ‹ › buttons on its
  edges. Its controls moved into a floating toolbar at the bottom (name, "3 of 12", actual size,
  Download/Upload, Open, Full screen, Close), away from the window's own buttons; H hides it and it
  stays hidden next time, F goes full screen, Z shows a picture at actual size.

## [0.5.1] - 2026-12-05

### Changed
- **Two right-click menus**: right-click files for what to do with them, right-click empty space
  for the folder (New folder, Refresh, Compare, Split view, Speed test…). At most 16 rows; the
  rarer commands (.tar.gz, Delete iPhone backup) are in ⌘K. The right-click menu now works with
  ↑ ↓, Enter and Esc too.
- **Questions are asked inside the app** (Delete, Remove account, Trust certificate, iPhone backup,
  Update, and Sync's Fix, Restore and Stop syncing), with a red button and Cancel focused when the
  answer deletes something.
- **Sync colors mean one thing**: amber when something waits for you (deletions to confirm,
  differences found), red when something failed. The tray and the dot on the Sync button follow.
- **Sync pair details have their buttons at the bottom**: Remove pair, Show folders, Edit, Verify
  and Sync now, no more hunting in the ⋯ menu. Opening Sync folders no longer flashes the [?]
  tooltip.
- Icons instead of emoji and text arrows when dragging, in the transfer list and in quick look.
- Provider badges follow Text size; corners and shadows use one scale.

### Fixed
- The spinner shows again while a search runs.
- A paused transfer stops its moving stripes.
- The highlighted account or bucket stays tinted while the arrow keys pass over it.
- Finished transfers no longer repeat the file count, numbers get thousands separators, and the
  destination isn't squeezed out of the activity card.
- The Speed test window keeps its height between Run and History; History chips aren't cut off.
- With reduced motion on, busy badges, loading bars and the tree and Sync spinners stand still.
- The folder-tree button is labeled right from the start; "Size of this folder" now says it
  includes subfolders.

## [0.5.0] - 2026-12-04

### Changed
- **One set of sync colors and icons** everywhere (rows, path bar, tray, Sync window): green ✓ in
  sync, blue ↻ syncing, amber ▲ something to look at, red ✕ failed, gray ⏸ paused or not synced
  yet. Warnings and failures now differ in shape, not only color, and badges read better in dark
  mode. Sync badges on folder rows are no longer cut off at the bottom.
- **A cleaner path bar**: just Back, the folder tree, the path and ★. Long paths fold the middle
  folders into **…** (click it to jump to one, or hold a dragged file on it to pick where it goes)
  instead of scrolling; on a narrow pane ★ and the tree
  button step aside last. A sync pair's folder is tinted with the pair's state right on the path
  (red when files failed, amber with differences…), also when you're deeper inside it; right-click
  it for the pair's details. Online-only cloud folders show a cloud on the path too, and ⌘K has
  **Folder tree…**. The folder size moved to the column header beside the item count
  (blue when fully counted, **Σ Size** to count the rest), and **Copy path** is now
  <kbd>⌥⌘C</kbd>, right-click empty space → **Copy folder path**, or ⌘K.
- **Zip and unzip, the speed test and remote folder sizes are standard features**, no longer in
  Settings → Experimental. Counting remote folders in the background has its own switch,
  **Count remote folder sizes automatically** in Settings → General, off by default: on AWS,
  Azure, Google Cloud, Oracle, R2 and B2 every listing is a billed request, and while it's on the
  setting names which of your accounts that applies to.
- **Backup pairs are now part of Sync folders.** The experimental Backups button is gone; each
  saved backup pair becomes a sync pair that sends this computer → server and keeps on the server
  what's deleted here, with no automatic runs (**Sync now** runs it, as before), and Sync folders is
  switched on for it.
- **The tray menu has icons**, white on a colored circle like the macOS Battery menu: transfers
  (up, down, delete…), accounts (the one in use in blue), sync pairs colored by state (syncing,
  synced, needs you, failed, paused). **Open NoExplorer** comes first, transfers show only while
  there are some, and updates and quit sit together at the end.
- **Picking the server folder of a sync pair**: click the Server card, choose the server, and its
  buckets (when it has them) and folders open as a list right under the card. **Done** closes it.
  The folder on this computer is picked the same way: its card opens the same list, with your
  places (Favorites, Home, Desktop, Documents, Downloads, disks, cloud folders) on top, typing a
  path and New folder; a folder inside an online-only cloud folder (OneDrive, iCloud…) gets a
  warning. The system's folder picker is still one click away in the list's tools.
  The pair's name moved to the top of the form, where it can be edited at any step.

### Added
- **Sync folders show in the panes**: a pair's folder has a state badge on its icon, on this
  computer and on the server (in sync, syncing, differences, failed, paused), and inside a pair
  the path bar shows its name in that color; click it for the pair's details.
- **More windows** (Settings → Experimental): ⌘N, the tray's New Window, or right-click a folder →
  **Open in new window**. Each window has its own folders and remote views; drag files from one
  window to another to copy them (between two local folders: move). Windows open when you quit
  come back at the next start, and the tray lists them.
- **Select with a box**: drag from empty space in a pane (beside a name, over the size and date
  columns, below the files, around a grid tile) to draw a box that selects every file it touches,
  as in Finder and Explorer. The list scrolls when you drag past its edge; ⌘/Ctrl toggles what the
  box touches, Shift adds it. Dragging a name or icon still moves the files.
- **Keep on the server** for sync pairs that only upload (off by default): files deleted or renamed
  on this computer stay on the server, like a backup. Off, the server follows this computer and
  what it deletes is kept in Versions for 30 days.

## [0.4.49] - 2026-12-03

### Changed
- **A redesigned Sync folders window: icons first, explanations on hover.** Each pair is one
  compact row (status ring, both folders, last run, when it runs as small icons, Sync now, ⋯,
  on/off). Every explanation moved into a [?] or an icon's tooltip. Picking the server folder is a
  real folder browser: account and bucket chips, a breadcrumb with Up, type a path, New folder,
  and the folder that's open is the one that syncs. The steps show as a stepper; Direction is three
  big buttons with what the first sync does as icon chips; the name comes last.
- **Setting up a sync pair: folders, then what differs, then the rules.** The form has three
  steps. **Folders**: pick the server folder from its list (that's also the connection test).
  **Compare**: both folders are compared first (the same, only here, only on the server,
  different and which side is newer), and "Choose what syncs" shows those differences on every
  folder, with **Only differences**. **Rules**: the direction shows what the first sync will do.
- **Start a sync pair from a folder**: right-click a folder in either pane → **New sync pair with
  this folder…** (or a pane's empty space → **Sync this folder…**). The folder the other pane
  shows fills the other side, and the form opens at Compare.

### Fixed
- Choose what syncs showed only this computer's folders when the server folder couldn't be
  listed. The error now shows, with Try again.
- Menus opened inside a dialog (the Sync folders window's account, bucket and ⋯ menus) showed behind it.

## [0.4.48] - 2026-12-03

### Changed
- **Sync folders: see exactly where each pair stands.** Each pair shows its state at a glance
  (100% in sync, files that couldn't sync, differences found) and opens a detail view:
  **Overview** (counts, the last check and the last run), **Problems** (failed files with the
  server's error and how often they were tried, deletions waiting for you, differences the check
  found, each with what to do), **Activity** (every run, file by file: uploaded, downloaded, which
  copy won, moved, deleted, failed) and **Versions**.
- **Verify**: compares every file on both sides without changing anything. Where the server gives
  a checksum, the file here is read and checked against it; the rest count by size and time. Files
  whose content differs although size and time match can be fixed with one click.
- **Failed files try again by themselves** after 1, 4 and 16 minutes, and stay listed with their
  error until they sync.
- **Choose what syncs: a folder decides for everything inside it.** Setting a folder to only on the
  server (or only on this computer) applies to all of it; what's inside follows and shows a lock.
- **A redesigned Sync folders window**: pair cards with where each side lives and its status, a
  detail view with a status banner, tiles and a timeline of runs, and a cleaner form.

- **Sync folders: changes on a Nextcloud server arrive by themselves.** With the server's Client
  Push app, a file someone else changes (in a shared folder too) syncs down within seconds; without
  it, the server folder is checked every 30 seconds with one tiny request (every 2 minutes while
  NoExplorer is hidden), and a sync runs only when something changed. New option per pair:
  **When files change on the server**, on by default.
- **Sync folders in reach**: the Sync button has its own icon (a folder with two-way arrows, no
  longer the refresh arrow), right-click it for every pair with its state and **Sync now** in one
  click, and the tray / menu-bar menu lists the pairs too (choose one to sync it, or **Open Sync
  Folders…**).
- **Sync folders handle apps that autosave.** A file saved again within a few minutes of its last
  upload waits for a 30-second pause (at most 5 minutes) instead of going up whole on every save.
  A file open in Excel, Word or LibreOffice isn't replaced by a newer server copy until it's
  closed. Saving it still uploads it. Temporary files apps write while saving (`~WRL….tmp`,
  Excel's save files, macOS `.sb-…`, vim swap files, `.crdownload`) are never synced.

### Fixed
- **Compare (and backup pairs) no longer list names with accents twice.** "ảnh.jpg" here and on
  the server were one file missing on each side, because macOS and servers write such names in
  different Unicode forms. They are now matched in one form; an upload of a file that differs
  replaces the server's own copy.
- **Sync folders: the remote view refreshes after a sync** when it shows the pair's folder or a
  folder inside it.
- **Sync folders: "When files change here" and the timer work from launch.** They only started
  after a settings change, so a file copied in with Finder waited until then. Changes that arrive
  while a sync is running are no longer dropped, and files still being written are picked up a few
  seconds later.
- **Sync folders: names with accents (Vietnamese, French, …) are one file again.** macOS writes
  such names in a different Unicode form than Nextcloud, so each one looked like two files: one
  only here, one only on the server, uploaded again on every run and listed as "not synced yet"
  by Verify. Names are now compared in one form; a check after the next sync is clean.
- Problems from an older check say so when files were synced since, with **Check again**.
- An unreadable file no longer leaves a partial copy on WebDAV servers that keep broken uploads.
- Buttons with icons in the Sync folders window keep the icon beside the label.

## [0.4.47] - 2026-12-02

### Changed
- **Sync folders: renames are moves, not re-uploads.** A file or a whole folder renamed or moved
  on one side is moved the same way on the other, on the server itself (a renamed folder of 50
  files: 0.1 s instead of 50 transfers), with nothing deleted or put aside.
- **Sync folders: unchanged Nextcloud folders aren't listed again.** A run where nothing changed
  costs one server request (25 ms for 1,000 files on a local Nextcloud, was a full listing); a
  change costs the folders on its way. This computer and the server are listed at the same time.
- **Sync folders: small files go up to 12 at a time, the newest changes first.** A first sync to a
  server folder that doesn't exist yet starts from empty instead of failing.

## [0.4.46] - 2026-12-02

### Changed
- **Sync folders decides for you, and keeps versions.** Edited on both sides: the copy edited last
  wins, and identical content is no conflict at all; no more "(conflict)" copies in your folder.
  Deleted on one side: deleted on the other too, with no question (only a mass deletion waits).
  Whatever a sync replaces or deletes is kept for 30 days: compressed on this computer, or in a
  hidden versions folder on the server. **Versions…** (pair or right-click) restores any of them.
- **Choose what syncs.** Each folder or file can be synced, kept only on the server (the copy here
  goes, it shows greyed with ☁ and opens a copy on double-click) or kept only on this computer
  (never uploaded). Set it in the pair's folder tree or with right-click → **Keep only on the
  server** / **Keep only on this computer** / **Sync again**.
- **Faster sync of changes here**: a changed file is synced on its own within seconds, without
  comparing the whole folder.

## [0.4.45] - 2026-12-02

### Changed
- **Sync folders has real settings.** A new pair's form lets you choose the folder on this
  computer (**Choose…**) and the account, bucket and folder on the server, instead of taking the
  open panes. New rules: direction (both ways, only upload, only download), deletions (ask each
  time, or apply them on the other side too, except when more than half the files go at once)
  and files to skip (`*.tmp, node_modules, build/*`). Sync folders also opens from Settings →
  Experimental.

## [0.4.44] - 2026-12-02

### Added
- **Zip and unzip** (experimental, Settings → Experimental). Right-click → **Compress to .zip** or
  **Compress to .tar.gz**, and **Extract here** for `.zip`, `.tar`, `.tar.gz`/`.tgz` and `.7z`, on
  this computer and on remotes. Existing files are never overwritten.
- **Sync folders** (experimental). Keep a folder on this computer and a remote folder in step both
  ways: when files change here, every few minutes, at set times of day, or with **Sync now**.
  Files changed on both sides are kept as two copies; files deleted on one side wait for your OK.

## [0.4.43] - 2026-11-19

### Fixed
- **Much lower energy use while NoExplorer sits in the menu bar.** Hidden to the tray it used
  about 3–4% CPU and macOS called it "Significant Energy"; it now stays near 0%. Animations stop
  while the window is hidden, folder-size updates wait until you open the window, changes inside
  build output, `node_modules`, `.git`, `~/Library` and `~/.cache` no longer trigger size
  updates, and the iPhone watcher no longer checks every 3 seconds.

### Removed
- **Box accounts** (experimental). Signing in needed your own Box developer app with an exact
  redirect address, and it never worked reliably. Saved Box accounts are dropped from the account
  list; everything else in your settings stays. Box Drive folders on your computer are still shown
  with a cloud icon.

## [0.4.42] - 2026-11-16

### Fixed
- Sorting by size on a remote (iPhone backups included) keeps folders in order when you come back
  to a folder: remembered folder sizes now count in the sort, not only in the Size column.
- Grid view can be sorted: Name, Size and Modified stay above the tiles.

## [0.4.41] - 2026-11-15

### Added
- **iPhone and iPad by cable** (experimental, Settings → Experimental): connected iPhones and
  iPads appear by themselves under **Devices** in the account menu, and leave when unplugged (no
  account to add). A device opens as folders: Media, Apps (apps that share files) and Backup. Browse its media area (photos and videos in DCIM, Downloads…) and the files of
  apps that share them (Files → On My iPhone), copy both ways, preview, rename and delete. Tap Trust
  on the phone the first time; on Windows, install Apple Devices or iTunes first.
- **Read any app's files from an iPhone backup** (experimental): “Back up to read app files…” in
  the right-click menu makes a full backup in NoExplorer's own folder, then each app shows up in the
  iPhone's read-only Backup folder, even with the phone unplugged. Encrypted backups
  aren't supported yet. Pulling the cable, a phone that stops answering, or a nearly full disk
  stop the backup within seconds with the reason (instead of hanging). Backups no longer fail with “Multiple errors uploading files” (104) when the
  phone locks itself: NoExplorer asks it to open protected files for the backup, as Finder does.

### Changed
- **Move to… on a remote picks the folder from a tree** instead of a typed path. Folders you've
  already opened show at once; a folder not seen yet is listed as soon as you open or pick it. You
  can still type a path, and create a new folder from the dialog.

## [0.4.40] - 2026-11-14

### Changed
- **Files dropped from Finder / Explorer onto a remote view** now also open their folder in the left
  pane, with them selected, so you see where the upload comes from.

### Added
- **Drop files from Finder / Explorer onto the left pane to move them** into the folder it shows
  (or the folder you drop on). Nothing is replaced, moves stay on the same disk, and ⌘Z undoes it.
- **Drag files out of NoExplorer** (macOS): drag rows past the window's edge onto a browser's
  upload box, Finder or Mail. Remote files and folders (up to 200 MB) are downloaded first, then the drag
  starts; keep the button down until it does.

### Fixed
- **Files dropped from Finder landed in the wrong place on Retina screens** (macOS, Linux): the
  drop point was halved, so a drop on the right pane counted as the left pane, and a drop in a
  folder's empty space went into a subfolder higher up.

## [0.4.39] - 2026-11-05

### Changed
- **Videos from WebDAV (a NAS, Nextcloud), OneDrive, Box and SFTP start playing at once in quick
  look**, like S3. The player now streams through a small server inside NoExplorer that only this
  computer can reach, instead of waiting for each piece of the file to download.

## [0.4.38] - 2026-11-05

### Fixed
- **Video quick look from WebDAV (a NAS, Nextcloud), OneDrive, Box and SFTP stalled.** The player
  waited for each 8 MB piece to download in full, with nothing fetched while it played. Pieces are
  now 4 MB, and the next one downloads while the current one plays. A server that ignores ranged
  requests no longer sends the whole file again for every piece.

## [0.4.37] - 2026-11-02

### Fixed
- **NoExplorer used 15–20% CPU while idle in the background.** Keeping folder sizes up to date
  walked the whole size index (up to 1.5 million folders) for every folder that changed on disk, and
  builds, caches and downloads change folders all day. Now it only looks at what changed: a changed
  folder costs 18 µs instead of 122 ms.

## [0.4.36] - 2026-10-23

### Added
- **Cloud icons in the local list**: an online-only cloud folder (OneDrive, Google Drive, iCloud
  Drive, Dropbox, Box…) shows a cloud instead of a folder, and online-only files (not downloaded
  yet) get a small cloud on their icon, so they stand apart from files really on this disk.
- **File sizes like your system** (Settings → Appearance → File sizes): macOS and Linux count
  1 KB = 1000 bytes, Windows 1024. NoExplorer now matches Finder and System Settings → Storage on a
  Mac by default; you can pick either.

## [0.4.35] - 2026-10-23

### Changed
- **Cloud folders in their own group**: OneDrive, Google Drive, iCloud Drive, Dropbox and Box (as
  macOS or Windows shows them, online-only) appear under **Cloud** in the This computer menu, not
  as plain disks, and keep the ☁ tag and no automatic scans.
- **Sync folders with real files are ordinary folders again**: Nextcloud (or Synology) without
  virtual files is no longer tagged ☁ and its size is counted.

## [0.4.34] - 2026-10-22

### Changed
- **Moving or copying a folder within a bucket is much faster** on S3 and Azure: objects are copied
  16 at a time instead of one by one (500 small files: 0.3 s instead of 1.4 s on a local server,
  and the gain grows with the distance to the server).

## [0.4.33] - 2026-10-21

### Changed
- **Speed test redesigned**: Run and History tabs; you choose the account, bucket and folder for
  each side (it no longer picks a bucket for you); each run in History expands to its numbers and
  cleanup, with Run again.

### Fixed
- **Speed test cleanup**: the deletion is checked and retried, and test folders an interrupted run
  left behind are removed before the next run there.
- **Google Cloud Storage: deleting a folder** stopped at the first missing object (GCS answers 404
  where AWS answers 204), leaving the rest. A missing object now counts as deleted.

## [0.4.32] - 2026-10-21

### Added
- **Speed test** (experimental, Settings → Experimental): measure this computer ↔ a remote, or two
  remotes, with one large file, many small files and response time, the way NoExplorer moves
  files. Results are kept to compare services; test data is deleted afterwards.

### Fixed
- **Nextcloud / WebDAV:** uploading many files into a new folder could fail with "locked" (HTTP 423)
  or "Could not create directory" (403) when parallel uploads created the folder at once.

## [0.4.31] - 2026-10-21

### Changed
- **Cloud-synced folders aren't scanned for sizes** (iCloud Drive, Google Drive, OneDrive, Dropbox,
  Box, Nextcloud, Synology Drive, MEGA). They show a ☁ tag with the service; Σ inside one counts it.
- A local folder the system won't open (privacy settings, a cloud folder whose access was turned
  off) now says why, instead of silently going back to the parent folder.

## [0.4.30] - 2026-10-21

### Added
- **Folder sizes show at once.** Local sizes from earlier scans are remembered across launches and
  shown right away (dimmed, the total with ≈) while the background scan refreshes them.
- **Remote sizes are remembered**: what Σ counted shows (dimmed, with its age) the next time you
  open the folder.
- **Remote folder sizes** (experimental): folders you open on S3 and Azure are counted in the
  background, up to 200,000 files each (bigger ones show “≥”).

## [0.4.29] - 2026-10-21

### Added
- **Bucket access policies** (experimental, Settings → Experimental): see and change who can read an
  S3 bucket without a key. Private, public read for the whole bucket or for some folders, or your
  own policy JSON. **Copy public link** copies a file's plain, non-expiring address.

## [0.4.28] - 2026-10-20

### Fixed
- **WebDAV / NAS:** an address that is a web page (a NAS's management page, an nginx site) no longer
  looks like a connected, empty folder. The connection test says it isn't WebDAV and how to find
  the WebDAV address (Synology, QNAP, reverse proxies).
- Uploads the server refuses (HTTP 405, 403, file too large) fail at once instead of being retried
  four times.

### Changed
- **OneDrive moves 3 files at a time** instead of 6: OneDrive slows down an account that sends many
  requests at once, so fewer files in parallel finish sooner. Throttling is now noted in the
  diagnostic log.

## [0.4.27] - 2026-10-20

### Changed
- **OneDrive is a standard feature** (no longer under Settings → Experimental), and NoExplorer is
  now a Microsoft-verified publisher app, so most work and school accounts can sign in without
  asking IT.
- **Faster OneDrive transfers**: uploads go in 50 MiB pieces instead of 10 MiB (OneDrive takes a
  file's pieces one at a time, so fewer, bigger pieces finish sooner), and files of 32 MB or more
  download over 4 connections at once.

## [0.4.26] - 2026-10-20

### Added
- **OneDrive** (experimental, Settings → Experimental → OneDrive accounts): click **Sign in with
  Microsoft…** and you're connected. Personal, work and school accounts; uploads of any size,
  recycle-bin deletes, view links, copies and moves on OneDrive's side.

### Changed
- **New accounts without hunting for an endpoint**: R2 asks for the account ID; B2, Wasabi and
  DigitalOcean for a region picked from a list; Oracle Cloud for the namespace and region; AWS and
  Google Cloud need nothing. The endpoint is built and shown under the fields. Pasting any of these
  endpoints, in any field, picks the provider and fills the form. **Custom endpoint…** still lets
  you type one.

## [0.4.25] - 2026-10-20

### Added
- **Oracle Cloud** in the account form (Object Storage through its S3 Compatibility API, with a
  Customer Secret Key; the region comes from the endpoint).

### Changed
- **New buckets**, **up a level as you left it** (←, ⌘[, ⌘↑) and the **folder tree** (↑) are
  standard features, no longer in Settings → Experimental.

## [0.4.24] - 2026-10-19

### Added
- **Search** every folder below the current one: type in the filter box and press ↵. Results
  stream in with the folder each one is in; words, `*`/`?` wildcards and `ext:pdf`; Stop, Esc,
  right-click → Show in its folder. On this computer it reads several folders at once (about 5×
  faster than `find`); remotes are searched from their listing.

### Changed
- The account form picks the storage type from a dropdown again (with badges and groups), instead
  of a separate grid.
- Experimental folder tree: a tree icon on the ↑ button, and folders on the current path can be
  collapsed too.

### Fixed
- After installing an update, the window opens again. When NoExplorer had been started at login, it
  came back with only the tray icon.

## [0.4.23] - 2026-10-19

### Changed
- Experimental **Back** now goes **up a level**, and the folder comes back scrolled and selected as
  you left it (also for ↑, ⌘↑ and Backspace while it's on).

### Added
- Experimental **Folder tree**: ↑ in the path bar opens a tree of the folders you've opened, with a
  filter, to jump anywhere in one click.

## [0.4.22] - 2026-10-19

### Changed
- **Settings, redesigned**: a sidebar of sections; accounts with provider badges; adding an account
  starts from a grid of storage types; the account form is grouped (connection, sign-in, options)
  with Test and Save always at hand; switches instead of checkboxes; theme previews.
- **SFTP** and **Google Cloud Storage** are standard providers (confirmed on real servers).
  **Box** moved to Settings → Experimental until it's tried on a real Box account.

### Added
- Experimental **Back** (⌘[, a ← button in the path bar, the mouse's back button): the previous
  folder, scrolled and selected as you left it.

## [0.4.21] - 2026-10-19

### Added
- SFTP (experimental) logs in with a **password** or a **key with a passphrase**, kept in your system
  keychain, and can use a chosen **private key file**. The account form explains which to fill in,
  and a refused login says what to try.
- Experimental **Create buckets** (Settings → Experimental): **New bucket…** in the bucket menu and
  ⌘K for S3-compatible storage including Google Cloud Storage, and **New container…** for Azure.

## [0.4.20] - 2026-10-19

### Changed
- **Azure Blob Storage** is a standard provider (no longer in Settings → Experimental), and only
  needs the storage account name and a key: the endpoint fills itself in.
- macOS: the **delete** key deletes the selection (Move to Trash on this computer, with a
  confirmation on remotes), like ⌘⌫. ⌘↑ goes up a folder.

### Fixed
- Google Cloud Storage: new **Project ID** field, so the bucket list works ("Project number must be
  specified"). The error explains what to enter when it's missing.

### Website
- "Fast where it counts" on the home page: folder sizes vs `du` and `ncdu`, and Nextcloud folder
  listings with and without session reuse (measured numbers).

## [0.4.19] - 2026-10-19

### Added
- Error messages include the server's own explanation when it gives one (Google Cloud Storage puts
  it in a separate field). Failed requests are also written to a log file, without passwords, keys
  or tokens: **Settings → About → Show log file**, to attach to a bug report.

## [0.4.18] - 2026-10-19

### Fixed
- Google Cloud Storage accounts failed with "Invalid argument": requests no longer carry the
  `x-id` query parameter that Google's XML API rejects.

## [0.4.17] - 2026-10-19

### Changed
- **Rename, move and duplicate**, **resumable transfers** (pause, retry, resume after quitting),
  the **grid view** and **favorites** are now standard features, no longer in Settings →
  Experimental. The speed limit moved to **Settings → General**.

### Removed
- Tabs and back/forward history (⌘T, Ctrl+Tab, ⌘[ ⌘]). Favorites stay: the star in the path bar.

### Website
- Livelier home page: icons on the main points and features, a "works with" row, and a
  screenshot preview when the link is shared.

## [0.4.16] - 2026-10-19

### Fixed
- Copying between accounts keeps each file's type (a PDF stays `application/pdf` instead of
  `application/octet-stream`), and S3 copies over 5 GB keep the source's Content-Type.

## [0.4.15] - 2026-10-19

### Changed
- Grid view: a selected tile shows only its light blue background, without the extra bold border.

## [0.4.14] - 2026-10-19

### Fixed
- NoExplorer's cache folder no longer grows past ~70 MB: photos and videos opened in quick look
  aren't kept on disk any more, leftovers are cleaned at launch, and grid thumbnails use at most 48 MB.

## [0.4.13] - 2026-10-18

### Changed
- Grid view: image thumbnails are made once and cached (16 MB in memory, 64 MB on disk), pictures
  stay put while you scroll, and the next screen loads ahead.

### Fixed
- The app could quit suddenly while scrolling the grid view (a preview request cancelled at the
  wrong moment).

## [0.4.12] - 2026-10-18

### Changed
- Grid view: file and folder icons are bigger, so they fill their tiles.

### Removed
- The experimental native window look (Windows 11 Mica, macOS translucency). The window is
  opaque again on every platform.

## [0.4.11] - 2026-10-18

### Fixed
- Settings → Experimental lists one feature per row again (the items ran together on shared lines).

### Removed
- The experimental Vietnamese interface. Turning it on froze the window; the app is English only.

## [0.4.10] - 2026-10-18

### Added
- **Settings → Experimental**: new features ship here, off until you turn them on.
- Experimental **rename, move and duplicate**, on this computer and on remotes: F2 renames, the
  right-click menu has Move to… and Duplicate, dragging onto a folder in the same pane moves
  there, and ⌘Z undoes the last one. Nothing is ever overwritten; remote moves run on the
  server (S3 copies objects over 5 GB in parts).
- Experimental **resumable transfers**: failed files retry on their own (network trouble only),
  running transfers can be paused, an optional speed limit applies to everything, and transfers
  cut short by quitting or a crash can be resumed on the next launch. Resumed downloads continue
  their `.part` files, and big S3 uploads continue from the parts already on the server.
- Experimental **self-signed HTTPS**: an S3, Nextcloud or WebDAV account can trust its server's
  own certificate (a NAS, a home server) after you compare its fingerprint. Only that exact
  certificate is accepted; everything else is still checked normally.
- Experimental **backup pairs**: save "this folder ↔ that remote folder" and back it up in one
  click from the Backups button or ⌘K. It compares the two and uploads what's missing or changed.
- Experimental **thumbnail grid**: a list/grid button in each pane header. Images and videos
  show thumbnails, on this computer and remote; arrow keys move around the grid.
- Experimental **tabs, history and favorites**: back and forward (⌘[ ⌘], or the mouse's side
  buttons), tabs in each pane (⌘T, Ctrl+Tab, ⌘W), and a star in the path bar to save favorite
  folders, listed in the places menu, the account menu and ⌘K.
- Experimental **more storage types**: Google Cloud Storage (S3-compatible API with HMAC keys),
  Azure Blob Storage, and SFTP (through your `ssh` setup: keys, agent and ~/.ssh/config).
- Experimental **native window look** (Windows 11 Mica, macOS translucency) and Vietnamese
  interface (removed again in the next release).

### Website
- The docs moved to a faster docs site with search (Starlight): pages load as you point at a link.
- The home page lists the main features at the bottom, and has better search-engine metadata.

### Accessibility
- File lists are announced as lists with their selection, notifications are read out, and
  keyboard focus is always visible.

## [0.4.9] - 2026-10-17

### Changed
- Deleting on a remote is now a background task: the activity card shows how many items are
  deleted so far (and can stop it), and the rows being deleted stay dimmed until it's done.
- Transfer lanes are two boxes lined up with the two panes, each with the full path, and the
  transfer flowing between them.

### Fixed
- The transfer beam followed whatever rows were selected instead of the files being sent. It now
  starts at the files that were sent (or the list edge on their side when they're scrolled away),
  and hands over to a lane as soon as you leave the folder.

## [0.4.8] - 2026-10-17

### Added
- Transfer lanes: while files are moving and you open other folders (on either side), a strip
  above the panes keeps showing where each transfer goes, one strip per transfer. Click it to go
  back to those folders.

### Changed
- The transfer beam only connects what's on screen. Switch a view to another account mid-transfer
  and it fades out instead of pointing at unrelated files; its ends now glide instead of jumping.
- No more system notifications (and no permission prompt). Progress stays in the window and in
  the menu bar / tray.

## [0.4.7] - 2026-10-17

### Changed
- Switching accounts shows what's happening: the account button changes right away, the list says
  "Connecting to …" instead of showing the previous account's files, and a thin bar under the
  column header appears whenever a folder takes a moment to load.
- If a remote folder can't be listed, the error shows in the list with **Try again** (and **Go to
  top**) instead of a toast, and the view no longer jumps to the top folder on its own.
- Nextcloud is much snappier: NoExplorer reuses the server's session instead of logging in on
  every request (about 8× faster per folder listing on a test server).
- Switching back to an account you've used lists it straight away.

### Fixed
- Switching accounts quickly could show the wrong bucket or an error, when the previous account's
  answer arrived late.

## [0.4.6] - 2026-10-17

### Fixed
- New folder: pressing Enter in the name box cancelled instead of creating the folder. Only
  clicking OK worked.

## [0.4.5] - 2026-10-17

### Fixed
- Uploads and downloads in 0.4.4 showed no progress, never refreshed the pane, and after a few
  transfers stopped working: every transfer's progress report deadlocked a background thread.
- A single remote view could be shorter than the left pane after splitting, resizing and closing
  views.

## [0.4.4] - 2026-10-16

### Added
- **Split remote views.** The right side can show up to 3 accounts stacked top and bottom, each
  with its own account, bucket and folder. Use the split button, ⌘\ or the palette; ⌘W or ✕
  closes a view. Drag the handle between views to resize them; double-click it to even them
  out. The layout is remembered.
- **Copy between accounts.** Drag files from one remote view to another (S3 → Nextcloud, Box →
  S3, …). Within one S3 account the copy happens on the server (files up to 5 GB); otherwise
  each file is relayed through a temp file and deleted after. Progress shows in the activity card.

### Changed
- Tab cycles through the local pane and every remote view. F5 from the local pane uploads to
  the remote view you used last (it has an accent bar when several are open).
- Narrow pane headers hide secondary buttons and columns instead of squashing the chips.

## [0.4.3] - 2026-10-16

### Added
- **Compare folders** (⌘K → Compare, or right-click → Compare with remote…): after a backup, see what's missing on either side and what differs. **Verify** checks contents by checksum without downloading anything (S3 ETags, including multipart uploads; Box SHA-1; Nextcloud checksums). Count gaps are explained (system junk like `.DS_Store` that uploads skip on purpose, symlinks), and one click uploads or downloads the difference.
- **Box (beta)**, with your own Box app: paste its Client ID and secret and sign in through the browser. Browse, preview, upload (big files in sessions, re-uploads become new versions), download, delete (to the Box trash), Copy link. See README → Connect for the 2-minute app setup.
- **Nextcloud and WebDAV accounts.** Pick *Nextcloud* in Settings → Accounts and click **Sign in with Nextcloud…**: you approve in the browser, and NoExplorer gets its own app password (kept in your system keychain). Or use *WebDAV* for any WebDAV server or NAS. Browse, preview (images, PDF, video with seeking), upload (big files in chunks), download, create folders, delete, and Copy link (a public share that expires, on Nextcloud).

### Changed
- Narrow panes keep file names readable: the Modified column hides and account details shorten.
- Menus and prompts name the account ("Upload to Home NAS", "Delete from R2") instead of saying "S3"; the tray lists "Accounts".

## [0.4.2] - 2026-10-16

### Changed
- A **storage bar** at the bottom of the local pane shows the disk like macOS System Settings → Storage: the current folder, other used space and what's available (the same "available" figure macOS shows, purgeable space included). It replaces the bar under each folder size.
- Sizes no longer get a "≥" prefix when some folders inside were skipped; hover for the explanation.

## [0.4.1] - 2026-10-16

### Added
- **Folder sizes as you browse** (this computer). Every folder gets its size and an ncdu-style bar, filled in while a background scan runs, and remembered so going back is instant. Sizes follow changes on disk, and the folder list itself updates live when files are added or removed elsewhere. The scanner is our own: about 1.5× faster than `ncdu -t 8` and 6× faster than `du` in our tests. It stays off other disks and doesn't open private macOS folders (Documents, Desktop, Downloads, Library) until you've opened them yourself, so no surprise permission prompts; those show "—", and Σ scans everything. Turn it off in Settings → General.
- **Move to Trash** for files and folders on this computer (⌘⌫ / Delete, right-click, ⌘K). Uses the real Trash / Recycle Bin, so you can put things back. NoExplorer still never deletes local files permanently.
- **Accounts in the tray / menu bar.** The tray menu lists your S3 accounts; choosing one opens NoExplorer on that account.

### Changed
- Σ on the local pane scans the whole folder and fills every subfolder's size at once.

### Fixed
- The VNAppMob link in Settings → About (and on the website) now opens github.com/vnappmob instead of a domain that doesn't resolve.

## [0.4.0] - 2026-10-16

### Security
- Secret keys are now kept in your system's credential store (macOS Keychain, Windows Credential Manager, Secret Service on Linux) instead of plain text in `config.json`. Existing accounts move over automatically on first launch. If no credential store is available, the old 0600 file is used as before.
- The secret key is never sent to the app's UI. In Settings the field stays empty; leave it empty to keep the saved key, or type a new one.

### Fixed
- Resizing the panes is smooth again in big folders. Lists now render only the rows on screen, so dragging the splitter, scrolling and refreshing stay fast with thousands of files.

## [0.3.2] - 2026-10-16

### Changed
- The computer and cloud watermarks are now a fixed background at the bottom of each pane: file rows scroll over them, so they stay visible in long folders.

## [0.3.1] - 2026-10-16

### Changed
- Removed the floating selection bar. It got in the way and was easy to click by accident; every action is in the right-click menu (and F5, Space, ⌘K). The column header now shows how many items are selected and their size.
- The computer and cloud watermarks now sit below the last row, so they stay visible (scroll to the end) in long folders instead of disappearing.

## [0.3.0] - 2026-10-15

### Changed
- **New look.** Each pane has a two-row header: **account › bucket** dropdowns (or **This computer** with your places) above a separate **path bar**. Click a folder in the path to go there, or click empty space (⌘L) to type a path. Bundled Geist fonts, stroke icons, refreshed light and dark themes.
- Actions for the selection now appear in a **floating bar** at the bottom of the pane (Upload / Download, Quick look, Open, Link, Delete, ⋯).
- Transfers show in a compact **activity card** (click it for the full list), and an **animated beam** links the source to the destination while files move.
- Faint watermarks (a computer, clouds) tell the local and remote panes apart at a glance.
- macOS: the search bar sits in the title bar next to the window buttons.

### Added
- **⌘K command palette**: search commands, accounts, buckets, places and the files in both panes.
- The bucket menu is searchable and shows each bucket's region (AWS).

## [0.2.3] - 2026-10-15

### Fixed
- macOS: the login item could still be listed under the developer's name after 0.2.2, because macOS only decides that when the item is first registered. NoExplorer now re-registers an old entry once on launch (about 12 s after start), so it shows up as **NoExplorer**.

## [0.2.2] - 2026-10-15

### Fixed
- macOS: with "Launch at login" on, System Settings → Login Items showed the background item under the developer's name instead of **NoExplorer**. Existing entries are repaired automatically on the next launch.

## [0.2.1] - 2026-10-15

### Added
- Provider presets in Settings → Accounts (Amazon S3, Cloudflare R2, Backblaze B2, Wasabi, DigitalOcean Spaces, self-hosted) with setup hints.

### Fixed
- **Amazon S3**: `s3.amazonaws.com` with a non-us-east-1 region failed with "AuthorizationHeaderMalformed". The endpoint can now be left empty, the region is read from regional endpoints, and each bucket is used in its own region automatically (buckets in different regions work side by side).
- S3 errors are now short and readable, with a hint (wrong region, wrong secret key, access denied, unreachable server…).
- Long account names/endpoints no longer overflow the account list.
- The path bar showed `/` in the wrong place (e.g. `Users/krisluu/`).

## [0.2.0] - 2026-10-15

### Added
- Multiple S3 accounts: account picker in the S3 pane header, and an account manager in Settings (add, edit, remove, test).
- Σ Size: total size of the current folder (shown in the new path bar) or of the selected folders (shown in the Size column), local and remote.
- Path bar under each pane with the full current location (`/abs/path` or `s3://bucket/prefix`); click to copy.
- Settings → Appearance: theme (System / Light / Dark) and text size (Small / Default / Large / Extra large).
- Drag the divider between the panes to resize them; double-click to reset.
- **Auto-update**: NoExplorer checks for new versions (at startup and every few hours) and installs them in place with one click, so there's no reinstalling. Updates are signed and verified.
- **Runs in the background**: closing the window keeps NoExplorer in the menu bar / system tray, and transfers continue. The tray menu shows live transfer progress (and on macOS the overall % appears in the menu bar).
- Notifications when transfers finish while the app isn't in front.
- Settings → General: keep running in the background, launch at login, notifications, automatic update checks.
- Settings → About: version, credits, license and project links, plus "Check for updates".
- Opening NoExplorer again while it's running in the tray brings the existing window back.

### Changed
- Default text size is slightly larger (13 → 14 px).
- Existing single-connection settings are migrated automatically to the first account.
- The macOS `.dmg` itself is now notarized and stapled (v0.1.0 notarized only the app inside).

## [0.1.0] - 2026-10-15

### Added
- Dual-pane browser: local files (left) and an S3-compatible bucket (right).
- Drag & drop between panes to upload or download; drop on a folder or breadcrumb to target it.
- Drop files and folders from Finder / Explorer onto the S3 pane to upload.
- Fast transfers: 6 files in parallel, multipart upload for files over 16 MB with 4 parts in flight.
- Transfers panel with progress, speed, cancel, and "Show" for downloads.
- Quick look (Space) for images, video, audio, PDF and text, local and remote.
- Open with the default app, copy a 7-day presigned link, new folder, delete (S3).
- Settings with connection test; path-style addressing on by default (MinIO-friendly).
- Keyboard-driven workflow (Tab, arrows, Enter, Space, F5 / ⌘↵, Backspace, ⌘⌫).
- Light and dark mode.
