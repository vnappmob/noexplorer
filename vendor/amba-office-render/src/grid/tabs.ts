/**
 * `SheetTabs`: an optional tab strip for a workbook's visible sheets (`sheets()` names), built
 * from buttons with `textContent` in a `role="tablist"` element. Click or arrow keys (Home,
 * End too) pick a sheet and call `onChange`; the host then calls `GridViewer.reset` with the
 * sheet's layout. Hosts may use their own tabs instead. Style hooks: the classes
 * `amba-sheet-tabs` and `amba-sheet-tab`, and `aria-selected` on the current tab.
 */
export interface SheetTabsOptions {
  /** Sheet names, in order. */
  names: readonly string[];
  /** The selected sheet. Default 0. */
  index?: number;
  /** The tablist's aria-label. Default "Sheets". */
  label?: string;
  onChange(index: number, name: string): void;
}

export class SheetTabs {
  readonly element: HTMLDivElement;
  private buttons: HTMLButtonElement[] = [];
  private current = 0;
  private names: readonly string[] = [];

  constructor(
    container: HTMLElement,
    private readonly opts: SheetTabsOptions,
  ) {
    const el = document.createElement("div");
    el.className = "amba-sheet-tabs";
    el.setAttribute("role", "tablist");
    el.setAttribute("aria-label", opts.label ?? "Sheets");
    Object.assign(el.style, { display: "flex", overflowX: "auto", gap: "2px" });
    el.addEventListener("click", this.onClick);
    el.addEventListener("keydown", this.onKey);
    container.appendChild(el);
    this.element = el;
    this.setNames(opts.names, opts.index ?? 0);
  }

  /** The selected sheet index. */
  index(): number {
    return this.current;
  }

  /** Replaces the tabs (another workbook). Does not call `onChange`. */
  setNames(names: readonly string[], index = 0): void {
    this.names = names.slice();
    this.buttons = this.names.map((name, i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "amba-sheet-tab";
      b.setAttribute("role", "tab");
      b.dataset.index = String(i);
      b.textContent = name;
      return b;
    });
    this.element.replaceChildren(...this.buttons);
    this.mark(Math.max(0, Math.min(this.names.length - 1, index)));
  }

  /** Selects a sheet; calls `onChange` when it changed. */
  select(index: number, focus = false): void {
    if (index < 0 || index >= this.names.length) return;
    const changed = index !== this.current;
    this.mark(index);
    if (focus) this.buttons[index].focus();
    if (changed) this.opts.onChange(index, this.names[index]);
  }

  destroy(): void {
    this.element.removeEventListener("click", this.onClick);
    this.element.removeEventListener("keydown", this.onKey);
    this.element.remove();
  }

  private mark(index: number): void {
    this.current = index;
    this.buttons.forEach((b, i) => {
      b.setAttribute("aria-selected", String(i === index));
      b.tabIndex = i === index ? 0 : -1;
    });
  }

  private readonly onClick = (e: MouseEvent) => {
    const b = (e.target as Element | null)?.closest?.("button.amba-sheet-tab") as HTMLButtonElement | null;
    if (b && this.element.contains(b)) this.select(Number(b.dataset.index));
  };

  private readonly onKey = (e: KeyboardEvent) => {
    const n = this.names.length;
    if (n === 0) return;
    let next: number;
    switch (e.key) {
      case "ArrowRight": next = (this.current + 1) % n; break;
      case "ArrowLeft": next = (this.current - 1 + n) % n; break;
      case "Home": next = 0; break;
      case "End": next = n - 1; break;
      default: return;
    }
    e.preventDefault();
    this.select(next, true);
  };
}
