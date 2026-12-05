// @ts-check
/**
 * Writes a picture as a PNG with a palette of at most 256 colours. A picture of a user interface
 * has few colours, so the file is about a third of the size of the same picture in true colour,
 * and the difference is hard to see. No dependency: median cut, then deflate from node:zlib.
 */

import { Buffer } from 'node:buffer';
import { crc32, deflateSync } from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** @param {string} type @param {Buffer} data @returns {Buffer} */
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/**
 * Median cut: splits the colours into at most `limit` boxes, each time the box with the most
 * pixels times its widest side, at the median of that side.
 * @param {number[]} colors  Each colour as 0xRRGGBB.
 * @param {Map<number, number>} counts  Pixels of each colour.
 * @param {number} limit
 * @returns {number[][]}  The colours of each box.
 */
function medianCut(colors, counts, limit) {
  /** @param {number[]} list */
  const describe = (list) => {
    let weight = 0;
    const lo = [255, 255, 255];
    const hi = [0, 0, 0];
    for (const c of list) {
      weight += counts.get(c) ?? 0;
      for (let k = 0; k < 3; k++) {
        const v = (c >> (16 - 8 * k)) & 255;
        if (v < /** @type {number} */ (lo[k])) lo[k] = v;
        if (v > /** @type {number} */ (hi[k])) hi[k] = v;
      }
    }
    const ranges = hi.map((v, k) => v - /** @type {number} */ (lo[k]));
    const axis = ranges.indexOf(Math.max(...ranges));
    return { list, weight, axis, range: /** @type {number} */ (ranges[axis]) };
  };
  let boxes = [describe(colors)];
  while (boxes.length < limit) {
    let pick = -1;
    let best = 0;
    boxes.forEach((box, i) => {
      const score = box.list.length > 1 ? Math.sqrt(box.weight) * box.range : 0;
      if (score > best) {
        best = score;
        pick = i;
      }
    });
    if (pick < 0) break;
    const box = /** @type {ReturnType<typeof describe>} */ (boxes[pick]);
    const shift = 16 - 8 * box.axis;
    const sorted = [...box.list].sort((a, b) => ((a >> shift) & 255) - ((b >> shift) & 255));
    let seen = 0;
    let cut = 1;
    for (let i = 0; i < sorted.length - 1; i++) {
      seen += counts.get(/** @type {number} */ (sorted[i])) ?? 0;
      cut = i + 1;
      if (seen * 2 >= box.weight) break;
    }
    boxes = [...boxes.slice(0, pick), describe(sorted.slice(0, cut)), describe(sorted.slice(cut)), ...boxes.slice(pick + 1)];
  }
  return boxes.map((box) => box.list);
}

/**
 * @param {number} width
 * @param {number} height
 * @param {number} channels  3 (RGB) or 4 (RGBA; the alpha value is dropped, so use opaque pictures).
 * @param {Uint8Array} data  Row by row.
 * @returns {Buffer}  A PNG file of colour type 3.
 */
export function encodeIndexedPng(width, height, channels, data) {
  /** @type {Map<number, number>} */
  const counts = new Map();
  const pixels = new Uint32Array(width * height);
  for (let i = 0, p = 0; p < pixels.length; i += channels, p++) {
    const c = ((data[i] ?? 0) << 16) | ((data[i + 1] ?? 0) << 8) | (data[i + 2] ?? 0);
    pixels[p] = c;
    counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  const boxes = medianCut([...counts.keys()], counts, 256);
  const palette = Buffer.alloc(boxes.length * 3);
  /** @type {Map<number, number>} */
  const indexOf = new Map();
  boxes.forEach((list, index) => {
    let weight = 0;
    const sum = [0, 0, 0];
    for (const c of list) {
      const n = counts.get(c) ?? 0;
      weight += n;
      sum[0] += ((c >> 16) & 255) * n;
      sum[1] += ((c >> 8) & 255) * n;
      sum[2] += (c & 255) * n;
      indexOf.set(c, index);
    }
    for (let k = 0; k < 3; k++) palette[index * 3 + k] = Math.round(/** @type {number} */ (sum[k]) / weight);
  });
  // A colour goes to the nearest palette entry, which is not always the one of its own box.
  for (const c of counts.keys()) {
    let best = indexOf.get(c) ?? 0;
    let bestDistance = Infinity;
    for (let index = 0; index < boxes.length; index++) {
      const dr = ((c >> 16) & 255) - /** @type {number} */ (palette[index * 3]);
      const dg = ((c >> 8) & 255) - /** @type {number} */ (palette[index * 3 + 1]);
      const db = (c & 255) - /** @type {number} */ (palette[index * 3 + 2]);
      const distance = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = index;
      }
    }
    indexOf.set(c, best);
  }
  const rows = Buffer.alloc((width + 1) * height);
  for (let y = 0, p = 0; y < height; y++) {
    const start = y * (width + 1) + 1; // The byte before it is the filter type of the row: 0.
    for (let x = 0; x < width; x++, p++) rows[start + x] = indexOf.get(/** @type {number} */ (pixels[p])) ?? 0;
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // Bit depth.
  header[9] = 3; // Colour type: palette. Compression, filter and interlace stay 0.
  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', header),
    chunk('PLTE', palette),
    chunk('IDAT', deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
