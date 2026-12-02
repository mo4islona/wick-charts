import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PieRenderer } from '../../series/pie';
import type { PieSliceData } from '../../types';
import { buildRenderContext } from '../helpers/render-context';

const SLICES: PieSliceData[] = [
  { label: 'A', value: 50 },
  { label: 'B', value: 30 },
  { label: 'C', value: 20 },
];

/**
 * Pie hover/explode animation is driven by `performance.now()` deltas inside `render()`.
 * Tests stub `performance.now` so we can advance virtual time and observe the
 * `sliceOffsets` state machine deterministically (no real RAF involved).
 */
describe('PieRenderer — slice explode animation', () => {
  let now = 0;
  beforeEach(() => {
    now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function advance(ms: number): void {
    now += ms;
  }

  function renderFrame(r: PieRenderer): void {
    const { ctx } = buildRenderContext();
    r.render(ctx);
  }

  function offsetOf(r: PieRenderer, index: number): number {
    return r._inspectSliceOffsets()[index];
  }

  it('settles needsAnimation when every slice value is non-drawable (total <= 0)', () => {
    const r = new PieRenderer({ animate: true });
    r.setData([
      { label: 'A', value: 0 },
      { label: 'B', value: 0 },
    ]);

    // The first render bails before painting (total <= 0). It must settle
    // the reveal clocks instead of leaving needsAnimation latched true —
    // that kept the frame scheduler busy-looping over a blank chart forever.
    renderFrame(r);

    expect(r.needsAnimation).toBe(false);
  });

  it('settles needsAnimation after data is cleared mid-reveal', () => {
    const r = new PieRenderer({ animate: true });
    r.setData(SLICES);
    renderFrame(r);

    advance(50); // mid-reveal
    r.setData([]);
    renderFrame(r);

    expect(r.needsAnimation).toBe(false);
  });

  it('animates over many frames instead of snapping in one', () => {
    const r = new PieRenderer({ animate: true });
    r.setData(SLICES);
    renderFrame(r); // prime lastRenderTime
    r.setHoverIndex(1);

    // Advance by a single 60fps frame and render. Offset should be partial,
    // not fully at 1 — that would mean it snapped straight to the target.
    advance(16);
    renderFrame(r);
    const afterOneFrame = offsetOf(r, 1);
    expect(afterOneFrame).toBeGreaterThan(0);
    expect(afterOneFrame).toBeLessThan(0.5);
    expect(r.needsAnimation).toBe(true);
  });

  it('reaches the hovered target after enough frames', () => {
    const r = new PieRenderer({ animate: true });
    r.setData(SLICES);
    renderFrame(r);
    r.setHoverIndex(2);

    for (let i = 0; i < 60; i++) {
      advance(16);
      renderFrame(r);
    }
    expect(offsetOf(r, 2)).toBeGreaterThan(0.99);
    expect(r.needsAnimation).toBe(false);
  });

  // Regression: lastRenderTime would go stale once `needsAnimation` returned
  // false (no markDirty → no renders). The next hover then computed a huge dt
  // and `lerp(_, _, speed * dt)` clamped t to 1, snapping the new slice fully
  // exploded in one frame. Symptom in the docs app: "animation works a few
  // times then stops" — really, it teleports after any idle gap.
  it('does not snap when the next hover happens after a long idle gap', () => {
    const r = new PieRenderer({ animate: true });
    r.setData(SLICES);
    renderFrame(r);

    // First hover, run to completion.
    r.setHoverIndex(0);
    for (let i = 0; i < 60; i++) {
      advance(16);
      renderFrame(r);
    }
    expect(offsetOf(r, 0)).toBeGreaterThan(0.99);
    expect(r.needsAnimation).toBe(false);

    // User stares at the exploded slice for 5 seconds — no renders happen.
    advance(5000);

    // Move to a different slice. The first frame after the idle must NOT
    // collapse the old slice or fully explode the new one.
    r.setHoverIndex(2);
    advance(16);
    renderFrame(r);

    const oldOffset = offsetOf(r, 0);
    const newOffset = offsetOf(r, 2);
    // Old slice should still be near fully exploded; not snapped to 0.
    expect(oldOffset).toBeGreaterThan(0.5);
    // New slice should have only started its animation, not jumped to 1.
    expect(newOffset).toBeLessThan(0.5);
    expect(r.needsAnimation).toBe(true);
  });

  it('animates retraction when hover clears', () => {
    const r = new PieRenderer({ animate: true });
    r.setData(SLICES);
    renderFrame(r);

    r.setHoverIndex(1);
    for (let i = 0; i < 60; i++) {
      advance(16);
      renderFrame(r);
    }
    expect(offsetOf(r, 1)).toBeGreaterThan(0.99);

    r.setHoverIndex(-1);
    advance(16);
    renderFrame(r);
    const partial = offsetOf(r, 1);
    expect(partial).toBeLessThan(1);
    expect(partial).toBeGreaterThan(0.3); // smooth, not snapped
    expect(r.needsAnimation).toBe(true);
  });
});

/** Sweep of each painted slice in radians, read from the outer `arc` calls (`padAngle: 0`, no labels, pie). */
function sweeps(r: PieRenderer): number[] {
  const { ctx, spy } = buildRenderContext();
  r.render(ctx);

  return spy.callsOf('arc').map((call) => (call.args[4] as number) - (call.args[3] as number));
}

/** The global test setup reports `prefers-reduced-motion: reduce`; tween tests swap in a motion-allowing one. */
const reducedMotionStub = globalThis.matchMedia;

function allowMotion(): void {
  globalThis.matchMedia = ((query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }) as unknown as MediaQueryList) as typeof globalThis.matchMedia;
}

describe('PieRenderer — slice resize on a data update', () => {
  const FLAT = { padAngle: 0, cornerRadius: 0, sliceLabels: { mode: 'none' as const }, entryMs: 0 as const };
  let now = 0;

  beforeEach(() => {
    now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    allowMotion();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    globalThis.matchMedia = reducedMotionStub;
  });

  it('eases each slice from its drawn share to its new share', () => {
    const r = new PieRenderer({ ...FLAT, updateMs: 400 });
    r.setData([
      { label: 'A', value: 50 },
      { label: 'B', value: 50 },
    ]);
    sweeps(r);

    r.setData([
      { label: 'A', value: 75 },
      { label: 'B', value: 25 },
    ]);
    expect(r.needsAnimation).toBe(true);

    const start = sweeps(r);
    expect(start[0]).toBeCloseTo(Math.PI, 5);

    now += 200;
    const middle = sweeps(r);
    expect(middle[0]).toBeGreaterThan(Math.PI);
    expect(middle[0]).toBeLessThan(1.5 * Math.PI);
    expect(middle[0] + middle[1]).toBeCloseTo(2 * Math.PI, 5);

    now += 1000;
    const end = sweeps(r);
    expect(end[0]).toBeCloseTo(1.5 * Math.PI, 5);
    expect(r.needsAnimation).toBe(false);
  });

  it('keeps its speed when a fast feed retargets mid-flight', () => {
    const r = new PieRenderer({ ...FLAT, updateMs: 500 });
    r.setData([
      { label: 'A', value: 50 },
      { label: 'B', value: 50 },
    ]);
    sweeps(r);

    const drawn: number[] = [];
    const frame = () => {
      now += 16;
      drawn.push(sweeps(r)[0]);
    };

    r.setData([
      { label: 'A', value: 75 },
      { label: 'B', value: 25 },
    ]);
    for (let i = 0; i < 12; i++) {
      frame();
    }

    r.setData([
      { label: 'A', value: 80 },
      { label: 'B', value: 20 },
    ]);
    frame();

    const stepBefore = drawn[11] - drawn[10];
    const stepAfter = drawn[12] - drawn[11];
    // An easing restart would start the new glide at its top speed: a visible kick.
    expect(stepAfter).toBeLessThan(stepBefore * 1.2);
    expect(stepAfter).toBeGreaterThan(stepBefore * 0.8);
  });

  it('grows a new slice from zero', () => {
    const r = new PieRenderer({ ...FLAT, updateMs: 400 });
    r.setData([
      { label: 'A', value: 1 },
      { label: 'B', value: 1 },
    ]);
    sweeps(r);

    r.setData([
      { label: 'A', value: 1 },
      { label: 'B', value: 1 },
      { label: 'C', value: 2 },
    ]);
    const start = sweeps(r);
    // A slice with no sweep draws no arc yet.
    expect(start).toHaveLength(2);

    now += 1500;
    const end = sweeps(r);
    expect(end[2]).toBeCloseTo(Math.PI, 5);
  });

  it('keeps both sweeps of a repeated label when unchanged data is sent again', () => {
    const r = new PieRenderer({ ...FLAT, updateMs: 400 });
    const data = [
      { label: 'A', value: 25 },
      { label: 'A', value: 75 },
    ];
    r.setData(data);
    sweeps(r);

    r.setData(data.map((slice) => ({ ...slice })));
    expect(r.needsAnimation).toBe(false);

    const drawn = sweeps(r);
    expect(drawn[0]).toBeCloseTo(0.5 * Math.PI, 5);
    expect(drawn[1]).toBeCloseTo(1.5 * Math.PI, 5);
  });

  it('keeps the pie size when a percent label changes width', () => {
    const r = new PieRenderer({ padAngle: 0, cornerRadius: 0, entryMs: 0, updateMs: false });
    const radius = (): number => {
      const { ctx, spy } = buildRenderContext({ mediaWidth: 500, mediaHeight: 600 });
      r.render(ctx);

      return Math.max(...spy.callsOf('arc').map((call) => call.args[2] as number));
    };

    // "B  9.5%" is one character longer than "B  10%".
    r.setData([
      { label: 'A', value: 90.5 },
      { label: 'B', value: 9.5 },
    ]);
    const before = radius();

    r.setData([
      { label: 'A', value: 90 },
      { label: 'B', value: 10 },
    ]);
    expect(radius()).toBe(before);
  });

  it('snaps to the new data with `updateMs: false`', () => {
    const r = new PieRenderer({ ...FLAT, updateMs: false });
    r.setData([
      { label: 'A', value: 1 },
      { label: 'B', value: 1 },
    ]);
    sweeps(r);

    r.setData([
      { label: 'A', value: 3 },
      { label: 'B', value: 1 },
    ]);
    expect(r.needsAnimation).toBe(false);
    expect(sweeps(r)[0]).toBeCloseTo(1.5 * Math.PI, 5);
  });
});
