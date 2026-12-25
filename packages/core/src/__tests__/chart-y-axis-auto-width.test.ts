// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { spring } from '../animation/spring';
import { ChartInstance } from '../chart';
import type { ChartOptions } from '../chart/options';
import type { TimePoint } from '../types';
import { installRaf, makeChartContainer } from './helpers/fake-raf';

const INTERVAL = 60_000;
const START = 1_000_000;
// The recording canvas measures 6 px per character; a label keeps 8 px to the edge and 8 px to the plot.
const CHAR_PX = 6;
const LABEL_PADDING = 16;

function series(values: number[]): TimePoint[] {
  return values.map((value, i) => ({ time: START + i * INTERVAL, value }));
}

function columnFor(label: string): number {
  return label.length * CHAR_PX + LABEL_PADDING;
}

function box(args: { left: number; width: number }): DOMRect {
  const { left, width } = args;

  return { x: left, y: 0, left, top: 0, width, height: 20, right: left + width, bottom: 20, toJSON: () => ({}) };
}

describe('ChartInstance auto Y-axis width', () => {
  let raf: ReturnType<typeof installRaf>;
  let container: HTMLElement;
  let chart: ChartInstance;

  function makeChart(options: ChartOptions = {}): ChartInstance {
    container = makeChartContainer();
    chart = new ChartInstance(container, { interactive: false, animations: false, ...options });

    return chart;
  }

  /** The widest tick label the default axis shows now. */
  function widestLabel(): string {
    const labels = chart.yScale.niceTickValues().map((value) => chart.yScale.formatTick(value));

    return labels.reduce((widest, label) => (label.length > widest.length ? label : widest), '');
  }

  /** Move the fake clock forward by `ms`, one 16 ms frame at a time. */
  function advance(ms: number): void {
    for (let elapsed = 0; elapsed < ms; elapsed += 16) {
      raf.step();
    }
  }

  beforeEach(() => {
    raf = installRaf();
  });

  afterEach(() => {
    chart.destroy();
    container.remove();
    raf.uninstall();
    vi.restoreAllMocks();
  });

  it('keeps the 55 px column until the first ticks exist', () => {
    makeChart();

    expect(chart.yAxisWidth).toBe(55);
  });

  it('fits the column to the widest tick label', () => {
    makeChart();
    const id = chart.addSeries('line');
    chart.setSeriesData(id, series([10, 40, 70, 100]));
    raf.flush();

    expect(widestLabel()).toBe('100');
    expect(chart.yAxisWidth).toBe(columnFor('100'));
    expect(chart.getLayout().chartArea.width).toBe(800 - columnFor('100'));
  });

  it('widens at once for a streamed point and keeps the width when the labels narrow', () => {
    makeChart();
    const id = chart.addSeries('line');
    chart.setSeriesData(id, series(Array.from({ length: 40 }, (_, i) => 10 + (i % 5))));
    raf.flush();
    const narrow = chart.yAxisWidth;

    chart.appendData(id, { time: START + 40 * INTERVAL, value: 25_000 });
    raf.flush();
    const wide = chart.yAxisWidth;
    expect(wide).toBeGreaterThan(narrow);
    expect(wide).toBe(columnFor(widestLabel()));

    // The view leaves the wide point: the labels narrow, the column holds.
    chart.setVisibleRange({ from: START, to: START + 20 * INTERVAL });
    raf.flush();
    expect(columnFor(widestLabel())).toBeLessThan(wide);
    expect(chart.yAxisWidth).toBe(wide);
  });

  it('narrows once the data is replaced', () => {
    makeChart();
    const id = chart.addSeries('line');
    chart.setSeriesData(id, series([1_000, 40_000, 70_000]));
    raf.flush();
    const wide = chart.yAxisWidth;

    chart.setSeriesData(id, series([1, 4, 7]));
    raf.flush();

    expect(chart.yAxisWidth).toBeLessThan(wide);
    expect(chart.yAxisWidth).toBe(columnFor(widestLabel()));
  });

  it('narrows when a new format shortens the labels', () => {
    makeChart();
    const id = chart.addSeries('line');
    chart.setSeriesData(id, series([10, 40, 70, 100]));
    raf.flush();

    chart.setYAxisFormat({ format: () => '1' });
    raf.flush();

    expect(chart.yAxisWidth).toBe(columnFor('1'));
  });

  it('keeps a fixed width', () => {
    makeChart({ axis: { y: { width: 70 } } });
    const id = chart.addSeries('line');
    chart.setSeriesData(id, series([10, 40, 70, 100]));
    raf.flush();

    expect(chart.yAxisWidth).toBe(70);
  });

  it('fits each named scale column to its own labels', () => {
    makeChart({ scales: { rsi: { position: 'left' } } });
    const price = chart.addSeries('line');
    const rsi = chart.addSeries('line', { scale: 'rsi' });
    chart.setSeriesData(price, series([10_000, 40_000, 70_000]));
    chart.setSeriesData(rsi, series([1, 4, 7]));
    raf.flush();

    const rsiScale = chart.getYScale('rsi');
    const rsiLabels = rsiScale.niceTickValues().map((value) => rsiScale.formatTick(value));
    const rsiWidest = Math.max(...rsiLabels.map((label) => label.length));

    expect(chart.getAxisColumnWidth('right')).toBe(columnFor(widestLabel()));
    expect(chart.getAxisColumnWidth('left')).toBe(rsiWidest * CHAR_PX + LABEL_PADDING);
    expect(chart.plotLeft).toBe(chart.getAxisColumnWidth('left'));
  });

  it('widens to hold a value badge registered with fitColumn, and narrows once it leaves', async () => {
    makeChart();
    const id = chart.addSeries('line');
    chart.setSeriesData(id, series([1, 4, 7]));
    raf.flush();
    const labelsOnly = chart.yAxisWidth;

    // A badge pinned 4 px from the right edge, 70 px wide: it reaches 74 px into the chart.
    const badge = document.createElement('div');
    container.appendChild(badge);
    badge.getBoundingClientRect = () => box({ left: 800 - 74, width: 70 });
    const cover = chart.coverAxisLabels(badge, { fitColumn: true });
    await Promise.resolve();
    raf.flush();

    expect(chart.yAxisWidth).toBe(74);

    cover.remove();
    await Promise.resolve();
    raf.flush();

    expect(chart.yAxisWidth).toBe(labelsOnly);
  });

  it('narrows after a data replace once the badge collapses its held digits', async () => {
    makeChart();
    const id = chart.addSeries('line');
    chart.setSeriesData(id, series([1, 4, 7]));
    raf.flush();

    let reach = 120;
    const badge = document.createElement('div');
    container.appendChild(badge);
    badge.getBoundingClientRect = () => box({ left: 800 - reach, width: reach - 4 });
    const cover = chart.coverAxisLabels(badge, { fitColumn: true });
    await Promise.resolve();
    raf.flush();
    expect(chart.yAxisWidth).toBe(120);

    // Y rests while the badge still holds the old digits' width.
    chart.setSeriesData(id, series([2, 5, 8]));
    raf.flush();
    expect(chart.yAxisWidth).toBe(120);

    // The badge collapses after its 1 s shrink delay.
    advance(1200);
    reach = 40;
    cover.update();
    await Promise.resolve();
    raf.flush();

    expect(chart.yAxisWidth).toBe(Math.max(columnFor(widestLabel()), 40));
  });

  it('keeps the width when a badge narrows without a shrink request', async () => {
    makeChart();
    const id = chart.addSeries('line');
    chart.setSeriesData(id, series([1, 4, 7]));
    raf.flush();

    let reach = 120;
    const badge = document.createElement('div');
    container.appendChild(badge);
    badge.getBoundingClientRect = () => box({ left: 800 - reach, width: reach - 4 });
    const cover = chart.coverAxisLabels(badge, { fitColumn: true });
    await Promise.resolve();
    raf.flush();

    advance(3000);
    reach = 40;
    cover.update();
    await Promise.resolve();
    raf.flush();

    expect(chart.yAxisWidth).toBe(120);
  });

  it('ignores a cover registered without fitColumn', async () => {
    makeChart();
    const id = chart.addSeries('line');
    chart.setSeriesData(id, series([1, 4, 7]));
    raf.flush();
    const labelsOnly = chart.yAxisWidth;

    const pill = document.createElement('div');
    container.appendChild(pill);
    pill.getBoundingClientRect = () => box({ left: 800 - 120, width: 120 });
    chart.coverAxisLabels(pill);
    await Promise.resolve();
    raf.flush();

    expect(chart.yAxisWidth).toBe(labelsOnly);
  });

  it('emits viewportChange when the column moves, so DOM axes re-read the layout', () => {
    makeChart();
    const id = chart.addSeries('line');
    const onViewport = vi.fn();
    chart.on('viewportChange', onViewport);

    chart.setSeriesData(id, series([10, 40, 70, 100]));
    raf.flush();

    expect(chart.yAxisWidth).not.toBe(55);
    expect(onViewport).toHaveBeenCalled();
  });

  describe('on a toggle', () => {
    function widths(ms: number): number[] {
      const result: number[] = [];
      for (let elapsed = 0; elapsed < ms; elapsed += 16) {
        raf.step();
        result.push(chart.yAxisWidth);
      }

      return result;
    }

    function largestStep(from: number, frames: number[]): number {
      return Math.max(...frames.map((width, i) => Math.abs(width - (i === 0 ? from : frames[i - 1]))));
    }

    function mountLayers(options: ChartOptions = {}): string {
      makeChart({ animations: true, ...options });
      const id = chart.addSeries('line', { layers: 2 });
      chart.setSeriesData(id, series([1_300_000, 1_400_000, 1_350_000]), 0);
      chart.setSeriesData(id, series([1, 4, 7]), 1);
      chart.setYAxisFormat({ format: (value) => `${Math.round(value)} r/s` });
      advance(3000);

      return id;
    }

    it('narrows with Y in small steps, then holds the width of the settled labels', () => {
      const id = mountLayers();
      const wide = chart.yAxisWidth;

      chart.setLayerVisible(id, 0, false);
      const frames = widths(1500);
      const narrow = columnFor(widestLabel());

      expect(wide - narrow).toBeGreaterThan(30);
      expect(frames.at(-1)).toBe(narrow);
      expect(largestStep(wide, frames)).toBeLessThan((wide - narrow) / 4);
      expect(frames.every((width, i) => i === 0 || width <= frames[i - 1])).toBe(true);
    });

    it('widens with Y in small steps', () => {
      const id = mountLayers();
      const wide = chart.yAxisWidth;
      chart.setLayerVisible(id, 0, false);
      advance(1500);
      const narrow = chart.yAxisWidth;

      chart.setLayerVisible(id, 0, true);
      const frames = widths(1500);

      expect(frames.at(-1)).toBe(wide);
      expect(largestStep(narrow, frames)).toBeLessThan((wide - narrow) / 4);
      expect(frames.every((width, i) => i === 0 || width >= frames[i - 1])).toBe(true);
    });

    it('turns back from the current width when a second toggle interrupts the first', () => {
      const id = mountLayers();
      const wide = chart.yAxisWidth;
      chart.setLayerVisible(id, 0, false);
      const midway = widths(130).at(-1) ?? 0;
      expect(midway).toBeLessThan(wide);

      chart.setLayerVisible(id, 0, true);
      const frames = widths(1500);

      expect(frames.at(-1)).toBe(wide);
      expect(Math.min(...frames)).toBeGreaterThanOrEqual(midway - 1);
      expect(largestStep(midway, frames)).toBeLessThan(wide / 4);
    });

    it('does not narrow past a badge in the column', async () => {
      const id = mountLayers();
      const badge = document.createElement('div');
      container.appendChild(badge);
      badge.getBoundingClientRect = () => box({ left: 800 - 74, width: 70 });
      chart.coverAxisLabels(badge, { fitColumn: true });
      await Promise.resolve();
      advance(100);

      chart.setLayerVisible(id, 0, false);
      const frames = widths(1500);

      expect(columnFor(widestLabel())).toBeLessThan(74);
      expect(Math.min(...frames)).toBe(74);
      expect(frames.at(-1)).toBe(74);
    });

    it('holds a badge that grows during the ease', async () => {
      const id = mountLayers();
      chart.setLayerVisible(id, 0, false);
      advance(1500);

      let reach = 20;
      const badge = document.createElement('div');
      container.appendChild(badge);
      badge.getBoundingClientRect = () => box({ left: 800 - reach, width: reach });
      const cover = chart.coverAxisLabels(badge, { fitColumn: true });
      await Promise.resolve();
      raf.step();

      chart.setLayerVisible(id, 0, true);
      advance(100);
      reach = 150.4;
      cover.update();
      await Promise.resolve();
      const frames = widths(1500);

      expect(Math.min(...frames)).toBe(151);
    });

    it('eases to the width of a format set during the ease', () => {
      const id = mountLayers();
      chart.setLayerVisible(id, 0, false);
      const midway = widths(100).at(-1) ?? 0;

      chart.setYAxisFormat({ format: (value) => `${Math.round(value)} requests per second` });
      const frames = widths(1500);
      const settled = columnFor(widestLabel());

      expect(frames.at(-1)).toBe(settled);
      expect(largestStep(midway, frames)).toBeLessThan((settled - midway) / 2);
    });

    it('widens for each streamed high after the toggle', () => {
      makeChart({ animations: { axis: { y: { curve: spring() } } } });
      const id = chart.addSeries('line', { layers: 2 });
      chart.setSeriesData(id, series([1, 4, 7]), 0);
      chart.setSeriesData(id, series([10, 40, 70]), 1);
      chart.setYAxisFormat({ format: (value) => String(Math.round(value)) });
      advance(3000);

      chart.setLayerVisible(id, 1, false);
      const short: number[] = [];
      for (let i = 0; i < 60; i++) {
        chart.appendData(id, { time: START + (3 + i) * INTERVAL, value: 10 * 1.3 ** i }, 0);
        raf.step();
        // The toggle lock keeps the stream off Y for its first frames.
        if (i > 30) short.push(columnFor(widestLabel()) - chart.yAxisWidth);
      }

      expect(widestLabel().length).toBeGreaterThan(4);
      expect(Math.max(...short)).toBeLessThanOrEqual(0);
    });

    it('eases the column of a named scale on its own range', () => {
      makeChart({ animations: true, scales: { rate: { position: 'left' } } });
      const price = chart.addSeries('line');
      const rate = chart.addSeries('line', { layers: 2, scale: 'rate' });
      chart.setSeriesData(price, series([10, 40, 70]));
      chart.setSeriesData(rate, series([1_300, 1_400, 1_350]), 0);
      chart.setSeriesData(rate, series([1, 4, 7]), 1);
      advance(3000);
      const price0 = chart.getAxisColumnWidth('right');
      const wide = chart.getAxisColumnWidth('left');

      chart.setLayerVisible(rate, 0, false);
      advance(130);
      const midway = chart.getAxisColumnWidth('left');
      advance(1500);
      const narrow = chart.getAxisColumnWidth('left');

      expect(midway).toBeLessThan(wide);
      expect(midway).toBeGreaterThan(narrow);
      expect(chart.getAxisColumnWidth('right')).toBe(price0);
    });

    it('narrows at once without a toggle animation', () => {
      const id = mountLayers({ animations: false });

      chart.setLayerVisible(id, 0, false);
      raf.flush();

      expect(chart.yAxisWidth).toBe(columnFor(widestLabel()));
    });
  });
});
