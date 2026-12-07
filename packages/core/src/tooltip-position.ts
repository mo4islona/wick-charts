/**
 * Pure positioning for a floating tooltip. Flip the tooltip to the other
 * side of the cursor when the preferred side would overflow, then clamp
 * into `[0, chart - size]` so the flipped side can't spill past the
 * opposite edge either.
 *
 * Works for time-series tooltips anchoring to the crosshair and pie
 * tooltips anchoring to a slice centroid alike — pass the chart bounds
 * that match the overlay container (media size minus axis gutters for
 * time-series, full media size for pie).
 */
export interface TooltipPositionArgs {
  /** Cursor or anchor x in CSS pixels, relative to the overlay container. */
  x: number;
  /** Cursor or anchor y in CSS pixels, relative to the chart area origin. */
  y: number;
  /**
   * Left edge of the plot area in the same space as `x` — `chart.plotLeft`
   * for a time-series tooltip, so it stays clear of a left-side Y axis.
   * The result is in that space too. Default `0`.
   */
  chartLeft?: number;
  /** Plot-area width in CSS pixels. */
  chartWidth: number;
  /** Plot-area height in CSS pixels. */
  chartHeight: number;
  /** Tooltip box width in CSS pixels. */
  tooltipWidth: number;
  /** Tooltip box height in CSS pixels. */
  tooltipHeight: number;
  /** Gap between anchor and tooltip. Defaults to 16. */
  offsetX?: number;
  offsetY?: number;
  /** The flips of the last placement: the tooltip keeps a flipped side until the largest box since the flip fits back. */
  previous?: TooltipFlip;
}

/** Whether the tooltip went to the left of the anchor (`x`) and above it (`y`). */
export interface TooltipFlip {
  x: boolean;
  y: boolean;
  /** The widest box since the flip to the left. */
  width?: number;
  /** The tallest box since the flip up. */
  height?: number;
}

export interface TooltipPosition {
  left: number;
  top: number;
  flip?: TooltipFlip;
}

export function computeTooltipPosition(args: TooltipPositionArgs): TooltipPosition {
  const { y, chartLeft = 0, chartWidth, chartHeight, tooltipWidth, tooltipHeight, offsetX = 16, offsetY = 16 } = args;
  const x = args.x - chartLeft;

  const previous = args.previous;
  const flipX = flipped({
    anchor: x,
    box: { size: tooltipWidth, offset: offsetX },
    extent: chartWidth,
    was: previous?.x === true ? (previous.width ?? tooltipWidth) : null,
  });
  const flipY = flipped({
    anchor: y,
    box: { size: tooltipHeight, offset: offsetY },
    extent: chartHeight,
    was: previous?.y === true ? (previous.height ?? tooltipHeight) : null,
  });
  const flip: TooltipFlip = { x: flipX.flip, y: flipY.flip };
  if (flipX.largest !== null) flip.width = flipX.largest;
  if (flipY.largest !== null) flip.height = flipY.largest;

  const rawLeft = flip.x ? x - offsetX - tooltipWidth : x + offsetX;
  const rawTop = flip.y ? y - offsetY - tooltipHeight : y + offsetY;
  const maxLeft = Math.max(0, chartWidth - tooltipWidth);
  const maxTop = Math.max(0, chartHeight - tooltipHeight);

  return {
    left: chartLeft + Math.max(0, Math.min(maxLeft, rawLeft)),
    top: Math.max(0, Math.min(maxTop, rawTop)),
    flip,
  };
}

/**
 * Flip when the preferred side overflows. Once flipped, go back only when the
 * largest box since the flip fits there: content that changes size cannot flip
 * it back and forth, and a box of fixed size places as a fresh hover does.
 * `was` is the largest size since the flip, or `null` when not flipped.
 */
function flipped(args: { anchor: number; box: { size: number; offset: number }; extent: number; was: number | null }): {
  flip: boolean;
  largest: number | null;
} {
  const { anchor, box, extent, was } = args;
  const largest = Math.max(was ?? 0, box.size);
  const fitsBefore = anchor - box.offset - box.size >= 0;
  const largestFitsAfter = anchor + box.offset + largest <= extent;
  if (was !== null && fitsBefore && !largestFitsAfter) return { flip: true, largest };

  const flip = anchor + box.offset + box.size > extent;

  return { flip, largest: flip ? largest : null };
}

/**
 * {@link computeTooltipPosition} with a memory of the last flips, for one
 * tooltip. Call {@link reset} when the tooltip hides, so a new hover starts
 * on the preferred side.
 */
export class TooltipPlacer {
  #previous: TooltipFlip | undefined;

  place(args: Omit<TooltipPositionArgs, 'previous'>): TooltipPosition {
    const position = computeTooltipPosition({ ...args, previous: this.#previous });
    this.#previous = position.flip;

    return position;
  }

  reset(): void {
    this.#previous = undefined;
  }
}
