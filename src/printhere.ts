// ⌘P in the main window: what it prints depends on what's open. (photoprint.ts knows nothing about the
// panes, so windows with one file print with it too.)

import { active } from "./panes";
import { printable, printPictures } from "./photoprint";
import { officeCommand, pv, pvItem, viewer } from "./preview";

/** What Print… would print now: the picture in the viewer, or the pictures selected. */
export const printableHere = () => printable(pv ? [pvItem()].filter((e) => !!e) : active.selectedItems());

/** Print… (⌘P, the menu bar, the viewer's bar): the document or text shown, or the pictures. */
export function printHere() {
  if (officeCommand("print")) return;
  const text = pv && viewer().content.text;
  if (text) text.run("print");
  else void printPictures(pv?.pane ?? active, printableHere());
}
