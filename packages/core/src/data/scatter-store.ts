import { EventEmitter } from '../events';
import type { ScatterPoint } from '../types';
import { NO_STATS, type ValueStats, hasFraction, widenStats } from './store';

interface ScatterStoreEvents {
  update: () => void;
}

/** First index whose time is `>= time`. */
export function lowerBound(points: readonly ScatterPoint[], time: number): number {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (points[mid].time < time) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }

  return lo;
}

/** First index whose time is `> time`. */
export function upperBound(points: readonly ScatterPoint[], time: number): number {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (points[mid].time <= time) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }

  return lo;
}

function isSorted(points: readonly ScatterPoint[]): boolean {
  for (let i = 1; i < points.length; i++) {
    if (points[i].time < points[i - 1].time) return false;
  }

  return true;
}

/**
 * Time-sorted scatter points. Unlike `TimeSeriesStore`, points may share a
 * time: an insert at a known time goes after the points already there.
 */
export class ScatterStore extends EventEmitter<ScatterStoreEvents> {
  #points: ScatterPoint[] = [];
  #visible = true;
  #fractional = 0;
  // Widened by every point since the last setData; a trim never narrows it.
  #stats: ValueStats = NO_STATS;
  // Largest |size| since the last setData. A trim keeps it, so a rolling window does not rescale every marker.
  #maxSize = 0;

  setVisible(visible: boolean): void {
    this.#visible = visible;
  }

  isVisible(): boolean {
    return this.#visible;
  }

  setData(points: ScatterPoint[]): void {
    // `Array.prototype.sort` is stable, so points that share a time keep their input order.
    this.#points = isSorted(points) ? points.slice() : [...points].sort((a, b) => a.time - b.time);
    this.#fractional = 0;
    this.#stats = NO_STATS;
    this.#maxSize = 0;
    this.#take(this.#points);
    this.emit('update');
  }

  /** Add a point after every point at or before its time. */
  insert(point: ScatterPoint): void {
    const last = this.#points[this.#points.length - 1];
    if (last === undefined || point.time >= last.time) {
      this.#points.push(point);
    } else {
      this.#points.splice(upperBound(this.#points, point.time), 0, point);
    }

    this.#take([point]);
    this.emit('update');
  }

  /** Add older points; a point newer than the current first one still lands in time order. */
  prepend(points: ScatterPoint[]): void {
    if (points.length === 0) return;

    const sorted = isSorted(points) ? points : [...points].sort((a, b) => a.time - b.time);
    const first = this.#points[0];
    const tail = sorted[sorted.length - 1];
    const before = first === undefined || tail.time <= first.time;
    this.#points = before ? sorted.concat(this.#points) : sorted.concat(this.#points).sort((a, b) => a.time - b.time);
    this.#take(sorted);
    this.emit('update');
  }

  /** Replace the point stored last. A new time moves it to its place in time order. */
  updateLast(point: ScatterPoint): void {
    const index = this.#points.length - 1;
    const previous = this.#points[index];
    if (previous === undefined) return;

    if (hasFraction(previous)) this.#fractional--;
    this.#points.pop();
    this.#points.splice(upperBound(this.#points, point.time), 0, point);
    this.#take([point]);
    this.emit('update');
  }

  /** Drop the `count` oldest points. */
  trimStart(count: number): void {
    if (count <= 0 || this.#points.length === 0) return;

    const dropped = this.#points.slice(0, count);
    for (const point of dropped) {
      if (hasFraction(point)) this.#fractional--;
    }

    this.#points = this.#points.slice(count);
    this.emit('update');
  }

  #take(points: readonly ScatterPoint[]): void {
    for (const point of points) {
      if (hasFraction(point)) this.#fractional++;

      const size = point.size;
      if (size !== undefined && Number.isFinite(size)) this.#maxSize = Math.max(this.#maxSize, Math.abs(size));
    }

    this.#stats = widenStats(this.#stats, points);
  }

  getAll(): readonly ScatterPoint[] {
    return this.#points;
  }

  /** Index span `[start, end)` of the points with a time in `[from, to]`. */
  indexRange(from: number, to: number): { start: number; end: number } {
    return { start: lowerBound(this.#points, from), end: upperBound(this.#points, to) };
  }

  getVisibleData(from: number, to: number): ScatterPoint[] {
    const { start, end } = this.indexRange(from, to);

    return this.#points.slice(start, end);
  }

  first(): ScatterPoint | undefined {
    return this.#points[0];
  }

  last(): ScatterPoint | undefined {
    return this.#points[this.#points.length - 1];
  }

  get length(): number {
    return this.#points.length;
  }

  /** Largest absolute `size` since the last `setData`; `0` when no point has one. */
  get maxSize(): number {
    return this.#maxSize;
  }

  hasOnlyWholeValues(): boolean {
    return this.#points.length > 0 && this.#fractional === 0;
  }

  valueStats(): ValueStats | null {
    return this.#points.length > 0 ? this.#stats : null;
  }
}
