// @ts-check
/**
 * Tests added by mutation testing for the formatters of
 * the result page (src/result/save-plan.js). Each pins a value or a boundary that a mutation run
 * showed to be unchecked. The tests for the option presets of the form model are in
 * options-form-presets.test.js.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { base64ToBytes } from '../../src/render/util.js';
import {
  formatBytes,
  formatDateTime,
  formatInt,
  focusOnOpen,
  initialSaveView,
  targetLabel,
} from '../../src/result/save-plan.js';

describe('formatBytes: units and rounding', () => {
  it('uses 1024-based steps', () => {
    assert.equal(formatBytes(1), '1 B');
    assert.equal(formatBytes(1023), '1023 B');
    assert.equal(formatBytes(1024), '1.0 KB');
    assert.equal(formatBytes(1536), '1.5 KB');
    assert.equal(formatBytes(1024 * 1024), '1.0 MB');
    assert.equal(formatBytes(1024 ** 3), '1.0 GB');
    assert.equal(formatBytes(5 * 1024 ** 3), '5.0 GB');
  });

  it('keeps one decimal below 100 and none from 100', () => {
    assert.equal(formatBytes(99.9 * 1024), '99.9 KB');
    assert.equal(formatBytes(100 * 1024), '100 KB');
    assert.equal(formatBytes(512.4 * 1024), '512 KB');
  });

  it('moves to the next unit when the value rounds to 1024', () => {
    // 1023.96 KB shows as 1024.0 KB when rounded to one decimal: it is 1.0 MB.
    assert.equal(formatBytes(1023.96 * 1024), '1.0 MB');
    // 1023.94 KB rounds to 1023.9 KB and stays.
    assert.equal(formatBytes(1023.94 * 1024), '1024 KB');
    assert.equal(formatBytes(1023.96 * 1024 * 1024), '1.0 GB');
  });

  it('stays at GB for very large values and gives "0 B" for nothing', () => {
    assert.equal(formatBytes(2000 * 1024 ** 3), '2000 GB');
    assert.equal(formatBytes(0), '0 B');
    assert.equal(formatBytes(-5), '0 B');
    assert.equal(formatBytes(Number.NaN), '0 B');
    assert.equal(formatBytes(0.4), '0 B');
  });

  it('rounds a size below 1 KB to whole bytes', () => {
    assert.equal(formatBytes(1.4), '1 B');
    assert.equal(formatBytes(1022.6), '1023 B');
  });
});

describe('formatInt', () => {
  it('rounds to the nearest whole number', () => {
    assert.equal(formatInt(1234.5), '1,235');
    assert.equal(formatInt(1234.4), '1,234');
  });

  it('puts a comma between every three digits, and never at the start', () => {
    assert.equal(formatInt(999), '999');
    assert.equal(formatInt(1000), '1,000');
    assert.equal(formatInt(123_456), '123,456');
    assert.equal(formatInt(1_234_567), '1,234,567');
    assert.equal(formatInt(-1234), '-1,234');
    assert.equal(formatInt(Number.NaN), '0');
  });
});

describe('formatDateTime', () => {
  it('gives an empty string for what is not a time', () => {
    assert.equal(formatDateTime(Number.NaN), '');
    assert.equal(formatDateTime(Number.POSITIVE_INFINITY), '');
    assert.equal(formatDateTime(8.64e15 + 1), '');
  });

  it('writes the English short form, with an ordinary space before AM or PM', () => {
    const text = formatDateTime(Date.UTC(2026, 10, 6, 15, 22, 0), 'UTC');
    assert.equal(text, 'Nov 6, 2026, 3:22 PM');
    assert.ok(!/[  ]/.test(text), 'no non-breaking space');
  });
});

describe('base64ToBytes of the result page: input without padding', () => {
  it('has the length floor(3/4 * characters), with no extra zero byte', () => {
    assert.deepEqual([...base64ToBytes('QQ')], [0x41]);
    assert.deepEqual([...base64ToBytes('QUI')], [0x41, 0x42]);
  });
});

describe('initialSaveView: what the Save area says when the page opens', () => {
  const NONE = { location: /** @type {const} */ ('none'), label: 'Not saved', files: 0, needsPermission: false };
  const FOLDER = { handle: { name: 'Pictures' }, subPath: ['Screenshots'] };

  it('nothing saved and auto-save off: no line, no nag (no "Turn on ..." text)', () => {
    const view = initialSaveView(NONE, { autoSave: false, saveFlag: false, target: null });
    assert.deepEqual(view, { text: '', tone: 'info', button: 'save', showFolder: false });
    // A location of 'none' wins over a file count, and a file count of 0 is "not saved".
    assert.equal(initialSaveView({ ...NONE, files: 5 }, { autoSave: false, saveFlag: false, target: null }).text, '');
    assert.equal(
      initialSaveView({ ...NONE, location: 'downloads' }, { autoSave: false, saveFlag: false, target: null }).text,
      '',
    );
  });

  it('saved: the place, and the button reads Saved; Show in folder only for Downloads', () => {
    const downloads = initialSaveView(
      { location: 'downloads', label: 'Downloads/Spool', files: 1, needsPermission: false },
      { autoSave: true, saveFlag: false, target: null },
    );
    assert.deepEqual(downloads, {
      text: 'Saved 1 file in Downloads › Spool.',
      tone: 'ok',
      button: 'saved',
      showFolder: true,
    });
    const folder = initialSaveView(
      { location: 'folder', label: 'Pictures/Screenshots', files: 4, needsPermission: false },
      { autoSave: true, saveFlag: false, target: FOLDER },
    );
    assert.equal(folder.text, 'Saved 4 files in Pictures › Screenshots.');
    assert.equal(folder.showFolder, false);
  });

  it('a partial save shows both and keeps the Save button', () => {
    const view = initialSaveView(
      {
        location: 'folder',
        label: 'Pictures/Screenshots',
        files: 2,
        needsPermission: false,
        error: 'The disk is full',
        failed: 3,
      },
      { autoSave: true, saveFlag: false, target: FOLDER },
    );
    assert.equal(view.button, 'save');
    assert.equal(view.tone, 'error');
    assert.equal(view.text, "Saved 2 files in Pictures › Screenshots. The disk is full. 3 of 5 files didn't save.");
  });

  it('auto-save on and the folder needs permission or is missing: a warning line', () => {
    const permission = initialSaveView(
      { ...NONE, needsPermission: true, folderLabel: 'Pictures/Screenshots' },
      { autoSave: true, saveFlag: false, target: FOLDER },
    );
    assert.equal(permission.text, 'Not saved: Pictures › Screenshots needs your permission.');
    assert.equal(permission.tone, 'warn');
    assert.equal(permission.button, 'save');
    const missing = initialSaveView(
      { ...NONE, folderMissing: true, folderLabel: 'Pictures/Screenshots' },
      { autoSave: true, saveFlag: false, target: FOLDER },
    );
    assert.equal(missing.text, 'Not saved: Pictures › Screenshots is missing. Choose a folder in Settings.');
    assert.equal(missing.button, 'settings', 'asking for access to a folder that is gone cannot help');
    // Auto-save off: the same state says nothing (the user did not ask for a save).
    assert.equal(
      initialSaveView({ ...NONE, needsPermission: true }, { autoSave: false, saveFlag: false, target: FOLDER }).text,
      '',
    );
  });

  it('opened to save (&save): one click, with the folder', () => {
    assert.equal(
      initialSaveView({ ...NONE, needsPermission: true }, { autoSave: false, saveFlag: true, target: FOLDER }).text,
      'One click: Chrome needs it to save to Pictures › Screenshots.',
    );
    assert.equal(
      initialSaveView(NONE, { autoSave: false, saveFlag: true, target: null }).text,
      'One click saves this capture to Downloads.',
    );
    // A missing folder says so, not "one click", and the button leads to Settings (the toast's
    // Save opened this page: a permission request for a folder that is gone cannot succeed).
    const missing = initialSaveView(
      { ...NONE, folderMissing: true, folderLabel: 'Pictures/Screenshots' },
      { autoSave: false, saveFlag: true, target: FOLDER },
    );
    assert.deepEqual(missing, {
      text: 'Not saved: Pictures › Screenshots is missing. Choose a folder in Settings.',
      tone: 'warn',
      button: 'settings',
      showFolder: false,
    });
    assert.equal(focusOnOpen({ saveFlag: true, window: false, button: missing.button }), 'settings');
  });

  it('a folder chosen since that save: the old folder state is old news, Save works again', () => {
    const WORK = { handle: { name: 'Work' }, subPath: ['Screenshots'] };
    const missing = { ...NONE, folderMissing: true, folderLabel: 'Pictures/Screenshots' };
    assert.deepEqual(initialSaveView(missing, { autoSave: false, saveFlag: true, target: WORK }), {
      text: 'One click: Chrome needs it to save to Work › Screenshots.',
      tone: 'warn',
      button: 'save',
      showFolder: false,
    });
    // Downloads now (the folder was cleared): one click saves there.
    assert.equal(
      initialSaveView(missing, { autoSave: true, saveFlag: true, target: null }).text,
      'One click saves this capture to Downloads.',
    );
    const permission = { ...NONE, needsPermission: true, folderLabel: 'Pictures/Screenshots' };
    assert.equal(initialSaveView(permission, { autoSave: true, saveFlag: false, target: WORK }).text, '');
    assert.equal(targetLabel(WORK), 'Work/Screenshots');
    assert.equal(targetLabel(null), '');
  });
});
