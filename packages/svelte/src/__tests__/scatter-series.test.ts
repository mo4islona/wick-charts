import { render } from '@testing-library/svelte';
import type { ChartInstance, ScatterData, ScatterPointInput } from '@wick-charts/core';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import ScatterSeriesHarness from './ScatterSeriesHarness.svelte';

const trades: ScatterPointInput[] = [
  { time: 1, value: 10, size: 2 },
  { time: 2, value: 12, size: 5 },
  { time: 2, value: 14, size: 1 },
];

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await tick();
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));
  }
}

function installSizePatch(width = 800, height = 400): () => void {
  const origRect = HTMLDivElement.prototype.getBoundingClientRect;
  HTMLDivElement.prototype.getBoundingClientRect = function patched() {
    const r = origRect.call(this);
    if (r.width > 0 && r.height > 0) return r;

    return { x: 0, y: 0, top: 0, left: 0, bottom: height, right: width, width, height, toJSON: () => ({}) } as DOMRect;
  };
  const origWidthDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
  const origHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => width });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => height });

  return () => {
    HTMLDivElement.prototype.getBoundingClientRect = origRect;
    if (origWidthDesc) {
      Object.defineProperty(HTMLElement.prototype, 'clientWidth', origWidthDesc);
    } else {
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientWidth;
    }
    if (origHeightDesc) {
      Object.defineProperty(HTMLElement.prototype, 'clientHeight', origHeightDesc);
    } else {
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientHeight;
    }
  };
}

function mountScatter(data: ScatterData) {
  let captured: ChartInstance | null = null;
  const view = render(ScatterSeriesHarness, {
    props: {
      data,
      onChart: (c: ChartInstance) => {
        captured = c;
      },
    },
  });

  const chart = (): ChartInstance => {
    if (!captured) throw new Error('probe did not run');

    return captured;
  };

  return { ...view, chart };
}

describe('Svelte <ScatterSeries>', () => {
  let restore: () => void;

  beforeEach(() => {
    restore = installSizePatch();
  });

  afterEach(() => {
    restore();
  });

  it('mounts a scatter series with every point', async () => {
    const { chart, unmount } = mountScatter(trades);
    await settle();

    expect(chart().getSeriesIds()).toContain('trades');
    expect(chart().getLastData('trades')).toMatchObject({ time: 2, value: 14 });

    unmount();
  });

  it('syncs appended points through the reactive block', async () => {
    const { chart, rerender, unmount } = mountScatter(trades);
    await settle();

    await rerender({ data: [...trades, { time: 3, value: 9, size: 4 }] });
    await settle();

    expect(chart().getLastData('trades')).toMatchObject({ time: 3, value: 9 });

    unmount();
  });

  it('takes the series label and color from a named layer', async () => {
    const { chart, unmount } = mountScatter({ label: 'Fills', color: '#abcdef', data: trades });
    await settle();

    expect(chart().getSeriesLabel('trades')).toBe('Fills');
    expect(chart().getSeriesColor('trades')).toBe('#abcdef');

    unmount();
  });

  it('removes the series when the component unmounts', async () => {
    const { chart, rerender, unmount } = mountScatter(trades);
    await settle();

    await rerender({ show: false });
    await settle();

    expect(chart().getSeriesIds()).not.toContain('trades');

    unmount();
  });
});
