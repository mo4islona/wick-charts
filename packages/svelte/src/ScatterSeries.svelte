<script lang="ts">
import type { ScatterData, ScatterPointInput, ScatterSeriesOptions, ScatterSyncState } from '@wick-charts/core';
import { EMPTY_SCATTER_SYNC_STATE, ScatterSeriesDef, syncScatterData, toLayers } from '@wick-charts/core';
import { onDestroy, onMount } from 'svelte';
import { get } from 'svelte/store';

import { getChartContext } from './context.js';

/**
 * Markers to draw — a flat `{ time, value, size?, color?, shape?, label? }[]`,
 * or `{ label, color?, data }` to name the series and set its color (a
 * function color paints each point by value). Several points can share a
 * `time`. Time accepts ms or `Date`.
 */
export let data: ScatterData;
/** Visual options override — radius range, shape, opacity, outline, entrance / intro / smoothing. */
export let options: Partial<ScatterSeriesOptions> | undefined = undefined;
/** Stable series ID — same value across remounts. */
export let id: string | undefined = undefined;
/** Show/hide the series without unmounting it — excludes it from the Y-range fit and tooltip/legend. Default `true`. Live. */
export let visible: boolean = true;
/** Named Y scale from the container's `scales` — autoscales on its own, sharing the time axis. Default: the default scale. Live. */
export let scale: string | undefined = undefined;

const chartStore = getChartContext();
let seriesId: string | null = null;
// A non-reactive container: the reactive data block writes it without depending on it.
const sync: { state: ScatterSyncState } = { state: EMPTY_SCATTER_SYNC_STATE };

onMount(() => {
  const chart = get(chartStore);
  if (!chart) return;

  seriesId = chart.addSeries(ScatterSeriesDef, {
    ...options,
    scale,
    id,
    label: toLayers<ScatterPointInput>(data)[0].label,
  });
  chart.setSeriesVisible(seriesId, visible);
});

onDestroy(() => {
  const chart = get(chartStore);
  if (seriesId && chart) chart.removeSeries(seriesId);
  seriesId = null;
  sync.state = EMPTY_SCATTER_SYNC_STATE;
});

$: {
  const chart = $chartStore;
  const sid = seriesId;
  if (sid && chart) {
    sync.state = syncScatterData({ chart, id: sid, data, prev: sync.state });
  }
}

$: {
  const chart = $chartStore;
  if (seriesId && chart) {
    chart.updateSeriesOptions(seriesId, options ? { ...options, scale } : { scale });
  }
}

$: {
  const chart = $chartStore;
  if (seriesId && chart) {
    chart.setSeriesVisible(seriesId, visible);
  }
}
</script>
