// @ts-check
/**
 * Tests for the feedback that the cards give after a capture: the shared card kit, the toast
 * and the shelf (src/page/ui-kit.js, src/page/toast.js, src/page/shelf.js):
 *  - a new capture closes the toast and the shelf of an earlier capture, also after the
 *    scripts were injected again;
 *  - the toast and the shelf name the real shortcut keys;
 *  - the toast asks "Save to a folder?" for the capture that carries the question.
 * Split out of capture-session-feedback.test.js.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ERR, MSG, PROTOCOL_VERSION, TARGET } from '../../src/shared/protocol.js';
import { flush } from '../helpers/agent-page.js';
import { loadClassic } from '../helpers/load-classic.js';
import { FakeElement, findAll, findOne, setupCards, textOf } from '../helpers/fake-card-dom.js';

const SESSION = '11111111-1111-4111-8111-111111111111';
const TOKEN = '0c9d6a52-7b1e-4f3a-9a40-2d8e5b7c1f66';
const PNG_BASE64 = 'iVBORw0KGgo=';

// ---------------------------------------------------------------------------------------------
// A new capture closes the cards of an earlier capture
// ---------------------------------------------------------------------------------------------

/** A page with the cards loaded. @param {string[]} [files] */
function cardPage(files = ['src/page/ui-kit.js', 'src/page/toast.js', 'src/page/shelf.js']) {
  return setupCards({ files });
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

  it('closes a shelf too, and both at once', () => {
    const t = cardPage();
    t.ns.toast.show({ config: captureConfig(), summary: summary(), copy: 'copied' });
    t.ns.ui.dismissCards();
    t.ns.shelf.start();
    for (const file of ['src/page/ui-kit.js', 'src/page/shelf.js']) loadClassic(file, t.context);
    t.ns.ui.dismissCards();
    assert.equal(t.hosts().length, 0);
    assert.equal(t.win.listenerCount('keydown'), 0);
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
      t.timers.advance(10_000); // the countdown ends, and the toast closes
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

  it('a new card still replaces the card that is on screen', () => {
    const t = cardPage();
    t.ns.toast.show({ config: captureConfig(), summary: summary(), copy: 'copied' });
    t.ns.toast.show({ config: captureConfig(), summary: summary(), copy: 'copied' });
    assert.equal(t.hosts().length, 1);
    assert.equal(t.win.listenerCount('keydown'), 1);
  });
});

// ---------------------------------------------------------------------------------------------
// The real shortcut keys
// ---------------------------------------------------------------------------------------------

describe('the toast and the shelf show the real keys', () => {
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
      'Long capture? In your chat tab, press Ctrl+Shift+I to insert all 3 screenshots.',
    );
  });

  it('the toast hint keeps the manifest key when the config has no keys', () => {
    assert.equal(
      toastText(undefined),
      'Long capture? In your chat tab, press Alt+Shift+V to insert all 3 screenshots.',
    );
  });

  it('the toast hint names no key when the command has none', () => {
    const text = toastText({ start: 'Alt+Shift+S', insert: '' });
    assert.ok(!text.includes('Alt+Shift+V'));
    assert.ok(text.includes('Set a shortcut for "Insert last capture"'));
    assert.ok(text.includes('insert all 3 screenshots'));
  });

  /**
   * @param {Record<string, unknown> | undefined} shortcuts
   * @param {(msg: any) => unknown} infoReply
   */
  async function shelfText(shortcuts, infoReply) {
    const t = setupCards({
      files: ['src/page/ui-kit.js', 'src/page/shelf.js'],
      config: {
        protocolVersion: PROTOCOL_VERSION,
        sessionId: SESSION,
        mode: 'shelf',
        shelfToken: TOKEN,
        msg: MSG,
        err: ERR,
        target: TARGET,
        ...(shortcuts === undefined ? {} : { shortcuts }),
      },
      replies: { [MSG.PAGE_SHELF_INFO]: infoReply },
    });
    t.ns.shelf.start();
    await flush();
    await flush();
    return textOf(t.rootOf(/** @type {FakeElement} */ (t.hosts().at(-1))));
  }

  const nothing = () => ({ ok: true, summary: null });
  const refused = (/** @type {string} */ message) => () => ({
    ok: false,
    error: { code: ERR.SESSION_NOT_FOUND, message },
  });

  it('the empty shelf names the key that starts a capture', async () => {
    const text = await shelfText({ start: 'Ctrl+Shift+Y', insert: 'Ctrl+Shift+I' }, nothing);
    assert.ok(text.includes('Nothing to insert yet. Press Ctrl+Shift+Y to spool a page.'), text);
  });

  it('the empty shelf keeps the manifest key without keys in the config', async () => {
    const text = await shelfText(undefined, nothing);
    assert.ok(text.includes('Nothing to insert yet. Press Alt+Shift+S to spool a page.'), text);
  });

  it('the empty shelf names no key when the command has none', async () => {
    const text = await shelfText({ start: '', insert: '' }, nothing);
    assert.ok(text.includes('Nothing to insert yet. Click the Spool button to spool a page.'), text);
    assert.ok(!text.includes('Alt+Shift'));
  });

  it('a refusal of the worker or the offscreen document names the real insert key', async () => {
    const message = 'A newer capture exists. Press Alt+Shift+V again.';
    assert.ok(
      (await shelfText({ start: 'a', insert: 'Ctrl+Shift+I' }, refused(message))).includes(
        'A newer capture exists. Press Ctrl+Shift+I again.',
      ),
    );
    assert.ok(
      (await shelfText({ start: 'a', insert: '' }, refused(message))).includes(
        'A newer capture exists. Run Insert last capture again.',
      ),
    );
    // A message without a key stays as it is.
    assert.ok((await shelfText({ start: 'a', insert: 'b' }, refused('Sender not allowed.'))).includes('Sender not allowed.'));
  });
});

describe('the toast asks "Save to Pictures › Screenshots?"', () => {
  /** @param {Record<string, unknown>} save */
  function toastWith(save) {
    const t = cardPage(['src/page/ui-kit.js', 'src/page/toast.js']);
    t.ns.toast.show({
      config: captureConfig(),
      summary: summary({ save: { location: 'downloads', label: 'Downloads/Spool', files: 1, needsPermission: false, ...save } }),
      copy: 'copied',
    });
    const host = /** @type {FakeElement} */ (t.hosts().at(-1));
    const root = t.rootOf(host);
    return {
      t,
      host,
      root,
      button: (/** @type {string} */ label) =>
        findOne(root, (e) => e.tagName === 'BUTTON' && textOf(e).trim() === label, `button "${label}"`),
      has: (/** @type {string} */ label) =>
        findAll(root, (e) => e.tagName === 'BUTTON' && textOf(e).trim() === label).length > 0,
    };
  }

  it('shows the question, "Set up" and "Not now", for the capture that asks', () => {
    const x = toastWith({ askFolder: true });
    const text = textOf(x.root);
    assert.ok(text.includes('Save to Pictures › Screenshots?'));
    assert.ok(text.includes('Saved to Downloads › Spool'), 'the caption says where it went');
    assert.ok(x.has('Set up'));
    assert.ok(x.has('Not now'));
    assert.ok(!x.has('Reconnect'));
    assert.ok(!x.has('Choose folder'));
  });

  it('"Set up" opens the setup page, and closes the toast', async () => {
    const x = toastWith({ askFolder: true });
    x.button('Set up').dispatch('click');
    await flush();
    assert.deepEqual(
      x.t.sent.map((m) => [m.type, m.section]),
      [[MSG.PAGE_OPEN_OPTIONS, 'setup']],
    );
    x.t.timers.advance(300);
    assert.equal(x.host.removed, true);
  });

  it('the link "Change" in the caption opens the setup page, with or without the question', async () => {
    for (const askFolder of [true, false]) {
      const x = toastWith({ askFolder });
      const change = findOne(x.root, (e) => e.className === 'link change', 'Change');
      assert.equal(textOf(change), 'Change');
      change.dispatch('click');
      await flush();
      assert.deepEqual(
        x.t.sent.map((m) => [m.type, m.section]),
        [[MSG.PAGE_OPEN_OPTIONS, 'setup']],
      );
    }
  });

  it('"Not now" closes the toast and sends nothing', async () => {
    const x = toastWith({ askFolder: true });
    x.button('Not now').dispatch('click');
    await flush();
    assert.deepEqual(x.t.sent, []);
    x.t.timers.advance(300);
    assert.equal(x.host.removed, true);
  });

  it('stays 15 s like the other question, not 6 s', () => {
    const x = toastWith({ askFolder: true });
    x.t.timers.advance(14_000);
    assert.equal(x.host.removed, false);
    x.t.timers.advance(1_500);
    assert.equal(x.host.removed, true);
  });

  it('shows no question without the flag, but keeps the link "Change"', () => {
    const x = toastWith({});
    assert.ok(!x.has('Set up'));
    assert.ok(!textOf(x.root).includes('Save to Pictures › Screenshots?'));
    assert.ok(findAll(x.root, (e) => e.className === 'link change').length === 1);
  });

  it('a folder that needs permission keeps its own question, also with the flag', () => {
    const x = toastWith({ askFolder: true, needsPermission: true, folderLabel: 'Pictures/Screenshots' });
    const text = textOf(x.root);
    assert.ok(text.includes('Reconnect Pictures › Screenshots?'));
    assert.ok(x.has('Reconnect'));
    assert.ok(x.has('Not now'));
    assert.ok(!x.has('Set up'));
    assert.equal(findAll(x.root, (e) => e.className === 'link change').length, 0);
  });
});
