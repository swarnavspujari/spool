// @ts-check
/**
 * Tests for the flows of the card of the last capture (src/page/shelf.js):
 *  - one guard against clickjacking for the whole card, from the open to the close: everything
 *    that brings bytes into the page or writes the clipboard asks it first;
 *  - a capture that is gone while the card is open (expired, replaced);
 *  - more screenshots than a chat takes in one message;
 *  - the full image that is too tall to copy;
 *  - the keys of the system in the texts.
 * Same fake page as shelf.test.js.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ERR, MSG, PROTOCOL_VERSION, TARGET } from '../../src/shared/protocol.js';
import {
  CARD_BOX,
  FakeElement,
  FakePopoverElement,
  findAll,
  findOne,
  flush,
  setupCards,
  textOf,
} from '../helpers/fake-card-dom.js';

const TOKEN = '22222222-2222-4222-8222-222222222222';
const SESSION = '11111111-1111-4111-8111-111111111111';
const PNG_BASE64 = 'iVBORw0KGgo=';
const COVERED = 'Something on this page covers Spool. Click again in a moment.';
/** What a click on a card that the page keeps from its size gets: waiting would not help. */
const RESIZED = 'This page changes the size of Spool, so it cannot copy here. Use Open or Desktop app.';
const TOO_SMALL = 'The window is too small for Spool to copy. Make it larger, or use Open or Desktop app.';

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

/** @param {Record<string, unknown>} [more] */
function summary(more = {}) {
  return {
    tileCount: 5,
    widthPx: 1500,
    heightPx: 9000,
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
 *   config?: Record<string, unknown>, v2?: boolean, observer?: boolean }} [options]
 */
function setup({ info = summary(), replies = {}, config: cfg = config(), v2 = true } = {}) {
  const t = setupCards({
    files: ['src/page/ui-kit.js', 'src/page/shelf.js'],
    config: cfg,
    intersection: v2,
    hostname: 'chat.example.com',
    replies: {
      [MSG.PAGE_SHELF_INFO]: () => ({ ok: true, summary: info }),
      [MSG.PAGE_SHELF_GET]: () => ({ ok: true, pngBase64: PNG_BASE64 }),
      ...replies,
    },
  });
  return t;
}

/**
 * Opens the card. `ready`: the browser confirms that the card is visible and 400 ms pass, with a
 * document that has no focus, so the card asks for a click and has copied nothing yet.
 * @param {ReturnType<typeof setup>} t
 * @param {{ ready?: boolean }} [options]
 */
async function open(t, { ready = true } = {}) {
  t.ns.shelf.start();
  await flush();
  await flush();
  if (ready) {
    t.page.focused = false;
    t.observers.at(-1)?.report({ isIntersecting: true, isVisible: true });
    t.timers.advance(400);
    await flush();
    t.page.focused = true;
  }
  const host = /** @type {FakeElement} */ (t.hosts().at(-1));
  assert.ok(host, 'a card host is on screen');
  const root = t.rootOf(host);
  return {
    host,
    root,
    surface: findOne(root, (e) => e.className === 'card', 'card'),
    text: () => textOf(root),
    status: () => textOf(findAll(root, (e) => e.className === 'status')[0]),
    statusLevel: () => findAll(root, (e) => e.className === 'status')[0]?.dataset['level'],
    captions: () => findAll(root, (e) => e.className === 'caption').map((e) => textOf(e)),
    button: (/** @type {string} */ label) =>
      findOne(
        root,
        (e) => e.tagName === 'BUTTON' && (textOf(e).trim() === label || e.attributes.get('aria-label') === label),
        `button "${label}"`,
      ),
    has: (/** @type {string} */ label) =>
      findAll(root, (e) => e.tagName === 'BUTTON' && textOf(e).trim() === label).length === 1,
    chips: () => findAll(root, (e) => e.className === 'chip'),
    chip: (/** @type {number} */ n) => /** @type {FakeElement} */ (findAll(root, (e) => e.className === 'chip')[n - 1]),
    states: () => findAll(root, (e) => e.className === 'chip').map((c) => c.dataset['state']),
  };
}

/** @param {ReturnType<typeof setup>} t @returns {unknown[]} */
const itemsAsked = (t) => t.sent.filter((m) => m.type === MSG.PAGE_SHELF_GET).map((m) => m.item);
/** @param {ReturnType<typeof setup>} t @param {string[]} [types] */
const paste = (t, types = ['Files']) => t.win.dispatch('paste', { clipboardData: { types } });
/** The observer of the card that is on screen. @param {ReturnType<typeof setup>} t */
const observer = (t) => /** @type {NonNullable<ReturnType<typeof t.observers.at>>} */ (t.observers.at(-1));

describe('shelf.js: one guard for the whole card', () => {
  it('a browser with IntersectionObserver v2 watches the card, with the visibility option', async () => {
    const t = setup();
    const card = await open(t, { ready: false });
    assert.equal(t.observers.length, 1);
    assert.equal(observer(t).targets[0], card.surface, 'the card, not a button');
    assert.equal(observer(t).options.trackVisibility, true);
    assert.equal(observer(t).options.delay, 100);
    assert.deepEqual([...observer(t).options.threshold], [0, 1]);
  });

  it('a click in the first 400 ms does nothing: no image is asked for, nothing is written', async () => {
    const t = setup();
    const card = await open(t, { ready: false });
    t.timers.advance(399);
    card.chip(1).dispatch('click');
    card.button('Copy full image').dispatch('click');
    await flush();
    assert.deepEqual(itemsAsked(t), []);
    assert.equal(t.clipboard.writes.length, 0);
    assert.equal(card.status(), COVERED);
    assert.equal(card.statusLevel(), 'error');
    assert.deepEqual(card.states(), ['idle', 'idle', 'idle', 'idle', 'idle']);
  });

  it('a covered card fetches nothing', async () => {
    const t = setup();
    const card = await open(t, { ready: false });
    // The page opens its own element over the card. It ignores the pointer, so a click goes
    // through it to the real button; the browser says that the card is not visible.
    observer(t).report({ isIntersecting: true, isVisible: false });
    t.timers.advance(5000);
    await flush();
    assert.deepEqual(itemsAsked(t), [], 'not the first screenshot, not the one after it');
    assert.equal(card.status(), '', 'no automatic write, and no word about one');

    card.chip(1).dispatch('click');
    card.chip(3).dispatch('click');
    card.button('Copy full image').dispatch('click');
    await flush();
    assert.equal(t.sent.length, 1, 'only the summary was ever asked for');
    assert.equal(t.clipboard.writes.length, 0);
    assert.equal(card.status(), COVERED);
    assert.deepEqual(card.states(), ['idle', 'idle', 'idle', 'idle', 'idle']);
    assert.equal(t.sent.some((m) => m.type === MSG.PAGE_SHELF_CLIPBOARD_FALLBACK), false);
  });

  it('a card that is not on the screen at all counts as covered', async () => {
    const t = setup();
    const card = await open(t, { ready: false });
    observer(t).report({ isIntersecting: false, isVisible: false });
    t.timers.advance(1000);
    card.chip(2).dispatch('click');
    await flush();
    assert.deepEqual(itemsAsked(t), []);
    assert.equal(card.status(), COVERED);
  });

  it('puts the card above what covers it, at most once a second', async () => {
    const t = setup();
    const card = await open(t);
    const host = /** @type {FakePopoverElement} */ (/** @type {unknown} */ (card.host));
    const shown = host.shown;
    observer(t).report({ isIntersecting: true, isVisible: false });
    assert.equal(host.shown, shown + 1, 'raised at once');
    observer(t).report({ isIntersecting: true, isVisible: true });
    observer(t).report({ isIntersecting: true, isVisible: false });
    assert.equal(host.shown, shown + 1, 'not again within a second');
    t.timers.advance(1000);
    observer(t).report({ isIntersecting: true, isVisible: true });
    observer(t).report({ isIntersecting: true, isVisible: false });
    assert.ok(host.shown >= shown + 2, 'again after a second');
  });

  it('after the cover is gone, a click works only after 400 ms of a visible card, and the line goes', async () => {
    const t = setup();
    const card = await open(t);
    observer(t).report({ isIntersecting: true, isVisible: false });
    card.chip(2).dispatch('click');
    assert.equal(card.status(), COVERED);
    observer(t).report({ isIntersecting: true, isVisible: true });
    t.timers.advance(399);
    card.chip(2).dispatch('click');
    await flush();
    assert.deepEqual(itemsAsked(t), []);
    assert.equal(card.status(), COVERED);
    t.timers.advance(1);
    assert.equal(card.status(), '', 'the card is ready again: the line goes by itself');
    card.chip(2).dispatch('click');
    await flush();
    assert.equal(card.chip(2).dataset['state'], 'clip');
    assert.deepEqual(itemsAsked(t), [1, 2]);
  });

  it('a cover that comes back within the 400 ms starts the wait again', async () => {
    const t = setup();
    const card = await open(t);
    observer(t).report({ isIntersecting: true, isVisible: false });
    observer(t).report({ isIntersecting: true, isVisible: true });
    t.timers.advance(300);
    observer(t).report({ isIntersecting: true, isVisible: false });
    observer(t).report({ isIntersecting: true, isVisible: true });
    t.timers.advance(300);
    card.chip(1).dispatch('click');
    await flush();
    assert.deepEqual(itemsAsked(t), [], '600 ms after the first, but only 300 after the second');
    t.timers.advance(100);
    card.chip(1).dispatch('click');
    await flush();
    assert.deepEqual(itemsAsked(t), [0, 1]);
  });

  it('a cover that comes while an image is on its way: the click was acted on, the fetch ahead is not', async () => {
    /** @type {(value: unknown) => void} */
    let answer = () => {};
    const t = setup({
      replies: {
        [MSG.PAGE_SHELF_GET]: () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
      },
    });
    const card = await open(t);
    card.chip(1).dispatch('click');
    observer(t).report({ isIntersecting: true, isVisible: false });
    answer({ ok: true, pngBase64: PNG_BASE64 });
    await flush();
    assert.equal(card.chip(1).dataset['state'], 'clip');
    assert.deepEqual(itemsAsked(t), [0], 'screenshot 2 is not fetched under a cover');
  });

  it('a write after a paste does not run under a cover: it pauses', async () => {
    const t = setup();
    const card = await open(t);
    card.chip(1).dispatch('click');
    await flush();
    paste(t);
    observer(t).report({ isIntersecting: true, isVisible: false });
    t.timers.advance(250);
    await flush();
    assert.equal(t.clipboard.writes.length, 1, 'screenshot 2 was not written');
    assert.equal(card.status(), 'Paused. Click a number to go on.');
    assert.deepEqual(card.states(), ['done', 'idle', 'idle', 'idle', 'idle']);
  });

  it('a browser without v2 reports no answer: then the wait of 400 ms is the guard', async () => {
    const t = setup({ v2: false });
    const card = await open(t, { ready: false });
    assert.equal(t.observers.length, 0);
    card.chip(1).dispatch('click');
    await flush();
    assert.deepEqual(itemsAsked(t), []);
    t.timers.advance(400);
    card.chip(1).dispatch('click');
    await flush();
    assert.equal(card.chip(1).dataset['state'], 'clip');
  });

  it('an IntersectionObserver that throws does not stop the card', async () => {
    const t = setup({ v2: false });
    t.context.IntersectionObserver = function Broken() {
      throw new Error('not here');
    };
    const card = await open(t, { ready: false });
    t.timers.advance(400);
    card.chip(1).dispatch('click');
    await flush();
    assert.equal(card.chip(1).dataset['state'], 'clip');
    assert.equal(t.consoleErrors.length, 0);
  });

  it('the guard lives as long as the card: it still refuses after copies, pastes and a failure', async () => {
    const t = setup();
    const card = await open(t);
    card.chip(1).dispatch('click');
    await flush();
    paste(t);
    t.timers.advance(250);
    await flush();
    const full = card.button('Copy full image');
    full.dispatch('click');
    await flush();
    assert.equal(observer(t).disconnected, false, 'never stopped while the card is open');
    const asked = itemsAsked(t).length;
    observer(t).report({ isIntersecting: true, isVisible: false });
    for (const n of [1, 2, 3, 4, 5]) card.chip(n).dispatch('click');
    full.dispatch('click');
    await flush();
    assert.equal(itemsAsked(t).length, asked);
    assert.equal(card.status(), COVERED);
  });

  it('the observer ends with the card: no answer after it closed, no timer left', async () => {
    const t = setup();
    const card = await open(t, { ready: false });
    card.button('Close (Esc)').dispatch('click');
    assert.equal(observer(t).disconnected, true);
    t.timers.advance(200);
    assert.equal(t.timers.pending, 0);
    observer(t).report({ isIntersecting: true, isVisible: true });
    t.timers.advance(1000);
    await flush();
    assert.deepEqual(itemsAsked(t), []);
    assert.equal(t.consoleErrors.length, 0);
  });

  it('only a trusted click counts: a fake click on a number does nothing', async () => {
    const t = setup();
    const card = await open(t);
    card.chip(1).dispatchEvent({ type: 'click', isTrusted: false });
    await flush();
    assert.deepEqual(itemsAsked(t), []);
  });

  it('the empty card needs no guard: it has nothing to copy', async () => {
    const t = setup({ info: null });
    await open(t, { ready: false });
    assert.equal(t.observers.length, 0);
  });
});

describe('shelf.js: the card must be at its real size and wholly in the window (S1)', () => {
  /** The box of a card shrunk by `html { zoom: 0.1 }` (the page undoes it for its own body). */
  const SHRUNK = { left: 962.4, top: 762.4, right: 998.4, bottom: 798.4, width: 36, height: 36 };
  /** The box of a card under `zoom: 2`: 720 px, still inside the window. */
  const BLOWN_UP = { left: 248, top: 48, right: 968, bottom: 768, width: 720, height: 720 };

  it('a card that an ancestor zoom shrank takes no click: the browser still says that it is visible', async () => {
    const t = setup();
    const card = await open(t, { ready: false });
    card.surface.rect = SHRUNK;
    /** @type {any} */ (card.surface).currentCSSZoom = 0.1;
    observer(t).report({ isIntersecting: true, isVisible: true });
    t.timers.advance(5000);
    await flush();
    assert.equal(card.status(), '', 'the card does not even ask for a click');
    card.chip(1).dispatch('click');
    card.button('Copy full image').dispatch('click');
    await flush();
    assert.deepEqual(itemsAsked(t), [], 'no screenshot came into the page');
    assert.equal(t.clipboard.writes.length, 0);
    assert.equal(card.status(), RESIZED, 'not "in a moment": waiting does not undo the zoom');
  });

  it('the box alone is enough: a browser without `currentCSSZoom` is guarded too', async () => {
    const t = setup();
    const card = await open(t, { ready: false });
    card.surface.rect = SHRUNK;
    observer(t).report({ isIntersecting: true, isVisible: true });
    t.timers.advance(1000);
    card.chip(1).dispatch('click');
    await flush();
    assert.deepEqual(itemsAsked(t), []);
    assert.equal(card.status(), RESIZED);
  });

  it('a zoom alone is enough: a zoom that the box hides from a test still counts', async () => {
    const t = setup();
    const card = await open(t, { ready: false });
    /** @type {any} */ (card.surface).currentCSSZoom = 1.5;
    observer(t).report({ isIntersecting: true, isVisible: true });
    t.timers.advance(1000);
    card.chip(1).dispatch('click');
    await flush();
    assert.deepEqual(itemsAsked(t), []);
  });

  it('a card blown up past its size, or pushed out of the window, takes no click', async () => {
    for (const rect of [
      BLOWN_UP,
      { left: 824, top: 424, right: 1184, bottom: 784, width: 360, height: 360 },
      { left: 624, top: 600, right: 984, bottom: 960, width: 360, height: 360 },
    ]) {
      const t = setup();
      const card = await open(t, { ready: false });
      card.surface.rect = rect;
      observer(t).report({ isIntersecting: true, isVisible: true });
      t.timers.advance(1000);
      card.chip(1).dispatch('click');
      await flush();
      assert.deepEqual(itemsAsked(t), [], JSON.stringify(rect));
    }
  });

  it('a host that the page moved into a small element of its own takes no click', async () => {
    const t = setup();
    const card = await open(t, { ready: false });
    // `position: fixed` inside an element with a transform or `contain`: the card shrinks to fit.
    card.root.rect = { left: 100, top: 100, right: 300, bottom: 300, width: 200, height: 200 };
    card.surface.rect = { left: 116, top: 116, right: 284, bottom: 284, width: 168, height: 168 };
    observer(t).report({ isIntersecting: true, isVisible: true });
    t.timers.advance(1000);
    card.chip(1).dispatch('click');
    await flush();
    assert.deepEqual(itemsAsked(t), []);
    assert.equal(card.status(), COVERED, 'the keep-on-top puts it back: this one can pass by waiting');
  });

  it('a small window gives a smaller card, and it still works (browser zoom, a narrow window)', async () => {
    const t = setup();
    const card = await open(t, { ready: false });
    t.context['innerWidth'] = 380;
    t.context['innerHeight'] = 300;
    t.context['visualViewport'] = { width: 380, height: 300, offsetLeft: 0, offsetTop: 0, scale: 1 };
    card.root.rect = { left: 0, top: 0, right: 380, bottom: 300, width: 380, height: 300 };
    card.surface.rect = { left: 16, top: 16, right: 364, bottom: 284, width: 348, height: 268 };
    observer(t).report({ isIntersecting: true, isVisible: true });
    t.timers.advance(1000);
    await flush();
    assert.equal(card.status(), 'Click 1 to start.');
    card.chip(1).dispatch('click');
    await flush();
    assert.deepEqual(card.states(), ['clip', 'idle', 'idle', 'idle', 'idle']);
  });

  it('a box that is off by less than a pixel (layout snapping) is the real size', async () => {
    const t = setup();
    const card = await open(t, { ready: false });
    card.surface.rect = { left: 624.4, top: 424.2, right: 983.6, bottom: 783.8, width: 359.2, height: 359.6 };
    observer(t).report({ isIntersecting: true, isVisible: true });
    t.timers.advance(1000);
    card.chip(1).dispatch('click');
    await flush();
    assert.deepEqual(card.states(), ['clip', 'idle', 'idle', 'idle', 'idle']);
  });

  it('a card that comes back to its size waits 400 ms again, also when the page restores it just before the click', async () => {
    const t = setup();
    const card = await open(t);
    assert.equal(card.status(), 'Click 1 to start.');
    // The page shrinks the card while the user aims at its own button, and restores it.
    card.surface.rect = SHRUNK;
    t.resizeObservers.at(-1)?.resize();
    t.timers.advance(2000);
    card.surface.rect = CARD_BOX;
    t.resizeObservers.at(-1)?.resize();
    t.timers.advance(100);
    card.chip(1).dispatch('click');
    await flush();
    assert.deepEqual(itemsAsked(t), [], 'restored 100 ms ago: not yet');
    assert.equal(card.status(), COVERED);
    t.timers.advance(300);
    card.chip(1).dispatch('click');
    await flush();
    assert.deepEqual(card.states(), ['clip', 'idle', 'idle', 'idle', 'idle']);
  });

  it('a shrink that no observer reported is found by the click itself, and starts the wait again', async () => {
    const t = setup();
    const card = await open(t);
    card.surface.rect = SHRUNK;
    card.chip(1).dispatch('click');
    await flush();
    assert.deepEqual(itemsAsked(t), []);
    card.surface.rect = CARD_BOX;
    card.chip(1).dispatch('click');
    await flush();
    assert.deepEqual(itemsAsked(t), [], 'the 400 ms start when the size is right again');
    t.timers.advance(400);
    card.chip(1).dispatch('click');
    await flush();
    assert.deepEqual(itemsAsked(t), [0, 1]);
  });

  it('a write after a paste does not run while the card is shrunk: it pauses', async () => {
    const t = setup();
    const card = await open(t);
    card.chip(1).dispatch('click');
    await flush();
    const asked = itemsAsked(t).length;
    paste(t);
    card.surface.rect = SHRUNK;
    t.timers.advance(250);
    await flush();
    assert.equal(itemsAsked(t).length, asked, 'nothing more came into the page');
    assert.equal(t.clipboard.writes.length, 1);
    assert.equal(card.status(), 'Paused. Click a number to go on.');
  });

  it('watches the device pixels of the card and the size of the window, and lets go of both when it closes', async () => {
    const t = setup();
    const card = await open(t);
    const sizes = /** @type {NonNullable<ReturnType<typeof t.resizeObservers.at>>} */ (t.resizeObservers.at(-1));
    assert.equal(sizes.targets[0]?.target, card.surface);
    assert.equal(sizes.targets[0]?.options?.box, 'device-pixel-content-box');
    assert.equal(t.win.listenerCount('resize'), 1);
    card.button('Close (Esc)').dispatch('click');
    assert.equal(sizes.disconnected, true);
    assert.equal(t.win.listenerCount('resize'), 0);
  });
});

describe('shelf.js: the room that the scroll bars take is measured, not assumed', () => {
  /**
   * Opens a card in a window of `inner` (innerWidth × innerHeight) whose visual viewport is
   * `view`; the host and the card have the boxes that the browser gives them there.
   * @param {{ inner: [number, number], view: Record<string, number>, root: [number, number],
   *   card: { left: number, top: number, width: number, height: number } }} at
   */
  async function openIn({ inner, view, root, card: place }) {
    const t = setup();
    const card = await open(t, { ready: false });
    t.context['innerWidth'] = inner[0];
    t.context['innerHeight'] = inner[1];
    t.context['visualViewport'] = { offsetLeft: 0, offsetTop: 0, scale: 1, ...view };
    card.root.rect = { left: 0, top: 0, right: root[0], bottom: root[1], width: root[0], height: root[1] };
    card.surface.rect = {
      ...place,
      right: place.left + place.width,
      bottom: place.top + place.height,
    };
    observer(t).report({ isIntersecting: true, isVisible: true });
    t.timers.advance(1000);
    await flush();
    return { t, card };
  }

  /** The card in its corner of a host box of `w` × `h`. @param {number} w @param {number} h */
  const corner = (w, h) => ({ left: w - 16 - 360, top: h - 16 - 360, width: 360, height: 360 });

  it('a scroll bar that is wider than 24 CSS px at a low browser zoom: the card works (50 % and 33 %)', async () => {
    // A 15 px scroll bar is 30 CSS px at 50 %; a 17 px one is 51 CSS px at 33 %. Both directions.
    for (const [inner, bar] of /** @type {[[number, number], number][]} */ ([
      [[2000, 1600], 30],
      [[3030, 2424], 51],
    ])) {
      const w = inner[0] - bar;
      const h = inner[1] - bar;
      const { t, card } = await openIn({ inner, view: { width: w, height: h }, root: [w, h], card: corner(w, h) });
      assert.equal(card.status(), 'Click 1 to start.', `${inner[0]}: ready`);
      card.chip(1).dispatch('click');
      await flush();
      assert.deepEqual(card.states(), ['clip', 'idle', 'idle', 'idle', 'idle'], `${inner[0]}: copied`);
      assert.deepEqual(itemsAsked(t).slice(0, 1), [0]);
    }
  });

  it('a very wide scroll bar that the page styles, with the card wholly beside it: the card works', async () => {
    const { card } = await openIn({ inner: [1000, 800], view: { width: 700, height: 800 }, root: [700, 800], card: corner(700, 800) });
    assert.equal(card.status(), 'Click 1 to start.');
  });

  it('a host that reaches under a wide scroll bar of the page takes no click: the card is partly hidden', async () => {
    // The page styled a 300 px scroll bar and took the host out of the top layer into a box as wide
    // as the whole window: the card would be under the scroll bar, which the page draws. The box is
    // inside `innerWidth`, so a check against `innerWidth` alone would pass it.
    const { t, card } = await openIn({ inner: [1000, 800], view: { width: 700, height: 800 }, root: [1000, 800], card: corner(1000, 800) });
    assert.equal(card.status(), '');
    card.chip(1).dispatch('click');
    await flush();
    assert.deepEqual(itemsAsked(t), []);
    assert.equal(card.status(), COVERED);
  });

  it('a card that pinch zoom puts out of sight takes no click', async () => {
    const { t, card } = await openIn({
      inner: [1000, 800],
      view: { width: 500, height: 400, scale: 2 },
      root: [1000, 800],
      card: corner(1000, 800),
    });
    card.chip(1).dispatch('click');
    await flush();
    assert.deepEqual(itemsAsked(t), []);
  });

  it('a browser that does not say what is in sight gets no click', async () => {
    const t = setup();
    const card = await open(t, { ready: false });
    t.context['visualViewport'] = null;
    observer(t).report({ isIntersecting: true, isVisible: true });
    t.timers.advance(1000);
    card.chip(1).dispatch('click');
    await flush();
    assert.deepEqual(itemsAsked(t), []);
  });
});

describe('shelf.js: a refusal that waiting does not clear says what to do instead', () => {
  it('a card blown up by the page: the words name Open and Desktop app, and both still work', async () => {
    const t = setup({ replies: { [MSG.PAGE_SHELF_OPEN]: () => ({ ok: true }) } });
    const card = await open(t, { ready: false });
    card.surface.rect = { left: 248, top: 48, right: 968, bottom: 768, width: 720, height: 720 };
    observer(t).report({ isIntersecting: true, isVisible: true });
    t.timers.advance(1000);
    card.chip(1).dispatch('click');
    await flush();
    assert.equal(card.status(), RESIZED);
    assert.equal(card.statusLevel(), 'error');
    card.button('Open').dispatch('click');
    card.button('Desktop app').dispatch('click');
    await flush();
    await flush();
    const opened = t.sent.filter((m) => m.type === MSG.PAGE_SHELF_OPEN).map((m) => m.view);
    assert.deepEqual(opened.slice(0, 1), ['page'], 'Open is sent without the guard');
    assert.deepEqual(itemsAsked(t), []);
  });

  it('a window too small for the card says so', async () => {
    const t = setup();
    const card = await open(t, { ready: false });
    t.context['innerWidth'] = 180;
    t.context['visualViewport'] = { width: 180, height: 800, offsetLeft: 0, offsetTop: 0, scale: 1 };
    card.root.rect = { left: 0, top: 0, right: 180, bottom: 800, width: 180, height: 800 };
    card.surface.rect = { left: 16, top: 424, right: 164, bottom: 784, width: 148, height: 360 };
    observer(t).report({ isIntersecting: true, isVisible: true });
    t.timers.advance(1000);
    card.chip(1).dispatch('click');
    await flush();
    assert.deepEqual(itemsAsked(t), []);
    assert.equal(card.status(), TOO_SMALL);
  });

  it('the words go when the page lets go and the card is ready again', async () => {
    const t = setup();
    const card = await open(t);
    /** @type {any} */ (card.surface).currentCSSZoom = 0.9;
    card.chip(1).dispatch('click');
    await flush();
    assert.equal(card.status(), RESIZED);
    /** @type {any} */ (card.surface).currentCSSZoom = 1;
    t.resizeObservers.at(-1)?.resize();
    t.timers.advance(400);
    assert.equal(card.status(), '');
    card.chip(1).dispatch('click');
    await flush();
    assert.equal(card.chip(1).dataset['state'], 'clip');
  });

  it('a cover still gets "in a moment"', async () => {
    const t = setup();
    const card = await open(t);
    observer(t).report({ isIntersecting: true, isVisible: false });
    card.chip(1).dispatch('click');
    assert.equal(card.status(), COVERED);
  });
});

describe('shelf.js: what an ancestor of the host can pass into the card (S1)', () => {
  it('the stylesheet uses no custom property: a page that registers one cannot change a colour', () => {
    const t = setup();
    t.ns.shelf.start();
    const host = /** @type {FakeElement} */ (t.hosts().at(-1));
    const css = /** @type {any} */ (host.shadow).adoptedStyleSheets.map((/** @type {any} */ s) => s.text).join('\n');
    assert.equal(/var\(/.test(css), false, 'no var(): every value is written in');
    assert.equal(/--[a-z]/.test(css.replace(/<!--|-->/g, '')), false, 'and no custom property is declared');
    assert.match(css, /background: #1C1D20/);
  });

  it('the host resets what `all: initial` leaves alone: direction, bidi and its own zoom', () => {
    const t = setup();
    t.ns.shelf.start();
    const host = /** @type {FakeElement} */ (t.hosts().at(-1));
    const css = /** @type {any} */ (host.shadow).adoptedStyleSheets[0].text;
    const rule = /:host \{([^}]*)\}/.exec(css)?.[1] ?? '';
    for (const line of ['all: initial !important', 'zoom: 1 !important', 'direction: ltr !important', 'unicode-bidi: isolate !important']) {
      assert.ok(rule.includes(line), line);
    }
  });
});

describe('shelf.js: the capture is gone while the card is open', () => {
  /** @param {string} code @param {string} [message] */
  const refuse = (code, message = 'x') => () => ({ ok: false, error: { code, message } });

  it('an expired capture disables every chip and says why', async () => {
    const t = setup({ replies: { [MSG.PAGE_SHELF_GET]: refuse(ERR.CAPTURE_EXPIRED) } });
    const card = await open(t);
    card.chip(2).dispatch('click');
    await flush();
    assert.equal(card.status(), 'This capture has expired. Capture again with Alt+Shift+S.');
    assert.equal(card.statusLevel(), 'error');
    assert.ok(card.chips().every((c) => c.disabled === true));
    assert.equal(card.button('Copy full image').disabled, true);
    assert.equal(t.hosts().length, 1, 'the card stays open with the reason');
    // Both ends are still named.
    assert.deepEqual(card.captions(), ['5 AI screenshots from github.com · just now', 'Into chat.example.com']);
    // Open and Desktop app are off too, and nothing else is sent.
    assert.equal(card.button('Open').disabled, true);
    assert.equal(card.button('Desktop app').disabled, true);
    const sent = t.sent.length;
    card.chip(1).dispatch('click');
    card.button('Copy full image').dispatch('click');
    paste(t);
    t.timers.advance(1000);
    await flush();
    assert.equal(t.sent.length, sent);
  });

  it('a newer capture: the reason names the key that opens the card again', async () => {
    const t = setup({ replies: { [MSG.PAGE_SHELF_GET]: refuse(ERR.CAPTURE_REPLACED) } });
    const card = await open(t);
    card.button('Copy full image').dispatch('click');
    await flush();
    assert.equal(card.status(), 'A newer capture replaced this one. Press Alt+Shift+V again.');
    assert.ok(card.chips().every((c) => c.disabled));
  });

  it('"not found" after the card showed a capture reads as ended, with the key: never "Nothing to paste yet"', async () => {
    // The worker says "Nothing to paste yet." when the offscreen document closed after the
    // capture expired: that text is for a card that never had a capture.
    const nothing = 'Nothing to paste yet. Press Alt+Shift+S to spool a page.';
    for (const press of ['number', 'full', 'open', 'window']) {
      const t = setup({
        replies: {
          [MSG.PAGE_SHELF_GET]: refuse(ERR.SESSION_NOT_FOUND, nothing),
          [MSG.PAGE_SHELF_OPEN]: refuse(ERR.SESSION_NOT_FOUND, nothing),
        },
      });
      const card = await open(t);
      const button =
        press === 'number'
          ? card.chip(1)
          : card.button(press === 'full' ? 'Copy full image' : press === 'open' ? 'Open' : 'Desktop app');
      button.dispatch('click');
      await flush();
      await flush();
      assert.equal(card.status(), 'This capture has ended. Capture again with Alt+Shift+S.', press);
      assert.equal(card.statusLevel(), 'error', press);
      assert.ok(!card.text().includes('Nothing to paste yet'), press);
      assert.ok(card.chips().every((c) => c.disabled), `${press}: the numbers are off`);
      for (const label of ['Copy full image', 'Open', 'Desktop app']) {
        assert.equal(card.button(label).disabled, true, `${press}: ${label} is off`);
      }
    }
  });

  it('Open and Desktop app on an expired or replaced capture say why with the key, and turn the numbers off', async () => {
    for (const [code, words] of [
      [ERR.CAPTURE_EXPIRED, 'This capture has expired. Capture again with Alt+Shift+S.'],
      [ERR.CAPTURE_REPLACED, 'A newer capture replaced this one. Press Alt+Shift+V again.'],
    ]) {
      const t = setup({ replies: { [MSG.PAGE_SHELF_OPEN]: refuse(code, 'Capture again.') } });
      const card = await open(t);
      card.button('Desktop app').dispatch('click');
      await flush();
      await flush();
      assert.equal(card.status(), words);
      assert.ok(card.chips().every((c) => c.disabled));
    }
  });

  it('expiry found by the first click: the card says why at once', async () => {
    const t = setup({ replies: { [MSG.PAGE_SHELF_GET]: refuse(ERR.CAPTURE_EXPIRED) } });
    const card = await open(t);
    card.chip(1).dispatch('click');
    await flush();
    assert.equal(card.status(), 'This capture has expired. Capture again with Alt+Shift+S.');
    assert.ok(card.chips().every((c) => c.disabled));
  });

  it('expiry found by a write after a paste: the chip that was pasted stays marked', async () => {
    let expired = false;
    const t = setup({
      replies: {
        [MSG.PAGE_SHELF_GET]: () =>
          expired
            ? { ok: false, error: { code: ERR.CAPTURE_EXPIRED, message: 'x' } }
            : { ok: true, pngBase64: PNG_BASE64 },
      },
    });
    const card = await open(t);
    card.chip(1).dispatch('click');
    await flush(); // screenshot 2 is fetched ahead, and kept
    paste(t);
    t.timers.advance(250);
    await flush();
    expired = true; // the hour is over
    paste(t);
    t.timers.advance(250);
    await flush();
    assert.equal(card.status(), 'This capture has expired. Capture again with Alt+Shift+S.');
    assert.equal(card.chip(1).attributes.get('aria-label'), 'Screenshot 1 pasted');
    assert.equal(card.chip(2).attributes.get('aria-label'), 'Screenshot 2 pasted');
    assert.ok(card.chips().every((c) => c.disabled));
  });
});

describe('shelf.js: more screenshots than a chat takes in one message', () => {
  it('a line after number 20 and a note; no second button, no batches', async () => {
    const t = setup({ info: summary({ tileCount: 26 }) });
    const card = await open(t);
    assert.equal(card.chips().length, 26);
    assert.equal(findAll(card.root, (e) => e.className === 'chipbreak').length, 1);
    assert.ok(card.text().includes('Most AI chats take 20 images in one message. Send after 20, then go on.'));
    assert.ok(!/Insert|first 20|the other/i.test(card.text()));
  });

  it('after the paste of screenshot 20 it pauses and says what to do', async () => {
    const t = setup({ info: summary({ tileCount: 26 }) });
    const card = await open(t);
    card.chip(20).dispatch('click');
    await flush();
    paste(t);
    assert.equal(card.status(), '20 pasted. Send your message, then click 21.');
    assert.equal(card.statusLevel(), 'ok');
    t.timers.advance(1000);
    await flush();
    assert.equal(card.chip(21).dataset['state'], 'idle', 'not loaded by itself');
    assert.equal(card.chip(21).dataset['next'], '');
  });

  it('20 screenshots or fewer: no line and no note', async () => {
    const t = setup({ info: summary({ tileCount: 20 }) });
    const card = await open(t);
    assert.equal(findAll(card.root, (e) => e.className === 'chipbreak').length, 0);
    assert.ok(!card.text().includes('Most AI chats'));
  });

  it('uses the limit that the worker sends in the config', async () => {
    const t = setup({
      info: summary({ tileCount: 7 }),
      config: config({ limits: { maxImagesPerMessage: 3, maxClipboardBitmapBytes: 256 * 1024 * 1024 } }),
    });
    const card = await open(t);
    assert.equal(findAll(card.root, (e) => e.className === 'chipbreak').length, 2);
    card.chip(3).dispatch('click');
    await flush();
    paste(t);
    assert.equal(card.status(), '3 pasted. Send your message, then click 4.');
  });
});

describe('shelf.js: a capture that is too tall to copy as one image', () => {
  it('has no "Copy full image"; the numbers still work', async () => {
    const t = setup({ info: summary({ widthPx: 1500, heightPx: 70_000 }) });
    const card = await open(t);
    assert.equal(card.has('Copy full image'), false);
    assert.ok(card.has('Open'));
    card.chip(1).dispatch('click');
    await flush();
    assert.equal(card.chip(1).dataset['state'], 'clip');
    assert.equal(t.consoleErrors.length, 0);
  });

  it('keeps the button for a capture that is under the limit', async () => {
    const t = setup({ info: summary({ widthPx: 1500, heightPx: 44_000 }) });
    assert.ok((await open(t)).has('Copy full image'));
  });

  it('uses the limit of the config, and the built-in one without it', async () => {
    const small = setup({
      config: config({ limits: { maxImagesPerMessage: 20, maxClipboardBitmapBytes: 1000 } }),
    });
    assert.equal((await open(small)).has('Copy full image'), false);
    const bad = setup({ config: config({ limits: { maxImagesPerMessage: 20, maxClipboardBitmapBytes: -5 } }) });
    assert.ok((await open(bad)).has('Copy full image'), 'a bad limit is the built-in one');
  });

  it('a size that is not a whole positive number counts as 0: the full image can be copied', async () => {
    const t = setup({ info: summary({ widthPx: 'wide', heightPx: -1 }) });
    assert.ok((await open(t)).has('Copy full image'));
  });
});

describe('shelf.js: keys of the system', () => {
  const MAC = {
    start: { parts: ['⌃', '⇧', 'S'], text: '⌃⇧S' },
    insert: { parts: ['⌃', '⇧', 'V'], text: '⌃⇧V' },
    paste: { parts: ['⌘', 'V'], text: '⌘V' },
  };

  it('uses the keys that the worker wrote for a Mac in the texts of the card', async () => {
    const t = setup({ config: config({ keys: MAC }) });
    const card = await open(t);
    card.chip(1).dispatch('click');
    await flush();
    assert.equal(card.status(), 'Screenshot 1 is on the clipboard. Press ⌘V.');

    const empty = setup({ info: null, config: config({ keys: MAC }) });
    assert.ok((await open(empty)).text().includes('Nothing to paste yet. Press ⌃⇧S to spool a page.'));

    const gone = setup({
      config: config({ keys: MAC }),
      replies: { [MSG.PAGE_SHELF_GET]: () => ({ ok: false, error: { code: ERR.CAPTURE_REPLACED, message: 'x' } }) },
    });
    const other = await open(gone);
    other.chip(1).dispatch('click');
    await flush();
    assert.equal(other.status(), 'A newer capture replaced this one. Press ⌃⇧V again.');
  });

  it('without a key for the command, no text names one', async () => {
    const none = config({ shortcuts: { start: '', insert: '' } });
    const empty = setup({ info: null, config: none });
    assert.ok((await open(empty)).text().includes('Nothing to paste yet. Click the Spool button to spool a page.'));
    const gone = setup({
      config: none,
      replies: { [MSG.PAGE_SHELF_GET]: () => ({ ok: false, error: { code: ERR.CAPTURE_REPLACED, message: 'x' } }) },
    });
    const card = await open(gone);
    card.chip(1).dispatch('click');
    await flush();
    assert.equal(card.status(), 'A newer capture replaced this one.');
  });
});
