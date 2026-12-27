---
title: "Folder sizes, search, preview, zip and compare"
description: "How NoExplorer's tools work: folder sizes, search, previews, photo and text editing, PDF, EPUB books, zip, share links, comparing folders by checksum, speed test."
sidebar:
  label: "Tools and preview"
  order: 4
---

## Compare folders

After a backup, check that everything arrived. Right-click empty space in a folder and choose **Compare**, or press <kbd>⌘ K</kbd> and type “compare”.

- Lists files missing on either side, and files whose size differs.
- **Verify contents** checks each file against the checksum the server already has, without downloading it.
- Explains odd counts: system files like `.DS_Store` and `Thumbs.db` are skipped on purpose, and shortcuts (symlinks) aren't followed.
- One click uploads or downloads whatever is missing.

## Folder sizes

On your computer, folders show their size as you browse, scanned in the background and kept up to date. The bar at the bottom of the left pane shows the folder against your whole disk. Sizes from earlier scans are remembered, even after you quit: a folder shows them at once, dimmed (and the total with **≈**), until the new scan confirms them.

Online-only cloud folders (iCloud Drive, OneDrive, Google Drive, Dropbox, Box, and Nextcloud with virtual files) show a **cloud icon** instead of a folder, are listed in their own **Cloud** group in the **This computer** menu, and aren't counted. Inside them, files and folders that are online only (not downloaded yet) keep their icon with a small cloud: opening one downloads it. Such folders aren't counted either: their files are placeholders that download when opened, and scanning can fetch them or ask for permission. Open one and click **Σ Size** in the column header to count it anyway. A sync folder that keeps real copies on your disk (Nextcloud or Synology without virtual files) is an ordinary folder and is counted. If a folder won't open, NoExplorer says why: usually macOS privacy settings (System Settings → Privacy & Security → Files & Folders) or a cloud folder whose access was turned off.

The folder's item count and total size sit beside **Name** in the column header; a total that is fully counted is in blue. For remote folders, select them and click that text, or **Σ Size** at its end with nothing selected for the current folder. Counting a remote folder lists every file in it, so it only happens when you ask. What you counted is remembered on this computer and shown dimmed next time, with its age when you hover. Turn on **Settings → Browsing → Count remote folder sizes automatically** to have the folders you open on S3 and Azure counted in the background, up to 200,000 files each (bigger folders show **≥** and a lower bound). It's off by default: each 1,000 files is one listing request, and AWS S3, Azure, Google Cloud, Oracle, and R2 or B2 past their free requests charge for those. While it's on, the setting names which of your accounts that applies to.

## Zip and unzip

Right-click files or folders → **Compress to .zip** (for **.tar.gz**: <kbd>⌘ K</kbd> → **Compress selection to .tar.gz**). Right-click an archive → **Extract here** (`.zip`, `.7z`, `.rar`, `.tar`, and `.tar` compressed as `.gz`, `.xz`, `.bz2` or `.zst`). A single compressed file, like `access.log.gz`, gives back the file inside. Both work on this computer and on remotes (remote archives go through a temporary folder on this computer). Nothing is overwritten: a name that's taken gets ` (1)`, ` (2)`, …. An archive with one top folder extracts as that folder; anything else goes into a folder named after the archive.

**Password-protected** `.zip`, `.7z` and `.rar` files ask for their password when it's needed; NoExplorer doesn't save it. It doesn't make protected archives.

**Files that are archives inside** (`.jar`, `.apk`, `.ipa`, and comic books: `.cbz`, `.cbr`, `.cb7`): press Space to see what's in them. A double-click opens them in their own app.

**RAR files** can be opened and extracted, not made. A RAR split into parts (`.part1.rar`, `.part2.rar`… or `.rar`, `.r00`…) needs all of them in the same folder: right-click any `.rar` part → **Extract here**.

## Speed test

Compare how fast your storage services really are, the way NoExplorer moves files. Open it with the **gauge button** in the top bar (next to Sync folders), <kbd>⌘ K</kbd> → **Speed test…**, or right-click empty space in a remote view → **Speed test from here…** (which fills in that folder as **To** and this computer as **From**). Click **From** or **To** to pick this computer or an account, and the place under it to pick the bucket and folder to test in. Between them, → measures one way and ⇄ both ways. Pick **Quick**, **Standard** or **Thorough** and press **Start**. A gauge shows the speed as it goes, with each step below it:

- **One large file** shows throughput (multipart and chunked uploads, as in real transfers).
- **Many small files** shows the cost of each file (files per second): what a folder of photos or documents feels like.
- **Response time** is how long one listing takes on each remote.

Between two remotes the data goes the way a copy between them goes: on the server within one account when the provider can, otherwise through this computer. Test data is random, goes in a temporary `.noexplorer-speedtest-…` folder in the place you picked, and is deleted afterwards (also when you cancel); the deletion is checked, and test folders an interrupted run left behind are removed before the next run there. The results show as one card per direction, with ★ when a route beats its earlier runs. **History** keeps your runs on this computer, one row each: the speed there and back, the response time, ★ for the fastest, and ✓ or ▲ for the cleanup. Filter it by route, and click a row for every number, what was cleaned up, **Remove** and **Run again**. The setup you used last is remembered.

## Grid and gallery views

The **List · Grid · Gallery** switch in each pane's line (⌥⌘1, ⌥⌘2, ⌥⌘3) changes how a folder looks, on this computer and remote; each side remembers its own.

- **Grid** shows square tiles with thumbnails of images and videos, and the covers of books. Right-click the switch for the **tile size**: Small, Medium, Large or Extra large (⌘+ and ⌘−, or pinch on a trackpad, do the same). The tiles stay square and as many columns fit as the pane allows. Arrow keys move around the grid. Name, Size and Modified above the tiles sort them, as in the list.
- **Gallery** shows only the folder's pictures and videos (other files are counted as "+N in List"). It shows the chosen one big, with its kind, size, date and a picture's dimensions beside it, over a strip of the folder's thumbnails in one row that scrolls sideways (with a mouse wheel too; the name shows when you rest the pointer on one). ← → go to the previous or next file, Space opens the full preview and double-clicking the picture does too. Click ▶ on a video to play it right there; until then it shows a sharp still from the video (macOS). Double-click it while it plays to carry on in the full preview from the same moment. Drag the edge between the picture and its details to make the details wider, and the edge above the strip to make its thumbnails bigger; double-click an edge to reset it. Each side remembers its own.
  - **Moving between folders:** a folder that has folders inside gets a folder tile at the start of the strip. With just one inside, the tile shows its name and a click (or ⌥↓) opens it. With more, it shows a stack of folders: rest the pointer on it or click it, and its folders pop up above it as a grid of cards with how many pictures each has. ⌥↓ opens that list, ⌥↑ goes up a level, ⌥← ⌥→ go to the folders beside this one. With the side expanded, the folder tree works too.
  - **A folder with no pictures** shows its folders in the strip instead, each as a folder icon with its name, at the same height; one click (or ↵) opens one. The big picture area then only says there are no pictures: folders aren't previewed and nothing slides.
  - **Details:** hidden when both sides are shown (a line on the picture gives its name, size and dimensions while the pointer is over it), shown on an expanded side. Click that line to show them and the × at the top of the details to hide them, or use I or **Show details** in the view menu; each side and layout remembers its choice.

← → and clicks on the strip slide the pictures across. You can also press and drag the big picture with the mouse: let go past a third of the way, or throw it, and it slides on to the next one, otherwise back. With swipe gestures on (the default; Settings → Browsing → Gestures), it follows two fingers on the trackpad the same way; nothing happens while your fingers rest, it's decided when the swipe ends (a flick carries it). At the first or last picture it pulls like a rubber band. Over the strip a swipe only scrolls the strip, and in the gallery a swipe never changes folders. With reduced motion on, pictures change without sliding.

Image thumbnails are made once and kept in your system's cache folder (a big picture or a camera RAW file on a remote uses the small preview the camera stored inside it, so only the start of the file is read), so scrolling back and reopening a folder is instant. The tiles on screen load first, nearest the middle first; tiles you've scrolled past are skipped. **Settings → Browsing → Thumbnails** sets how much room they get (128 MB to 4 GB; 512 MB by default, about 20,000 pictures); when it's full, the ones you haven't looked at for the longest go first, and **Clear** empties it. Photos and videos you open in the preview aren't kept on disk. On macOS a video's thumbnail is a still frame about one second in, made once and kept like a picture. OneDrive and Nextcloud send their own thumbnails, so the originals aren't downloaded. Resting the pointer on a folder fetches its first screen of thumbnails, and while nothing else is loading NoExplorer prepares the rest of the folder you're in (on this computer, and on servers that don't charge per request). Other remote images over 25 MB keep their icon.

## File icons

Files have an icon for their kind, in color: documents blue, spreadsheets green, slides orange, PDFs red, code and data violet, pictures and design files teal, music and video pink, archives and books amber. Everything else is gray. **Settings → Appearance → File icons** has **One color** if you prefer them plain.

## Favorites

Click the star in the path bar to save the folder you're in. Favorites show up in the places menu (this computer), the account menu (remote) and <kbd>⌘ K</kbd>. Click the star again to remove it.

## Moving around

- **←** (or <kbd>⌘ [</kbd>, <kbd>⌘ ↑</kbd>, <kbd>Backspace</kbd>, your mouse's back button) goes up one level, and the folder comes back scrolled and with the same files selected as when you left it.
- **↑ (the tree icon)** opens a folder tree: the path you're on, the folders next to it, and a ▸ on every folder that may have subfolders. Click a name to go there; click its ▸ to unfold it in place (a folder you haven't opened yet is listed right then). Type in the box at the top to find any folder you've opened. The tree remembers the folders you've opened and unfolded, so after you quit and reopen NoExplorer it looks as you left it. <kbd>⌘ K</kbd> → **Folder tree…** opens it too.
- **In a folder tree** (this one, or the one beside an expanded side): <kbd>↑</kbd> <kbd>↓</kbd> move, <kbd>→</kbd> unfolds a folder or goes into it, <kbd>←</kbd> folds it or goes to its parent, <kbd>Home</kbd> / <kbd>End</kbd> jump to the top or bottom, <kbd>↵</kbd> or <kbd>Space</kbd> opens the folder, and typing a name jumps to it. Drop files on a folder in the side tree to copy or move them there; hold them over a folded one for a moment to unfold it. Right-click a folder in a tree (or press <kbd>⇧ F10</kbd>) for what you can do with it without opening it first: open it here, in a new tab or a new window, show it in Finder / Explorer, copy its path, upload or download it, or move it to the Trash (delete it, on a remote). The folder you're in and the ones above it can't be deleted from the tree. The thin indent guides show while you point at a tree; **Settings → Appearance → Folder tree** shows them always or turns them off.
- **Long paths fold.** When a path doesn't fit, the folders in the middle fold into **…**: click it to jump to one of them. The first and the current folder always stay. An online-only cloud folder shows a cloud on the path.
- **Copy the folder's path** with <kbd>⌥ ⌘ C</kbd>, right-click empty space → **Copy folder path**, or <kbd>⌘ K</kbd>.
- **Select with a box**: drag from empty space (beside a name, over the size and date, below the files) to select every file the box touches. <kbd>⌘</kbd> toggles, <kbd>Shift</kbd> adds. Dragging a name or an icon still moves files.

## New buckets

The bucket menu (and <kbd>⌘ K</kbd>) has **New bucket…** for S3-compatible storage (AWS, R2, B2, Wasabi, Google Cloud, Oracle Cloud, your own server…) and **New container…** for Azure. Names are 3 to 63 lowercase letters, digits and hyphens (S3 also allows dots). It works when your key is allowed to create buckets; otherwise the server's answer is shown. On AWS the bucket goes in the account's region; on Google Cloud Storage, in the account's project.

## Preview

Press <kbd>Space</kbd> to look at a file on either side without downloading it first. <kbd>Space</kbd> or <kbd>Esc</kbd> goes back to the files, and so does the window's own close button.

- **On top**: ‹ 3 of 12 › for the previous and next file, the name (click it to rename), the tools for that kind of file, Print, a window of its own, **Info**, and **⋯** (or right-click) for everything else. **Edit** is in the corner when a file can be edited.
- **Below**: facts about the file, how it's fitted, and zoom. <kbd>F</kbd> hides both bars, also next time; point at the top edge to see them.
- A big video on a server (64 MB and up) is read ahead, up to 112 MB, and starts as soon as it can play through. If your connection is slower than the video, NoExplorer tells you both speeds: **Play now** plays it with stops, **Download** copies it to this computer, or wait and it starts by itself. SFTP and iPhone videos play as they arrive.
- <kbd>←</kbd> <kbd>→</kbd>, or a two-finger swipe over a picture or video (on by default, Settings → Browsing → Gestures), go to the previous or next file.

| Kind | What you get |
|---|---|
| Pictures | JPEG, PNG, GIF, WebP, SVG, AVIF and TIFF, and [HEIC](#heic-pictures). A camera RAW file shows the preview the camera stored in it |
| Video, audio | A player with 10-second steps, volume and speed. A format your system can't play offers **Open with…**; on Linux, [adding a decoder](/docs/linux/#video-and-sound) is usually enough |
| Text and code | Line numbers, wrapping, find, zoom, print, colors for common languages. Long files load a part at a time. [Edit](#edit-text-and-markdown) |
| Markdown | As a page, or its source. [Edit](#edit-text-and-markdown) |
| HTML | As a page, or its source. [Scripts and the web](#html-pages) are off until you turn them on |
| Archives | The files inside, and **Extract here** with its progress; when it's done, NoExplorer asks whether to go to the new folder |
| PDF, Office | Below, and [Office files](/docs/office/) |

On Windows and Linux, <kbd>Alt</kbd> or <kbd>F10</kbd> shows the menus while a file is open.

### HTML pages

An `.html` file opens as a page. **Page** and **Source** at the bottom switch between the page and its code; the last one you used is kept. While you edit it, both are side by side.

- **Scripts are off.** On macOS, **Run scripts…** turns them on after a warning, until you close the file. The page still can't reach your files, your accounts or the web. On Windows and Linux scripts don't run yet.
- **Nothing is loaded from the web** until you choose **Load them**: the site would learn that you opened the page. With scripts on as well, the page could send away what it shows and what you type in it, so NoExplorer asks again.
- **Files beside it** (pictures, styles, fonts) are shown at once on your computer. For a page on a remote, **Load them** downloads them.
- A link to the web asks before it opens in your browser. Pages over 5 MB show their source only.

### Edit text and Markdown

Press **Edit** (or <kbd>E</kbd>) on an open text file, on this computer or on a server.

- **Undo, find and replace**, line numbers and wrapping are in the top bar.
- **Markdown** shows its source and its page side by side, scrolling together, or only one of them. The row of buttons adds headings, bold, italic, lists, links, quotes, code and tables.
- **Save** (<kbd>⌘</kbd> <kbd>S</kbd>): the first time, NoExplorer asks where the old file goes. It's always kept. <kbd>⇧</kbd> <kbd>⌘</kbd> <kbd>S</kbd> saves a copy. If another app changed the file meanwhile, NoExplorer asks before replacing it.
- **The encoding and line endings stay** as they were. If you type a letter the file's encoding doesn't have, NoExplorer asks whether to save as UTF-8.
- **Nothing is saved on its own.** Closing asks about unsaved changes, and changes left by a crash are offered at the next launch.

Files over 5 MB, files on an iPhone or iPad, and files that couldn't be written back exactly as they were are read only.

### HEIC pictures

HEIC, the format of iPhone photos, is opened with your system's own decoder.

- **macOS**: nothing to install.
- **Windows**: needs [HEIF Image Extensions](https://apps.microsoft.com/detail/9PMMSR1CGPWG) and [HEVC Video Extensions](https://apps.microsoft.com/detail/9NMZLZ57R3T7) from the Microsoft Store. Many computers have them already. The second one may cost a small fee, set by Microsoft. Then press **Try again**.
- **Linux**: needs `libheif` with its HEVC decoder: [how to install it](/docs/linux/#heic-pictures).

HEVC, the compression inside HEIC, is patented, so NoExplorer doesn't include a decoder of its own.

### PDFs

A PDF opens with its pages on the left (and its outline, when it has one), **Fit width**, **Whole page**, **Two pages** and a zoom slider below. <kbd>⌘</kbd><kbd>F</kbd> finds text and counts the matches; select text to copy it; <kbd>⌘</kbd><kbd>P</kbd> prints. **Open in new window** keeps it beside your folders. A PDF with a password asks for it each time: NoExplorer doesn't save it. Links ask before they open your browser, and scripts in a PDF never run.

### Books (EPUB)

Double-click an `.epub`, or press **Space** on it, to read it here, from this computer or a remote. NoExplorer never changes the file.

- **Contents** opens the chapter list at the side. In a narrow window it lies over the text and closes when you pick a chapter.
- **Aa** has the font (the book's own, serif or sans), line spacing, page color (like the app, white, sepia or dark) and **Layout**: scroll, or turn pages, two side by side when the window is wide. Pages turn like paper: swipe sideways with two fingers and the page follows them, or use the arrow keys (with reduced motion on, they change at once). The slider below sets the text size. These choices are for all books; the layout is also in **Settings → Opening files → Read books by**.
- **Find** (<kbd>⌘ F</kbd>) looks through the whole book and lists what it finds by chapter.
- **It remembers where you stopped**, on this computer, for the last 500 books. **Go to the start** shows when you come back to one.
- A footnote or a link inside the book jumps there, and **Back** at the bottom left returns. A web link shows its address and asks before your browser opens.
- **ⓘ** shows the cover, author, publisher and language.
- Books made of fixed pages (picture books, some textbooks) show whole pages, and the slider zooms them.

A book locked by the store that sold it (DRM) opens only in an app that has your account there; NoExplorer says so. Kindle files (`.mobi`, `.azw3`) aren't supported, and books can't be printed or marked yet.

### Print pictures

Select one or more pictures and press <kbd>⌘</kbd><kbd>P</kbd> (or right-click → **Print…**). Choose 1, 2, 4 or 9 on a page, the whole picture, filling the space, or its actual size, portrait or landscape, with or without file names.

### Edit pictures

Press <kbd>E</kbd> or **Edit** in the preview, or right-click a picture → **Edit**.

- **Crop**: drag the box or pick a shape, turn (<kbd>⌘</kbd><kbd>L</kbd>, <kbd>⌘</kbd><kbd>R</kbd>), flip, straighten, and choose the size it's saved at.
- **Adjust**: six looks, light and color sliders, **Auto**, and **Compare** for before and after. Double-click a slider's name to put it back.
- <kbd>⌘</kbd><kbd>Z</kbd> undoes, <kbd>⇧</kbd><kbd>⌘</kbd><kbd>Z</kbd> does it again.

**Save…** makes a new picture beside the original, as JPEG or PNG (HEIC and TIFF pictures too). You can replace a JPEG or PNG instead; NoExplorer then asks where the old one goes: kept for 30 days (⋯ → **Old versions…** in the preview), or the Trash. Date and camera are kept when ticked, and the location only if you tick it. Animated pictures can't be edited.

### Make videos smaller

On macOS. Open a video and press **Edit** (<kbd>E</kbd>), or right-click one or several and choose **Reduce size…**. Each choice shows about how big the copy will be:

- **Full HD, HD…** a smaller picture. Only sizes below the video's own are offered.
- **Keep the picture size** packs the same picture tighter.
- **Fit in … MB** (one video) picks the biggest picture that still looks right in that many megabytes, for an email or a chat with a limit.

**Plays anywhere** makes an H.264 MP4 every phone, computer and website can play. **Smaller file** uses HEVC, which older computers and some websites can't play; it also keeps the colors of an HDR video, which become ordinary ones otherwise.

It saves a copy beside the original, `trip 1080p.mp4`, and never changes the original. The date, camera and sound are kept; the place it was filmed only when you tick it. The work goes on in the background, one video at a time, with its progress in the transfer ring. A video on a server is downloaded, made smaller and uploaded beside the original.

## Share links

Right-click a remote file and choose **Share link…**, then how long it lasts: from 1 hour to 7 days, or 30 days on some services. Anyone with the link can download the file until then.

## Search

Click the magnifier (or press <kbd>⌘ F</kbd>) and type: the folder filters as you type. Press <kbd>↵</kbd> to **search this folder and every folder below it** instead, on this computer or on a remote.

- Results arrive as they're found, each with the folder it's in. On this computer, several folders are read at once: about 5× faster than `find` on a large system folder.
- All words must be in the name, in any case: `report 2026`. Use `*` and `?` as wildcards (`*.pdf`, `IMG_????.jpg`), or `ext:pdf`.
- Double-click a folder to open it, a file to open or preview it. Right-click → **Show in its folder**. Drag results to the other pane to copy them.
- **Stop** ends a long search; <kbd>Esc</kbd> or ✕ goes back to the folder.
- On this computer, other disks and private folders you haven't opened in NoExplorer (Desktop, Documents, Downloads…) are skipped, so a search never triggers a macOS permission prompt. Hidden files are included only when they're shown. A search stops at the first 10,000 matches.
- On a remote, NoExplorer lists everything below the folder first, so a very large bucket takes a moment.

## Find anything

<kbd>⌘ K</kbd> opens one search box for commands, accounts, buckets, places and files in the current folders. <kbd>⌘ L</kbd> lets you type a path.
