// @ts-check
/**
 * Tests for the place of a save as the result page says it (`saveInfoLine` in
 * src/result/save-plan.js): the same format as src/lib/labels.js gives.
 * Split out of labels.test.js.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { saveInfoLine } from '../../src/result/save-plan.js';

describe('labels.js', () => {
  it('the result page says the place in the same format', () => {
    /** @param {string} label */
    const line = (label) =>
      saveInfoLine({ location: 'downloads', label, files: 2, needsPermission: false }).text;
    assert.equal(line('Downloads/Spool'), 'Saved 2 files in Downloads › Spool.');
    assert.equal(line('Screenshots'), 'Saved 2 files in Screenshots.');
    assert.equal(line(''), 'Saved 2 files in the chosen folder.');
  });
});

describe('a folder below the picked folder: Pictures/Screenshots', () => {
  it('the result page says it the same way', () => {
    const line = saveInfoLine({
      location: 'folder',
      label: 'Pictures/Screenshots',
      files: 4,
      needsPermission: false,
    });
    assert.equal(line.text, 'Saved 4 files in Pictures › Screenshots.');
  });
});
