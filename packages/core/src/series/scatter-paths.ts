import type { XScale } from '../scales/x-scale';
import type { YScale } from '../scales/y-scale';
import type { ScatterShape } from '../types';

/** A cached path is drawn again while each axis scales by at most this share: the markers stay round enough. */
const MAX_DISTORTION = 0.01;

/** The share of the view past each edge a cached path covers, so a small pan keeps it. */
export const PATH_CACHE_MARGIN = 0.25;

/** A view with fewer markers than this draws them directly: the trace is cheap, and nothing goes stale. */
export const PATH_CACHE_MIN_MARKERS = 2000;

/** The traced time range splits into this many chunks: an append or a front trim traces one chunk again, not all. */
export const PATH_CACHE_CHUNKS = 16;

export interface PathBatch {
  color: string;
  shape: ScatterShape;
  path: Path2D;
}

/** Two times and two values with their bitmap positions when the paths were traced. */
interface Anchors {
  t0: number;
  t1: number;
  x0: number;
  x1: number;
  v0: number;
  v1: number;
  y0: number;
  y1: number;
}

/**
 * Markers traced into one path per color and shape for each time chunk, in
 * the bitmap space of the view they were traced at. A later view of the same
 * content maps onto it by an affine transform, as long as it stays inside the
 * traced area.
 */
export interface PathCache {
  key: string;
  anchors: Anchors;
  /** The time range of the traced points, without the marker reach. */
  from: number;
  to: number;
  /** The bitmap rows of the traced points, in the traced space, without the marker reach. */
  top: number;
  bottom: number;
  /** Chunk `i` holds the points from `bounds[i]` up to `bounds[i + 1]`; the last one includes its end. */
  bounds: Float64Array;
  chunks: PathBatch[][];
  /** The chunks joined into one path per batch, `null` after a chunk changed: one fill keeps the union, so overlaps across a chunk bound do not add alpha. */
  merged: PathBatch[] | null;
  /** The place of each batch in `merged`, by {@link batchKey}; only while intro paths use it. */
  ranks: Map<string, number> | null;
  /**
   * Intro paths at a share of the full radius, per time strip and level. Each one
   * also holds the markers of the next strips that reach into its strip.
   */
  levels: Map<number, PathBatch[]>;
}

/** One path per color and shape with every chunk's subpaths in it. */
export function mergeChunks(chunks: readonly PathBatch[][]): PathBatch[] {
  const merged = new PathBatches();
  for (const batches of chunks) {
    for (const batch of batches) {
      merged.pathFor(batch.color, batch.shape).addPath(batch.path);
    }
  }

  return merged.batches;
}

export function batchKey(color: string, shape: ScatterShape): string {
  return `${shape}|${color}`;
}

/** The place of each batch in `merged`, so other paths of the same cloud can fill in the same order. */
export function rankBatches(merged: readonly PathBatch[]): Map<string, number> {
  const ranks = new Map<string, number>();
  for (let i = 0; i < merged.length; i++) {
    ranks.set(batchKey(merged[i].color, merged[i].shape), i);
  }

  return ranks;
}

export function sameRanks(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): boolean {
  if (a.size !== b.size) return false;

  for (const [key, rank] of a) {
    if (b.get(key) !== rank) return false;
  }

  return true;
}

/** Sort `batches` into the order of `ranks`: overlaps of two colors then stack the same in every fill. */
export function sortByRank(args: { batches: PathBatch[]; ranks: ReadonlyMap<string, number> }): void {
  const { batches, ranks } = args;
  const rank = (batch: PathBatch): number => ranks.get(batchKey(batch.color, batch.shape)) ?? ranks.size;

  batches.sort((a, b) => rank(a) - rank(b));
}

/** The chunks a time span touches, as `[first, last]`, or `null` when it misses the cache. */
export function chunksOf(args: { cache: PathCache; from: number; to: number }): [number, number] | null {
  const { cache, from, to } = args;
  const { bounds } = cache;
  const last = bounds.length - 2;
  if (to < bounds[0] || from > bounds[last + 1]) return null;

  const width = (bounds[last + 1] - bounds[0]) / (last + 1);
  // A time on a bound marks both chunks: rounding must not leave the chunk that holds it.
  const slack = width * 1e-9;
  const first = Math.max(0, Math.min(last, Math.floor((from - slack - bounds[0]) / width)));
  const end = Math.max(0, Math.min(last, Math.floor((to + slack - bounds[0]) / width)));

  return [first, end];
}

export interface CacheView {
  timeScale: XScale;
  yScale: YScale;
  bitmapHeight: number;
}

/** The canvas transform `[sx, sy, tx, ty]` from the traced space to the view. */
export type CacheTransform = readonly [number, number, number, number];

export function pathCacheSupported(): boolean {
  return typeof Path2D === 'function';
}

/** The anchors of the current view: its time range and its value range. `null` for an empty range. */
export function anchorsOf(view: CacheView): Anchors | null {
  const { timeScale, yScale } = view;
  const { from, to } = timeScale.getDrawRange();
  const { min, max } = yScale.getRange();
  const x0 = timeScale.timeToBitmapXExact(from);
  const x1 = timeScale.timeToBitmapXExact(to);
  const y0 = yScale.valueToBitmapYExact(min);
  const y1 = yScale.valueToBitmapYExact(max);
  const flat = !(Math.abs(x1 - x0) >= 1) || !(Math.abs(y1 - y0) >= 1);
  if (flat) return null;

  return { t0: from, t1: to, x0, x1, v0: min, v1: max, y0, y1 };
}

/** How `cache` maps onto the view, or `null` when it does not cover the view or would distort the markers. */
export function cacheTransform(args: { cache: PathCache; view: CacheView; key: string }): CacheTransform | null {
  const { cache, view, key } = args;
  if (cache.key !== key) return null;

  const { timeScale, yScale, bitmapHeight } = view;
  const range = timeScale.getDrawRange();
  if (range.from < cache.from || range.to > cache.to) return null;

  const a = cache.anchors;
  const x0 = timeScale.timeToBitmapXExact(a.t0);
  const y0 = yScale.valueToBitmapYExact(a.v0);
  const sx = (timeScale.timeToBitmapXExact(a.t1) - x0) / (a.x1 - a.x0);
  const sy = (yScale.valueToBitmapYExact(a.v1) - y0) / (a.y1 - a.y0);
  const round = Math.abs(sx - 1) <= MAX_DISTORTION && Math.abs(sy - 1) <= MAX_DISTORTION;
  if (!round) return null;

  const tx = x0 - sx * a.x0;
  const ty = y0 - sy * a.y0;
  // The view's rows in the traced space; sy > 0, so the order holds.
  const top = (0 - ty) / sy;
  const bottom = (bitmapHeight - ty) / sy;
  if (top < cache.top || bottom > cache.bottom) return null;

  return [sx, sy, tx, ty];
}

/** One path per color and shape; consecutive points mostly share one, so the last is kept at hand. */
export class PathBatches {
  readonly batches: PathBatch[] = [];
  readonly #byKey = new Map<string, PathBatch>();
  #last: PathBatch | null = null;

  pathFor(color: string, shape: ScatterShape): Path2D {
    const last = this.#last;
    if (last !== null && last.color === color && last.shape === shape) return last.path;

    const key = batchKey(color, shape);
    let batch = this.#byKey.get(key);
    if (batch === undefined) {
      batch = { color, shape, path: new Path2D() };
      this.#byKey.set(key, batch);
      this.batches.push(batch);
    }

    this.#last = batch;

    return batch.path;
  }
}
