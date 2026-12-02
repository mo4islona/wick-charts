/**
 * Covers the chart-level `animations` surface in two layers:
 *   1. {@link resolveAnimationsConfig} — pure mapping from public surface to
 *      the resolved flat config.
 *   2. {@link ChartInstance} — confirms the resolved config propagates to
 *      series defaults (observed via renderer state).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AnimationConfig,
  type AnimationsConfig,
  DEFAULT_CANDLESTICK_ENTRY,
  DEFAULT_CANDLESTICK_SMOOTH,
  DEFAULT_GAUGE_ENTRY,
  DEFAULT_GAUGE_UPDATE,
  DEFAULT_LINE_ENTRY,
  DEFAULT_LINE_PULSE,
  DEFAULT_LINE_SMOOTH,
  DEFAULT_PIE_ENTRY,
  DEFAULT_PIE_UPDATE,
  DEFAULT_RADIAL_PROGRESS_ENTRY,
  DEFAULT_RADIAL_PROGRESS_UPDATE,
  DEFAULT_TICKS_MS,
  DEFAULT_TOGGLE_MS,
  DEFAULT_X_GESTURE_MS,
  DEFAULT_X_SETTLE_MS,
  DEFAULT_Y_GESTURE_MS,
  DEFAULT_Y_SETTLE_MS,
  DEFAULT_Y_STICKY_MAX_MS,
  DEFAULT_Y_STICKY_MIN_MS,
} from '../animation/config';
import { ChartInstance } from '../chart';
import type { CandlestickRenderer } from '../series/candlestick';
import type { CandlestickSeriesOptions } from '../types';

const resolveAnimationsConfig = (input: boolean | AnimationsConfig | undefined) => AnimationConfig.resolve(input);

describe('resolveAnimationsConfig', () => {
  it('defaults to all categories on when undefined', () => {
    expect(resolveAnimationsConfig(undefined)).toMatchObject({
      axis: {
        y: {
          curve: expect.any(Function),
          settleMs: DEFAULT_Y_SETTLE_MS,
          stickyMs: DEFAULT_Y_STICKY_MAX_MS,
          stickyFloorMs: DEFAULT_Y_STICKY_MIN_MS,
          gestureMs: DEFAULT_Y_GESTURE_MS,
        },
        x: {
          curve: expect.any(Function),
          settleMs: DEFAULT_X_SETTLE_MS,
          gestureMs: DEFAULT_X_GESTURE_MS,
        },
        ticksMs: DEFAULT_TICKS_MS,
      },
      toggleMs: DEFAULT_TOGGLE_MS,
      series: {
        line: { entryMs: DEFAULT_LINE_ENTRY, smoothMs: DEFAULT_LINE_SMOOTH, pulseMs: DEFAULT_LINE_PULSE },
        candlestick: { entryMs: DEFAULT_CANDLESTICK_ENTRY, smoothMs: DEFAULT_CANDLESTICK_SMOOTH },
      },
    });
  });

  it('true is equivalent to undefined', () => {
    const a = resolveAnimationsConfig(true);
    const b = resolveAnimationsConfig(undefined);
    // curve factories are fresh closures each call (reference inequality
    // is expected), so compare shape minus the factory and assert separately
    // that both produced factories.
    const { curve: aYCurve, ...aY } = a.axis.y;
    const { curve: bYCurve, ...bY } = b.axis.y;
    const { curve: aXCurve, ...aX } = a.axis.x;
    const { curve: bXCurve, ...bX } = b.axis.x;
    expect({
      ...a,
      axis: { ...a.axis, y: aY, x: aX },
    }).toEqual({
      ...b,
      axis: { ...b.axis, y: bY, x: bX },
    });
    expect(typeof aYCurve).toBe('function');
    expect(typeof bYCurve).toBe('function');
    expect(typeof aXCurve).toBe('function');
    expect(typeof bXCurve).toBe('function');
  });

  it('false collapses every field to 0', () => {
    expect(resolveAnimationsConfig(false)).toMatchObject({
      axis: {
        y: { settleMs: 0, stickyMs: 0, gestureMs: 0 },
        x: { settleMs: 0, gestureMs: 0 },
        ticksMs: 0,
      },
      toggleMs: 0,
      series: {
        line: { entryMs: 0, smoothMs: 0, pulseMs: 0 },
        candlestick: { entryMs: 0, smoothMs: 0 },
        bar: { entryMs: 0, smoothMs: 0 },
      },
    });
  });

  it('category-level false disables every field in that category', () => {
    expect(resolveAnimationsConfig({ series: false })).toMatchObject({
      series: {
        line: { entryMs: 0, smoothMs: 0, pulseMs: 0 },
        candlestick: { entryMs: 0, smoothMs: 0 },
        bar: { entryMs: 0, smoothMs: 0 },
      },
      axis: { y: { settleMs: DEFAULT_Y_SETTLE_MS } },
    });
    expect(resolveAnimationsConfig({ axis: { y: false } })).toMatchObject({
      series: {
        line: { entryMs: DEFAULT_LINE_ENTRY, smoothMs: DEFAULT_LINE_SMOOTH, pulseMs: DEFAULT_LINE_PULSE },
      },
      axis: { y: { settleMs: 0, stickyMs: 0, gestureMs: 0 } },
    });
  });

  it('axis: false disables both axes and ticks', () => {
    expect(resolveAnimationsConfig({ axis: false })).toMatchObject({
      axis: {
        y: { settleMs: 0, stickyMs: 0, gestureMs: 0 },
        x: { settleMs: 0, gestureMs: 0 },
        ticksMs: 0,
      },
      // Series still on (we only disabled the axis category).
      series: {
        line: { entryMs: DEFAULT_LINE_ENTRY },
      },
      toggleMs: DEFAULT_TOGGLE_MS,
    });
  });

  it('per-type false disables only that series type', () => {
    const resolved = resolveAnimationsConfig({ series: { line: false } });
    expect(resolved.series.line).toEqual({ entryMs: 0, smoothMs: 0, pulseMs: 0, introMs: 0 });
    expect(resolved.series.candlestick.entryMs).toBe(DEFAULT_CANDLESTICK_ENTRY);
  });

  it('gauge and radial progress take entry / update durations and force them off with `false`', () => {
    const defaults = resolveAnimationsConfig(undefined);
    expect(defaults.defaults('gauge')).toEqual({ entryMs: DEFAULT_GAUGE_ENTRY, updateMs: DEFAULT_GAUGE_UPDATE });
    expect(defaults.defaults('radialProgress')).toEqual({
      entryMs: DEFAULT_RADIAL_PROGRESS_ENTRY,
      updateMs: DEFAULT_RADIAL_PROGRESS_UPDATE,
    });

    const tuned = resolveAnimationsConfig({ series: { gauge: { entry: 1200 }, radialProgress: { update: false } } });
    expect(tuned.defaults('gauge')).toEqual({ entryMs: 1200, updateMs: DEFAULT_GAUGE_UPDATE });
    expect(tuned.overrides('radialProgress')).toEqual({ updateMs: 0 });

    const off = resolveAnimationsConfig({ series: { gauge: false } });
    expect(off.overrides('gauge')).toEqual({ entryMs: 0, updateMs: 0 });
    expect(off.overrides('radialProgress')).toEqual({});
  });

  it('pie takes entry / update durations and forces them off with `false`', () => {
    const defaults = resolveAnimationsConfig(undefined);
    expect(defaults.defaults('pie')).toEqual({ entryMs: DEFAULT_PIE_ENTRY, updateMs: DEFAULT_PIE_UPDATE });

    const tuned = resolveAnimationsConfig({ series: { pie: { update: false } } });
    expect(tuned.overrides('pie')).toEqual({ updateMs: 0 });

    const off = resolveAnimationsConfig({ series: { pie: false } });
    expect(off.overrides('pie')).toEqual({ entryMs: 0, updateMs: 0 });
  });

  it('per-field false disables only that field', () => {
    const resolved = resolveAnimationsConfig({ series: { line: { smooth: false } } });
    expect(resolved.series.line.smoothMs).toBe(0);
    expect(resolved.series.line.entryMs).toBe(DEFAULT_LINE_ENTRY);
  });

  it('numeric overrides flow through', () => {
    const out = resolveAnimationsConfig({ series: { line: { entry: 1200, pulse: 1500 } } });
    expect(out.series.line.entryMs).toBe(1200);
    expect(out.series.line.pulseMs).toBe(1500);
    expect(out.series.line.smoothMs).toBe(DEFAULT_LINE_SMOOTH);
  });

  it('string time inputs parse', () => {
    const out = resolveAnimationsConfig({ toggle: '500ms', axis: { x: { settle: '0.1s' } } });
    expect(out.toggleMs).toBe(500);
    expect(out.axis.x.settleMs).toBe(100);
  });

  it('scalar axis.y.sticky sets a fixed contract (min === max)', () => {
    const out = resolveAnimationsConfig({ axis: { y: { sticky: 4000 } } });
    expect(out.axis.y.stickyMs).toBe(4000);
    expect(out.axis.y.stickyFloorMs).toBe(4000);
    expect(out.axis.y.settleMs).toBe(DEFAULT_Y_SETTLE_MS);
  });

  it('object axis.y.sticky sets the dynamic [min, max] contract range', () => {
    const out = resolveAnimationsConfig({ axis: { y: { sticky: { min: 300, max: 3000 } } } });
    expect(out.axis.y.stickyFloorMs).toBe(300);
    expect(out.axis.y.stickyMs).toBe(3000);
  });

  it('partial axis.y.sticky fills the omitted side from its default', () => {
    const onlyMin = resolveAnimationsConfig({ axis: { y: { sticky: { min: 800 } } } });
    expect(onlyMin.axis.y.stickyFloorMs).toBe(800);
    expect(onlyMin.axis.y.stickyMs).toBe(DEFAULT_Y_STICKY_MAX_MS);

    const onlyMax = resolveAnimationsConfig({ axis: { y: { sticky: { max: 1200 } } } });
    expect(onlyMax.axis.y.stickyFloorMs).toBe(DEFAULT_Y_STICKY_MIN_MS);
    expect(onlyMax.axis.y.stickyMs).toBe(1200);
  });

  it('axis.x.gesture overrides the X gesture default', () => {
    const out = resolveAnimationsConfig({ axis: { x: { gesture: 90 } } });
    expect(out.axis.x.gestureMs).toBe(90);
    expect(out.axis.x.settleMs).toBe(DEFAULT_X_SETTLE_MS);
  });

  it('axis.ticks: false disables tick crossfade without touching axes', () => {
    const out = resolveAnimationsConfig({ axis: { ticks: false } });
    expect(out.axis.ticksMs).toBe(0);
    expect(out.axis.y.settleMs).toBe(DEFAULT_Y_SETTLE_MS);
  });
});

describe('ChartInstance.animations propagation', () => {
  // Pin `performance.now()` so the chart's `#applyEngineState` ticks land on
  // the same clock the test's direct `engine.tick(now)` calls use. Without
  // this the engine's `effectiveNow` walks past the wall clock the chart
  // captures inside `emit*`, and zero-duration instant emits get pruned
  // before their slot processor sees them.
  let nowMs = 0;
  beforeEach(() => {
    nowMs = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function makeChart(animations?: boolean | AnimationsConfig): ChartInstance {
    const container = document.createElement('div');
    return new ChartInstance(container, { animations });
  }

  function candleRenderer(
    chart: ChartInstance,
    opts?: Partial<CandlestickSeriesOptions & { id?: string }>,
  ): CandlestickRenderer {
    const id = chart.addSeries('candlestick', opts);
    const entry = (
      chart as unknown as {
        listSeriesForTest: () => Array<{ id: string; renderer: CandlestickRenderer }>;
      }
    )
      .listSeriesForTest()
      .find((s) => s.id === id)!;
    return entry.renderer;
  }

  /**
   * Route data through the chart so the bridge emits entrance + live-track
   * events into the engine. Read the resolved state to see if entrance fired
   * and whether the live OHLC slot snapped to the new close (smoothing off)
   * vs eased toward it (smoothing on). `hasEntry` is true when the chart
   * actually claimed an `entry` slot for the appended candle's time.
   */
  /**
   * Route data through the chart so the bridge emits entrance + live-track
   * events into the engine. Drive the engine forward 1 ms past the emit to
   * resolve zero-duration claims (`entryMs: 0` / `smoothMs: 0`) into their
   * final state; non-zero durations land partway and the assertion below
   * picks that up.
   */
  function addAndAppendCandle(chart: ChartInstance): { hasEntry: boolean; snappedOnUpdate: boolean } {
    const seriesId = chart.addSeries('candlestick');
    chart.setSeriesData(seriesId, [{ time: 10, open: 10, high: 12, low: 9, close: 11 }]);
    chart.appendData(seriesId, { time: 20, open: 10, high: 12, low: 9, close: 11 });

    // Renderer owns the entry registry now; reach in directly to assert
    // whether the chart's appendData routed through the entrance path.
    const renderer = (
      chart as unknown as {
        listSeriesForTest: () => Array<{ id: string; renderer: CandlestickRenderer }>;
      }
    )
      .listSeriesForTest()
      .find((s) => s.id === seriesId)?.renderer as unknown as {
      entries: Map<number, unknown>;
      displayedLast: { close: number } | null;
    };
    const hasEntry = renderer.entries.has(20);

    chart.updateData(seriesId, { time: 20, open: 10, high: 18, low: 9, close: 18 });
    // Drive a render frame so the renderer's `tickAnimations(performance.now())`
    // advances the live-OHLC chase exactly one step.
    nowMs += 1;
    const snappedOnUpdate = renderer.displayedLast?.close === 18;

    return { hasEntry, snappedOnUpdate };
  }

  function addLineAndAppend(chart: ChartInstance): { hasEntry: boolean } {
    const id = chart.addSeries('line');
    chart.setSeriesData(id, [
      { time: 10, value: 5 },
      { time: 20, value: 6 },
    ]);
    chart.appendData(id, { time: 30, value: 8 });

    const renderer = (
      chart as unknown as {
        listSeriesForTest: () => Array<{ id: string; renderer: unknown }>;
      }
    )
      .listSeriesForTest()
      .find((s) => s.id === id)?.renderer as unknown as {
      entries: Array<Map<number, unknown>>;
    };
    const hasEntry = renderer.entries[0]?.has(30) ?? false;

    return { hasEntry };
  }

  it('default: entrance registers an entry; live-tracking smooths', () => {
    const { hasEntry, snappedOnUpdate } = addAndAppendCandle(makeChart());
    expect(hasEntry).toBe(true);
    expect(snappedOnUpdate).toBe(false);
  });

  it('animations: false disables every category', () => {
    const { hasEntry, snappedOnUpdate } = addAndAppendCandle(makeChart(false));
    expect(hasEntry).toBe(false);
    expect(snappedOnUpdate).toBe(true);
  });

  it('animations.series: false disables entrance + smoothing + pulse', () => {
    const { hasEntry, snappedOnUpdate } = addAndAppendCandle(makeChart({ series: false }));
    expect(hasEntry).toBe(false);
    expect(snappedOnUpdate).toBe(true);
  });

  it('animations.series.candlestick.entry: false disables only entrance', () => {
    const { hasEntry, snappedOnUpdate } = addAndAppendCandle(makeChart({ series: { candlestick: { entry: false } } }));
    expect(hasEntry).toBe(false);
    expect(snappedOnUpdate).toBe(false);
  });

  it('animations.series.candlestick.smooth: false disables only live-tracking', () => {
    const { hasEntry, snappedOnUpdate } = addAndAppendCandle(makeChart({ series: { candlestick: { smooth: false } } }));
    expect(hasEntry).toBe(true);
    expect(snappedOnUpdate).toBe(true);
  });

  it('line series also respects the entrance gate', () => {
    const { hasEntry } = addLineAndAppend(makeChart(false));
    expect(hasEntry).toBe(false);
  });

  it('chart-level entry acts as default when series omits it', () => {
    const r = candleRenderer(makeChart({ series: { candlestick: { entry: 800 } } }));
    const opts = (r as unknown as { options: { entryMs?: number } }).options;
    expect(opts.entryMs).toBe(800);
  });

  it('per-series entryMs wins over chart-level default', () => {
    const r = candleRenderer(makeChart({ series: { candlestick: { entry: 800 } } }), { entryMs: 200 });
    const opts = (r as unknown as { options: { entryMs?: number } }).options;
    expect(opts.entryMs).toBe(200);
  });

  it('chart-level smooth: false forces snap even if per-series sets a number', () => {
    const r = candleRenderer(makeChart({ series: { candlestick: { smooth: false } } }), { smoothMs: 500 });
    const opts = (r as unknown as { options: { smoothMs?: number | false } }).options;
    expect(opts.smoothMs).toBe(0);
  });
});

describe('overrides() never emits non-animation visual fields', () => {
  // `updateSeriesOptions` merges `{ ...userOptions, ...overrides(kind) }` with
  // overrides last. If overrides ever leaked a non-animation field, a parent
  // re-render would clobber the user's cornerRadius / painter / projectedFrom.
  // Pin the emitted key set to the entry/smooth/pulse/intro family only.
  const ANIMATION_KEYS = ['entryMs', 'smoothMs', 'pulseMs', 'introMs'];
  const VISUAL_FIELDS = ['cornerRadius', 'barPainter', 'candlePainter', 'linePainter', 'curve', 'projectedFrom'];

  for (const kind of ['bar', 'candlestick', 'line'] as const) {
    it(`overrides('${kind}') with animations off emits only animation keys`, () => {
      const overrides = resolveAnimationsConfig(false).overrides(kind);

      for (const field of VISUAL_FIELDS) {
        expect(overrides).not.toHaveProperty(field);
      }
      for (const key of Object.keys(overrides)) {
        expect(ANIMATION_KEYS).toContain(key);
      }
    });

    // `addSeries` also spreads `defaults(kind)` into the merged options (before
    // user options). It can't clobber a user value, but a leaked visual field
    // would inject an unwanted default, so pin its key set too (plan §8 #21
    // names both overrides() AND defaults()).
    it(`defaults('${kind}') emits only animation keys`, () => {
      for (const cfg of [resolveAnimationsConfig(undefined), resolveAnimationsConfig(false)]) {
        const defaults = cfg.defaults(kind);

        for (const field of VISUAL_FIELDS) {
          expect(defaults).not.toHaveProperty(field);
        }
        for (const key of Object.keys(defaults)) {
          expect(ANIMATION_KEYS).toContain(key);
        }
      }
    });
  }
});
