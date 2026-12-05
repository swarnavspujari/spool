// @ts-check
/**
 * The version 2 handlers of the offscreen document (docs/contracts.md sections 3, 7 and 8):
 *  - `offscreen/save-output` and `offscreen/last-save`: a save of the last capture that the user
 *    asked for (every file once; one item alone);
 *  - why a capture is gone: E_CAPTURE_REPLACED and E_CAPTURE_EXPIRED, for sessions and tokens;
 *  - the binding to the document of the page (`documentId`), and the capture page that it does
 *    not touch.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createOffscreenHandler } from '../../src/offscreen/handlers.js';
import { MAX_ENDED, createLastCapture } from '../../src/offscreen/last-capture.js';
import { createShelfTokens } from '../../src/offscreen/shelf-tokens.js';
import { ERR, MSG, SpoolError } from '../../src/shared/protocol.js';

const SESSION_A = '11111111-1111-4111-8111-111111111111';
const SESSION_B = '22222222-2222-4222-8222-222222222222';
const TOKEN = '0c9d6a52-7b1e-4f3a-9a40-2d8e5b7c1f66';
const DOC = '0123456789ABCDEF0123456789ABCDEF';
const OTHER_DOC = 'FEDCBA9876543210FEDCBA9876543210';
const TAB = 7;

/** @param {unknown} e @param {string} code @param {string} [message] */
function isSpoolError(e, code, message) {
  assert.ok(e instanceof SpoolError, `expected SpoolError, got ${String(e)}`);
  assert.equal(e.code, code);
  if (message !== undefined) assert.equal(e.message, message);
  return true;
}

/** @param {string} sessionId @param {Record<string, unknown>} [save] @returns {any} */
function summaryOf(sessionId, save = { location: 'none', label: 'Not saved', files: 0, needsPermission: false }) {
  return {
    sessionId,
    title: 'Inbox',
    createdAt: 1_760_000_000_000,
    tileCount: 3,
    fitsOneImage: false,
    save,
    warnings: ['a warning'],
  };
}

/**
 * The offscreen handler with the real last capture and tokens, a manual capture timer and a fake
 * saver that records its requests.
 * @param {{ saveResult?: Record<string, unknown>, holdSave?: boolean, documentOf?: (id: string) => string | undefined }} [o]
 */
function setup(o = {}) {
  /** @type {(() => void) | null} */
  let fire = null;
  const last = createLastCapture({
    setTimer: (fn) => {
      fire = fn;
      return 1;
    },
    clearTimer: () => {
      fire = null;
    },
    ...(o.documentOf ? { documentOf: o.documentOf } : {}),
  });
  const clock = { now: 1_000 };
  const tokens = createShelfTokens({ now: () => clock.now });
  /** @type {any[]} */
  const saves = [];
  /** @type {(() => void)[]} */
  const releases = [];
  const saver = {
    /** @param {any} request @returns {Promise<any>} */
    async save(request) {
      saves.push(request);
      if (o.holdSave) await new Promise((resolve) => releases.push(() => resolve(undefined)));
      return {
        save: o.saveResult ?? { location: 'downloads', label: 'Downloads/Spool', files: 4, needsPermission: false },
        warnings: [],
      };
    },
  };
  /** @type {string[]} */
  const finalized = [];
  /** @type {Map<string, { tabId: number, documentId?: string }>} */
  const sessions = new Map();
  const store = /** @type {any} */ ({
    ping: () => ({ sessions: sessions.size }),
    /** @param {string} id @param {number} tabId @param {string} [documentId] */
    stateOf(id, tabId, documentId) {
      const s = sessions.get(id);
      if (!s || s.tabId !== tabId) return null;
      if (s.documentId !== undefined && documentId !== undefined && s.documentId !== documentId) return null;
      return 'finished';
    },
  });
  const finalizer = /** @type {any} */ ({
    /** @param {{ sessionId: string }} r */
    async finalize(r) {
      finalized.push(r.sessionId);
      return summaryOf(r.sessionId);
    },
  });
  const handle = createOffscreenHandler({
    store,
    last,
    tokens,
    finalizer,
    saver,
    blobToBase64: async (b) => `b64:${b.size}`,
  });
  /**
   * @param {string} sessionId
   * @param {{ tabId?: number, documentId?: string, save?: Record<string, unknown> }} [k]
   */
  function keep(sessionId, k = {}) {
    last.set({
      sessionId,
      tabId: k.tabId ?? TAB,
      ...(k.documentId === undefined ? {} : { documentId: k.documentId }),
      summary: summaryOf(sessionId, k.save),
      tiles: [new Blob(['a']), new Blob(['bb']), new Blob(['ccc'])],
      full: new Blob(['full image']),
    });
  }
  return {
    handle,
    last,
    tokens,
    clock,
    saves,
    releases,
    finalized,
    sessions,
    keep,
    expire() {
      assert.ok(fire, 'a timer is set');
      fire();
    },
  };
}

const SAVE_FIELDS = { saveTiles: true, saveFull: true, folderName: 'Spool' };

// ---------------------------------------------------------------------------------------------
// Saves that the user asks for
// ---------------------------------------------------------------------------------------------

describe('offscreen/save-output and offscreen/last-save', () => {
  it('saves every file of the last capture and keeps the result in the summary', async () => {
    const s = setup();
    s.keep(SESSION_A, { documentId: DOC });
    const reply = await s.handle(MSG.OFF_SAVE_OUTPUT, { sessionId: SESSION_A, tabId: TAB, documentId: DOC, ...SAVE_FIELDS });
    assert.deepEqual(reply, { save: { location: 'downloads', label: 'Downloads/Spool', files: 4, needsPermission: false } });
    assert.equal(s.saves.length, 1);
    const [request] = s.saves;
    assert.equal(request.only, undefined, 'every file');
    assert.equal(request.autoSave, undefined, 'a save the user asked for');
    assert.equal(request.title, 'Inbox');
    assert.equal(request.tileCount, 3);
    assert.equal(request.fitsOneImage, false);
    assert.deepEqual(request.date, new Date(1_760_000_000_000));
    assert.equal(request.tiles.length, 3);
    assert.equal(request.full.size, 10);
    assert.deepEqual([request.saveTiles, request.saveFull, request.folderName], [true, true, 'Spool']);
    const summary = s.last.latest()?.summary;
    assert.deepEqual(summary?.save, reply.save);
    assert.deepEqual(summary?.warnings, ['a warning'], 'the rest of the summary stays');
  });

  it('each save of every file that the user asks for runs the saver: a "saved" summary is not trusted', async () => {
    // The user may have deleted the files since. The saver checks the folder (and writes only
    // what is gone) or downloads again; the handler never answers from the summary.
    const s = setup();
    s.keep(SESSION_A);
    const first = await s.handle(MSG.OFF_SAVE_OUTPUT, { sessionId: SESSION_A, tabId: TAB, documentId: DOC, ...SAVE_FIELDS });
    const second = await s.handle(MSG.OFF_SAVE_OUTPUT, { sessionId: SESSION_A, tabId: TAB, documentId: DOC, ...SAVE_FIELDS });
    const fromPage = await s.handle(MSG.OFF_LAST_SAVE, { sessionId: SESSION_A, item: 'all', ...SAVE_FIELDS });
    assert.equal(s.saves.length, 3, 'the saver runs each time');
    assert.deepEqual(s.saves.map((r) => [r.captureId, r.only]), [
      [SESSION_A, undefined],
      [SESSION_A, undefined],
      [SESSION_A, undefined],
    ], 'one capture: the saver keeps one set (no second set " (2)")');
    assert.deepEqual(second, first);
    assert.deepEqual(fromPage, first);
  });

  it('a capture that auto-save saved is saved again when the user asks, and the summary takes the new answer', async () => {
    const saved = { location: 'folder', label: 'Pictures/Screenshots', files: 4, needsPermission: false };
    // The files are gone and one of them cannot be written now: the summary must not keep "saved".
    const now = {
      location: 'folder',
      label: 'Pictures/Screenshots',
      files: 3,
      needsPermission: false,
      failed: 1,
      error: 'Some files could not be saved.',
    };
    const s = setup({ saveResult: now });
    s.keep(SESSION_A, { save: saved });
    const reply = await s.handle(MSG.OFF_LAST_SAVE, { sessionId: SESSION_A, item: 'all', ...SAVE_FIELDS });
    assert.equal(s.saves.length, 1);
    assert.deepEqual(reply, { save: now });
    assert.deepEqual(s.last.latest()?.summary.save, now);
  });

  it('a second request while a save runs joins it (one save at a time per capture)', async () => {
    const s = setup({ holdSave: true });
    s.keep(SESSION_A);
    const a = s.handle(MSG.OFF_SAVE_OUTPUT, { sessionId: SESSION_A, tabId: TAB, documentId: DOC, ...SAVE_FIELDS });
    const b = s.handle(MSG.OFF_LAST_SAVE, { sessionId: SESSION_A, item: 'all', ...SAVE_FIELDS });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(s.saves.length, 1);
    s.releases.forEach((release) => release());
    assert.deepEqual(await a, await b);
    assert.equal(s.saves.length, 1);
  });

  it('a save that did not write every file can be tried again', async () => {
    for (const save of [
      { location: 'none', label: 'Not saved', files: 0, needsPermission: true, folderLabel: 'Pictures/Screenshots' },
      { location: 'folder', label: 'Pictures', files: 2, needsPermission: false, failed: 2, error: 'Some files could not be saved.' },
    ]) {
      const s = setup({ saveResult: save });
      s.keep(SESSION_A);
      assert.deepEqual(await s.handle(MSG.OFF_LAST_SAVE, { sessionId: SESSION_A, item: 'all', ...SAVE_FIELDS }), { save });
      assert.deepEqual(s.last.latest()?.summary.save, save);
      await s.handle(MSG.OFF_LAST_SAVE, { sessionId: SESSION_A, item: 'all', ...SAVE_FIELDS });
      assert.equal(s.saves.length, 2);
    }
  });

  it('one item is saved alone and does not change the summary', async () => {
    const s = setup();
    s.keep(SESSION_A);
    const before = s.last.latest()?.summary.save;
    for (const item of /** @type {const} */ (['full', 2])) {
      const reply = await s.handle(MSG.OFF_LAST_SAVE, { sessionId: SESSION_A, item, ...SAVE_FIELDS });
      assert.equal(reply.save && /** @type {any} */ (reply.save).files, 4);
    }
    assert.deepEqual(s.saves.map((r) => r.only), ['full', 2]);
    // Each save names the capture: the saver keeps its files in one set (one folder, no repeats).
    assert.deepEqual(s.saves.map((r) => r.captureId), [SESSION_A, SESSION_A]);
    assert.deepEqual(s.last.latest()?.summary.save, before);
  });

  it('a capture that ended during the save keeps no summary of it', async () => {
    const s = setup({ holdSave: true });
    s.keep(SESSION_A);
    const pending = s.handle(MSG.OFF_LAST_SAVE, { sessionId: SESSION_A, item: 'all', ...SAVE_FIELDS });
    await new Promise((resolve) => setImmediate(resolve));
    s.keep(SESSION_B);
    s.releases.forEach((release) => release());
    await pending;
    assert.equal(s.last.latest()?.summary.sessionId, SESSION_B);
    assert.equal(s.last.latest()?.summary.save.location, 'none', 'B is untouched');
  });

  it('save-output answers only the tab and the document of the capture', async () => {
    const s = setup();
    s.keep(SESSION_A, { documentId: DOC });
    for (const fields of [
      { tabId: TAB + 1, documentId: DOC },
      { tabId: TAB, documentId: OTHER_DOC },
    ]) {
      await assert.rejects(s.handle(MSG.OFF_SAVE_OUTPUT, { sessionId: SESSION_A, ...fields, ...SAVE_FIELDS }), (e) =>
        isSpoolError(e, ERR.SESSION_NOT_FOUND),
      );
    }
    assert.equal(s.saves.length, 0);
  });

  it('a save of a capture that is gone says why', async () => {
    const s = setup();
    s.keep(SESSION_A);
    s.keep(SESSION_B);
    await assert.rejects(
      s.handle(MSG.OFF_SAVE_OUTPUT, { sessionId: SESSION_A, tabId: TAB, documentId: DOC, ...SAVE_FIELDS }),
      (e) => isSpoolError(e, ERR.CAPTURE_REPLACED),
    );
    await assert.rejects(s.handle(MSG.OFF_LAST_SAVE, { sessionId: SESSION_A, item: 'all', ...SAVE_FIELDS }), (e) =>
      isSpoolError(e, ERR.CAPTURE_REPLACED),
    );
  });

  it('fails with E_INTERNAL when the handler has no saver', async () => {
    const last = createLastCapture({ setTimer: () => 0, clearTimer: () => {} });
    const handle = createOffscreenHandler({
      store: /** @type {any} */ ({}),
      last,
      tokens: createShelfTokens(),
      finalizer: /** @type {any} */ ({}),
    });
    last.set({ sessionId: SESSION_A, tabId: TAB, summary: summaryOf(SESSION_A), tiles: [], full: null });
    await assert.rejects(handle(MSG.OFF_LAST_SAVE, { sessionId: SESSION_A, item: 'all', ...SAVE_FIELDS }), (e) =>
      isSpoolError(e, ERR.INTERNAL),
    );
  });
});

// ---------------------------------------------------------------------------------------------
// Why a capture is gone
// ---------------------------------------------------------------------------------------------

describe('why a capture is gone', () => {
  it('a replaced capture says E_CAPTURE_REPLACED', async () => {
    const s = setup();
    s.keep(SESSION_A);
    s.keep(SESSION_B);
    const replaced = (/** @type {unknown} */ e) =>
      isSpoolError(e, ERR.CAPTURE_REPLACED, 'A newer capture replaced this one.');
    await assert.rejects(s.handle(MSG.OFF_GET_OUTPUT, { sessionId: SESSION_A, tabId: TAB, item: 0, documentId: DOC }), replaced);
    await assert.rejects(s.handle(MSG.OFF_OUTPUT_INFO, { sessionId: SESSION_A, tabId: TAB, documentId: DOC }), replaced);
    // The capture page hears the same.
    await assert.rejects(s.handle(MSG.OFF_LAST_INFO, { sessionId: SESSION_A }), replaced);
    assert.equal(s.last.reasonOf(SESSION_A), 'replaced');
  });

  it('clear("replaced") (a new capture starts to finalize) also says replaced', () => {
    const s = setup();
    s.keep(SESSION_A);
    s.last.clear('replaced');
    assert.throws(() => s.last.require(SESSION_A, TAB), (e) => isSpoolError(e, ERR.CAPTURE_REPLACED));
  });

  it('an expired capture says E_CAPTURE_EXPIRED', async () => {
    const timed = setup();
    timed.keep(SESSION_A);
    timed.expire(); // 60 minutes passed.
    await assert.rejects(
      timed.handle(MSG.OFF_GET_OUTPUT, { sessionId: SESSION_A, tabId: TAB, item: 'full', documentId: DOC }),
      (e) => isSpoolError(e, ERR.CAPTURE_EXPIRED, 'This capture has expired. Capture again.'),
    );
    const memory = setup();
    memory.keep(SESSION_A);
    memory.last.clear('expired'); // A new frame needed the memory.
    await assert.rejects(memory.handle(MSG.OFF_LAST_GET, { sessionId: SESSION_A, item: 0 }), (e) =>
      isSpoolError(e, ERR.CAPTURE_EXPIRED),
    );
  });

  it('a clear without a reason, and an unknown id, say E_SESSION_NOT_FOUND', () => {
    const s = setup();
    s.keep(SESSION_A);
    s.last.clear();
    assert.throws(() => s.last.require(SESSION_A), (e) => isSpoolError(e, ERR.SESSION_NOT_FOUND));
    assert.throws(() => s.last.require(SESSION_B), (e) => isSpoolError(e, ERR.SESSION_NOT_FOUND));
    assert.equal(s.last.reasonOf(SESSION_A), null);
  });

  it(`remembers the reasons of the last ${MAX_ENDED} captures only (ids, not data)`, () => {
    const s = setup();
    const ids = Array.from({ length: MAX_ENDED + 2 }, (_, i) => `${String(i).padStart(8, '0')}-1111-4111-8111-111111111111`);
    for (const id of ids) s.keep(id);
    s.keep(SESSION_A);
    assert.equal(s.last.reasonOf(ids[0] ?? ''), null, 'the oldest is forgotten');
    assert.equal(s.last.reasonOf(ids[1] ?? ''), null);
    for (const id of ids.slice(2)) assert.equal(s.last.reasonOf(id), 'replaced');
  });

  it('tells the reason only to the tab (and document) that owned the capture', () => {
    const s = setup();
    s.keep(SESSION_A, { documentId: DOC });
    s.keep(SESSION_B);
    assert.throws(() => s.last.require(SESSION_A, TAB + 1), (e) => isSpoolError(e, ERR.SESSION_NOT_FOUND));
    assert.throws(() => s.last.require(SESSION_A, TAB, OTHER_DOC), (e) => isSpoolError(e, ERR.SESSION_NOT_FOUND));
    assert.throws(() => s.last.require(SESSION_A, TAB, DOC), (e) => isSpoolError(e, ERR.CAPTURE_REPLACED));
  });

  it('a capture that is set again after it ended is the current one, not ended', () => {
    const s = setup();
    s.keep(SESSION_A);
    s.keep(SESSION_B);
    s.keep(SESSION_A);
    assert.equal(s.last.require(SESSION_A).sessionId, SESSION_A);
    assert.equal(s.last.reasonOf(SESSION_A), null);
  });

  it('a shelf token whose capture was replaced, or ended, says so', async () => {
    const replaced = setup();
    replaced.keep(SESSION_A);
    await replaced.handle(MSG.OFF_SHELF_GRANT, { token: TOKEN, tabId: 3, documentId: DOC });
    replaced.last.clear('replaced'); // The next capture is building: nothing is the last one now.
    await assert.rejects(replaced.handle(MSG.OFF_SHELF_INFO, { token: TOKEN, tabId: 3, documentId: DOC }), (e) =>
      isSpoolError(e, ERR.CAPTURE_REPLACED, 'A newer capture exists. Press Alt+Shift+V again.'),
    );
    const ended = setup();
    ended.keep(SESSION_A);
    await ended.handle(MSG.OFF_SHELF_GRANT, { token: TOKEN, tabId: 3, documentId: DOC });
    ended.expire();
    await assert.rejects(ended.handle(MSG.OFF_SHELF_GET, { token: TOKEN, tabId: 3, item: 0, documentId: DOC }), (e) =>
      isSpoolError(e, ERR.CAPTURE_EXPIRED, 'This capture has expired here. Press Alt+Shift+V again.'),
    );
  });
});

// ---------------------------------------------------------------------------------------------
// The document of the page
// ---------------------------------------------------------------------------------------------

describe('the binding to the document of the page', () => {
  it('a request from another document of the tab is refused', async () => {
    const s = setup();
    s.keep(SESSION_A, { documentId: DOC });
    const other = { sessionId: SESSION_A, tabId: TAB, documentId: OTHER_DOC };
    const anotherTab = { sessionId: SESSION_A, tabId: TAB + 1, documentId: DOC };
    for (const [type, extra] of /** @type {const} */ ([
      [MSG.OFF_OUTPUT_INFO, {}],
      [MSG.OFF_GET_OUTPUT, { item: 0 }],
      [MSG.OFF_SAVE_OUTPUT, SAVE_FIELDS],
      [MSG.OFF_FINALIZE, { autoSave: false, ...SAVE_FIELDS }],
    ])) {
      // The same error as for another tab, so the page learns nothing.
      /** @type {unknown} */
      let fromOtherTab;
      await s.handle(type, { ...anotherTab, ...extra }).catch((e) => {
        fromOtherTab = e;
      });
      await assert.rejects(s.handle(type, { ...other, ...extra }), (e) => {
        isSpoolError(e, ERR.SESSION_NOT_FOUND);
        assert.ok(fromOtherTab instanceof SpoolError, type);
        assert.equal(/** @type {SpoolError} */ (e).message, fromOtherTab.message, type);
        return true;
      });
    }
    assert.deepEqual(s.finalized, [], 'finalize did not run for the other document');
    assert.deepEqual(await s.handle(MSG.OFF_GET_OUTPUT, { ...other, documentId: DOC, item: 1 }), { pngBase64: 'b64:2' });
  });

  it('refuses a finalize of a session that another document of the tab opened', async () => {
    const s = setup();
    s.sessions.set(SESSION_A, { tabId: TAB, documentId: DOC });
    await assert.rejects(
      s.handle(MSG.OFF_FINALIZE, { sessionId: SESSION_A, tabId: TAB, documentId: OTHER_DOC, autoSave: false, ...SAVE_FIELDS }),
      (e) => isSpoolError(e, ERR.SESSION_NOT_FOUND),
    );
    assert.deepEqual(s.finalized, []);
    await s.handle(MSG.OFF_FINALIZE, { sessionId: SESSION_A, tabId: TAB, documentId: DOC, autoSave: false, ...SAVE_FIELDS });
    assert.deepEqual(s.finalized, [SESSION_A]);
  });

  it('a shelf token serves only the document that got it, with the error of another tab', async () => {
    const s = setup();
    s.keep(SESSION_A);
    await s.handle(MSG.OFF_SHELF_GRANT, { token: TOKEN, tabId: 3, documentId: DOC });
    for (const fields of [
      { token: TOKEN, tabId: 3, documentId: OTHER_DOC },
      { token: TOKEN, tabId: 4, documentId: DOC },
    ]) {
      await assert.rejects(s.handle(MSG.OFF_SHELF_INFO, fields), (e) =>
        isSpoolError(e, ERR.FORBIDDEN_SENDER, 'Sender not allowed.'),
      );
      await assert.rejects(s.handle(MSG.OFF_SHELF_GET, { ...fields, item: 0 }), (e) =>
        isSpoolError(e, ERR.FORBIDDEN_SENDER),
      );
    }
    const served = await s.handle(MSG.OFF_SHELF_INFO, { token: TOKEN, tabId: 3, documentId: DOC });
    assert.equal(/** @type {any} */ (served.summary).sessionId, SESSION_A);
  });

  it('the capture page is not bound to a document', async () => {
    const s = setup();
    s.keep(SESSION_A, { documentId: DOC });
    assert.equal(/** @type {any} */ ((await s.handle(MSG.OFF_LAST_INFO, { sessionId: SESSION_A })).summary).sessionId, SESSION_A);
    assert.deepEqual(await s.handle(MSG.OFF_LAST_GET, { sessionId: SESSION_A, item: 'full' }), { pngBase64: 'b64:10' });
  });

  it('a capture takes the document of its session when finalize does not name one', () => {
    const s = setup({ documentOf: (id) => (id === SESSION_A ? DOC : undefined) });
    s.keep(SESSION_A); // Like finalize: no documentId in the entry.
    assert.equal(s.last.latest()?.documentId, DOC);
    assert.throws(() => s.last.require(SESSION_A, TAB, OTHER_DOC), (e) => isSpoolError(e, ERR.SESSION_NOT_FOUND));
    assert.equal(s.last.require(SESSION_A, TAB, DOC).sessionId, SESSION_A);
  });

  it('no document recorded, or none asked: no check (callers of version 1)', () => {
    const s = setup();
    s.keep(SESSION_A);
    assert.equal(s.last.require(SESSION_A, TAB, OTHER_DOC).sessionId, SESSION_A);
    s.keep(SESSION_B, { documentId: DOC });
    assert.equal(s.last.require(SESSION_B, TAB).sessionId, SESSION_B);
    const tokens = createShelfTokens({ now: () => 1 });
    tokens.grant(TOKEN, 3, SESSION_B);
    assert.equal(tokens.check(TOKEN, 3, OTHER_DOC), SESSION_B);
    tokens.grant(TOKEN, 3, SESSION_B, DOC);
    assert.equal(tokens.check(TOKEN, 3), SESSION_B);
  });
});
