// @ts-check
/**
 * Tests for the feedback that the cards give after a capture: the shared card kit, the toast
 * and the card of the last capture (src/page/ui-kit.js, src/page/toast.js, src/page/shelf.js):
 *  - a new capture closes the toast and the card of an earlier capture, also after the
 *    scripts were injected again, with everything that they listen to (a card that stays for a
 *    long time must not keep a paste listener after it is gone);
 *  - the toast and the card name the real shortcut keys.
 * Split out of capture-session-feedback.test.js.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ERR, MSG, PROTOCOL_VERSION, TARGET } from '../../src/shared/protocol.js';
import { flush } from '../helpers/agent-page.js';
import { loadClassic } from '../helpers/load-classic.js';
import { FakeElement, findAll, setupCards, textOf } from '../helpers/fake-card-dom.js';

const SESSION = '11111111-1111-4111-8111-111111111111';
const TOKEN = '0c9d6a52-7b1e-4f3a-9a40-2d8e5b7c1f66';
const PNG_BASE64 = 'iVBORw0KGgo=';
/** Everything that a card listens to outside its own elements: on the window, then on the document. */
const WINDOW_EVENTS = ['keydown', 'paste', 'copy', 'cut', 'blur', 'focus', 'resize'];
const DOCUMENT_EVENTS = ['visibilitychange', 'focusin'];
/** A long toast: Esc, paste, copy, cut, the blur of the window (the tray), and the visibility of the tab (the toast and the tray). */
const LONG_TOAST = [1, 1, 1, 1, 1, 0, 0, 2, 0];
/** No card. */
const NONE = [0, 0, 0, 0, 0, 0, 0, 0, 0];

// ---------------------------------------------------------------------------------------------
// A new capture closes the cards of an earlier capture
// ---------------------------------------------------------------------------------------------

/**
 * A page with the cards loaded.
 * @param {string[]} [files]
 * @param {Record<string, unknown>} [config]  The config of the page (a card of mode 'shelf').
 */
function cardPage(files = ['src/page/ui-kit.js', 'src/page/toast.js', 'src/page/shelf.js'], config) {
  return setupCards({
    files,
    config,
    intersection: true,
    replies: {
      [MSG.PAGE_GET_TILE]: () => ({ ok: true, pngBase64: PNG_BASE64 }),
      [MSG.PAGE_SHELF_GET]: () => ({ ok: true, pngBase64: PNG_BASE64 }),
      [MSG.PAGE_SHELF_INFO]: () => ({
        ok: true,
        summary: {
          tileCount: 4,
          widthPx: 1500,
          heightPx: 7000,
          createdAt: Date.now(),
          sourceHost: 'github.com',
          saveLabel: '',
          thumbnailPngBase64: PNG_BASE64,
          thumbnailWidthPx: 320,
          thumbnailHeightPx: 480,
        },
      }),
    },
  });
}

/** @param {Record<string, unknown>} [more] */
function captureConfig(more = {}) {
  return {
    protocolVersion: PROTOCOL_VERSION,
    sessionId: SESSION,
    mode: 'capture',
    shelfToken: '',
    msg: MSG,
    err: ERR,
    target: TARGET,
    ...more,
  };
}

/** @param {Record<string, unknown>} [more] */
function shelfConfig(more = {}) {
  return captureConfig({ mode: 'shelf', shelfToken: TOKEN, ...more });
}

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
    save: { location: 'none', label: 'Not saved', files: 0, needsPermission: false },
    warnings: [],
    ...more,
  };
}

/** A long capture: its toast stays until it is closed. @param {Record<string, unknown>} [more] */
const longSummary = (more = {}) => summary({ heightPx: 7000, tileCount: 4, fitsOneImage: false, ...more });

/** @param {ReturnType<typeof cardPage>} t */
function listenerCounts(t) {
  return [
    ...WINDOW_EVENTS.map((type) => t.win.listenerCount(type)),
    ...DOCUMENT_EVENTS.map((type) => t.doc.listenerCount(type)),
  ];
}

describe('ui.dismissCards closes every card, also one of an earlier injection', () => {
  it('closes a toast that a later injection of the scripts cannot see', () => {
    const t = cardPage();
    t.ns.toast.show({ config: captureConfig(), summary: summary(), copy: 'copied' });
    assert.equal(t.hosts().length, 1);
    assert.equal(t.win.listenerCount('keydown'), 1, 'the toast listens for Esc');

    // The extension injects the scripts again for the next capture: new instances, no state.
    for (const file of ['src/page/ui-kit.js', 'src/page/toast.js', 'src/page/shelf.js']) {
      loadClassic(file, t.context);
    }
    t.ns.toast.dismiss();
    assert.equal(t.hosts().length, 1, 'the new toast module has no state for the old toast');

    t.ns.ui.dismissCards();
    assert.equal(t.hosts().length, 0, 'the host is gone');
    assert.equal(t.win.listenerCount('keydown'), 0, 'and so is its Esc listener');
  });

  it('a long toast, which stays for as long as the user needs it, goes with all that it listens to', async () => {
    const t = cardPage();
    t.ns.toast.show({ config: captureConfig(), summary: longSummary(), copy: 'copied' });
    await flush();
    assert.deepEqual(listenerCounts(t), LONG_TOAST);
    t.timers.advance(30 * 60 * 1000);
    assert.equal(t.hosts().length, 1, 'still there after half an hour');
    // A paste starts the wait before the next write; the next capture arrives in that moment.
    t.win.dispatch('paste', { clipboardData: { types: ['Files'] } });
    for (const file of ['src/page/ui-kit.js', 'src/page/toast.js', 'src/page/shelf.js']) {
      loadClassic(file, t.context);
    }
    t.ns.ui.dismissCards();
    assert.equal(t.hosts().length, 0);
    assert.deepEqual(listenerCounts(t), NONE);
    assert.equal(t.timers.pending, 0, 'no timer of the tray is left');
    t.timers.advance(10_000);
    await flush();
    assert.equal(t.clipboard.writes.length, 0, 'an old toast does not write the clipboard of a new capture');
    assert.equal(t.consoleErrors.length, 0);
  });

  it('closes the card of the last capture too, with its guard, and both at once', async () => {
    const t = cardPage(undefined, shelfConfig());
    t.ns.toast.show({ config: captureConfig(), summary: summary(), copy: 'copied' });
    t.ns.ui.dismissCards();
    t.ns.shelf.start();
    await flush();
    await flush();
    assert.equal(t.hosts().length, 1);
    // Esc, paste, copy, cut; the blur of the window (the tray, and the line "Into"), its focus
    // and its size (the guard); the visibility of the tab (the tray) and the focus in the page.
    assert.deepEqual(listenerCounts(t), [1, 1, 1, 1, 2, 1, 1, 1, 1]);
    for (const file of ['src/page/ui-kit.js', 'src/page/shelf.js']) loadClassic(file, t.context);
    t.ns.ui.dismissCards();
    assert.equal(t.hosts().length, 0);
    assert.deepEqual(listenerCounts(t), NONE);
    assert.equal(t.resizeObservers.at(-1)?.disconnected, true, 'the size guard ended');
    assert.equal(t.observers.at(-1)?.disconnected, true, 'the visibility guard ended');
    assert.equal(t.timers.pending, 0);
  });

  it('a card that is closed with the registry does not keep its timers: no late error', () => {
    const t = cardPage();
    t.ns.toast.show({ config: captureConfig(), summary: summary(), copy: 'copied' });
    t.ns.ui.dismissCards();
    t.timers.advance(10_000);
    assert.equal(t.consoleErrors.length, 0);
    assert.equal(t.hosts().length, 0);
  });

  it('a card that closes by itself leaves the registry (nothing piles up)', () => {
    const t = cardPage();
    for (let i = 0; i < 3; i += 1) {
      t.ns.toast.show({ config: captureConfig(), summary: summary(), copy: 'copied' });
      t.timers.advance(10_000); // the countdown of a short toast ends, and it closes
    }
    assert.equal(t.hosts().length, 0);
    assert.equal(t.ns.cardClosers?.size, 0);
  });

  it('does nothing and does not throw when no card is open', () => {
    const t = cardPage();
    t.ns.ui.dismissCards();
    t.ns.ui.dismissCards();
    assert.equal(t.hosts().length, 0);
  });

  it('a new card still replaces the card that is on screen, also a toast that would stay', () => {
    const t = cardPage();
    t.ns.toast.show({ config: captureConfig(), summary: longSummary(), copy: 'copied' });
    t.ns.toast.show({ config: captureConfig(), summary: longSummary(), copy: 'copied' });
    assert.equal(t.hosts().length, 1);
    assert.deepEqual(listenerCounts(t), LONG_TOAST);
  });

  it('the card of the last capture takes the place of a long toast in the same tab, and the other way round', async () => {
    const t = cardPage(undefined, shelfConfig());
    t.ns.toast.show({ config: captureConfig(), summary: longSummary(), copy: 'copied' });
    t.ns.shelf.start();
    await flush();
    await flush();
    assert.equal(t.hosts().length, 1, 'one tray in a tab');
    const root = t.rootOf(/** @type {FakeElement} */ (t.hosts().at(-1)));
    assert.ok(textOf(root).includes('Paste the last capture'));
    t.ns.toast.show({ config: captureConfig(), summary: longSummary(), copy: 'copied' });
    assert.equal(t.hosts().length, 1);
    assert.deepEqual(listenerCounts(t), LONG_TOAST);
  });
});

// ---------------------------------------------------------------------------------------------
// The real shortcut keys
// ---------------------------------------------------------------------------------------------

describe('the toast and the card show the real keys', () => {
  /** @param {Record<string, unknown> | undefined} shortcuts @param {number} [tiles] */
  function toastText(shortcuts, tiles = 3) {
    const t = cardPage(['src/page/ui-kit.js', 'src/page/toast.js']);
    t.ns.toast.show({
      config: captureConfig(shortcuts === undefined ? {} : { shortcuts }),
      summary: summary({ tileCount: tiles, fitsOneImage: tiles === 1 }),
      copy: 'copied',
    });
    const root = t.rootOf(/** @type {FakeElement} */ (t.hosts().at(-1)));
    return textOf(findAll(root, (e) => e.className === 'hint')[0]);
  }

  it('the toast hint names the key from the config', () => {
    assert.equal(
      toastText({ start: 'Ctrl+Shift+Y', insert: 'Ctrl+Shift+I' }),
      'Paste it, then click 2 for the next one. In another tab: press Ctrl+Shift+I, click 1, then paste once per screenshot.',
    );
  });

  it('the toast hint keeps the manifest key when the config has no keys', () => {
    assert.equal(
      toastText(undefined),
      'Paste it, then click 2 for the next one. In another tab: press Alt+Shift+V, click 1, then paste once per screenshot.',
    );
  });

  it('the toast hint names no key when the command has none', () => {
    const text = toastText({ start: 'Alt+Shift+S', insert: '' });
    assert.ok(!text.includes('Alt+Shift+V'));
    assert.ok(text.includes('set a shortcut for Spool in your browser, press it, click 1, then paste the rest.'));
  });

  /**
   * @param {Record<string, unknown> | undefined} shortcuts
   * @param {(msg: any) => unknown} infoReply
   */
  async function shelfText(shortcuts, infoReply) {
    const t = setupCards({
      files: ['src/page/ui-kit.js', 'src/page/shelf.js'],
      config: shelfConfig(shortcuts === undefined ? {} : { shortcuts }),
      replies: { [MSG.PAGE_SHELF_INFO]: infoReply },
    });
    t.ns.shelf.start();
    await flush();
    await flush();
    return textOf(t.rootOf(/** @type {FakeElement} */ (t.hosts().at(-1))));
  }

  const nothing = () => ({ ok: true, summary: null });
  const refused = (/** @type {string} */ message, /** @type {string} */ code = ERR.SESSION_NOT_FOUND) => () => ({
    ok: false,
    error: { code, message },
  });

  it('the empty card names the key that starts a capture', async () => {
    const text = await shelfText({ start: 'Ctrl+Shift+Y', insert: 'Ctrl+Shift+I' }, nothing);
    assert.ok(text.includes('Nothing to paste yet. Press Ctrl+Shift+Y to spool a page.'), text);
  });

  it('the empty card keeps the manifest key without keys in the config', async () => {
    const text = await shelfText(undefined, nothing);
    assert.ok(text.includes('Nothing to paste yet. Press Alt+Shift+S to spool a page.'), text);
  });

  it('the empty card names no key when the command has none', async () => {
    const text = await shelfText({ start: '', insert: '' }, nothing);
    assert.ok(text.includes('Nothing to paste yet. Click the Spool button to spool a page.'), text);
    assert.ok(!text.includes('Alt+Shift'));
  });

  it('a refusal of the worker or the offscreen document names the real key of the card', async () => {
    // A token that the offscreen document does not know (it started again): the message of the reply.
    const message = 'This capture has expired here. Press Alt+Shift+V again.';
    assert.ok(
      (await shelfText({ start: 'a', insert: 'Ctrl+Shift+I' }, refused(message))).includes(
        'This capture has expired here. Press Ctrl+Shift+I again.',
      ),
    );
    assert.ok(
      (await shelfText({ start: 'a', insert: '' }, refused(message))).includes(
        'This capture has expired here. Open the last capture here again.',
      ),
    );
    // A message without a key stays as it is.
    assert.ok(
      (await shelfText({ start: 'a', insert: 'b' }, refused('Sender not allowed.', ERR.FORBIDDEN_SENDER))).includes(
        'Sender not allowed.',
      ),
    );
  });

  it('the card has its own words for an expired or a replaced capture, with the real keys', async () => {
    const keys = { start: 'Ctrl+Shift+Y', insert: 'Ctrl+Shift+I' };
    assert.ok(
      (await shelfText(keys, refused('x', ERR.CAPTURE_EXPIRED))).includes(
        'This capture has expired. Capture again with Ctrl+Shift+Y.',
      ),
    );
    assert.ok(
      (await shelfText(keys, refused('x', ERR.CAPTURE_REPLACED))).includes(
        'A newer capture replaced this one. Press Ctrl+Shift+I again.',
      ),
    );
  });
});
