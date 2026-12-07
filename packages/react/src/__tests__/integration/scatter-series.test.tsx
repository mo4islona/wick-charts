import { CandlestickSeries, ScatterSeries, Tooltip } from '@wick-charts/react';
import { afterEach, describe, expect, it } from 'vitest';

import { mountChart } from '../helpers/mount-chart';

const T0 = 1_700_000_000_000;
const STEP = 60_000;

const candles = Array.from({ length: 12 }, (_, i) => ({
  time: T0 + i * STEP,
  open: 100,
  high: 106,
  low: 94,
  close: i % 2 === 0 ? 103 : 97,
}));

const trades = [
  { time: T0 + 3 * STEP, value: 104, size: 5, label: 'Buy 5', color: '#0a0' },
  { time: T0 + 3 * STEP, value: 96, size: 2, label: 'Sell 2', color: '#a00' },
  { time: T0 + 7 * STEP, value: 100, size: 1 },
];

function floatingTooltip(root: HTMLElement): HTMLElement | null {
  for (const el of root.querySelectorAll<HTMLElement>('div')) {
    if (el.style.position === 'absolute' && el.style.zIndex === '10') return el;
  }

  return null;
}

describe('<ScatterSeries>', () => {
  let mounted: ReturnType<typeof mountChart> | null = null;

  afterEach(() => {
    mounted?.unmount();
    mounted = null;
  });

  it('fills the series again after its id changes', () => {
    mounted = mountChart(<ScatterSeries id="a" data={trades} options={{ introMs: 0 }} />, { width: 800, height: 400 });
    mounted.rerender(<ScatterSeries id="b" data={trades} options={{ introMs: 0 }} />);

    expect(mounted.chart.getSeriesIds()).toEqual(['b']);
    expect(mounted.chart.getDataAtTime('b', T0 + 7 * STEP)).toMatchObject({ value: 100 });
  });

  it('draws one marker per point, both points at a shared time included', () => {
    mounted = mountChart(<ScatterSeries data={trades} options={{ introMs: 0 }} />, { width: 800, height: 400 });

    expect(mounted.chart.getSeriesIds()).toHaveLength(1);
    expect(mounted.mainSpy.countOf('arc')).toBeGreaterThanOrEqual(trades.length);
  });

  it('shows the hovered trade with its label and size next to the candle row', () => {
    mounted = mountChart(
      <>
        <CandlestickSeries data={candles} />
        <ScatterSeries data={{ label: 'Trades', data: trades }} options={{ introMs: 0 }} />
        <Tooltip />
      </>,
      { width: 800, height: 400 },
    );
    mounted.flushScheduler();

    const chart = mounted.chart;
    const x = chart.plotLeft + chart.timeScale.timeToX(T0 + 3 * STEP);
    const y = chart.yScale.valueToY(96);
    mounted.dispatchMouse('mousemove', { clientX: x, clientY: y }, mounted.overlayCanvas);
    mounted.flushScheduler();

    const text = floatingTooltip(mounted.container)?.textContent ?? '';
    expect(text).toContain('Open');
    expect(text).toContain('Sell 2');
    expect(text).toMatch(/96(\.0+)? · size 2/);
    expect(text).not.toContain('Buy 5');
  });

  it('shows a hovered cluster as one row with its count and range', () => {
    const cluster = [
      { time: T0 + 3 * STEP, value: 100, size: 1, label: 'Buy' },
      { time: T0 + 3 * STEP, value: 100.05, size: 2, label: 'Buy' },
      { time: T0 + 3 * STEP, value: 100.1, size: 1, label: 'Buy' },
    ];
    mounted = mountChart(
      <>
        <CandlestickSeries data={candles} />
        <ScatterSeries data={{ label: 'Trades', data: cluster }} options={{ introMs: 0 }} />
        <Tooltip />
      </>,
      { width: 800, height: 400 },
    );
    mounted.flushScheduler();

    const chart = mounted.chart;
    const x = chart.plotLeft + chart.timeScale.timeToX(T0 + 3 * STEP);
    const y = chart.yScale.valueToY(100.05);
    mounted.dispatchMouse('mousemove', { clientX: x, clientY: y }, mounted.overlayCanvas);
    mounted.flushScheduler();

    const text = floatingTooltip(mounted.container)?.textContent ?? '';
    expect(text).toContain('Buy');
    expect(text).toMatch(/×3 · 100(\.0+)? – 100\.10? · size 4/);
    expect(text).not.toContain('Range');
  });

  it('appends a streamed trade without replacing the series', () => {
    mounted = mountChart(<ScatterSeries id="t" data={trades} options={{ introMs: 0 }} />, { width: 800, height: 400 });
    const next = [...trades, { time: T0 + 7 * STEP, value: 101, size: 3 }];

    mounted.rerender(<ScatterSeries id="t" data={next} options={{ introMs: 0 }} />);
    mounted.flushScheduler();

    expect(mounted.chart.getLastData('t')).toMatchObject({ value: 101 });
    expect(mounted.chart.getVisibleRange()).toBeDefined();
  });

  it('removes the series on unmount', () => {
    mounted = mountChart(<ScatterSeries id="t" data={trades} />, { width: 800, height: 400 });
    expect(mounted.chart.getSeriesIds()).toContain('t');

    mounted.rerender(null);

    expect(mounted.chart.getSeriesIds()).not.toContain('t');
  });
});
