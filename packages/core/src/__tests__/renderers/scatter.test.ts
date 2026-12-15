import { afterEach, describe, expect, it, vi } from 'vitest';

import { logScale } from '../../scales/log-scale';
import { ScatterRenderer } from '../../series/scatter';
import { isScatterCluster } from '../../snapshots';
import type { RecordedCall } from '../../testing/recording-context';
import { buildRenderContext } from '../helpers/render-context';

const STILL = { introMs: 0, entryMs: 0, smoothMs: 0 } as const;

/** A clock the renderer reads, and motion allowed: the test setup reports reduced motion. */
function motionClock(): { advance: (ms: number) => void } {
  let now = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.spyOn(globalThis, 'matchMedia').mockImplementation(
    (query: string) => ({ matches: false, media: query }) as unknown as MediaQueryList,
  );

  return {
    advance: (ms) => {
      now += ms;
    },
  };
}

/** The radius of every arc drawn, in call order. */
function arcRadii(calls: readonly { method: string; args: readonly unknown[] }[]): number[] {
  return calls.filter((call) => call.method === 'arc').map((call) => Number(call.args[2]));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ScatterRenderer.render', () => {
  it('draws one arc per point and fills one path per color', () => {
    const renderer = new ScatterRenderer({ ...STILL, themeColor: '#00f' });
    renderer.setData([
      { time: 10, value: 20, color: '#f00' },
      { time: 20, value: 40 },
      { time: 30, value: 60, color: '#f00' },
    ]);
    const { ctx, spy } = buildRenderContext();

    renderer.render(ctx);

    expect(spy.countOf('arc')).toBe(3);
    expect(spy.callsOf('fill').map((call) => call.fillStyle)).toEqual(['#f00', '#00f']);
  });

  it('places each marker at its time and value', () => {
    const renderer = new ScatterRenderer({ ...STILL, radius: 4 });
    renderer.setData([{ time: 25, value: 75 }]);
    const { ctx, spy, timeScale, yScale } = buildRenderContext();

    renderer.render(ctx);

    const [arc] = spy.callsOf('arc');
    expect(arc.args[0]).toBeCloseTo(timeScale.timeToBitmapXExact(25));
    expect(arc.args[1]).toBeCloseTo(yScale.valueToBitmapYExact(75));
    expect(arc.args[2]).toBe(4);
  });

  it('maps size to an area-proportional radius between min and max', () => {
    const renderer = new ScatterRenderer({ ...STILL, radius: { min: 2, max: 20 } });
    renderer.setData([
      { time: 10, value: 50, size: 100 },
      { time: 20, value: 50, size: 25 },
      { time: 30, value: 50, size: 0 },
      { time: 40, value: 50 },
    ]);
    const { ctx, spy } = buildRenderContext();

    renderer.render(ctx);

    // A quarter of the size is a quarter of the area: half the radius.
    expect(arcRadii(spy.calls)).toEqual([20, 10, 2, 2]);
  });

  it('clamps sizes above maxSize to the max radius', () => {
    const renderer = new ScatterRenderer({ ...STILL, radius: { min: 1, max: 10 }, maxSize: 4 });
    renderer.setData([
      { time: 10, value: 50, size: 1 },
      { time: 20, value: 50, size: 40 },
    ]);
    const { ctx, spy } = buildRenderContext();

    renderer.render(ctx);

    expect(arcRadii(spy.calls)).toEqual([5, 10]);
  });

  it('with clustering off, draws every dense point, also when several share a time', () => {
    const points = Array.from({ length: 2000 }, (_, i) => ({ time: 50 + (i % 4) * 0.001, value: i % 100 }));
    const renderer = new ScatterRenderer({ ...STILL, cluster: false });
    renderer.setData(points);
    const { ctx, spy } = buildRenderContext();

    renderer.render(ctx);

    expect(spy.countOf('arc')).toBe(2000);
    expect(spy.countOf('fill')).toBe(1);
  });

  it('batches by shape and draws polygons with no arcs', () => {
    const renderer = new ScatterRenderer({ ...STILL, shape: 'square' });
    renderer.setData([
      { time: 10, value: 50 },
      { time: 20, value: 50, shape: 'diamond' },
      { time: 30, value: 50, shape: 'triangle' },
      { time: 40, value: 50 },
    ]);
    const { ctx, spy } = buildRenderContext();

    renderer.render(ctx);

    expect(spy.countOf('arc')).toBe(0);
    expect(spy.countOf('rect')).toBe(2);
    expect(spy.countOf('fill')).toBe(3);
  });

  it('skips points outside the view and points with no value', () => {
    const renderer = new ScatterRenderer(STILL);
    renderer.setData([
      { time: -500, value: 50 },
      { time: 50, value: null },
      { time: 60, value: 50 },
      { time: 900, value: 50 },
    ]);
    const { ctx, spy } = buildRenderContext();

    renderer.render(ctx);

    expect(spy.countOf('arc')).toBe(1);
  });

  it('fills at fillOpacity and strokes at full opacity in the marker color', () => {
    const renderer = new ScatterRenderer({ ...STILL, themeColor: '#0a0', fillOpacity: 0.4 });
    renderer.setData([{ time: 50, value: 50 }]);
    const { ctx, spy } = buildRenderContext();

    renderer.render(ctx);

    const [fill] = spy.callsOf('fill');
    const [stroke] = spy.callsOf('stroke');
    expect(fill.globalAlpha).toBeCloseTo(0.4);
    expect(stroke.globalAlpha).toBe(1);
    expect(stroke.strokeStyle).toBe('#0a0');
  });

  it('colors by value with a function color carried in data', () => {
    const renderer = new ScatterRenderer(STILL);
    renderer.setColorOverrides([(value: number) => (value >= 50 ? '#0f0' : '#f00')]);
    renderer.setData([
      { time: 10, value: 10 },
      { time: 20, value: 90 },
    ]);
    const { ctx, spy } = buildRenderContext();

    renderer.render(ctx);

    expect(new Set(spy.callsOf('fill').map((call) => call.fillStyle))).toEqual(new Set(['#f00', '#0f0']));
  });

  it('scales an appended point in and fades it', () => {
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const renderer = new ScatterRenderer({ introMs: 0, entryMs: 300, radius: 10 });
    renderer.setData([{ time: 10, value: 50 }]);
    renderer.appendPoint({ time: 20, value: 50 });
    const { ctx, spy } = buildRenderContext();

    now += 150;
    renderer.render(ctx);

    expect(renderer.needsAnimation).toBe(true);
    const fills = spy.callsOf('fill');
    expect(fills).toHaveLength(2);
    expect(fills[1].globalAlpha).toBeLessThan(fills[0].globalAlpha);

    now += 300;
    spy.reset();
    renderer.render(ctx);

    expect(renderer.needsAnimation).toBe(false);
    expect(spy.countOf('fill')).toBe(1);
    expect(arcRadii(spy.calls)).toEqual([10, 10]);
  });

  it('pops the first seed in from zero radius', () => {
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    // The test setup reports reduced motion, which skips every intro.
    vi.spyOn(globalThis, 'matchMedia').mockImplementation(
      (query: string) => ({ matches: false, media: query }) as unknown as MediaQueryList,
    );
    const renderer = new ScatterRenderer({ introMs: 400, entryMs: 0, radius: 10 });
    renderer.setData([
      { time: 10, value: 50 },
      { time: 90, value: 50 },
    ]);
    const { ctx, spy } = buildRenderContext();

    renderer.render(ctx);
    expect(spy.countOf('arc')).toBe(0);

    // The wave reaches the right marker last.
    now += 380;
    spy.reset();
    renderer.render(ctx);
    const [left, right] = arcRadii(spy.calls);
    expect(left).toBeGreaterThan(right);

    now += 1000;
    spy.reset();
    renderer.render(ctx);
    expect(arcRadii(spy.calls)).toEqual([10, 10]);
  });
});

describe('ScatterRenderer hover', () => {
  it('hits the nearest marker within its radius', () => {
    const renderer = new ScatterRenderer({ ...STILL, radius: 8, cluster: false });
    renderer.setData([
      { time: 50, value: 50, label: 'a' },
      { time: 50, value: 52, label: 'b' },
    ]);
    const { ctx, timeScale, yScale } = buildRenderContext();
    renderer.render(ctx);

    const x = timeScale.timeToBitmapXExact(50);
    const nearB = yScale.valueToBitmapYExact(52) - 1;

    const index = renderer.hitTest(x, nearB);
    expect(index).toBe(1);
    expect(renderer.setHoverIndex(index)).toBe(true);
    expect(renderer.getHoveredData()).toMatchObject({ label: 'b', value: 52 });

    expect(renderer.hitTest(x + 30, nearB)).toBe(-1);
  });

  it('answers getHoveredData only for the hovered marker', () => {
    const renderer = new ScatterRenderer(STILL);
    renderer.setData([{ time: 50, value: 50 }]);

    expect(renderer.getHoveredData()).toBeNull();
  });
});

describe('ScatterRenderer sticky hover', () => {
  it('keeps the hovered marker while the pointer stays near it', () => {
    const renderer = new ScatterRenderer({ ...STILL, radius: 4, cluster: false });
    renderer.setData([
      { time: 50, value: 50 },
      { time: 51, value: 50 },
    ]);
    const { ctx, timeScale, yScale } = buildRenderContext();
    renderer.render(ctx);
    const x = timeScale.timeToBitmapXExact(50);
    const y = yScale.valueToBitmapYExact(50);
    renderer.setHoverIndex(renderer.hoverTest(x, y));

    // 3 px from the second marker, 5 px from the hovered one: inside its hit area plus the stick.
    expect(renderer.hoverTest(x + 5, y)).toBe(0);
    // A click takes the marker under the pointer.
    expect(renderer.hitTest(x + 8, y)).toBe(1);
    // Past the stick: the nearer marker takes the hover.
    expect(renderer.hoverTest(x + 10, y)).toBe(1);
  });

  it('gives no hit to a marker that does not draw', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(0);
    const zero = new ScatterRenderer({ ...STILL, radius: 0, cluster: false });
    zero.setData([{ time: 50, value: 50 }]);
    const { ctx, timeScale, yScale } = buildRenderContext();
    zero.render(ctx);
    const x = timeScale.timeToBitmapXExact(50);
    const y = yScale.valueToBitmapYExact(50);
    expect(zero.hitTest(x, y, 800, 400)).toBe(-1);

    const entering = new ScatterRenderer({ introMs: 0, smoothMs: 0, entryMs: 200, radius: 4, cluster: false });
    entering.setData([{ time: 10, value: 10 }]);
    entering.appendPoint({ time: 50, value: 50 });
    entering.render(ctx);
    expect(entering.hitTest(x, y, 800, 400)).toBe(-1);

    now.mockReturnValue(300);
    entering.render(ctx);
    expect(entering.hitTest(x, y, 800, 400)).toBe(1);
  });

  it('hits and highlights an entering marker at the size it draws', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(0);
    const renderer = new ScatterRenderer({ introMs: 0, smoothMs: 0, entryMs: 1000, radius: 160, cluster: false });
    renderer.setData([{ time: 10, value: 10 }]);
    renderer.appendPoint({ time: 50, value: 50 });
    const { ctx, spy, timeScale, yScale } = buildRenderContext();
    const pixelRatio = ctx.scope.horizontalPixelRatio;
    const x = timeScale.timeToBitmapXExact(50);
    const y = yScale.valueToBitmapYExact(50);

    // At 10% of the entrance the marker draws at about 60 px: the halo must not jump to 160 px.
    now.mockReturnValue(100);
    renderer.render(ctx);
    renderer.setHoverIndex(1);
    spy.reset();
    renderer.render(ctx);
    // The overlay draws last: the halo, then the marker.
    const [halo, marker] = arcRadii(spy.calls).slice(-2);
    expect(halo).toBeLessThan(100 * pixelRatio);
    expect(marker).toBeLessThan(100 * pixelRatio);

    // At 62% the overshoot draws it at about 170 px: its edge past the radius is a hit.
    now.mockReturnValue(620);
    renderer.render(ctx);
    expect(renderer.hitTest(x + 167 * pixelRatio, y, 800, 400)).toBe(1);
  });

  it('draws an entering marker past the plot edge where a click hits it', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(0);
    const renderer = new ScatterRenderer({ introMs: 0, smoothMs: 0, entryMs: 1000, radius: 160, cluster: false });
    renderer.setData([{ time: 10, value: 10 }]);
    // 8 px per time unit: the center is 165 px past the right edge, inside the overshoot of about 170 px.
    renderer.appendPoint({ time: 100 + 165 / 8, value: 50 });
    const { ctx, spy, yScale } = buildRenderContext();

    now.mockReturnValue(620);
    spy.reset();
    renderer.render(ctx);

    expect(arcRadii(spy.calls).some((r) => r > 160)).toBe(true);
    expect(renderer.hitTest(798, yScale.valueToBitmapYExact(50), 800, 400)).toBe(1);
  });
});

describe('ScatterRenderer lookups', () => {
  it('answers getDataAtTime with the point nearest in time, within the interval', () => {
    const renderer = new ScatterRenderer(STILL);
    renderer.setData([
      { time: 10, value: 1 },
      { time: 20, value: 2 },
      { time: 20, value: 3 },
      { time: 40, value: 4 },
    ]);

    expect(renderer.getDataAtTime(20, 0)).toMatchObject({ value: 3 });
    expect(renderer.getDataAtTime(23, 5)).toMatchObject({ value: 3 });
    expect(renderer.getDataAtTime(37, 5)).toMatchObject({ value: 4 });
    expect(renderer.getDataAtTime(30, 5)).toBeNull();
    // Bridged between the first and the last point, but not past them.
    expect(renderer.getDataAtTime(31, 5, { bridgeGaps: true })).toMatchObject({ value: 4 });
    expect(renderer.getDataAtTime(50, 5, { bridgeGaps: true })).toBeNull();
  });

  it('gives a cluster tooltip frozen copies of its points', () => {
    const renderer = new ScatterRenderer({ ...STILL, radius: 10 });
    renderer.setData([
      { time: 50, value: 49 },
      { time: 50, value: 51 },
    ]);
    const { ctx, timeScale, yScale } = buildRenderContext();
    renderer.render(ctx);
    renderer.setHoverIndex(renderer.hitTest(timeScale.timeToBitmapXExact(50), yScale.valueToBitmapYExact(50)));

    const data = renderer.getHoveredData();
    expect(isScatterCluster(data)).toBe(true);
    if (!isScatterCluster(data)) return;

    expect(Object.isFrozen(data.points)).toBe(true);
    expect(() => {
      data.points[0].time = 0;
    }).toThrow();
    expect(renderer.getDataAtTime(50, 0)?.time).toBe(50);
  });
});

describe('ScatterRenderer data', () => {
  it('keeps appended points that share a time, in time order', () => {
    const renderer = new ScatterRenderer(STILL);
    renderer.setData([
      { time: 10, value: 1 },
      { time: 30, value: 3 },
    ]);
    renderer.appendPoint({ time: 30, value: 4 });
    renderer.appendPoint({ time: 20, value: 2 });

    expect(renderer.getVisibleDataPoints(0, 100).map((point) => point.value)).toEqual([1, 2, 3, 4]);
    expect(renderer.getTotalLength()).toBe(4);
  });

  it('ranges Y over the values in view', () => {
    const renderer = new ScatterRenderer(STILL);
    renderer.setData([
      { time: 10, value: 5 },
      { time: 20, value: -3 },
      { time: 30, value: 9 },
      { time: 40, value: null },
    ]);

    expect(renderer.getValueRange(15, 40)).toEqual({ min: -3, max: 9 });
    expect(renderer.getValueRange(35, 40)).toBeNull();
  });

  it('drops the oldest points on keepLast', () => {
    const renderer = new ScatterRenderer(STILL);
    renderer.setData([
      { time: 10, value: 1 },
      { time: 20, value: 2 },
      { time: 30, value: 3 },
    ]);
    renderer.keepLast(2);

    expect(renderer.getTimeBounds()).toEqual({ first: 20, last: 30 });
  });
});

describe('ScatterRenderer clustering', () => {
  it('merges overlapped markers of one color into one marker with the count inside', () => {
    const renderer = new ScatterRenderer({ ...STILL, themeColor: '#00f' });
    renderer.setData([
      ...Array.from({ length: 5 }, () => ({ time: 50, value: 50, size: 1 })),
      { time: 90, value: 50, size: 1 },
    ]);
    const { ctx, spy } = buildRenderContext();

    renderer.render(ctx);

    expect(spy.countOf('arc')).toBe(2);
    expect(spy.callsOf('fillText').map((call) => call.args[0])).toEqual(['5']);
  });

  it('skips a count that would overlap the count of a larger cluster', () => {
    const renderer = new ScatterRenderer(STILL);
    renderer.setData([
      ...Array.from({ length: 9 }, () => ({ time: 50, value: 50, color: '#0a0' })),
      ...Array.from({ length: 4 }, () => ({ time: 50, value: 50.5, color: '#a00' })),
    ]);
    const { ctx, spy } = buildRenderContext();

    renderer.render(ctx);

    expect(spy.countOf('arc')).toBe(2);
    expect(spy.callsOf('fillText').map((call) => call.args[0])).toEqual(['9']);
  });

  it('keeps markers of different colors apart', () => {
    const renderer = new ScatterRenderer(STILL);
    renderer.setData([
      { time: 50, value: 50, color: '#0a0' },
      { time: 50, value: 50, color: '#a00' },
      { time: 50, value: 50, color: '#0a0' },
    ]);
    const { ctx, spy } = buildRenderContext();

    renderer.render(ctx);

    expect(spy.countOf('arc')).toBe(2);
    expect(spy.callsOf('fill').map((call) => call.fillStyle)).toEqual(['#0a0', '#a00']);
  });

  it('merges across colors by a key function', () => {
    const renderer = new ScatterRenderer({ ...STILL, cluster: { key: () => 'all' } });
    renderer.setData([
      { time: 50, value: 50, color: '#0a0' },
      { time: 50, value: 50, color: '#a00' },
    ]);
    const { ctx, spy } = buildRenderContext();

    renderer.render(ctx);

    expect(spy.countOf('arc')).toBe(1);
  });

  it('centers a cluster on the size-weighted mean and sizes it by the sum', () => {
    const renderer = new ScatterRenderer({ ...STILL, radius: { min: 2, max: 16 }, maxSize: 8 });
    renderer.setData([
      { time: 50, value: 50, size: 1 },
      { time: 50, value: 51, size: 3 },
    ]);
    const { ctx, spy, timeScale, yScale } = buildRenderContext();

    renderer.render(ctx);

    const [arc] = spy.callsOf('arc');
    expect(arc.args[0]).toBeCloseTo(timeScale.timeToBitmapXExact(50));
    expect(arc.args[1]).toBeCloseTo(yScale.valueToBitmapYExact(50.75));
    // A size of 4 out of 8 is half the area of `max`.
    expect(arc.args[2]).toBeCloseTo(16 * Math.SQRT1_2);
  });

  it('splits a cluster again on a zoom in', () => {
    const renderer = new ScatterRenderer({ ...STILL, radius: 5 });
    renderer.setData([
      { time: 50, value: 50 },
      { time: 51, value: 50 },
    ]);
    const wide = buildRenderContext();
    const zoomed = buildRenderContext({ timeRange: { from: 40, to: 60 } });

    renderer.render(wide.ctx);
    renderer.render(zoomed.ctx);

    expect(wide.spy.countOf('arc')).toBe(1);
    expect(zoomed.spy.countOf('arc')).toBe(2);
  });

  it('keeps its clusters through a zoom inside one level', () => {
    const renderer = new ScatterRenderer({ ...STILL, radius: 5 });
    // 9.6 px apart at 8 px per unit: they overlap. At 8.33 px per unit they are 10 px apart and would not.
    renderer.setData([
      { time: 50, value: 50 },
      { time: 51.2, value: 50 },
    ]);
    const before = buildRenderContext();
    const after = buildRenderContext({ timeRange: { from: 0, to: 96 } });

    renderer.render(before.ctx);
    renderer.render(after.ctx);

    expect(before.spy.countOf('arc')).toBe(1);
    expect(after.spy.countOf('arc')).toBe(1);
  });

  it('hovers a cluster as one point with its count, range and total size', () => {
    const renderer = new ScatterRenderer(STILL);
    renderer.setData([
      { time: 50, value: 49, size: 1, label: 'Buy' },
      { time: 50, value: 50, size: 4, label: 'Buy' },
      { time: 50, value: 51, size: 1, label: 'Buy' },
    ]);
    const { ctx, timeScale, yScale } = buildRenderContext();
    renderer.render(ctx);

    const index = renderer.hitTest(timeScale.timeToBitmapXExact(50), yScale.valueToBitmapYExact(50));
    expect(index).toBe(1);
    expect(renderer.setHoverIndex(index)).toBe(true);
    expect(renderer.setHoverIndex(index)).toBe(false);

    const data = renderer.getHoveredData();
    expect(isScatterCluster(data)).toBe(true);
    expect(data).toMatchObject({ count: 3, minValue: 49, maxValue: 51, size: 6, value: 50, label: 'Buy' });
  });
});

describe('ScatterRenderer cluster transitions', () => {
  const TWO = [
    { time: 50, value: 50 },
    { time: 51, value: 50 },
  ];

  it('hits a marker where it draws while it flies', () => {
    motionClock();
    const renderer = new ScatterRenderer({ ...STILL, radius: 5, clusterMs: 300 });
    renderer.setData(TWO);
    const wide = buildRenderContext();
    renderer.render(wide.ctx);
    const clusterX = Number(wide.spy.callsOf('arc')[0].args[0]);

    const zoomed = buildRenderContext({ timeRange: { from: 40, to: 60 } });
    renderer.render(zoomed.ctx);
    const drawnX = zoomed.timeScale.timeToBitmapXExact(wide.timeScale.xToTime(clusterX));
    const y = zoomed.yScale.valueToBitmapYExact(50);

    expect(renderer.hitTest(drawnX, y)).toBeGreaterThanOrEqual(0);
    expect(renderer.hitTest(zoomed.timeScale.timeToBitmapXExact(51), y)).toBe(-1);
  });

  it('unfolds: the split markers fly out of the old cluster, from its radius', () => {
    const clock = motionClock();
    const renderer = new ScatterRenderer({ ...STILL, radius: 5, clusterMs: 300 });
    renderer.setData(TWO);
    const wide = buildRenderContext();
    renderer.render(wide.ctx);
    const clusterX = Number(wide.spy.callsOf('arc')[0].args[0]);

    const zoomed = buildRenderContext({ timeRange: { from: 40, to: 60 } });
    renderer.render(zoomed.ctx);

    expect(renderer.needsAnimation).toBe(true);
    const start = zoomed.spy.callsOf('arc');
    expect(start).toHaveLength(2);
    for (const arc of start) {
      // The old cluster's position, mapped to the zoomed view.
      expect(arc.args[0]).toBeCloseTo(zoomed.timeScale.timeToBitmapXExact(wide.timeScale.xToTime(clusterX)));
      expect(arc.args[2]).toBeCloseTo(5);
    }

    clock.advance(300);
    zoomed.spy.reset();
    renderer.render(zoomed.ctx);

    expect(renderer.needsAnimation).toBe(false);
    const xs = zoomed.spy.callsOf('arc').map((arc) => Number(arc.args[0]));
    expect(xs[0]).toBeCloseTo(zoomed.timeScale.timeToBitmapXExact(50));
    expect(xs[1]).toBeCloseTo(zoomed.timeScale.timeToBitmapXExact(51));
  });

  it('folds: an absorbed marker flies into the new cluster and fades', () => {
    const clock = motionClock();
    const renderer = new ScatterRenderer({ ...STILL, radius: 5, clusterMs: 300 });
    renderer.setData(TWO);
    const zoomed = buildRenderContext({ timeRange: { from: 40, to: 60 } });
    renderer.render(zoomed.ctx);

    const wide = buildRenderContext();
    renderer.render(wide.ctx);
    clock.advance(150);
    wide.spy.reset();
    renderer.render(wide.ctx);

    // Halfway: the cluster and one fading ghost, drawn under it.
    expect(wide.spy.countOf('arc')).toBe(2);
    const ghostFill = wide.spy.callsOf('fill')[0];
    expect(ghostFill.globalAlpha).toBeLessThan(0.3);

    clock.advance(300);
    wide.spy.reset();
    renderer.render(wide.ctx);

    expect(wide.spy.countOf('arc')).toBe(1);
    expect(renderer.needsAnimation).toBe(false);
  });

  it('rolls the count from the old clusters to the new one', () => {
    const clock = motionClock();
    const renderer = new ScatterRenderer({ ...STILL, radius: 10, clusterMs: 300 });
    // Two pairs: each pair merges in the zoomed view, all four merge in the wide one.
    renderer.setData([
      { time: 50, value: 50 },
      { time: 50.4, value: 50 },
      { time: 51, value: 50 },
      { time: 51.4, value: 50 },
    ]);
    const zoomed = buildRenderContext({ timeRange: { from: 40, to: 60 } });
    renderer.render(zoomed.ctx);
    expect(zoomed.spy.callsOf('fillText').map((call) => call.args[0])).toEqual(['2', '2']);

    const wide = buildRenderContext();
    renderer.render(wide.ctx);
    clock.advance(150);
    wide.spy.reset();
    renderer.render(wide.ctx);

    // Halfway the count is between 3 and 4: both roll.
    const halfway = wide.spy.callsOf('fillText').map((call) => call.args[0]);
    expect(halfway).toContain('3');
    expect(halfway).toContain('4');

    clock.advance(300);
    wide.spy.reset();
    renderer.render(wide.ctx);

    expect(wide.spy.callsOf('fillText').map((call) => call.args[0])).toEqual(['4']);
  });

  it('snaps with clusterMs 0 and on a data change', () => {
    motionClock();
    const snapping = new ScatterRenderer({ ...STILL, radius: 5, clusterMs: 0 });
    snapping.setData(TWO);
    snapping.render(buildRenderContext().ctx);
    snapping.render(buildRenderContext({ timeRange: { from: 40, to: 60 } }).ctx);
    expect(snapping.needsAnimation).toBe(false);

    const reseeded = new ScatterRenderer({ ...STILL, radius: 5 });
    reseeded.setData(TWO);
    reseeded.render(buildRenderContext().ctx);
    reseeded.setData([...TWO, { time: 70, value: 50 }]);
    reseeded.render(buildRenderContext({ timeRange: { from: 40, to: 60 } }).ctx);
    expect(reseeded.needsAnimation).toBe(false);
  });
});

describe('ScatterRenderer geometry updates', () => {
  it('eases the last point to its new value and stops there', () => {
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const renderer = new ScatterRenderer({ introMs: 0, entryMs: 0, smoothMs: 200, radius: 4 });
    renderer.setData([{ time: 50, value: 10 }]);
    const { ctx, spy, yScale } = buildRenderContext();
    renderer.render(ctx);

    renderer.updateLastPoint({ time: 50, value: 90 });
    for (let frame = 0; frame < 120 && (frame === 0 || renderer.needsAnimation); frame++) {
      now += 16;
      spy.reset();
      renderer.render(ctx);
    }

    expect(renderer.needsAnimation).toBe(false);
    spy.reset();
    renderer.render(ctx);
    expect(spy.callsOf('arc')[0].args[1]).toBeCloseTo(yScale.valueToBitmapYExact(90));
  });

  it('moves the markers when the Y mapping changes', () => {
    const renderer = new ScatterRenderer({ ...STILL, radius: 4 });
    renderer.setData([{ time: 50, value: 10 }]);
    const yRange = { min: 1, max: 100 };
    const linear = buildRenderContext({ yRange });
    const log = buildRenderContext({ yRange, yTransform: logScale() });

    renderer.render(linear.ctx);
    renderer.render(log.ctx);

    expect(log.spy.callsOf('arc')[0].args[1]).toBeCloseTo(log.yScale.valueToBitmapYExact(10));
    expect(log.yScale.valueToBitmapYExact(10)).not.toBeCloseTo(linear.yScale.valueToBitmapYExact(10));
  });
});

describe('ScatterRenderer path cache', () => {
  /** Counts the markers traced into paths: the recorder only sees the context. */
  class FakePath {
    static traced = 0;
    /** The x of each subpath start: the center of a triangle. */
    readonly starts: number[] = [];

    moveTo(x: number): void {
      this.starts.push(x);
    }
    lineTo(): void {}
    closePath(): void {}
    rect(): void {}
    addPath(): void {}
    arc(): void {
      FakePath.traced++;
    }
  }

  const CLOUD = Array.from({ length: 3000 }, (_, i) => ({ time: i / 30, value: 10 + ((i * 37) % 80) }));

  function cloud(): ScatterRenderer {
    const renderer = new ScatterRenderer({ ...STILL, radius: 2, cluster: false });
    renderer.setData(CLOUD);

    return renderer;
  }

  /** The fills of each intro clip, in order. */
  function fillsPerClip(calls: readonly RecordedCall[]): RecordedCall[][] {
    const groups: RecordedCall[][] = [];
    for (const call of calls) {
      if (call.method === 'clip') groups.push([]);
      if (call.method === 'fill' && groups.length > 0) groups[groups.length - 1].push(call);
    }

    return groups;
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    FakePath.traced = 0;
  });

  it('traces a large cloud once and moves it with a transform on a pan', () => {
    vi.stubGlobal('Path2D', FakePath);
    const renderer = cloud();
    const first = buildRenderContext();
    const panned = buildRenderContext({ timeRange: { from: 1, to: 101 } });

    renderer.render(first.ctx);
    renderer.render(panned.ctx);

    expect(FakePath.traced).toBe(3000);
    expect(panned.spy.countOf('arc')).toBe(0);
    // The chunks join into one fill per batch: overlaps across a chunk bound must not add alpha.
    expect(panned.spy.countOf('fill')).toBe(1);
    const [transform] = panned.spy.callsOf('transform');
    // 8 px per unit: a pan of one unit moves the paths 8 px left.
    expect(transform.args[4]).toBeCloseTo(-8);
  });

  it('traces again on a zoom past 1 %, and only the touched chunk on an append', () => {
    vi.stubGlobal('Path2D', FakePath);
    const renderer = cloud();
    renderer.render(buildRenderContext().ctx);

    renderer.render(buildRenderContext({ timeRange: { from: 0, to: 98 } }).ctx);
    expect(FakePath.traced).toBe(6000);

    renderer.appendPoint({ time: 100, value: 50 });
    renderer.render(buildRenderContext({ timeRange: { from: 0, to: 98 } }).ctx);
    const retraced = FakePath.traced - 6000;
    expect(retraced).toBeGreaterThan(0);
    expect(retraced).toBeLessThan(3000 / 4);
  });

  it('keeps an entering marker out of the paths until it settles', () => {
    vi.stubGlobal('Path2D', FakePath);
    const now = vi.spyOn(performance, 'now').mockReturnValue(0);
    const renderer = new ScatterRenderer({ introMs: 0, smoothMs: 0, entryMs: 200, radius: 2, cluster: false });
    renderer.setData(CLOUD);
    renderer.appendPoint({ time: 100, value: 50 });

    now.mockReturnValue(100);
    const entering = buildRenderContext();
    renderer.render(entering.ctx);
    expect(FakePath.traced).toBe(3000);
    expect(entering.spy.countOf('arc')).toBe(1);

    now.mockReturnValue(300);
    const settled = buildRenderContext();
    renderer.render(settled.ctx);
    // Only the chunk of the settled point is traced again, with the point in it.
    expect(FakePath.traced - 3000).toBeGreaterThan(0);
    expect(FakePath.traced - 3000).toBeLessThan(3000 / 4);
    expect(settled.spy.countOf('arc')).toBe(0);
  });

  it('traces only the touched chunk for a record size when the radius is fixed', () => {
    vi.stubGlobal('Path2D', FakePath);
    const renderer = cloud();
    renderer.render(buildRenderContext().ctx);

    renderer.appendPoint({ time: 99.99, value: 50, size: 1e9 });
    renderer.render(buildRenderContext().ctx);

    expect(FakePath.traced - 3000).toBeLessThan(3000 / 4);
  });

  it('traces only the front chunk again after a trim', () => {
    vi.stubGlobal('Path2D', FakePath);
    const renderer = cloud();
    renderer.render(buildRenderContext().ctx);

    renderer.keepLast(2950);
    renderer.render(buildRenderContext().ctx);

    expect(FakePath.traced - 3000).toBeLessThan(3000 / 4);
  });

  it('draws the intro of a large cloud from cached paths, each traced once', () => {
    vi.stubGlobal('Path2D', FakePath);
    const clock = motionClock();
    const renderer = new ScatterRenderer({ introMs: 400, entryMs: 0, smoothMs: 0, radius: 2, cluster: false });
    renderer.setData(CLOUD);

    const first = buildRenderContext();
    renderer.render(first.ctx);
    // Nothing has started yet: the first frame fills nothing.
    expect(first.spy.countOf('fill')).toBe(0);

    let arcs = 0;
    let clips = 0;
    const frames = 50;
    for (let frame = 1; frame <= frames; frame++) {
      clock.advance(16);
      const { ctx, spy } = buildRenderContext();
      renderer.render(ctx);
      arcs += spy.countOf('arc');
      clips += spy.countOf('clip');
    }

    expect(arcs).toBe(0);
    expect(clips).toBeGreaterThan(0);
    // The full trace, then each strip once per level with its neighbors' reach: not a trace per frame.
    expect(FakePath.traced).toBeLessThan((3000 * frames) / 2);

    clock.advance(1000);
    const settled = buildRenderContext();
    renderer.render(settled.ctx);
    expect(settled.spy.countOf('clip')).toBe(0);
    expect(settled.spy.countOf('fill')).toBe(1);
  });

  it('traces again only the intro strips an append reaches', () => {
    vi.stubGlobal('Path2D', FakePath);
    const clock = motionClock();
    const renderer = new ScatterRenderer({ introMs: 400, entryMs: 0, smoothMs: 0, radius: 2, cluster: false });
    renderer.setData(CLOUD);
    renderer.render(buildRenderContext().ctx);
    // Late in the wave every strip of the view is in some band.
    clock.advance(600);
    renderer.render(buildRenderContext().ctx);
    renderer.render(buildRenderContext().ctx);
    const before = FakePath.traced;

    renderer.appendPoint({ time: 99.99, value: 50 });
    renderer.render(buildRenderContext().ctx);

    const retraced = FakePath.traced - before;
    expect(retraced).toBeGreaterThan(0);
    expect(retraced).toBeLessThan(3000 / 4);
  });

  it('draws the intro of large bubbles directly: a step per px column would show', () => {
    vi.stubGlobal('Path2D', FakePath);
    const clock = motionClock();
    const renderer = new ScatterRenderer({ introMs: 400, entryMs: 0, smoothMs: 0, radius: 20, cluster: false });
    renderer.setData(CLOUD);
    renderer.render(buildRenderContext().ctx);

    clock.advance(300);
    const { ctx, spy } = buildRenderContext();
    renderer.render(ctx);

    expect(spy.countOf('arc')).toBeGreaterThan(0);
    expect(spy.countOf('clip')).toBe(0);
  });

  it('fills a triangle in every intro strip its tip reaches', () => {
    vi.stubGlobal('Path2D', FakePath);
    const clock = motionClock();
    const radius = 6;
    const options = { introMs: 400, entryMs: 0, smoothMs: 0, radius, stroke: { width: 0 }, cluster: false };
    const renderer = new ScatterRenderer({ ...options, shape: 'triangle' });
    renderer.setData(CLOUD);
    renderer.render(buildRenderContext().ctx);

    clock.advance(400);
    const { ctx, spy, timeScale } = buildRenderContext();
    renderer.render(ctx);

    // The triangle reaches past its radius: half its side, about 1.35 r.
    const half = (radius * Math.sqrt((4 * Math.PI) / Math.sqrt(3))) / 2;
    const centers = CLOUD.map((point) => timeScale.timeToBitmapXExact(point.time));
    const rects = spy.callsOf('rect').filter((call) => call.args[1] === -1e6);
    const groups = fillsPerClip(spy.calls);
    expect(rects.length).toBeGreaterThan(1);
    expect(groups).toHaveLength(rects.length);

    let missing = 0;
    for (let i = 0; i < rects.length; i++) {
      const from = Number(rects[i].args[0]);
      const to = from + Number(rects[i].args[2]);
      const filled = new Set(groups[i].flatMap((call) => (call.args[0] as FakePath).starts));
      for (const x of centers) {
        const reaches = x + half > from && x - half < to;
        if (reaches && !filled.has(x)) missing++;
      }
    }

    expect(missing).toBe(0);
  });

  it('keeps the color order of the intro strips after a trim changes it', () => {
    vi.stubGlobal('Path2D', FakePath);
    const clock = motionClock();
    const red = '#ff0000';
    const blue = '#0000ff';
    // Red comes first only by the first point; it also overlaps blue far right.
    const data = CLOUD.map((point, i) => ({ ...point, color: i === 0 || (i > 2500 && i % 2 === 0) ? red : blue }));
    const renderer = new ScatterRenderer({ introMs: 400, entryMs: 0, smoothMs: 0, radius: 2, cluster: false });
    renderer.setData(data);
    renderer.render(buildRenderContext().ctx);
    // Late in the wave every strip of the view is in some band.
    clock.advance(600);
    renderer.render(buildRenderContext().ctx);

    renderer.keepLast(data.length - 1);
    clock.advance(10);
    const { ctx, spy } = buildRenderContext();
    renderer.render(ctx);

    const orders = fillsPerClip(spy.calls)
      .map((fills) => fills.map((call) => call.fillStyle).join(','))
      .filter((order) => order.includes(','));
    expect(orders.length).toBeGreaterThan(0);
    expect(new Set(orders)).toEqual(new Set([`${blue},${red}`]));
  });

  it('draws no outline ahead of the wave front, and picks only the markers it draws', () => {
    vi.stubGlobal('Path2D', FakePath);
    const clock = motionClock();
    const stroke = 8;
    const options = { introMs: 400, entryMs: 0, smoothMs: 0, radius: 2, stroke: { width: stroke }, cluster: false };
    const renderer = new ScatterRenderer(options);
    renderer.setData(CLOUD);
    renderer.render(buildRenderContext().ctx);

    // Half way, on a fractional px: the front is at 400.4 px.
    clock.advance(200.2);
    const { ctx, spy, timeScale, yScale } = buildRenderContext();
    renderer.render(ctx);
    const front = (200.2 / 400) * 800;
    const rects = spy.callsOf('rect').filter((call) => call.args[1] === -1e6);
    const edge = rects.reduce((max, call) => Math.max(max, Number(call.args[0]) + Number(call.args[2])), -Infinity);

    // A circle just ahead of the front draws at level 1 of 16, with half its stroke outside.
    expect(edge + 2 / 16 + stroke / 2).toBeLessThanOrEqual(front);

    let hits = 0;
    for (let i = 1300; i < 1600; i++) {
      const point = CLOUD[i];
      const hit = renderer.hitTest(
        timeScale.timeToBitmapXExact(point.time),
        yScale.valueToBitmapYExact(point.value),
        800,
        400,
      );
      if (hit < 0) continue;

      hits++;
      expect(timeScale.timeToBitmapXExact(CLOUD[hit].time)).toBeLessThan(edge);
    }

    expect(hits).toBeGreaterThan(0);
  });

  it('draws a cloud with a color per point', () => {
    vi.stubGlobal('Path2D', FakePath);
    const count = 200_000;
    const data = Array.from({ length: count }, (_, i) => ({
      time: (i * 100) / count,
      value: 10 + (i % 80),
      color: `#${i.toString(16).padStart(6, '0')}`,
    }));
    const renderer = new ScatterRenderer({ ...STILL, radius: 2, cluster: false });
    renderer.setData(data);
    const { ctx, spy } = buildRenderContext();

    renderer.render(ctx);

    expect(spy.countOf('fill')).toBe(count);
  });

  it('draws a small cloud directly', () => {
    vi.stubGlobal('Path2D', FakePath);
    const renderer = new ScatterRenderer({ ...STILL, cluster: false });
    renderer.setData(CLOUD.slice(0, 100));
    const { ctx, spy } = buildRenderContext();

    renderer.render(ctx);

    expect(FakePath.traced).toBe(0);
    expect(spy.countOf('arc')).toBe(100);
  });
});
