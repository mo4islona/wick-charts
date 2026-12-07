import { BandSeriesDef } from './band';
import { BarSeriesDef } from './bar';
import { CandlestickSeriesDef } from './candlestick';
import { registerSeriesDefinition } from './definition';
import { DepthSeriesDef } from './depth';
import { GaugeSeriesDef } from './gauge';
import { HeatmapSeriesDef } from './heatmap';
import { HistogramSeriesDef } from './histogram';
import { LineSeriesDef } from './line';
import { PieSeriesDef } from './pie';
import { RadarSeriesDef } from './radar';
import { RadialProgressSeriesDef } from './radial-progress';
import { SankeySeriesDef } from './sankey';
import { ScatterSeriesDef } from './scatter';

/**
 * Register the thirteen built-in series so the string form
 * `chart.addSeries('line', …)` resolves. Call it once at startup.
 *
 * Importing this helper pulls every renderer into the bundle — hosts that
 * care about size should pass definitions directly instead:
 * `chart.addSeries(LineSeriesDef, options)`.
 */
export function registerBuiltinSeries(): void {
  registerSeriesDefinition(CandlestickSeriesDef);
  registerSeriesDefinition(LineSeriesDef);
  registerSeriesDefinition(BarSeriesDef);
  registerSeriesDefinition(BandSeriesDef);
  registerSeriesDefinition(PieSeriesDef);
  registerSeriesDefinition(HeatmapSeriesDef);
  registerSeriesDefinition(DepthSeriesDef);
  registerSeriesDefinition(SankeySeriesDef);
  registerSeriesDefinition(GaugeSeriesDef);
  registerSeriesDefinition(RadialProgressSeriesDef);
  registerSeriesDefinition(RadarSeriesDef);
  registerSeriesDefinition(HistogramSeriesDef);
  registerSeriesDefinition(ScatterSeriesDef);
}
