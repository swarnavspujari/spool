// @ts-check
/**
 * Tests for the setting `copyOnDone`: its default, how it is stored (src/shared/settings.js),
 * and its field on the options page (src/options/form-model.js).
 * Split out of shelf-isolation-and-copy-on-done.test.js.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { DEFAULT_SETTINGS, normalizeSettings, saveSettings } from '../../src/shared/settings.js';
import { FIELDS, GROUPS, formToSettings, settingsToForm } from '../../src/options/form-model.js';

describe('the setting copyOnDone', () => {
  it('is on by default', () => {
    assert.equal(DEFAULT_SETTINGS.copyOnDone, true);
    assert.equal(normalizeSettings(undefined).copyOnDone, true);
    assert.equal(normalizeSettings({}).copyOnDone, true);
  });

  it('keeps false and true, and falls back to on for any other value', () => {
    assert.equal(normalizeSettings({ copyOnDone: false }).copyOnDone, false);
    assert.equal(normalizeSettings({ copyOnDone: true }).copyOnDone, true);
    for (const bad of ['false', 0, null, 'no', [], {}, 1]) {
      assert.equal(normalizeSettings({ copyOnDone: bad }).copyOnDone, true, JSON.stringify(bad));
    }
  });

  it('is stored with the other settings', async () => {
    /** @type {Record<string, unknown>} */
    const data = {};
    const area = /** @type {any} */ ({
      get: async (/** @type {string} */ key) => (key in data ? { [key]: data[key] } : {}),
      set: async (/** @type {Record<string, unknown>} */ items) => void Object.assign(data, items),
    });
    const saved = await saveSettings({ copyOnDone: false }, area);
    assert.equal(saved.copyOnDone, false);
    assert.equal(/** @type {any} */ (data['settings']).copyOnDone, false);
  });

  it('has a field in the Screenshots group of the options page, with the words of the setting', () => {
    const field = FIELDS.find((f) => f.key === 'copyOnDone');
    assert.ok(field);
    assert.equal(field.type, 'boolean');
    assert.equal(field.group, 'screenshots');
    assert.equal(field.label, 'Copy screenshot 1 when you finish');
    assert.equal(field.defaultValue, true);
    assert.ok(GROUPS.some((g) => g.id === field.group));
    assert.ok(field.help.length > 0);
  });

  it('goes through the form: settings to form values and back', () => {
    assert.equal(settingsToForm({ copyOnDone: false }).copyOnDone, false);
    assert.equal(settingsToForm({}).copyOnDone, true);
    assert.equal(formToSettings({ copyOnDone: false }).copyOnDone, false);
    assert.equal(formToSettings({ copyOnDone: 'off' }).copyOnDone, false);
    assert.equal(formToSettings({}).copyOnDone, true);
  });
});
