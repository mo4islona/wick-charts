// Chart

export type { AnimationsConfig } from './animation/config';
// Shared `prefers-reduced-motion` probe. Decorative motion (intro waves, badge
// hops, the gridline reveal) collapses to a snap when it reports true; the
// framework `YLabel`s read it to keep the badge in step.
export { prefersReducedMotion } from './animation/reduced-motion';
// Built-in transitions. Each factory lives in its own module so unused
// curves tree-shake out — import only the ones you need. `spring` is the
// universal critically-damped spring; pass `<YRange>` to plug it into the
// Y axis or `<VisibleRange>` for X.
export { spring } from './animation/spring';
export type { AnimationTime, Milliseconds } from './animation/time';
export { parseAnimationTime } from './animation/time';
// Y-bound transition contract.
export type { RetargetOptions, Transition, TransitionContext, TransitionFactory } from './animation/transition';
// Push-model viewport state machine — owns X / Y range animation and exposes
// `getAnimationState` / `getTarget` to renderers and scales.
export {
  type AnimationState,
  type PanZoomOptions,
  type ProgrammaticZoomOptions,
  type SnapTarget,
  type ViewportEngine,
  type ViewportEngineOptions,
  createViewportEngine,
} from './animation/viewport-engine';
export { hermite } from './animation/y-range-hermite';
export { snap } from './animation/y-range-snap';
// Axis helpers
export type { MountAxisLabelsOptions } from './axis/dom-labels';
export { mountAxisLabels } from './axis/dom-labels';
// Bitmap-space geometry a custom series' `render(ctx)` draws into — see `ctx.scope`.
export type { BitmapCoordinateSpace, ChartSurface } from './canvas-manager';
export type {
  AxisLabelCover,
  AxisLabelCoverOptions,
  ChartOptions,
  EdgeReachedInfo,
  EdgeSide,
  EdgeState,
  FadeConfig,
  GridOptions,
  PointClickInfo,
  SeriesHoverInfo,
} from './chart';
export { ChartInstance } from './chart';
export type { AccessibilityConfig } from './chart/accessibility';
export type {
  BadgeChartQuery,
  BadgeFrameInput,
  BadgeFrameOutput,
  ResolvedAnimate,
  YLabelAnimate,
  YLabelAnimateOptions,
  YLabelSeriesQuery,
} from './chart/badge-animator';
// Last-value badge motion — a value spring for the append glide plus the
// initial-load count-up / fade-in. Framework `YLabel`s drive it per rAF frame
// so React / Vue / Svelte animate the badge identically. The `resolveAnimate` /
// `firstVisibleValue` helpers live here too so the three wrappers stay thin
// and share one set of defaults.
export {
  BadgeAnimator,
  firstVisibleValue,
  resolveAnimate,
  resolveYLabelSeriesId,
  yLabelFractionDigits,
} from './chart/badge-animator';
// The crosshair's X-axis pill, as `chart.getCrosshairXLabel(pos)` returns it for a custom crosshair overlay.
export type { CrosshairXLabel } from './components/crosshair';
// Pluggable-function contract for a `chart.setEdgeIndicator(side, fn)` painter
// — same shape as the series intro animations. Drives the `loading` visual an
// `EdgeLoader`-style edge-of-data fetch shows in its overshoot zone; `null`
// falls back to the built-in three-dot spinner. `skeletonLoadingIndicator`
// is a peer of a custom fn, not a privileged default.
export type { LoadingIndicatorArgs, LoadingIndicatorFn, PlaceholderBar } from './components/loading-indicator';
export { skeletonLoadingIndicator } from './components/loading-indicator';
// Markers — point annotations (event markers) pinned to time/value, drawn on the
// overlay layer. Kept out of the series model, so excluded from tooltips, the
// legend, and Y-range autoscale. Add via `chart.addMarker(config)`.
export type { MarkerConfig, MarkerShape } from './components/marker';
// Reference lines — horizontal thresholds / baselines (pinned to a value) or
// vertical event boundaries (pinned to a time), drawn on the overlay layer.
// Kept out of the series model. Add via `chart.addLine(config)`.
export type {
  ReferenceLineConfig,
  ReferenceLineOrientation,
  ReferenceLineStyle,
} from './components/reference-line';
// Time regions — translucent vertical bands shading a time interval (anomaly /
// maintenance windows), drawn on the main layer behind the series. Kept out of
// the series model. Add via `chart.addRegion(config)`.
export type { TimeRegionConfig, TimeRegionEnd } from './components/time-region';
// Heikin-Ashi — a pure OHLC transform plus an O(1) incremental form for live feeds.
export type { HeikinAshiStream } from './data/heikin-ashi';
export { heikinAshi, heikinAshiStream } from './data/heikin-ashi';
export type { HistogramSyncState, SyncHistogramLayersArgs } from './data/histogram-sync';
export { EMPTY_HISTOGRAM_SYNC_STATE, syncHistogramLayers, toHistogramLayers } from './data/histogram-sync';
export type { ScatterSyncState, SyncScatterDataArgs } from './data/scatter-sync';
export { EMPTY_SCATTER_SYNC_STATE, syncScatterData } from './data/scatter-sync';
export type { ValueStats } from './data/store';
// Series data reconciliation — shared by the React / Vue / Svelte wrappers so
// every framework picks the same cheapest-correct mutation (append / keepLast /
// update / replace) and streams without Y-snapping.
export type { SeriesSyncState, SyncLayersArgs, SyncSeriesLayerArgs } from './data/sync';
export { EMPTY_SYNC_STATE, syncLayers, syncSeriesLayer, toLayers } from './data/sync';
export type {
  AnnotationsDescription,
  ChartDescription,
  DescribeIssue,
  DescribeIssueCode,
  DescribeSeverity,
  SeriesDescription,
} from './describe';
export {
  HEATMAP_TOOLTIP_HEIGHT,
  HEATMAP_TOOLTIP_WIDTH,
  defaultHeatmapFormat,
  resolveHeatmapSeriesId,
} from './heatmap-tooltip';
// Technical indicators: batch functions and live updaters. Their output is line, bar and band series data.
export * from './indicators';
// Overlay primitives — helpers, types, and positioning used by framework overlays
export type { LegendItem } from './legend';
export type {
  NavigatorCandlePoint,
  NavigatorCandlePointInput,
  NavigatorControllerParams,
  NavigatorData,
  NavigatorDataInput,
  NavigatorLinePoint,
  NavigatorLinePointInput,
  NavigatorOptions,
  NavigatorSeriesType,
} from './navigator';
// Navigator
export { NavigatorController } from './navigator';
export type { NumberFlowFormat, NumberFlowHandle, NumberFlowOptions } from './number-flow';
export { mountNumberFlow, resolveNumberFlowFormat } from './number-flow';
// Performance instrumentation
export type {
  FrameKind,
  PercentileSample,
  PerfConfig,
  PerfHudColors,
  PerfHudHandle,
  PerfHudOptions,
  PerfMonitorOptions,
  PerfStats,
} from './perf';
export { PerfMonitor, perfHud } from './perf';
export type { PieCenterBox, PieCenterText } from './pie-center';
export { pieCenterBox, pieCenterText, pieCenterValueFontSize, pieTotal } from './pie-center';
export {
  RADAR_TOOLTIP_HEADER_HEIGHT,
  RADAR_TOOLTIP_ROW_HEIGHT,
  RADAR_TOOLTIP_WIDTH,
  defaultRadarFormat,
  radarTooltipHeight,
  resolveRadarSeriesId,
} from './radar-tooltip';
export {
  SANKEY_TOOLTIP_HEIGHT,
  SANKEY_TOOLTIP_WIDTH,
  defaultSankeyFormat,
  resolveSankeySeriesId,
} from './sankey-tooltip';
export { type LogScaleOptions, logScale } from './scales/log-scale';
// Tick fade tracker (read-only types — instances live on chart.timeScale/yScale)
export type { TickEntry, TickTrackerSnapshot } from './scales/tick-tracker';
export { AxisTickTracker, computeTickFadeDiff } from './scales/tick-tracker';
// Scales — a custom series' `render(ctx)` reads `ctx.timeScale` / `ctx.yScale`
// to project data into pixel space; exported so its signature type-checks.
export type { TimeFormatter, TimeTickGenerator, XAxisFormatter } from './scales/x-scale';
export { XScale } from './scales/x-scale';
export type { ValueTickGenerator } from './scales/y-scale';
export { YScale } from './scales/y-scale';
// Series definitions — pass one to `chart.addSeries(def, options)` so the
// chart stays renderer-agnostic and unused series types tree-shake out. The
// string form (`addSeries('line', ...)`) requires a one-time
// `registerBuiltinSeries()` call at startup.
export { BandSeriesDef } from './series/band';
export { BarSeriesDef } from './series/bar';
// Bar / candlestick intro contracts + shipped style factories. Shared styles
// (riseIntro / fadeIntro / wipeIntro, from wave-intro) type-check for both.
export type {
  BarElementTransform,
  BarIntroDirectives,
  BarIntroElement,
  BarIntroFn,
  BarIntroFrame,
  BarIntroValueArgs,
} from './series/bar-intro';
export { growIntro, springIntro } from './series/bar-intro';
export { CandlestickSeriesDef } from './series/candlestick';
export type {
  CandleElementTransform,
  CandleIntroDirectives,
  CandleIntroElement,
  CandleIntroFn,
  CandleIntroFrame,
  MorphPlaceholder,
} from './series/candlestick-intro';
export { candleUnfoldIntro, skeletonMorphIntro, wickBodyIntro } from './series/candlestick-intro';
export {
  type SeriesCreateEnv,
  type SeriesDefinition,
  registerSeriesDefinition,
} from './series/definition';
export { DepthSeriesDef } from './series/depth';
export { GaugeSeriesDef } from './series/gauge';
export { HeatmapSeriesDef } from './series/heatmap';
export { HistogramSeriesDef } from './series/histogram';
export type { BinSamplesOptions } from './series/histogram-bins';
export { binSamples } from './series/histogram-bins';
export { LineSeriesDef } from './series/line';
// LineIntroFn contract for fully custom intros. An intro is a plain function
// passed to `options.introAnimation`; there is no name registry.
export type { LineIntroDirectives, LineIntroFn, LineIntroFrame, LineIntroValueArgs } from './series/line-intro';
export {
  backfillSweepIntro,
  centerOutIntro,
  plotterIntro,
  sweepIntro,
  traceIntro,
  unfoldIntro,
} from './series/line-intro';
export {
  hollowCandle,
  ohlcBar,
  roundedBarFill,
  roundedCandleFill,
  smoothCurve,
  steppedCurve,
  straightCurve,
} from './series/painters/builtins';
export type { CurveKind, RoundedRectArgs, TracePathArgs } from './series/painters/canvas-path';
// Painters — optional custom per-element drawing for bar / candle / line series,
// the shipped built-ins (rounded corners, line smoothing), and reusable canvas
// primitives. A custom painter is a plain function passed to the series option;
// there is no name registry.
export { fillRoundedRect, tracePath, traceRoundedRect } from './series/painters/canvas-path';
export type { PointShapeOptions } from './series/painters/point-markers';
export {
  diamondPoint,
  dotPoint,
  extremaPoints,
  lastPointOnly,
  pointsWhere,
  ringPoint,
  squarePoint,
  trianglePoint,
} from './series/painters/point-markers';
export type {
  BarGeometry,
  BarPaintArgs,
  BarPainter,
  CandleGeometry,
  CandlePaintArgs,
  CandlePainter,
  CornerMask,
  LinePaintArgs,
  LinePainter,
  LinePoint,
  PaintEnv,
  PointPaintArgs,
  PointPainter,
} from './series/painters/types';
export { PieSeriesDef } from './series/pie';
export { RadarSeriesDef, niceRadarMax } from './series/radar';
export type {
  RadarIntroDirectives,
  RadarIntroFn,
  RadarIntroFrame,
  RadarIntroVertex,
} from './series/radar-intro';
export {
  radarCascadeIntro,
  radarGrowIntro,
  radarInflateIntro,
  radarScanIntro,
  radarSpinIntro,
} from './series/radar-intro';
export { RadialProgressSeriesDef } from './series/radial-progress';
// Radial progress parts — where the rings sit, how a ring is drawn, and what goes in the
// middle and next to the rings. Each is a plain function passed to the series options.
export type {
  RadialItem,
  RadialLabelArgs,
  RadialLabelPainter,
  RadialLabelRing,
  RadialLayout,
  RadialLayoutFrame,
  RingPaintArgs,
  RingPainter,
  RingSlot,
  TickAnimation,
  TickFrame,
  TickStyle,
} from './series/radial-progress-styles';
export {
  flyTicks,
  headTags,
  heroCenter,
  heroLayout,
  listCenter,
  popTicks,
  radarTicks,
  ringsLayout,
  solidRing,
  startLabels,
  tickRing,
} from './series/radial-progress-styles';
export { registerBuiltinSeries } from './series/register-builtins';
export { SankeySeriesDef } from './series/sankey';
export { ScatterSeriesDef } from './series/scatter';
// The full renderer contract — everything reachable from `SeriesDefinition.create()`'s
// return type, so a custom series (e.g. scatter) can be written with zero deep imports.
export type {
  BaseSeriesRenderer,
  CustomSpatialSeriesRenderer,
  GaugeSeriesRenderer,
  HeatmapSeriesRenderer,
  HoverInfo,
  HoverLookupOptions,
  HoverRow,
  LayerSnapshot,
  OverlayRenderContext,
  PieHole,
  PieSeriesRenderer,
  RadarSeriesRenderer,
  RadialProgressSeriesRenderer,
  RenderPadding,
  SankeySeriesRenderer,
  SeriesKind,
  SeriesRenderContext,
  SeriesRenderer,
  SliceInfo,
  TimeSeriesRenderer,
  ValueRangeOptions,
  XFocus,
  XTickGrid,
} from './series/types';
export { isTimeSeriesRenderer } from './series/types';
export type {
  WaveIntroDirectives,
  WaveIntroElement,
  WaveIntroFn,
  WaveIntroFrame,
  WaveIntroTransform,
} from './series/wave-intro';
export { fadeIntro, riseIntro, wipeIntro } from './series/wave-intro';
export type {
  BuildHoverSnapshotsArgs,
  BuildLastSnapshotsArgs,
  SeriesSnapshot,
  SnapshotSort,
} from './snapshots';
export {
  buildHoverSnapshots,
  buildLastSnapshots,
  formatHeaderX,
  formatRowTime,
  formatRowValue,
  formatTooltipHeader,
  isHistogramBinPoint,
  isScatterCluster,
  rowFormatter,
  scatterPointSize,
} from './snapshots';
// Testing — a working canvas 2D context + draw-call recorder for a
// consumer's own jsdom/happy-dom test suite. Not part of the charting API;
// re-exported here (rather than kept under a private `__tests__/helpers`
// path) so `@wick-charts/react/testing` (and any future Vue/Svelte
// equivalent) can build on it without depending on this repo's own
// internal test infrastructure.
export type { CanvasRecorder, RecordedCall, RecordingContext } from './testing/recording-context';
export { createRecordingContext } from './testing/recording-context';
// Data
export type { ThemeConfig, ThemeInput, ThemePreset } from './theme/palettes';
export { autoGradient, createTheme, isDarkBg, resolveTheme } from './theme/palettes';
export { resolveAxisFontSize, resolveAxisTextColor, resolveCandlestickBodyColor } from './theme/resolve';
export {
  andromeda,
  ayuMirage,
  catppuccin,
  dracula,
  githubLight,
  gruvbox,
  handwritten,
  highContrast,
  lavenderMist,
  lightPink,
  materialPalenight,
  minimalLight,
  mintBreeze,
  monokaiPro,
  nightOwl,
  oneDarkPro,
  panda,
  peachCream,
  quietLight,
  rosePineDawn,
  sandDune,
  solarizedLight,
} from './theme/themes';
// Theme
export type { ChartTheme, Typography } from './theme/types';
export type { TooltipFlip, TooltipPosition, TooltipPositionArgs } from './tooltip-position';
export { TooltipPlacer, computeTooltipPosition } from './tooltip-position';
// Types
export type {
  AxisBound,
  AxisConfig,
  BandData,
  BandEntryAnimation,
  BandPoint,
  BandPointInput,
  BandSampleInput,
  BandSeriesOptions,
  BarEntryAnimation,
  BarSeriesOptions,
  BarValueLabelsOptions,
  CandlestickData,
  CandlestickEntryAnimation,
  CandlestickSeriesOptions,
  ChartLayout,
  CrosshairPosition,
  DepthBook,
  DepthBookDelta,
  DepthLevel,
  DepthSeriesOptions,
  GaugeSeriesOptions,
  GaugeZone,
  HeatmapCellData,
  HeatmapCellInput,
  HeatmapCellLabelsOptions,
  HeatmapSeriesOptions,
  HistogramBin,
  HistogramBinPoint,
  HistogramData,
  HistogramInput,
  HistogramNormalize,
  HistogramQuantile,
  HistogramSeriesOptions,
  HorizontalPadding,
  LinePointInput,
  LineSeriesOptions,
  MultiLayerData,
  OHLCData,
  OHLCInput,
  PieLabelsOptions,
  PieOtherOptions,
  PieSeriesOptions,
  PieSliceData,
  PieSliceInput,
  RadarData,
  RadarLayer,
  RadarSeriesOptions,
  RadialProgressSeriesOptions,
  SankeyData,
  SankeyLabelsOptions,
  SankeyLink,
  SankeyNode,
  SankeySeriesOptions,
  ScaleTickArgs,
  ScatterCluster,
  ScatterClusterOptions,
  ScatterData,
  ScatterPoint,
  ScatterPointInput,
  ScatterSeriesOptions,
  ScatterShape,
  SeriesLayer,
  SeriesType,
  StackingMode,
  TimePoint,
  TimePointInput,
  TimeValue,
  ValueColor,
  VisibleRange,
  VisibleRangeSpec,
  XAxisConfig,
  XAxisPadding,
  XAxisType,
  XBandPointInput,
  XPointInput,
  XRange,
  YAxisConfig,
  YAxisPosition,
  YRange,
  YScaleTransform,
} from './types';
// Utils
export { mixColors, sampleRamp } from './utils/color';
export { deepEqual } from './utils/deep-equal';
export type {
  CollapseZerosOptions,
  SignificantFormatOptions,
  TooltipField,
  TooltipFormatter,
  ValueFormatter,
  ValueStyle,
} from './utils/format';
export {
  collapseZeros,
  formatCompact,
  formatCompactTick,
  formatPriceAdaptive,
  formatSignificant,
  formatTooltipNumber,
  formatTooltipValue,
  formatWholeTooltipValue,
} from './utils/format';
export type { NumberPart, NumberPartType, ParseNumberOptions } from './utils/number-parts';
export { parseNumberParts } from './utils/number-parts';
export type { NumberRun, NumberRunKind, NumberRunOptions } from './utils/number-text';
export {
  NUMBER_HIDDEN_STYLE,
  NUMBER_MUTED_OPACITY,
  NUMBER_SCRIPT_STYLE,
  accessibleNumberText,
  hasScriptDigits,
  numberRuns,
  renderNumberText,
} from './utils/number-text';
export type { TimeFormatOptions } from './utils/time';
export { detectInterval, formatDate, formatTime, isNewYearsDay, normalizeTime } from './utils/time';
