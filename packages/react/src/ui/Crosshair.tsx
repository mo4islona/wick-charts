import { type CSSProperties, type ReactNode, useEffect } from 'react';

import { useChartInstance } from '../context';
import { useCrosshairPosition, useOverlayVersion } from '../store-bridge';
import { useAxisLabelCover } from '../use-axis-label-cover';
import { NumberText } from './NumberText';

export function Crosshair() {
  const chart = useChartInstance();
  const position = useCrosshairPosition(chart);
  // A formatter or scale change re-labels a still crosshair.
  useOverlayVersion(chart);
  // The chart draws the crosshair lines and the series hover dots only while this is mounted.
  useEffect(() => chart.attachCrosshair(), [chart]);

  if (!position) return null;

  const theme = chart.getTheme();
  const xLabel = chart.getCrosshairXLabel(position);

  // One value label per named scale's axis column, each read through its own scale.
  const scaleLabels = chart.getYScaleIds().flatMap((scale) => {
    const column = chart.getYScaleColumn(scale);
    if (column === null) return [];

    const yScale = chart.getYScale(scale);

    return [{ scale, position: column.position, text: yScale.formatY(yScale.yToValue(position.mediaY)) }];
  });
  // A named scale can own the default axis's side when the default axis is hidden.
  const defaultSideTaken = scaleLabels.some((label) => label.position === chart.yAxisPosition);

  const labelStyle = {
    // Blend the theme's labelBackground at 80% opacity so the axis grid
    // shows through — matches TradingView-style overlays and keeps the
    // badge from looking like an opaque block.
    background: `color-mix(in srgb, ${theme.crosshair.labelBackground} 80%, transparent)`,
    color: theme.crosshair.labelTextColor,
    fontSize: theme.axis.fontSize,
    fontFamily: theme.typography.fontFamily,
    fontVariantNumeric: 'tabular-nums' as const,
    padding: '2px 6px',
    borderRadius: 2,
    whiteSpace: 'nowrap' as const,
    pointerEvents: 'none' as const,
    // Sit above axis ticks (z:0) but below the YLabel badge (z:3) so the
    // live last-value stays visible when the crosshair crosses its row.
    zIndex: 2,
  };

  return (
    <>
      {/* Y label on the value axis */}
      {!defaultSideTaken && (
        <AxisPill
          style={{
            position: 'absolute',
            [chart.yAxisPosition]: 0,
            top: position.mediaY,
            transform: 'translateY(-50%)',
            ...labelStyle,
          }}
        >
          <NumberText text={chart.yScale.formatY(position.y)} mute={false} />
        </AxisPill>
      )}
      {scaleLabels.map((label) => (
        <AxisPill
          key={label.scale}
          style={{
            position: 'absolute',
            [label.position]: 0,
            top: position.mediaY,
            transform: 'translateY(-50%)',
            ...labelStyle,
          }}
        >
          <NumberText text={label.text} mute={false} />
        </AxisPill>
      ))}
      {/* Time label on bottom axis */}
      <AxisPill
        style={{
          position: 'absolute',
          bottom: xLabel.bottom,
          left: xLabel.left,
          transform: xLabel.transform,
          ...labelStyle,
        }}
      >
        {xLabel.text}
      </AxisPill>
    </>
  );
}

/** A crosshair label on an axis: the tick labels under it hide while it shows. */
function AxisPill({ style, children }: { style: CSSProperties; children: ReactNode }) {
  const chart = useChartInstance();
  const coverRef = useAxisLabelCover(chart);

  return (
    <div ref={coverRef} style={style}>
      {children}
    </div>
  );
}
