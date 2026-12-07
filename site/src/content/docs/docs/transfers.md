---
title: Moving files
description: Upload, download, copy between accounts, and follow progress.
sidebar:
  order: 3
---

## Upload and download

- Drag from the left pane to the right one to **upload**, and the other way to **download**.
- Drop on a folder row or a part of the path bar to put the files there. Hold the files over **…** on a long path for a moment and its folders open: drop on one of them. Anywhere else, they go to the folder you're in.
- Or select files and press <kbd>F5</kbd> (or <kbd>⌘ ↵</kbd>, <kbd>Ctrl ↵</kbd> on Windows and Linux).
- You can also drop files from Finder or Explorer straight onto the right pane. The left pane opens
  the folder they came from, with them selected, and the upload starts.
- Dropping files from Finder or Explorer on the left pane **moves** them into the folder it shows
  (or the folder you drop on). Nothing is replaced: a name that's already taken is skipped with a
  message. Moves stay on the same disk, and ⌘Z puts them back.

Folders keep their structure. Six files move at a time, and big files go up in parallel parts.

## Progress

While anything moves, a ring above the line between the two panes shows the overall progress: one transfer as a percentage, several as "3 · 42%". It turns red with "1 failed" when a transfer fails and shows ✓ for a few seconds when everything is done. Hover over it, or click to keep it open, for the list: each transfer with its speed, what's left, ✕ to cancel, and where it goes from and to. Click either end to open that folder in its pane. While the list is open the panes fade behind it; click outside it or press Esc to close it. When a transfer finishes, the pane showing that folder refreshes on its own. Deleting on a remote works the same way: the ring counts the items deleted so far, and the rows stay dimmed until it's done.

Close the window and NoExplorer keeps going from the menu bar (macOS) or system tray (Windows, Linux). Its menu shows each transfer, your accounts (choose one to open it) and, with Sync folders on, each pair with its state. Quit from the tray menu. You can turn this off in **Settings → General**.

## Pause, resume and speed limit

Each running transfer has a pause button in the transfer list (and **Pause all** at its top). Failed files retry on their own when the network drops. If NoExplorer is closed (or crashes) in the middle of a transfer, the transfer list opens with **Resume** the next time you open it: files already transferred are skipped, unfinished downloads continue where they stopped, and big S3 uploads continue from the parts already on the server. To cap the bandwidth, set a speed limit in **Settings → General**.

## Rename, move and duplicate

<kbd>F2</kbd> renames the selected file or folder. The right-click menu has **Move to…** and **Duplicate**, and dragging onto a folder in the same pane moves there. On a remote, **Move to…** shows the bucket's folders as a tree: folders you've opened before appear at once, and opening or picking one that hasn't been listed yet loads its subfolders right away (←/→ close and open, ↵ moves, **New folder** creates one in the picked folder; you can also type a path). <kbd>⌘ Z</kbd> undoes the last one. It works on this computer and on remotes, and never replaces a file that's already there.

## Your local files are safe

- Downloads never overwrite: if a file exists, the new one becomes `name (1).ext`.
- An unfinished download never looks finished: it's written to a temporary file first.
- Removing a local file moves it to the Trash or Recycle Bin, where you can put it back.

## Several accounts at once

Click the split button at the top of the right pane (or press <kbd>⌘ \\</kbd>) to add a second view below it, with its own account and folder. You can have up to three. Drag the line between them to resize, or press <kbd>⌘ W</kbd> to close the one you're in.

Drag files from one view to another to **copy between accounts**, for example from S3 to Nextcloud. Inside one S3 account the server copies the files itself (up to 5 GB each). Otherwise each file passes through a temporary file on your computer, which is deleted afterwards.

From the left pane, <kbd>F5</kbd> sends files to the view you used last. It has a colored bar when several are open.

## Drag out to other apps

On macOS you can drag files out of NoExplorer onto a browser's upload box, Finder or Mail: drag the
rows past the edge of the window and keep going. Remote files and folders are downloaded first (up
to 200 MB in one drag, counting everything inside folders), then the drag starts; keep the mouse
button down until it does. For more than that, download them, then drag them from the left pane.

:::note
On Windows and Linux, dragging out of NoExplorer isn't available yet. Drop files on the left pane
instead.
:::
