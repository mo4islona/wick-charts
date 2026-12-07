import { mount } from '@vue/test-utils';
import type { ChartInstance, ScatterData, ScatterPointInput } from '@wick-charts/core';
import { ChartContainer, ScatterSeries, catppuccin } from '@wick-charts/vue';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type Ref, defineComponent, h, nextTick, ref } from 'vue';

import { flushAllRaf, installRaf, uninstallRaf } from '../../../react/src/__tests__/helpers/raf';

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await nextTick();
    flushAllRaf();
  }
}

function sizeDescendants(host: HTMLElement, width = 800, height = 400): () => void {
  Object.defineProperty(host, 'clientWidth', { value: width, configurable: true });
  Object.defineProperty(host, 'clientHeight', { value: height, configurable: true });
  host.getBoundingClientRect = () =>
    ({ x: 0, y: 0, top: 0, left: 0, bottom: height, right: width, width, height, toJSON: () => ({}) }) as DOMRect;
  const origRect = HTMLDivElement.prototype.getBoundingClientRect;
  HTMLDivElement.prototype.getBoundingClientRect = function patched() {
    const r = origRect.call(this);
    if (r.width > 0 && r.height > 0) return r;
    if (this === host || host.contains(this)) {
      return {
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        bottom: height,
        right: width,
        width,
        height,
        toJSON: () => ({}),
      } as DOMRect;
    }

    return r;
  };

  return () => {
    HTMLDivElement.prototype.getBoundingClientRect = origRect;
  };
}

const trades: ScatterPointInput[] = [
  { time: 1, value: 10, size: 2 },
  { time: 2, value: 12, size: 5 },
  { time: 2, value: 14, size: 1 },
];

let host: HTMLElement;

function mountScatter(props: { data: Ref<ScatterData>; show?: Ref<boolean> }) {
  let captured: ChartInstance | null = null;
  const App = defineComponent({
    setup() {
      return () =>
        h(
          ChartContainer,
          {
            theme: catppuccin.theme,
            onReady: (c: ChartInstance) => {
              captured = c;
            },
          },
          () => (props.show?.value === false ? [] : [h(ScatterSeries, { id: 'trades', data: props.data.value })]),
        );
    },
  });
  const wrapper = mount(App, { attachTo: host });

  return {
    chart: (): ChartInstance => {
      if (!captured) throw new Error('chart not captured');

      return captured;
    },
    unmount: () => wrapper.unmount(),
  };
}

describe('Vue <ScatterSeries>', () => {
  let restore: () => void;

  beforeEach(() => {
    installRaf();
    host = document.createElement('div');
    document.body.appendChild(host);
    restore = sizeDescendants(host);
  });

  afterEach(() => {
    restore();
    host.remove();
    uninstallRaf();
  });

  it('mounts a scatter series with every point', async () => {
    const view = mountScatter({ data: ref(trades) });
    await settle();

    expect(view.chart().getSeriesIds()).toContain('trades');
    expect(view.chart().getLastData('trades')).toMatchObject({ time: 2, value: 14 });

    view.unmount();
  });

  it('syncs appended points through the watcher', async () => {
    const data: Ref<ScatterData> = ref(trades);
    const view = mountScatter({ data });
    await settle();

    data.value = [...trades, { time: 3, value: 9, size: 4 }];
    await settle();

    expect(view.chart().getLastData('trades')).toMatchObject({ time: 3, value: 9 });

    view.unmount();
  });

  it('takes the series label and color from a named layer', async () => {
    const view = mountScatter({ data: ref({ label: 'Fills', color: '#abcdef', data: trades }) });
    await settle();

    expect(view.chart().getSeriesLabel('trades')).toBe('Fills');
    expect(view.chart().getSeriesColor('trades')).toBe('#abcdef');

    view.unmount();
  });

  it('removes the series when the component unmounts', async () => {
    const show = ref(true);
    const view = mountScatter({ data: ref(trades), show });
    await settle();

    show.value = false;
    await settle();

    expect(view.chart().getSeriesIds()).not.toContain('trades');

    view.unmount();
  });
});
