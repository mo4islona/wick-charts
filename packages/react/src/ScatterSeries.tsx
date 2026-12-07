import { useEffect, useLayoutEffect, useRef } from 'react';

import {
  EMPTY_SCATTER_SYNC_STATE,
  type ScatterData,
  type ScatterPointInput,
  ScatterSeriesDef,
  type ScatterSeriesOptions,
  type ScatterSyncState,
  syncScatterData,
  toLayers,
} from '@wick-charts/core';

import { useChartInstance } from './context';
import { useStableOptions } from './use-stable-options';

export interface ScatterSeriesProps {
  /**
   * Markers to draw — a flat `{ time, value, size?, color?, shape?, label? }[]`,
   * or `{ label, color?, data }` to name the series and set its color (a
   * function color paints each point by value). Several points can share a
   * `time`. Time accepts ms or `Date`.
   */
  data: ScatterData;
  /** Visual options override — radius range, shape, opacity, outline, entrance / intro / smoothing. */
  options?: Partial<ScatterSeriesOptions>;
  /** Stable series ID — same value across remounts. */
  id?: string;
  /** Show/hide the series without unmounting it — excludes it from the Y-range fit and tooltip/legend. Default `true`. Live. */
  visible?: boolean;
  /** Named Y scale from the container's `scales` — autoscales on its own, sharing the time axis. Default: the default scale. Live. */
  scale?: string;
}

export function ScatterSeries({ data, options, id: idProp, visible, scale }: ScatterSeriesProps) {
  const chart = useChartInstance();
  const seriesRef = useRef<string | null>(null);
  const prevSyncRef = useRef<ScatterSyncState>(EMPTY_SCATTER_SYNC_STATE);
  const stableOptions = useStableOptions(options);

  useLayoutEffect(() => {
    const label = toLayers<ScatterPointInput>(data)[0].label;
    const id = chart.addSeries(ScatterSeriesDef, { ...options, scale, id: idProp, label });
    seriesRef.current = id;

    return () => {
      chart.removeSeries(id);
      seriesRef.current = null;
      prevSyncRef.current = EMPTY_SCATTER_SYNC_STATE;
    };
  }, [chart, idProp]);

  useLayoutEffect(() => {
    const id = seriesRef.current;
    if (!id) return;

    prevSyncRef.current = syncScatterData({ chart, id, data, prev: prevSyncRef.current });
    // A new `idProp` re-creates the series empty, so the data goes in again.
  }, [chart, data, idProp]);

  useEffect(() => {
    const id = seriesRef.current;
    if (!id) return;

    chart.updateSeriesOptions(id, stableOptions ? { ...stableOptions, scale } : { scale });
  }, [chart, stableOptions, scale]);

  useEffect(() => {
    const id = seriesRef.current;
    if (!id) return;

    // `idProp` re-applies the flag to a freshly recreated series, which starts visible.
    chart.setSeriesVisible(id, visible ?? true);
  }, [chart, visible, idProp]);

  return null;
}
