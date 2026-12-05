// @ts-check
/**
 * Tests for what the card of the last capture lets into a page that is not the captured one
 * (src/page/shelf.js, with the summary that the service worker really sends: `toShelfSummary`):
 *  - which image bytes come into the page, and when;
 *  - the card always names the source and the destination;
 *  - it shows why a read was refused;
 *  - it writes nothing into the page and never reads a paste.
 * Split out of shelf-isolation-and-copy-on-done.test.js.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ERR, MSG, PROTOCOL_VERSION, TARGET } from '../../src/shared/protocol.js';
import { toShelfSummary } from '../../src/sw/summary.js';
import { FakeElement, findAll, findOne, flush, setupCards, textOf } from '../helpers/fake-card-dom.js';

const SESSION_A = '11111111-1111-4111-8111-111111111111';
const TOKEN = '0c9d6a52-7b1e-4f3a-9a40-2d8e5b7c1f66';
const PNG_BASE64 = 'iVBORw0KGgo=';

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

/** @param {Record<string, unknown>} [more] */
function shelfConfig(more = {}) {
  return {
    protocolVersion: PROTOCOL_VERSION,
    sessionId: SESSION_A,
    mode: 'shelf',
    shelfToken: TOKEN,
    msg: MSG,
    err: ERR,
    target: TARGET,
    ...more,
  };
}

/** What the worker sends to the card: the trimmed summary. @param {Record<string, unknown>} [more] */
function shelfSummary(more = {}) {
  return { ...toShelfSummary(/** @type {any} */ (FULL_SUMMARY)), createdAt: Date.now(), ...more };
}

/**
 * @param {{ info?: unknown, replies?: Record<string, (msg: any) => unknown>, hostname?: string,
 *   href?: string, v2?: boolean }} [options]
 */
function shelfPage({ info = shelfSummary(), replies = {}, hostname = 'chat.example.com', href, v2 = true } = {}) {
  const t = setupCards({
    files: ['src/page/ui-kit.js', 'src/page/shelf.js'],
    config: shelfConfig(),
    intersection: v2,
    hostname,
    href,
    replies: {
      [MSG.PAGE_SHELF_INFO]: () => ({ ok: true, summary: info }),
      [MSG.PAGE_SHELF_GET]: () => ({ ok: true, pngBase64: PNG_BASE64 }),
      ...replies,
    },
  });
  assert.ok(t.ns.shelf);
  return t;
}

/**
 * @param {ReturnType<typeof shelfPage>} t
 * @param {{ ready?: 'no' | 'ask' | 'click' }} [options]  'no': no time has passed. 'ask' (default):
 *   the card is ready and asks for a click on 1. 'click': the user then clicks 1.
 */
async function openShelf(t, { ready = 'ask' } = {}) {
  t.ns.shelf.start();
  await flush();
  await flush();
  if (ready !== 'no') {
    t.observers.at(-1)?.report({ isIntersecting: true, isVisible: true });
    t.timers.advance(400);
    await flush();
    await flush();
  }
  const host = /** @type {FakeElement} */ (t.hosts().at(-1));
  assert.ok(host, 'a card is on screen');
  const root = t.rootOf(host);
  if (ready === 'click') {
    findAll(root, (e) => e.className === 'chip')[0]?.dispatch('click');
    await flush();
    await flush();
  }
  return {
    root,
    text: () => textOf(root),
    status: () => textOf(findAll(root, (e) => e.className === 'status')[0]),
    captions: () => findAll(root, (e) => e.className === 'caption'),
    button: (/** @type {string} */ label) =>
      findOne(
        root,
        (e) => e.tagName === 'BUTTON' && (textOf(e).trim() === label || e.attributes.get('aria-label') === label),
        `button "${label}"`,
      ),
    chips: () => findAll(root, (e) => e.className === 'chip'),
    chip: (/** @type {number} */ n) => /** @type {FakeElement} */ (findAll(root, (e) => e.className === 'chip')[n - 1]),
  };
}

/** @param {ReturnType<typeof shelfPage>} t @returns {unknown[]} The items asked for with page/shelf-get. */
function itemsAsked(t) {
  return t.sent.filter((m) => m.type === MSG.PAGE_SHELF_GET).map((m) => m.item);
}

describe('which image bytes come into the page, and when', () => {
  it('opens with one message (the summary) and asks for no screenshot and no full image', async () => {
    const t = shelfPage();
    await openShelf(t, { ready: 'no' });
    assert.deepEqual(t.sent.map((m) => m.type), [MSG.PAGE_SHELF_INFO]);
    assert.deepEqual(itemsAsked(t), []);
  });

  it('a card that asks for a click has read nothing yet', async () => {
    const t = shelfPage();
    const shelf = await openShelf(t, { ready: 'ask' });
    assert.equal(shelf.status(), 'Click 1 to start.');
    assert.deepEqual(itemsAsked(t), []);
    t.timers.advance(60_000);
    await flush();
    assert.deepEqual(itemsAsked(t), [], 'and nothing later: a card that was only opened reads nothing');
    const noV2 = shelfPage({ v2: false });
    await openShelf(noV2, { ready: 'ask' });
    assert.deepEqual(itemsAsked(noV2), []);
  });

  it('the click on 1 reads screenshot 1 and the one after it: two, not all', async () => {
    const t = shelfPage();
    await openShelf(t, { ready: 'click' });
    assert.deepEqual(itemsAsked(t), [0, 1]);
    t.timers.advance(60_000);
    await flush();
    assert.deepEqual(itemsAsked(t), [0, 1], 'and no more without a paste or a click');
  });

  it('a click on a number reads that screenshot in the click, and then the next one', async () => {
    const t = shelfPage();
    const shelf = await openShelf(t);
    shelf.chip(2).dispatch('click');
    assert.deepEqual(itemsAsked(t), [1], 'in the click');
    await flush();
    assert.deepEqual(itemsAsked(t), [1, 2]);
    assert.equal(itemsAsked(t).includes('full'), false);
  });

  it('Copy full image reads the full image after the click, and nothing ahead', async () => {
    const t = shelfPage();
    const shelf = await openShelf(t);
    shelf.button('Copy full image').dispatch('click');
    await flush();
    assert.deepEqual(itemsAsked(t), ['full']);
  });

  it('each paste reads one more screenshot ahead, never the rest', async () => {
    const t = shelfPage({ info: shelfSummary({ tileCount: 6 }) });
    await openShelf(t, { ready: 'click' });
    assert.deepEqual(itemsAsked(t), [0, 1]);
    t.win.dispatch('paste', { clipboardData: { types: ['Files'] } });
    t.timers.advance(250);
    await flush();
    assert.deepEqual(itemsAsked(t), [0, 1, 2]);
  });

  it('every read carries the token of this tab, and no session ID', async () => {
    const t = shelfPage();
    const shelf = await openShelf(t, { ready: 'click' });
    shelf.button('Open').dispatch('click');
    await flush();
    for (const message of t.sent) {
      assert.equal(message.token, TOKEN, message.type);
      assert.equal('sessionId' in message, false, message.type);
    }
  });

  it('does not show a title, even when a reply has one', async () => {
    const t = shelfPage({ info: { ...shelfSummary(), title: 'Q3 pipeline: Acme CRM record' } });
    const shelf = await openShelf(t);
    assert.ok(!shelf.text().includes('Acme CRM record'));
    assert.ok(!shelf.text().includes('Confidential'), 'nor the place of a save');
  });

  it('the summary of the worker has no title, no session and no warnings to show', () => {
    const sent = /** @type {Record<string, unknown>} */ (toShelfSummary(/** @type {any} */ (FULL_SUMMARY)));
    for (const key of ['title', 'sessionId', 'warnings', 'save']) assert.equal(key in sent, false, key);
    assert.equal(sent['sourceHost'], 'crm.acme.example');
    assert.equal(sent['tileCount'], 3);
  });
});

describe('the card always names the source and the destination', () => {
  it('the card always names the source and the destination', async () => {
    const t = shelfPage();
    const shelf = await openShelf(t, { ready: 'no' });
    const lines = () => shelf.captions().map((e) => textOf(e));
    const both = ['3 AI screenshots from crm.acme.example · just now', 'Into chat.example.com'];
    assert.deepEqual(lines(), both, 'before anything can be copied');
    for (const line of shelf.captions()) assert.notEqual(line.style['display'], 'none');

    await openShelf(t, { ready: 'click' });
    const open = await openShelf(t, { ready: 'click' });
    assert.deepEqual(open.captions().map((e) => textOf(e)), both, 'with a screenshot on the clipboard');

    // Covered, paused, after a failure, and after the capture is gone: the lines stay.
    t.observers.at(-1)?.report({ isIntersecting: true, isVisible: false });
    open.chip(2).dispatch('click');
    assert.deepEqual(open.captions().map((e) => textOf(e)), both);
    t.win.dispatch('paste', { clipboardData: { types: ['text/plain'] } });
    assert.deepEqual(open.captions().map((e) => textOf(e)), both);
    for (const line of open.captions()) assert.notEqual(line.style['display'], 'none');
  });

  it('after the capture is gone, both lines are still there', async () => {
    const t = shelfPage({
      replies: { [MSG.PAGE_SHELF_GET]: () => ({ ok: false, error: { code: ERR.CAPTURE_EXPIRED, message: 'x' } }) },
    });
    const shelf = await openShelf(t);
    shelf.chip(1).dispatch('click');
    await flush();
    assert.deepEqual(
      shelf.captions().map((e) => textOf(e)),
      ['3 AI screenshots from crm.acme.example · just now', 'Into chat.example.com'],
    );
  });

  it('a capture of a local file says "from a local file"', async () => {
    const t = shelfPage({ info: shelfSummary({ sourceHost: '' }) });
    const shelf = await openShelf(t);
    assert.equal(textOf(shelf.captions()[0]), '3 AI screenshots from a local file · just now');
  });

  it('a `blob:` page is named by the host of the origin that made it', async () => {
    const t = shelfPage({ hostname: '', href: 'blob:https:' + '//chat.evil.example/0c9d6a52-7b1e-4f3a' });
    const shelf = await openShelf(t);
    assert.equal(textOf(shelf.captions()[1]), 'Into chat.evil.example');
  });

  it('a page without a web address says so: the line is never left out', async () => {
    for (const href of ['file:' + '///C:/Users/me/page.html', 'data:text/html,hi', 'about:blank', 'blob:null/1234', '']) {
      const t = shelfPage({ hostname: '', href });
      const shelf = await openShelf(t);
      assert.equal(textOf(shelf.captions()[1]), 'Into this page (no web address)', href);
      assert.notEqual(shelf.captions()[1]?.style['display'], 'none', href);
    }
  });

  it('a page whose address cannot be read still gets the line', async () => {
    const t = shelfPage();
    Object.defineProperty(t.context, 'location', {
      get() {
        throw new Error('blocked');
      },
    });
    const shelf = await openShelf(t);
    assert.equal(textOf(shelf.captions()[1]), 'Into this page (no web address)');
  });

  it('a very long host name keeps its END in sight: that is the part that says whose it is', async () => {
    const long = `chatgpt.com.${'a'.repeat(120)}.attacker.example`;
    const t = shelfPage({ hostname: long, info: shelfSummary({ sourceHost: long }) });
    const shelf = await openShelf(t);
    const [source, destination] = shelf.captions();
    assert.ok(textOf(destination).endsWith('.attacker.example'), textOf(destination));
    assert.ok(textOf(destination).startsWith('Into …'));
    assert.equal(textOf(destination).length, 'Into '.length + 48);
    assert.ok(textOf(source).includes('.attacker.example · just now'));
    assert.equal(destination?.title, long, 'the whole name is in the tooltip');
    assert.equal(source?.title, long);
    const short = shelfPage({ hostname: 'a'.repeat(48) });
    assert.equal(textOf((await openShelf(short)).captions()[1]), `Into ${'a'.repeat(48)}`, '48 characters fit');
  });

  it('shows the hosts as text only: no markup, no link, whatever they contain', async () => {
    const evil = '<a href=x>bank.example</a>';
    const t = shelfPage({ hostname: evil, info: shelfSummary({ sourceHost: evil }) });
    const shelf = await openShelf(t);
    assert.ok(textOf(shelf.captions()[0]).includes(evil));
    assert.equal(textOf(shelf.captions()[1]), `Into ${evil}`);
    assert.ok(!t.createdTags.includes('a'));
  });

  it('cuts a host that is longer than a host name can be', async () => {
    const t = shelfPage({ hostname: 'h'.repeat(400) });
    const shelf = await openShelf(t);
    assert.equal(shelf.captions()[1]?.title.length, 253);
  });
});

describe('the card shows why a read was refused', () => {
  // What the offscreen document sends for a token of a capture that a newer one replaced. The
  // card has its own words for it.
  const refused = () => ({
    ok: false,
    error: { code: ERR.CAPTURE_REPLACED, message: 'A newer capture exists. Press Alt+Shift+V again.' },
  });
  const NEWER = 'A newer capture replaced this one. Press Alt+Shift+V again.';

  it('shows the message when the summary is refused', async () => {
    const t = shelfPage({ replies: { [MSG.PAGE_SHELF_INFO]: refused } });
    const shelf = await openShelf(t, { ready: 'no' });
    assert.ok(shelf.text().includes(NEWER));
    assert.equal(shelf.chips().length, 0);
  });

  it('a number and Copy full image show the message, and the clipboard is not written', async () => {
    for (const press of [
      (/** @type {Awaited<ReturnType<typeof openShelf>>} */ s) => s.chip(1),
      (/** @type {Awaited<ReturnType<typeof openShelf>>} */ s) => s.button('Copy full image'),
    ]) {
      const t = shelfPage({ replies: { [MSG.PAGE_SHELF_GET]: refused } });
      const shelf = await openShelf(t);
      press(shelf).dispatch('click');
      await flush();
      assert.equal(shelf.status(), NEWER);
      assert.equal(t.clipboard.landed.length, 0);
      assert.equal(t.sent.some((m) => m.type === MSG.PAGE_SHELF_CLIPBOARD_FALLBACK), false, 'the page was not the problem');
    }
  });

  it('a refusal that is not about the capture does not turn the card off: the next try can work', async () => {
    let fail = true;
    const t = shelfPage({
      replies: {
        [MSG.PAGE_SHELF_GET]: () =>
          fail
            ? { ok: false, error: { code: ERR.INTERNAL, message: 'Something went wrong. Try again.' } }
            : { ok: true, pngBase64: PNG_BASE64 },
      },
    });
    const shelf = await openShelf(t);
    shelf.chip(1).dispatch('click');
    await flush();
    assert.equal(shelf.status(), 'Something went wrong. Try again.');
    assert.equal(shelf.chip(1).disabled, false);
    fail = false;
    shelf.chip(1).dispatch('click');
    await flush();
    assert.equal(shelf.status(), 'Screenshot 1 is on the clipboard. Press Ctrl+V.');
  });
});

describe('the card writes nothing into the page and never reads a paste', () => {
  it('a paste event is only looked at: its types, and nothing else of it', async () => {
    const t = shelfPage();
    await openShelf(t, { ready: 'click' });
    let typeReads = 0;
    const event = t.win.dispatch('paste', {
      clipboardData: {
        get types() {
          typeReads += 1;
          return ['Files'];
        },
        get files() {
          throw new Error('the card must not read the files of a paste');
        },
        get items() {
          throw new Error('the card must not read the items of a paste');
        },
        getData() {
          throw new Error('the card must not read the data of a paste');
        },
      },
    });
    assert.equal(typeReads, 1);
    assert.equal(event.defaultPrevented, false, 'the paste is the page\'s');
    assert.equal(event.propagationStopped, false);
    assert.equal(t.consoleErrors.length, 0);
  });

  it('the focus in a frame: the card says "Into a frame on <host>", dispatches nothing, and does not arm paste-to-advance (S3)', async () => {
    const t = shelfPage();
    const frame = new FakeElement('iframe');
    let events = 0;
    frame.dispatchEvent = () => {
      events += 1;
      return true;
    };
    t.page.activeElement = frame;
    const shelf = await openShelf(t, { ready: 'ask' });
    assert.equal(textOf(shelf.captions()[1]), 'Into a frame on chat.example.com');
    const toggle = findOne(shelf.root, (e) => e.attributes.get('role') === 'switch', 'switch');
    assert.equal(toggle.attributes.get('aria-checked'), 'false', 'paste-to-advance starts off');
    assert.equal(textOf(findAll(shelf.root, (e) => e.className === 'small muted hintline')[0]), 'Then paste it, and click the next number.');
    shelf.chip(2).dispatch('click');
    await flush();
    assert.equal(events, 0);
    assert.equal(shelf.chip(2).dataset['state'], 'clip', 'a number copies as everywhere');
    // A paste that the page sees (in the page itself) does not load the next one by itself.
    t.win.dispatch('paste', { clipboardData: { types: ['Files'] } });
    t.timers.advance(1000);
    await flush();
    assert.equal(itemsAsked(t).includes(3), false);
  });

  it('a frame inside an open shadow root of the page counts, and the line follows the focus', async () => {
    const t = shelfPage();
    const widget = new FakeElement('chat-widget');
    const frame = new FakeElement('IFRAME');
    /** @type {any} */ (widget).shadowRoot = { activeElement: frame };
    t.page.activeElement = widget;
    const shelf = await openShelf(t, { ready: 'ask' });
    assert.equal(textOf(shelf.captions()[1]), 'Into a frame on chat.example.com');
    // The focus comes back to the page: the line says so at the next focus event.
    t.page.activeElement = new FakeElement('div');
    t.doc.dispatch('focusin');
    assert.equal(textOf(shelf.captions()[1]), 'Into chat.example.com');
    // It goes into a frame: the window blurs, and a moment later the frame is the active element.
    t.page.activeElement = new FakeElement('embed');
    t.win.dispatch('blur');
    t.timers.advance(0);
    assert.equal(textOf(shelf.captions()[1]), 'Into a frame on chat.example.com');
  });

  it('a page without a web address with the focus in a frame says so too', async () => {
    const t = shelfPage({ hostname: '', href: 'file:///C:/page.html' });
    t.page.activeElement = new FakeElement('iframe');
    const shelf = await openShelf(t, { ready: 'ask' });
    assert.equal(textOf(shelf.captions()[1]), 'Into a frame on this page (no web address)');
  });

  it('the focus inside the card itself is not a frame', async () => {
    const t = shelfPage();
    const shelf = await openShelf(t, { ready: 'ask' });
    t.page.activeElement = t.hosts().at(-1);
    t.doc.dispatch('focusin');
    assert.equal(textOf(shelf.captions()[1]), 'Into chat.example.com');
  });

  it('the page never learns the bytes through the card: they go to the clipboard API and nowhere else', async () => {
    const t = shelfPage();
    const shelf = await openShelf(t, { ready: 'click' });
    shelf.chip(3).dispatch('click');
    await flush();
    // No element of the card holds image data: no <img>, no canvas beyond the thumbnail, no URL.
    assert.equal(findAll(shelf.root, (e) => e.tagName === 'IMG').length, 0);
    assert.equal(findAll(shelf.root, (e) => e.tagName === 'CANVAS').length, 1);
    assert.equal(findAll(shelf.root, (e) => e.tagName === 'A').length, 0);
    assert.equal(t.clipboard.landed.length, 2);
  });
});
