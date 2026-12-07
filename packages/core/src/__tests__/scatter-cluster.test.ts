import { describe, expect, it } from 'vitest';

import { type ClusterInput, clusterMarkers } from '../series/scatter-cluster';

function input(markers: { x: number; y: number; r: number; weight?: number; key?: string }[]): ClusterInput {
  return {
    x: Float64Array.from(markers.map((m) => m.x)),
    y: Float64Array.from(markers.map((m) => m.y)),
    r: Float64Array.from(markers.map((m) => m.r)),
    weight: Float64Array.from(markers.map((m) => m.weight ?? 0)),
    key: Int32Array.from(markers.map((m) => (m.key === 'sell' ? 1 : 0))),
    length: markers.length,
  };
}

describe('clusterMarkers', () => {
  it('leaves markers that do not overlap alone', () => {
    const result = clusterMarkers({
      input: input([
        { x: 0, y: 0, r: 5 },
        { x: 20, y: 0, r: 5 },
      ]),
      mergedRadius: () => 10,
    });

    expect(result.roots.map((root) => root.count)).toEqual([1, 1]);
  });

  it('seeds a cluster at the largest marker and maps every member to it', () => {
    const result = clusterMarkers({
      input: input([
        { x: 0, y: 0, r: 4 },
        { x: 6, y: 0, r: 8 },
        { x: 12, y: 0, r: 4 },
      ]),
      mergedRadius: () => 9,
    });

    expect(result.roots).toHaveLength(1);
    expect(result.roots[0]).toMatchObject({ seed: 1, count: 3, x: 6, r: 9 });
    expect([...result.rootOf]).toEqual([0, 0, 0]);
  });

  it('merges again when a grown cluster overlaps a neighbor', () => {
    // A and B merge; the grown cluster then reaches C, which neither reached alone.
    const result = clusterMarkers({
      input: input([
        { x: 0, y: 0, r: 5 },
        { x: 8, y: 0, r: 5 },
        { x: 22, y: 0, r: 5 },
      ]),
      mergedRadius: ({ count }) => 5 * Math.sqrt(count) * 2,
    });

    expect(result.roots).toHaveLength(1);
    expect(result.roots[0].count).toBe(3);
  });

  it('centers on the weighted mean, or the plain mean with no weight', () => {
    const weighted = clusterMarkers({
      input: input([
        { x: 0, y: 0, r: 5, weight: 1 },
        { x: 4, y: 0, r: 5, weight: 3 },
      ]),
      mergedRadius: () => 6,
    });
    const plain = clusterMarkers({
      input: input([
        { x: 0, y: 0, r: 5 },
        { x: 4, y: 0, r: 5 },
      ]),
      mergedRadius: () => 6,
    });

    expect(weighted.roots[0].x).toBeCloseTo(3);
    expect(weighted.roots[0].weight).toBe(4);
    expect(plain.roots[0].x).toBeCloseTo(2);
  });

  it('merges each key apart when the keys interleave in one spot', () => {
    const result = clusterMarkers({
      input: input([
        { x: 0, y: 0, r: 5, key: 'buy' },
        { x: 0, y: 0, r: 5, key: 'sell' },
        { x: 1, y: 0, r: 5, key: 'buy' },
        { x: 1, y: 0, r: 5, key: 'sell' },
        { x: 2, y: 0, r: 5, key: 'buy' },
      ]),
      mergedRadius: () => 10,
    });

    expect(result.roots.map((root) => root.count).sort()).toEqual([2, 3]);
  });

  it('lets a large marker absorb small ones many cells away', () => {
    const small = Array.from({ length: 40 }, (_, i) => ({ x: 200 + (i % 2) * 300, y: i * 3, r: 0.5 }));
    const result = clusterMarkers({
      input: input([{ x: 300, y: 60, r: 120 }, ...small]),
      mergedRadius: ({ count }) => count,
    });

    // Small markers 3 px apart do not overlap each other; every one within 120 px of the bubble joins it.
    const absorbed = small.filter((m) => Math.hypot(m.x - 300, m.y - 60) < 120.5).length;
    expect(result.roots[result.rootOf[0]].count).toBe(1 + absorbed);
    expect(result.roots).toHaveLength(small.length - absorbed + 1);
  });

  it('never merges markers of different keys', () => {
    const result = clusterMarkers({
      input: input([
        { x: 0, y: 0, r: 5, key: 'buy' },
        { x: 1, y: 0, r: 5, key: 'sell' },
      ]),
      mergedRadius: () => 10,
    });

    expect(result.roots).toHaveLength(2);
  });
});
