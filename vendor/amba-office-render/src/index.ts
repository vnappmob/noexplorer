export {
  AMBD_MAGIC,
  AMBD_VERSION,
  AMBD_VERSION_1,
  AmbdError,
  cssFont,
  decodeDisplayList,
  hitTest,
  MAX_COUNT,
  MAX_DEPTH,
  MAX_RUN,
  type Affine,
  type AmbdErrorKind,
  type DisplayList,
  type FillRule,
  type FontRecord,
  type GlyphRunItem,
  type HitRegion,
  type ImageResource,
  type Item,
  type Location,
  type PathCmd,
  type Rect,
  type RunGlyph,
  type Stroke,
} from "./ambd.js";
export { drawRunText, glyphRunDrift, graphemes, type TextCtx } from "./glyphRun.js";
export {
  decodedImageCount,
  loadDisplayListImages,
  MAX_LAYERS,
  paintDisplayList,
  releaseDisplayListImages,
  rgbaToCss,
  type DecodedImage,
  type ImageDecoder,
  type PaintOptions,
  type PaintStats,
} from "./paint.js";
export { releaseCanvas } from "./releaseCanvas.js";
export { FramedPageError, splitFramedPage, type FramedPage } from "./framedPage.js";
export { faceDescriptor, quoteFamily, registerFonts, type FontFaceData, type FontTarget, type RegisterFontsResult } from "./fonts.js";
export { PageLayout, type Anchor, type PageSize } from "./layout.js";
export { buildPageText, caretAt, cellAt, cellText, SPACE_GAP, wordRange, lineRange, type Box, type PageText, type TextCell, type TextLine } from "./text.js";
export { FIND_IN_FLIGHT, findInCells, type CellRange, type FindOptions, type FindProgressDetail, type FindResult } from "./find.js";
export type { SelectionChangeDetail } from "./selection.js";
export {
  CACHE_SIZE,
  ERROR_TEXT,
  MAX_CANVAS_PIXELS,
  MAX_IN_FLIGHT,
  MAX_ZOOM,
  MIN_ZOOM,
  PageViewer,
  TEXT_CACHE_SIZE,
  type CountChangeDetail,
  type PageChangeDetail,
  type PageErrorDetail,
  type PageViewerOptions,
  type Zoom,
  type ZoomChangeDetail,
} from "./viewer.js";

// ─── Read-only spreadsheet grid ───
export {
  GRID_CACHE_SIZE,
  GRID_IN_FLIGHT,
  GRID_MAX_CANVAS_PIXELS,
  GRID_MAX_ZOOM,
  GRID_MIN_ZOOM,
  GridViewer,
  TILE_COLS,
  TILE_ROWS,
  type GridDrawingErrorDetail,
  type GridFindOptions,
  type GridFindResult,
  type GridSelectionChangeDetail,
  type GridTileErrorDetail,
  type GridViewerOptions,
  type GridZoomChangeDetail,
  type Span,
} from "./grid/viewer.js";
export { SheetTabs, type SheetTabsOptions } from "./grid/tabs.js";
export { cellA1, colLetters, colWidthPx, rangeA1, rowHeightPx, type SheetAxisRun, type SheetLayoutJson, type SheetMerge } from "./grid/sheetLayout.js";
export { decodeTile, TILE_MAGIC, TILE_VERSION, type Tile, type TileCell, type TileStyle } from "./grid/tileCodec.js";
export { fitFrozen, SheetGeometry, type CellRect, type Hit, type ViewState } from "./grid/geometry.js";
export { Axis, type PxRun } from "./grid/axis.js";
export { tileCellSource, type CellRef, type CellSource } from "./grid/cellSource.js";
export { DARK_HEADERS, LIGHT_PALETTE, type Palette, type PaintStats as GridPaintStats } from "./grid/paintCells.js";
export { paintFrame, type FrameInput } from "./grid/paintGrid.js";
export {
  chartOrigin,
  decodeCharts,
  loadChartImages,
  paintCharts,
  resolveChartFont,
  type GridChart,
  type SheetCellPoint,
  type SheetDrawingFont,
  type SheetDrawingJson,
  type SheetDrawingsJson,
} from "./grid/sheetDrawings.js";
export { MeasureCache } from "./grid/textLayout.js";
export { cellMatches, findInTiles } from "./grid/gridFind.js";
export { tsvField } from "./grid/gridSelection.js";
