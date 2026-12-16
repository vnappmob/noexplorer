/**
 * Tile blocks of {@link GridViewer}: fetches the blocks a frame needs (`TILE_ROWS` ×
 * `TILE_COLS`), at most `GRID_IN_FLIGHT` at once in the order asked, aborts the ones no
 * longer wanted, and keeps the decoded tiles in an LRU. A failed block is not asked again
 * until `clear`.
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

/** Block key of a block row and column. */
const keyOf = (br: number, bc: number) => `${br}:${bc}`;

export class TileStore {
  private readonly tiles = new Map<string, Tile>();
  private readonly inflight = new Map<string, AbortController>();
  private readonly failed = new Set<string>();
  /** Tiles still painted but fetched again (`resize` with `refetch`); replaced on arrival. */
  private readonly stale = new Set<string>();
  private wanted: Array<[number, number]> = [];
  private gen = 0;
  private lastKey = "";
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
    const k = keyOf(Math.floor(row / TILE_ROWS), Math.floor(col / TILE_COLS));
    const t = this.tiles.get(k);
    if (t && k !== this.lastKey) {
      // Most recent last.
      this.tiles.delete(k);
      this.tiles.set(k, t);
      this.lastKey = k;
    }
    return t;
  }

  /** Every loaded tile (find over what is loaded). */
  loaded(): IterableIterator<Tile> {
    return this.tiles.values();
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
          const k = keyOf(br, bc);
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

  /** Drops every tile and fetch (another sheet or layout). */
  clear(rowCount: number, colCount: number): void {
    this.gen++;
    for (const ctrl of this.inflight.values()) ctrl.abort();
    this.inflight.clear();
    this.tiles.clear();
    this.stale.clear();
    this.lastKey = "";
    this.failed.clear();
    this.wanted = [];
    this.rowCount = rowCount;
    this.colCount = colCount;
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
      const [br, bc] = k.split(":").map(Number);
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
      const k = keyOf(br, bc);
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

  /** Keeps the LRU within its size (never below the blocks on screen). */
  private evict(onScreen: number): void {
    const cap = Math.max(GRID_CACHE_SIZE, onScreen);
    for (const k of this.tiles.keys()) {
      if (this.tiles.size <= cap) break;
      this.tiles.delete(k);
      this.stale.delete(k);
    }
  }
}
