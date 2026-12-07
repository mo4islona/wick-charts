<script setup lang="ts">
import type { ScatterData, ScatterPointInput, ScatterSyncState } from '@wick-charts/core';
import { EMPTY_SCATTER_SYNC_STATE, ScatterSeriesDef, syncScatterData, toLayers } from '@wick-charts/core';
import { onMounted, onUnmounted, ref, watch } from 'vue';

import { rawSeriesData, seriesDataSource } from './composables';
import { useChartInstance } from './context';
import type { ScatterSeriesProps } from './props';

const props = withDefaults(
  defineProps<ScatterSeriesProps>(),
  // An absent Boolean-typed prop casts to `false` without an explicit default.
  { visible: true },
);

const chart = useChartInstance();
const seriesId = ref<string | null>(null);
let prevSync: ScatterSyncState = EMPTY_SCATTER_SYNC_STATE;

function applyData(id: string, data: ScatterData): void {
  prevSync = syncScatterData({ chart, id, data, prev: prevSync });
}

onMounted(() => {
  const id = chart.addSeries(ScatterSeriesDef, {
    ...props.options,
    scale: props.scale,
    id: props.id,
    label: toLayers<ScatterPointInput>(props.data)[0].label,
  });
  seriesId.value = id;
  // The data watcher is lazy, so the first data applies here.
  applyData(id, rawSeriesData(props.data));
  chart.setSeriesVisible(id, props.visible);
});

onUnmounted(() => {
  if (seriesId.value) chart.removeSeries(seriesId.value);
});

watch(
  seriesDataSource(() => props.data),
  () => {
    const id = seriesId.value;
    if (!id) return;

    applyData(id, rawSeriesData(props.data));
  },
);

watch(
  () => [props.options, props.scale] as const,
  ([options, scale]) => {
    if (!seriesId.value) return;

    chart.updateSeriesOptions(seriesId.value, options ? { ...options, scale } : { scale });
  },
  { deep: true },
);

watch(
  () => props.visible,
  (visible) => {
    if (seriesId.value) chart.setSeriesVisible(seriesId.value, visible);
  },
);
</script>

<template><span v-if="false" /></template>
