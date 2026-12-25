// Linux: how to add what's missing to open a file. The web view plays video and sound with the system's
// GStreamer, and HEIC needs the system's libheif: NoExplorer ships no HEVC decoder (ADR-084). The command
// shown is this distribution's own; NoExplorer never runs it.

import { openUrl } from "@tauri-apps/plugin-opener";
import type { Card } from "./frame";
import { invoke } from "./ipc";
import { fail, toast } from "./util";

export const ON_LINUX = /Linux/.test(navigator.userAgent);
const GUIDE = "https://noexplorer.vnappmob.com/docs/linux/";

let about = { family: "", appimage: false };
if (ON_LINUX)
  void invoke<typeof about>("linux_about").then(
    (a) => (about = a),
    () => {},
  );

/** Only commands that need no extra repository; the others are on the guide's page. */
const MEDIA: Record<string, string> = {
  debian: "sudo apt install gstreamer1.0-libav gstreamer1.0-plugins-bad",
  arch: "sudo pacman -S --needed gst-libav gst-plugins-bad",
};
const HEIC: Record<string, string> = { debian: "sudo apt install libheif1 libheif-plugin-libde265" };

type Help = Pick<Card, "title" | "text" | "command"> & { buttons: NonNullable<Card["buttons"]> };

function help(title: string, what: string, command: string | undefined, anchor: string): Help {
  return {
    title,
    text: command
      ? `${what} Run this in a terminal, then quit NoExplorer (from its tray icon too) and open it again.`
      : `${what} The guide has the steps for your distribution.`,
    command,
    buttons: [
      ...(command
        ? [
            {
              id: "copy",
              text: "Copy command",
              icon: "copy",
              primary: true,
              run: () => void navigator.clipboard.writeText(command).then(() => toast("Copied"), fail),
            },
          ]
        : []),
      { id: "guide", text: "How to install", primary: !command, run: () => void openUrl(GUIDE + anchor).catch(fail) },
    ],
  };
}

/** A video or sound the system couldn't play; `codec` as the file names it ("HEVC"). */
export function mediaHelp(kind: "video" | "sound", codec?: string): Help {
  if (about.appimage)
    return help(
      `The AppImage can't play this ${kind}`,
      "It can't use the decoders installed on this computer. The .deb and .rpm packages can, and they keep your accounts and settings.",
      undefined,
      "#which-file",
    );
  return help(
    `This computer can't play this ${kind}`,
    `${codec ? `It's ${codec}. ` : ""}Linux plays it with GStreamer, which may be missing a decoder.`,
    MEDIA[about.family],
    "#video-and-sound",
  );
}

export const heicHelp = () =>
  help(
    "This computer has no HEIC decoder",
    "HEIC pictures are opened with the system's libheif.",
    HEIC[about.family],
    "#heic-pictures",
  );
