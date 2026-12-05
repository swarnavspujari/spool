// @ts-check
/**
 * Tests for what the shelf and the toast do in the page (src/page/shelf.js, src/page/toast.js,
 * src/page/ui-kit.js):
 *  - the shelf asks for image bytes only after a click, and shows why a read was refused;
 *  - the shelf does not dispatch a paste when the focus is in a frame;
 *  - the toast says "Saved" when nothing was copied (the setting `copyOnDone` is off).
 * Split out of shelf-isolation-and-copy-on-done.test.js.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ERR, MSG, PROTOCOL_VERSION, TARGET } from '../../src/shared/protocol.js';
import { toShelfSummary } from '../../src/sw/summary.js';
import {
  FakeElement,
  findAll,
  findOne,
  flush,
  setupCards,
  textOf,
} from '../helpers/fake-card-dom.js';

const SESSION_A = '11111111-1111-4111-8111-111111111111';
const TOKEN = '0c9d6a52-7b1e-4f3a-9a40-2d8e5b7c1f66';
const PNG_BASE64 = 'iVBORw0KGgo=';

const NEWER = 'A newer capture exists. Press Alt+Shift+V again.';
const FRAME = 'Spool cannot insert into an embedded frame. Click a number to copy one instead.';
const FRAME_ONE = 'Spool cannot insert into an embedded frame. Click Copy full image.';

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

// ---------------------------------------------------------------------------------------------
// The shelf page script
// ---------------------------------------------------------------------------------------------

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

/** What the worker sends to the shelf: the trimmed summary. @param {Record<string, unknown>} [more] */
function shelfSummary(more = {}) {
  return { ...toShelfSummary(/** @type {any} */ (FULL_SUMMARY)), createdAt: Date.now(), ...more };
}

/** @param {{ info?: unknown, replies?: Record<string, (msg: any) => unknown> }} [options] */
function shelfPage({ info = shelfSummary(), replies = {} } = {}) {
  const t = setupCards({
    files: ['src/page/ui-kit.js', 'src/page/shelf.js'],
    config: shelfConfig(),
    replies: {
      [MSG.PAGE_SHELF_INFO]: () => ({ ok: true, summary: info }),
      [MSG.PAGE_SHELF_GET]: () => ({ ok: true, pngBase64: PNG_BASE64 }),
      ...replies,
    },
  });
  assert.ok(t.ns.shelf);
  return t;
}

/** @param {ReturnType<typeof shelfPage>} t */
async function openShelf(t) {
  t.ns.shelf.start();
  await flush();
  await flush();
  t.timers.advance(450); // Insert stays off for 400 ms after the card appears
  const host = /** @type {FakeElement} */ (t.hosts().at(-1));
  assert.ok(host, 'a shelf is on screen');
  const root = t.rootOf(host);
  return {
    root,
    status: () => textOf(findAll(root, (e) => e.className === 'status')[0]),
    button: (/** @type {string} */ label) =>
      findOne(
        root,
        (e) => e.tagName === 'BUTTON' && (textOf(e).trim() === label || e.attributes.get('aria-label') === label),
        `button "${label}"`,
      ),
    chips: () => findAll(root, (e) => e.className === 'chip'),
  };
}

/** @param {ReturnType<typeof shelfPage>} t @returns {unknown[]} The items asked for with page/shelf-get. */
function itemsAsked(t) {
  return t.sent.filter((m) => m.type === MSG.PAGE_SHELF_GET).map((m) => m.item);
}

/** An editor that records the paste events that reach it. @param {boolean} accepts */
function editor(accepts) {
  const el = new FakeElement('div');
  el.isContentEditable = true;
  /** @type {any[]} */
  const pastes = [];
  el.addEventListener('paste', (/** @type {any} */ event) => {
    pastes.push(event);
    if (accepts) event.preventDefault();
  });
  return { el, pastes };
}

describe('the shelf asks for image bytes only after a click', () => {
  it('opens with one message (the summary) and asks for no tile and no full image', async () => {
    const t = shelfPage();
    const shelf = await openShelf(t);
    assert.deepEqual(
      t.sent.map((m) => m.type),
      [MSG.PAGE_SHELF_INFO],
    );
    // Time passes (hover, the watchdog): still nothing more.
    t.timers.advance(5000);
    await flush();
    assert.deepEqual(itemsAsked(t), []);
    assert.equal(shelf.chips().length, 3);
    assert.equal(t.clipboard.writes.length, 0, 'nothing was written to the clipboard');
  });

  it('Insert reads every tile after the click, and only the tiles', async () => {
    const t = shelfPage();
    t.page.activeElement = editor(true).el;
    const shelf = await openShelf(t);
    shelf.button('Insert 3 screenshots').dispatch('click');
    await flush();
    await flush();
    assert.deepEqual(itemsAsked(t), [0, 1, 2]);
  });

  it('a chip reads one tile after the click, in the click, and no other', async () => {
    const t = shelfPage();
    const shelf = await openShelf(t);
    shelf.chips()[1]?.dispatch('click');
    assert.equal(t.clipboard.writes.length, 1, 'clipboard.write starts in the click');
    await flush();
    await flush();
    assert.deepEqual(itemsAsked(t), [1]);
  });

  it('Copy full image reads the full image after the click', async () => {
    const t = shelfPage();
    const shelf = await openShelf(t);
    shelf.button('Copy full image').dispatch('click');
    assert.equal(t.clipboard.writes.length, 1);
    await flush();
    await flush();
    assert.deepEqual(itemsAsked(t), ['full']);
  });

  it('does not show a title, even when a reply has one', async () => {
    const t = shelfPage({ info: { ...shelfSummary(), title: 'Q3 pipeline: Acme', save: { label: 'Confidential' } } });
    const shelf = await openShelf(t);
    const text = textOf(shelf.root);
    assert.ok(text.includes('3 AI screenshots from crm.acme.example'));
    assert.ok(!text.includes('Q3 pipeline'));
    assert.ok(!text.includes('Confidential'));
  });
});

describe('the shelf shows why a read was refused', () => {
  const refuse = () => ({ ok: false, error: { code: ERR.SESSION_NOT_FOUND, message: NEWER } });

  it('shows the message when the summary is refused', async () => {
    const t = shelfPage({ replies: { [MSG.PAGE_SHELF_INFO]: refuse } });
    const shelf = await openShelf(t);
    assert.equal(textOf(shelf.root).trim(), NEWER, 'the message alone: no hint about 60 minutes');
    assert.deepEqual(itemsAsked(t), []);
  });

  it('Insert: no paste, and the status is the message (not "did not accept")', async () => {
    const t = shelfPage({ replies: { [MSG.PAGE_SHELF_GET]: refuse } });
    const target = editor(true);
    t.page.activeElement = target.el;
    const shelf = await openShelf(t);
    shelf.button('Insert 3 screenshots').dispatch('click');
    await flush();
    await flush();
    assert.equal(target.pastes.length, 0);
    assert.equal(shelf.status(), NEWER);
    // The button works again: a second click asks again.
    shelf.button('Insert 3 screenshots').dispatch('click');
    await flush();
    await flush();
    assert.equal(shelf.status(), NEWER);
  });

  it('a chip and Copy full image show the message too', async () => {
    const t = shelfPage({ replies: { [MSG.PAGE_SHELF_GET]: refuse } });
    const shelf = await openShelf(t);
    shelf.chips()[0]?.dispatch('click');
    await flush();
    await flush();
    assert.equal(shelf.status(), NEWER);

    const t2 = shelfPage({ replies: { [MSG.PAGE_SHELF_GET]: refuse } });
    const shelf2 = await openShelf(t2);
    shelf2.button('Copy full image').dispatch('click');
    await flush();
    await flush();
    assert.equal(shelf2.status(), NEWER);
  });

  it('a refusal does not stay: a copy that the browser refuses says so in the usual words', async () => {
    const t = shelfPage();
    t.clipboard.reject = true;
    const shelf = await openShelf(t);
    shelf.chips()[0]?.dispatch('click');
    await flush();
    await flush();
    assert.equal(shelf.status(), 'Could not copy on this page.');
  });
});

describe('no paste into a frame', () => {
  /** @param {string} tag */
  function frameLike(tag) {
    const el = new FakeElement(tag);
    /** @type {any[]} */
    const pastes = [];
    el.addEventListener('paste', (/** @type {any} */ e) => pastes.push(e));
    return { el, pastes };
  }

  for (const tag of ['iframe', 'frame', 'object', 'embed']) {
    it(`when the focus is in <${tag}>: says so, does not paste, reads no tile`, async () => {
      const t = shelfPage();
      const frame = frameLike(tag);
      /** @type {any[]} */
      const onBody = [];
      t.body.addEventListener('paste', (/** @type {any} */ e) => onBody.push(e));
      t.page.activeElement = frame.el;
      const shelf = await openShelf(t);
      assert.equal(shelf.status(), FRAME);
      const insert = shelf.button('Insert 3 screenshots');
      assert.equal(insert.disabled, true);
      insert.dispatch('click'); // A click on a disabled button does not arrive in a browser. Be safe.
      await flush();
      await flush();
      assert.equal(shelf.status(), FRAME);
      assert.equal(frame.pastes.length, 0, 'not to the frame element');
      assert.equal(onBody.length, 0, 'and not to the top page');
      assert.deepEqual(itemsAsked(t), []);
    });
  }

  it('finds a frame inside an open shadow root', async () => {
    const t = shelfPage();
    const inner = frameLike('iframe');
    const host = new FakeElement('chat-widget');
    host.shadowRoot = /** @type {any} */ ({ activeElement: inner.el });
    t.page.activeElement = host;
    const shelf = await openShelf(t);
    assert.equal(shelf.status(), FRAME);
  });

  it('one image: the words point to Copy full image', async () => {
    const t = shelfPage({ info: shelfSummary({ tileCount: 1 }) });
    t.page.activeElement = frameLike('iframe').el;
    const shelf = await openShelf(t);
    assert.equal(shelf.status(), FRAME_ONE);
    assert.equal(shelf.button('Insert 1 screenshot').disabled, true);
  });

  it('the tiles can still be copied: a chip and Copy full image work', async () => {
    const t = shelfPage();
    t.page.activeElement = frameLike('iframe').el;
    const shelf = await openShelf(t);
    shelf.chips()[2]?.dispatch('click');
    shelf.button('Copy full image').dispatch('click');
    assert.equal(t.clipboard.writes.length, 2);
    await flush();
    await flush();
    assert.deepEqual(itemsAsked(t), [2, 'full']);
  });

  it('an editor, a body, and an element that is no frame still get the paste', async () => {
    const t = shelfPage();
    const target = editor(true);
    t.page.activeElement = target.el;
    const shelf = await openShelf(t);
    assert.equal(shelf.button('Insert 3 screenshots').disabled, false);
    shelf.button('Insert 3 screenshots').dispatch('click');
    await flush();
    await flush();
    assert.equal(target.pastes.length, 1);
    assert.equal(shelf.status(), 'Inserted 3 screenshots.');

    const t2 = shelfPage();
    /** @type {any[]} */
    const onBody = [];
    t2.body.addEventListener('paste', (/** @type {any} */ e) => onBody.push(e));
    const shelf2 = await openShelf(t2);
    shelf2.button('Insert 3 screenshots').dispatch('click');
    await flush();
    await flush();
    assert.equal(onBody.length, 1);
  });

  it('a shelf that opens on the focus of an earlier shelf for a frame keeps the frame rule', async () => {
    const t = shelfPage();
    const frame = frameLike('iframe');
    t.page.activeElement = frame.el;
    const first = await openShelf(t);
    assert.equal(first.status(), FRAME);
    // The user tabs into the shelf and presses Alt+Shift+V again: the target is still the frame.
    const firstHost = /** @type {FakeElement} */ (t.hosts().at(-1));
    t.page.activeElement = firstHost;
    const second = await openShelf(t);
    assert.equal(second.status(), FRAME);
  });

  describe('ui.isFrameOwner', () => {
    const t = shelfPage();
    const isFrameOwner = /** @type {(e: unknown) => boolean} */ (t.ns.ui.isFrameOwner);

    it('is true for iframe, frame, object and embed, in any case', () => {
      for (const tag of ['iframe', 'frame', 'object', 'embed', 'IFRAME', 'Embed']) {
        const el = new FakeElement('div');
        el.tagName = tag;
        assert.equal(isFrameOwner(el), true, tag);
      }
    });

    it('is false for other elements, null and a value that cannot be read', () => {
      for (const tag of ['div', 'textarea', 'input', 'body', 'html', 'video', 'canvas']) {
        assert.equal(isFrameOwner(new FakeElement(tag)), false, tag);
      }
      assert.equal(isFrameOwner(null), false);
      const broken = {
        get tagName() {
          throw new Error('blocked');
        },
      };
      assert.equal(isFrameOwner(broken), false);
    });
  });
});

describe('the toast says "Saved" when nothing was copied', () => {
  /** @param {Record<string, unknown>} [summary] @param {'pending' | 'copied' | 'failed' | 'skipped'} [copy] */
  function toastPage(summary = {}, copy = 'skipped') {
    const t = setupCards({ files: ['src/page/ui-kit.js', 'src/page/toast.js'] });
    const full = {
      ...FULL_SUMMARY,
      tileCount: 1,
      fitsOneImage: true,
      save: { location: 'downloads', label: 'Downloads/Spool', files: 1, needsPermission: false },
      ...summary,
    };
    const handle = t.ns.toast.show({ config: shelfConfig({ mode: 'capture', shelfToken: '' }), summary: full, copy });
    assert.ok(handle);
    const host = /** @type {FakeElement} */ (t.hosts().at(-1));
    return { t, handle, root: t.rootOf(host), host };
  }

  /** @param {FakeElement} root */
  const title = (root) => textOf(findAll(root, (e) => e.className === 'title')[0]).trim();

  it('a short capture: "Saved", the caption, and no paste hint', () => {
    const { root } = toastPage();
    assert.equal(title(root), 'Saved');
    assert.ok(textOf(root).includes('1,500 × 6,240 px · Saved to Downloads › Spool'));
    const hint = findAll(root, (e) => e.className === 'paste small')[0];
    assert.equal(hint?.style.display, 'none');
    assert.ok(!textOf(root).includes('Copied'));
    assert.ok(!textOf(root).includes('Copying'));
  });

  it('a long capture: "Saved" in place of "Full image copied", and the tiles stay', () => {
    const { root } = toastPage({ tileCount: 3, fitsOneImage: false });
    assert.equal(title(root), 'Saved');
    assert.ok(textOf(root).includes('3 AI screenshots ready · Saved to Downloads › Spool'));
    assert.ok(textOf(root).includes('press Alt+Shift+V to insert all 3 screenshots'));
    assert.equal(findAll(root, (e) => e.className === 'chip').length, 3);
    assert.ok(!textOf(root).includes('Full image copied'));
  });

  it('nothing saved and nothing copied: "Not saved"', () => {
    const { root } = toastPage({ save: { location: 'none', label: 'Not saved', files: 0, needsPermission: false } });
    assert.equal(title(root), 'Not saved');
  });

  it('is final at once: the countdown runs, and the toast closes after 6 s', () => {
    const { t, host } = toastPage();
    t.timers.advance(5900);
    assert.equal(host.removed, false);
    t.timers.advance(100);
    t.timers.advance(200); // the closing animation
    assert.equal(host.removed, true);
  });

  it('the other states keep their words', () => {
    assert.equal(title(toastPage({}, 'copied').root), 'Copied and saved');
    assert.equal(title(toastPage({}, 'pending').root), 'Copying…');
    assert.equal(title(toastPage({}, 'failed').root), 'Saved, not copied');
  });
});
