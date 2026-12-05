// @ts-check
/**
 * More tests for src/page/shelf.js, written from mutation testing: the namespace, the config at
 * its edges, the source line and the age, the thumbnail, the parts of the card and its one size,
 * the full-image button, and the order of events when the card closes. Same fake page as
 * shelf.test.js.
 */
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { describe, it } from 'node:test';
import { ERR, MSG, PROTOCOL_VERSION, TARGET } from '../../src/shared/protocol.js';
import { FakeElement, findAll, findOne, flush, setupCards, textOf } from '../helpers/fake-card-dom.js';
import { loadClassic } from '../helpers/load-classic.js';

const TOKEN = '22222222-2222-4222-8222-222222222222';
const SESSION = '11111111-1111-4111-8111-111111111111';
const PNG_BASE64 = 'iVBORw0KGgo=';
const MINUTE = 60_000;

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
    tileCount: 3,
    widthPx: 1500,
    heightPx: 6240,
    createdAt: Date.now(),
    sourceHost: '',
    saveLabel: '',
    thumbnailPngBase64: PNG_BASE64,
    thumbnailWidthPx: 320,
    thumbnailHeightPx: 480,
    ...more,
  };
}

/**
 * @param {{ info?: unknown, replies?: Record<string, (msg: any) => unknown>,
 *   config?: Record<string, unknown> }} [options]
 */
function setup({ info = summary(), replies = {}, config: cfg = config() } = {}) {
  return setupCards({
    files: ['src/page/ui-kit.js', 'src/page/shelf.js'],
    config: cfg,
    intersection: true,
    hostname: 'chat.example.com',
    replies: {
      [MSG.PAGE_SHELF_INFO]: () => ({ ok: true, summary: info }),
      [MSG.PAGE_SHELF_GET]: () => ({ ok: true, pngBase64: PNG_BASE64 }),
      ...replies,
    },
  });
}

/**
 * Opens the card; it becomes ready with a document that has no focus, so it asks for a click and
 * has copied nothing.
 * @param {ReturnType<typeof setup>} t
 */
async function open(t) {
  t.ns.shelf.start();
  await flush();
  await flush();
  t.page.focused = false;
  t.observers.at(-1)?.report({ isIntersecting: true, isVisible: true });
  t.timers.advance(400);
  await flush();
  t.page.focused = true;
  const host = /** @type {FakeElement} */ (t.hosts().at(-1));
  assert.ok(host, 'a card host is on screen');
  const root = t.rootOf(host);
  return {
    host,
    root,
    surface: findOne(root, (e) => e.className === 'card', 'card'),
    caption: () => textOf(findAll(root, (e) => e.className === 'caption')[0]),
    statusBox: () => findAll(root, (e) => e.className === 'status')[0],
    status: () => textOf(findAll(root, (e) => e.className === 'status')[0]),
    button: (/** @type {string} */ label) =>
      findOne(
        root,
        (e) => e.tagName === 'BUTTON' && (textOf(e).trim() === label || e.attributes.get('aria-label') === label),
        `button "${label}"`,
      ),
    chips: () => findAll(root, (e) => e.className === 'chip'),
    chip: (/** @type {number} */ n) => /** @type {FakeElement} */ (findAll(root, (e) => e.className === 'chip')[n - 1]),
    thumb: () => findOne(root, (e) => e.className === 'thumb', 'thumb'),
    canvas: () => findOne(root, (e) => e.tagName === 'CANVAS', 'canvas'),
  };
}

/** The path of the first icon in a node: tells which icon it is. @param {any} node */
function iconPath(node) {
  const [svg] = findAll(node, (e) => e.tagName === 'SVG');
  const path = svg ? findAll(svg, (e) => e.tagName === 'PATH')[0] : undefined;
  return path?.attributes.get('d');
}

describe('shelf.js: the namespace and the kit', () => {
  it('stops with a clear message when the kit did not load first', () => {
    assert.throws(() => loadClassic('src/page/shelf.js', { __spool: {} }), {
      message: 'Spool: ui-kit.js must load before shelf.js.',
    });
  });

  it('does not trust a namespace that is not a plain object, and makes its own', () => {
    const clobbered = Object.create({ [Symbol.toStringTag]: 'HTMLFormElement' });
    clobbered.ui = {};
    assert.throws(() => loadClassic('src/page/shelf.js', { __spool: clobbered }), {
      message: 'Spool: ui-kit.js must load before shelf.js.',
    });
  });

  it('makes the namespace an own, hidden, replaceable property when there is none', () => {
    const context = vm.createContext({});
    assert.throws(() => loadClassic('src/page/shelf.js', context));
    const descriptor = Object.getOwnPropertyDescriptor(context, '__spool');
    assert.ok(descriptor, 'an own property of the global');
    assert.equal(descriptor.enumerable, false);
    assert.equal(descriptor.writable, true);
    assert.equal(descriptor.configurable, true);
  });

  it('start() never throws into the page, whatever the page broke', () => {
    const t = setup();
    t.context.CSSStyleSheet = function Broken() {
      throw new Error('no sheets here');
    };
    assert.doesNotThrow(() => t.ns.shelf.start());
  });
});

describe('shelf.js: the config at its edges', () => {
  it('a token of 64 characters opens the card, one of 65 or none does not', async () => {
    const ok = setup({ config: config({ shelfToken: 'x'.repeat(64) }) });
    ok.ns.shelf.start();
    await flush();
    assert.equal(ok.hosts().length, 1);
    assert.equal(ok.sent[0]?.token, 'x'.repeat(64));

    for (const shelfToken of ['x'.repeat(65), '', 7, undefined]) {
      const t = setup({ config: config({ shelfToken }) });
      t.ns.shelf.start();
      await flush();
      assert.deepEqual(t.hosts(), [], JSON.stringify(shelfToken));
      assert.deepEqual(t.sent, []);
    }
  });

  it('a config without a message table, an error table or a target does nothing', async () => {
    for (const missing of ['msg', 'err', 'target']) {
      const t = setup({ config: config({ [missing]: undefined }) });
      assert.doesNotThrow(() => t.ns.shelf.start());
      await flush();
      assert.deepEqual(t.hosts(), [], missing);
    }
    const bad = setup({ config: config({ target: { SW: 5 } }) });
    bad.ns.shelf.start();
    await flush();
    assert.deepEqual(bad.hosts(), []);
  });

  it('a screenshot count with a fraction is cut, and one below 1 is the empty state', async () => {
    const fraction = await open(setup({ info: summary({ tileCount: 2.9 }) }));
    assert.equal(fraction.caption(), '2 AI screenshots from a local file · just now');
    assert.equal(fraction.chips().length, 2);
    for (const tileCount of [0.9, -1, Number.NaN, '3', undefined]) {
      const t = setup({ info: summary({ tileCount }) });
      const card = await open(t);
      assert.equal(textOf(card.surface).includes('Nothing to paste yet'), true, String(tileCount));
    }
  });

  it('a reply that is not a summary at all is the empty state', async () => {
    for (const info of ['a string', 7, [], true]) {
      const card = await open(setup({ info }));
      assert.equal(textOf(card.surface).includes('Nothing to paste yet'), true, JSON.stringify(info));
    }
  });
});

describe('shelf.js: the source and the age in the first line', () => {
  /** @param {number} ageMs */
  async function captionFor(ageMs) {
    const t = setup({ info: summary({ createdAt: Date.now() - ageMs }) });
    return (await open(t)).caption();
  }

  it('says "just now", minutes or hours, counted down to whole minutes', async () => {
    const lead = '3 AI screenshots from a local file';
    assert.equal(await captionFor(0), `${lead} · just now`);
    assert.equal(await captionFor(59 * 1000), `${lead} · just now`);
    assert.equal(await captionFor(MINUTE + 500), `${lead} · 1 min ago`);
    assert.equal(await captionFor(59 * MINUTE + 500), `${lead} · 59 min ago`);
    assert.equal(await captionFor(60 * MINUTE + 500), `${lead} · 1 h ago`);
    assert.equal(await captionFor(125 * MINUTE), `${lead} · 2 h ago`);
    assert.equal(await captionFor(-5 * MINUTE), `${lead} · just now`, 'a clock that is ahead');
  });

  it('leaves the age out when the time is not known, and never the source', async () => {
    for (const createdAt of [undefined, 'yesterday', Number.NaN, Number.POSITIVE_INFINITY]) {
      const t = setup({ info: summary({ createdAt }) });
      assert.equal((await open(t)).caption(), '3 AI screenshots from a local file', String(createdAt));
    }
  });

  it('names the host of the captured page, and says "a local file" without one', async () => {
    const named = await open(setup({ info: summary({ sourceHost: 'github.com' }) }));
    assert.equal(named.caption(), '3 AI screenshots from github.com · just now');
    const bad = await open(setup({ info: summary({ sourceHost: 7 }) }));
    assert.equal(bad.caption(), '3 AI screenshots from a local file · just now');
  });

  it('names the capture by its count, with the thousands separated and the singular for one', async () => {
    const many = await open(setup({ info: summary({ tileCount: 1200 }) }));
    assert.ok(many.caption().startsWith('1,200 AI screenshots from'));
    const one = await open(setup({ info: summary({ tileCount: 1 }) }));
    assert.ok(one.caption().startsWith('1 AI screenshot from'));
  });
});

describe('shelf.js: exact edges of the age text', () => {
  const NOW = 1_700_000_000_000;

  /** @param {number} ageMs */
  async function captionAt(ageMs) {
    const t = setup({ info: summary({ createdAt: NOW - ageMs }) });
    t.context.Date = { now: () => NOW };
    return (await open(t)).caption();
  }

  it('turns to minutes at 60 s and to hours at 60 min, counting the minute as 60,000 ms', async () => {
    const lead = '3 AI screenshots from a local file';
    assert.equal(await captionAt(59_999), `${lead} · just now`);
    assert.equal(await captionAt(60_000), `${lead} · 1 min ago`);
    assert.equal(await captionAt(119_999), `${lead} · 1 min ago`);
    assert.equal(await captionAt(3_599_999), `${lead} · 59 min ago`);
    assert.equal(await captionAt(3_600_000), `${lead} · 1 h ago`);
    assert.equal(await captionAt(7_199_999), `${lead} · 1 h ago`);
    assert.equal(await captionAt(7_200_000), `${lead} · 2 h ago`);
  });
});

describe('shelf.js: the thumbnail', () => {
  it('sizes the box by the ratio of the thumbnail, between 28 px and 56 px (the header has one height)', async () => {
    /** @type {[number, number, string][]} */
    const cases = [
      [320, 480, '56px'], // 84: cut to 56
      [320, 250, '44px'], // 43.75: rounded
      [320, 229, '40px'],
      [320, 100, '28px'], // 17.5: raised to 28
      [0, 0, '56px'], // not known: a square
      [320, 0, '56px'],
      [0, 480, '56px'],
    ];
    for (const [w, h, height] of cases) {
      const card = await open(setup({ info: summary({ thumbnailWidthPx: w, thumbnailHeightPx: h }) }));
      assert.equal(card.thumb().style['width'], '56px');
      assert.equal(card.thumb().style['height'], height, `${w} x ${h}`);
      assert.equal(card.thumb().attributes.get('aria-hidden'), 'true');
    }
  });

  it('draws the canvas at the device pixel ratio, rounded, between 1 and 3', async () => {
    /** @type {[number, number][]} */
    const cases = [
      [1.2, 67],
      [1.75, 98],
      [5, 168],
      [0.5, 56],
      [Number.NaN, 56],
    ];
    for (const [dpr, side] of cases) {
      const t = setup();
      t.context.devicePixelRatio = dpr;
      const card = await open(t);
      assert.equal(card.canvas().width, side, `dpr ${dpr}`);
      assert.equal(card.canvas().height, side, `dpr ${dpr}`);
    }
  });

  it('draws the thumbnail from the bytes of the summary, on a canvas', async () => {
    const t = setup();
    const card = await open(t);
    await flush();
    assert.equal(card.canvas().drawn.length, 1);
    assert.ok(!t.createdTags.includes('img'));
  });
});

describe('shelf.js: the parts of the card', () => {
  it('every button is a plain button, in the order of the card', async () => {
    const card = await open(setup());
    const buttons = findAll(card.root, (e) => e.tagName === 'BUTTON');
    for (const button of buttons) assert.equal(button.type, 'button', textOf(button));
    assert.deepEqual(
      buttons.map((b) => b.attributes.get('aria-label') ?? textOf(b).trim()),
      [
        'Close (Esc)',
        'Copy screenshot 1',
        'Copy screenshot 2',
        'Copy screenshot 3',
        'Copy full image',
        'Open',
        'Desktop app',
        'Load the next one after each paste',
      ],
    );
    const close = card.button('Close (Esc)');
    assert.equal(close.title, 'Close (Esc)');
    assert.equal(iconPath(close), 'M4 4L12 12M12 4L4 12');
    assert.equal(card.button('Open').title, 'See it, copy or save it on the capture page');
  });

  it('the order of the card: the header, the numbers, the status, the buttons, the switch', async () => {
    const card = await open(setup());
    assert.deepEqual(
      card.surface.children.map((c) => c.className),
      ['main', 'tray', 'says', 'row', 'switch'],
    );
    const one = await open(setup({ info: summary({ tileCount: 1 }) }));
    assert.deepEqual(
      one.surface.children.map((c) => c.className),
      ['main', 'tray', 'says', 'row'],
    );
  });

  it('the status line is a polite live region, and the numbers are a labelled group', async () => {
    const card = await open(setup());
    assert.equal(card.statusBox()?.attributes.get('role'), 'status');
    assert.equal(card.statusBox()?.attributes.get('aria-live'), 'polite');
    const group = findOne(card.root, (e) => e.className === 'chips', 'group');
    assert.equal(group.attributes.get('role'), 'group');
    assert.equal(group.attributes.get('aria-label'), 'AI screenshots');
    assert.equal('open' in card.root.dataset, true);
  });

  it('the switch is a button with the role "switch" and a decorative track', async () => {
    const card = await open(setup());
    const toggle = findOne(card.root, (e) => e.className === 'switch', 'switch');
    assert.equal(toggle.attributes.get('role'), 'switch');
    assert.equal(toggle.attributes.get('aria-checked'), 'true');
    const track = findOne(toggle, (e) => e.className === 'track', 'track');
    assert.equal(track.attributes.get('aria-hidden'), 'true');
  });

  it('the status line marks success and failure with an icon of 14 px, and plain news with none', async () => {
    const t = setup();
    const card = await open(t);
    const icon = () => findAll(/** @type {FakeElement} */ (card.statusBox()), (e) => e.tagName === 'SVG')[0];
    assert.equal(card.status(), 'Click 1 to start.');
    assert.equal(icon(), undefined);
    card.chip(1).dispatch('click');
    await flush();
    assert.equal(icon()?.attributes.get('width'), '14');
    assert.equal(iconPath(card.statusBox()), 'M3 8.5L6.5 12L13 4.5');
    t.clipboard.reject = true;
    card.chip(2).dispatch('click');
    await flush();
    assert.equal(iconPath(card.statusBox()), 'M8 2.5L14 13H2Z');
  });

  it('the empty state is a status with the glyph, the message and the close button', async () => {
    const card = await open(setup({ info: null }));
    const row = findOne(card.root, (e) => e.className === 'empty', 'empty row');
    assert.equal(row.attributes.get('role'), 'status');
    const tile = findOne(card.root, (e) => e.className === 'tile', 'tile');
    assert.equal(tile.attributes.get('aria-hidden'), 'true');
    assert.equal(findAll(tile, (e) => e.tagName === 'SVG').length, 1, 'the glyph');
    const lines = findAll(row, (e) => e.tagName === 'P').map((p) => textOf(p));
    assert.deepEqual(lines, [
      'Nothing to paste yet. Press Alt+Shift+S to spool a page.',
      'Captures stay ready for 60 minutes.',
    ]);
    assert.equal(card.button('Close (Esc)').type, 'button');
  });

  it('the loading card says so until the service worker answers', async () => {
    const t = setup();
    t.ns.shelf.start();
    const host = /** @type {FakeElement} */ (t.hosts().at(-1));
    const root = t.rootOf(host);
    assert.equal(textOf(root), 'Loading…');
    assert.equal('open' in root.dataset, true);
    await flush();
    await flush();
    assert.equal(textOf(root).includes('Loading'), false);
    const none = await open(setup({ info: null }));
    assert.equal(textOf(none.root).includes('Loading'), false, 'the empty state takes it away too');
  });
});

describe('shelf.js: the card has one size in every state', () => {
  /** The stylesheet of a card. @param {FakeElement} host */
  const sheetOf = (host) => String(host.shadow.adoptedStyleSheets[0].text);

  it('the height of the card is fixed by its stylesheet, and many numbers scroll inside it', async () => {
    const card = await open(setup());
    const css = sheetOf(card.host);
    assert.match(css, /\.card \{ height: 360px; max-height: calc\(100% - 32px\);/);
    assert.match(css, /\.tray \{\s*flex: 1 1 0;[^}]*overflow-y: auto;/);
    assert.match(css, /\.says \{\s*flex: none; height: 48px;/);
  });

  it('loading, nothing to paste, a refusal, 1 screenshot and 60 screenshots use the same card and the same rules', async () => {
    /** @type {{ css: string, className: string, style: string }[]} */
    const seen = [];
    /** @param {ReturnType<typeof setup>} t */
    const look = (t) => {
      const host = /** @type {FakeElement} */ (t.hosts().at(-1));
      const surface = findOne(t.rootOf(host), (e) => e.className.startsWith('card'), 'card');
      seen.push({ css: sheetOf(host), className: surface.className, style: JSON.stringify(surface.style) });
    };
    const loading = setup();
    loading.ns.shelf.start();
    look(loading);
    for (const info of [null, summary({ tileCount: 1 }), summary({ tileCount: 60 })]) {
      const t = setup({ info });
      await open(t);
      look(t);
    }
    const refused = setup({
      replies: { [MSG.PAGE_SHELF_INFO]: () => ({ ok: false, error: { code: ERR.CAPTURE_EXPIRED, message: 'x' } }) },
    });
    await open(refused);
    look(refused);
    const gone = setup({
      replies: { [MSG.PAGE_SHELF_GET]: () => ({ ok: false, error: { code: ERR.CAPTURE_EXPIRED, message: 'x' } }) },
    });
    const card = await open(gone);
    card.chip(1).dispatch('click');
    await flush();
    look(gone);
    for (const state of seen) {
      assert.deepEqual(state, seen[0], 'no state gives the card a class, a style or a rule of its own');
    }
    assert.equal(seen[0]?.className, 'card');
    assert.equal(seen[0]?.style, '{}', 'no inline size');
  });

  it('the source and destination lines are cut to a length that keeps the header from growing without end', async () => {
    const long = `${'a'.repeat(200)}.example`;
    const t = setupCards({
      files: ['src/page/ui-kit.js', 'src/page/shelf.js'],
      config: config(),
      hostname: long,
      replies: {
        [MSG.PAGE_SHELF_INFO]: () => ({ ok: true, summary: summary({ sourceHost: long }) }),
      },
    });
    t.ns.shelf.start();
    await flush();
    await flush();
    const root = t.rootOf(/** @type {FakeElement} */ (t.hosts().at(-1)));
    for (const line of findAll(root, (e) => e.className === 'caption')) {
      assert.ok(textOf(line).length <= 'N AI screenshots from '.length + 48 + ' · 59 min ago'.length, textOf(line));
    }
  });
});

describe('shelf.js: the full-image button shows every state', () => {
  it('says "Copying…", then "Full image copied"; and goes back when it failed', async () => {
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
    const full = card.button('Copy full image');
    full.dispatch('click');
    assert.equal(textOf(full), 'Copying…');
    full.dispatch('click'); // a second press while it runs starts nothing
    assert.equal(t.sent.filter((m) => m.type === MSG.PAGE_SHELF_GET).length, 1);
    answer({ ok: true, pngBase64: PNG_BASE64 });
    await flush();
    assert.equal(textOf(full), 'Full image copied');
    assert.equal(card.status(), 'The full image is on the clipboard. Press Ctrl+V.');

    full.dispatch('click');
    answer({ ok: false, error: { code: ERR.SESSION_TOO_LARGE, message: 'This image is too large to copy. Use the AI screenshots.' } });
    await flush();
    assert.equal(textOf(full), 'Copy full image');
    assert.equal(card.status(), 'This image is too large to copy. Use the AI screenshots.');
    assert.equal(full.disabled, false);
  });

  it('a copy in the document takes "Full image copied" away: the clipboard is the user\'s again', async () => {
    const t = setup();
    const card = await open(t);
    const full = card.button('Copy full image');
    full.dispatch('click');
    await flush();
    assert.equal(textOf(full), 'Full image copied');
    t.win.dispatch('copy');
    assert.equal(textOf(full), 'Copy full image');
  });
});

describe('shelf.js: closing', () => {
  it('the close button and dismiss() close with the animation', async () => {
    const t = setup();
    const card = await open(t);
    card.button('Close (Esc)').dispatch('click');
    assert.equal('closing' in card.root.dataset, true);
    assert.equal(card.host.removed, false);
    t.timers.advance(166);
    assert.equal(card.host.removed, false);
    t.timers.advance(1);
    assert.equal(card.host.removed, true);

    const other = await open(t);
    t.ns.shelf.dismiss();
    assert.equal('closing' in other.root.dataset, true);
    t.timers.advance(167);
    assert.equal(other.host.removed, true);
  });

  it('Esc is left alone while the user composes text, and with Meta, Alt or Ctrl, also over the card', async () => {
    const t = setup();
    const card = await open(t);
    card.surface.dispatch('pointerenter');
    for (const more of [{ isComposing: true }, { metaKey: true }, { altKey: true }, { ctrlKey: true }]) {
      const event = t.win.dispatch('keydown', { key: 'Escape', ...more });
      assert.equal(event.defaultPrevented, false, JSON.stringify(more));
    }
    assert.equal('closing' in card.root.dataset, false);
  });

  it('a new card closes the old one for good: no key listener of it, no animation', async () => {
    const t = setup();
    const first = await open(t);
    const second = await open(t);
    assert.equal(first.host.removed, true);
    assert.equal('closing' in first.root.dataset, false);
    assert.equal(second.host.removed, false);
    assert.equal(t.win.listenerCount('keydown'), 1);
  });

  it('a card that the extension left behind goes at once, without an animation', async () => {
    const t = setup();
    const card = await open(t);
    t.extension.id = undefined;
    t.timers.advance(1000);
    assert.equal(card.host.removed, true);
    assert.equal('closing' in card.root.dataset, false);
    assert.equal(t.timers.pending, 0);
  });

  it('a close while the next screenshot waits to be written leaves no timer and writes nothing', async () => {
    const t = setup();
    const card = await open(t);
    card.chip(1).dispatch('click');
    await flush();
    t.win.dispatch('paste', { clipboardData: { types: ['Files'] } });
    card.button('Close (Esc)').dispatch('click');
    t.timers.advance(167);
    assert.equal(t.timers.pending, 0);
    t.timers.advance(1000);
    await flush();
    assert.equal(t.clipboard.writes.length, 1);
  });

  it('a copy that finishes after the card closed changes nothing', async () => {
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
    card.button('Close (Esc)').dispatch('click');
    t.timers.advance(167);
    answer({ ok: true, pngBase64: PNG_BASE64 });
    await flush();
    assert.equal(t.clipboard.landed.length, 0, 'its write did not land');
    assert.equal(t.consoleErrors.length, 0);
    assert.equal(t.timers.pending, 0);
  });
});
