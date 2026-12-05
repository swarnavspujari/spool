// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { TILE_TIERS } from '../../src/shared/constants.js';
import { DEFAULT_SETTINGS, SETTINGS_LIMITS, normalizeSettings } from '../../src/shared/settings.js';
import {
  FIELDS,
  FOLDER_NAME_MAX_LENGTH,
  GROUPS,
  classifyFolder,
  describeAdjustments,
  describeAllowResult,
  describeFolderChosen,
  describeSaveFolder,
  changedSettings,
  fieldHint,
  findAdjustments,
  followStored,
  formToSettings,
  formatValue,
  keepOneSaveChoice,
  numberOptions,
  optionText,
  parseNumberInput,
  settingsToForm,
  shortcutParts,
} from '../../src/options/form-model.js';

/** @typedef {import('../../src/shared/types.js').Settings} Settings */

const SETTING_KEYS = Object.keys(DEFAULT_SETTINGS);

/**
 * Deterministic random numbers, so a failure is easy to repeat.
 * @param {number} seed
 */
function makeRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

/** @param {string} text */
function sentences(text) {
  return text.split(/(?<=[.!?])\s+/).filter((s) => s.trim() !== '');
}

/** @param {string} text */
function wordCount(text) {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

// ---------------------------------------------------------------------------------------------
// Field metadata
// ---------------------------------------------------------------------------------------------

test('fields: one field for each setting, in the order of the form', () => {
  assert.deepEqual(
    FIELDS.map((f) => f.key),
    [
      'overlapCss',
      'settleMs',
      'maxHeightCss',
      'hideOverlays',
      'autoStart',
      'tileTier',
      'tileDetail',
      'copyOnDone',
      'pasteAdvance',
      'copyOnFocus',
      'autoSave',
      'saveTiles',
      'saveFull',
      'folderName',
    ],
  );
  assert.deepEqual([...FIELDS.map((f) => f.key)].sort(), [...SETTING_KEYS].sort());
});

test('the form has a control for every setting', () => {
  // A setting without a control could not be changed or shown in Settings.
  assert.deepEqual([...FIELDS.map((f) => f.key)].sort(), [...SETTING_KEYS].sort());
  const source = readFileSync(new URL('../../src/options/options.js', import.meta.url), 'utf8');
  /** @type {Record<string, string>} */
  const builders = {
    number: 'createNumberRow',
    boolean: 'createSwitchRow',
    choice: 'createCardsRow',
    text: 'createFolderNameRow',
  };
  for (const type of new Set(FIELDS.map((f) => f.type))) {
    assert.match(source, new RegExp(`case '${type}':\\s+return ${builders[type]}\\(field\\)`), type);
  }
  // A stored value that the user changed elsewhere survives a save through the form.
  const stored = { ...DEFAULT_SETTINGS, copyOnFocus: false, pasteAdvance: false, autoSave: true };
  const record = settingsToForm(stored);
  for (const key of SETTING_KEYS) assert.ok(Object.hasOwn(record, key), `settingsToForm has ${key}`);
  assert.deepEqual(formToSettings(record), stored);
});

test('a save writes only what changed in the form, so a change made elsewhere stays', () => {
  const loaded = settingsToForm(DEFAULT_SETTINGS);
  // Nothing edited: nothing to write.
  assert.deepEqual(changedSettings(loaded, loaded), {});
  // The user turns on "Save every capture". The capture page turned copyOnFocus off meanwhile:
  // the save must not carry the stale `copyOnFocus: true` of the form.
  const entered = { ...loaded, autoSave: true, overlapCss: '96' };
  assert.deepEqual(changedSettings(loaded, entered), { autoSave: true, overlapCss: 96 });
  // A value that the form cleans up is compared as a setting: an empty folder name is the default.
  assert.deepEqual(changedSettings(loaded, { ...loaded, folderName: '' }), {});
  // The source of the page saves the changes, not the whole form.
  const source = readFileSync(new URL('../../src/options/options.js', import.meta.url), 'utf8');
  assert.match(source, /saveSettings\(changedSettings\(/);
  assert.doesNotMatch(source, /saveSettings\(formToSettings\(/);
});

test('the form follows a change made elsewhere, and keeps what the user edited', () => {
  const loaded = settingsToForm(DEFAULT_SETTINGS);
  const stored = { ...DEFAULT_SETTINGS, copyOnFocus: false, settleMs: 600 };
  // Not edited: the form shows the stored values, and there is nothing unsaved.
  const calm = followStored(loaded, loaded, stored);
  assert.deepEqual(calm.form, settingsToForm(stored));
  assert.deepEqual(calm.baseline, calm.form);
  assert.deepEqual(Object.keys(calm.form), FIELDS.map((f) => f.key), 'in form order');
  // Edited here and not saved: the edit stays, the rest follows.
  const editing = { ...loaded, settleMs: '1000', autoSave: true };
  const kept = followStored(editing, loaded, stored);
  assert.equal(kept.form['settleMs'], '1000');
  assert.equal(kept.form['autoSave'], true);
  assert.equal(kept.form['copyOnFocus'], false);
  // ...and a save then writes the edits only.
  assert.deepEqual(changedSettings(kept.baseline, kept.form), { settleMs: 1000, autoSave: true });
  // The page listens to the storage.
  const source = readFileSync(new URL('../../src/options/options.js', import.meta.url), 'utf8');
  assert.match(source, /chrome\.storage\.onChanged\.addListener\(onStorageChanged\)/);
});

test('Settings names the switches and the window button as the cards and the capture page do', () => {
  const read = (/** @type {string} */ path) => readFileSync(new URL(path, import.meta.url), 'utf8');
  const label = (/** @type {string} */ key) => FIELDS.find((f) => f.key === key)?.label;
  const shelf = read('../../src/page/shelf.js');
  const toast = read('../../src/page/toast.js');
  const page = read('../../src/result/result.html');
  // The switch of the card, and the switch of the capture page.
  assert.equal(label('pasteAdvance'), 'Load the next one after each paste');
  assert.ok(shelf.includes(`'${label('pasteAdvance')}'`), 'the card has the same words');
  assert.equal(label('copyOnFocus'), 'Copy the next one when I come back');
  assert.ok(page.includes(`>${label('copyOnFocus')}<`), 'the capture page has the same words');
  // The button that opens the small window has one name on the toast, the card and the page.
  for (const source of [shelf, toast]) assert.ok(source.includes("'btn', 'Desktop app'"));
  const button = /<button[^>]*id="small-window"[^>]*>\s*([^<]*?)\s*<\/button>/.exec(page);
  assert.equal(button?.[1], 'Desktop app');
  assert.doesNotMatch(page, /Small window/);
});

test('fields: every field has a known group, a label and help text', () => {
  /** @type {string[]} */
  const groupIds = GROUPS.map((g) => g.id);
  assert.equal(new Set(groupIds).size, groupIds.length);
  for (const field of FIELDS) {
    assert.ok(groupIds.includes(field.group), `${field.key}: unknown group ${field.group}`);
    assert.ok(field.label.length > 0, `${field.key}: no label`);
    assert.ok(field.help.length > 0, `${field.key}: no help`);
    assert.match(field.key, /^[A-Za-z]+$/, 'key is safe for use in an element id');
  }
  for (const group of GROUPS) {
    assert.ok(
      FIELDS.some((f) => f.group === group.id),
      `group ${group.id} is empty`,
    );
  }
});

test('fields: number fields use the limits and defaults of the settings module', () => {
  for (const field of FIELDS) {
    if (field.type !== 'number') continue;
    const limits = SETTINGS_LIMITS[/** @type {keyof typeof SETTINGS_LIMITS} */ (field.key)];
    assert.deepEqual([field.min, field.max], [...limits], field.key);
    assert.equal(field.defaultValue, DEFAULT_SETTINGS[field.key], field.key);
    assert.ok(field.min < field.max && field.step >= 1);
    assert.ok(field.unit.length > 0);
  }
  assert.equal(FIELDS.filter((f) => f.type === 'number').length, 3);
});

test('fields: tile size options match the tiers in the constants', () => {
  const tier = FIELDS.find((f) => f.key === 'tileTier');
  assert.ok(tier && tier.type === 'choice');
  assert.deepEqual(
    tier.options.map((o) => o.value),
    Object.keys(TILE_TIERS),
  );
  assert.deepEqual(
    tier.options.map(optionText),
    ['High resolution (current models)', 'Standard (older models)'],
  );
  assert.equal(tier.defaultValue, DEFAULT_SETTINGS.tileTier);
  // Each card names the long edge of its tier, from the constants.
  for (const option of tier.options) {
    const limit = TILE_TIERS[/** @type {keyof typeof TILE_TIERS} */ (option.value)];
    assert.ok(option.detail?.includes(limit.maxLongEdgePx.toLocaleString('en-US')), option.value);
  }
  assert.match(tier.options[0]?.detail ?? '', /fewer screenshots/);
  assert.match(tier.options[1]?.detail ?? '', /more screenshots/);
});

test('fields: number presets are in the limits, in order, and include the default', () => {
  for (const field of FIELDS) {
    if (field.type !== 'number') continue;
    const presets = [...field.presets];
    assert.ok(presets.length >= 3, field.key);
    assert.deepEqual(presets, [...presets].sort((a, b) => a - b), `${field.key}: ascending`);
    assert.equal(new Set(presets).size, presets.length, `${field.key}: no repeats`);
    assert.ok(presets.includes(field.defaultValue), `${field.key}: has the default`);
    for (const n of presets) {
      assert.ok(n >= field.min && n <= field.max, `${field.key}: ${n} is in the limits`);
      assert.equal(formToSettings({ [field.key]: String(n) })[field.key], n, `${field.key} ${n}`);
    }
  }
});

test('fields: the groups are Capture, Screenshots and Saving', () => {
  assert.deepEqual(
    GROUPS.map((g) => g.title),
    ['Capture', 'Screenshots', 'Saving'],
  );
  const groupOf = Object.fromEntries(FIELDS.map((f) => [f.key, f.group]));
  assert.deepEqual(groupOf, {
    overlapCss: 'capture',
    settleMs: 'capture',
    maxHeightCss: 'capture',
    hideOverlays: 'capture',
    autoStart: 'capture',
    tileTier: 'screenshots',
    tileDetail: 'screenshots',
    copyOnDone: 'screenshots',
    pasteAdvance: 'screenshots',
    copyOnFocus: 'screenshots',
    autoSave: 'saving',
    saveTiles: 'saving',
    saveFull: 'saving',
    folderName: 'saving',
  });
});

test('fields: the words that the owner chose', () => {
  const byKey = /** @type {Record<string, import('../../src/options/form-model.js').FieldMeta>} */ (
    Object.fromEntries(FIELDS.map((f) => [f.key, f]))
  );
  assert.equal(byKey.copyOnDone?.label, 'Copy screenshot 1 when you finish');
  assert.equal(
    byKey.copyOnDone?.help,
    'It is ready to paste at once. Turn this off to copy only when you click a number.',
  );
  assert.equal(byKey.autoSave?.label, 'Save every capture');
  assert.equal(byKey.autoSave?.help, 'Off: nothing is written to disk until you press Save.');
  assert.equal(byKey.saveTiles?.label, 'A save includes the AI screenshots');
  assert.equal(byKey.saveFull?.label, 'A save includes the full image');
  assert.equal(byKey.hideOverlays?.label, 'Hide bars and buttons that float over the page');
  assert.equal(
    byKey.hideOverlays?.help,
    'Keeps headers, composers and floating buttons from repeating down the image.',
  );
  assert.equal(byKey.maxHeightCss?.help, 'Auto stops here. Counted in page pixels.');
  for (const field of FIELDS) {
    assert.doesNotMatch(`${field.label} ${field.help}`, /\b(tile|tray|shelf|insert)s?\b/i, field.key);
  }
});

test('formatValue: a unit after the number, and seconds from 1 s', () => {
  assert.equal(formatValue(80, 'px'), '80 px');
  assert.equal(formatValue(20_000, 'px'), '20,000 px');
  assert.equal(formatValue(0, 'ms'), '0 ms');
  assert.equal(formatValue(350, 'ms'), '350 ms');
  assert.equal(formatValue(999, 'ms'), '999 ms');
  assert.equal(formatValue(1000, 'ms'), '1 s');
  assert.equal(formatValue(1500, 'ms'), '1.5 s');
  assert.equal(formatValue(2000, 'ms'), '2 s');
});

test('numberOptions: the presets, and a value that is not a preset stays in its place', () => {
  const overlap = FIELDS.find((f) => f.key === 'overlapCss');
  assert.ok(overlap && overlap.type === 'number');
  const values = (/** @type {unknown} */ current) =>
    numberOptions(overlap, current).map((o) => o.value);
  assert.deepEqual(values(80), ['32', '64', '80', '96', '128', '160']);
  assert.deepEqual(values('64'), ['32', '64', '80', '96', '128', '160']);
  assert.deepEqual(values(100), ['32', '64', '80', '96', '100', '128', '160']);
  assert.deepEqual(values('400'), ['32', '64', '80', '96', '128', '160', '400']);
  assert.deepEqual(values('16'), ['16', '32', '64', '80', '96', '128', '160']);
  // Nothing usable: only the presets.
  assert.deepEqual(values(''), ['32', '64', '80', '96', '128', '160']);
  assert.deepEqual(values(undefined), ['32', '64', '80', '96', '128', '160']);
  assert.deepEqual(numberOptions(overlap, 100).find((o) => o.value === '100'), {
    value: '100',
    label: '100 px',
  });
});

test('numberOptions: every default is one of the entries of its list', () => {
  for (const field of FIELDS) {
    if (field.type !== 'number') continue;
    const entry = numberOptions(field, settingsToForm(DEFAULT_SETTINGS)[field.key]).find(
      (o) => o.value === String(field.defaultValue),
    );
    assert.ok(entry, field.key);
  }
});

test('optionText: the aside goes in brackets', () => {
  assert.equal(optionText({ value: 'a', label: 'One' }), 'One');
  assert.equal(optionText({ value: 'a', label: 'One', aside: 'two' }), 'One (two)');
});

test('fields: the folder name limit matches the limit of normalizeSettings', () => {
  const field = FIELDS.find((f) => f.key === 'folderName');
  assert.ok(field && field.type === 'text');
  assert.equal(field.maxLength, FOLDER_NAME_MAX_LENGTH);
  const saved = formToSettings({ folderName: 'a'.repeat(FOLDER_NAME_MAX_LENGTH * 3) });
  assert.equal(saved.folderName.length, FOLDER_NAME_MAX_LENGTH);
});

test('fields: text follows the style rules (labels 10 words, sentences 25 words)', () => {
  const texts = [
    ...FIELDS.map((f) => f.help),
    ...FIELDS.map((f) => fieldHint(f)),
    ...FIELDS.flatMap((f) => (f.type === 'choice' ? f.options.map((o) => o.detail ?? '') : [])),
  ];
  for (const text of texts) {
    for (const sentence of sentences(text)) {
      assert.ok(wordCount(sentence) <= 25, `Sentence is too long: ${sentence}`);
    }
    assert.doesNotMatch(text, /[<>&]/, 'no markup characters');
  }
  for (const field of FIELDS) {
    assert.ok(wordCount(field.label) <= 10, `Label is too long: ${field.label}`);
    // One short line under the label.
    assert.ok(wordCount(field.help) <= 30, `Help is too long: ${field.help}`);
  }
  for (const group of GROUPS) {
    assert.ok(wordCount(group.title) <= 3, `Group title is too long: ${group.title}`);
  }
});

test('fieldHint: states limits, default and unit', () => {
  const byKey = Object.fromEntries(FIELDS.map((f) => [f.key, f]));
  assert.equal(fieldHint(byKey.overlapCss), 'Allowed: 16 to 400 px. Default: 160 px.');
  assert.equal(fieldHint(byKey.settleMs), 'Allowed: 0 to 3,000 ms. Default: 350 ms.');
  assert.equal(fieldHint(byKey.maxHeightCss), 'Allowed: 1,000 to 100,000 px. Default: 100,000 px.');
  assert.equal(fieldHint(byKey.autoSave), 'Default: off.');
  assert.equal(fieldHint(byKey.tileDetail), 'Default: Compact (fewer screenshots).');
  assert.equal(fieldHint(byKey.hideOverlays), 'Default: on.');
  assert.equal(fieldHint(byKey.tileTier), 'Default: High resolution (current models).');
  assert.equal(fieldHint(byKey.folderName), 'Default: Spool. Maximum: 40 characters.');
});

// ---------------------------------------------------------------------------------------------
// settingsToForm
// ---------------------------------------------------------------------------------------------

test('settingsToForm: defaults become strings and booleans', () => {
  assert.deepEqual(settingsToForm(DEFAULT_SETTINGS), {
    overlapCss: '160',
    settleMs: '350',
    maxHeightCss: '100000',
    hideOverlays: true,
    autoStart: true,
    tileTier: 'high',
    tileDetail: 'compact',
    copyOnDone: true,
    pasteAdvance: true,
    copyOnFocus: true,
    autoSave: false,
    saveTiles: true,
    saveFull: true,
    folderName: 'Spool',
  });
});

test('settingsToForm: bad input gives the form values of the defaults', () => {
  const expected = settingsToForm(DEFAULT_SETTINGS);
  for (const bad of [undefined, null, 5, 'x', [], {}, { overlapCss: 'abc', tileTier: 'huge' }]) {
    assert.deepEqual(settingsToForm(bad), expected);
  }
});

test('settingsToForm: shows the effective value of an out-of-range setting', () => {
  const form = settingsToForm({ overlapCss: 5, settleMs: 99_999, folderName: 'a/b' });
  assert.equal(form.overlapCss, '16');
  assert.equal(form.settleMs, '3000');
  assert.equal(form.folderName, 'a b');
});

// ---------------------------------------------------------------------------------------------
// formToSettings
// ---------------------------------------------------------------------------------------------

test('formToSettings: an empty record gives the defaults', () => {
  assert.deepEqual(formToSettings({}), { ...DEFAULT_SETTINGS });
});

test('formToSettings: reads every field', () => {
  assert.deepEqual(
    formToSettings({
      overlapCss: '120',
      settleMs: '800',
      maxHeightCss: '25000',
      hideOverlays: false,
      autoStart: false,
      tileTier: 'standard',
      tileDetail: 'full',
      copyOnDone: false,
      pasteAdvance: false,
      copyOnFocus: false,
      autoSave: true,
      saveTiles: false,
      saveFull: true,
      folderName: 'Shots',
    }),
    {
      overlapCss: 120,
      settleMs: 800,
      maxHeightCss: 25_000,
      hideOverlays: false,
      autoStart: false,
      tileTier: 'standard',
      tileDetail: 'full',
      copyOnDone: false,
      pasteAdvance: false,
      copyOnFocus: false,
      autoSave: true,
      saveTiles: false,
      saveFull: true,
      folderName: 'Shots',
    },
  );
});

test('formToSettings: round trip keeps valid settings, including both limits', () => {
  const random = makeRandom(20261106);
  /** @type {Settings[]} */
  const samples = [
    { ...DEFAULT_SETTINGS },
    {
      ...DEFAULT_SETTINGS,
      overlapCss: SETTINGS_LIMITS.overlapCss[0],
      settleMs: SETTINGS_LIMITS.settleMs[0],
      maxHeightCss: SETTINGS_LIMITS.maxHeightCss[0],
    },
    {
      ...DEFAULT_SETTINGS,
      overlapCss: SETTINGS_LIMITS.overlapCss[1],
      settleMs: SETTINGS_LIMITS.settleMs[1],
      maxHeightCss: SETTINGS_LIMITS.maxHeightCss[1],
    },
  ];
  /** @param {readonly number[]} limits */
  const span = (limits) => Math.round(limits[0] + random() * (limits[1] - limits[0]));
  for (let i = 0; i < 200; i += 1) {
    samples.push({
      overlapCss: span(SETTINGS_LIMITS.overlapCss),
      settleMs: span(SETTINGS_LIMITS.settleMs),
      maxHeightCss: span(SETTINGS_LIMITS.maxHeightCss),
      hideOverlays: random() < 0.5,
      autoStart: random() < 0.5,
      tileTier: random() < 0.5 ? 'high' : 'standard',
      tileDetail: random() < 0.5 ? 'compact' : 'full',
      copyOnDone: random() < 0.5,
      pasteAdvance: random() < 0.5,
      copyOnFocus: random() < 0.5,
      autoSave: random() < 0.5,
      // Never both off: the settings turn the AI screenshots on then.
      saveTiles: i % 3 !== 0,
      saveFull: i % 3 !== 1,
      folderName: ['Spool', 'My shots', 'Work 2026', 'a.b'][Math.floor(random() * 4)] ?? 'x',
    });
  }
  for (const s of samples) {
    assert.deepEqual(formToSettings(settingsToForm(s)), s);
  }
});

test('formToSettings: number text is read as a plain decimal', () => {
  const cases = /** @type {Array<[string, number]>} */ ([
    ['80', 80],
    ['  120  ', 120],
    ['0120', 120],
    ['+150', 150],
    ['80.4', 80],
    ['80.5', 81],
    ['199.999', 200],
  ]);
  for (const [text, expected] of cases) {
    assert.equal(formToSettings({ overlapCss: text }).overlapCss, expected, text);
  }
});

test('formToSettings: a number outside the limits moves to the nearest limit', () => {
  assert.equal(formToSettings({ overlapCss: '5' }).overlapCss, 16);
  assert.equal(formToSettings({ overlapCss: '-30' }).overlapCss, 16);
  assert.equal(formToSettings({ overlapCss: '9999' }).overlapCss, 400);
  assert.equal(formToSettings({ settleMs: '-1' }).settleMs, 0);
  assert.equal(formToSettings({ settleMs: '3001' }).settleMs, 3000);
  assert.equal(formToSettings({ maxHeightCss: '0' }).maxHeightCss, 1000);
  assert.equal(formToSettings({ maxHeightCss: '250000' }).maxHeightCss, 100_000);
  assert.equal(formToSettings({ maxHeightCss: '1' + '0'.repeat(30) }).maxHeightCss, 100_000);
});

test('formToSettings: a number that is empty or not a plain decimal gives the default', () => {
  const bad = ['', ' ', 'abc', '12px', '1e3', '0x10', '1,000', '1 000', 'NaN', 'Infinity', '--5'];
  for (const text of bad) {
    const { overlapCss, settleMs } = formToSettings({ overlapCss: text, settleMs: text });
    assert.equal(overlapCss, DEFAULT_SETTINGS.overlapCss, text);
    assert.equal(settleMs, DEFAULT_SETTINGS.settleMs, text);
  }
  assert.equal(formToSettings({ maxHeightCss: '9'.repeat(400) }).maxHeightCss, 100_000);
});

test('formToSettings: checkboxes accept booleans and the strings true, false, on, off', () => {
  assert.equal(formToSettings({ hideOverlays: false }).hideOverlays, false);
  assert.equal(formToSettings({ hideOverlays: true }).hideOverlays, true);
  assert.equal(formToSettings({ saveTiles: 'off' }).saveTiles, false);
  assert.equal(formToSettings({ saveFull: 'FALSE' }).saveFull, false);
  assert.equal(formToSettings({ saveTiles: 'on' }).saveTiles, true);
  // A value that is not a boolean gives the default (true).
  assert.equal(formToSettings({ saveTiles: 'maybe' }).saveTiles, true);
  assert.equal(formToSettings({ saveTiles: '' }).saveTiles, true);
});

test('formToSettings: tile size accepts only known tiers', () => {
  assert.equal(formToSettings({ tileTier: 'standard' }).tileTier, 'standard');
  assert.equal(formToSettings({ tileTier: ' standard ' }).tileTier, 'standard');
  assert.equal(formToSettings({ tileTier: 'huge' }).tileTier, 'high');
  assert.equal(formToSettings({ tileTier: '' }).tileTier, 'high');
  assert.equal(formToSettings({ tileTier: 'toString' }).tileTier, 'high');
  assert.equal(formToSettings({ tileTier: '__proto__' }).tileTier, 'high');
});

test('formToSettings: folder name is made safe', () => {
  assert.equal(formToSettings({ folderName: ' My Shots ' }).folderName, 'My Shots');
  assert.equal(formToSettings({ folderName: 'a/b\\c:d' }).folderName, 'a b c d');
  assert.equal(formToSettings({ folderName: '..\\..\\Windows' }).folderName, 'Windows');
  assert.equal(formToSettings({ folderName: '' }).folderName, 'Spool');
  assert.equal(formToSettings({ folderName: '   ' }).folderName, 'Spool');
  assert.equal(formToSettings({ folderName: 'CON' }).folderName, 'Spool');
  assert.equal(formToSettings({ folderName: '...' }).folderName, 'Spool');
  assert.equal(formToSettings({ folderName: true }).folderName, 'Spool');
});

test('formToSettings: a record that is not an object gives the defaults', () => {
  for (const bad of [null, undefined, 'x', 5, true, []]) {
    assert.deepEqual(formToSettings(/** @type {any} */ (bad)), { ...DEFAULT_SETTINGS });
  }
});

test('formToSettings: unknown keys are ignored and nothing leaks into Object.prototype', () => {
  const record = JSON.parse(
    '{"__proto__":{"polluted":true},"constructor":"x","extra":1,"overlapCss":"100"}',
  );
  const result = formToSettings(record);
  assert.deepEqual(Object.keys(result).sort(), [...SETTING_KEYS].sort());
  assert.equal(result.overlapCss, 100);
  assert.equal(/** @type {any} */ ({}).polluted, undefined);
});

test('formToSettings: the result is always valid settings', () => {
  const random = makeRandom(7);
  const junk = ['', '0', '-1', '17', '3000', '3001', '1e9', 'x', ' 5 ', '40000.7', 'true', 'on'];
  for (let i = 0; i < 300; i += 1) {
    const pick = () => junk[Math.floor(random() * junk.length)] ?? '';
    const result = formToSettings({
      overlapCss: pick(),
      settleMs: pick(),
      maxHeightCss: pick(),
      hideOverlays: pick(),
      saveTiles: pick(),
      saveFull: pick(),
      tileTier: pick(),
      folderName: pick(),
    });
    assert.deepEqual(normalizeSettings(result), result);
  }
});

test('parseNumberInput: accepts numbers and plain decimal text only', () => {
  assert.equal(parseNumberInput(12), 12);
  assert.equal(parseNumberInput(Number.NaN), undefined);
  assert.equal(parseNumberInput(Number.POSITIVE_INFINITY), undefined);
  assert.equal(parseNumberInput('12'), 12);
  assert.equal(parseNumberInput('-0.5'), -0.5);
  assert.equal(parseNumberInput(''), undefined);
  assert.equal(parseNumberInput('.5'), undefined);
  assert.equal(parseNumberInput('5.'), undefined);
  assert.equal(parseNumberInput(null), undefined);
  assert.equal(parseNumberInput({}), undefined);
});

// ---------------------------------------------------------------------------------------------
// Status line text
// ---------------------------------------------------------------------------------------------

test('findAdjustments: nothing to report when the saved values equal the entered values', () => {
  const entered = settingsToForm(DEFAULT_SETTINGS);
  assert.deepEqual(findAdjustments(entered, formToSettings(entered)), []);
});

test('findAdjustments: formatting differences are not adjustments', () => {
  const entered = { overlapCss: ' +080.0 ', hideOverlays: 'on', folderName: ' Spool ' };
  assert.deepEqual(findAdjustments(entered, formToSettings(entered)), []);
});

test('findAdjustments: reports clamped, empty, invalid and cleaned values', () => {
  const entered = {
    overlapCss: '5',
    settleMs: '',
    maxHeightCss: '1e3',
    hideOverlays: true,
    tileTier: 'standard',
    saveTiles: true,
    saveFull: true,
    folderName: 'a/b',
  };
  const result = findAdjustments(entered, formToSettings(entered));
  assert.deepEqual(result, [
    { key: 'overlapCss', label: 'Overlap between steps', entered: '5', saved: '16' },
    { key: 'settleMs', label: 'Wait after each scroll', entered: '', saved: '350' },
    { key: 'maxHeightCss', label: 'Maximum length', entered: '1e3', saved: '100000' },
    { key: 'folderName', label: 'Downloads folder name', entered: 'a/b', saved: 'a b' },
  ]);
});

test('describeAdjustments: plain text, singular and plural', () => {
  assert.equal(describeAdjustments([]), '');
  assert.equal(
    describeAdjustments([
      { key: 'overlapCss', label: 'Overlap between steps', entered: '5', saved: '16' },
    ]),
    'Spool changed 1 value to fit the limits. Overlap between steps: 5 became 16.',
  );
  assert.equal(
    describeAdjustments([
      { key: 'overlapCss', label: 'Overlap between steps', entered: '5', saved: '16' },
      { key: 'settleMs', label: 'Wait after each scroll', entered: '', saved: '350' },
    ]),
    'Spool changed 1 value to fit the limits. Overlap between steps: 5 became 16. ' +
      'The wait after each scroll was empty, so Spool used 350 ms.',
  );
});

test('a save always includes something: unticking the last box ticks the other', () => {
  const both = { saveTiles: true, saveFull: true };
  // One box off while the other is on: nothing to do. The same record comes back.
  const tilesOff = { saveTiles: false, saveFull: true };
  assert.equal(keepOneSaveChoice(tilesOff, 'saveTiles'), tilesOff);
  const fullOff = { saveTiles: true, saveFull: false };
  assert.equal(keepOneSaveChoice(fullOff, 'saveFull'), fullOff);
  assert.equal(keepOneSaveChoice(both, 'saveTiles'), both);
  // The user unticked the last one that was on: the other one is ticked.
  assert.deepEqual(keepOneSaveChoice({ saveTiles: false, saveFull: false }, 'saveFull'), {
    saveTiles: true,
    saveFull: false,
  });
  assert.deepEqual(keepOneSaveChoice({ saveTiles: false, saveFull: false }, 'saveTiles'), {
    saveTiles: false,
    saveFull: true,
  });
  // The other values of the form are kept, and the input is not changed.
  const input = { saveTiles: false, saveFull: false, autoSave: true, folderName: 'Shots' };
  const out = keepOneSaveChoice(input, 'saveTiles');
  assert.equal(out.autoSave, true);
  assert.equal(out.folderName, 'Shots');
  assert.equal(input.saveFull, false);
});

test('a save always includes something: the stored values never have both off', () => {
  const saved = formToSettings({ saveTiles: false, saveFull: false });
  assert.equal(saved.saveTiles || saved.saveFull, true);
  assert.deepEqual(formToSettings(settingsToForm({ saveTiles: false, saveFull: false })), {
    ...DEFAULT_SETTINGS,
    saveTiles: true,
    saveFull: false,
  });
  // The form model has no warning about "nothing to save": that state cannot exist.
  const source = readFileSync(new URL('../../src/options/form-model.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /nothing to save|settingsWarnings/);
});

test('shortcutParts: splits a shortcut text into key names', () => {
  assert.deepEqual(shortcutParts('Alt+Shift+S'), ['Alt', 'Shift', 'S']);
  assert.deepEqual(shortcutParts(' Ctrl + Shift + Comma '), ['Ctrl', 'Shift', 'Comma']);
  assert.deepEqual(shortcutParts('F9'), ['F9']);
  assert.deepEqual(shortcutParts(''), []);
  assert.deepEqual(shortcutParts(undefined), []);
  assert.deepEqual(shortcutParts(42), []);
});

// ---------------------------------------------------------------------------------------------
// Save folder
// ---------------------------------------------------------------------------------------------

/** The text that the owner chose for each state of the folder block. */
const PLACE = 'Pictures › Screenshots';
const base = { label: PLACE, folderName: 'Spool', subPath: ['Screenshots'] };

test('describeSaveFolder: no folder says where Save writes and offers Choose a folder', () => {
  const view = describeSaveFolder({ label: null, permission: 'prompt', folderName: 'Spool' });
  assert.equal(view.state, 'none');
  assert.equal(view.text, 'Save writes to Downloads › Spool.');
  assert.equal(view.title, 'Downloads › Spool');
  assert.deepEqual(view.primary, { id: 'pictures', label: 'Choose a folder' });
  assert.equal(view.showChange, false);
  assert.equal(view.showClear, false);
  assert.equal(view.note, '');
  const named = describeSaveFolder({ label: null, permission: 'prompt', folderName: 'My Shots' });
  assert.equal(named.text, 'Save writes to Downloads › My Shots.');
});

test('describeSaveFolder: a folder that Chrome allows is ready', () => {
  const view = describeSaveFolder({ ...base, permission: 'granted' });
  assert.equal(view.state, 'granted');
  assert.equal(view.text, 'Pictures › Screenshots · ready');
  assert.equal(view.title, PLACE);
  assert.equal(view.primary, null);
  assert.equal(view.showChange, true);
  assert.equal(view.showClear, true);
  assert.equal(view.note, '');
});

test('a folder that needs permission says when Chrome will ask', () => {
  const view = describeSaveFolder({ ...base, permission: 'prompt', folderName: 'My Shots' });
  assert.equal(view.state, 'prompt');
  assert.equal(
    view.text,
    "Pictures › Screenshots · Chrome asks again after you close Spool's tabs or restart the browser.",
  );
  assert.deepEqual(view.primary, { id: 'allow', label: 'Allow now' });
  assert.equal(
    view.note,
    "If Chrome offers 'Allow on every visit', choose it. Then saving never asks again.",
  );
  assert.equal(view.showChange, true);
  assert.equal(view.showClear, true);
  // It does not claim that Spool saves to Downloads: a chosen folder never falls back to Downloads.
  assert.doesNotMatch(`${view.text} ${view.note}`, /Downloads/);
});

test('a denied folder is not called missing', () => {
  const view = describeSaveFolder({ ...base, permission: 'denied' });
  assert.equal(view.state, 'denied');
  assert.equal(view.text, 'Pictures › Screenshots · Chrome is blocking this folder. Choose it again.');
  assert.doesNotMatch(view.text, /not found|missing|gone/i);
  assert.deepEqual(view.primary, { id: 'pictures', label: 'Choose a folder' });
  assert.equal(view.showClear, true);
  assert.equal(view.showChange, false, 'one way to choose again, not two');
  // A folder that the user picked as it is (version 1.0.0): pick any folder.
  const custom = describeSaveFolder({ label: 'Work', permission: 'denied', folderName: 'Spool' });
  assert.deepEqual(custom.primary, { id: 'other', label: 'Choose a folder' });
});

test('a folder that is gone is missing, and says so only when Chrome allowed it', () => {
  const view = describeSaveFolder({ ...base, permission: 'granted', exists: false });
  assert.equal(view.state, 'missing');
  assert.equal(view.text, 'Pictures › Screenshots · This folder is missing. Choose another.');
  assert.deepEqual(view.primary, { id: 'pictures', label: 'Choose a folder' });
  assert.equal(view.showClear, true);
  // Without access the folder cannot be looked at: `exists` says nothing then.
  assert.equal(describeSaveFolder({ ...base, permission: 'prompt', exists: false }).state, 'prompt');
  assert.equal(describeSaveFolder({ ...base, permission: 'denied', exists: false }).state, 'denied');
});

test('classifyFolder: none, granted, prompt, denied, missing', () => {
  assert.equal(classifyFolder({ hasFolder: false, permission: 'granted' }), 'none');
  assert.equal(classifyFolder({ hasFolder: true, permission: 'granted' }), 'granted');
  assert.equal(classifyFolder({ hasFolder: true, permission: 'granted', exists: false }), 'missing');
  assert.equal(classifyFolder({ hasFolder: true, permission: 'prompt', exists: false }), 'prompt');
  assert.equal(classifyFolder({ hasFolder: true, permission: 'denied' }), 'denied');
});

test('a prompt that was not shown says click again', () => {
  assert.deepEqual(describeAllowResult({ state: 'prompt', prompted: false }, PLACE), {
    text: "Chrome didn't show the prompt. Click again.",
    level: 'warn',
  });
  assert.equal(
    describeAllowResult({ state: 'denied', prompted: false }, PLACE).text,
    "Chrome didn't show the prompt. Click again.",
  );
});

test('describeAllowResult: allowed, refused, closed, missing and failed say what happened', () => {
  assert.deepEqual(describeAllowResult({ state: 'granted', prompted: true }, PLACE), {
    text: 'Chrome allows saving to Pictures › Screenshots for now.',
    level: 'ok',
  });
  assert.equal(
    describeAllowResult({ state: 'denied', prompted: true }, PLACE).text,
    'Chrome is blocking this folder. Choose it again.',
  );
  assert.equal(
    describeAllowResult({ state: 'prompt', prompted: true }, PLACE).text,
    'Not allowed. Spool will not save to Pictures › Screenshots until you allow it.',
  );
  assert.equal(
    describeAllowResult({ state: 'missing', prompted: true }, PLACE).text,
    'This folder is missing. Choose another.',
  );
  assert.equal(
    describeAllowResult({ state: 'failed', prompted: true }, PLACE).text,
    'Spool could not use that folder. Try again.',
  );
});

test('describeFolderChosen: says where saves go and that Chrome may ask again, never "set"', () => {
  const text = describeFolderChosen(PLACE);
  assert.equal(text, 'Saves go to Pictures › Screenshots. Chrome may ask once more when you save.');
  assert.doesNotMatch(text, /You're set/);
});

test('describeSaveFolder: a folder with no name still has a title', () => {
  const view = describeSaveFolder({ label: '', permission: 'granted', folderName: 'Spool' });
  assert.equal(view.title, 'Chosen folder');
  assert.equal(view.state, 'granted');
  assert.equal(view.text, 'Chosen folder · ready');
});

test('describeSaveFolder: every text is short, holds no markup and claims nothing false', () => {
  for (const label of [null, PLACE]) {
    for (const permission of /** @type {const} */ (['granted', 'prompt', 'denied'])) {
      for (const exists of [true, false]) {
        const view = describeSaveFolder({ label, permission, folderName: 'Spool', exists });
        const buttons = [view.primary?.label ?? ''];
        for (const text of [view.text, view.help, view.note, view.title, ...buttons]) {
          for (const sentence of sentences(text)) {
            assert.ok(wordCount(sentence) <= 25, `Sentence is too long: ${sentence}`);
          }
          assert.doesNotMatch(text, /[<>&]/);
          assert.doesNotMatch(text, /You're set|Folder not found|Reconnect/);
        }
      }
    }
  }
});
