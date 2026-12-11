import type { ReactElement } from 'react';

import { act } from '@testing-library/react';
import { ChartInstance } from '@wick-charts/core';
import { Crosshair, LineSeries } from '@wick-charts/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { mountChart } from '../helpers/mount-chart';

const DATA: [Array<{ time: number; value: number }>] = [
  [
    { time: 1, value: 10 },
    { time: 2, value: 30 },
    { time: 3, value: 50 },
    { time: 4, value: 70 },
    { time: 5, value: 90 },
  ],
];

/** The time pill is centred on the pointer, clamped inside the chart, and half down from its bottom anchor. */
function isTimePill(el: HTMLElement): boolean {
  return el.style.transform.startsWith('translate(clamp(') && el.style.transform.endsWith(', 50%)');
}

function getCrosshairBadges(mounted: ReturnType<typeof mountChart>): HTMLElement[] {
  const overlay = mounted.container.querySelector('[data-chart-series-overlay]') as HTMLElement | null;
  if (!overlay) return [];

  return Array.from(overlay.querySelectorAll<HTMLElement>('div')).filter(
    (el) => el.style.transform === 'translateY(-50%)' || isTimePill(el),
  );
}

/** Count the crosshair attaches and detaches of every chart. */
function spyAttach(): { attach: ReturnType<typeof vi.fn>; detach: ReturnType<typeof vi.fn> } {
  const original = ChartInstance.prototype.attachCrosshair;
  const attach = vi.fn();
  const detach = vi.fn();
  vi.spyOn(ChartInstance.prototype, 'attachCrosshair').mockImplementation(function (this: ChartInstance) {
    attach();
    const off = original.call(this);

    return () => {
      detach();
      off();
    };
  });

  return { attach, detach };
}

describe('<Crosshair>', () => {
  let mounted: ReturnType<typeof mountChart> | null = null;

  afterEach(() => {
    mounted?.unmount();
    mounted = null;
    vi.restoreAllMocks();
  });

  it('attaches to the chart while mounted, so the chart draws the crosshair lines', () => {
    const { attach, detach } = spyAttach();
    mounted = mountChart(
      <>
        <LineSeries data={DATA} />
        <Crosshair />
      </>,
      { width: 400, height: 240 },
    );
    expect(attach).toHaveBeenCalledTimes(1);

    mounted.unmount();
    mounted = null;
    expect(detach).toHaveBeenCalledTimes(1);
  });

  it('draws the crosshair lines on a hover only when it is mounted', () => {
    /** The dashed hairlines of a hover, as the overlay canvas records them. */
    const hairlines = (children: ReactElement): number => {
      mounted = mountChart(children, { width: 400, height: 240 });
      mounted.flushScheduler();
      mounted.overlaySpy.reset();
      mounted.dispatchMouse('mousemove', { clientX: 200, clientY: 120 }, mounted.overlayCanvas);
      mounted.flushScheduler();
      const dashes = mounted.overlaySpy.callsOf('setLineDash');
      mounted.unmount();
      mounted = null;

      return dashes.filter((call) => Array.isArray(call.args[0]) && call.args[0].length > 0).length;
    };

    expect(
      hairlines(
        <>
          <LineSeries data={DATA} />
          <Crosshair />
        </>,
      ),
    ).toBeGreaterThan(0);
    expect(hairlines(<LineSeries data={DATA} />)).toBe(0);
  });

  it('renders nothing before any pointer interaction (null position branch)', () => {
    mounted = mountChart(
      <>
        <LineSeries data={DATA} />
        <Crosshair />
      </>,
      { width: 400, height: 240 },
    );

    expect(getCrosshairBadges(mounted)).toHaveLength(0);
  });

  it('mounts the Y- and time-axis labels after a mousemove', () => {
    mounted = mountChart(
      <>
        <LineSeries data={DATA} />
        <Crosshair />
      </>,
      { width: 400, height: 240 },
    );

    mounted.dispatchMouse('mousemove', { clientX: 200, clientY: 120 }, mounted.overlayCanvas);
    mounted.flushScheduler();

    const badges = getCrosshairBadges(mounted);
    expect(badges).toHaveLength(2);

    const yLabel = badges.find((el) => el.style.transform === 'translateY(-50%)');
    const timeLabel = badges.find(isTimePill);
    expect(yLabel, 'Y-axis label badge').toBeDefined();
    expect(timeLabel, 'time-axis label badge').toBeDefined();

    expect(yLabel!.style.position).toBe('absolute');
    expect(yLabel!.style.right).toBe('0px');
    expect(timeLabel!.style.position).toBe('absolute');
    // Centred on the tick labels, which sit in the middle of the X-axis band (#144).
    expect(mounted.chart.xAxisHeight).toBeGreaterThan(0);
    expect(timeLabel!.style.bottom).toBe(`${mounted.chart.xAxisHeight / 2}px`);
  });

  it('registers its axis labels as tick-label covers while it shows', () => {
    mounted = mountChart(
      <>
        <LineSeries data={DATA} />
        <Crosshair />
      </>,
      { width: 400, height: 240 },
    );
    expect(mounted.chart.getAxisLabelCovers().size).toBe(0);

    mounted.dispatchMouse('mousemove', { clientX: 200, clientY: 120 }, mounted.overlayCanvas);
    mounted.flushScheduler();

    const covers = mounted.chart.getAxisLabelCovers();
    const badges = getCrosshairBadges(mounted);
    expect(badges).toHaveLength(2);
    expect(covers.size).toBe(2);
    expect(badges.every((badge) => covers.has(badge))).toBe(true);

    act(() => mounted?.chart.setCrosshair(null));
    expect(mounted.chart.getAxisLabelCovers().size).toBe(0);
  });

  it('positions labels at the crosshair coordinates from the chart', () => {
    mounted = mountChart(
      <>
        <LineSeries data={DATA} />
        <Crosshair />
      </>,
      { width: 400, height: 240 },
    );

    // Over the slot of the time-4 point: past the last point the line would move to that point.
    mounted.dispatchMouse('mousemove', { clientX: 150, clientY: 100 }, mounted.overlayCanvas);
    mounted.flushScheduler();

    const pos = mounted.chart.getCrosshairPosition();
    expect(pos).not.toBeNull();

    const badges = getCrosshairBadges(mounted);
    const yLabel = badges.find((el) => el.style.transform === 'translateY(-50%)')!;
    const timeLabel = badges.find(isTimePill)!;

    expect(Number.parseFloat(yLabel.style.top)).toBeCloseTo(pos!.mediaY, 0);
    expect(Number.parseFloat(timeLabel.style.left)).toBeCloseTo(pos!.mediaX, 0);
  });

  it('names the point the tooltip snaps to, not the day under the pointer', () => {
    const day = 86_400_000;
    const start = Date.UTC(2026, 8, 1);
    const daily = [Array.from({ length: 30 }, (_, i) => ({ time: start + i * day, value: i }))];
    mounted = mountChart(
      <>
        <LineSeries data={daily} />
        <Crosshair />
      </>,
      { width: 400, height: 240 },
    );
    const m = mounted;
    m.chart.setTimeZone('UTC');

    // Sep 19, 18:00 is nearer to the Sep 20 point.
    act(() => m.chart.setCrosshair({ time: Date.UTC(2026, 8, 19, 18) }));
    m.flushScheduler();

    const timeLabel = getCrosshairBadges(m).find(isTimePill);
    expect(timeLabel?.textContent).toBe('Sep 20');
  });

  it('inherits typography + theme tokens for label styling', () => {
    mounted = mountChart(
      <>
        <LineSeries data={DATA} />
        <Crosshair />
      </>,
      { width: 400, height: 240 },
    );

    mounted.dispatchMouse('mousemove', { clientX: 200, clientY: 120 }, mounted.overlayCanvas);
    mounted.flushScheduler();

    const theme = mounted.chart.getTheme();
    const yLabel = getCrosshairBadges(mounted).find((el) => el.style.transform === 'translateY(-50%)')!;

    expect(yLabel.style.color).toBe(theme.crosshair.labelTextColor);
    // happy-dom re-quotes font-family tokens — assert presence of the first
    // family name rather than comparing whole strings byte-for-byte.
    const firstFamily = theme.typography.fontFamily
      .split(',')[0]
      .trim()
      .replace(/^['"]|['"]$/g, '');
    expect(yLabel.style.fontFamily).toContain(firstFamily);
    expect(yLabel.style.fontSize).toBe(`${theme.axis.fontSize}px`);
    expect(yLabel.style.pointerEvents).toBe('none');
    expect(yLabel.style.zIndex).toBe('2');
  });
});
