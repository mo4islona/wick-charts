/** The markers in view, as parallel arrays: positions and radii in bitmap px. */
export interface ClusterInput {
  x: Float64Array;
  y: Float64Array;
  r: Float64Array;
  /** `|size|`, or `0` for a point with no size. */
  weight: Float64Array;
  /** Only markers with the same key merge. Keys are small ints from `0`: they index a counting sort. */
  key: Int32Array;
  length: number;
}

/** One cluster root after {@link clusterMarkers}; a root with `count === 1` is a lone marker. */
export interface ClusterRoot {
  /** Index into the input of the member that seeded the cluster, the largest one. */
  seed: number;
  count: number;
  x: number;
  y: number;
  r: number;
  /** The sum of the member weights. */
  weight: number;
}

export interface ClusterResult {
  roots: ClusterRoot[];
  /** For each input item, the index into `roots` of its cluster. */
  rootOf: Int32Array;
}

/** The radius of a merged cluster, in bitmap px, from its member count and weight sum. */
export type MergedRadius = (args: { count: number; weight: number }) => number;

/**
 * Grow-only buffers for {@link clusterMarkers}, kept across calls so a pan
 * frame allocates no new arrays. A result's `rootOf` lives in it, until the
 * next call with the same scratch.
 */
export class ClusterScratch {
  readonly #f64 = new Map<string, Float64Array>();
  readonly #i32 = new Map<string, Int32Array>();

  f64(name: string, length: number): Float64Array {
    let buffer = this.#f64.get(name);
    if (buffer === undefined || buffer.length < length) {
      buffer = new Float64Array(Math.max(length, (buffer?.length ?? 0) * 2));
      this.#f64.set(name, buffer);
    }

    return buffer.subarray(0, length);
  }

  i32(name: string, length: number): Int32Array {
    let buffer = this.#i32.get(name);
    if (buffer === undefined || buffer.length < length) {
      buffer = new Int32Array(Math.max(length, (buffer?.length ?? 0) * 2));
      this.#i32.set(name, buffer);
    }

    return buffer.subarray(0, length);
  }
}

const MAX_PASSES = 3;

/** Radius steps per bitmap px in the bucket sort; finer steps only reorder near-equal markers. */
const RADIUS_STEPS = 4;

const MAX_GRID_SIDE = 512;

/** Markers in one radius step can be this much larger than the seed, in bitmap px. */
const RADIUS_SLACK = 1 / RADIUS_STEPS;

/** Every node is an input item; a merge folds a node into its seed. Arrays are indexed by item. */
interface Nodes {
  x: Float64Array;
  y: Float64Array;
  r: Float64Array;
  weight: Float64Array;
  count: Int32Array;
  /** Position sums for the centroid: by weight, and plain for a cluster with no weight. */
  wx: Float64Array;
  wy: Float64Array;
  sx: Float64Array;
  sy: Float64Array;
  /** The node an item was folded into, one merge up; itself while it is alive. */
  owner: Int32Array;
}

/**
 * Merge overlapped markers of one key, greedily: the largest marker absorbs
 * every marker it overlaps, then the next one left. A merge grows the
 * cluster, so the pass repeats while clusters still overlap. Linear in the
 * marker count: a bucket sort orders the seeds and a counting-sort grid finds
 * the neighbors.
 */
export function clusterMarkers(args: {
  input: ClusterInput;
  mergedRadius: MergedRadius;
  scratch?: ClusterScratch;
}): ClusterResult {
  const { input, mergedRadius } = args;
  const scratch = args.scratch ?? new ClusterScratch();
  const n = input.length;
  const nodes = initNodes({ input, scratch });

  let alive = scratch.i32('alive0', n);
  for (let i = 0; i < n; i++) {
    alive[i] = i;
  }

  for (let pass = 0; pass < MAX_PASSES; pass++) {
    // The live lists alternate between two buffers: a pass reads one and writes the other.
    const next = mergePass({ nodes, alive, key: input.key, mergedRadius, scratch, out: `alive${(pass + 1) % 2}` });
    if (next.length === alive.length) break;

    alive = next;
  }

  return toResult({ nodes, alive, scratch });
}

function initNodes(args: { input: ClusterInput; scratch: ClusterScratch }): Nodes {
  const { input, scratch } = args;
  const n = input.length;
  const nodes: Nodes = {
    x: scratch.f64('x', n),
    y: scratch.f64('y', n),
    r: scratch.f64('r', n),
    weight: scratch.f64('weight', n),
    count: scratch.i32('count', n),
    wx: scratch.f64('wx', n),
    wy: scratch.f64('wy', n),
    sx: scratch.f64('sx', n),
    sy: scratch.f64('sy', n),
    owner: scratch.i32('owner', n),
  };

  for (let i = 0; i < n; i++) {
    const x = input.x[i];
    const y = input.y[i];
    const weight = input.weight[i];
    nodes.x[i] = x;
    nodes.y[i] = y;
    nodes.r[i] = input.r[i];
    nodes.weight[i] = weight;
    nodes.count[i] = 1;
    nodes.wx[i] = x * weight;
    nodes.wy[i] = y * weight;
    nodes.sx[i] = x;
    nodes.sy[i] = y;
    nodes.owner[i] = i;
  }

  return nodes;
}

/** One greedy pass over the live nodes; returns the nodes still alive after it. */
function mergePass(args: {
  nodes: Nodes;
  alive: Int32Array;
  key: Int32Array;
  mergedRadius: MergedRadius;
  scratch: ClusterScratch;
  /** The scratch buffer the survivors go to. */
  out: string;
}): Int32Array {
  const { nodes, alive, key, mergedRadius, scratch, out } = args;
  const { x, y, r, owner } = nodes;
  const total = alive.length;
  if (total < 2) return alive;

  let maxR = 0;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (let k = 0; k < total; k++) {
    const i = alive[k];
    maxR = Math.max(maxR, r[i]);
    minX = Math.min(minX, x[i]);
    minY = Math.min(minY, y[i]);
    maxX = Math.max(maxX, x[i]);
    maxY = Math.max(maxY, y[i]);
  }

  if (maxR <= 0) return alive;

  // Seeds go largest first, and a larger live marker already took all it overlaps. So a seed meets only
  // markers up to its own radius, plus one radius step: it reads cells within `2r` of it. Cells fit the
  // median marker, so one large bubble does not pack every small one into a cell. The floor caps the
  // grid at ~512² cells.
  const order = byRadiusDescending({ r, alive, maxR, scratch });
  const medianR = r[order[total >> 1]];
  const cellSize = Math.max(
    2 * medianR + RADIUS_SLACK,
    (maxX - minX) / MAX_GRID_SIDE,
    (maxY - minY) / MAX_GRID_SIDE,
    RADIUS_SLACK,
  );
  const grid = buildGrid({
    nodes,
    alive: byKey({ alive, key, scratch }),
    cell: cellSize,
    bounds: { minX, minY, maxX, maxY },
    scratch,
  });
  const grown: number[] = [];

  for (let k = 0; k < total; k++) {
    const seed = order[k];
    if (owner[seed] !== seed) continue;

    const cx = grid.cellX[seed];
    const cy = grid.cellY[seed];
    const span = Math.ceil((2 * r[seed] + RADIUS_SLACK) / cellSize);
    let merged = false;

    for (let gy = Math.max(0, cy - span); gy <= Math.min(grid.rows - 1, cy + span); gy++) {
      for (let gx = Math.max(0, cx - span); gx <= Math.min(grid.cols - 1, cx + span); gx++) {
        const cell = gy * grid.cols + gx;
        const end = grid.start[cell + 1];
        // A cell holds its items by key: only the seed's own key is read.
        for (let at = keyStart({ grid, key, cell, of: key[seed] }); at < end; at++) {
          const other = grid.items[at];
          if (key[other] !== key[seed]) break;
          if (other === seed || owner[other] !== other) continue;

          const reach = r[seed] + r[other];
          const dx = x[other] - x[seed];
          const dy = y[other] - y[seed];
          if (dx * dx + dy * dy >= reach * reach) continue;

          absorb({ nodes, seed, other });
          merged = true;
        }
      }
    }

    if (merged) grown.push(seed);
  }

  for (const seed of grown) {
    settle({ nodes, seed, mergedRadius });
  }

  let survivors = 0;
  for (let k = 0; k < total; k++) {
    const i = alive[k];
    if (owner[i] === i) survivors++;
  }

  const next = scratch.i32(out, survivors);
  let write = 0;
  for (let k = 0; k < total; k++) {
    const i = alive[k];
    if (owner[i] !== i) continue;

    next[write] = i;
    write++;
  }

  return next;
}

/** The live nodes in key order, stable: the grid fills each cell in this order. */
function byKey(args: { alive: Int32Array; key: Int32Array; scratch: ClusterScratch }): Int32Array {
  const { alive, key, scratch } = args;

  let maxKey = 0;
  for (let k = 0; k < alive.length; k++) {
    maxKey = Math.max(maxKey, key[alive[k]]);
  }

  if (maxKey === 0) return alive;

  const start = scratch.i32('keyStart', maxKey + 2).fill(0);
  for (let k = 0; k < alive.length; k++) {
    start[key[alive[k]] + 1]++;
  }

  for (let b = 0; b <= maxKey; b++) {
    start[b + 1] += start[b];
  }

  const ordered = scratch.i32('byKey', alive.length);
  for (let k = 0; k < alive.length; k++) {
    const i = alive[k];
    ordered[start[key[i]]] = i;
    start[key[i]]++;
  }

  return ordered;
}

/** The first slot of `cell` whose item has key `of` or a larger one: a binary search, as the cell is in key order. */
function keyStart(args: { grid: Grid; key: Int32Array; cell: number; of: number }): number {
  const { grid, key, cell, of } = args;
  let lo = grid.start[cell];
  let hi = grid.start[cell + 1];
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (key[grid.items[mid]] < of) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }

  return lo;
}

interface Grid {
  cols: number;
  rows: number;
  /** Node indices grouped by cell; cell `c` holds `items[start[c] .. start[c + 1])`. */
  start: Int32Array;
  items: Int32Array;
  /** The cell of each node, indexed by item. */
  cellX: Int32Array;
  cellY: Int32Array;
}

function buildGrid(args: {
  nodes: Nodes;
  alive: Int32Array;
  cell: number;
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
  scratch: ClusterScratch;
}): Grid {
  const { nodes, alive, cell, bounds, scratch } = args;
  const { minX, minY, maxX, maxY } = bounds;
  const cols = Math.floor((maxX - minX) / cell) + 1;
  const rows = Math.floor((maxY - minY) / cell) + 1;
  const n = nodes.x.length;
  const cellX = scratch.i32('cellX', n);
  const cellY = scratch.i32('cellY', n);
  const start = scratch.i32('cellStart', cols * rows + 1).fill(0);

  for (let k = 0; k < alive.length; k++) {
    const i = alive[k];
    cellX[i] = Math.floor((nodes.x[i] - minX) / cell);
    cellY[i] = Math.floor((nodes.y[i] - minY) / cell);
    start[cellY[i] * cols + cellX[i] + 1]++;
  }

  for (let c = 0; c < cols * rows; c++) {
    start[c + 1] += start[c];
  }

  const fill = scratch.i32('cellFill', cols * rows);
  fill.set(start.subarray(0, cols * rows));
  const items = scratch.i32('cellItems', alive.length);
  for (let k = 0; k < alive.length; k++) {
    const i = alive[k];
    const c = cellY[i] * cols + cellX[i];
    items[fill[c]] = i;
    fill[c]++;
  }

  return { cols, rows, start, items, cellX, cellY };
}

/** The live nodes from the largest radius down; equal radii keep input order, so the result is stable. */
function byRadiusDescending(args: {
  r: Float64Array;
  alive: Int32Array;
  maxR: number;
  scratch: ClusterScratch;
}): Int32Array {
  const { r, alive, maxR, scratch } = args;
  const buckets = Math.ceil(maxR * RADIUS_STEPS) + 1;
  const start = scratch.i32('radiusStart', buckets + 1).fill(0);
  const bucketOf = (i: number) => buckets - 1 - Math.min(buckets - 1, Math.floor(r[i] * RADIUS_STEPS));

  for (let k = 0; k < alive.length; k++) {
    start[bucketOf(alive[k]) + 1]++;
  }

  for (let b = 0; b < buckets; b++) {
    start[b + 1] += start[b];
  }

  const order = scratch.i32('order', alive.length);
  for (let k = 0; k < alive.length; k++) {
    const i = alive[k];
    const b = bucketOf(i);
    order[start[b]] = i;
    start[b]++;
  }

  return order;
}

/** Fold `other` into `seed`; the seed's position and radius update once the pass ends. */
function absorb(args: { nodes: Nodes; seed: number; other: number }): void {
  const { nodes, seed, other } = args;

  nodes.owner[other] = seed;
  nodes.count[seed] += nodes.count[other];
  nodes.weight[seed] += nodes.weight[other];
  nodes.wx[seed] += nodes.wx[other];
  nodes.wy[seed] += nodes.wy[other];
  nodes.sx[seed] += nodes.sx[other];
  nodes.sy[seed] += nodes.sy[other];
}

function settle(args: { nodes: Nodes; seed: number; mergedRadius: MergedRadius }): void {
  const { nodes, seed, mergedRadius } = args;
  const weight = nodes.weight[seed];
  const count = nodes.count[seed];

  if (weight > 0) {
    nodes.x[seed] = nodes.wx[seed] / weight;
    nodes.y[seed] = nodes.wy[seed] / weight;
  } else {
    nodes.x[seed] = nodes.sx[seed] / count;
    nodes.y[seed] = nodes.sy[seed] / count;
  }

  nodes.r[seed] = mergedRadius({ count, weight });
}

function toResult(args: { nodes: Nodes; alive: Int32Array; scratch: ClusterScratch }): ClusterResult {
  const { nodes, alive, scratch } = args;
  const { owner } = nodes;
  const n = owner.length;
  const rootIndex = scratch.i32('rootIndex', n).fill(-1);
  const roots: ClusterRoot[] = new Array(alive.length);

  for (let k = 0; k < alive.length; k++) {
    const i = alive[k];
    rootIndex[i] = k;
    roots[k] = { seed: i, count: nodes.count[i], x: nodes.x[i], y: nodes.y[i], r: nodes.r[i], weight: nodes.weight[i] };
  }

  // `owner` points one merge up; follow it to the surviving node.
  const rootOf = scratch.i32('rootOf', n);
  for (let i = 0; i < n; i++) {
    let at = i;
    while (owner[at] !== at) {
      at = owner[at];
    }

    rootOf[i] = rootIndex[at];
  }

  return { roots, rootOf };
}
