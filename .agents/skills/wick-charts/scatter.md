# Scatter

`<ScatterSeries>` draws one marker per point at `(time, value)` on the time axis: trades sized by quantity over candles, events, anomalies, fills. Each point can set its own size, color, shape and label. Options: `ScatterSeriesOptions` in the installed types ([how to read them](SKILL.md#props-and-options-read-the-installed-types)).

```tsx
const trades = fills.map((f) => ({
  time: f.time,
  value: f.price,
  size: f.qty,
  color: f.side === 'buy' ? '#26a69a' : '#ef5350',
  label: f.side,
}));

<ChartContainer>
  <CandlestickSeries data={candles} />
  <ScatterSeries data={{ label: 'Trades', data: trades }} options={{ radius: { min: 3, max: 16 } }} />
  <Tooltip />
  <Crosshair />
  <YAxis />
  <XAxis />
</ChartContainer>
```

```vue
<script setup lang="ts">
import type { OHLCInput, ScatterPointInput } from '@wick-charts/vue';
import { CandlestickSeries, ChartContainer, Crosshair, ScatterSeries, Tooltip, XAxis, YAxis } from '@wick-charts/vue';

defineProps<{ candles: OHLCInput[]; trades: ScatterPointInput[] }>();
</script>

<template>
  <ChartContainer>
    <CandlestickSeries :data="candles" />
    <ScatterSeries :data="{ label: 'Trades', data: trades }" :options="{ radius: { min: 3, max: 16 } }" />
    <Tooltip />
    <Crosshair />
    <YAxis />
    <XAxis />
  </ChartContainer>
</template>
```

```svelte
<script lang="ts">
  import type { OHLCInput, ScatterPointInput } from '@wick-charts/svelte';
  import { CandlestickSeries, ChartContainer, Crosshair, ScatterSeries, Tooltip, XAxis, YAxis } from '@wick-charts/svelte';

  let { candles, trades }: { candles: OHLCInput[]; trades: ScatterPointInput[] } = $props();
</script>

<ChartContainer>
  <CandlestickSeries data={candles} />
  <ScatterSeries data={{ label: 'Trades', data: trades }} options={{ radius: { min: 3, max: 16 } }} />
  <Tooltip />
  <Crosshair />
  <YAxis />
  <XAxis />
</ChartContainer>
```

- **Data:** `{ time, value, size?, color?, shape?, label? }[]`, or `{ label, color?, data }` to name the series and set its color. A function `color` paints each point by its value. Several points can share one `time`. A `null` value draws nothing. Time axis only. Imperative: `chart.addSeries(ScatterSeriesDef, options)`, then `setSeriesData(id, points)`.
- **Size:** `size` maps to the radius on an area-proportional (square-root) scale: `maxSize` (default: the largest `size` in the data) gets `radius.max`, and no marker is smaller than `radius.min`. Defaults: `{ min: 3, max: 16 }`. A point without `size` draws at `radius.min`. A number `radius` draws every marker at that radius and ignores `size`.
- **Look:** `shape` is `'circle'` (default), `'square'`, `'triangle'` or `'diamond'`; each covers the same area as the circle. A point's own `color` / `shape` win over the series ones. Fill at `fillOpacity` (0.3), outline at full opacity (`stroke: { width: 1 }`; `width: 0` draws none). The series color defaults to the next `theme.seriesColors` entry.
- **Z-order:** series draw in mount order. Mount `<ScatterSeries>` after a `<CandlestickSeries>` or `<LineSeries>` to put the markers on top.
- **Hover:** the pointer picks the nearest marker within its radius (at least 5 px); the marker draws opaque with a halo. `<Tooltip>` lists that marker only, not the point nearest in time: its time, `label` as the row name (else the series label), its color, and `value · size N`. With nothing under the pointer the series has no row. `chart.getHoveredData(id)` reads that marker, while `chart.getDataAtTime(id, t)` returns the point nearest `t` (an annotation snaps to it); `pointClick` carries `spatialHit: { seriesId, index }` for the marker clicked.
- **Live updates:** pass a new array. A few points added at the end, also at a time already present, and old points dropped from the front take the append path: each new marker scales in and fades in over `entryMs` (300). Any other change replaces the data. `updateLastPoint` eases the last marker's value and size over `smoothMs` (250). The first data pops in left to right over `introMs` (500). Chart-level: `animations.series.scatter` with `entry` / `intro` / `smooth` / `cluster`, or `false`.
- **Clusters:** markers that overlap on screen merge into one, on by default. A cluster sits at the size-weighted mean of its points (for trades, the VWAP), its radius comes from the sum of the sizes (from the count when no point has a size), and the count shows inside when the radius is 8 px or more. Only markers of the same color and shape merge, so buys and sells stay apart; `cluster: { key: (p) => p.side }` sets your own rule, and `cluster: false` draws every marker. Clusters change only at zoom steps of √2, so a pan or a small zoom keeps them. A zoom in splits clusters again: the markers fly out of the cluster they split from, and on a zoom out into the one they fold into, over `clusterMs` (300), and the count rolls from the old number to the new one. A cloud whose density is the message (request latency, every print of a tape) reads better with `cluster: false`.
- **Cluster hover:** the tooltip row reads `×12 · 41,100 – 41,400 · size 34.5` (count, value range, total size), with the shared `label` of the points, else the series label. The snapshot's `data` is a `ScatterCluster` (`count`, `minValue`, `maxValue`, `points`, plus the mean `time` / `value` and the sum `size`); `isScatterCluster` tells it apart in a custom tooltip. `pointClick`'s `spatialHit.index` is the cluster's largest point.
- **Large sets:** markers draw in one path per color and shape, and clustering is linear in the marker count, so 50k points pan and zoom smoothly. Keep the number of distinct colors small.
