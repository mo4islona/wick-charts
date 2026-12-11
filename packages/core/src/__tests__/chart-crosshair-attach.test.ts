import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChartInstance } from '../chart';
import { LineRenderer, LineSeriesDef } from '../series/line';
import { installRaf, makeChartContainer } from './helpers/fake-raf';

const DATA = Array.from({ length: 10 }, (_, i) => ({ time: (i + 1) * 60_000, value: 10 + i }));

describe('ChartInstance — crosshair attach', () => {
  let raf: ReturnType<typeof installRaf>;
  let container: HTMLElement;
  let chart: ChartInstance | null = null;

  beforeEach(() => {
    raf = installRaf();
    container = makeChartContainer();
  });

  afterEach(() => {
    chart?.destroy();
    chart = null;
    container.remove();
    raf.uninstall();
    vi.restoreAllMocks();
  });

  function create(options: { crosshair?: 'always' | 'component' }): ChartInstance {
    const created = new ChartInstance(container, { animations: false, ...options });
    const id = created.addSeries(LineSeriesDef);
    created.setSeriesData(id, DATA);
    raf.flush(4);

    return created;
  }

  /** Run the frames that `change` queues; the line's overlay must draw again, with the crosshair. */
  function dotsAfter(change: () => void): boolean {
    const overlay = vi.spyOn(LineRenderer.prototype, 'drawOverlay');
    change();
    raf.flush(2);
    const args = overlay.mock.lastCall?.[0];
    overlay.mockRestore();

    expect(args, 'the overlay draws again').toBeDefined();
    // The series keep the position for their own hover, as the depth glow.
    expect(args?.crosshair).not.toBeNull();

    return args?.crosshairDots !== false;
  }

  it('draws the crosshair on every hover by default', () => {
    chart = create({});
    const target = chart;

    expect(dotsAfter(() => target.setCrosshair({ time: 5 * 60_000, y: 14 }))).toBe(true);
  });

  it('draws the crosshair only while a component is attached, under a still pointer', () => {
    chart = create({ crosshair: 'component' });
    const target = chart;
    expect(dotsAfter(() => target.setCrosshair({ time: 5 * 60_000, y: 14 }))).toBe(false);

    let detach: () => void = () => {};
    expect(
      dotsAfter(() => {
        detach = target.attachCrosshair();
      }),
    ).toBe(true);

    expect(dotsAfter(() => detach())).toBe(false);

    // A second call does nothing: one component detaches once.
    detach();
    expect(raf.step()).toBe(0);
  });

  it('queues no frame when a component detaches from a destroyed chart', () => {
    const target = create({ crosshair: 'component' });
    const detach = target.attachCrosshair();
    // A loading edge keeps the overlay ticking while the chart lives.
    target.setEdgeState('left', 'loading');
    raf.flush(2);

    target.destroy();
    detach();

    expect(raf.step()).toBe(0);
  });
});
