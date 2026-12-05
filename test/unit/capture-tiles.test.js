// @ts-check
/**
 * planCaptureTiles (src/lib/tiles.js, docs/contracts.md sections 4 and 8.5): compact detail,
 * balanced heights and cuts in blank rows. The property tests sweep widths, heights, device scales,
 * both details, both tiers and several kinds of row data, and check every plan against an oracle
 * written here from the documented rules (not from the code).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BLANK_RUN_CSS_PX,
  CUT_WINDOW_FRACTION,
  captureTileGeometry,
  fitsOneImage,
  isScaledTile,
  planCaptureTiles,
  planTiles,
  tileGeometry,
} from '../../src/lib/tiles.js';
import { PATCH_PX, TILE_OVERLAP_PX, TILE_TIERS } from '../../src/shared/constants.js';

/** @typedef {import('../../src/shared/types.js').TileTier} TileTier */
/** @typedef {import('../../src/shared/types.js').TileDetail} TileDetail */
/** @typedef {import('../../src/shared/types.js').TilePlan} TilePlan */

/** @type {readonly TileTier[]} */
const TIERS = ['high', 'standard'];
/** @type {readonly TileDetail[]} */
const DETAILS = ['full', 'compact'];
/** 1, the common Windows scales, 2, 3 and two odd fractional ones. */
const SCALES = [1, 1.1, 1.25, 1.5, 1.75, 2, 2.625, 3];
const MAX_HEIGHT = 300_000;

// ---------------------------------------------------------------------------------------------
// Oracle: the documented rules, computed here independently of src/lib/tiles.js
// ---------------------------------------------------------------------------------------------

/**
 * @param {number} widthPx
 * @param {number} heightPx
 * @param {TileTier} tier
 * @param {TileDetail} detail
 * @param {number} scale
 */
function expectedGeometry(widthPx, heightPx, tier, detail, scale) {
  const { maxLongEdgePx, maxPatches } = TILE_TIERS[tier];
  /** @param {number} outWidth */
  const sized = (outWidth) => {
    const tileHeightOut = Math.min(
      maxLongEdgePx,
      Math.floor(maxPatches / Math.ceil(outWidth / PATCH_PX)) * PATCH_PX,
    );
    const T = outWidth === widthPx ? tileHeightOut : Math.floor((tileHeightOut * widthPx) / outWidth);
    return { outWidth, tileHeightOut, T };
  };
  let g = sized(Math.min(widthPx, maxLongEdgePx));
  let compact = false;
  if (detail === 'compact' && scale > 1 && heightPx > g.T) {
    const wanted = Math.max(1, Math.round(widthPx / scale));
    if (wanted < g.outWidth) {
      g = sized(Math.min(wanted, maxLongEdgePx));
      compact = true;
    }
  }
  const outPerSrc = g.outWidth === widthPx ? 1 : g.outWidth / widthPx;
  const o = Math.round(TILE_OVERLAP_PX / outPerSrc);
  return { ...g, o, outPerSrc, compact, window: Math.round(CUT_WINDOW_FRACTION * g.T) };
}

/** @param {number} width @param {number} height */
function patchCount(width, height) {
  return Math.ceil(width / PATCH_PX) * Math.ceil(height / PATCH_PX);
}

/**
 * Checks every rule of a plan.
 * @param {TilePlan[]} tiles
 * @param {{ widthPx: number, heightPx: number, tier: TileTier, detail: TileDetail, scale: number,
 *   rowInk?: Uint8Array }} input
 * @param {string} label
 * @returns {{ count: number, balanced: number, minTileRatio: number, moved: number }}
 */
function checkPlan(tiles, input, label) {
  const { widthPx, heightPx, tier, detail, scale, rowInk } = input;
  const { maxLongEdgePx, maxPatches } = TILE_TIERS[tier];
  const g = expectedGeometry(widthPx, heightPx, tier, detail, scale);
  const { T, o } = g;
  const geometry = captureTileGeometry(input);
  assert.equal(geometry.outWidth, g.outWidth, `${label}: outWidth`);
  assert.equal(geometry.tileHeightSrc, T, `${label}: T`);
  assert.equal(geometry.overlapSrc, o, `${label}: overlap`);
  assert.equal(geometry.compact, g.compact, `${label}: compact`);

  const balanced = heightPx <= T ? 1 : Math.ceil((heightPx - o) / (T - o));
  // The balanced cuts: n tiles share heightPx + (n - 1) * o rows, the first ones get the extra row.
  const share = heightPx + (balanced - 1) * o;
  const base = Math.floor(share / balanced);
  /** @type {number[]} */
  const balancedCuts = [];
  for (let k = 0, y = 0; k < balanced - 1; k += 1) {
    const h = base + (k < share - base * balanced ? 1 : 0);
    balancedCuts.push(y + h);
    y += h - o;
  }
  const hasInk = rowInk !== undefined && rowInk.length === heightPx;
  // Row data never changes the count: the count during the capture is the final one.
  assert.equal(tiles.length, balanced, `${label}: balanced count`);
  if (detail === 'full') {
    assert.equal(tiles.length, planTiles(widthPx, heightPx, tier).length, `${label}: classic count`);
  }

  const minRun = Math.max(BLANK_RUN_CSS_PX, Math.ceil(BLANK_RUN_CSS_PX * Math.max(1, scale)));
  const half = Math.ceil(minRun / 2);
  let minTile = Infinity;
  let maxTile = 0;
  let moved = 0;
  for (const [k, tile] of tiles.entries()) {
    const where = `${label}: tile ${k}`;
    assert.equal(tile.index, k, `${where}: index`);
    // Size limits: the model never resizes the tile.
    assert.equal(tile.outWidth, g.outWidth, `${where}: outWidth`);
    assert.ok(tile.srcHeight >= 1 && tile.srcHeight <= T, `${where}: srcHeight ${tile.srcHeight} > T ${T}`);
    assert.equal(tile.outHeight, Math.max(1, Math.round(tile.srcHeight * g.outPerSrc)), `${where}: outHeight`);
    assert.ok(tile.outHeight <= g.tileHeightOut, `${where}: outHeight above the tile height`);
    assert.ok(Math.ceil(tile.outWidth / PATCH_PX) * PATCH_PX <= maxLongEdgePx, `${where}: width edge`);
    assert.ok(Math.ceil(tile.outHeight / PATCH_PX) * PATCH_PX <= maxLongEdgePx, `${where}: height edge`);
    assert.ok(patchCount(tile.outWidth, tile.outHeight) <= maxPatches, `${where}: patches`);
    // Coverage with the stated overlap.
    assert.ok(tile.srcY >= 0 && tile.srcY + tile.srcHeight <= heightPx, `${where}: inside`);
    const next = tiles[k + 1];
    if (next === undefined) {
      assert.equal(tile.srcY + tile.srcHeight, heightPx, `${where}: the last tile ends at the bottom`);
      continue;
    }
    assert.equal(next.srcY, tile.srcY + tile.srcHeight - o, `${where}: overlap of exactly ${o} rows`);
    assert.ok(next.srcY > tile.srcY, `${where}: progress`);
    // The cut is inside its window around the balanced cut.
    const target = /** @type {number} */ (balancedCuts[k]);
    const cut = tile.srcY + tile.srcHeight;
    if (!hasInk) {
      assert.equal(cut, target, `${where}: balanced cut`);
    } else {
      assert.ok(Math.abs(cut - target) <= g.window, `${where}: cut ${cut} outside ${target} ± ${g.window}`);
      if (cut !== target) {
        moved += 1;
        for (let r = cut - half; r < cut + half; r += 1) {
          assert.equal(rowInk?.[r], 0, `${where}: a moved cut has blank rows around it (row ${r})`);
        }
      }
    }
  }
  if (tiles.length > 1) {
    for (const tile of tiles) {
      minTile = Math.min(minTile, tile.srcHeight);
      maxTile = Math.max(maxTile, tile.srcHeight);
    }
    // No sliver: a balanced tile has at least half of T + o rows; its two cuts move by at most
    // one window each, and a tile of a two-tile plan has only one cut.
    const floor = Math.floor((T + o) / 2) - (hasInk ? (balanced === 2 ? 1 : 2) * g.window : 0);
    assert.ok(minTile >= floor, `${label}: sliver of ${minTile} rows (T ${T}, floor ${floor})`);
    if (!hasInk) assert.ok(maxTile - minTile <= 1, `${label}: balanced heights ${minTile}..${maxTile}`);
  }
  return {
    count: tiles.length,
    balanced,
    minTileRatio: tiles.length > 1 ? minTile / T : 1,
    moved,
  };
}

// ---------------------------------------------------------------------------------------------
// Row data for the property tests
// ---------------------------------------------------------------------------------------------

/**
 * Seeded PRNG (mulberry32), numbers in [0, 1).
 * @param {number} seed
 */
function createRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Text-like rows at a device scale: lines of 24 CSS px with 15 px of glyphs, a paragraph gap of
 * 16 px after every 5 lines, and now and then a block without any gap (a picture or code).
 * @param {number} scale
 */
function textRows(scale) {
  const ink = new Uint8Array(MAX_HEIGHT);
  const random = createRandom(Math.round(scale * 1000));
  let r = 0;
  while (r < MAX_HEIGHT) {
    if (random() < 0.1) {
      const block = Math.round((200 + random() * 900) * scale);
      ink.fill(1, r, Math.min(MAX_HEIGHT, r + block));
      r += block;
      continue;
    }
    for (let line = 0; line < 5 && r < MAX_HEIGHT; line += 1) {
      const glyphs = Math.round(15 * scale);
      ink.fill(1, r, Math.min(MAX_HEIGHT, r + glyphs));
      r += Math.round(24 * scale);
    }
    r += Math.round(16 * scale);
  }
  return ink;
}

/** Random runs of blank and ink rows, 1..80 rows each. */
function randomRows() {
  const ink = new Uint8Array(MAX_HEIGHT);
  const random = createRandom(77);
  let r = 0;
  let blank = false;
  while (r < MAX_HEIGHT) {
    const run = 1 + Math.floor(random() * 80);
    if (!blank) ink.fill(1, r, Math.min(MAX_HEIGHT, r + run));
    r += run;
    blank = !blank;
  }
  return ink;
}

const NO_BLANK = new Uint8Array(MAX_HEIGHT).fill(1);
const ALL_BLANK = new Uint8Array(MAX_HEIGHT);
const RANDOM_ROWS = randomRows();
/** @type {Map<number, Uint8Array>} */
const TEXT_BY_SCALE = new Map();

/**
 * @param {'none' | 'text' | 'random' | 'noBlank' | 'allBlank'} kind
 * @param {number} scale
 * @param {number} heightPx
 * @returns {Uint8Array | undefined}
 */
function rowsOf(kind, scale, heightPx) {
  if (kind === 'none') return undefined;
  if (kind === 'noBlank') return NO_BLANK.subarray(0, heightPx);
  if (kind === 'allBlank') return ALL_BLANK.subarray(0, heightPx);
  if (kind === 'random') return RANDOM_ROWS.subarray(0, heightPx);
  let text = TEXT_BY_SCALE.get(scale);
  if (text === undefined) {
    text = textRows(scale);
    TEXT_BY_SCALE.set(scale, text);
  }
  return text.subarray(0, heightPx);
}

const KINDS = /** @type {const} */ (['none', 'text', 'random', 'noBlank', 'allBlank']);

// ---------------------------------------------------------------------------------------------
// Property tests
// ---------------------------------------------------------------------------------------------

describe('planCaptureTiles: properties over widths, heights, scales, details and row data', () => {
  it('every plan covers the image with the stated overlap, fits its tier, has no sliver and keeps its cuts in their windows', () => {
    const widths = [1, 28, 50, 320, 500, 768, 999, 1000, 1152, 1366, 1440, 1568, 1569, 1600, 1920, 2400, 2576, 2577, 3000, 3174, 3840, 5000, 7680];
    let plans = 0;
    let worst = 1;
    let extra = 0;
    for (const tier of TIERS) {
      for (const widthPx of widths) {
        for (const scale of SCALES) {
          for (const detail of DETAILS) {
            const device = tileGeometry(widthPx, tier).tileHeightSrc;
            const compact = expectedGeometry(widthPx, MAX_HEIGHT, tier, detail, scale);
            const heights = new Set([
              1,
              device - 1,
              device,
              device + 1,
              compact.T - 1,
              compact.T,
              compact.T + 1,
              2 * compact.T - compact.o,
              2 * compact.T - compact.o + 1,
              5 * compact.T + 13,
              40_000,
            ]);
            if (widthPx === 1152 || widthPx === 768 || widthPx === 3840) {
              for (const h of [60_000, 150_000, MAX_HEIGHT]) heights.add(h);
            }
            for (const heightPx of heights) {
              if (heightPx < 1 || heightPx > MAX_HEIGHT) continue;
              for (const kind of KINDS) {
                const rowInk = rowsOf(kind, scale, heightPx);
                const input = { widthPx, heightPx, tier, detail, scale, ...(rowInk ? { rowInk } : {}) };
                const label = `${tier} ${detail} ${widthPx}x${heightPx} @${scale} ${kind}`;
                const result = checkPlan(planCaptureTiles(input), input, label);
                plans += 1;
                worst = Math.min(worst, result.minTileRatio);
                if (result.count > result.balanced) extra += 1;
                if (kind === 'noBlank' || kind === 'none') {
                  assert.equal(result.moved, 0, `${label}: nothing to move to`);
                }
              }
            }
          }
        }
      }
    }
    assert.ok(plans > 15_000, `${plans} plans`);
    // The smallest tile of any plan of more than one tile, as a share of T.
    assert.ok(worst > 0.35, `smallest tile ${worst.toFixed(3)} of T`);
    assert.equal(extra, 0);
  });

  it('keeps every rule for random sizes, scales and row data (seeded)', () => {
    const replay = process.env.SPOOL_TEST_SEED;
    const seeds = replay === undefined ? Array.from({ length: 1500 }, (_, i) => 4242 + i) : [Number(replay)];
    for (const seed of seeds) {
      const random = createRandom(seed);
      const widthPx = 1 + Math.floor(random() * 6000);
      const heightPx = 1 + Math.floor(random() ** 2 * (MAX_HEIGHT - 1));
      const tier = /** @type {TileTier} */ (TIERS[Math.floor(random() * 2)]);
      const detail = /** @type {TileDetail} */ (DETAILS[Math.floor(random() * 2)]);
      const scale = random() < 0.3 ? 1 : 1 + Math.round(random() * 2000) / 1000;
      const kind = /** @type {typeof KINDS[number]} */ (KINDS[Math.floor(random() * KINDS.length)]);
      const rowInk = rowsOf(kind, kind === 'text' ? 1.5 : scale, heightPx);
      const input = { widthPx, heightPx, tier, detail, scale, ...(rowInk ? { rowInk } : {}) };
      try {
        checkPlan(planCaptureTiles(input), input, `seed ${seed}`);
      } catch (error) {
        throw new Error(`Property failed with seed ${seed} (SPOOL_TEST_SEED=${seed})`, { cause: error });
      }
    }
  });

  it('every plan passes the documented fits() rule for every width (compact and full)', () => {
    for (const tier of TIERS) {
      const { maxLongEdgePx, maxPatches } = TILE_TIERS[tier];
      for (let widthPx = 1; widthPx <= 6000; widthPx += 7) {
        for (const detail of DETAILS) {
          for (const plan of planCaptureTiles({ widthPx, heightPx: 50_000, tier, detail, scale: 1.5 })) {
            assert.ok(Math.ceil(plan.outWidth / PATCH_PX) * PATCH_PX <= maxLongEdgePx);
            assert.ok(Math.ceil(plan.outHeight / PATCH_PX) * PATCH_PX <= maxLongEdgePx);
            assert.ok(patchCount(plan.outWidth, plan.outHeight) <= maxPatches, `${tier} ${detail} ${widthPx}`);
          }
        }
      }
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Named behaviour
// ---------------------------------------------------------------------------------------------

describe('planCaptureTiles: compact detail', () => {
  it('compact halves the tile count of a long capture at 150%', () => {
    const base = { widthPx: 1152, heightPx: 60_000, tier: /** @type {TileTier} */ ('high'), scale: 1.5 };
    const full = planCaptureTiles({ ...base, detail: 'full' });
    const compact = planCaptureTiles({ ...base, detail: 'compact' });
    assert.equal(full.length, 24);
    assert.equal(compact.length, 16);
    // 1 output px per CSS px: 768 px wide, full tiles of 2576 output rows from 3864 device rows.
    assert.equal(compact[0]?.outWidth, 768);
    assert.ok(compact.every((t) => t.outHeight <= 2576 && t.srcHeight <= 3864));
    assert.ok(compact.every((t) => isScaledTile(t, 1152)));
    // Under the 20 images that a chat message takes; full detail is not.
    assert.ok(compact.length <= 20 && full.length > 20);
  });

  it('a capture that fits one tile keeps device px', () => {
    const plans = planCaptureTiles({ widthPx: 1152, heightPx: 2576, tier: 'high', detail: 'compact', scale: 1.5 });
    assert.deepEqual(plans, [{ index: 0, srcY: 0, srcHeight: 2576, outWidth: 1152, outHeight: 2576 }]);
    assert.equal(fitsOneImage(plans, 1152), true);
    assert.equal(captureTileGeometry({ widthPx: 1152, heightPx: 2576, tier: 'high', detail: 'compact', scale: 1.5 }).compact, false);
  });

  it('one row more than a device tile becomes one compact tile instead of two', () => {
    const plans = planCaptureTiles({ widthPx: 1152, heightPx: 2577, tier: 'high', detail: 'compact', scale: 1.5 });
    assert.deepEqual(plans, [{ index: 0, srcY: 0, srcHeight: 2577, outWidth: 768, outHeight: 1718 }]);
    assert.equal(fitsOneImage(plans, 1152), false, 'a scaled tile is its own picture');
  });

  it('cuts at 1 px per CSS px for scales 1.25, 1.5, 2 and 3, and not at all for scale 1', () => {
    const cases = /** @type {Array<[number, number, number]>} */ ([
      // scale, device width, expected output width
      [1, 1000, 1000],
      [1.25, 1000, 800],
      [1.5, 1152, 768],
      [2, 1600, 800],
      [3, 2400, 800],
    ]);
    for (const [scale, widthPx, outWidth] of cases) {
      const plans = planCaptureTiles({ widthPx, heightPx: 40_000, tier: 'high', detail: 'compact', scale });
      assert.equal(plans[0]?.outWidth, outWidth, `scale ${scale}`);
      const full = planCaptureTiles({ widthPx, heightPx: 40_000, tier: 'high', detail: 'full', scale });
      assert.ok(plans.length <= full.length, `scale ${scale}: ${plans.length} <= ${full.length}`);
      if (scale === 1) assert.deepEqual(plans, full);
    }
  });

  it('treats a missing, zero, negative or sub-1 scale as full detail', () => {
    const full = planCaptureTiles({ widthPx: 1152, heightPx: 30_000, tier: 'high', detail: 'full' });
    for (const scale of [undefined, 0, -2, 0.8, 1, NaN, Infinity]) {
      const input = { widthPx: 1152, heightPx: 30_000, tier: /** @type {TileTier} */ ('high'), detail: /** @type {TileDetail} */ ('compact') };
      assert.deepEqual(planCaptureTiles(scale === undefined ? input : { ...input, scale }), full, String(scale));
    }
  });

  it('a capture wider than the long edge: compact cuts at the CSS width, not at the long edge', () => {
    // 3000 device px at 2x is 1500 CSS px: below the long edge of the high tier.
    const compact = planCaptureTiles({ widthPx: 3000, heightPx: 20_000, tier: 'high', detail: 'compact', scale: 2 });
    assert.equal(compact[0]?.outWidth, 1500);
    const full = planCaptureTiles({ widthPx: 3000, heightPx: 20_000, tier: 'high', detail: 'full', scale: 2 });
    assert.equal(full[0]?.outWidth, 2576);
    // 6000 device px at 1.25 is 4800 CSS px: still wider than the long edge, so the tier limits it.
    const wide = planCaptureTiles({ widthPx: 6000, heightPx: 20_000, tier: 'high', detail: 'compact', scale: 1.25 });
    assert.equal(wide[0]?.outWidth, 2576);
    assert.equal(captureTileGeometry({ widthPx: 6000, heightPx: 20_000, tier: 'high', detail: 'compact', scale: 1.25 }).compact, false);
    // Standard tier: a 1,200 CSS px panel at 1.5 is 1,800 device px; compact is 1,200 px wide.
    const standard = planCaptureTiles({ widthPx: 1800, heightPx: 20_000, tier: 'standard', detail: 'compact', scale: 1.5 });
    assert.equal(standard[0]?.outWidth, 1200);
  });

  it('the example of the review: 768 CSS px x 40,000 CSS px at 150%', () => {
    const input = { widthPx: 1152, heightPx: 60_000, tier: /** @type {TileTier} */ ('high'), scale: 1.5 };
    assert.equal(planTiles(1152, 60_000, 'high').length, 24, 'version 1');
    assert.equal(planCaptureTiles({ ...input, detail: 'compact' }).length, 16);
    const text = rowsOf('text', 1.5, 60_000);
    const cut = planCaptureTiles({ ...input, detail: 'compact', ...(text ? { rowInk: text } : {}) });
    assert.ok(cut.length === 16 || cut.length === 17, String(cut.length));
  });
});

describe('planCaptureTiles: balanced heights', () => {
  it('balanced tiles have no sliver', () => {
    // Version 1 makes [0, 2576] and a 57-row tile [2520, 57].
    assert.deepEqual(planTiles(1152, 2577, 'high').map((t) => t.srcHeight), [2576, 57]);
    assert.deepEqual(planCaptureTiles({ widthPx: 1152, heightPx: 2577, tier: 'high' }), [
      { index: 0, srcY: 0, srcHeight: 1317, outWidth: 1152, outHeight: 1317 },
      { index: 1, srcY: 1261, srcHeight: 1316, outWidth: 1152, outHeight: 1316 },
    ]);
  });

  it('an image exactly one tile tall is one tile; one row more is two balanced tiles', () => {
    assert.equal(planCaptureTiles({ widthPx: 1200, heightPx: 2576, tier: 'high' }).length, 1);
    const two = planCaptureTiles({ widthPx: 1200, heightPx: 2577, tier: 'high' });
    assert.equal(two.length, 2);
    assert.ok(Math.abs((two[0]?.srcHeight ?? 0) - (two[1]?.srcHeight ?? 0)) <= 1);
  });

  it('without row data the count is the classic count', () => {
    for (const tier of TIERS) {
      for (let widthPx = 100; widthPx <= 5200; widthPx += 173) {
        for (const heightPx of [1, 999, 2576, 2577, 9000, 60_000, 123_457]) {
          const plans = planCaptureTiles({ widthPx, heightPx, tier, detail: 'full', scale: 2 });
          assert.equal(plans.length, planTiles(widthPx, heightPx, tier).length, `${tier} ${widthPx}x${heightPx}`);
        }
      }
    }
  });

  it('spreads the rows evenly: heights differ by at most one row, the extra rows go first', () => {
    const plans = planCaptureTiles({ widthPx: 1152, heightPx: 10_000, tier: 'high' });
    // n = ceil((10000 - 56) / 2520) = 4; 10000 + 3 * 56 = 10168 = 4 * 2542.
    assert.deepEqual(plans.map((t) => t.srcHeight), [2542, 2542, 2542, 2542]);
    const odd = planCaptureTiles({ widthPx: 1152, heightPx: 10_003, tier: 'high' });
    assert.deepEqual(odd.map((t) => t.srcHeight), [2543, 2543, 2543, 2542]);
  });
});

describe('planCaptureTiles: cuts in blank rows', () => {
  const WIDTH = 1152;
  const HEIGHT = 8500; // four balanced tiles of 2167 rows at 1x: the first cut is at 2167
  const T = 2576;
  const WINDOW = Math.round(CUT_WINDOW_FRACTION * T); // 309

  /** @param {Array<[number, number]>} blankRuns  [start, end) of blank rows */
  function inkWith(blankRuns, height = HEIGHT) {
    const ink = new Uint8Array(height).fill(1);
    for (const [start, end] of blankRuns) ink.fill(0, start, end);
    return ink;
  }

  it('a cut moves into a blank band inside the window', () => {
    // A 20-row blank band 200 rows below the first balanced cut (2167).
    assert.equal(planCaptureTiles({ widthPx: WIDTH, heightPx: HEIGHT, tier: 'high' })[0]?.srcHeight, 2167);
    const rowInk = inkWith([[2357, 2377]]);
    const plans = planCaptureTiles({ widthPx: WIDTH, heightPx: HEIGHT, tier: 'high', rowInk });
    assert.equal(plans[0]?.srcY, 0);
    assert.equal(plans[0]?.srcHeight, 2367, 'the middle of the band');
    assert.equal(plans[1]?.srcY, 2367 - 56, 'the overlap stays 56 rows');
    checkPlan(plans, { widthPx: WIDTH, heightPx: HEIGHT, tier: 'high', detail: 'full', scale: 1, rowInk }, 'band');
  });

  it('prefers the nearest band, and a band where the next tile also starts in blank rows', () => {
    const near = inkWith([[2125, 2145], [2325, 2345]]);
    assert.equal(planCaptureTiles({ widthPx: WIDTH, heightPx: HEIGHT, tier: 'high', rowInk: near })[0]?.srcHeight, 2135);
    // The far band has blank rows 56 rows above its middle too: the next tile starts clean there.
    const topClean = inkWith([[2125, 2145], [2325, 2345], [2269, 2289]]);
    const plans = planCaptureTiles({ widthPx: WIDTH, heightPx: HEIGHT, tier: 'high', rowInk: topClean });
    assert.equal(plans[0]?.srcHeight, 2335);
    assert.equal(plans[1]?.srcY, 2279);
  });

  it('a blank run exactly at the window edge is used; one row beyond it is not', () => {
    // Shortest run at 1x is 8 rows: the cut needs 4 blank rows above and below it.
    const atEdge = 2167 + WINDOW; // 2476, still at most T rows from the top
    const inside = inkWith([[atEdge - 4, atEdge + 4]]);
    assert.equal(planCaptureTiles({ widthPx: WIDTH, heightPx: HEIGHT, tier: 'high', rowInk: inside })[0]?.srcHeight, atEdge);
    const beyond = inkWith([[atEdge - 3, atEdge + 5]]);
    assert.equal(planCaptureTiles({ widthPx: WIDTH, heightPx: HEIGHT, tier: 'high', rowInk: beyond })[0]?.srcHeight, 2167);
    const above = 2167 - WINDOW;
    const upper = inkWith([[above - 4, above + 4]]);
    assert.equal(planCaptureTiles({ widthPx: WIDTH, heightPx: HEIGHT, tier: 'high', rowInk: upper })[0]?.srcHeight, above);
    const tooHigh = inkWith([[above - 5, above + 3]]);
    assert.equal(planCaptureTiles({ widthPx: WIDTH, heightPx: HEIGHT, tier: 'high', rowInk: tooHigh })[0]?.srcHeight, 2167);
  });

  it('never makes a tile taller than T to reach a blank band', () => {
    // Balanced tiles of 2576 rows (H = 3 * 2576 - 2 * 56): a band below the cut is out of reach.
    const height = 3 * T - 2 * 56;
    const rowInk = inkWith([[T + 50, T + 70]], height);
    const plans = planCaptureTiles({ widthPx: WIDTH, heightPx: height, tier: 'high', rowInk });
    assert.equal(plans[0]?.srcHeight, T);
  });

  it('a run shorter than 8 CSS px is not used (16 rows at 2x)', () => {
    const base = { widthPx: WIDTH, heightPx: HEIGHT, tier: /** @type {TileTier} */ ('high') };
    const short = inkWith([[2300, 2315]]);
    assert.equal(planCaptureTiles({ ...base, scale: 2, rowInk: short })[0]?.srcHeight, 2167);
    assert.equal(planCaptureTiles({ ...base, scale: 1, rowInk: short })[0]?.srcHeight, 2307);
    const enough = inkWith([[2300, 2316]]);
    assert.equal(planCaptureTiles({ ...base, scale: 2, rowInk: enough })[0]?.srcHeight, 2308);
  });

  it('no blank rows at all: the balanced cuts stay', () => {
    const rowInk = new Uint8Array(HEIGHT).fill(3);
    assert.deepEqual(
      planCaptureTiles({ widthPx: WIDTH, heightPx: HEIGHT, tier: 'high', rowInk }),
      planCaptureTiles({ widthPx: WIDTH, heightPx: HEIGHT, tier: 'high' }),
    );
  });

  it('ignores row data whose length is not the height', () => {
    const balanced = planCaptureTiles({ widthPx: WIDTH, heightPx: HEIGHT, tier: 'high' });
    for (const length of [0, HEIGHT - 1, HEIGHT + 1]) {
      const rowInk = new Uint8Array(length); // all blank: it would move every cut
      assert.deepEqual(planCaptureTiles({ widthPx: WIDTH, heightPx: HEIGHT, tier: 'high', rowInk }), balanced, String(length));
    }
  });

  it('one tile stays one tile, whatever the row data says', () => {
    const rowInk = new Uint8Array(2000);
    assert.deepEqual(
      planCaptureTiles({ widthPx: WIDTH, heightPx: 2000, tier: 'high', rowInk }),
      [{ index: 0, srcY: 0, srcHeight: 2000, outWidth: WIDTH, outHeight: 2000 }],
    );
  });

  it('never adds a tile for a cleaner cut: three full tiles stay three', () => {
    // Three full tiles exactly (H = 3T - 2o). Blank bands only above the balanced cuts: moving a
    // cut up would need a fourth tile, so every cut stays where it is.
    const height = 3 * T - 2 * 56;
    const bands = [];
    for (let y = T - WINDOW; y < height; y += 40) bands.push(/** @type {[number, number]} */ ([y, y + 10]));
    const rowInk = inkWith(bands, height);
    const plans = planCaptureTiles({ widthPx: WIDTH, heightPx: height, tier: 'high', rowInk });
    assert.deepEqual(plans, planCaptureTiles({ widthPx: WIDTH, heightPx: height, tier: 'high' }));
    assert.deepEqual(plans.map((t) => t.srcHeight), [T, T, T]);
  });

  it('a cut makes room for the next one when that gives more clean cuts', () => {
    // Four balanced tiles of 2500 rows (T is 2576): cuts at 2500, 4944, 7388. The second cut has
    // a band 150 rows lower (5094); reaching it needs the first cut at 2574 or lower down. The
    // first cut has a nearer band at 2450 and one at 2575: taking the nearer one, as a cut-by-cut
    // choice would, leaves the second cut in a line. The plan takes 2575 and 5094.
    const height = 4 * 2500 - 3 * 56;
    assert.deepEqual(
      planCaptureTiles({ widthPx: WIDTH, heightPx: height, tier: 'high' }).map((t) => t.srcY + t.srcHeight),
      [2500, 4944, 7388, height],
    );
    const rowInk = inkWith([[2440, 2460], [2565, 2585], [5084, 5104]], height);
    const plans = planCaptureTiles({ widthPx: WIDTH, heightPx: height, tier: 'high', rowInk });
    assert.deepEqual(plans.map((t) => t.srcY + t.srcHeight), [2575, 5094, 7388, height]);
    checkPlan(plans, { widthPx: WIDTH, heightPx: height, tier: 'high', detail: 'full', scale: 1, rowInk }, 'room');
  });

  it('works on compact tiles in source rows: the overlap is 56 output px', () => {
    const rowInk = rowsOf('text', 1.5, 60_000);
    assert.ok(rowInk);
    const input = { widthPx: 1152, heightPx: 60_000, tier: /** @type {TileTier} */ ('high'), detail: /** @type {TileDetail} */ ('compact'), scale: 1.5, rowInk };
    const plans = planCaptureTiles(input);
    checkPlan(plans, input, 'compact text');
    const half = Math.ceil(Math.ceil(BLANK_RUN_CSS_PX * 1.5) / 2);
    const clean = plans.slice(0, -1).filter((t) => {
      const cut = t.srcY + t.srcHeight;
      return rowInk.subarray(cut - half, cut + half).every((v) => v === 0);
    }).length;
    assert.equal(plans.length, 16);
    assert.ok(clean >= (plans.length - 1) / 2, `${clean} of ${plans.length - 1} cuts in blank rows`);
    for (let k = 1; k < plans.length; k += 1) {
      const prev = /** @type {TilePlan} */ (plans[k - 1]);
      const overlapOut = (prev.srcY + prev.srcHeight - /** @type {TilePlan} */ (plans[k]).srcY) * (768 / 1152);
      assert.equal(overlapOut, TILE_OVERLAP_PX);
    }
  });
});
