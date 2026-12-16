/** Options, event details and limits of {@link PageViewer} (`viewer.ts`). */
import type { PageSize } from "./layout.js";
import type { ImageDecoder } from "./paint.js";

export type Zoom = number | "fit-width";

export interface PageViewerOptions {
  /** The page's AMBD bytes; null when there is no such page. Abort when `signal` fires. */
  fetchPage(index: number, signal: AbortSignal): Promise<ArrayBuffer | null>;
  /** Number of pages; null when unknown (the viewer grows until `fetchPage` returns null). */
  pageCount: number | null;
  /** Estimated page size, points, for pages without a known size. */
  defaultSize: PageSize;
  /** Known page sizes, points; may be shorter than the page count. */
  sizes?: readonly (PageSize | null | undefined)[];
  /** Space around and between pages, CSS px. Default 16. */
  gap?: number;
  /** CSS px per point, or "fit-width". Default "fit-width". */
  zoom?: Zoom;
  /** Pages kept above and below the visible ones. Default 2. */
  overscan?: number;
  /** Image decoder for page images. Default `createImageBitmap`. */
  decodeImage?: ImageDecoder;
  onPageError?(index: number, err: unknown): void;
  /** The page element's aria-label. Default "Page N". */
  label?(index: number): string;
  /** Mouse selection, copy and the text cursor. Default true. */
  selectable?: boolean;
  /** A page's plain text for find, cheaper than its AMBD; null falls back to `fetchPage`. */
  fetchText?(index: number, signal: AbortSignal): Promise<string | null>;
}

export interface PageChangeDetail {
  index: number;
}
/** `countchange`: the page count now (as `pageCount()` returns it) and whether it is final. */
export interface CountChangeDetail {
  count: number;
  /** False while the viewer still grows the count page by page (`pageCount: null`). */
  exact: boolean;
}
export interface ZoomChangeDetail {
  /** CSS px per point now in use. */
  zoom: number;
  mode: Zoom;
}
export interface PageErrorDetail {
  index: number;
  error: unknown;
}

export const MAX_IN_FLIGHT = 3;
export const CACHE_SIZE = 12;
/** Page text models kept for selection and find. */
export const TEXT_CACHE_SIZE = 200;
export const MIN_ZOOM = 0.05;
export const MAX_ZOOM = 16;
/** Largest canvas backing store, device pixels (WebKit's limit on mobile); DPR is lowered past it. */
export const MAX_CANVAS_PIXELS = 16_777_216;
