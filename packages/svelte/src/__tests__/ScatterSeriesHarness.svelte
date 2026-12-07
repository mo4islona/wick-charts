<script lang="ts">
import type { ChartInstance, ScatterData } from '@wick-charts/core';
import { ChartContainer, ScatterSeries, catppuccin } from '@wick-charts/svelte';

import ChartProbe from './ChartProbe.svelte';

export let data: ScatterData = [];
export let show = true;
export let onChart: (chart: ChartInstance) => void = () => {};
</script>

<ChartContainer theme={catppuccin.theme}>
  <ChartProbe {onChart} />
  {#if show}
    <ScatterSeries id="trades" {data} />
  {/if}
</ChartContainer>
