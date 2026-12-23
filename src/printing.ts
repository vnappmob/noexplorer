// Printing (design O9, O18, O19): pages are pictures or tables put in one box that only shows on
// paper (styles.css `#ox-print`), then the system's own dialog. Office documents, PDFs (officeui.ts)
// and pictures (photoprint.ts) all go through here.

import { invoke } from "./ipc";
import { toast } from "./util";

/** The empty box the next print's pages go into. */
export function printBox() {
  let box = document.getElementById("ox-print");
  if (!box) {
    box = document.createElement("div");
    box.id = "ox-print";
    document.body.append(box);
  }
  for (const img of box.querySelectorAll("img")) URL.revokeObjectURL(img.src);
  box.replaceChildren();
  return box;
}

export function clearPrint() {
  const box = document.getElementById("ox-print");
  if (!box) return;
  for (const img of box.querySelectorAll("img")) URL.revokeObjectURL(img.src);
  box.remove();
  document.getElementById("ox-print-page")?.remove();
}

/** The paper: `size` and `margin` of the @page rule. */
export function pageRule(css: string) {
  let s = document.getElementById("ox-print-page");
  if (!s) {
    s = document.createElement("style");
    s.id = "ox-print-page";
    document.head.append(s);
  }
  s.textContent = `@page { ${css} }`;
}

/** The system's print dialog for this window (windows.rs `print_window`: the webview's own). */
export const printNow = () => invoke("print_window").catch((e) => toast(String(e), true));
