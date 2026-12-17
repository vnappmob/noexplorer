/**
 * Tile blocks of {@link GridViewer}: fetches the blocks a frame needs (`TILE_ROWS` ×
 * `TILE_COLS`), at most `GRID_IN_FLIGHT` at once in the order asked, aborts the ones no
 * longer wanted, and keeps the decoded tiles in an LRU of `GRID_CACHE_SIZE` tiles shared by
 * every sheet shown (`switchTo`), so switching back to a sheet paints at once. A failed
 * block is not asked again until `clear`, `resize` or `switchTo`.
 */
import { tileCellSource, type CellSource } from "./cellSource.js";
import { decodeTile, type Tile } from "./tileCodec.js";
import { GRID_CACHE_SIZE, GRID_IN_FLIGHT, TILE_COLS, TILE_ROWS, type Span } from "./viewerTypes.js";

export interface TileStoreHost {
  fetchTile(rows: Span, cols: Span, signal: AbortSignal): Promise<ArrayBuffer | Uint8Array>;
  /** A tile arrived (or failed): repaint. */
  changed(): void;
  error(rows: Span, cols: Span, error: unknown): void;
}

/** Block key of a sheet's block row and column. */
const keyOf = (sheet: number, br: number, bc: number) => `${sheet}|${br}:${bc}`;
/** Block row and column of a key. */
const blockOf = (k: string) => k.slice(k.indexOf("|") + 1).split(":").map(Number) as [number, number];

export class TileStore {
  private readonly tiles = new Map<string, Tile>();
  private readonly inflight = new Map<string, AbortController>();
  private readonly failed = new Set<string>();
  /** Tiles still painted but fetched again (`resize` with `refetch`); replaced on arrival. */
  private readonly stale = new Set<string>();
  private wanted: Array<[number, number]> = [];
  private gen = 0;
  private lastKey = "";
  /** The sheet whose blocks are asked and painted, and the key prefix of its tiles. */
  private sheet = 0;
  private prefix = "0|";
  /** Row and column counts of the other sheets whose tiles are kept. */
  private readonly extents = new Map<number, [number, number]>();
  readonly source: CellSource;
  /** Tiles decoded since creation (tests, perf). */
  decoded = 0;

  constructor(
    private readonly host: TileStoreHost,
    private rowCount: number,
    private colCount: number,
  ) {
    this.source = tileCellSource((row, col) => this.tileAt(row, col), TILE_COLS);
  }

  /** The decoded tile holding (row, col), if loaded. Touches the LRU. */
  tileAt(row: number, col: number): Tile | undefined {
    const k = keyOf(this.sheet, Math.floor(row / TILE_ROWS), Math.floor(col / TILE_COLS));
    const t = this.tiles.get(k);
    if (t && k !== this.lastKey) {
      // Most recent last.
      this.tiles.delete(k);
      this.tiles.set(k, t);
      this.lastKey = k;
    }
    return t;
  }

  /** Every loaded tile of the sheet shown (find over what is loaded). */
  *loaded(): IterableIterator<Tile> {
    for (const [k, t] of this.tiles) if (k.startsWith(this.prefix)) yield t;
  }

  /** Whether any tile of the sheet shown is loaded. */
  hasTiles(): boolean {
    for (const k of this.tiles.keys()) if (k.startsWith(this.prefix)) return true;
    return false;
  }

  /** Whether a block wanted by the last `want` is loaded (or nothing is wanted). */
  wantedLoaded(): boolean {
    return this.wanted.length === 0 || this.wanted.some(([br, bc]) => this.tiles.has(keyOf(this.sheet, br, bc)));
  }

  get inFlight(): number {
    return this.inflight.size;
  }

  /**
   * The blocks covering these inclusive cell rectangles, nearest first, are wanted: fetches of
   * others are aborted and missing ones start, up to the in-flight cap.
   */
  want(rects: ReadonlyArray<{ r0: number; r1: number; c0: number; c1: number }>): void {
    const seen = new Set<string>();
    const list: Array<[number, number]> = [];
    for (const r of rects) {
      if (r.r1 < r.r0 || r.c1 < r.c0) continue;
      for (let br = Math.floor(r.r0 / TILE_ROWS); br <= Math.floor(r.r1 / TILE_ROWS); br++) {
        for (let bc = Math.floor(r.c0 / TILE_COLS); bc <= Math.floor(r.c1 / TILE_COLS); bc++) {
          const k = keyOf(this.sheet, br, bc);
          if (!seen.has(k)) {
            seen.add(k);
            list.push([br, bc]);
          }
        }
      }
    }
    this.wanted = list;
    for (const [k, ctrl] of [...this.inflight]) {
      if (!seen.has(k)) {
        ctrl.abort();
        this.inflight.delete(k);
      }
    }
    this.evict(list.length);
    this.pump();
  }

  /** Drops every tile of every sheet, and every fetch (a sheet without an index, destroy). */
  clear(rowCount: number, colCount: number): void {
    this.stop();
    this.tiles.clear();
    this.stale.clear();
    this.extents.clear();
    this.rowCount = rowCount;
    this.colCount = colCount;
  }

  /**
   * Shows sheet `sheet` (its `sheetIndex`) with this extent: fetches of the sheet shown are
   * aborted, its tiles kept for a later switch back. The new sheet's tiles kept from before
   * are painted at once; those its old extent cut short are dropped and, with `refetch` (a
   * partial layout that became complete meanwhile), the others are fetched again and replaced
   * on arrival. Returns whether the new sheet has tiles to paint.
   */
  switchTo(sheet: number, rowCount: number, colCount: number, refetch: boolean): boolean {
    this.stop();
    if (sheet !== this.sheet) {
      this.extents.set(this.sheet, [this.rowCount, this.colCount]);
      const [rows, cols] = this.extents.get(sheet) ?? [rowCount, colCount];
      this.extents.delete(sheet);
      this.sheet = sheet;
      this.prefix = `${sheet}|`;
      this.rowCount = rows;
      this.colCount = cols;
    }
    this.resize(rowCount, colCount, refetch);
    return this.hasTiles();
  }

  /** Aborts every fetch; failed blocks may be asked again. */
  private stop(): void {
    this.gen++;
    for (const ctrl of this.inflight.values()) ctrl.abort();
    this.inflight.clear();
    this.lastKey = "";
    this.failed.clear();
    this.wanted = [];
  }

  /**
   * The same sheet with a new extent (a layout that grew, or the exact one). Fetches in flight
   * are aborted and failed blocks asked again. Tiles the old extent cut short are dropped;
   * with `refetch` every other tile is kept for painting but fetched again, and replaced when
   * its new bytes arrive (no blank frame in between).
   */
  resize(rowCount: number, colCount: number, refetch: boolean): void {
    this.gen++;
    for (const ctrl of this.inflight.values()) ctrl.abort();
    this.inflight.clear();
    this.failed.clear();
    const cut = (start: number, size: number, old: number, now: number) => start + size > old && now > old;
    for (const k of [...this.tiles.keys()]) {
      if (!k.startsWith(this.prefix)) continue;
      const [br, bc] = blockOf(k);
      if (cut(br * TILE_ROWS, TILE_ROWS, this.rowCount, rowCount) || cut(bc * TILE_COLS, TILE_COLS, this.colCount, colCount)) {
        this.tiles.delete(k);
        this.stale.delete(k);
      } else if (refetch) this.stale.add(k);
    }
    this.lastKey = "";
    this.rowCount = rowCount;
    this.colCount = colCount;
  }

  private pump(): void {
    for (const [br, bc] of this.wanted) {
      if (this.inflight.size >= GRID_IN_FLIGHT) return;
      const k = keyOf(this.sheet, br, bc);
      if ((this.tiles.has(k) && !this.stale.has(k)) || this.inflight.has(k) || this.failed.has(k)) continue;
      void this.fetch(k, br, bc);
    }
  }

  private async fetch(k: string, br: number, bc: number): Promise<void> {
    const ctrl = new AbortController();
    const gen = this.gen;
    this.inflight.set(k, ctrl);
    const rows: Span = [br * TILE_ROWS, Math.min(this.rowCount, (br + 1) * TILE_ROWS)];
    const cols: Span = [bc * TILE_COLS, Math.min(this.colCount, (bc + 1) * TILE_COLS)];
    const stale = () => gen !== this.gen || ctrl.signal.aborted;
    try {
      const bytes = await this.host.fetchTile(rows, cols, ctrl.signal);
      if (stale()) return;
      const tile = decodeTile(bytes);
      this.decoded++;
      this.tiles.delete(k);
      this.stale.delete(k);
      this.tiles.set(k, tile);
      // The newest tile is now last: the next lookup of another must move it.
      this.lastKey = k;
      this.evict(this.wanted.length);
    } catch (e) {
      if (stale()) return;
      this.failed.add(k);
      // A tile that cannot be fetched again stays as it was.
      this.stale.delete(k);
      this.host.error(rows, cols, e);
    } finally {
      if (this.inflight.get(k) === ctrl) this.inflight.delete(k);
      if (!stale()) {
        this.pump();
        this.host.changed();
      }
    }
  }

  /** Keeps the LRU (every sheet's tiles) within its size, never below the blocks on screen. */
  private evict(onScreen: number): void {
    const cap = Math.max(GRID_CACHE_SIZE, onScreen);
    for (const k of this.tiles.keys()) {
      if (this.tiles.size <= cap) break;
      this.tiles.delete(k);
      this.stale.delete(k);
    }
  }
}
