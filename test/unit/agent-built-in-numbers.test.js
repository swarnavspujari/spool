// @ts-check
/**
 * Tests for the numbers that src/page/agent.js has built in, because a page script cannot import
 * src/shared/constants.js: the clipboard limit must be the same as in constants.js.
 * Split out of clipboard-limit.test.js.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { MAX_CLIPBOARD_BITMAP_BYTES } from '../../src/shared/constants.js';

describe('the numbers that a page script has built in', () => {
  /** @param {string} file @param {RegExp} pattern @returns {string} */
  const read = (file, pattern) => {
    const text = readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
    const found = pattern.exec(text);
    assert.ok(found, `${file} has ${pattern}`);
    return /** @type {string} */ (found[1]);
  };

  it('agent.js uses the same clipboard limit as constants.js', () => {
    const pattern = /DEFAULT_MAX_CLIPBOARD_(?:BITMAP_)?BYTES = ([\d* ]+);/;
    const file = 'src/page/agent.js';
    const value = read(file, pattern)
      .split('*')
      .reduce((product, part) => product * Number(part.trim()), 1);
    assert.equal(value, MAX_CLIPBOARD_BITMAP_BYTES, file);
  });
});
