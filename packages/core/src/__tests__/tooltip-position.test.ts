import { describe, expect, it } from 'vitest';

import { TooltipPlacer, computeTooltipPosition } from '../tooltip-position';

describe('computeTooltipPosition', () => {
  const chartWidth = 800;
  const chartHeight = 400;
  const tooltipWidth = 160;
  const tooltipHeight = 100;

  it('places the tooltip to the right and below the cursor when there is room', () => {
    const pos = computeTooltipPosition({ x: 100, y: 100, chartWidth, chartHeight, tooltipWidth, tooltipHeight });
    expect(pos).toMatchObject({ left: 100 + 16, top: 100 + 16 });
  });

  it('flips horizontally when the cursor is too close to the right edge', () => {
    const pos = computeTooltipPosition({ x: 750, y: 100, chartWidth, chartHeight, tooltipWidth, tooltipHeight });
    expect(pos.left).toBe(750 - 16 - tooltipWidth);
  });

  it('keeps the flipped side while the tooltip still fits there', () => {
    const placer = new TooltipPlacer();
    const wide = placer.place({ x: 500, y: 100, chartWidth, chartHeight, tooltipWidth: 400, tooltipHeight });
    expect(wide.left).toBe(500 - 16 - 400);

    // Narrow enough for the right side again, but the left side still fits: it stays.
    const narrow = placer.place({ x: 500, y: 100, chartWidth, chartHeight, tooltipWidth: 200, tooltipHeight });
    expect(narrow.left).toBe(500 - 16 - 200);

    placer.reset();
    const fresh = placer.place({ x: 500, y: 100, chartWidth, chartHeight, tooltipWidth: 200, tooltipHeight });
    expect(fresh.left).toBe(500 + 16);
  });

  it('places a tooltip of fixed size as a fresh hover does', () => {
    const placer = new TooltipPlacer();
    const box = { chartWidth: 400, chartHeight, tooltipWidth: 100, tooltipHeight };
    expect(placer.place({ x: 350, y: 100, ...box }).left).toBe(350 - 16 - 100);

    expect(placer.place({ x: 260, y: 100, ...box }).left).toBe(260 + 16);
  });

  it('stays flipped until the widest content since the flip fits back', () => {
    const placer = new TooltipPlacer();
    const at = (tooltipWidth: number) =>
      placer.place({ x: 260, y: 100, chartWidth: 400, chartHeight, tooltipWidth, tooltipHeight }).left;
    expect(at(140)).toBe(260 - 16 - 140);
    expect(at(100)).toBe(260 - 16 - 100);
    expect(at(140)).toBe(260 - 16 - 140);

    placer.reset();
    expect(at(100)).toBe(260 + 16);
  });

  it('keeps the widest content while no side fits', () => {
    const placer = new TooltipPlacer();
    const place = (x: number, tooltipWidth: number) =>
      placer.place({ x, y: 100, chartWidth: 400, chartHeight, tooltipWidth, tooltipHeight }).left;
    place(260, 300);
    place(260, 250);
    place(260, 100);

    // The 300 px box still does not fit on the right.
    expect(place(125, 100)).toBe(125 - 16 - 100);
  });

  it('flips vertically when the cursor is too close to the bottom edge', () => {
    const pos = computeTooltipPosition({ x: 100, y: 380, chartWidth, chartHeight, tooltipWidth, tooltipHeight });
    expect(pos.top).toBe(380 - 16 - tooltipHeight);
  });

  it('clamps to the left edge after flipping if the tooltip is wider than the cursor margin', () => {
    const pos = computeTooltipPosition({ x: 10, y: 200, chartWidth, chartHeight, tooltipWidth, tooltipHeight });
    expect(pos.left).toBeGreaterThanOrEqual(0);
  });

  it('clamps to the top edge when flipping would push the tooltip above 0', () => {
    const pos = computeTooltipPosition({ x: 200, y: 10, chartWidth, chartHeight, tooltipWidth, tooltipHeight });
    expect(pos.top).toBe(10 + 16);
  });

  it('respects custom offsets', () => {
    const pos = computeTooltipPosition({
      x: 100,
      y: 100,
      chartWidth,
      chartHeight,
      tooltipWidth,
      tooltipHeight,
      offsetX: 4,
      offsetY: 2,
    });
    expect(pos).toMatchObject({ left: 104, top: 102 });
  });

  it('never returns negative coordinates even when the chart is smaller than the tooltip', () => {
    const pos = computeTooltipPosition({
      x: 20,
      y: 20,
      chartWidth: 80,
      chartHeight: 40,
      tooltipWidth: 200,
      tooltipHeight: 200,
    });
    expect(pos.left).toBeGreaterThanOrEqual(0);
    expect(pos.top).toBeGreaterThanOrEqual(0);
  });
  describe('with the plot area offset by a left Y axis (chartLeft = 55)', () => {
    const chartLeft = 55;
    const plotWidth = 745;

    it('returns container coordinates beside the cursor', () => {
      const pos = computeTooltipPosition({
        x: 155,
        y: 100,
        chartLeft,
        chartWidth: plotWidth,
        chartHeight,
        tooltipWidth,
        tooltipHeight,
      });
      expect(pos.left).toBe(155 + 16);
    });

    it('flips against the right edge of the offset plot area', () => {
      const pos = computeTooltipPosition({
        x: 780,
        y: 100,
        chartLeft,
        chartWidth: plotWidth,
        chartHeight,
        tooltipWidth,
        tooltipHeight,
      });
      expect(pos.left).toBe(780 - 16 - tooltipWidth);
    });

    it('never clamps into the axis column', () => {
      const pos = computeTooltipPosition({
        x: 150,
        y: 100,
        chartLeft,
        chartWidth: 200,
        chartHeight,
        tooltipWidth,
        tooltipHeight,
      });
      expect(pos.left).toBe(chartLeft);
    });
  });
});
