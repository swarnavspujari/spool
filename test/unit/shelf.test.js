// @ts-check
/**
 * Tests for src/page/shelf.js, the card of the last capture that Alt+Shift+V opens in any tab:
 * opening with a token, the capture or the empty state, the first screenshot, the numbered
 * buttons, Copy full image, Open and Desktop app, the switch, paste-to-advance, Esc, and the
 * rules of the page scripts. The script is a classic script in a node:vm context with the fake
 * page of test/helpers/fake-card-dom.js. Real pastes are in e2e/shelf-composer.spec.js.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ERR, MSG, PROTOCOL_VERSION, TARGET } from '../../src/shared/protocol.js';
import { FakeElement, findAll, findOne, flush, setupCards, textOf } from '../helpers/fake-card-dom.js';

const TOKEN = '22222222-2222-4222-8222-222222222222';
const SESSION = '11111111-1111-4111-8111-111111111111';
const PNG_BASE64 = 'iVBORw0KGgo=';
const ON_CLIPBOARD_1 = 'Screenshot 1 is on the clipboard. Press Ctrl+V.';

/** @param {Record<string, unknown>} [more] */
function config(more = {}) {
  return {
    protocolVersion: PROTOCOL_VERSION,
    sessionId: SESSION,
    mode: 'shelf',
    shelfToken: TOKEN,
    msg: MSG,
    err: ERR,
    target: TARGET,
    ...more,
  };
}

/** What the worker sends: the `ShelfSummary`. @param {Record<string, unknown>} [more] */
function summary(more = {}) {
  return {
    tileCount: 3,
    widthPx: 1500,
    heightPx: 6240,
    createdAt: Date.now(),
    sourceHost: 'github.com',
    saveLabel: '',
    thumbnailPngBase64: PNG_BASE64,
    thumbnailWidthPx: 320,
    thumbnailHeightPx: 480,
    ...more,
  };
}

/**
 * @param {{ info?: unknown, replies?: Record<string, (msg: any) => unknown>,
 *   config?: Record<string, unknown> | null, v2?: boolean, hostname?: string }} [options]
 *   `v2`: the browser has IntersectionObserver v2 (the test confirms that the card is visible).
 */
function setup({ info = summary(), replies = {}, config: cfg = config(), v2 = true, hostname = 'chat.example.com' } = {}) {
  const t = setupCards({
    files: ['src/page/ui-kit.js', 'src/page/shelf.js'],
    config: cfg ?? undefined,
    intersection: v2,
    hostname,
    replies: {
      [MSG.PAGE_SHELF_INFO]: () => ({ ok: true, summary: info }),
      [MSG.PAGE_SHELF_GET]: () => ({ ok: true, pngBase64: PNG_BASE64 }),
      ...replies,
    },
  });
  assert.ok(t.ns.shelf, 'shelf.js must register __spool.shelf');
  return t;
}

/**
 * Opens the card and waits for the answer about the last capture. Then the card becomes ready
 * (the browser says that it is visible, and 400 ms pass), which is when it asks for a click on 1.
 * @param {ReturnType<typeof setup>} t
 * @param {{ first?: 'click' | 'ask' | 'wait' }} [options]  'click' (default): the user clicks 1
 *   once the card asks for it (the consent of the user: screenshot 1 goes on the clipboard).
 *   'ask': the card asks for a click on 1 and nothing is copied yet. 'wait': the card is not
 *   ready yet (no time has passed).
 */
async function open(t, { first = 'click' } = {}) {
  t.ns.shelf.start();
  await flush();
  await flush();
  if (first !== 'wait') {
    t.observers.at(-1)?.report({ isIntersecting: true, isVisible: true });
    t.timers.advance(400);
    await flush();
    await flush();
  }
  const host = /** @type {FakeElement} */ (t.hosts().at(-1));
  assert.ok(host, 'a card host is on screen');
  const root = t.rootOf(host);
  const button = (/** @type {string} */ label) =>
    findOne(
      root,
      (e) => e.tagName === 'BUTTON' && (textOf(e).trim() === label || e.attributes.get('aria-label') === label),
      `button "${label}"`,
    );
  if (first === 'click' && findAll(root, (e) => e.className === 'chip').length > 0) {
    findAll(root, (e) => e.className === 'chip')[0]?.dispatch('click', { detail: 1 });
    await flush();
    await flush();
  }
  return {
    host,
    root,
    surface: findOne(root, (e) => e.className === 'card', 'card'),
    text: () => textOf(root),
    status: () => textOf(findAll(root, (e) => e.className === 'status')[0]),
    statusLevel: () => findAll(root, (e) => e.className === 'status')[0]?.dataset['level'],
    hint: () => textOf(findAll(root, (e) => e.className === 'small muted hintline')[0]),
    captions: () => findAll(root, (e) => e.className === 'caption').map((e) => textOf(e)),
    button,
    has: (/** @type {string} */ label) =>
      findAll(root, (e) => e.tagName === 'BUTTON' && textOf(e).trim() === label).length === 1,
    chips: () => findAll(root, (e) => e.className === 'chip'),
    chip: (/** @type {number} */ n) => /** @type {FakeElement} */ (findAll(root, (e) => e.className === 'chip')[n - 1]),
    states: () => findAll(root, (e) => e.className === 'chip').map((c) => c.dataset['state']),
    toggle: () => findOne(root, (e) => e.attributes.get('role') === 'switch', 'switch'),
  };
}

/** @param {ReturnType<typeof setup>} t @param {string} type */
const sentOf = (t, type) => t.sent.filter((m) => m.type === type);
/** @param {ReturnType<typeof setup>} t @returns {unknown[]} The items asked for with page/shelf-get. */
const itemsAsked = (t) => sentOf(t, MSG.PAGE_SHELF_GET).map((m) => m.item);
/** @param {ReturnType<typeof setup>} t @param {string[]} [types] */
const paste = (t, types = ['Files']) => t.win.dispatch('paste', { clipboardData: { types } });

describe('shelf.js: opening', () => {
  it('asks for the last capture with its token, and shows it', async () => {
    const t = setup();
    const card = await open(t, { first: 'wait' });
    assert.deepEqual(t.sent, [
      { v: PROTOCOL_VERSION, target: TARGET.SW, type: MSG.PAGE_SHELF_INFO, token: TOKEN },
    ]);
    assert.equal(card.surface.attributes.get('role'), 'dialog');
    assert.equal(card.surface.attributes.get('aria-label'), 'Spool: last capture');
    assert.equal(textOf(findOne(card.root, (e) => e.className === 'title')), 'Paste the last capture');
    assert.deepEqual(card.captions(), ['3 AI screenshots from github.com · just now', 'Into chat.example.com']);
    assert.deepEqual(card.chips().map(textOf), ['1', '2', '3']);
    for (const label of ['Copy full image', 'Open', 'Desktop app']) assert.ok(card.has(label), label);
    assert.equal(card.toggle().attributes.get('aria-checked'), 'true');
    assert.equal(textOf(card.toggle()), 'Load the next one after each paste');
    assert.equal(card.status(), '', 'nothing to say until the card is ready');
  });

  it('one screenshot: one number, the full image button, and no switch', async () => {
    const t = setup({ info: summary({ tileCount: 1 }) });
    const card = await open(t);
    assert.deepEqual(card.captions()[0], '1 AI screenshot from github.com · just now');
    assert.equal(card.chips().length, 1);
    assert.ok(card.has('Copy full image'));
    assert.equal(findAll(card.root, (e) => e.attributes.get('role') === 'switch').length, 0);
    assert.equal(card.status(), ON_CLIPBOARD_1);
    assert.equal(card.hint(), '', 'no "click 2" for one screenshot');
  });

  it('with no last capture it says how to make one, and how long it stays', async () => {
    const t = setup({ info: null });
    const card = await open(t);
    assert.ok(card.text().includes('Nothing to paste yet. Press Alt+Shift+S to spool a page.'));
    assert.ok(card.text().includes('Captures stay ready for 60 minutes.'));
    assert.equal(card.chips().length, 0);
    assert.ok(!/insert|drag|Desktop app/i.test(card.text()));
    assert.equal(t.sent.length, 1, 'nothing else is asked');
  });

  it('shows the message of the service worker when it refuses, with the real keys', async () => {
    const t = setup({
      config: config({ shortcuts: { start: 'Alt+Shift+S', insert: 'Ctrl+Shift+9' } }),
      replies: {
        [MSG.PAGE_SHELF_INFO]: () => ({
          ok: false,
          error: { code: ERR.SESSION_NOT_FOUND, message: 'This capture has expired here. Press Alt+Shift+V again.' },
        }),
      },
    });
    const card = await open(t);
    assert.ok(card.text().includes('This capture has expired here. Press Ctrl+Shift+9 again.'));
    assert.ok(!card.text().includes('60 minutes'), 'a refusal stands alone');
    assert.equal(card.chips().length, 0);
  });

  it('shows its own words for a capture that expired or was replaced', async () => {
    /** @param {string} code */
    const refused = async (code) => {
      const t = setup({
        replies: { [MSG.PAGE_SHELF_INFO]: () => ({ ok: false, error: { code, message: 'words of the worker' } }) },
      });
      return (await open(t)).text();
    };
    assert.ok((await refused(ERR.CAPTURE_EXPIRED)).includes('This capture has expired. Capture again with Alt+Shift+S.'));
    assert.ok((await refused(ERR.CAPTURE_REPLACED)).includes('A newer capture replaced this one. Press Alt+Shift+V again.'));
    assert.ok((await refused(ERR.INTERNAL)).includes('words of the worker'));
  });

  it('an answer that never comes from the extension says so', async () => {
    const t = setup();
    t.runtime.sendMessage = () => Promise.reject(new Error('gone'));
    const card = await open(t);
    assert.ok(card.text().includes('Could not reach the extension. Try again.'));
  });

  it('does nothing without a config for it (wrong mode, no token, old protocol)', async () => {
    for (const cfg of [
      null,
      config({ mode: 'capture' }),
      config({ shelfToken: '' }),
      config({ shelfToken: undefined }),
      config({ protocolVersion: 2 }),
    ]) {
      const t = setup({ config: cfg });
      t.ns.shelf.start();
      await flush();
      assert.equal(t.hosts().length, 0);
      assert.equal(t.sent.length, 0);
    }
  });

  it('a summary without screenshots is the empty state, not a broken card', async () => {
    const t = setup({ info: summary({ tileCount: 0 }) });
    const card = await open(t);
    assert.ok(card.text().includes('Nothing to paste yet.'));
    assert.equal(t.consoleErrors.length, 0);
  });
});

describe('shelf.js: nothing is copied before the user acts on the card (S2)', () => {
  it('a card that is visible and focused asks for a click on 1, and has read and written nothing', async () => {
    const t = setup();
    const card = await open(t, { first: 'ask' });
    assert.equal(t.clipboard.writes.length, 0, 'no write without the user');
    assert.deepEqual(itemsAsked(t), [], 'and no screenshot came into the page');
    assert.equal(sentOf(t, MSG.PAGE_SHELF_CLIPBOARD_FALLBACK).length, 0, 'and the worker was not asked to write');
    assert.equal(card.status(), 'Click 1 to start.');
    assert.equal(card.statusLevel(), 'info');
    assert.equal(card.hint(), 'Then each paste here loads the next one.');
    assert.equal(card.chip(1).dataset['next'], '', 'chip 1 has the outline');
    assert.equal(card.chip(1).dataset['invite'], '', 'and stands out');
    assert.deepEqual(card.states(), ['idle', 'idle', 'idle']);
    // Time passes, the browser says it again, the document keeps the focus: still nothing.
    t.observers.at(-1)?.report({ isIntersecting: true, isVisible: true });
    t.timers.advance(60_000);
    await flush();
    assert.equal(t.clipboard.writes.length, 0);
    assert.deepEqual(itemsAsked(t), []);
  });

  it('a paste before the first click loads nothing: paste-to-advance needs the click', async () => {
    const t = setup();
    const card = await open(t, { first: 'ask' });
    paste(t);
    t.timers.advance(1000);
    await flush();
    assert.equal(t.clipboard.writes.length, 0);
    assert.deepEqual(itemsAsked(t), []);
    assert.equal(card.status(), 'Click 1 to start.');
  });

  it('the click on 1 is the consent: screenshot 1 goes on the clipboard, in the click, and 2 is fetched ahead', async () => {
    const t = setup();
    const card = await open(t, { first: 'ask' });
    card.chip(1).dispatch('click', { detail: 1 });
    assert.equal(t.clipboard.writes.length, 1, 'in the click');
    await flush();
    assert.equal(card.status(), ON_CLIPBOARD_1);
    assert.equal(card.statusLevel(), 'ok');
    assert.equal(card.hint(), '');
    assert.deepEqual(card.states(), ['clip', 'idle', 'idle']);
    assert.equal(card.chip(1).dataset['invite'], undefined, 'the invitation ends with the click');
    assert.deepEqual(itemsAsked(t), [0, 1]);
    assert.deepEqual(sentOf(t, MSG.PAGE_SHELF_GET)[0], {
      v: PROTOCOL_VERSION,
      target: TARGET.SW,
      type: MSG.PAGE_SHELF_GET,
      token: TOKEN,
      item: 0,
    });
  });

  it('not before the card has been visible for 400 ms', async () => {
    const t = setup();
    const card = await open(t, { first: 'wait' });
    t.observers.at(-1)?.report({ isIntersecting: true, isVisible: true });
    t.timers.advance(399);
    await flush();
    assert.equal(card.status(), '', 'no line yet');
    card.chip(1).dispatch('click');
    await flush();
    assert.equal(t.clipboard.writes.length, 0);
    assert.deepEqual(itemsAsked(t), []);
    t.timers.advance(1);
    await flush();
    assert.equal(card.status(), 'Click 1 to start.');
  });

  it('a browser without IntersectionObserver v2 asks the same, after the wait', async () => {
    const t = setup({ v2: false });
    const card = await open(t, { first: 'ask' });
    assert.equal(t.clipboard.writes.length, 0);
    assert.equal(card.status(), 'Click 1 to start.');
    card.chip(1).dispatch('click');
    await flush();
    assert.equal(card.status(), ON_CLIPBOARD_1);
  });

  it('one screenshot: the quiet line says that nothing is copied before the click', async () => {
    const t = setup({ info: summary({ tileCount: 1 }) });
    const card = await open(t, { first: 'ask' });
    assert.equal(card.status(), 'Click 1 to start.');
    assert.equal(card.hint(), 'Nothing is copied before you click.');
  });

  it('with paste-to-advance off, the quiet line says to click the next number', async () => {
    const t = setup({ config: config({ settings: { pasteAdvance: false } }) });
    const card = await open(t, { first: 'ask' });
    assert.equal(card.hint(), 'Then paste it, and click the next number.');
  });

  it('the worker is asked only after the click, with the token', async () => {
    const t = setup();
    t.clipboard.reject = true;
    const card = await open(t, { first: 'ask' });
    assert.equal(sentOf(t, MSG.PAGE_SHELF_CLIPBOARD_FALLBACK).length, 0, 'not before the click');
    card.chip(1).dispatch('click');
    await flush();
    await flush();
    assert.deepEqual(sentOf(t, MSG.PAGE_SHELF_CLIPBOARD_FALLBACK), [
      { v: PROTOCOL_VERSION, target: TARGET.SW, type: MSG.PAGE_SHELF_CLIPBOARD_FALLBACK, token: TOKEN, item: 0 },
    ]);
  });

  it('the worker writes it when the page cannot', async () => {
    const t = setup({ replies: { [MSG.PAGE_SHELF_CLIPBOARD_FALLBACK]: () => ({ ok: true, copied: true }) } });
    t.clipboard.reject = true;
    const card = await open(t);
    assert.equal(card.status(), ON_CLIPBOARD_1);
    assert.deepEqual(card.states(), ['clip', 'idle', 'idle']);
  });

  it('a click on another number first starts there', async () => {
    const t = setup({ v2: false });
    const card = await open(t, { first: 'ask' });
    card.chip(3).dispatch('click');
    await flush();
    assert.deepEqual(card.states(), ['idle', 'idle', 'clip']);
    assert.equal(card.status(), 'Screenshot 3 is on the clipboard. Press Ctrl+V.');
    assert.equal(card.hint(), '');
  });

  it('Enter on a focused number gives the focus back to the editor once its screenshot is on the clipboard', async () => {
    const t = setup();
    const card = await open(t, { first: 'ask' });
    const editor = new FakeElement('div');
    card.surface.dispatch('focusin', { relatedTarget: editor });
    // Enter or Space on a button is a click with `detail` 0.
    card.chip(1).dispatch('click', { detail: 0 });
    assert.equal(editor.focusCalls, 0, 'not before the write landed');
    await flush();
    assert.equal(card.status(), ON_CLIPBOARD_1);
    assert.equal(editor.focusCalls, 1);
  });

  it('a click with the pointer never moves the focus', async () => {
    const t = setup();
    const card = await open(t, { first: 'ask' });
    const editor = new FakeElement('div');
    card.surface.dispatch('focusin', { relatedTarget: editor });
    card.chip(1).dispatch('click', { detail: 1 });
    await flush();
    assert.equal(card.status(), ON_CLIPBOARD_1);
    assert.equal(editor.focusCalls, 0);
  });
});

describe('shelf.js: the numbers and the full image', () => {
  it('a click copies that screenshot: the write starts in the click', async () => {
    const t = setup();
    const card = await open(t, { first: 'ask' });
    card.chip(2).dispatch('click');
    assert.equal(t.clipboard.writes.length, 1, 'in the click');
    assert.deepEqual(itemsAsked(t), [1]);
    assert.equal(card.chip(2).attributes.get('aria-label'), 'Copying screenshot 2');
    await flush();
    assert.equal(card.chip(2).attributes.get('aria-label'), 'Screenshot 2 is on the clipboard');
    assert.equal(card.status(), 'Screenshot 2 is on the clipboard. Press Ctrl+V.');
    assert.deepEqual(itemsAsked(t), [1, 2], 'screenshot 3 is fetched ahead');
  });

  it('a chip keeps its state until the card closes', async () => {
    const t = setup({ info: summary({ tileCount: 5 }) });
    const card = await open(t);
    card.chip(2).dispatch('click');
    await flush();
    t.timers.advance(2000);
    card.chip(3).dispatch('click');
    await flush();
    t.timers.advance(59 * 60 * 1000);
    assert.deepEqual(card.states(), ['done', 'done', 'clip', 'idle', 'idle']);
    assert.equal(card.chip(1).attributes.get('aria-label'), 'Screenshot 1 copied');
    assert.equal(t.hosts().length, 1, 'and the card is still there');
  });

  it('a newer chip click supersedes a pending one', async () => {
    /** @type {Record<string, (value: unknown) => void>} */
    const answer = {};
    const t = setup({
      info: summary({ tileCount: 5 }),
      replies: {
        [MSG.PAGE_SHELF_GET]: (msg) =>
          new Promise((resolve) => {
            answer[String(msg.item)] = resolve;
          }),
      },
    });
    const card = await open(t, { first: 'ask' });
    card.chip(2).dispatch('click');
    card.chip(4).dispatch('click');
    assert.deepEqual(card.states(), ['idle', 'idle', 'idle', 'loading', 'idle']);
    answer['1']?.({ ok: true, pngBase64: PNG_BASE64 });
    await flush();
    assert.equal(t.clipboard.landed.length, 0);
    answer['3']?.({ ok: true, pngBase64: PNG_BASE64 });
    await flush();
    assert.equal(t.clipboard.landed.length, 1);
    assert.deepEqual(card.states(), ['idle', 'idle', 'idle', 'clip', 'idle']);
    assert.equal(card.status(), 'Screenshot 4 is on the clipboard. Press Ctrl+V.');
  });

  it('"Copy full image" asks for the full image, and then no number is on the clipboard', async () => {
    const t = setup();
    const card = await open(t);
    card.button('Copy full image').dispatch('click');
    assert.equal(textOf(card.button('Copying…')), 'Copying…');
    await flush();
    assert.deepEqual(itemsAsked(t), [0, 1, 'full']);
    assert.equal(card.status(), 'The full image is on the clipboard. Press Ctrl+V.');
    assert.ok(card.has('Full image copied'));
    assert.equal(card.states().includes('clip'), false);
    card.chip(1).dispatch('click');
    await flush();
    assert.ok(card.has('Copy full image'), 'the label goes back when a number takes its place');
  });

  it('an untrusted click on a number or on a button does nothing', async () => {
    const t = setup();
    const card = await open(t, { first: 'ask' });
    const before = t.sent.length;
    card.chip(1).dispatchEvent({ type: 'click', isTrusted: false });
    for (const label of ['Copy full image', 'Open', 'Desktop app']) {
      card.button(label).dispatchEvent({ type: 'click', isTrusted: false });
    }
    card.toggle().dispatchEvent({ type: 'click', isTrusted: false });
    await flush();
    assert.equal(t.sent.length, before);
    assert.equal(t.clipboard.writes.length, 0);
    assert.equal(card.toggle().attributes.get('aria-checked'), 'true');
  });

  it('says so when the page does not allow the clipboard, and Open stands out', async () => {
    const t = setup();
    const card = await open(t, { first: 'ask' });
    t.clipboard.reject = true;
    card.chip(1).dispatch('click');
    await flush();
    assert.equal(card.status(), 'This page blocks copying. Open the capture page and copy there.');
    assert.equal(card.statusLevel(), 'error');
    assert.equal(card.button('Open').className, 'btn primary');
    assert.equal(sentOf(t, MSG.PAGE_SHELF_CLIPBOARD_FALLBACK).length, 1);
    assert.equal(
      card.chip(1).attributes.get('aria-label'),
      'Screenshot 1 was not copied: This page blocks copying. Open the capture page and copy there.',
    );
  });
});

describe('shelf.js: Open and Desktop app', () => {
  it('Open asks for the capture page with the token; the card stays', async () => {
    const t = setup();
    const card = await open(t);
    const before = t.sent.length;
    card.button('Open').dispatch('click');
    await flush();
    assert.deepEqual(t.sent.slice(before), [
      { v: PROTOCOL_VERSION, target: TARGET.SW, type: MSG.PAGE_SHELF_OPEN, token: TOKEN, view: 'page' },
    ]);
    t.timers.advance(5000);
    assert.equal(t.hosts().length, 1);
    assert.equal(card.status(), ON_CLIPBOARD_1, 'the status is not touched');
  });

  it('Desktop app asks for the small window', async () => {
    const t = setup();
    const card = await open(t);
    const before = t.sent.length;
    card.button('Desktop app').dispatch('click');
    await flush();
    assert.deepEqual(t.sent.slice(before), [
      { v: PROTOCOL_VERSION, target: TARGET.SW, type: MSG.PAGE_SHELF_OPEN, token: TOKEN, view: 'window' },
    ]);
    assert.equal(card.button('Desktop app').title, 'A small window with the numbers, for apps outside the browser');
  });

  it('a refusal shows in the status line, and a second press while one runs does nothing', async () => {
    const t = setup({
      replies: {
        [MSG.PAGE_SHELF_OPEN]: () => ({ ok: false, error: { code: ERR.BAD_MESSAGE, message: 'Unknown message.' } }),
      },
    });
    const card = await open(t);
    card.button('Open').dispatch('click');
    card.button('Desktop app').dispatch('click');
    await flush();
    assert.equal(sentOf(t, MSG.PAGE_SHELF_OPEN).length, 1);
    assert.equal(card.status(), 'Unknown message.');
    assert.equal(card.statusLevel(), 'error');
  });

  it('they bring nothing into the page, so they work while something covers the card', async () => {
    const t = setup();
    const card = await open(t, { first: 'wait' });
    t.observers.at(-1)?.report({ isIntersecting: true, isVisible: false });
    card.button('Open').dispatch('click');
    await flush();
    assert.equal(sentOf(t, MSG.PAGE_SHELF_OPEN).length, 1);
    assert.deepEqual(itemsAsked(t), []);
  });
});

describe('shelf.js: paste-to-advance and its switch', () => {
  it('a trusted image paste loads the next screenshot after 250 ms', async () => {
    const t = setup();
    const card = await open(t);
    const event = paste(t);
    assert.equal(event.defaultPrevented, false);
    assert.equal(event.propagationStopped, false);
    assert.equal(card.chip(1).attributes.get('aria-label'), 'Screenshot 1 pasted');
    assert.equal(card.status(), 'Screenshot 1 pasted.');
    t.timers.advance(249);
    assert.equal(t.clipboard.writes.length, 1);
    t.timers.advance(1);
    assert.equal(t.clipboard.writes.length, 2);
    await flush();
    assert.equal(card.status(), 'Screenshot 2 is on the clipboard. Press Ctrl+V.');
    assert.equal(card.hint(), '');
    assert.deepEqual(card.states(), ['done', 'clip', 'idle']);

    paste(t);
    t.timers.advance(250);
    await flush();
    paste(t);
    assert.equal(card.status(), 'All 3 screenshots pasted.');
    assert.deepEqual(card.states(), ['done', 'done', 'done']);
    assert.equal(t.hosts().length, 1, 'the card does not close itself');
  });

  it('a text paste pauses auto-advance', async () => {
    const t = setup();
    const card = await open(t);
    paste(t, ['text/plain']);
    assert.equal(card.status(), 'Paused. Click a number to go on.');
    assert.deepEqual(card.states(), ['idle', 'idle', 'idle']);
    paste(t);
    t.timers.advance(1000);
    assert.equal(t.clipboard.writes.length, 1, 'nothing is written while it is paused');
    card.chip(1).dispatch('click');
    await flush();
    paste(t);
    t.timers.advance(250);
    await flush();
    assert.deepEqual(card.states(), ['done', 'clip', 'idle'], 'a click arms it again');
  });

  it('an untrusted paste does nothing', async () => {
    const t = setup();
    const card = await open(t);
    t.win.dispatchEvent({ type: 'paste', isTrusted: false, clipboardData: { types: ['Files'] } });
    t.win.dispatchEvent({ type: 'paste', isTrusted: false, clipboardData: { types: ['text/plain'] } });
    t.timers.advance(1000);
    assert.equal(t.clipboard.writes.length, 1);
    assert.deepEqual(card.states(), ['clip', 'idle', 'idle']);
    assert.equal(card.status(), ON_CLIPBOARD_1);
  });

  it('the switch starts at the setting `pasteAdvance`, and changes this card only', async () => {
    const t = setup({ config: config({ settings: { pasteAdvance: false } }) });
    const card = await open(t);
    assert.equal(card.toggle().attributes.get('aria-checked'), 'false');
    paste(t);
    t.timers.advance(1000);
    assert.equal(t.clipboard.writes.length, 1, 'off: a paste has no effect');
    assert.deepEqual(card.states(), ['clip', 'idle', 'idle']);

    card.toggle().dispatch('click');
    assert.equal(card.toggle().attributes.get('aria-checked'), 'true');
    paste(t);
    t.timers.advance(250);
    await flush();
    assert.deepEqual(card.states(), ['done', 'clip', 'idle']);
    assert.equal(sentOf(t, MSG.PAGE_SHELF_INFO).length, 1, 'no setting is written, nothing is sent for it');
    card.toggle().dispatch('click');
    assert.equal(card.toggle().attributes.get('aria-checked'), 'false');
    paste(t);
    t.timers.advance(1000);
    assert.deepEqual(card.states(), ['done', 'clip', 'idle']);
  });

  it('a config without settings has paste-to-advance on', async () => {
    const t = setup();
    const card = await open(t);
    assert.equal(card.toggle().attributes.get('aria-checked'), 'true');
  });
});

describe('shelf.js: Esc, close and what the page can see', () => {
  it('Esc with the pointer outside the card reaches the page, and the card stays', async () => {
    const t = setup();
    await open(t);
    const event = t.win.dispatch('keydown', { key: 'Escape' });
    assert.equal(event.defaultPrevented, false);
    assert.equal(event.propagationStopped, false);
    t.timers.advance(1000);
    assert.equal(t.hosts().length, 1);
  });

  it('Esc closes the card while the pointer is over it, and then the page does not get that key', async () => {
    const t = setup();
    const card = await open(t);
    card.surface.dispatch('pointerenter');
    const event = t.win.dispatch('keydown', { key: 'Escape' });
    assert.equal(event.defaultPrevented, true);
    assert.equal(event.immediatelyStopped, true);
    t.timers.advance(200);
    assert.equal(t.hosts().length, 0);
  });

  it('the empty card follows the same rule', async () => {
    const t = setup({ info: null });
    const card = await open(t);
    assert.equal(t.win.dispatch('keydown', { key: 'Escape' }).defaultPrevented, false);
    card.surface.dispatch('pointerenter');
    assert.equal(t.win.dispatch('keydown', { key: 'Escape' }).defaultPrevented, true);
  });

  it('a fake Escape does nothing', async () => {
    const t = setup();
    const card = await open(t);
    card.surface.dispatch('pointerenter');
    t.win.dispatchEvent({ type: 'keydown', key: 'Escape', isTrusted: false });
    t.timers.advance(1000);
    assert.equal(t.hosts().length, 1);
  });

  it('the close button closes it; dismiss() too', async () => {
    const t = setup();
    const card = await open(t);
    card.button('Close (Esc)').dispatch('click');
    t.timers.advance(200);
    assert.equal(t.hosts().length, 0);
    await open(t);
    t.ns.shelf.dismiss();
    t.timers.advance(200);
    assert.equal(t.hosts().length, 0);
    t.ns.shelf.dismiss(); // nothing to close: no error
  });

  it('it never closes by itself: not after a copy, not after the last paste, not after an hour', async () => {
    const t = setup({ info: summary({ tileCount: 1 }) });
    await open(t);
    paste(t);
    t.timers.advance(60 * 60 * 1000);
    assert.equal(t.hosts().length, 1);
  });

  it('never takes the focus, and a press does not move it from the editor', async () => {
    const t = setup();
    const card = await open(t);
    for (const el of t.created) assert.equal(el.focusCalls, 0);
    const event = card.surface.dispatch('mousedown');
    assert.equal(event.defaultPrevented, true);
  });

  it('the host has no attribute; a closed shadow root; text only; no <img>', async () => {
    const t = setup({ info: summary({ sourceHost: '<img src=x onerror=1>' }) });
    const card = await open(t);
    assert.equal(card.host.attributes.size, 0);
    assert.equal(card.host.shadowRoot, null);
    assert.ok(card.captions()[0]?.includes('<img src=x onerror=1>'));
    assert.ok(!t.createdTags.includes('img'));
  });

  it('writes nothing into the page: no paste event, no file, no search for a message box', async () => {
    const t = setup();
    const card = await open(t);
    assert.equal('ClipboardEvent' in t.context, false, 'the fake page has no such constructor: a use would throw');
    assert.equal('DataTransfer' in t.context, false);
    card.chip(2).dispatch('click');
    await flush();
    paste(t);
    t.timers.advance(250);
    await flush();
    assert.equal(t.consoleErrors.length, 0);
    assert.ok(!/Insert/i.test(card.text()));
    assert.equal(findAll(card.root, (e) => e.tagName === 'BUTTON' && /insert/i.test(textOf(e))).length, 0);
  });

  it('closes when the extension was reloaded', async () => {
    const t = setup();
    await open(t);
    t.extension.id = undefined;
    t.timers.advance(1000);
    assert.equal(t.hosts().length, 0);
  });

  it('a late answer after the card closed does nothing', async () => {
    /** @type {(value: unknown) => void} */
    let answer = () => {};
    const t = setup({
      replies: {
        [MSG.PAGE_SHELF_INFO]: () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
      },
    });
    t.ns.shelf.start();
    await flush();
    t.ns.shelf.dismiss();
    t.timers.advance(200);
    answer({ ok: true, summary: summary() });
    await flush();
    assert.equal(t.hosts().length, 0);
    assert.equal(t.consoleErrors.length, 0);
  });

  it('a new card in the same tab takes the place of the old one, with its listeners', async () => {
    const t = setup();
    await open(t);
    await open(t);
    assert.equal(t.hosts().length, 1);
    for (const type of ['keydown', 'paste', 'copy', 'cut']) assert.equal(t.win.listenerCount(type), 1, type);
    assert.equal(t.observers.at(0)?.disconnected, true, 'the guard of the old card ended');
  });
});
