// @ts-check
/**
 * Row ink (src/render/util.js `createRowInkMeter`): which rows of the full image are blank, the
 * `rowInk` of `planCaptureTiles`. A blank row is one flat colour, or a row that does not differ
 * from the row above it (the gap between two lines inside a bubble, a code box or a table).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createRowInkMeter, ROW_FLAT_LEVELS, ROW_STEP_LEVELS } from '../../src/render/util.js';

/** @typedef {[number, number, number]} Rgb */

/**
 * An RGBA image from a function of (x, y).
 * @param {number} width
 * @param {number} height
 * @param {(x: number, y: number) => Rgb} colour
 */
function image(width, height, colour) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = colour(x, y);
      const i = (y * width + x) * 4;
      rgba[i] = r;
      rgba[i + 1] = g;
      rgba[i + 2] = b;
      rgba[i + 3] = 255;
    }
  }
  return rgba;
}

/** @param {Uint8ClampedArray | Uint8Array} rgba @param {number} i */
function lum(rgba, i) {
  return (77 * (rgba[i] ?? 0) + 150 * (rgba[i + 1] ?? 0) + 29 * (rgba[i + 2] ?? 0)) >> 8;
}

/**
 * The rule written out plainly, pixel by pixel: the oracle of the property test.
 * @param {Uint8ClampedArray | Uint8Array} rgba @param {number} width @param {number} height
 */
function referenceInk(rgba, width, height) {
  const ink = new Uint8Array(height);
  for (let y = 0; y < height; y += 1) {
    let low = 255;
    let high = 0;
    let unchanged = y > 0;
    for (let x = 0; x < width; x += 1) {
      const l = lum(rgba, (y * width + x) * 4);
      low = Math.min(low, l);
      high = Math.max(high, l);
      if (y > 0 && Math.abs(l - lum(rgba, ((y - 1) * width + x) * 4)) > ROW_STEP_LEVELS) unchanged = false;
    }
    ink[y] = high - low <= ROW_FLAT_LEVELS || unchanged ? 0 : 1;
  }
  return ink;
}

/**
 * Runs the meter over the image in chunks of the given sizes (the last chunk takes the rest).
 * @param {Uint8ClampedArray | Uint8Array} rgba @param {number} width @param {number} height
 * @param {number[]} [chunks]
 */
function measure(rgba, width, height, chunks = [height]) {
  const meter = createRowInkMeter(width, height);
  let y = 0;
  for (const size of chunks) {
    const rows = Math.min(size, height - y);
    if (rows < 1) break;
    meter.addRows(rgba.subarray(y * width * 4, (y + rows) * width * 4), rows);
    y += rows;
  }
  if (y < height) meter.addRows(rgba.subarray(y * width * 4), height - y);
  return [...meter.finish()];
}

const WHITE = /** @type {Rgb} */ ([255, 255, 255]);
const BLACK = /** @type {Rgb} */ ([0, 0, 0]);

describe('createRowInkMeter', () => {
  it('a flat row is blank, in light and in dark mode', () => {
    assert.deepEqual(measure(image(40, 3, () => WHITE), 40, 3), [0, 0, 0]);
    assert.deepEqual(measure(image(40, 3, () => [24, 24, 28]), 40, 3), [0, 0, 0]);
  });

  it('the first row with detail is ink (nothing above to compare with)', () => {
    const rgba = image(40, 2, (x) => (x % 5 === 0 ? BLACK : WHITE));
    assert.deepEqual(measure(rgba, 40, 2), [1, 0]);
  });

  it('a row of text is ink; the gap between two lines is blank', () => {
    // Rows 0-1 white, 2-4 "glyphs", 5-7 white, 8-9 glyphs.
    const glyph = (/** @type {number} */ x, /** @type {number} */ y) => (x * 7 + y * 3) % 5 === 0;
    const rgba = image(60, 10, (x, y) => ((y >= 2 && y <= 4) || y >= 8) && glyph(x, y) ? BLACK : WHITE);
    assert.deepEqual(measure(rgba, 60, 10), [0, 0, 1, 1, 1, 0, 0, 0, 1, 1]);
  });

  it('the gap between lines inside a bubble or a code box is blank (the box runs straight down)', () => {
    // A grey box in columns 10-49 on white, with a border column at 10; text in rows 3-4 only.
    const rgba = image(60, 8, (x, y) => {
      if (x < 10 || x >= 50) return WHITE;
      if (x === 10) return [120, 120, 120];
      if (y >= 3 && y <= 4 && (x + y) % 3 === 0) return BLACK;
      return [235, 235, 240];
    });
    // Row 0: not flat and nothing above. Rows 1-2: the same as the row above. Rows 3-4: text.
    // Row 5: back to the box after the text, which differs from row 4. Rows 6-7: unchanged.
    assert.deepEqual(measure(rgba, 60, 8), [1, 0, 0, 1, 1, 1, 0, 0]);
  });

  it('a vertical gradient is blank; a horizontal gradient is blank once it repeats', () => {
    const vertical = image(30, 50, (_, y) => [200 - y, 200 - y, 200 - y]);
    assert.ok(measure(vertical, 30, 50).every((v) => v === 0));
    const horizontal = image(60, 4, (x) => [x * 4, x * 4, x * 4]);
    assert.deepEqual(measure(horizontal, 60, 4), [1, 0, 0, 0]);
  });

  it('a thin full-width separator is blank (one flat colour); a short one is ink', () => {
    const full = image(40, 5, (_, y) => (y === 2 ? [200, 200, 200] : WHITE));
    assert.deepEqual(measure(full, 40, 5), [0, 0, 0, 0, 0]);
    const short = image(40, 5, (x, y) => (y === 2 && x < 20 ? [200, 200, 200] : WHITE));
    // Row 2 differs from row 1 and is not flat; row 3 differs from row 2 but is flat again.
    assert.deepEqual(measure(short, 40, 5), [0, 0, 1, 0, 0]);
  });

  it('uses the documented thresholds: spread of 2 levels is flat, a step of 6 levels is not ink', () => {
    assert.equal(ROW_FLAT_LEVELS, 2);
    assert.equal(ROW_STEP_LEVELS, 6);
    // Spread 2 (flat) and spread 3 (not flat) in row 1; row 0 is a different flat colour.
    const spread = (/** @type {number} */ d) =>
      image(10, 2, (x, y) => (y === 0 ? [100, 100, 100] : x === 0 ? [200 + d, 200 + d, 200 + d] : [200, 200, 200]));
    assert.deepEqual(measure(spread(2), 10, 2), [0, 0]);
    assert.deepEqual(measure(spread(3), 10, 2), [0, 1]);
    // Row 0 has detail; row 1 is the same with one pixel 6 or 7 levels brighter.
    const step = (/** @type {number} */ d) =>
      image(10, 2, (x, y) => {
        const base = x % 2 === 0 ? 50 : 150;
        const v = y === 1 && x === 4 ? base + d : base;
        return [v, v, v];
      });
    assert.deepEqual(measure(step(6), 10, 2), [1, 0]);
    assert.deepEqual(measure(step(7), 10, 2), [1, 1]);
  });

  it('gives the same answer for any chunking (it keeps the last row of a chunk)', () => {
    const rgba = image(33, 40, (x, y) => ((x * 13 + y * 7) % 11 < 3 && y % 9 < 5 ? BLACK : WHITE));
    const whole = measure(rgba, 33, 40);
    assert.deepEqual(measure(rgba, 33, 40, [1, 1, 1, 37]), whole);
    assert.deepEqual(measure(rgba, 33, 40, [7, 13, 20]), whole);
    assert.deepEqual(measure(rgba, 33, 40, Array(40).fill(1)), whole);
  });

  it('matches the plain rule on random images (seeded)', () => {
    let state = 12345;
    const random = () => {
      state = (Math.imul(state, 1103515245) + 12345) >>> 0;
      return state / 4294967296;
    };
    for (let round = 0; round < 60; round += 1) {
      const width = 1 + Math.floor(random() * 40);
      const height = 1 + Math.floor(random() * 40);
      // Few distinct values, so repeats, flat rows and small steps are common.
      const palette = Array.from({ length: 1 + Math.floor(random() * 4) }, () => {
        const v = Math.floor(random() * 256);
        const d = Math.floor(random() * 9);
        return /** @type {Rgb} */ ([v, Math.min(255, v + d), v]);
      });
      const rows = Array.from({ length: height }, () => Math.floor(random() * 3));
      const rgba = image(width, height, (x, y) => {
        const kind = rows[y] ?? 0;
        if (kind === 0) return palette[0] ?? WHITE;
        if (kind === 1 && y > 0) return palette[(x + y - 1) % palette.length] ?? WHITE;
        return palette[Math.floor(random() * palette.length)] ?? WHITE;
      });
      const chunks = [1 + Math.floor(random() * height), 1 + Math.floor(random() * height)];
      assert.deepEqual(measure(rgba, width, height, chunks), [...referenceInk(rgba, width, height)], `round ${round}`);
    }
  });

  it('reads RGBA that does not start on a 4-byte boundary', () => {
    const rgba = image(9, 6, (x, y) => (y === 3 && x % 2 ? BLACK : WHITE));
    const shifted = new Uint8Array(rgba.length + 1).subarray(1);
    shifted.set(rgba);
    assert.deepEqual(measure(shifted, 9, 6), measure(rgba, 9, 6));
  });

  it('refuses bad sizes, too many rows, short data and an early finish', () => {
    assert.throws(() => createRowInkMeter(0, 10), RangeError);
    assert.throws(() => createRowInkMeter(10, 0), RangeError);
    assert.throws(() => createRowInkMeter(1.5, 10), RangeError);
    const meter = createRowInkMeter(4, 3);
    assert.throws(() => meter.addRows(new Uint8Array(4 * 4 * 4), 4), RangeError);
    assert.throws(() => meter.addRows(new Uint8Array(4 * 4), 2), RangeError);
    assert.throws(() => meter.addRows(new Uint8Array(4 * 4), 0), RangeError);
    meter.addRows(new Uint8Array(4 * 4 * 2), 2);
    assert.throws(() => meter.finish(), /1 rows are missing/);
    meter.addRows(new Uint8Array(4 * 4), 1);
    assert.equal(meter.finish().length, 3);
  });
});
