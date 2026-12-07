import type { ChartInstance } from '../chart';
import type { ScatterData, ScatterPointInput } from '../types';
import { normalizeTime } from '../utils/time';
import { pointEquals, toLayers } from './sync';

/** Per-series bookkeeping for {@link syncScatterData}; the caller keeps one and passes it back on the next call. */
export interface ScatterSyncState {
  /** The previous call's points, retained (not copied) to prove which of them the new array kept. */
  data: readonly ScatterPointInput[] | null;
}

/** Initial state for a scatter series that has never been synced. */
export const EMPTY_SCATTER_SYNC_STATE: ScatterSyncState = { data: null };

/** More new points than this in one call are a bulk load, not a stream tick. */
const BULK_THRESHOLD = 20;

function samePoint(a: ScatterPointInput, b: ScatterPointInput): boolean {
  return a === b || pointEquals(a, b);
}

/**
 * How `data` continues `prev`: the count of old points dropped from the front
 * and of new points added at the end, or `null` when any kept point changed.
 */
function continuation(
  prev: readonly ScatterPointInput[],
  data: readonly ScatterPointInput[],
): { dropped: number; added: number } | null {
  const head = data[0];
  let dropped = prev.length;
  for (let i = 0; i < prev.length; i++) {
    if (samePoint(prev[i], head)) {
      dropped = i;
      break;
    }
  }

  const kept = prev.length - dropped;
  if (kept > data.length) return null;

  for (let i = 0; i < kept; i++) {
    if (!samePoint(prev[dropped + i], data[i])) return null;
  }

  return { dropped, added: data.length - kept };
}

/**
 * Whether `keepLast` after the appends leaves exactly `data`: it drops the
 * oldest points by time, so no dropped point may be newer than a point of `data`.
 */
function trimKeepsData(args: {
  prev: readonly ScatterPointInput[];
  data: readonly ScatterPointInput[];
  dropped: number;
}): boolean {
  const { prev, data, dropped } = args;

  let newestDropped = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < dropped; i++) {
    newestDropped = Math.max(newestDropped, normalizeTime(prev[i].time));
  }

  let oldestKept = Number.POSITIVE_INFINITY;
  for (const point of data) {
    oldestKept = Math.min(oldestKept, normalizeTime(point.time));
  }

  return newestDropped <= oldestKept;
}

export interface SyncScatterDataArgs {
  chart: ChartInstance;
  id: string;
  data: ScatterData;
  prev: ScatterSyncState;
}

/**
 * Reconcile a scatter `data` prop with the previous call and mirror the
 * series label and color carried in it. A few points added at the end, with
 * or without old points dropped from the front, go through `appendData` and
 * `keepLast`, so each new marker plays its entrance and Y eases. Any other
 * change replaces the data. Unlike {@link syncSeriesLayer}, new points may
 * share a time with old ones. Shared by the React, Vue and Svelte wrappers.
 */
export function syncScatterData(args: SyncScatterDataArgs): ScatterSyncState {
  const { chart, id, prev } = args;
  const layer = toLayers<ScatterPointInput>(args.data)[0];
  const data = layer.data;

  chart.setSeriesLabels(id, [layer.label]);
  chart.setLayerColors(id, [layer.color]);

  // The same array again: a re-render around unchanged points, or an in-place edit nothing can diff.
  if (prev.data === data) return prev;

  const step = prev.data === null || prev.data.length === 0 || data.length === 0 ? null : continuation(prev.data, data);
  const unchanged = step !== null && step.added === 0 && step.dropped === 0;
  if (unchanged) return { data };

  // With no point kept, the new data is unrelated: a trim would keep the old size domain.
  const prevLength = prev.data?.length ?? 0;
  const replace =
    step === null ||
    step.added > BULK_THRESHOLD ||
    step.dropped === prevLength ||
    (step.dropped > 0 && !trimKeepsData({ prev: prev.data ?? [], data, dropped: step.dropped }));
  if (replace) {
    chart.setSeriesData(id, data);

    return { data };
  }

  chart.batch(() => {
    for (let i = data.length - step.added; i < data.length; i++) {
      chart.appendData(id, data[i]);
    }

    if (step.dropped > 0) chart.keepLast(id, data.length);
  });

  return { data };
}
