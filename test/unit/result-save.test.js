// @ts-check
/**
 * Tests for the Save action of the capture page (src/result/save-plan.js): the permission request
 * comes first in the click, Downloads only without a chosen folder, the texts of every outcome,
 * no second save after a save that wrote everything, the focus when the page opens to save, and
 * the checks of the summary (the tile plan comes from the summary).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { parseResultHash } from '../../src/lib/result-url.js';
import {
  createSaveButton,
  focusOnOpen,
  initialSaveView,
  readSaveInfo,
  readTilePlan,
  saveOutcomeView,
  startSave,
  windowSubtitle,
} from '../../src/result/save-plan.js';
/** The default keys of the two commands (the page reads the real ones from the browser). */
const DEFAULT_KEYS = Object.freeze({ start: 'Alt+Shift+S', insert: 'Alt+Shift+V' });

/** @typedef {import('../../src/result/save-plan.js').SaveDeps} SaveDeps */

const FOLDER = { handle: { name: 'Pictures' }, subPath: ['Screenshots'] };

/**
 * Fake dependencies of a save. `calls` records the order: "permission" and "send <item>".
 * @param {{ target?: SaveDeps['target'], permission?: string | Promise<string>,
 *   reply?: Record<string, unknown>, error?: { code: string, message: string } }} [options]
 */
function fakeDeps(options = {}) {
  /** @type {string[]} */
  const calls = [];
  /** @type {SaveDeps} */
  const deps = {
    target: options.target === undefined ? FOLDER : options.target,
    requestPermission: (handle) => {
      calls.push(`permission ${handle.name}`);
      return Promise.resolve(options.permission ?? 'granted');
    },
    send: async (item) => {
      calls.push(`send ${item}`);
      if (options.error) throw options.error;
      return options.reply ?? {
        save: { location: 'folder', label: 'Pictures/Screenshots', files: 13, needsPermission: false },
      };
    },
  };
  return { deps, calls };
}

describe('Save: the order of the steps', () => {
  it('Save asks for the folder permission before anything else', async () => {
    const { deps, calls } = fakeDeps();
    const outcome = startSave('all', deps);
    // Called in the same turn as the click: no await came before it.
    assert.deepEqual(calls, ['permission Pictures']);
    const result = await outcome;
    assert.deepEqual(calls, ['permission Pictures', 'send all']);
    assert.equal(result.kind, 'reply');
  });

  it('Save goes to Downloads only when no folder is chosen', async () => {
    const none = fakeDeps({
      target: null,
      reply: { save: { location: 'downloads', label: 'Downloads/Spool', files: 3, needsPermission: false } },
    });
    const outcome = startSave('all', none.deps);
    assert.deepEqual(none.calls, ['send all'], 'no permission to ask for: the message goes out at once');
    const view = saveOutcomeView(await outcome, 'all', DEFAULT_KEYS);
    assert.equal(view.text, 'Saved 3 files in Downloads › Spool.');
    assert.equal(view.showFolder, true);

    // A folder that is chosen but not granted: nothing is sent, so nothing goes to Downloads.
    const refused = fakeDeps({ permission: 'prompt' });
    const result = await startSave('all', refused.deps);
    assert.deepEqual(refused.calls, ['permission Pictures']);
    assert.deepEqual(result, { kind: 'not-granted', place: 'Pictures › Screenshots' });
    const denied = fakeDeps({ permission: 'denied' });
    assert.equal((await startSave('all', denied.deps)).kind, 'not-granted');
  });

  it('a refused prompt says so and keeps the Save button', async () => {
    const { deps } = fakeDeps({ permission: 'prompt' });
    const view = saveOutcomeView(await startSave('all', deps), 'all', DEFAULT_KEYS);
    assert.deepEqual(view, {
      text: 'Chrome did not give access to Pictures › Screenshots. Click Save to try again.',
      tone: 'error',
      button: 'save',
      showFolder: false,
    });
  });

  it('a permission request that throws counts as not granted', async () => {
    const calls = /** @type {string[]} */ ([]);
    const result = await startSave('all', {
      target: FOLDER,
      requestPermission: () => Promise.reject(new Error('no activation')),
      send: async () => {
        calls.push('send');
        return {};
      },
    });
    assert.equal(result.kind, 'not-granted');
    assert.deepEqual(calls, []);
  });

  it('one screenshot or the full image goes the same way, with its item', async () => {
    const { deps, calls } = fakeDeps();
    const tile = await startSave(4, deps);
    const full = await startSave('full', deps);
    assert.deepEqual(calls, ['permission Pictures', 'send 4', 'permission Pictures', 'send full']);
    const one = { kind: /** @type {const} */ ('reply'), place: 'Pictures › Screenshots', save: readSaveInfo({ location: 'folder', label: 'Pictures/Screenshots', files: 1, needsPermission: false }) };
    assert.equal(saveOutcomeView(one, 4, DEFAULT_KEYS).text, 'Saved screenshot 5 in Pictures › Screenshots.');
    assert.equal(saveOutcomeView(one, 'full', DEFAULT_KEYS).text, 'Saved the full image in Pictures › Screenshots.');
    // One item never turns the main button into "Saved".
    assert.equal(saveOutcomeView(tile, 4, DEFAULT_KEYS).button, 'save');
    assert.equal(saveOutcomeView(full, 'full', DEFAULT_KEYS).button, 'save');
  });
});

describe('Save: what the reply says', () => {
  /** @param {Record<string, unknown>} save @param {import('../../src/shared/types.js').SaveItem} [item] */
  const viewOf = (save, item = 'all') =>
    saveOutcomeView({ kind: 'reply', save: readSaveInfo(save), place: 'Pictures › Screenshots' }, item, DEFAULT_KEYS);

  it('files written and no error: "Saved N files in <place>." and the button reads Saved', () => {
    assert.deepEqual(viewOf({ location: 'folder', label: 'Pictures/Screenshots', files: 13, needsPermission: false }), {
      text: 'Saved 13 files in Pictures › Screenshots.',
      tone: 'ok',
      button: 'saved',
      showFolder: false,
    });
  });

  it('a missing folder offers Settings', () => {
    const view = viewOf({ location: 'none', label: 'Not saved', files: 0, needsPermission: false, folderMissing: true, folderLabel: 'Pictures/Screenshots' });
    assert.equal(view.text, 'Pictures › Screenshots is missing. Choose a folder in Settings.');
    assert.equal(view.button, 'settings');
  });

  it('a permission that is missing again reads as "not granted"', () => {
    const view = viewOf({ location: 'none', label: 'Not saved', files: 0, needsPermission: true, folderLabel: 'Pictures/Screenshots' });
    assert.equal(view.text, 'Chrome did not give access to Pictures › Screenshots. Click Save to try again.');
    assert.equal(view.button, 'save');
  });

  it('an error shows its text and how many files did not save; the button stays', () => {
    const view = viewOf({ location: 'folder', label: 'Pictures/Screenshots', files: 10, needsPermission: false, error: 'The disk is full.', failed: 3 });
    assert.equal(view.text, "The disk is full. 3 of 13 files didn't save.");
    assert.equal(view.button, 'save');
    assert.equal(viewOf({ location: 'none', label: 'Not saved', files: 0, needsPermission: false, error: 'No free name in the folder' }).text, 'No free name in the folder.');
  });

  it('an error reply is "not saved": E_BAD_MESSAGE (no handler yet), expired, replaced', async () => {
    for (const code of ['E_BAD_MESSAGE', 'E_INTERNAL']) {
      const { deps } = fakeDeps({ error: { code, message: 'Unknown message.' } });
      const view = saveOutcomeView(await startSave('all', deps), 'all', DEFAULT_KEYS);
      assert.deepEqual(view, { text: 'Could not save the files. Try again.', tone: 'error', button: 'save', showFolder: false }, code);
    }
    const expired = fakeDeps({ error: { code: 'E_CAPTURE_EXPIRED', message: 'x' } });
    assert.equal(
      saveOutcomeView(await startSave('all', expired.deps), 'all', DEFAULT_KEYS).text,
      'This capture has expired, so it cannot be saved. Capture again with Alt+Shift+S.',
    );
    const replaced = fakeDeps({ error: { code: 'E_CAPTURE_REPLACED', message: 'x' } });
    assert.equal(
      saveOutcomeView(await startSave(2, replaced.deps), 2, DEFAULT_KEYS).text,
      'A newer capture replaced this one, so it cannot be saved.',
    );
    const item = fakeDeps({ error: { code: 'E_INTERNAL', message: 'x' } });
    assert.equal(saveOutcomeView(await startSave(2, item.deps), 2, DEFAULT_KEYS).text, 'Could not save screenshot 3. Try again.');
  });

  it('a reply with no file and no error is not called a success', () => {
    assert.equal(viewOf({ location: 'none', label: 'Not saved', files: 0, needsPermission: false }).text, 'Nothing was saved. Try again.');
  });
});

describe('Save: never twice', () => {
  it('a saved capture cannot be saved twice', async () => {
    const button = createSaveButton();
    const { deps, calls } = fakeDeps();
    assert.equal(button.begin(), true);
    assert.equal(button.begin(), false, 'not while a save is on its way');
    button.show(saveOutcomeView(await startSave('all', deps), 'all', DEFAULT_KEYS));
    assert.equal(button.state, 'saved');
    assert.equal(button.begin(), false, 'a second Save after success sends nothing');
    assert.deepEqual(calls.filter((c) => c.startsWith('send')), ['send all']);

    // A capture that Done saved already opens as saved.
    const opened = createSaveButton();
    opened.show(
      initialSaveView(
        { location: 'downloads', label: 'Downloads/Spool', files: 13, needsPermission: false },
        { autoSave: true, saveFlag: false, target: null },
      ),
    );
    assert.equal(opened.begin(), false);
  });

  it('after a failure Save can be pressed again', async () => {
    const button = createSaveButton();
    const { deps } = fakeDeps({ permission: 'prompt' });
    assert.equal(button.begin(), true);
    button.show(saveOutcomeView(await startSave('all', deps), 'all', DEFAULT_KEYS));
    assert.equal(button.begin(), true);
    // A missing folder: the button opens Settings, no save.
    const missing = createSaveButton();
    missing.show({ text: '', tone: 'error', button: 'settings', showFolder: false });
    assert.equal(missing.begin(), false);
  });
});

describe('opening the page', () => {
  it('the save flag focuses the Save button', () => {
    assert.equal(focusOnOpen({ saveFlag: true, window: false, button: 'save' }), 'save');
    // &save&window together: still the Save button first.
    const both = parseResultHash('#0a1b2c3d-1234-4abc-8def-0123456789ab&window&save');
    assert.deepEqual(both, { sessionId: '0a1b2c3d-1234-4abc-8def-0123456789ab', window: true, save: true });
    assert.equal(focusOnOpen({ saveFlag: both.save, window: both.window, button: 'save' }), 'save');
    assert.equal(focusOnOpen({ saveFlag: true, window: false, button: 'settings' }), 'settings');
    // Already saved: the disabled button cannot take the focus.
    assert.equal(focusOnOpen({ saveFlag: true, window: true, button: 'saved' }), 'first-chip');
    assert.equal(focusOnOpen({ saveFlag: false, window: true, button: 'save' }), 'first-chip');
    assert.equal(focusOnOpen({ saveFlag: false, window: false, button: 'save' }), null);
  });

  it('the page reads the plan from the summary', () => {
    const tiles = [
      { index: 0, srcY: 0, srcHeight: 2000, outWidth: 1000, outHeight: 2000 },
      { index: 1, srcY: 1944, srcHeight: 1056, outWidth: 1000, outHeight: 1056 },
    ];
    assert.deepEqual(readTilePlan(tiles, 2), tiles);
    // Extra fields of a plan entry are not passed on.
    assert.deepEqual(readTilePlan([{ ...tiles[0], extra: 1 }], 1), [tiles[0]]);
    // A summary without tiles cannot be shown (the page never computes a plan itself).
    assert.equal(readTilePlan(undefined, 2), null);
    assert.equal(readTilePlan([], 0), null);
    assert.equal(readTilePlan(tiles, 3), null, 'the count must match tileCount');
    assert.equal(readTilePlan([tiles[1], tiles[0]], 2), null, 'in order');
    assert.equal(readTilePlan([{ ...tiles[0], outWidth: 0 }], 1), null);
    assert.equal(readTilePlan([{ ...tiles[0], srcY: -1 }], 1), null);
    assert.equal(readTilePlan([{ ...tiles[0], srcHeight: 1.5 }], 1), null);
    assert.equal(readTilePlan([null], 1), null);
    // The page's own code has no tile planner and no downloads.
    const source = readFileSync(new URL('../../src/result/result.js', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /planTiles|downloads\.download|allowAccess/);
  });

  it('the save state of a summary is read field by field', () => {
    assert.deepEqual(readSaveInfo(null), { location: 'none', label: '', files: 0, needsPermission: false });
    assert.deepEqual(
      readSaveInfo({
        location: 'folder',
        label: 'Pictures/Screenshots',
        files: 2,
        needsPermission: false,
        error: 'Disk full',
        failed: 1,
        folderLabel: 'Pictures/Screenshots',
        folderMissing: false,
        askFolder: true,
      }),
      { location: 'folder', label: 'Pictures/Screenshots', files: 2, needsPermission: false, error: 'Disk full', failed: 1, folderLabel: 'Pictures/Screenshots' },
    );
    assert.deepEqual(readSaveInfo({ location: 'elsewhere', files: -3, needsPermission: 'yes', folderMissing: true }), {
      location: 'none',
      label: '',
      files: 0,
      needsPermission: false,
      folderMissing: true,
    });
  });

  it('the small window says how many screenshots and from where', () => {
    assert.equal(windowSubtitle(12, 'github.com'), '12 AI screenshots from github.com');
    assert.equal(windowSubtitle(1, ''), '1 AI screenshot');
    assert.equal(windowSubtitle(1200, 'a.b'), '1,200 AI screenshots from a.b');
  });
});
