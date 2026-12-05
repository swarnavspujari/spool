// @ts-check
/**
 * Tests for the feedback of a capture that the service worker gives (src/sw/start.js,
 * src/sw/capturing.js, src/sw/first-save.js, src/sw/handlers.js):
 *  - the real shortcut keys go into the config of a capture and of a shelf;
 *  - the toolbar button shows a dot while a capture is open;
 *  - the first save with no folder asks "Save to a folder?" a few times.
 * Split out of capture-session-feedback.test.js.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { MSG } from '../../src/shared/protocol.js';
import { createHandlers } from '../../src/sw/handlers.js';
import {
  CAPTURING_BADGE_COLOR,
  CAPTURING_BADGE_TEXT,
  CAPTURING_TITLE,
  setCapturing,
} from '../../src/sw/capturing.js';
import {
  MAX_SAVE_ASKS,
  SAVE_ASKS_KEY,
  savedToDownloadsByDefault,
  takeFirstSaveQuestion,
  withFirstSaveQuestion,
} from '../../src/sw/first-save.js';
import { DEFAULT_SHORTCUTS, createStarter, readShortcuts } from '../../src/sw/start.js';
import { flush } from '../helpers/agent-page.js';
import { installFakeChrome } from '../helpers/fake-chrome.js';

const SESSION = '11111111-1111-4111-8111-111111111111';
const DOC = '0123456789ABCDEF0123456789ABCDEF';
const PNG_BASE64 = 'iVBORw0KGgo=';

/** @param {Record<string, unknown>} [more] */
function summary(more = {}) {
  return {
    sessionId: SESSION,
    title: 'Page',
    createdAt: Date.now(),
    widthPx: 1500,
    heightPx: 1800,
    tileCount: 1,
    tileTier: 'standard',
    fitsOneImage: true,
    fullBytes: 1000,
    thumbnailPngBase64: PNG_BASE64,
    thumbnailWidthPx: 320,
    thumbnailHeightPx: 480,
    save: { location: 'downloads', label: 'Downloads/Spool', files: 1, needsPermission: false },
    warnings: [],
    ...more,
  };
}

// ---------------------------------------------------------------------------------------------
// The real shortcut keys
// ---------------------------------------------------------------------------------------------

describe('readShortcuts and the config', () => {
  /** @type {ReturnType<typeof installFakeChrome>} */
  let fake;
  beforeEach(() => {
    fake = installFakeChrome();
  });
  afterEach(() => {
    fake.uninstall();
  });

  /** @param {unknown} getAll */
  const withCommands = (getAll) => {
    /** @type {any} */ (fake.chrome).commands = { onCommand: fake.chrome.commands.onCommand, getAll };
  };

  it('reads the keys of the two commands as the browser has them', async () => {
    withCommands(async () => [
      { name: 'start-capture', shortcut: 'Ctrl+Shift+Y' },
      { name: 'insert-capture', shortcut: 'Alt+Shift+I' },
      { name: '_execute_action', shortcut: '' },
    ]);
    assert.deepEqual(await readShortcuts(), { start: 'Ctrl+Shift+Y', insert: 'Alt+Shift+I' });
  });

  it('a command with no key gives an empty string (not the default)', async () => {
    withCommands(async () => [
      { name: 'start-capture', shortcut: '' },
      { name: 'insert-capture' },
    ]);
    assert.deepEqual(await readShortcuts(), { start: '', insert: '' });
  });

  it('a command that is not in the list, a failing API and a missing API give the manifest keys', async () => {
    withCommands(async () => []);
    assert.deepEqual(await readShortcuts(), { ...DEFAULT_SHORTCUTS });
    withCommands(async () => {
      throw new Error('no');
    });
    assert.deepEqual(await readShortcuts(), { ...DEFAULT_SHORTCUTS });
    /** @type {any} */ (fake.chrome).commands = {};
    assert.deepEqual(await readShortcuts(), { ...DEFAULT_SHORTCUTS });
    assert.deepEqual({ ...DEFAULT_SHORTCUTS }, { start: 'Alt+Shift+S', insert: 'Alt+Shift+V' });
  });

  it('cuts a very long key text', async () => {
    withCommands(async () => [{ name: 'start-capture', shortcut: 'x'.repeat(200) }]);
    assert.equal((await readShortcuts()).start.length, 40);
  });

  it('the starter puts the keys into the config of a capture and of a shelf', async () => {
    withCommands(async () => [
      { name: 'start-capture', shortcut: 'Ctrl+Shift+Y' },
      { name: 'insert-capture', shortcut: '' },
    ]);
    const starter = createStarter({ schedule: () => 0, cancel: () => {}, registerShelfToken: async () => {} });
    await starter.startCapture(/** @type {any} */ ({ id: 7, url: 'https://example.com/' }));
    await starter.startShelf(/** @type {any} */ ({ id: 8, url: 'https://example.com/' }));
    const configs = fake
      .argsOf('scripting.executeScript')
      .map((a) => /** @type {any} */ (a[0]))
      .filter((inj) => inj.args)
      .map((inj) => inj.args[0]);
    assert.equal(configs.length, 2);
    for (const config of configs) {
      assert.deepEqual(config.shortcuts, { start: 'Ctrl+Shift+Y', insert: '' });
    }
  });

  it('a reader that fails does not stop the start: the config gets the manifest keys', async () => {
    const starter = createStarter({
      schedule: () => 0,
      cancel: () => {},
      platform: 'windows',
      readShortcutKeys: async () => {
        throw new Error('no');
      },
    });
    await starter.startCapture(/** @type {any} */ ({ id: 7, url: 'https://example.com/' }));
    const config = /** @type {any} */ (fake.argsOf('scripting.executeScript')[0]?.[0]).args[0];
    assert.deepEqual(config.shortcuts, { ...DEFAULT_SHORTCUTS });
  });
});

// ---------------------------------------------------------------------------------------------
// The capturing state of the toolbar button
// ---------------------------------------------------------------------------------------------

describe('setCapturing', () => {
  /** @type {ReturnType<typeof installFakeChrome>} */
  let fake;
  beforeEach(() => {
    fake = installFakeChrome();
  });
  afterEach(() => {
    fake.uninstall();
  });

  it('on: an amber dot badge and a title on the tab', async () => {
    /** @type {any[]} */
    const textColor = [];
    /** @type {any} */ (fake.chrome.action).setBadgeTextColor = async (/** @type {any} */ d) => void textColor.push(d);
    await setCapturing(7, true);
    assert.deepEqual(fake.argsOf('action.setBadgeText'), [[{ tabId: 7, text: CAPTURING_BADGE_TEXT }]]);
    assert.deepEqual(fake.argsOf('action.setBadgeBackgroundColor'), [
      [{ tabId: 7, color: CAPTURING_BADGE_COLOR }],
    ]);
    assert.deepEqual(fake.argsOf('action.setTitle'), [[{ tabId: 7, title: CAPTURING_TITLE }]]);
    assert.equal(textColor.length, 1);
    assert.equal(CAPTURING_BADGE_TEXT, '●');
  });

  it('off: no badge and the title of the manifest', async () => {
    await setCapturing(7, false);
    assert.deepEqual(fake.argsOf('action.setBadgeText'), [[{ tabId: 7, text: '' }]]);
    assert.equal(fake.argsOf('action.setTitle').length, 1);
    assert.notEqual(/** @type {any} */ (fake.argsOf('action.setTitle')[0]?.[0]).title, CAPTURING_TITLE);
  });

  it('never throws: a tab that is gone, a missing API, a bad tab ID', async () => {
    fake.chrome.action.setBadgeText = async () => {
      throw new Error('No tab with id: 7.');
    };
    await setCapturing(7, true);
    await setCapturing(7, false);
    await setCapturing(-1, true);
    await setCapturing(/** @type {any} */ ('7'), true);
    fake.uninstall();
    await setCapturing(7, true);
    fake = installFakeChrome();
  });

  it('a bad tab ID makes no call', async () => {
    await setCapturing(-1, true);
    await setCapturing(1.5, true);
    await setCapturing(/** @type {any} */ (undefined), false);
    assert.deepEqual(fake.calls, []);
  });
});

/**
 * Worker handlers with a fake offscreen document, and a spy for the badge. `asked` stays empty:
 * version 2 asks no first-save question.
 * @param {{ summary?: unknown, finishError?: Error }} [options]
 */
function workerPage(options = {}) {
  /** @type {Array<[number, boolean]>} */
  const badge = [];
  /** @type {any[]} */
  const asked = [];
  const offscreen = /** @type {any} */ ({
    offscreenExists: async () => true,
    ensureAndSend: async () => ({}),
    closeIfIdle: async () => false,
    sendToOffscreen: async (/** @type {string} */ type) => {
      if (type === MSG.OFF_FINALIZE) {
        if (options.finishError) throw options.finishError;
        return { summary: options.summary ?? summary() };
      }
      if (type === MSG.OFF_SESSION_DROP) return { remaining: 1 };
      return {};
    },
  });
  const handlers = createHandlers({
    offscreen,
    loadSettings: async () => ({ ...(await import('../../src/shared/settings.js')).DEFAULT_SETTINGS }),
    setCapturing: async (tabId, on) => void badge.push([tabId, on]),
  });
  /** @param {string} type @param {Record<string, unknown>} fields */
  const call = async (type, fields) => {
    const handler = handlers[type];
    assert.ok(handler);
    return handler(
      { type, ...fields },
      /** @type {any} */ ({ tab: { id: 7, windowId: 1 }, frameId: 0, documentId: DOC }),
    );
  };
  return { call, badge, asked };
}

describe('the badge follows the session', () => {
  it('turns on when the session opens', async () => {
    const w = workerPage();
    await w.call(MSG.PAGE_SESSION_OPEN, { sessionId: SESSION, title: 'T' });
    await flush();
    assert.deepEqual(w.badge, [[7, true]]);
  });

  it('turns off when Done worked', async () => {
    const w = workerPage();
    await w.call(MSG.PAGE_FINISH, { sessionId: SESSION });
    await flush();
    assert.deepEqual(w.badge, [[7, false]]);
  });

  it('stays on when Done failed (the session is still open)', async () => {
    const w = workerPage({ finishError: new Error('boom') });
    await assert.rejects(w.call(MSG.PAGE_FINISH, { sessionId: SESSION }));
    await flush();
    assert.deepEqual(w.badge, []);
  });

  it('turns off on cancel', async () => {
    const w = workerPage();
    await w.call(MSG.PAGE_CANCEL, { sessionId: SESSION });
    await flush();
    assert.deepEqual(w.badge, [[7, false]]);
  });

  it('a badge that fails does not fail the message', async () => {
    const offscreen = /** @type {any} */ ({
      offscreenExists: async () => true,
      ensureAndSend: async () => ({}),
    });
    const handlers = createHandlers({
      offscreen,
      loadSettings: async () => ({ ...(await import('../../src/shared/settings.js')).DEFAULT_SETTINGS }),
      setCapturing: async () => {
        throw new Error('no badge');
      },
    });
    const open = handlers[MSG.PAGE_SESSION_OPEN];
    assert.ok(open);
    const reply = await open(
      { type: MSG.PAGE_SESSION_OPEN, sessionId: SESSION, title: 'T' },
      /** @type {any} */ ({ tab: { id: 7, windowId: 1 }, frameId: 0, documentId: DOC }),
    );
    assert.deepEqual(reply, {});
  });
});

// ---------------------------------------------------------------------------------------------
// The first save with no folder asks once
// ---------------------------------------------------------------------------------------------

/** A storage area for the flag. @returns {any} */
function memoryArea() {
  /** @type {Record<string, unknown>} */
  const data = {};
  return {
    data,
    get: async (/** @type {string | string[]} */ key) =>
      Object.fromEntries(
        (Array.isArray(key) ? key : [key]).filter((k) => Object.hasOwn(data, k)).map((k) => [k, data[k]]),
      ),
    set: async (/** @type {Record<string, unknown>} */ items) => void Object.assign(data, items),
  };
}

describe('savedToDownloadsByDefault', () => {
  /** @param {Record<string, unknown>} [save] @param {string[]} [warnings] */
  const s = (save = {}, warnings = []) =>
    /** @type {any} */ (summary({ save: { location: 'downloads', label: 'Downloads/Spool', files: 4, needsPermission: false, ...save }, warnings }));

  it('is true for files in Downloads with no folder problem', () => {
    assert.equal(savedToDownloadsByDefault(s()), true);
  });

  it('is false when a folder is chosen (it saved there), needs permission, or failed', () => {
    assert.equal(savedToDownloadsByDefault(s({ location: 'folder', label: 'Pics' })), false);
    assert.equal(savedToDownloadsByDefault(s({ needsPermission: true })), false);
    assert.equal(
      savedToDownloadsByDefault(s({}, ['Could not write to the chosen folder. Saved to Downloads instead.'])),
      false,
    );
  });

  it('is false when nothing was saved or the save had an error', () => {
    assert.equal(savedToDownloadsByDefault(s({ location: 'none', files: 0 })), false);
    assert.equal(savedToDownloadsByDefault(s({ files: 0 })), false);
    assert.equal(savedToDownloadsByDefault(s({ error: 'Some files could not be saved.' })), false);
  });
});

describe('the question is taken a few times, then never', () => {
  it('takeFirstSaveQuestion is true for the first three captures and false after', async () => {
    const area = memoryArea();
    for (let n = 1; n <= MAX_SAVE_ASKS; n += 1) {
      assert.equal(await takeFirstSaveQuestion(area), true, `ask ${n}`);
      assert.equal(area.data[SAVE_ASKS_KEY], n);
    }
    assert.equal(await takeFirstSaveQuestion(area), false);
    assert.equal(await takeFirstSaveQuestion(area), false);
    assert.equal(area.data[SAVE_ASKS_KEY], MAX_SAVE_ASKS, 'the count stops');
  });

  it('a storage that fails never asks', async () => {
    const broken = {
      get: async () => {
        throw new Error('no');
      },
      set: async () => {},
    };
    assert.equal(await takeFirstSaveQuestion(broken), false);
    const noSet = { get: async () => ({}), set: async () => { throw new Error('no'); } };
    assert.equal(await takeFirstSaveQuestion(noSet), false);
  });

  it('withFirstSaveQuestion marks the summary of the first three eligible captures only', async () => {
    const area = memoryArea();
    for (let n = 1; n <= MAX_SAVE_ASKS; n += 1) {
      const asked = await withFirstSaveQuestion(/** @type {any} */ (summary()), area);
      assert.equal(asked.save.askFolder, true, `capture ${n}`);
    }
    const fourth = await withFirstSaveQuestion(/** @type {any} */ (summary()), area);
    assert.equal(fourth.save.askFolder, undefined);
  });

  it('an eligible capture that is not eligible does not use up the question', async () => {
    const area = memoryArea();
    const folder = await withFirstSaveQuestion(
      /** @type {any} */ (summary({ save: { location: 'folder', label: 'Pics', files: 1, needsPermission: false } })),
      area,
    );
    assert.equal(folder.save.askFolder, undefined);
    assert.equal(area.data[SAVE_ASKS_KEY], undefined, 'no ask was used');
    const later = await withFirstSaveQuestion(/** @type {any} */ (summary()), area);
    assert.equal(later.save.askFolder, true);
  });

  it('page/finish no longer asks the question (version 2: first-save.js stays only for Options)', async () => {
    const w = workerPage();
    const reply = /** @type {any} */ (await w.call(MSG.PAGE_FINISH, { sessionId: SESSION }));
    assert.equal(w.asked.length, 0);
    assert.equal(reply.summary.sessionId, SESSION);
    assert.equal(reply.summary.save.askFolder, undefined);
  });
});
