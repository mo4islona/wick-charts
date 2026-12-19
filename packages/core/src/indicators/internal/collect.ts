import type { Indicator } from '../types';

/** Runs `indicator` over `data` and keeps the bars that have an output. */
export function collect<In extends { time: number }, Out extends { time: number }>(
  indicator: Indicator<In, Out>,
  data: readonly In[],
): Out[] {
  const result: Out[] = [];

  for (const bar of data) {
    const value = indicator.update(bar);
    if (value === null) continue;

    // A repeated time revises the last bar, so its output replaces the last output.
    const last = result[result.length - 1];
    if (last !== undefined && last.time === value.time) {
      result[result.length - 1] = value;
    } else {
      result.push(value);
    }
  }

  return result;
}
