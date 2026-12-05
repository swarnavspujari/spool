// @ts-check
/**
 * Tests for src/lib/labels.js (one format for the place of a save), and for the options page
 * that shows a place in this format. The toast and the result page say a place in the same
 * format: their tests are in toast-labels.test.js and result-labels.test.js, which were split
 * out of this file.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  PLACE_SEPARATOR,
  downloadsPlace,
  formatSaveLabel,
  joinPlace,
  targetPlace,
} from '../../src/lib/labels.js';
import { describeSaveFolder } from '../../src/options/form-model.js';

describe('labels.js', () => {
  it('uses one separator: a real arrow with a space on each side', () => {
    assert.equal(PLACE_SEPARATOR, ' › ');
    assert.equal(joinPlace('Pictures', 'Screenshots'), 'Pictures › Screenshots');
  });

  it('joinPlace leaves out empty parts and trims the others', () => {
    assert.equal(joinPlace(' Downloads ', '', '  ', 'Spool'), 'Downloads › Spool');
    assert.equal(joinPlace(''), '');
    assert.equal(joinPlace(), '');
  });

  it('downloadsPlace names the folder of Downloads', () => {
    assert.equal(downloadsPlace('Spool'), 'Downloads › Spool');
    assert.equal(downloadsPlace('My Shots'), 'Downloads › My Shots');
    assert.equal(downloadsPlace(''), 'Downloads');
  });

  it('formatSaveLabel: "Downloads/Spool" and a folder name show in one format', () => {
    assert.equal(formatSaveLabel('Downloads/Spool'), 'Downloads › Spool');
    assert.equal(formatSaveLabel('Screenshots'), 'Screenshots');
    assert.equal(formatSaveLabel('Pictures › Screenshots'), 'Pictures › Screenshots');
    assert.equal(formatSaveLabel('/Downloads//Spool/'), 'Downloads › Spool');
    assert.equal(formatSaveLabel('Downloads / My Shots'), 'Downloads › My Shots');
  });

  it('formatSaveLabel: no label gives no text', () => {
    assert.equal(formatSaveLabel(''), '');
    assert.equal(formatSaveLabel('/'), '');
    assert.equal(formatSaveLabel(undefined), '');
    assert.equal(formatSaveLabel(42), '');
  });
});

describe('a folder below the picked folder: Pictures/Screenshots', () => {
  it('formatSaveLabel and targetPlace give one text', () => {
    assert.equal(formatSaveLabel('Pictures/Screenshots'), 'Pictures › Screenshots');
    assert.equal(targetPlace('Pictures', ['Screenshots']), 'Pictures › Screenshots');
    assert.equal(formatSaveLabel('Work/A/B'), targetPlace('Work', ['A', 'B']));
    assert.equal(formatSaveLabel('/Screenshots'), targetPlace('', ['Screenshots']));
  });

  it('Options shows it as the title of the folder row', () => {
    const view = describeSaveFolder({
      label: targetPlace('Pictures', ['Screenshots']),
      permission: 'granted',
      folderName: 'Spool',
      subPath: ['Screenshots'],
    });
    assert.equal(view.title, 'Pictures › Screenshots');
  });
});
