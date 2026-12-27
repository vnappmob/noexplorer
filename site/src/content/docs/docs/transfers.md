---
title: "Upload, download and copy between clouds"
description: "Drag files between your computer and S3, Nextcloud, OneDrive or SFTP, copy from one cloud to another, and pause or resume big transfers."
sidebar:
  label: "Moving files"
  order: 3
---

## Upload and download

- Drag from the left pane to the right one to **upload**, and the other way to **download**.
- Drop on a folder row or a part of the path bar to put the files there. Hold the files over **…** on a long path for a moment and its folders open: drop on one of them. Anywhere else, they go to the folder you're in.
- Or select files and press <kbd>F5</kbd> (or <kbd>⌘ ↵</kbd>, <kbd>Ctrl ↵</kbd> on Windows and Linux).
- You can also drop files from Finder or Explorer straight onto the right pane. The left pane opens
  the folder they came from, with them selected, and the upload starts.
- Dropping files from Finder or Explorer on the left pane puts them into the folder it shows (or the
  folder you drop on) the way your system does: on the same disk they **move**, from another disk
  they're **copied**.

## Copy, cut and paste

<kbd>⌘ C</kbd>, <kbd>⌘ X</kbd> and <kbd>⌘ V</kbd> work on files as they do in Finder and File Explorer
(<kbd>Ctrl</kbd> on Windows and Linux), also from the **Edit** menu and the right-click menu. Cut files
are dimmed until you paste them; <kbd>Esc</kbd> cancels a cut. <kbd>⌥ ⌘ V</kbd> (**Move here**) pastes
what you copied as a move, the way Finder does it. Pasting into another place on this computer copies
in the background with progress in the ring; pasting from one side to the other uploads or downloads
(the originals stay where they were). On macOS and Windows, files on this computer go through the
system's clipboard: copy in Finder or File Explorer and paste in NoExplorer, or the other way round.

## Dragging inside a side

Drag onto a folder in the same pane, a split view or this computer's other tab:

- On the same disk the files **move**; to another disk they're **copied**. The label under the pointer
  says which ("Move 3 items", "Copy 3 items").
- Hold <kbd>⌥</kbd> (<kbd>Ctrl</kbd> on Windows) to copy, <kbd>⇧</kbd> to move, whatever the disk.
  <kbd>⌥</kbd> in the files' own folder duplicates them.
- Hold the files over a folder for a moment and it opens, so you can drop deeper.

## When a name is taken

When a file with the same name is already there, NoExplorer always asks, showing both files with
their size and date (the newer one is marked):

- **Skip** leaves that file where it was.
- **Replace** puts the new one in its place. On this computer the old one goes to the Trash first; on a
  remote it's gone for good, and the dialog says so.
- **Keep both** (the default) names the new one `name (2).ext`.

For a folder, **Merge** puts what's inside together with the folder that's there. Tick **All** to give
the same answer for every name that's taken.

## Moving to another disk

Moving to another disk copies first, checks every file arrived whole, then moves the originals to the
Trash, so a cable pulled half way loses nothing. **Settings → Transfers → Move to another drive** can keep
the originals instead.

Folders keep their structure. Six files move at a time, and big files go up in parallel parts.

## Progress

While anything moves, a ring above the line between the two panes shows the overall progress: one transfer as a percentage, several as "3 · 42%". It turns red with "1 failed" when a transfer fails and shows ✓ for a few seconds when everything is done. Hover over it, or click to keep it open, for the list: each transfer with its speed, what's left, ✕ to cancel, and where it goes from and to. Click either end to open that folder in its pane. While the list is open the panes fade behind it; click outside it or press Esc to close it. When a transfer finishes, the pane showing that folder refreshes on its own. Deleting on a remote works the same way: the ring counts the items deleted so far, and the rows stay dimmed until it's done.

Close the window and NoExplorer keeps going from the menu bar (macOS) or system tray (Windows, Linux). Its menu shows each transfer, your accounts (choose one to open it) and, with Sync folders on, each pair with its state. Quit from the tray menu. You can turn this off in **Settings → General**.

## Pause, resume and speed limit

Each running transfer has a pause button in the transfer list (and **Pause all** at its top). Failed files retry on their own when the network drops. If NoExplorer is closed (or crashes) in the middle of a transfer, the transfer list opens with **Resume** the next time you open it: files already transferred are skipped, unfinished downloads continue where they stopped, and big S3 uploads continue from the parts already on the server. To cap the bandwidth, set a speed limit in **Settings → Transfers**.

## Rename, move and duplicate

<kbd>F2</kbd> (or a click on the name of the selected file) renames it in the list: the name without its
extension is selected, <kbd>↵</kbd> keeps it, <kbd>Esc</kbd> cancels and <kbd>Tab</kbd> goes on to the next
file. Names can't contain `/ \ : * ? " < > |`, and changing the extension asks first. **New folder**
starts as "New folder", ready to be renamed. The right-click menu has **Move to…** and **Duplicate**, and dragging onto a folder in the same pane moves there. On a remote, **Move to…** shows the bucket's folders as a tree: folders you've opened before appear at once, and opening or picking one that hasn't been listed yet loads its subfolders right away (←/→ close and open, ↵ moves, **New folder** creates one in the picked folder; you can also type a path). <kbd>⌘ Z</kbd> undoes the last one, up to 10 steps, Move to Trash included (the files come back from the
Trash); <kbd>⇧ ⌘ Z</kbd> redoes. The message after each one has an **Undo** button too. It works on this
computer and on remotes.

## Get info and Open with

<kbd>⌘ I</kbd> (<kbd>Alt ↵</kbd> on Windows and Linux) shows where a file is, its size (a folder is counted),
when it was created, changed and last opened, and its permissions. A photo adds what the camera wrote:
its size in pixels, when it was taken, the camera and lens, aperture, shutter speed and ISO, and where it
was taken (as coordinates you can copy; nothing is looked up online). A video adds its length, resolution
and frame rate, codec, bit rate and audio. With several files selected it adds them up.

**Open with** in the right-click menu opens a file once with another app: macOS lists the apps, Windows has
**Choose another app…**, and Linux offers the default app. A remote file is downloaded first.

To choose what a double-click does for one file type, pick **Always open .md files with** at the end of that
menu, or **Opens with** in Get info: NoExplorer, the default app or, on macOS, any app that opens that type. It
applies to every file of the type, here and on remotes, and only inside NoExplorer: Finder and File Explorer keep
their own setting. Settings → Opening files lists these choices, with × to forget one.

## Your local files are safe

- Downloads never overwrite: if a file exists, the new one becomes `name (1).ext`.
- An unfinished download never looks finished: it's written to a temporary file first.
- Removing a local file moves it to the Trash or Recycle Bin, where you can put it back. A drive with
  no Recycle Bin (a USB stick or a network drive on Windows) refuses, and says why, instead of deleting.
- The Delete key asks before it moves anything to the Trash (Cancel is the default). While you're typing a
  name to jump to it, Backspace only takes back a letter.
- **Delete Immediately** (<kbd>⌥ ⌘ ⌫</kbd> on macOS, <kbd>Shift Delete</kbd> on Windows and Linux, or hold
  <kbd>⌥</kbd> / <kbd>Shift</kbd> in the right-click menu) removes files and folders for good, without the Trash.
  It always asks first and can't be undone. It never follows a link into another folder, and refuses system
  folders, your home folder and folders that hold a sync pair.

## Several accounts at once

Click the split button at the top of the right pane (or press <kbd>⌘ \\</kbd>) to add a second view below it, with its own account and folder. You can have up to three. Drag the line between them to resize, or press <kbd>⌘ W</kbd> to close the one you're in.

Drag files from one view to another to **copy between accounts**, for example from S3 to Nextcloud. Inside one S3 account the server copies the files itself (up to 5 GB each). Otherwise each file passes through a temporary file on your computer, which is deleted afterwards.

From the left pane, <kbd>F5</kbd> sends files to the view you used last. It has a colored bar when several are open.

## Drag out to other apps

On macOS and Linux you can drag files out of NoExplorer onto a browser's upload box, a mail or your file manager: drag the
rows past the edge of the window and keep going. Remote files and folders are downloaded first (up
to 200 MB in one drag, counting everything inside folders), then the drag starts; keep the mouse
button down until it does. For more than that, download them, then drag them from the left pane.

:::note
On Linux with Wayland, an app can't tell when another window covers it. If the other app's window lies over
NoExplorer, drag past NoExplorer's edge first, then back onto that window.

On Windows, dragging out of NoExplorer isn't available yet. Drop files on the left pane instead.
:::
