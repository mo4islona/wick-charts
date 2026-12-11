import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChartInstance } from '../chart';
import { EMPTY_SCATTER_SYNC_STATE, syncScatterData } from '../data/scatter-sync';
import { CandlestickSeriesDef } from '../series/candlestick';
import { LineRenderer, LineSeriesDef } from '../series/line';
import { ScatterSeriesDef } from '../series/scatter';
import { type SeriesSnapshot, buildHoverSnapshots, formatRowValue, formatTooltipHeader } from '../snapshots';
import { resolveCandlestickBodyColor } from '../theme/resolve';
import type { ScatterPointInput } from '../types';
import { installRaf, makeChartContainer } from './helpers/fake-raf';

const T0 = 1_700_000_000_000;
const MINUTE = 60_000;

const TRADES: ScatterPointInput[] = [
  { time: T0 + MINUTE, value: 101, size: 2, label: 'buy', color: '#0a0' },
  { time: T0 + 2 * MINUTE, value: 99, size: 8, label: 'sell', color: '#a00' },
  { time: T0 + 2 * MINUTE, value: 103, size: 1 },
  { time: T0 + 4 * MINUTE, value: 100, size: 4 },
];

function pointerMove(container: HTMLElement, offsetX: number, offsetY: number): void {
  const canvases = container.querySelectorAll('canvas');
  const overlay = canvases[canvases.length - 1];
  const event = new MouseEvent('mousemove', { bubbles: true, clientX: offsetX, clientY: offsetY });
  Object.defineProperty(event, 'offsetX', { value: offsetX });
  Object.defineProperty(event, 'offsetY', { value: offsetY });
  overlay.dispatchEvent(event);
}

describe('ChartInstance — scatter series', () => {
  let raf: ReturnType<typeof installRaf>;
  let container: HTMLElement;
  let chart: ChartInstance;

  beforeEach(() => {
    raf = installRaf();
    container = makeChartContainer();
    chart = new ChartInstance(container, { animations: false });
  });

  afterEach(() => {
    chart.destroy();
    container.remove();
    raf.uninstall();
  });

  /** Move the pointer onto a point's marker, in container CSS px. */
  function hover(point: { time: number; value: number }): void {
    const x = chart.plotLeft + chart.timeScale.timeToX(point.time);
    const y = chart.yScale.valueToY(point.value);
    pointerMove(container, x, y);
  }

  it('lists the hovered marker in the hover snapshots, with its own label and color', () => {
    const id = chart.addSeries(ScatterSeriesDef, { label: 'Trades' });
    chart.setSeriesData(id, TRADES);
    raf.flush(10);

    hover({ time: T0 + 2 * MINUTE, value: 99 });

    const crosshair = chart.getCrosshairPosition();
    const snapshots = buildHoverSnapshots(chart, { time: crosshair?.time ?? 0, cacheKey: 'test' });
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0].label).toBe('sell');
    expect(snapshots[0].color).toBe('#a00');
    expect(snapshots[0].data).toMatchObject({ time: T0 + 2 * MINUTE, value: 99, size: 8 });
    expect(formatRowValue(snapshots[0], (value) => String(value))).toBe('99 · size 8');
  });

  it('names the hovered marker in the tooltip header, not a nearer point of another series', () => {
    const line: SeriesSnapshot = { id: 'line', seriesId: 'line', data: { time: T0, value: 1 }, color: '#888' };
    const marker: SeriesSnapshot = {
      id: 'trades',
      seriesId: 'trades',
      data: { time: T0 + 5 * MINUTE, value: 2 },
      color: '#0a0',
      pointed: true,
    };

    const header = formatTooltipHeader(chart, { time: T0, snapshots: [line, marker], interval: MINUTE });

    expect(header).toBe(formatTooltipHeader(chart, { time: T0 + 5 * MINUTE, snapshots: [marker], interval: MINUTE }));
    expect(header).not.toBe(formatTooltipHeader(chart, { time: T0, snapshots: [line], interval: MINUTE }));
  });

  it('draws no crosshair dot of another series while a marker is hovered', () => {
    const lineId = chart.addSeries(LineSeriesDef);
    chart.setSeriesData(
      lineId,
      [0, 1, 2, 3, 4].map((i) => ({ time: T0 + i * MINUTE, value: 100 })),
    );
    const id = chart.addSeries(ScatterSeriesDef);
    chart.setSeriesData(id, TRADES);
    raf.flush(10);
    const overlay = vi.spyOn(LineRenderer.prototype, 'drawOverlay');
    const lastDots = () => overlay.mock.lastCall?.[0].crosshairDots;

    hover({ time: T0 + 4 * MINUTE, value: 105 });
    raf.flush(2);
    expect(lastDots()).toBe(true);

    hover({ time: T0 + 4 * MINUTE, value: 100 });
    raf.flush(2);
    expect(lastDots()).toBe(false);
    // The line keeps the position for its own hover.
    expect(overlay.mock.lastCall?.[0].crosshair).not.toBeNull();
  });

  it('lists a hovered cluster as one row with its count, range and total size', () => {
    const id = chart.addSeries(ScatterSeriesDef, { label: 'Trades' });
    chart.setSeriesData(id, [
      { time: T0 + 2 * MINUTE, value: 100, size: 1, label: 'Buy' },
      { time: T0 + 2 * MINUTE, value: 100.01, size: 4, label: 'Buy' },
      { time: T0 + 2 * MINUTE, value: 100.02, size: 1, label: 'Buy' },
      { time: T0 + 4 * MINUTE, value: 110, size: 1 },
    ]);
    raf.flush(10);

    hover({ time: T0 + 2 * MINUTE, value: 100.01 });

    const crosshair = chart.getCrosshairPosition();
    const snapshots = buildHoverSnapshots(chart, { time: crosshair?.time ?? 0, cacheKey: 'test' });
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0].label).toBe('Buy');
    expect(formatRowValue(snapshots[0], (value) => value.toFixed(2))).toBe('×3 · 100.00 – 100.02 · size 6');
  });

  it('lists no scatter row while the pointer is off every marker', () => {
    const id = chart.addSeries(ScatterSeriesDef);
    chart.setSeriesData(id, TRADES);
    raf.flush(10);

    hover({ time: T0 + 3 * MINUTE, value: 101 });

    const crosshair = chart.getCrosshairPosition();
    expect(buildHoverSnapshots(chart, { time: crosshair?.time ?? 0, cacheKey: 'test' })).toHaveLength(0);
  });

  it('refreshes cached snapshots when the hovered marker changes', () => {
    const id = chart.addSeries(ScatterSeriesDef);
    chart.setSeriesData(id, TRADES);
    raf.flush(10);
    const onOverlay = vi.fn();
    chart.on('overlayChange', onOverlay);

    hover({ time: T0 + 2 * MINUTE, value: 99 });
    const before = chart.getSnapshotVersion();
    hover({ time: T0 + 2 * MINUTE, value: 103 });

    expect(chart.getSnapshotVersion()).toBeGreaterThan(before);
    expect(onOverlay).toHaveBeenCalled();
    const snapshots = buildHoverSnapshots(chart, { time: T0 + 2 * MINUTE, cacheKey: 'test' });
    expect(snapshots[0].data).toMatchObject({ value: 103 });
  });

  it('reports the marker under a click as the spatial hit', () => {
    const id = chart.addSeries(ScatterSeriesDef);
    chart.setSeriesData(id, TRADES);
    raf.flush(10);
    const onClick = vi.fn();
    chart.on('pointClick', onClick);

    const x = chart.plotLeft + chart.timeScale.timeToX(T0 + 4 * MINUTE);
    const y = chart.yScale.valueToY(100);
    const canvases = container.querySelectorAll('canvas');
    const event = new MouseEvent('click', { bubbles: true, clientX: x, clientY: y });
    Object.defineProperty(event, 'offsetX', { value: x });
    Object.defineProperty(event, 'offsetY', { value: y });
    canvases[canvases.length - 1].dispatchEvent(event);

    expect(onClick).toHaveBeenCalledWith(expect.objectContaining({ spatialHit: { seriesId: id, index: 3 } }));
  });

  it('draws over a candlestick series mounted before it', () => {
    const candles = chart.addSeries(CandlestickSeriesDef);
    chart.setSeriesData(
      candles,
      Array.from({ length: 6 }, (_, i) => ({ time: T0 + i * MINUTE, open: 100, high: 104, low: 96, close: 102 })),
    );
    const scatter = chart.addSeries(ScatterSeriesDef, { color: '#123456' });
    chart.setSeriesData(scatter, TRADES);
    const main = container.querySelector('canvas')?.__spy;
    main?.reset();
    chart.setSeriesData(scatter, TRADES.slice());
    raf.flush(10);

    const upBody = resolveCandlestickBodyColor(chart.getTheme().candlestick.up.body);
    const calls = main?.calls ?? [];
    const isCandle = (call: (typeof calls)[number]) => call.method === 'fillRect' && call.fillStyle === upBody;
    let lastArc = -1;
    for (let i = 0; i < calls.length; i++) {
      if (calls[i].method === 'arc') lastArc = i;
    }

    expect(lastArc).toBeGreaterThan(0);
    expect(calls.slice(0, lastArc).some(isCandle)).toBe(true);
    expect(calls.slice(lastArc).some(isCandle)).toBe(false);
  });

  it('includes every marker value in the Y fit', () => {
    const id = chart.addSeries(ScatterSeriesDef);
    chart.setSeriesData(id, TRADES);
    raf.flush(10);

    const range = chart.getYRange();
    expect(range.min).toBeLessThanOrEqual(99);
    expect(range.max).toBeGreaterThanOrEqual(103);
  });
});

describe('syncScatterData', () => {
  let raf: ReturnType<typeof installRaf>;
  let container: HTMLElement;
  let chart: ChartInstance;

  beforeEach(() => {
    raf = installRaf();
    container = makeChartContainer();
    chart = new ChartInstance(container, { animations: false });
  });

  afterEach(() => {
    chart.destroy();
    container.remove();
    raf.uninstall();
  });

  it('appends new points, also at a time already present', () => {
    const id = chart.addSeries(ScatterSeriesDef);
    const state = syncScatterData({ chart, id, data: TRADES, prev: EMPTY_SCATTER_SYNC_STATE });
    const setData = vi.spyOn(chart, 'setSeriesData');
    const append = vi.spyOn(chart, 'appendData');

    const next = [...TRADES, { time: T0 + 4 * MINUTE, value: 102 }];
    syncScatterData({ chart, id, data: next, prev: state });

    expect(setData).not.toHaveBeenCalled();
    expect(append).toHaveBeenCalledTimes(1);
    expect(chart.getVisibleRange()).toBeDefined();
  });

  it('slides a rolling window with appendData and keepLast', () => {
    const id = chart.addSeries(ScatterSeriesDef);
    const state = syncScatterData({ chart, id, data: TRADES, prev: EMPTY_SCATTER_SYNC_STATE });
    const setData = vi.spyOn(chart, 'setSeriesData');
    const keepLast = vi.spyOn(chart, 'keepLast');

    const next = [...TRADES.slice(1), { time: T0 + 5 * MINUTE, value: 98 }];
    syncScatterData({ chart, id, data: next, prev: state });

    expect(setData).not.toHaveBeenCalled();
    expect(keepLast).toHaveBeenCalledWith(id, next.length);
  });

  it('replaces the data when a new point is older than a dropped one', () => {
    const id = chart.addSeries(ScatterSeriesDef);
    const older = [
      { time: T0 + 20 * MINUTE, value: 1 },
      { time: T0 + 30 * MINUTE, value: 2 },
    ];
    const state = syncScatterData({ chart, id, data: older, prev: EMPTY_SCATTER_SYNC_STATE });
    const setData = vi.spyOn(chart, 'setSeriesData');

    const next = [{ time: T0 + 10 * MINUTE, value: 3 }];
    syncScatterData({ chart, id, data: next, prev: state });

    expect(setData).toHaveBeenCalledWith(id, next);
    expect(chart.getDataAtTime(id, T0 + 30 * MINUTE)).toBeNull();
  });

  it('replaces the data when the new points share none with the old', () => {
    const id = chart.addSeries(ScatterSeriesDef);
    const state = syncScatterData({
      chart,
      id,
      data: [{ time: T0 + 20 * MINUTE, value: 1, size: 100 }],
      prev: EMPTY_SCATTER_SYNC_STATE,
    });
    const setData = vi.spyOn(chart, 'setSeriesData');

    const next = [{ time: T0 + 30 * MINUTE, value: 2, size: 1 }];
    syncScatterData({ chart, id, data: next, prev: state });

    expect(setData).toHaveBeenCalledWith(id, next);
  });

  it('reads a point by time for an annotation, and the hovered marker for the tooltip', () => {
    const id = chart.addSeries(ScatterSeriesDef, { introMs: 0, entryMs: 0 });
    chart.setSeriesData(id, TRADES);
    raf.flush();

    expect(chart.getDataAtTime(id, T0 + 4 * MINUTE)).toMatchObject({ value: 100 });
    expect(chart.hoversByPosition(id)).toBe(true);
    expect(chart.getHoveredData(id)).toBeNull();
  });

  it('takes scatter points and options through the imperative API', () => {
    const id = chart.addSeries(ScatterSeriesDef);
    chart.appendData(id, { time: T0 + MINUTE, value: 101, size: 3, shape: 'square' });
    chart.updateSeriesOptions(id, { radius: 8, cluster: false });

    expect(chart.getDataAtTime(id, T0 + MINUTE)).toMatchObject({ value: 101, size: 3 });
  });

  it('replaces the data when a kept point changed', () => {
    const id = chart.addSeries(ScatterSeriesDef);
    const state = syncScatterData({ chart, id, data: TRADES, prev: EMPTY_SCATTER_SYNC_STATE });
    const setData = vi.spyOn(chart, 'setSeriesData');

    const next = TRADES.map((point, i) => (i === 1 ? { ...point, value: 50 } : point));
    syncScatterData({ chart, id, data: next, prev: state });

    expect(setData).toHaveBeenCalledWith(id, next);
  });

  it('carries the series label and color from a named layer', () => {
    const id = chart.addSeries(ScatterSeriesDef);
    syncScatterData({
      chart,
      id,
      data: { label: 'Fills', color: '#abcdef', data: TRADES },
      prev: EMPTY_SCATTER_SYNC_STATE,
    });

    expect(chart.getSeriesLabel(id)).toBe('Fills');
    expect(chart.getSeriesColor(id)).toBe('#abcdef');
  });
});
