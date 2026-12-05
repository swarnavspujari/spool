// @ts-check
/**
 * Tests added by mutation testing for the form model of the options page
 * (src/options/form-model.js): the option presets of the number fields and `formatValue`. Each
 * pins a value or a boundary that a mutation run showed to be unchecked.
 * Split out of result-plan-edge-cases.test.js.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { FIELDS, formatValue } from '../../src/options/form-model.js';

describe('form model: the preset lists of the number fields', () => {
  /** @param {string} key */
  function presetsOf(key) {
    const field = FIELDS.find((f) => f.key === key);
    assert.ok(field && field.type === 'number', `field ${key}`);
    return [...field.presets];
  }

  it('wait after each scroll offers 150, 350, 600, 1000 and 2000 ms', () => {
    assert.deepEqual(presetsOf('settleMs'), [150, 350, 600, 1000, 2000]);
  });

  it('maximum length offers 20,000, 40,000 and 100,000 px', () => {
    assert.deepEqual(presetsOf('maxHeightCss'), [20_000, 40_000, 100_000]);
  });

  it('overlap offers 32, 64, 80, 96, 128 and 160 px', () => {
    assert.deepEqual(presetsOf('overlapCss'), [32, 64, 80, 96, 128, 160]);
  });
});

describe('form model: formatValue', () => {
  it('shows a time from one second in seconds with one decimal, rounded to the nearest 0.1 s', () => {
    assert.equal(formatValue(999, 'ms'), '999 ms');
    assert.equal(formatValue(1000, 'ms'), '1 s');
    assert.equal(formatValue(1040, 'ms'), '1 s');
    assert.equal(formatValue(1050, 'ms'), '1.1 s');
    assert.equal(formatValue(1949, 'ms'), '1.9 s');
    assert.equal(formatValue(1950, 'ms'), '2 s');
    assert.equal(formatValue(2000, 'ms'), '2 s');
    assert.equal(formatValue(20_000, 'px'), '20,000 px');
  });
});
