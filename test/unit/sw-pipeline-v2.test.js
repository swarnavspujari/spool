// @ts-check
/**
 * The version 2 handlers of the service worker (docs/contracts.md sections 3, 7.4 and 8):
 * `page/save`, `page/open-window`, `page/shelf-open`, `page/drop-frame`, the clipboard fallbacks
 * for any item, the document of the sender, and the texts that changed.
 */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { PATHS } from '../../src/shared/constants.js';
import { ERR, MSG, SpoolError, makeMessage } from '../../src/shared/protocol.js';
import { DEFAULT_SETTINGS } from '../../src/shared/settings.js';
import { RESULT_WINDOW, createHandlers } from '../../src/sw/handlers.js';
import { parseSave } from '../../src/sw/summary.js';
import { DOCUMENT_ID, EXTENSION_ORIGIN, contentSender, installFakeChrome } from '../helpers/fake-chrome.js';

const SESSION_ID = '3f2b8c1e-9d4a-4b6f-8a21-5c7e9d0b1a34';
const TOKEN = '0c9d6a52-7b1e-4f3a-9a40-2d8e5b7c1f66';
const RESULT_URL = `${EXTENSION_ORIGIN}${PATHS.result}`;

/** @param {Record<string, unknown>} [save] */
function summary(save = { location: 'none', label: 'Not saved', files: 0, needsPermission: false }) {
  return {
    sessionId: SESSION_ID,
    title: 'Secret title',
    sourceHost: 'example.com',
    createdAt: 1_760_000_000_000,
    widthPx: 1000,
    heightPx: 5000,
    tileCount: 2,
    tileTier: 'high',
    fitsOneImage: false,
    fullBytes: 123_456,
    thumbnailPngBase64: 'iVBORw0KGgo=',
    thumbnailWidthPx: 320,
    thumbnailHeightPx: 480,
    save,
    warnings: [],
  };
}

function makeOffscreen() {
  /** @type {{ type: string, fields: Record<string, unknown> }[]} */
  const sent = [];
  /** @type {Record<string, Record<string, unknown>>} */
  const replies = {};
  /** @type {Record<string, unknown>} */
  const errors = {};
  const api = {
    exists: true,
    sent,
    replies,
    errors,
    async offscreenExists() {
      return api.exists;
    },
    /** @param {string} type @param {Record<string, unknown>} [fields] */
    async ensureAndSend(type, fields = {}) {
      sent.push({ type, fields });
      return { ok: true };
    },
    /** @param {string} type @param {Record<string, unknown>} [fields] */
    async sendToOffscreen(type, fields = {}) {
      sent.push({ type, fields });
      if (Object.hasOwn(errors, type)) throw errors[type];
      return replies[type] ?? { ok: true };
    },
    async closeIfIdle() {
      return true;
    },
  };
  return api;
}

/**
 * @param {{ settings?: Partial<import('../../src/shared/types.js').Settings>,
 *   clipboard?: (b64: string) => Promise<boolean> }} [o]
 */
function setup(o = {}) {
  const offscreen = makeOffscreen();
  /** @type {string[]} */
  const written = [];
  const handlers = createHandlers({
    offscreen,
    loadSettings: async () => ({ ...DEFAULT_SETTINGS, ...o.settings }),
    writeClipboard:
      o.clipboard ??
      (async (b64) => {
        written.push(b64);
        return true;
      }),
  });
  return { handlers, offscreen, written };
}

/**
 * @param {ReturnType<typeof createHandlers>} handlers
 * @param {string} type
 * @param {Record<string, unknown>} fields
 * @param {chrome.runtime.MessageSender} [sender]
 * @returns {Promise<any>}
 */
function call(handlers, type, fields, sender = contentSender({ tabId: 7, windowId: 3, index: 4 })) {
  const handler = handlers[type];
  assert.ok(handler, type);
  return Promise.resolve(handler(makeMessage(type, fields), sender));
}

/** @param {string} code @param {string} [message] */
const spoolError = (code, message) => (/** @type {unknown} */ e) => {
  assert.ok(e instanceof SpoolError, `expected SpoolError, got ${String(e)}`);
  assert.equal(e.code, code);
  if (message !== undefined) assert.equal(e.message, message);
  return true;
};

describe('service worker, version 2', () => {
  /** @type {ReturnType<typeof installFakeChrome>} */
  let fake;
  beforeEach(() => {
    fake = installFakeChrome();
  });
  afterEach(() => {
    fake.uninstall();
  });

  describe('page/save', () => {
    const NEEDS = { location: 'none', label: 'Not saved', files: 0, needsPermission: true, folderLabel: 'Pictures/Screenshots' };

    it('page/save opens the capture page when the folder needs a click', async () => {
      for (const save of [NEEDS, { ...NEEDS, needsPermission: false, folderMissing: true }]) {
        fake.calls.length = 0;
        const { handlers, offscreen } = setup({ settings: { saveTiles: false, folderName: 'Shots' } });
        offscreen.replies[MSG.OFF_SAVE_OUTPUT] = { ok: true, save };
        const reply = await call(handlers, MSG.PAGE_SAVE, { sessionId: SESSION_ID });
        assert.deepEqual(reply, { save, opened: true });
        assert.deepEqual(offscreen.sent, [
          {
            type: MSG.OFF_SAVE_OUTPUT,
            fields: {
              sessionId: SESSION_ID,
              tabId: 7,
              saveTiles: false,
              saveFull: true,
              folderName: 'Shots',
              documentId: DOCUMENT_ID,
            },
          },
        ]);
        assert.deepEqual(fake.argsOf('tabs.create'), [
          [{ url: `${RESULT_URL}#${SESSION_ID}&save`, windowId: 3, index: 5, openerTabId: 7 }],
        ]);
      }
    });

    it('opens nothing when the save worked (folder or Downloads)', async () => {
      for (const save of [
        { location: 'folder', label: 'Pictures/Screenshots', files: 3, needsPermission: false },
        { location: 'downloads', label: 'Downloads/Spool', files: 3, needsPermission: false },
        { location: 'none', label: 'Not saved', files: 0, needsPermission: false, error: 'Could not save the files.' },
      ]) {
        const { handlers, offscreen } = setup();
        offscreen.replies[MSG.OFF_SAVE_OUTPUT] = { ok: true, save };
        assert.deepEqual(await call(handlers, MSG.PAGE_SAVE, { sessionId: SESSION_ID }), { save, opened: false });
      }
      assert.equal(fake.argsOf('tabs.create').length, 0);
    });

    it('a tab that cannot open: { save, opened: false }', async () => {
      fake.behavior.tabsCreate = async () => {
        throw new Error('no tab');
      };
      const { handlers, offscreen } = setup();
      offscreen.replies[MSG.OFF_SAVE_OUTPUT] = { ok: true, save: NEEDS };
      assert.deepEqual(await call(handlers, MSG.PAGE_SAVE, { sessionId: SESSION_ID }), { save: NEEDS, opened: false });
    });

    it('passes on why the capture is gone, and needs an offscreen document', async () => {
      const { handlers, offscreen } = setup();
      offscreen.errors[MSG.OFF_SAVE_OUTPUT] = new SpoolError(ERR.CAPTURE_REPLACED, 'A newer capture replaced this one.');
      await assert.rejects(call(handlers, MSG.PAGE_SAVE, { sessionId: SESSION_ID }), spoolError(ERR.CAPTURE_REPLACED));
      offscreen.exists = false;
      await assert.rejects(call(handlers, MSG.PAGE_SAVE, { sessionId: SESSION_ID }), spoolError(ERR.SESSION_NOT_FOUND));
    });

    it('checks the SaveInfo of the reply, and keeps folderMissing', async () => {
      const { handlers, offscreen } = setup();
      offscreen.replies[MSG.OFF_SAVE_OUTPUT] = { ok: true, save: { location: 'somewhere' } };
      await assert.rejects(call(handlers, MSG.PAGE_SAVE, { sessionId: SESSION_ID }), spoolError(ERR.INTERNAL));
      assert.deepEqual(
        parseSave({ location: 'none', label: 'Not saved', files: 0, needsPermission: false, folderMissing: true, extra: 1 }),
        { location: 'none', label: 'Not saved', files: 0, needsPermission: false, folderMissing: true },
      );
      assert.throws(() => parseSave({ location: 'none', label: 'x', files: 0, needsPermission: false, folderMissing: 'yes' }));
    });
  });

  describe('page/open-window and page/open-result', () => {
    it('checks the capture, then opens the small window', async () => {
      const { handlers, offscreen } = setup();
      const reply = await call(handlers, MSG.PAGE_OPEN_WINDOW, { sessionId: SESSION_ID });
      assert.deepEqual(reply, {});
      assert.deepEqual(offscreen.sent, [
        { type: MSG.OFF_OUTPUT_INFO, fields: { sessionId: SESSION_ID, tabId: 7, documentId: DOCUMENT_ID } },
      ]);
      assert.deepEqual(fake.argsOf('windows.create'), [
        [{ url: `${RESULT_URL}#${SESSION_ID}&window`, type: 'popup', width: 420, height: 560, focused: true }],
      ]);
      assert.deepEqual(RESULT_WINDOW, { width: 420, height: 560 });
      assert.equal(fake.argsOf('tabs.create').length, 0);
    });

    it('opens nothing for a capture that is not the one of this page', async () => {
      const { handlers, offscreen } = setup();
      offscreen.errors[MSG.OFF_OUTPUT_INFO] = new SpoolError(ERR.CAPTURE_EXPIRED, 'This capture has expired. Capture again.');
      await assert.rejects(call(handlers, MSG.PAGE_OPEN_WINDOW, { sessionId: SESSION_ID }), spoolError(ERR.CAPTURE_EXPIRED));
      assert.equal(fake.argsOf('windows.create').length, 0);
    });

    it('a window that cannot open: E_INTERNAL with a plain message', async () => {
      fake.behavior.windowsCreate = async () => {
        throw new Error('no window');
      };
      const { handlers } = setup();
      await assert.rejects(
        call(handlers, MSG.PAGE_OPEN_WINDOW, { sessionId: SESSION_ID }),
        spoolError(ERR.INTERNAL, 'Could not open the capture page. Try again.'),
      );
    });

    it('page/open-result opens the tab with the same address format', async () => {
      const { handlers } = setup();
      await call(handlers, MSG.PAGE_OPEN_RESULT, { sessionId: SESSION_ID });
      assert.equal(/** @type {any} */ (fake.argsOf('tabs.create')[0]?.[0]).url, `${RESULT_URL}#${SESSION_ID}`);
    });
  });

  describe('page/shelf-open', () => {
    it('opens the capture of the token as a tab or a window; the page never gets the session id', async () => {
      for (const view of /** @type {const} */ (['page', 'window'])) {
        fake.calls.length = 0;
        const { handlers, offscreen } = setup();
        offscreen.replies[MSG.OFF_SHELF_INFO] = { ok: true, summary: summary() };
        const reply = await call(handlers, MSG.PAGE_SHELF_OPEN, { token: TOKEN, view }, contentSender({ tabId: 12, windowId: 2, index: 0 }));
        assert.deepEqual(reply, {});
        assert.ok(!JSON.stringify(reply).includes(SESSION_ID));
        assert.deepEqual(offscreen.sent, [
          { type: MSG.OFF_SHELF_INFO, fields: { token: TOKEN, tabId: 12, documentId: DOCUMENT_ID } },
        ]);
        if (view === 'page') {
          assert.deepEqual(fake.argsOf('tabs.create'), [
            [{ url: `${RESULT_URL}#${SESSION_ID}`, windowId: 2, index: 1, openerTabId: 12 }],
          ]);
        } else {
          assert.equal(/** @type {any} */ (fake.argsOf('windows.create')[0]?.[0]).url, `${RESULT_URL}#${SESSION_ID}&window`);
        }
      }
    });

    it('no capture: "Nothing to paste yet…", and nothing opens', async () => {
      const { handlers, offscreen } = setup();
      offscreen.replies[MSG.OFF_SHELF_INFO] = { ok: true, summary: null };
      const nothing = spoolError(ERR.SESSION_NOT_FOUND, 'Nothing to paste yet. Press Alt+Shift+S to spool a page.');
      await assert.rejects(call(handlers, MSG.PAGE_SHELF_OPEN, { token: TOKEN, view: 'page' }), nothing);
      offscreen.exists = false;
      await assert.rejects(call(handlers, MSG.PAGE_SHELF_OPEN, { token: TOKEN, view: 'window' }), nothing);
      assert.equal(fake.argsOf('tabs.create').length + fake.argsOf('windows.create').length, 0);
    });

    it('passes on a refusal of the token (replaced, expired, another document)', async () => {
      const { handlers, offscreen } = setup();
      offscreen.errors[MSG.OFF_SHELF_INFO] = new SpoolError(ERR.CAPTURE_REPLACED, 'A newer capture exists. Press Alt+Shift+V again.');
      await assert.rejects(call(handlers, MSG.PAGE_SHELF_OPEN, { token: TOKEN, view: 'page' }), spoolError(ERR.CAPTURE_REPLACED));
    });

    it('a tab that cannot open: E_INTERNAL', async () => {
      fake.behavior.tabsCreate = async () => {
        throw new Error('no tab');
      };
      const { handlers, offscreen } = setup();
      offscreen.replies[MSG.OFF_SHELF_INFO] = { ok: true, summary: summary() };
      await assert.rejects(
        call(handlers, MSG.PAGE_SHELF_OPEN, { token: TOKEN, view: 'page' }),
        spoolError(ERR.INTERNAL, 'Could not open the capture page. Try again.'),
      );
    });
  });

  describe('page/drop-frame', () => {
    it('asks the offscreen document with the tab and the document of the sender', async () => {
      const { handlers, offscreen } = setup();
      offscreen.replies[MSG.OFF_DROP_FRAME] = { ok: true, dropped: true };
      assert.deepEqual(await call(handlers, MSG.PAGE_DROP_FRAME, { sessionId: SESSION_ID, index: 3 }), { dropped: true });
      assert.deepEqual(offscreen.sent, [
        { type: MSG.OFF_DROP_FRAME, fields: { sessionId: SESSION_ID, tabId: 7, index: 3, documentId: DOCUMENT_ID } },
      ]);
      offscreen.replies[MSG.OFF_DROP_FRAME] = { ok: true, dropped: 'yes' };
      assert.deepEqual(await call(handlers, MSG.PAGE_DROP_FRAME, { sessionId: SESSION_ID, index: 3 }), { dropped: false });
    });

    it('no offscreen document: { dropped: false }, and it creates none', async () => {
      const { handlers, offscreen } = setup();
      offscreen.exists = false;
      assert.deepEqual(await call(handlers, MSG.PAGE_DROP_FRAME, { sessionId: SESSION_ID, index: 0 }), { dropped: false });
      assert.deepEqual(offscreen.sent, []);
    });
  });

  describe('the clipboard fallbacks', () => {
    it('page/clipboard-fallback writes the item that the page names (a tile or the full image)', async () => {
      for (const item of /** @type {const} */ ([0, 5, 'full'])) {
        const { handlers, offscreen, written } = setup();
        offscreen.replies[MSG.OFF_GET_OUTPUT] = { ok: true, pngBase64: `png-${item}` };
        assert.deepEqual(await call(handlers, MSG.PAGE_CLIPBOARD_FALLBACK, { sessionId: SESSION_ID, item }), { copied: true });
        assert.deepEqual(offscreen.sent[0]?.fields, { sessionId: SESSION_ID, tabId: 7, item, documentId: DOCUMENT_ID });
        assert.deepEqual(written, [`png-${item}`]);
      }
    });

    it('page/shelf-clipboard-fallback writes the output of the capture of the token', async () => {
      const { handlers, offscreen, written } = setup();
      offscreen.replies[MSG.OFF_SHELF_GET] = { ok: true, pngBase64: 'tile-png' };
      assert.deepEqual(await call(handlers, MSG.PAGE_SHELF_CLIPBOARD_FALLBACK, { token: TOKEN, item: 2 }), { copied: true });
      assert.deepEqual(offscreen.sent, [
        { type: MSG.OFF_SHELF_GET, fields: { token: TOKEN, tabId: 7, item: 2, documentId: DOCUMENT_ID } },
      ]);
      assert.deepEqual(written, ['tile-png']);
    });

    it('copied false when the worker clipboard fails or the output cannot travel', async () => {
      const failing = setup({ clipboard: async () => false });
      failing.offscreen.replies[MSG.OFF_SHELF_GET] = { ok: true, pngBase64: 'x' };
      assert.deepEqual(await call(failing.handlers, MSG.PAGE_SHELF_CLIPBOARD_FALLBACK, { token: TOKEN, item: 0 }), { copied: false });
      const big = setup();
      big.offscreen.errors[MSG.OFF_SHELF_GET] = new SpoolError(ERR.SESSION_TOO_LARGE, 'too large');
      assert.deepEqual(await call(big.handlers, MSG.PAGE_SHELF_CLIPBOARD_FALLBACK, { token: TOKEN, item: 0 }), { copied: false });
      assert.deepEqual(big.written, []);
    });

    it('passes on why the capture is gone, and "nothing yet" without an offscreen document', async () => {
      const { handlers, offscreen } = setup();
      offscreen.errors[MSG.OFF_GET_OUTPUT] = new SpoolError(ERR.CAPTURE_REPLACED, 'A newer capture replaced this one.');
      await assert.rejects(
        call(handlers, MSG.PAGE_CLIPBOARD_FALLBACK, { sessionId: SESSION_ID, item: 1 }),
        spoolError(ERR.CAPTURE_REPLACED),
      );
      offscreen.exists = false;
      await assert.rejects(
        call(handlers, MSG.PAGE_SHELF_CLIPBOARD_FALLBACK, { token: TOKEN, item: 1 }),
        spoolError(ERR.SESSION_NOT_FOUND, 'Nothing to paste yet. Press Alt+Shift+S to spool a page.'),
      );
    });
  });

  describe('the document of the sender', () => {
    it('refuses a page sender without a documentId, and sends nothing', async () => {
      const { handlers, offscreen } = setup();
      const noDocument = contentSender({ documentId: null });
      for (const [type, fields] of /** @type {const} */ ([
        [MSG.PAGE_SESSION_OPEN, { sessionId: SESSION_ID, title: 't' }],
        [MSG.PAGE_CAPTURE_FRAME, { sessionId: SESSION_ID, meta: { direction: 'initial', viewport: { width: 10, height: 10 }, rect: { x: 0, y: 0, width: 5, height: 5 }, contentY: 0 } }],
        [MSG.PAGE_FINISH, { sessionId: SESSION_ID }],
        [MSG.PAGE_CANCEL, { sessionId: SESSION_ID }],
        [MSG.PAGE_GET_TILE, { sessionId: SESSION_ID, index: 0 }],
        [MSG.PAGE_GET_CLIPBOARD, { sessionId: SESSION_ID }],
        [MSG.PAGE_CLIPBOARD_FALLBACK, { sessionId: SESSION_ID, item: 0 }],
        [MSG.PAGE_SAVE, { sessionId: SESSION_ID }],
        [MSG.PAGE_OPEN_RESULT, { sessionId: SESSION_ID }],
        [MSG.PAGE_OPEN_WINDOW, { sessionId: SESSION_ID }],
        [MSG.PAGE_SHOW_IN_FOLDER, { sessionId: SESSION_ID }],
        [MSG.PAGE_DROP_FRAME, { sessionId: SESSION_ID, index: 0 }],
        [MSG.PAGE_SHELF_INFO, { token: TOKEN }],
        [MSG.PAGE_SHELF_GET, { token: TOKEN, item: 0 }],
        [MSG.PAGE_SHELF_OPEN, { token: TOKEN, view: 'page' }],
        [MSG.PAGE_SHELF_CLIPBOARD_FALLBACK, { token: TOKEN, item: 0 }],
      ])) {
        await assert.rejects(call(handlers, type, fields, noDocument), spoolError(ERR.FORBIDDEN_SENDER), type);
      }
      assert.deepEqual(offscreen.sent, []);
      const bad = contentSender({ documentId: 'not-a-document-id' });
      await assert.rejects(call(handlers, MSG.PAGE_GET_TILE, { sessionId: SESSION_ID, index: 0 }, bad), spoolError(ERR.FORBIDDEN_SENDER));
    });

    it('page/open-options needs no document (it reaches no capture)', async () => {
      const { handlers } = setup();
      assert.deepEqual(await call(handlers, MSG.PAGE_OPEN_OPTIONS, { section: 'save' }, contentSender({ documentId: null })), {});
    });
  });

  describe('page/finish', () => {
    it('neither asks the first-save question nor marks a teaching toast', async () => {
      const source = await readFile(new URL('../../src/sw/handlers.js', import.meta.url), 'utf8');
      assert.equal(/first-save|teach/.test(source), false, 'grep "first-save\\|teach" src/sw/handlers.js is empty');
      const { handlers, offscreen } = setup();
      offscreen.replies[MSG.OFF_FINALIZE] = { ok: true, summary: summary() };
      const reply = await call(handlers, MSG.PAGE_FINISH, { sessionId: SESSION_ID });
      assert.deepEqual(reply, { summary: summary() });
    });
  });
});
