import type { ChartInstance } from './chart';
import type { LayerSnapshot } from './series/types';
import type { BandPoint, HistogramBinPoint, OHLCData, ScatterCluster, TimePoint } from './types';
import {
  type TooltipFormatter,
  formatSignificant,
  formatTooltipNumber,
  formatTooltipValue,
  formatWholeTooltipValue,
} from './utils/format';
import { type SeriesPoint, isGapPoint, pointValue } from './utils/point';
import { formatDate } from './utils/time';

/**
 * Frozen, per-row snapshot of a series at a single point in time. The shape
 * `buildHoverSnapshots` / `buildLastSnapshots` return to overlay slot
 * consumers.
 *
 * **Two identities, one snapshot:**
 * - `id` is the **row key** — guaranteed unique within the returned array,
 *   safe for React `key`, Vue `:key`, Svelte `each … (key)`. For single-layer
 *   series this equals the `seriesId`; for multi-layer series it's
 *   `${seriesId}_layer${layerIndex}`.
 * - `seriesId` is the **owning series identity** — never carries a layer
 *   suffix, not unique across multi-layer rows. Use it for filtering or
 *   grouping (e.g. `snapshots.filter(s => s.seriesId === 'btc')`).
 *
 * `data` is a shallow clone, frozen along with the snapshot itself — a slot
 * consumer cannot accidentally mutate the chart's internal store. Its shape
 * follows the series: `OHLCData` for a candlestick, `TimePoint` for a line or
 * bar, `BandPoint` (`{ time, low, high }`) for a band, `HistogramBinPoint`
 * (`{ x0, x1, count, share, … }`) for a histogram.
 */
export interface SeriesSnapshot {
  readonly id: string;
  readonly seriesId: string;
  readonly layerIndex?: number;
  readonly label?: string;
  readonly data: Readonly<OHLCData> | Readonly<TimePoint> | Readonly<BandPoint>;
  readonly color: string;
  /** On a percent stack, the layer's share of the column in percent — what the chart draws it at. */
  readonly share?: number;
  /** On a candle row, whether the chart draws the candle in its rising colours (`colorBy` applied). */
  readonly rising?: boolean;
  /** The marker under the pointer (scatter), not the point nearest the hover time. The header names its time. */
  readonly pointed?: boolean;
}

/** Sort order applied to a snapshot list by the helper. */
export type SnapshotSort = 'none' | 'asc' | 'desc';

export interface BuildHoverSnapshotsArgs {
  /** Timestamp to resolve each series at. Typically `crosshair.time`. */
  time: number;
  /** Sort the output by numeric value. Default: `'none'`. */
  sort?: SnapshotSort;
  /**
   * Cache bucket key. Distinct buckets (e.g. `'tooltip'`, `'infobar-hover'`)
   * let separate overlays cache independently so they don't invalidate each
   * other on every call.
   */
  cacheKey: string;
}

export interface BuildLastSnapshotsArgs {
  sort?: SnapshotSort;
  cacheKey: string;
}

interface CacheSlot {
  version: number;
  time: number | null;
  sort: SnapshotSort;
  data: readonly SeriesSnapshot[];
}

// One map per chart instance — weak reference so the cache dies with the chart.
const cacheByChart = new WeakMap<ChartInstance, Map<string, CacheSlot>>();

function getSlot(chart: ChartInstance, cacheKey: string): CacheSlot | undefined {
  return cacheByChart.get(chart)?.get(cacheKey);
}

function setSlot(chart: ChartInstance, cacheKey: string, slot: CacheSlot): void {
  let bucket = cacheByChart.get(chart);
  if (!bucket) {
    bucket = new Map();
    cacheByChart.set(chart, bucket);
  }
  bucket.set(cacheKey, slot);
}

/** A layer row's point — a band layer carries its edges, a histogram layer its bin, every other layer one value. */
function layerPoint(layer: LayerSnapshot): TimePoint | BandPoint | HistogramBinPoint {
  if (layer.bin !== undefined) return { time: layer.time, value: layer.value, x: layer.x, ...layer.bin };

  const point: TimePoint | BandPoint =
    layer.low !== undefined && layer.high !== undefined
      ? { time: layer.time, low: layer.low, high: layer.high }
      : { time: layer.time, value: layer.value };
  if (layer.x !== undefined) point.x = layer.x;

  return point;
}

/** A string field a point carries for itself (a scatter point's `label` / `color`), else `undefined`. */
function ownString(point: SeriesPoint, field: 'label' | 'color'): string | undefined {
  const value = (point as unknown as Record<string, unknown>)[field];

  return typeof value === 'string' ? value : undefined;
}

/** The `size` of a scatter point, or `null` for any other point and a point with no finite size. */
export function scatterPointSize(point: unknown): number | null {
  if (typeof point !== 'object' || point === null || !('size' in point)) return null;

  const size = (point as { size: unknown }).size;

  return typeof size === 'number' && Number.isFinite(size) ? size : null;
}

/** Whether a point is a scatter cluster: several overlapped markers merged into one. */
export function isScatterCluster(point: unknown): point is ScatterCluster {
  if (typeof point !== 'object' || point === null) return false;

  return 'count' in point && 'points' in point && 'minValue' in point && 'maxValue' in point;
}

/** Whether a point is a histogram bin. */
export function isHistogramBinPoint(point: unknown): point is HistogramBinPoint {
  if (typeof point !== 'object' || point === null) return false;

  return 'x0' in point && 'x1' in point && 'count' in point;
}

/** The bin of the snapshot nearest to `time` when it is a histogram's, else `null`. */
function headerBin(time: number, snapshots: readonly SeriesSnapshot[]): HistogramBinPoint | null {
  const nearest = nearestPointTime(time, snapshots);
  const snapshot = snapshots.find((s) => s.data.time === nearest);

  return snapshot !== undefined && isHistogramBinPoint(snapshot.data) ? snapshot.data : null;
}

/** A bin's edges as an X range, `100 – 120`. */
function formatBinRange(chart: ChartInstance, bin: HistogramBinPoint): string {
  const from = chart.timeScale.formatPointX(bin.x0, bin.x1 - bin.x0);
  const to = chart.timeScale.formatPointX(bin.x1, bin.x1 - bin.x0);

  return `${from} – ${to}`;
}

function candleRising(chart: ChartInstance, seriesId: string, point: SeriesPoint): boolean | undefined {
  if (!('open' in point)) return undefined;

  return chart.isCandleRising(seriesId, point) ?? undefined;
}

function sortSnapshots(snapshots: SeriesSnapshot[], sort: SnapshotSort): SeriesSnapshot[] {
  if (sort === 'none' || snapshots.length <= 1) return snapshots;

  const sorted = [...snapshots];
  sorted.sort((a, b) => {
    const av = pointValue(a.data);
    const bv = pointValue(b.data);

    return sort === 'asc' ? av - bv : bv - av;
  });

  return sorted;
}

function freezeSnapshot(s: {
  id: string;
  seriesId: string;
  layerIndex?: number;
  label?: string;
  data: SeriesPoint;
  color: string;
  share?: number;
  rising?: boolean;
  pointed?: boolean;
}): SeriesSnapshot {
  // Deep-freeze: without cloning `data`, callers with `snapshot.data.close = X`
  // would mutate the chart's internal store directly.
  const frozenData = Object.freeze({ ...s.data });
  const frozen: SeriesSnapshot = {
    id: s.id,
    seriesId: s.seriesId,
    layerIndex: s.layerIndex,
    label: s.label,
    data: frozenData,
    color: s.color,
    ...(s.share === undefined ? {} : { share: s.share }),
    ...(s.rising === undefined ? {} : { rising: s.rising }),
    ...(s.pointed === true ? { pointed: true } : {}),
  };

  return Object.freeze(frozen);
}

/**
 * Snapshot every visible series / layer at `time`. Used by hover overlays
 * (`InfoBar` in hover mode, `Tooltip`). Hidden series and hidden layers are
 * skipped automatically — the returned array reflects what the chart would
 * actually be drawing.
 *
 * The result is cached per `(chart, cacheKey)` slot; as long as
 * `chart.getSnapshotVersion()` hasn't changed and `time`/`sort` match the
 * cached call, the **same reference** is returned. This makes
 * `React.memo((a, b) => a.snapshots === b.snapshots)` skip renders on
 * crosshair moves that stay within one data point.
 */
export function buildHoverSnapshots(chart: ChartInstance, args: BuildHoverSnapshotsArgs): readonly SeriesSnapshot[] {
  const sort = args.sort ?? 'none';
  const version = chart.getSnapshotVersion();
  const cached = getSlot(chart, args.cacheKey);
  if (cached && cached.version === version && cached.time === args.time && cached.sort === sort) {
    return cached.data;
  }

  const out: SeriesSnapshot[] = [];
  for (const id of chart.getSeriesIds()) {
    if (!chart.isSeriesVisible(id)) continue;

    const isMultiLayer = chart.getSeriesLayers(id) !== null;

    if (isMultiLayer) {
      // Multi-layer: rely on the real `layerIndex` + resolved sample `time`
      // the renderer reports. A null result means *every* layer is hidden
      // — the chart is drawing nothing for this series, so we skip it
      // instead of falling through to `getDataAtTime` (which would resurrect
      // layer 0's data as a phantom row).
      const layers = chart.getLayerSnapshots(id, args.time);
      if (!layers) continue;

      for (const l of layers) {
        const point = layerPoint(l);
        if (isGapPoint(point)) continue;

        out.push(
          freezeSnapshot({
            id: `${id}_layer${l.layerIndex}`,
            seriesId: id,
            layerIndex: l.layerIndex,
            label: chart.getLayerLabel(id, l.layerIndex),
            data: point,
            color: l.color,
            share: l.share,
          }),
        );
      }

      continue;
    }

    // A gap has no reading to show — leave its row out instead of printing 0.
    const pointed = chart.hoversByPosition(id);
    const d = pointed ? chart.getHoveredData(id) : chart.getDataAtTime(id, args.time);
    if (!d || isGapPoint(d)) continue;

    out.push(
      freezeSnapshot({
        id,
        seriesId: id,
        label: ownString(d, 'label') ?? chart.getSeriesLabel(id),
        data: d,
        // At the hovered value: a sign- or threshold-colored series names this point's color.
        color: ownString(d, 'color') ?? chart.getSeriesColorAt(id, pointValue(d)) ?? '#888',
        rising: candleRising(chart, id, d),
        pointed,
      }),
    );
  }

  const data = Object.freeze(sortSnapshots(out, sort));
  setSlot(chart, args.cacheKey, { version, time: args.time, sort, data });

  return data;
}

interface HeaderArgs {
  time: number;
  snapshots: readonly SeriesSnapshot[];
  interval: number;
}

const DAY = 86_400_000;

/** The time of the marker under the pointer, else of the snapshot point nearest to `time`; `time` itself when there is none. */
function nearestPointTime(time: number, snapshots: readonly SeriesSnapshot[]): number {
  // The pointer names the marker: the time of another row's point would change the header on each move.
  const marker = snapshots.find((snapshot) => snapshot.pointed === true);
  if (marker !== undefined) return marker.data.time;

  let nearest = time;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const snapshot of snapshots) {
    const distance = Math.abs(snapshot.data.time - time);
    // A tie goes to the later point, as `findNearest` does, so the sort order can't flip it.
    const tieLoses = distance === bestDistance && snapshot.data.time <= nearest;
    if (distance > bestDistance || tieLoses) continue;

    bestDistance = distance;
    nearest = snapshot.data.time;
  }

  return nearest;
}

/** The time of the point a hover at `time` lists, the one its header names; `null` with no point near. */
export function hoveredPointTime(chart: ChartInstance, time: number): number | null {
  const snapshots = buildHoverSnapshots(chart, { time, cacheKey: 'crosshair' });
  if (snapshots.length === 0) return null;

  return nearestPointTime(time, snapshots);
}

/**
 * The X label of a tooltip / info-bar header at `time` (the crosshair time,
 * or the newest point's). It names the nearest snapshot's point, not the
 * pointer position, so the label matches the values listed under it; a
 * numeric X prints with that value's own decimals.
 */
export function formatHeaderX(chart: ChartInstance, args: HeaderArgs): string {
  const bin = headerBin(args.time, args.snapshots);
  if (bin !== null) return formatBinRange(chart, bin);

  const nearest = nearestPointTime(args.time, args.snapshots);

  return chart.timeScale.formatPointX(nearest, args.interval);
}

/** A point's date, plus its time of day when the data is intraday; off a time axis its X. */
function formatPointLabel(chart: ChartInstance, args: { time: number; interval: number }): string {
  const x = chart.timeScale.formatPointX(args.time, args.interval);
  if (chart.timeScale.getType() !== 'time') return x;

  const date = formatDate(args.time, { locale: chart.timeScale.getLocale(), timeZone: chart.timeScale.getTimeZone() });

  // The built-in label of daily or coarser data is the date again.
  const repeatsDate = args.interval >= DAY && chart.timeScale.getFormat() === null;
  if (repeatsDate) return date;

  return `${date} ${x}`;
}

/**
 * The full tooltip header: on a time axis the point's date, plus its time of
 * day when the data is intraday; elsewhere {@link formatHeaderX}.
 */
export function formatTooltipHeader(chart: ChartInstance, args: HeaderArgs): string {
  const bin = headerBin(args.time, args.snapshots);
  if (bin !== null) return formatBinRange(chart, bin);

  return formatPointLabel(chart, { time: nearestPointTime(args.time, args.snapshots), interval: args.interval });
}

/**
 * The date a Tooltip row names when its point is not the one the header names
 * — a monthly series hovered between two of its points next to a daily one —
 * else `null`. Off a time and a numeric axis always `null`.
 */
export function formatRowTime(chart: ChartInstance, args: HeaderArgs & { snapshot: SeriesSnapshot }): string | null {
  if (chart.timeScale.getType() === 'category') return null;

  const rowTime = args.snapshot.data.time;
  const headerTime = nearestPointTime(args.time, args.snapshots);
  if (rowTime === headerTime) return null;

  // Points a few milliseconds apart print as the header does.
  const label = formatPointLabel(chart, { time: rowTime, interval: args.interval });
  const headerLabel = formatPointLabel(chart, { time: headerTime, interval: args.interval });

  return label === headerLabel ? null : label;
}

/**
 * The formatter for one Tooltip / InfoBar row: `format` when the caller passed
 * one, else {@link formatTooltipNumber} in the series' own style (see
 * `ChartInstance.getValueStyle`).
 */
export function rowFormatter(
  chart: ChartInstance,
  snapshot: SeriesSnapshot,
  format: TooltipFormatter | undefined,
): TooltipFormatter {
  if (format) return format;

  const style = chart.getValueStyle(snapshot.seriesId);
  if (style === null) {
    return chart.hasOnlyWholeValues(snapshot.seriesId) ? formatWholeTooltipValue : formatTooltipValue;
  }

  return (value, field) => formatTooltipNumber(value, field, style);
}

/**
 * The value a line or bar row prints: on a percent stack its share leads, then
 * the value itself ("42.1% · 25.77M"). A histogram row prints its bin's sample
 * count and share ("128 · 12.8%"). A scatter row with a `size` adds it,
 * compact ("64,250.5 · size 1.2K").
 */
export function formatRowValue(snapshot: SeriesSnapshot, format: (value: number) => string): string {
  if (isHistogramBinPoint(snapshot.data)) {
    const share = Number(snapshot.data.share.toFixed(1));

    return `${format(snapshot.data.count)} · ${share}%`;
  }

  const size = scatterPointSize(snapshot.data);
  const sizeText = size === null ? '' : ` · size ${formatSignificant(size, { compactFrom: 1e3 })}`;

  if (isScatterCluster(snapshot.data)) {
    const { count, minValue, maxValue } = snapshot.data;
    const range = minValue === maxValue ? format(minValue) : `${format(minValue)} – ${format(maxValue)}`;

    return `×${count} · ${range}${sizeText}`;
  }

  const value = format(pointValue(snapshot.data));
  if (size !== null) return `${value}${sizeText}`;

  if (snapshot.share === undefined) return value;

  const share = Number(snapshot.share.toFixed(1));

  return `${share}% · ${value}`;
}

/**
 * Snapshot every visible series / layer at its own last point. For
 * multi-layer renderers each layer contributes its own `time`, so ragged
 * streams (layer 1 newer than layer 0) show correctly instead of stalling
 * at the primary layer's timestamp.
 *
 * Cached by `(chart, cacheKey)` + `sort`, invalidated on
 * `chart.getSnapshotVersion()` bump. `time` is not an input, so the slot is
 * stored with `time: null`.
 */
export function buildLastSnapshots(chart: ChartInstance, args: BuildLastSnapshotsArgs): readonly SeriesSnapshot[] {
  const sort = args.sort ?? 'none';
  const version = chart.getSnapshotVersion();
  const cached = getSlot(chart, args.cacheKey);
  if (cached && cached.version === version && cached.time === null && cached.sort === sort) {
    return cached.data;
  }

  const out: SeriesSnapshot[] = [];
  for (const id of chart.getSeriesIds()) {
    if (!chart.isSeriesVisible(id)) continue;

    const layerLasts = chart.getLayerLastSnapshots(id);
    if (layerLasts) {
      for (const l of layerLasts) {
        const point = layerPoint(l);
        if (isGapPoint(point)) continue;

        out.push(
          freezeSnapshot({
            id: `${id}_layer${l.layerIndex}`,
            seriesId: id,
            layerIndex: l.layerIndex,
            label: chart.getLayerLabel(id, l.layerIndex),
            data: point,
            color: l.color,
            share: l.share,
          }),
        );
      }

      continue;
    }

    const d = chart.getLastData(id);
    if (!d || isGapPoint(d)) continue;

    out.push(
      freezeSnapshot({
        id,
        seriesId: id,
        label: chart.getSeriesLabel(id),
        data: d,
        color: chart.getSeriesColor(id) ?? '#888',
        rising: candleRising(chart, id, d),
      }),
    );
  }

  const data = Object.freeze(sortSnapshots(out, sort));
  setSlot(chart, args.cacheKey, { version, time: null, sort, data });

  return data;
}
