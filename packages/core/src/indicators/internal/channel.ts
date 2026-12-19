import type { ChannelSeries, ChannelValue } from '../types';

export function toChannelSeries(values: readonly ChannelValue[]): ChannelSeries {
  const band = values.map(({ time, low, high }) => ({ time, low, high }));
  const middle = values.map(({ time, middle }) => ({ time, value: middle }));

  return { band, middle };
}
