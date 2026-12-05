// @ts-check
/**
 * Tile sizes and tile plans for AI vision models. Pure functions, device px.
 * A tile that fits its tier is not downscaled by the model, so the model sees every pixel.
 * Invalid input throws TypeError or RangeError.
 */

import { PATCH_PX, TILE_OVERLAP_PX, TILE_TIERS } from '../shared/constants.js';

/** @typedef {import('../shared/types.js').TileTier} TileTier */
/** @typedef {import('../shared/types.js').TilePlan} TilePlan */

/**
 * @param {string} name
 * @param {unknown} value
 * @returns {asserts value is number}
 */
function requirePositiveInteger(name, value) {
  if (typeof value !== 'number') throw new TypeError(`${name} must be a number`);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive whole number`);
  }
}

/**
 * @param {TileTier} tier
 * @returns {{ maxLongEdgePx: number, maxPatches: number }}
 */
function tierLimits(tier) {
  if (typeof tier !== 'string' || !Object.hasOwn(TILE_TIERS, tier)) {
    throw new RangeError(`tier must be one of: ${Object.keys(TILE_TIERS).join(', ')}`);
  }
  return TILE_TIERS[tier];
}

/**
 * Tile size for a full image of this width. Wider images are scaled down so the tile width fits
 * the long edge; the tile height is the largest one that stays inside both tier limits.
 * @param {number} widthPx  Width of the full image.
 * @param {TileTier} tier
 * @returns {{ outWidth: number, scale: number, tileHeightOut: number, tileHeightSrc: number }}
 *   `scale` is output px per source px. `tileHeightSrc` is the source rows that make one
 *   full-height output tile.
 */
export function tileGeometry(widthPx, tier) {
  requirePositiveInteger('widthPx', widthPx);
  return geometryFor(widthPx, widthPx, tier);
}

/**
 * Tile size for a full image of `widthPx` drawn `wantedWidth` px wide (at most the long edge of
 * the tier). `tileGeometry` asks for the image width itself; compact detail asks for the width in
 * CSS px.
 * @param {number} widthPx      Width of the full image, a positive whole number.
 * @param {number} wantedWidth  Output width before the tier limit, 1..widthPx.
 * @param {TileTier} tier
 * @returns {{ outWidth: number, scale: number, tileHeightOut: number, tileHeightSrc: number }}
 */
function geometryFor(widthPx, wantedWidth, tier) {
  const { maxLongEdgePx, maxPatches } = tierLimits(tier);
  const outWidth = Math.min(wantedWidth, maxLongEdgePx);
  // Exactly min(1, maxLongEdgePx / widthPx) for the image width (version 1).
  const scale = outWidth === widthPx ? 1 : outWidth / widthPx;
  const patchColumns = Math.ceil(outWidth / PATCH_PX);
  const tileHeightOut = Math.min(maxLongEdgePx, Math.floor(maxPatches / patchColumns) * PATCH_PX);
  // Source rows of a full output tile: floor(tileHeightOut / scale), in exact integer arithmetic.
  // `scale` is outWidth / widthPx, so this is floor(tileHeightOut * widthPx / outWidth).
  // The float form `Math.floor(tileHeightOut / scale)` can come out 1 ulp below a whole number and
  // then loses one row (width 3174, high tier: 1793 instead of 1794). The product stays far below
  // 2^53 for every real width (device px, below 100,000). Not scaled: the tile is as tall as out.
  const tileHeightSrc =
    outWidth === widthPx ? tileHeightOut : Math.floor((tileHeightOut * widthPx) / outWidth);
  return { outWidth, scale, tileHeightOut, tileHeightSrc };
}

/**
 * True when the tile is not the source rows 1:1 (it needs a scale step).
 * @param {TilePlan} plan
 * @param {number} widthPx  Width of the full image.
 * @returns {boolean}
 */
export function isScaledTile(plan, widthPx) {
  return plan.outWidth !== widthPx || plan.outHeight !== plan.srcHeight;
}

/**
 * True when the whole capture is one tile that is the full image 1:1. Then the tile and the full
 * image are the same picture and one file holds both. A single tile that is scaled is a
 * different picture (it is the size an AI reads), so it is not this case.
 * @param {readonly TilePlan[]} plans  The result of `planTiles`.
 * @param {number} widthPx  Width of the full image.
 * @returns {boolean}
 */
export function fitsOneImage(plans, widthPx) {
  const first = plans[0];
  return plans.length === 1 && first !== undefined && !isScaledTile(first, widthPx);
}

/**
 * Cuts a full image into tiles, top to bottom. Adjacent tiles share `overlapPx` rows (measured
 * in output px). The last tile is shorter and ends at `heightPx`. A tile is never empty.
 * @param {number} widthPx
 * @param {number} heightPx
 * @param {TileTier} tier
 * @param {number} [overlapPx]  Output px. 0 or more, and less than the tile height.
 * @returns {TilePlan[]}
 */
export function planTiles(widthPx, heightPx, tier, overlapPx = TILE_OVERLAP_PX) {
  requirePositiveInteger('heightPx', heightPx);
  if (typeof overlapPx !== 'number') throw new TypeError('overlapPx must be a number');
  if (!Number.isFinite(overlapPx) || overlapPx < 0) {
    throw new RangeError('overlapPx must be 0 or more');
  }
  const { outWidth, scale, tileHeightSrc } = tileGeometry(widthPx, tier);
  const stepSrc = tileHeightSrc - Math.round(overlapPx / scale);
  if (stepSrc < 1) throw new RangeError('overlapPx must be less than the tile height');

  /** @type {TilePlan[]} */
  const tiles = [];
  for (let srcY = 0; ; srcY += stepSrc) {
    const srcHeight = Math.min(tileHeightSrc, heightPx - srcY);
    // Rounding stays inside the tier limit: tileHeightSrc * scale <= tileHeightOut, an integer.
    // The floor of 1 is for a very short last tile of a strongly scaled image.
    const outHeight = Math.max(1, Math.round(srcHeight * scale));
    tiles.push({ index: tiles.length, srcY, srcHeight, outWidth, outHeight });
    if (srcY + srcHeight >= heightPx) return tiles;
  }
}

/**
 * Input of `planCaptureTiles` (docs/contracts.md section 8).
 * @typedef {Object} CaptureTileInput
 * @property {number} widthPx   Width of the full image, device px.
 * @property {number} heightPx  Height of the full image, device px.
 * @property {TileTier} tier
 * @property {import('../shared/types.js').TileDetail} [detail]  `Settings.tileDetail`. Default 'full'.
 * @property {number} [scale]   Device px per CSS px of the capture (`SessionManifest.scale`). 'compact'
 *                              needs it. Missing, 0 or below 1: the image is treated as 1 px per CSS px.
 * @property {ArrayLike<number>} [rowInk]  One value for each row of the full image: 0 for a blank
 *                              row (nothing of a line of text can be in it), more for any other
 *                              row. `measureRowInk` in src/render/util.js makes it. With it the
 *                              cuts go into blank rows. Without it (the estimate during a capture),
 *                              or with a length that is not `heightPx`, the cuts stay at the
 *                              balanced rows.
 */

/** Share of the full tile height that a cut may move up or down to reach blank rows. */
export const CUT_WINDOW_FRACTION = 0.12;
/** Shortest run of blank rows that a cut goes into, in CSS px (and at least this many rows). */
export const BLANK_RUN_CSS_PX = 8;

/**
 * Geometry of the tiles of a capture.
 * @typedef {Object} CaptureTileGeometry
 * @property {number} outWidth       Width of every tile, output px.
 * @property {number} scale          Output px per source px (1: the tiles are device px).
 * @property {number} tileHeightOut  Height of a full tile, output px (whole patches).
 * @property {number} tileHeightSrc  Source rows of a full tile (`T`): no tile has more.
 * @property {number} overlapSrc     Rows that neighbours share (`o`): TILE_OVERLAP_PX output px.
 * @property {number} cssScale       Device px per CSS px that the plan used (1 when unknown).
 * @property {boolean} compact       True when the tiles are cut at 1 output px per CSS px.
 */

/**
 * The size of the tiles of a capture, before any cut is placed. `'compact'` with a `scale` above 1
 * and an image that needs more than one tile at device px gives tiles `round(widthPx / scale)` px
 * wide (then the long edge of the tier, as for any wide image); everything else is device px.
 * @param {CaptureTileInput} input
 * @returns {CaptureTileGeometry}
 */
export function captureTileGeometry(input) {
  const { widthPx, heightPx, tier } = input;
  requirePositiveInteger('heightPx', heightPx);
  const device = tileGeometry(widthPx, tier);
  const cssScale =
    typeof input.scale === 'number' && Number.isFinite(input.scale) && input.scale > 1
      ? input.scale
      : 1;
  let geometry = device;
  let compact = false;
  // A capture that fits one tile at device px is never downscaled.
  if (input.detail === 'compact' && cssScale > 1 && heightPx > device.tileHeightSrc) {
    const wanted = Math.max(1, Math.round(widthPx / cssScale));
    if (wanted < device.outWidth) {
      geometry = geometryFor(widthPx, wanted, tier);
      compact = true;
    }
  }
  // The same float expression as planTiles, so 'full' without row data gives its exact count.
  const overlapSrc = Math.round(TILE_OVERLAP_PX / geometry.scale);
  if (geometry.tileHeightSrc - overlapSrc < 1) {
    throw new RangeError('overlapPx must be less than the tile height');
  }
  return { ...geometry, overlapSrc, cssScale, compact };
}

/**
 * The tiles (AI screenshots) of a capture: the one entry point for the offscreen document, during
 * a capture (the count in the status line) and at finalize (the real plan, kept in
 * `FinishSummary.tiles`). No other context plans tiles: the capture page reads the plan from the
 * summary.
 *
 * 1. Size: `captureTileGeometry` (compact or device px). `T` = `tileHeightSrc`, `o` = `overlapSrc`.
 * 2. Count: one tile when `heightPx <= T`. Else `n = ceil((heightPx − o) / (T − o))`, the count of
 *    `planTiles` for the same size. Row data never changes the count, so the count during the
 *    capture is the final one and `'full'` without `rowInk` gives exactly the classic count.
 * 3. Balanced heights: the `n` tiles share `heightPx + (n − 1) * o` rows as evenly as whole rows
 *    allow (the first tiles get the one extra row), each at most `T`: no sliver at the end. Each
 *    tile starts `o` rows above the end of the one before (TILE_OVERLAP_PX output px).
 * 4. Cuts in blank rows (with `rowInk` only): each cut (the end of a tile) may move from its
 *    balanced row by at most `CUT_WINDOW_FRACTION * T` rows up or down, and no tile may get more
 *    than `T` rows. A cut is clean when it has half the shortest blank run (`BLANK_RUN_CSS_PX`
 *    CSS px, at least that many rows) of blank rows above and below it, so it is far from any
 *    glyph. Over the whole plan the cuts are chosen so that (a) the most cuts are clean, then (b)
 *    the most next tiles also start in blank rows (`o` rows above the cut), then (c) the cuts move
 *    the least. Inside a blank run a cut sits as near the middle as the rules allow. A cut with no
 *    clean place stays at its balanced row (or where its neighbours need it).
 *
 * Every tile fits its tier (`outHeight <= tileHeightOut`), so a model never resizes it.
 * @param {CaptureTileInput} input
 * @returns {TilePlan[]}
 */
export function planCaptureTiles(input) {
  const geometry = captureTileGeometry(input);
  const { heightPx } = input;
  const rowInk = input.rowInk;
  const ink =
    rowInk !== undefined && rowInk !== null && rowInk.length === heightPx ? rowInk : null;
  const T = geometry.tileHeightSrc;
  const o = geometry.overlapSrc;
  /** @type {number[]} */
  let cuts = [];
  if (heightPx > T) {
    cuts = balancedCuts(heightPx, T, o);
    if (ink !== null) cuts = placeCuts(cuts, ink, heightPx, geometry);
  }
  /** @type {TilePlan[]} */
  const tiles = [];
  let srcY = 0;
  for (const end of [...cuts, heightPx]) {
    const srcHeight = end - srcY;
    tiles.push({
      index: tiles.length,
      srcY,
      srcHeight,
      outWidth: geometry.outWidth,
      // srcHeight <= T, so the exact product is at most tileHeightOut (a whole number): the round
      // never goes past it. The floor of 1 is for a very short image that is scaled a lot.
      outHeight: Math.max(1, Math.round(srcHeight * geometry.scale)),
    });
    srcY = end - o;
  }
  return tiles;
}

/**
 * The cuts of the balanced plan: the row where each tile but the last ends.
 * @param {number} heightPx  More than T.
 * @param {number} T
 * @param {number} o
 * @returns {number[]}
 */
function balancedCuts(heightPx, T, o) {
  const n = Math.ceil((heightPx - o) / (T - o));
  // n * T >= heightPx + (n - 1) * o, so no tile is taller than T.
  const total = heightPx + (n - 1) * o;
  const base = Math.floor(total / n);
  const extra = total - base * n;
  /** @type {number[]} */
  const cuts = [];
  let y = 0;
  for (let k = 0; k < n - 1; k += 1) {
    const height = base + (k < extra ? 1 : 0);
    cuts.push(y + height);
    y += height - o;
  }
  return cuts;
}

/** Cost of a cut that splits a line: more than every other cost of a plan together. */
const COST_SPLIT = 1e11;
/** Cost of a next tile that starts in a line (`o` rows above the cut). */
const COST_TOP = 1e7;

/**
 * Moves the balanced cuts into blank rows (rule 4 of `planCaptureTiles`): a shortest path over
 * the candidate cuts of each window, so a cut can make room for the next one.
 * @param {number[]} balanced  The balanced cuts.
 * @param {ArrayLike<number>} ink  One value per row, 0 = blank. Its length is `heightPx`.
 * @param {number} heightPx
 * @param {CaptureTileGeometry} geometry
 * @returns {number[]}
 */
function placeCuts(balanced, ink, heightPx, geometry) {
  const T = geometry.tileHeightSrc;
  const o = geometry.overlapSrc;
  const window = Math.round(CUT_WINDOW_FRACTION * T);
  const minRun = Math.max(BLANK_RUN_CSS_PX, Math.ceil(BLANK_RUN_CSS_PX * geometry.cssScale));
  const half = Math.ceil(minRun / 2);
  const edge = Math.max(1, Math.ceil(minRun / 4));

  // blankBefore[r] = blank rows in [0, r). Runs: [start, end) pairs of at least 2 * half rows.
  const blankBefore = new Int32Array(heightPx + 1);
  /** @type {number[]} */
  const runs = [];
  let runStart = -1;
  for (let r = 0; r <= heightPx; r += 1) {
    const blank = r < heightPx && ink[r] === 0;
    if (r < heightPx) blankBefore[r + 1] = blankBefore[r] + (blank ? 1 : 0);
    if (blank && runStart < 0) runStart = r;
    if (!blank && runStart >= 0) {
      if (r - runStart >= 2 * half) runs.push(runStart, r);
      runStart = -1;
    }
  }
  /** @param {number} a @param {number} b */
  const allBlank = (a, b) => a >= 0 && b <= heightPx && blankBefore[b] - blankBefore[a] === b - a;
  /** @param {number} c */
  const clean = (c) => allBlank(c - half, c + half);
  /** @param {number} c */
  const topClean = (c) => allBlank(c - o - edge, c - o + edge);

  /**
   * Candidate cuts near the balanced cut `b`, with their cost: `b` itself, and in every blank run
   * of the window the place nearest its middle, the nearest place to the middle where the next
   * tile starts clean, and the two ends of the clean places (they give the neighbours the most
   * room). The move part of the cost is the distance from `b` to the run's middle plus the
   * distance from the middle to the cut, so a cut sits in the middle of the nearest run unless
   * a rule needs it elsewhere.
   * @param {number} b
   * @returns {{ cut: number[], cost: number[] }}
   */
  function candidates(b) {
    const lo = b - window;
    const hi = b + window;
    /** @type {Map<number, number>} cut → move */
    const found = new Map([[b, 0]]);
    /** @param {number} c @param {number} move */
    const add = (c, move) => {
      const known = found.get(c);
      if (known === undefined || move < known) found.set(c, move);
    };
    // First run whose clean places can reach lo (binary search over the run ends).
    let left = 0;
    let right = runs.length / 2;
    while (left < right) {
      const mid = (left + right) >> 1;
      if (runs[2 * mid + 1] - half < lo) left = mid + 1;
      else right = mid;
    }
    for (let i = left; i < runs.length / 2; i += 1) {
      const start = runs[2 * i];
      const end = runs[2 * i + 1];
      if (start + half > hi) break;
      const from = Math.max(start + half, lo);
      const to = Math.min(end - half, hi);
      if (from > to) continue;
      const middle = Math.min(to, Math.max(from, start + ((end - start) >> 1)));
      const toMiddle = Math.abs(middle - b);
      // `b` itself in this run: it moves to the middle like any other place of the run.
      if (b >= from && b <= to) found.set(b, 2 * toMiddle);
      add(middle, toMiddle);
      add(from, toMiddle + middle - from);
      add(to, toMiddle + to - middle);
      const span = Math.max(middle - from, to - middle);
      for (let d = 0; d <= span; d += 1) {
        if (middle - d >= from && topClean(middle - d)) {
          add(middle - d, toMiddle + d);
          break;
        }
        if (middle + d <= to && topClean(middle + d)) {
          add(middle + d, toMiddle + d);
          break;
        }
      }
    }
    /** @type {number[]} */
    const cut = [];
    /** @type {number[]} */
    const cost = [];
    for (const [c, move] of found) {
      cut.push(c);
      cost.push((clean(c) ? 0 : COST_SPLIT) + (topClean(c) ? 0 : COST_TOP) + move);
    }
    return { cut, cost };
  }

  // Shortest path, seam by seam. A step from cut a to cut c is allowed when the tile between them
  // (rows a − o .. c) has at most T rows. The balanced cuts are always one allowed path.
  /** @type {Array<{ cut: number[], total: Float64Array, from: Int32Array }>} */
  const layers = [];
  let prevCut = [o]; // a virtual cut: the first tile starts at row 0
  let prevTotal = new Float64Array([0]);
  for (const b of balanced) {
    const { cut, cost } = candidates(b);
    const total = new Float64Array(cut.length).fill(Infinity);
    const from = new Int32Array(cut.length).fill(-1);
    for (let j = 0; j < cut.length; j += 1) {
      const c = /** @type {number} */ (cut[j]);
      const own = /** @type {number} */ (cost[j]);
      for (let i = 0; i < prevCut.length; i += 1) {
        const a = /** @type {number} */ (prevCut[i]);
        if (c <= a || c - (a - o) > T) continue;
        const sum = /** @type {number} */ (prevTotal[i]) + own;
        if (sum < /** @type {number} */ (total[j])) {
          total[j] = sum;
          from[j] = i;
        }
      }
    }
    layers.push({ cut, total, from });
    prevCut = cut;
    prevTotal = total;
  }
  // The last tile (from the last cut − o to the end) must hold at most T rows too.
  let best = -1;
  for (let j = 0; j < prevCut.length; j += 1) {
    if (heightPx - (/** @type {number} */ (prevCut[j]) - o) > T) continue;
    if (best < 0 || /** @type {number} */ (prevTotal[j]) < /** @type {number} */ (prevTotal[best])) best = j;
  }
  if (best < 0 || !Number.isFinite(/** @type {number} */ (prevTotal[best]))) return balanced;
  /** @type {number[]} */
  const placed = new Array(balanced.length);
  for (let k = layers.length - 1, j = best; k >= 0; k -= 1) {
    const layer = /** @type {{ cut: number[], from: Int32Array }} */ (layers[k]);
    placed[k] = layer.cut[j];
    j = /** @type {number} */ (layer.from[j]);
  }
  return placed;
}
