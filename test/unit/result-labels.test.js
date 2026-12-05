// @ts-check
/**
 * Tests for the place of a save as the capture page says it (src/result/save-plan.js): the same
 * format as src/lib/labels.js gives, for the Save button and for the line after a save.
 * Split out of labels.test.js.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { folderPlace, saveButtonLabel, saveOutcomeView } from '../../src/result/save-plan.js';

/** The default keys of the two commands (the page reads the real ones from the browser). */
const DEFAULT_KEYS = Object.freeze({ start: 'Alt+Shift+S', insert: 'Alt+Shift+V' });

/**
 * The line after a save of everything that wrote `files` files with this label.
 * @param {string} label
 * @param {number} files
 * @param {'folder' | 'downloads'} [location]
 */
function savedText(label, files, location = 'downloads') {
  return saveOutcomeView(
    { kind: 'reply', save: { location, label, files, needsPermission: false }, place: '' },
    'all',
    DEFAULT_KEYS,
  ).text;
}

describe('labels.js', () => {
  it('the capture page says the place in the same format', () => {
    assert.equal(savedText('Downloads/Spool', 2), 'Saved 2 files in Downloads › Spool.');
    assert.equal(savedText('Screenshots', 2, 'folder'), 'Saved 2 files in Screenshots.');
    assert.equal(savedText('', 2, 'folder'), 'Saved 2 files in the chosen folder.');
    assert.equal(savedText('Downloads/Spool', 1), 'Saved 1 file in Downloads › Spool.');
  });
});

describe('a folder below the picked folder: Pictures/Screenshots', () => {
  it('the capture page says it the same way', () => {
    assert.equal(savedText('Pictures/Screenshots', 4, 'folder'), 'Saved 4 files in Pictures › Screenshots.');
  });

  it('the Save button names the chosen folder, or Downloads when none is chosen', () => {
    const target = { handle: { name: 'Pictures' }, subPath: ['Screenshots'] };
    assert.equal(folderPlace(target), 'Pictures › Screenshots');
    assert.equal(saveButtonLabel(target), 'Save to Pictures › Screenshots');
    assert.equal(saveButtonLabel({ handle: { name: 'Screenshots' }, subPath: [] }), 'Save to Screenshots');
    assert.equal(saveButtonLabel(null), 'Save to Downloads');
    // The root of a drive has no name: the button still says where.
    assert.equal(saveButtonLabel({ handle: { name: '' }, subPath: [] }), 'Save to the chosen folder');
  });
});
