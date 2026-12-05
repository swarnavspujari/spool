// @ts-check
/**
 * Tests for what the offscreen document and the service worker let a shelf tab read:
 *  - a shelf token is bound to the capture that was the last one when it was granted;
 *  - the shelf tab gets only the summary that it shows.
 * Split out of shelf-isolation-and-copy-on-done.test.js. Other test files cover the rest of
 * these modules.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createOffscreenHandler } from '../../src/offscreen/handlers.js';
import { createLastCapture } from '../../src/offscreen/last-capture.js';
import { createShelfTokens } from '../../src/offscreen/shelf-tokens.js';
import { SHELF_TOKEN_TTL_MS } from '../../src/shared/constants.js';
import { ERR, MSG, SpoolError } from '../../src/shared/protocol.js';
import { createHandlers } from '../../src/sw/handlers.js';
import { toShelfSummary } from '../../src/sw/summary.js';

const SESSION_A = '11111111-1111-4111-8111-111111111111';
const SESSION_B = '22222222-2222-4222-8222-222222222222';
const TOKEN = '0c9d6a52-7b1e-4f3a-9a40-2d8e5b7c1f66';
const TOKEN_2 = '9a7e1d34-2c58-4e0b-8f63-1b4d7a9c2e05';
const PNG_BASE64 = 'iVBORw0KGgo=';

const NEWER = 'A newer capture exists. Press Alt+Shift+V again.';
const ENDED = 'This capture has expired here. Press Alt+Shift+V again.';
const NOTHING = 'Nothing to paste yet. Press Alt+Shift+S to spool a page.';

/** @param {unknown} e @param {string} code @param {string} [message] */
function isSpoolError(e, code, message) {
  assert.ok(e instanceof SpoolError, `expected SpoolError, got ${String(e)}`);
  assert.equal(e.code, code);
  if (message !== undefined) assert.equal(e.message, message);
  return true;
}

// ---------------------------------------------------------------------------------------------
// A shelf token is bound to a capture
// ---------------------------------------------------------------------------------------------

/**
 * The offscreen handler with the real last capture and the real tokens. The capture timer is
 * manual: `expire()` runs it, like the 60 minutes that pass.
 */
function offscreenSetup() {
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
  });
  /** @type {{ now: number }} */
  const clock = { now: 1_000 };
  const tokens = createShelfTokens({ now: () => clock.now });
  const store = /** @type {any} */ ({ ping: () => ({ sessions: 0 }), dropTab: () => ({ remaining: 0 }) });
  const finalizer = /** @type {any} */ ({ finalize: async () => ({}) });
  /** The bytes are `b64:<size>`, so a test sees which capture a tile came from. */
  const handle = createOffscreenHandler({
    store,
    last,
    tokens,
    finalizer,
    blobToBase64: async (blob) => `b64:${blob.size}`,
  });
  return {
    handle,
    last,
    tokens,
    clock,
    expire() {
      assert.ok(fire, 'a timer is set');
      fire();
    },
  };
}

/**
 * Keeps a capture. The tiles of a capture have the sizes `base`, `base + 1`, `base + 2`.
 * @param {ReturnType<typeof offscreenSetup>} s
 * @param {string} sessionId
 * @param {number} base
 * @param {number} [tabId]
 */
function keep(s, sessionId, base, tabId = 7) {
  s.last.set({
    sessionId,
    tabId,
    summary: /** @type {any} */ ({ sessionId, marker: `summary of ${sessionId}` }),
    tiles: [0, 1, 2].map((i) => new Blob([new Uint8Array(base + i)])),
    full: new Blob([new Uint8Array(base * 10)]),
  });
}

describe('shelf tokens are bound to a capture', () => {
  it('serves the capture that was the last one when the token was granted', async () => {
    const s = offscreenSetup();
    keep(s, SESSION_A, 10);
    await s.handle(MSG.OFF_SHELF_GRANT, { token: TOKEN, tabId: 3 });
    assert.deepEqual(await s.handle(MSG.OFF_SHELF_INFO, { token: TOKEN, tabId: 3 }), {
      summary: { sessionId: SESSION_A, marker: `summary of ${SESSION_A}` },
    });
    assert.deepEqual(await s.handle(MSG.OFF_SHELF_GET, { token: TOKEN, tabId: 3, item: 2 }), {
      pngBase64: 'b64:12',
    });
    assert.deepEqual(await s.handle(MSG.OFF_SHELF_GET, { token: TOKEN, tabId: 3, item: 'full' }), {
      pngBase64: 'b64:100',
    });
  });

  it('refuses every read once a newer capture exists', async () => {
    const s = offscreenSetup();
    keep(s, SESSION_A, 10, 7);
    await s.handle(MSG.OFF_SHELF_GRANT, { token: TOKEN, tabId: 3 });
    // The shelf of tab 3 shows capture A. In tab 8 the user captures a confidential page B.
    keep(s, SESSION_B, 50, 8);
    const tab = { token: TOKEN, tabId: 3 };
    await assert.rejects(s.handle(MSG.OFF_SHELF_INFO, tab), (e) =>
      isSpoolError(e, ERR.CAPTURE_REPLACED, NEWER),
    );
    // Insert reads all tiles, a chip reads one, and Copy full image reads the full image.
    for (const item of /** @type {const} */ ([0, 1, 2, 3, 'full'])) {
      await assert.rejects(s.handle(MSG.OFF_SHELF_GET, { ...tab, item }), (e) =>
        isSpoolError(e, ERR.CAPTURE_REPLACED, NEWER),
      );
    }
  });

  it('a newer capture with fewer or more tiles gives the same refusal', async () => {
    const s = offscreenSetup();
    keep(s, SESSION_A, 10);
    await s.handle(MSG.OFF_SHELF_GRANT, { token: TOKEN, tabId: 3 });
    s.last.set({
      sessionId: SESSION_B,
      tabId: 8,
      summary: /** @type {any} */ ({ sessionId: SESSION_B }),
      tiles: [new Blob([new Uint8Array(5)])],
      full: null,
    });
    await assert.rejects(s.handle(MSG.OFF_SHELF_GET, { token: TOKEN, tabId: 3, item: 0 }), (e) =>
      isSpoolError(e, ERR.CAPTURE_REPLACED, NEWER),
    );
    await assert.rejects(s.handle(MSG.OFF_SHELF_GET, { token: TOKEN, tabId: 3, item: 2 }), (e) =>
      isSpoolError(e, ERR.CAPTURE_REPLACED, NEWER),
    );
  });

  it('Alt+Shift+V again (a new token) serves the newer capture, and the old token stays refused', async () => {
    const s = offscreenSetup();
    keep(s, SESSION_A, 10);
    await s.handle(MSG.OFF_SHELF_GRANT, { token: TOKEN, tabId: 3 });
    keep(s, SESSION_B, 50);
    await s.handle(MSG.OFF_SHELF_GRANT, { token: TOKEN_2, tabId: 3 });
    assert.deepEqual(await s.handle(MSG.OFF_SHELF_GET, { token: TOKEN_2, tabId: 3, item: 0 }), {
      pngBase64: 'b64:50',
    });
    // A new token for the same tab ends the old one (the old shelf closes itself).
    await assert.rejects(s.handle(MSG.OFF_SHELF_GET, { token: TOKEN, tabId: 3, item: 0 }), (e) =>
      isSpoolError(e, ERR.SESSION_NOT_FOUND),
    );
  });

  it('a token for another tab is bound to its own grant', async () => {
    const s = offscreenSetup();
    keep(s, SESSION_A, 10);
    await s.handle(MSG.OFF_SHELF_GRANT, { token: TOKEN, tabId: 3 });
    keep(s, SESSION_B, 50);
    await s.handle(MSG.OFF_SHELF_GRANT, { token: TOKEN_2, tabId: 4 });
    // Tab 3 still shows A and is refused. Tab 4 shows B and is served.
    await assert.rejects(s.handle(MSG.OFF_SHELF_GET, { token: TOKEN, tabId: 3, item: 0 }), (e) =>
      isSpoolError(e, ERR.CAPTURE_REPLACED, NEWER),
    );
    assert.deepEqual(await s.handle(MSG.OFF_SHELF_GET, { token: TOKEN_2, tabId: 4, item: 0 }), {
      pngBase64: 'b64:50',
    });
  });

  it('refuses when the capture ended with no newer one (clear and the 60 minute limit)', async () => {
    const cleared = offscreenSetup();
    keep(cleared, SESSION_A, 10);
    await cleared.handle(MSG.OFF_SHELF_GRANT, { token: TOKEN, tabId: 3 });
    cleared.last.clear();
    await assert.rejects(cleared.handle(MSG.OFF_SHELF_INFO, { token: TOKEN, tabId: 3 }), (e) =>
      isSpoolError(e, ERR.CAPTURE_EXPIRED, ENDED),
    );
    await assert.rejects(
      cleared.handle(MSG.OFF_SHELF_GET, { token: TOKEN, tabId: 3, item: 0 }),
      (e) => isSpoolError(e, ERR.CAPTURE_EXPIRED, ENDED),
    );

    const expired = offscreenSetup();
    keep(expired, SESSION_A, 10);
    await expired.handle(MSG.OFF_SHELF_GRANT, { token: TOKEN, tabId: 3 });
    expired.expire();
    assert.equal(expired.last.has(), false);
    await assert.rejects(expired.handle(MSG.OFF_SHELF_GET, { token: TOKEN, tabId: 3, item: 'full' }), (e) =>
      isSpoolError(e, ERR.CAPTURE_EXPIRED, ENDED),
    );
  });

  it('a token that was granted with no capture serves nothing, also after a capture appears', async () => {
    const s = offscreenSetup();
    await s.handle(MSG.OFF_SHELF_GRANT, { token: TOKEN, tabId: 3 });
    assert.deepEqual(await s.handle(MSG.OFF_SHELF_INFO, { token: TOKEN, tabId: 3 }), { summary: null });
    await assert.rejects(s.handle(MSG.OFF_SHELF_GET, { token: TOKEN, tabId: 3, item: 0 }), (e) =>
      isSpoolError(e, ERR.SESSION_NOT_FOUND, NOTHING),
    );
    keep(s, SESSION_A, 10);
    await assert.rejects(s.handle(MSG.OFF_SHELF_INFO, { token: TOKEN, tabId: 3 }), (e) =>
      isSpoolError(e, ERR.CAPTURE_REPLACED, NEWER),
    );
    await assert.rejects(s.handle(MSG.OFF_SHELF_GET, { token: TOKEN, tabId: 3, item: 0 }), (e) =>
      isSpoolError(e, ERR.CAPTURE_REPLACED, NEWER),
    );
  });

  it('keeps the other rules: another tab, an unknown token and the token time', async () => {
    const s = offscreenSetup();
    keep(s, SESSION_A, 10);
    await s.handle(MSG.OFF_SHELF_GRANT, { token: TOKEN, tabId: 3 });
    await assert.rejects(s.handle(MSG.OFF_SHELF_GET, { token: TOKEN, tabId: 4, item: 0 }), (e) =>
      isSpoolError(e, ERR.FORBIDDEN_SENDER),
    );
    await assert.rejects(s.handle(MSG.OFF_SHELF_GET, { token: TOKEN_2, tabId: 3, item: 0 }), (e) =>
      isSpoolError(e, ERR.SESSION_NOT_FOUND, 'This capture has expired here. Press Alt+Shift+V again.'),
    );
    s.clock.now += SHELF_TOKEN_TTL_MS;
    await assert.rejects(s.handle(MSG.OFF_SHELF_GET, { token: TOKEN, tabId: 3, item: 0 }), (e) =>
      isSpoolError(e, ERR.CAPTURE_EXPIRED, 'This capture has expired here. Press Alt+Shift+V again.'),
    );
    // Another tab still hears only "not allowed" for it.
    await assert.rejects(s.handle(MSG.OFF_SHELF_GET, { token: TOKEN, tabId: 4, item: 0 }), (e) =>
      isSpoolError(e, ERR.FORBIDDEN_SENDER),
    );
  });

  it('the shelf does not read the capture of the page agent or the result page by session', async () => {
    // The session API (get-output) is separate and asks for the session ID and the tab. A token is
    // not a session ID.
    const s = offscreenSetup();
    keep(s, SESSION_A, 10, 3);
    await s.handle(MSG.OFF_SHELF_GRANT, { token: TOKEN, tabId: 3 });
    assert.deepEqual(
      await s.handle(MSG.OFF_GET_OUTPUT, { sessionId: SESSION_A, tabId: 3, item: 0 }),
      { pngBase64: 'b64:10' },
    );
    keep(s, SESSION_B, 50, 3);
    await assert.rejects(
      s.handle(MSG.OFF_GET_OUTPUT, { sessionId: SESSION_A, tabId: 3, item: 0 }),
      (e) => isSpoolError(e, ERR.CAPTURE_REPLACED, 'A newer capture replaced this one.'),
    );
  });
});

describe('createShelfTokens keeps the session of a grant', () => {
  it('check returns the bound session, or null when the grant had none', () => {
    const tokens = createShelfTokens({ now: () => 1 });
    tokens.grant(TOKEN, 3, SESSION_A);
    tokens.grant(TOKEN_2, 4);
    assert.equal(tokens.check(TOKEN, 3), SESSION_A);
    assert.equal(tokens.check(TOKEN_2, 4), null);
    tokens.grant(TOKEN_2, 4, null);
    assert.equal(tokens.check(TOKEN_2, 4), null);
  });

  it('a token that is granted again takes the new session', () => {
    const tokens = createShelfTokens({ now: () => 1 });
    tokens.grant(TOKEN, 3, SESSION_A);
    tokens.grant(TOKEN, 3, SESSION_B);
    assert.equal(tokens.check(TOKEN, 3), SESSION_B);
    assert.equal(tokens.size, 1);
  });

  it('still refuses another tab before it says anything about the session', () => {
    const tokens = createShelfTokens({ now: () => 1 });
    tokens.grant(TOKEN, 3, SESSION_A);
    assert.throws(() => tokens.check(TOKEN, 4), (e) => isSpoolError(e, ERR.FORBIDDEN_SENDER));
  });
});

// ---------------------------------------------------------------------------------------------
// The shelf tab gets only what the shelf shows
// ---------------------------------------------------------------------------------------------

const FULL_SUMMARY = Object.freeze({
  sessionId: SESSION_A,
  title: 'Q3 pipeline: Acme CRM record',
  sourceHost: 'crm.acme.example',
  createdAt: 1_760_000_000_000,
  widthPx: 1500,
  heightPx: 6240,
  tileCount: 3,
  tileTier: 'standard',
  fitsOneImage: false,
  fullBytes: 999_999,
  thumbnailPngBase64: PNG_BASE64,
  thumbnailWidthPx: 320,
  thumbnailHeightPx: 480,
  save: { location: 'folder', label: 'Confidential', files: 4, needsPermission: false },
  warnings: ['one'],
});

describe('toShelfSummary and page/shelf-info', () => {
  const SHOWN = [
    'createdAt',
    'heightPx',
    'saveLabel',
    'sourceHost',
    'thumbnailHeightPx',
    'thumbnailPngBase64',
    'thumbnailWidthPx',
    'tileCount',
    'widthPx',
  ];

  it('keeps the size, the age, the host, the place and the thumbnail, and nothing else', () => {
    const shelf = toShelfSummary(/** @type {any} */ (FULL_SUMMARY));
    assert.deepEqual(Object.keys(shelf).sort(), SHOWN);
    assert.deepEqual(shelf, {
      tileCount: 3,
      widthPx: 1500,
      heightPx: 6240,
      createdAt: 1_760_000_000_000,
      sourceHost: 'crm.acme.example',
      saveLabel: 'Confidential',
      thumbnailPngBase64: PNG_BASE64,
      thumbnailWidthPx: 320,
      thumbnailHeightPx: 480,
    });
  });

  it('leaves out the title, the session ID, the save details and the warnings', () => {
    const text = JSON.stringify(toShelfSummary(/** @type {any} */ (FULL_SUMMARY)));
    for (const secret of [
      'Q3 pipeline',
      'Record',
      SESSION_A,
      'warnings',
      'title',
      'needsPermission',
      'folderLabel',
      'files',
      'one',
    ]) {
      assert.ok(!text.includes(secret), secret);
    }
  });

  it('gives no place for a capture that was not saved, and no host that the worker did not check', () => {
    const none = toShelfSummary(
      /** @type {any} */ ({
        ...FULL_SUMMARY,
        save: { location: 'none', label: 'Not saved', files: 0, needsPermission: false },
      }),
    );
    assert.equal(none.saveLabel, '');
  });

  /** A worker handler with a fake offscreen document that replies with `summary`. */
  function shelfInfoHandler(/** @type {unknown} */ summary) {
    const offscreen = /** @type {any} */ ({
      offscreenExists: async () => true,
      sendToOffscreen: async () => ({ ok: true, summary }),
    });
    const handlers = createHandlers({ offscreen });
    const handler = handlers[MSG.PAGE_SHELF_INFO];
    assert.ok(handler);
    return async () =>
      handler({ type: MSG.PAGE_SHELF_INFO, token: TOKEN }, /** @type {any} */ ({
        tab: { id: 3, windowId: 1 },
        frameId: 0,
        documentId: '0123456789ABCDEF0123456789ABCDEF',
      }));
  }

  it('the worker answers the shelf with the trimmed summary', async () => {
    const reply = /** @type {any} */ (await shelfInfoHandler(FULL_SUMMARY)());
    assert.deepEqual(Object.keys(reply.summary).sort(), SHOWN);
    assert.equal(reply.summary.title, undefined);
    assert.equal(reply.summary.sessionId, undefined);
  });

  it('the worker still checks the whole summary before it cuts it down', async () => {
    await assert.rejects(shelfInfoHandler({ ...FULL_SUMMARY, title: 5 })(), (e) =>
      isSpoolError(e, ERR.INTERNAL),
    );
    await assert.rejects(shelfInfoHandler({ ...FULL_SUMMARY, tileCount: 0 })(), (e) =>
      isSpoolError(e, ERR.INTERNAL),
    );
    assert.deepEqual(await shelfInfoHandler(null)(), { summary: null });
  });
});
