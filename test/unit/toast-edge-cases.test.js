// @ts-check
/**
 * More tests for src/page/toast.js, written from mutation testing:
 * the namespace, the numbers that come from the service worker, the size of the thumbnail, the
 * countdown arithmetic of a short toast, the state of every part of the card, and the order of
 * events when the toast closes. Same fake page as toast.test.js.
 */
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { describe, it } from 'node:test';
import { ERR, MSG, PROTOCOL_VERSION, TARGET } from '../../src/shared/protocol.js';
import {
  FakeElement,
  findAll,
  findOne,
  flush,
  setupCards,
  textOf,
} from '../helpers/fake-card-dom.js';
import { loadClassic } from '../helpers/load-classic.js';

const SESSION = '11111111-1111-4111-8111-111111111111';
const PNG_BASE64 = 'iVBORw0KGgo=';
const CONFIG = Object.freeze({
  protocolVersion: PROTOCOL_VERSION,
  sessionId: SESSION,
  msg: MSG,
  err: ERR,
  target: TARGET,
});
const NOT_SAVED = { location: 'none', label: 'Not saved', files: 0, needsPermission: false };

/** @param {Record<string, unknown>} [more] */
function summary(more = {}) {
  return {
    sessionId: SESSION,
    title: 'Draft 3 review',
    createdAt: 1_700_000_000_000,
    widthPx: 1500,
    heightPx: 2210,
    tileCount: 1,
    tileTier: 'standard',
    fitsOneImage: true,
    fullBytes: 1000,
    thumbnailPngBase64: PNG_BASE64,
    thumbnailWidthPx: 320,
    thumbnailHeightPx: 480,
    save: NOT_SAVED,
    warnings: [],
    ...more,
  };
}

/** @param {Record<string, unknown>} [more] */
const longSummary = (more = {}) =>
  summary({ heightPx: 9000, tileCount: 5, fitsOneImage: false, ...more });

/** @param {Parameters<typeof setupCards>[0]['replies']} [replies] */
function setup(replies = {}) {
  const t = setupCards({
    files: ['src/page/ui-kit.js', 'src/page/toast.js'],
    replies: { [MSG.PAGE_GET_TILE]: () => ({ ok: true, pngBase64: PNG_BASE64 }), ...replies },
  });
  assert.ok(t.ns.toast, 'toast.js must register __spool.toast');
  return t;
}

/**
 * @param {ReturnType<typeof setup>} t
 * @param {Record<string, unknown>} info
 * @param {'pending' | 'copied' | 'failed' | 'skipped'} [copy]
 * @param {Record<string, unknown>} [config]
 */
function show(t, info, copy = 'copied', config = CONFIG) {
  const handle = t.ns.toast.show({ config, summary: info, copy });
  const host = t.hosts().at(-1);
  assert.ok(host, 'a toast host is on screen');
  const root = t.rootOf(host);
  const byClass = (/** @type {string} */ name) => findAll(root, (e) => e.className === name);
  return {
    handle,
    host,
    root,
    card: findOne(root, (e) => e.className === 'card', 'card'),
    byClass,
    titleBox: () => findOne(root, (e) => e.className === 'title', 'title'),
    title: () => textOf(findOne(root, (e) => e.className === 'title', 'title')),
    caption: () => byClass('caption')[0],
    note: () => /** @type {FakeElement} */ (byClass('caption')[1]),
    iconSlot: () => findOne(root, (e) => e.className === 'icon-slot', 'icon slot'),
    button: (/** @type {string} */ label) =>
      findOne(
        root,
        (e) =>
          e.tagName === 'BUTTON' &&
          (textOf(e).trim() === label || e.attributes.get('aria-label') === label),
        `button "${label}"`,
      ),
    chips: () => byClass('chip'),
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

const ICON = Object.freeze({
  spinner: 'M8 2.5A5.5 5.5 0 1 1 2.5 8',
  check: 'M3 8.5L6.5 12L13 4.5',
  warn: 'M8 2.5L14 13H2Z',
});

describe('toast.js: the namespace and the kit', () => {
  it('stops with a clear message when the kit did not load first', () => {
    assert.throws(() => loadClassic('src/page/toast.js', { __spool: {} }), {
      message: 'Spool: ui-kit.js must load before toast.js.',
    });
  });

  it('does not trust a namespace that is not a plain object, and makes its own', () => {
    const clobbered = Object.create({ [Symbol.toStringTag]: 'HTMLFormElement' });
    clobbered.ui = {}; // a kit that markup put there: the toast must not take it
    assert.throws(() => loadClassic('src/page/toast.js', { __spool: clobbered }), {
      message: 'Spool: ui-kit.js must load before toast.js.',
    });
  });

  it('makes the namespace an own, hidden, replaceable property when there is none', () => {
    const context = vm.createContext({});
    assert.throws(() => loadClassic('src/page/toast.js', context));
    const descriptor = Object.getOwnPropertyDescriptor(context, '__spool');
    assert.ok(descriptor, 'an own property of the global');
    assert.equal(descriptor.enumerable, false);
    assert.equal(descriptor.writable, true);
    assert.equal(descriptor.configurable, true);
  });
});

describe('toast.js: numbers and text from the service worker', () => {
  it('a size that is not a whole, finite, positive number is 0', () => {
    const t = setup();
    const toast = show(t, summary({ widthPx: Number.POSITIVE_INFINITY, heightPx: -5 }));
    assert.equal(textOf(toast.caption()), '0 × 0 px');
    const text = show(t, summary({ widthPx: '1500', heightPx: Number.NaN }));
    assert.equal(textOf(text.caption()), '0 × 0 px');
    const fraction = show(t, summary({ widthPx: 1500.9, heightPx: 2210.2 }));
    assert.equal(textOf(fraction.caption()), '1,500 × 2,210 px');
  });

  it('a count with a fraction is cut to a whole number, and a bad count is one screenshot', () => {
    const t = setup();
    const fraction = show(t, longSummary({ tileCount: 2.9 }));
    assert.equal(fraction.chips().length, 2);
    assert.equal(fraction.title(), 'Screenshot 1 of 2 is on your clipboard');
    assert.equal(textOf(fraction.caption()), '2 AI screenshots · 1,500 × 9,000 px');
    const negative = show(t, summary({ tileCount: -1, fitsOneImage: false }));
    assert.equal(negative.chips().length, 0, 'one screenshot is a short toast');
    const infinite = show(t, summary({ tileCount: Number.POSITIVE_INFINITY, fitsOneImage: false }));
    assert.equal(infinite.chips().length, 0);
    const two = show(t, summary({ tileCount: 2, fitsOneImage: true }));
    assert.equal(two.chips().length, 2, 'two screenshots are a long toast, whatever `fitsOneImage` says');
  });

  it('a large count has its thousands separated', () => {
    const t = setup();
    const toast = show(t, longSummary({ tileCount: 1200, widthPx: 1152, heightPx: 60_000 }), 'skipped');
    assert.equal(textOf(toast.caption()), '1,200 AI screenshots · 1,152 × 60,000 px');
    assert.equal(toast.title(), '1,200 screenshots ready');
  });

  it('shows the Paste key of the platform: ⌘ on a Mac or an iPad, Ctrl elsewhere', () => {
    for (const [platform, key] of [
      ['MacIntel', '⌘'],
      ['MACINTEL', '⌘'],
      ['iPhone', '⌘'],
      ['iPad', '⌘'],
      ['Win32', 'Ctrl'],
      ['Linux x86_64', 'Ctrl'],
    ]) {
      const t = setup();
      t.context.navigator.platform = platform;
      const paste = findOne(show(t, summary()).root, (e) => e.className === 'paste small');
      assert.equal(textOf(paste), `Paste${key}V`, String(platform));
    }
    const t = setup();
    Object.defineProperty(t.context.navigator, 'platform', {
      get() {
        throw new Error('blocked');
      },
    });
    const paste = findOne(show(t, summary()).root, (e) => e.className === 'paste small');
    assert.equal(textOf(paste), 'PasteCtrlV');
  });

  it('a capture with no save field is not saved, and has no warning', () => {
    const t = setup();
    const toast = show(t, /** @type {any} */ ({ ...summary(), save: undefined }));
    assert.equal(textOf(toast.caption()), '1,500 × 2,210 px');
    assert.equal(toast.title(), 'Copied');
    assert.equal(findOne(toast.root, (e) => e.className === 'problem').style['display'], 'none');
  });

  it('a config without settings counts as auto-save off and paste-to-advance on', async () => {
    const t = setup();
    const toast = show(t, longSummary());
    assert.equal(textOf(toast.caption()), '5 AI screenshots · 1,500 × 9,000 px');
    await flush();
    t.win.dispatch('paste', { clipboardData: { types: ['Files'] } });
    t.timers.advance(250);
    await flush();
    assert.equal(toast.title(), 'Screenshot 2 of 5 is on your clipboard');
  });

  it('only `autoSave: true` counts as on', () => {
    const t = setup();
    for (const value of ['true', 1, {}, null]) {
      const toast = show(t, summary(), 'copied', { ...CONFIG, settings: { autoSave: value } });
      assert.equal(textOf(toast.caption()), '1,500 × 2,210 px', String(value));
    }
  });
});

describe('toast.js: the title, the icon and the levels', () => {
  it('marks an error title, and uses the icon of each state', () => {
    const t = setup();
    const cases = /** @type {const} */ ([
      ['pending', 'info', ICON.spinner],
      ['copied', 'info', ICON.check],
      ['failed', 'error', ICON.warn],
      ['skipped', 'info', ICON.check],
    ]);
    for (const [copy, level, path] of cases) {
      const toast = show(t, summary(), copy);
      assert.equal(toast.titleBox().dataset['level'], level, copy);
      assert.equal(iconPath(toast.iconSlot()), path, copy);
    }
  });

  it('a long toast: a spinner while a screenshot is loading, a warning when the capture is gone', async () => {
    /** @type {(value: unknown) => void} */
    let answer = () => {};
    const t = setup({
      [MSG.PAGE_GET_TILE]: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    });
    const toast = show(t, longSummary(), 'skipped');
    assert.equal(iconPath(toast.iconSlot()), ICON.check);
    /** @type {FakeElement} */ (toast.chips()[1]).dispatch('click');
    assert.equal(iconPath(toast.iconSlot()), ICON.spinner);
    answer({ ok: false, error: { code: ERR.CAPTURE_EXPIRED, message: 'x' } });
    await flush();
    assert.equal(iconPath(toast.iconSlot()), ICON.warn);
    assert.equal(toast.titleBox().dataset['level'], 'error');
  });

  it('the note is an error for a failed copy and a warning for a capture warning', () => {
    const t = setup();
    const failed = show(t, summary(), 'failed');
    assert.equal(failed.note().dataset['level'], 'error');
    assert.equal(failed.note().style['display'], 'block');
    const warned = show(t, summary({ warnings: ['Spool could not verify the last seam.'] }));
    assert.equal(warned.note().dataset['level'], 'warn');
    assert.equal(textOf(warned.note()), 'Spool could not verify the last seam.');
    assert.equal(warned.note().style['display'], 'block');
    const quiet = show(t, summary());
    assert.equal(quiet.note().style['display'], 'none');
  });

  it('the failure of the first copy comes before the warning of the capture', () => {
    const t = setup();
    const toast = show(t, summary({ warnings: ['A warning.'] }), 'pending');
    toast.handle?.setCopy('failed', 'No focus.');
    assert.equal(textOf(toast.note()), 'No focus. A warning.');
  });

  it('a second setCopy to the same state keeps the card as it is', () => {
    const t = setup();
    const toast = show(t, summary(), 'pending');
    toast.handle?.setCopy('failed', 'Too large.');
    const icon = toast.iconSlot().children[0];
    toast.handle?.setCopy('failed', 'Too large.');
    assert.equal(toast.iconSlot().children[0], icon, 'not drawn again');
    assert.equal(textOf(toast.note()), 'Too large.');
    toast.handle?.setCopy('failed', 'Another reason.');
    assert.equal(textOf(toast.note()), 'Another reason.', 'a new reason is drawn');
  });

  it('a closed toast does not change when it is told how the copy ended', () => {
    const t = setup();
    const toast = show(t, summary(), 'pending');
    toast.handle?.close();
    t.timers.advance(167);
    toast.handle?.setCopy('failed', 'Too late.');
    assert.equal(toast.title(), 'Copying…');
  });

  it('once the user uses the tray, the failure of the first copy is not the news any more', async () => {
    const t = setup();
    const toast = show(t, longSummary(), 'failed');
    assert.equal(toast.title(), 'Not copied');
    /** @type {FakeElement} */ (toast.chips()[2]).dispatch('click');
    await flush();
    assert.equal(toast.title(), 'Screenshot 3 of 5 is on your clipboard');
    assert.equal(toast.titleBox().dataset['level'], 'info');
    assert.equal(toast.note().style['display'], 'none');
  });

  it('when every screenshot is done, the title says so', async () => {
    const t = setup();
    const toast = show(t, longSummary({ tileCount: 2 }));
    await flush();
    t.win.dispatch('paste', { clipboardData: { types: ['Files'] } });
    t.timers.advance(250);
    await flush();
    t.win.dispatch('paste', { clipboardData: { types: ['Files'] } });
    // One wording with the card: "pasted" where the toast saw every paste.
    assert.equal(toast.title(), 'All 2 screenshots pasted.');
    assert.equal(textOf(toast.note()), '', 'the title says it: the note does not repeat it');
  });

  it('when every screenshot is done but a paste was not seen, the title says "copied"', async () => {
    const t = setup();
    const toast = show(t, longSummary({ tileCount: 2 }));
    await flush();
    // Screenshot 1 (the copy of finish) was pasted in another tab; the user clicks 2 and pastes here.
    toast.chips()[1]?.dispatch('click');
    await flush();
    t.win.dispatch('paste', { clipboardData: { types: ['Files'] } });
    assert.equal(toast.title(), 'All 2 screenshots copied.');
  });
});

describe('toast.js: the thumbnail', () => {
  it('sizes the box by the ratio of the thumbnail, between 28 px and the maximum', () => {
    const t = setup();
    /** @type {[number, number, string][]} */
    const cases = [
      [320, 480, '82px'], // 56 x 1.5 = 84: cut to 82
      [320, 250, '44px'], // 43.75: rounded
      [320, 229, '40px'], // 40.07
      [320, 100, '28px'], // 17.5: raised to 28
    ];
    for (const [w, h, height] of cases) {
      const toast = show(t, summary({ thumbnailWidthPx: w, thumbnailHeightPx: h }));
      assert.equal(toast.thumb().style['width'], '56px');
      assert.equal(toast.thumb().style['height'], height, `${w} x ${h}`);
      assert.equal(toast.thumb().attributes.get('aria-hidden'), 'true');
    }
  });

  it('uses the ratio 1.5 when the size of the thumbnail is not known', () => {
    const t = setup();
    for (const fields of [
      { thumbnailWidthPx: 0, thumbnailHeightPx: 0 },
      { thumbnailWidthPx: 320, thumbnailHeightPx: 0 },
      { thumbnailWidthPx: 0, thumbnailHeightPx: 480 },
    ]) {
      const toast = show(t, summary(fields));
      assert.equal(toast.thumb().style['height'], '82px', JSON.stringify(fields));
    }
    const stack = show(t, longSummary({ thumbnailWidthPx: 0, thumbnailHeightPx: 480 }));
    assert.equal(stack.thumb().style['width'], '30px');
    assert.equal(stack.thumb().style['height'], '45px', '30 x 1.5');
    const tall = show(t, longSummary({ thumbnailWidthPx: 100, thumbnailHeightPx: 400 }));
    assert.equal(tall.thumb().style['height'], '60px', 'cut to the maximum of a stack');
  });

  it('draws the canvas at the device pixel ratio, rounded, between 1 and 3', () => {
    /** @type {[number, number, number][]} */
    const cases = [
      [1.2, 67, 98], // 56 x 1.2 = 67.2; 82 x 1.2 = 98.4
      [1.75, 98, 144], // 82 x 1.75 = 143.5
      [5, 168, 246], // limited to 3
      [0.5, 56, 82], // raised to 1
      [Number.NaN, 56, 82],
    ];
    for (const [dpr, width, height] of cases) {
      const t = setup();
      t.context.devicePixelRatio = dpr;
      const toast = show(t, summary());
      assert.equal(toast.canvas().width, width, `dpr ${dpr}`);
      assert.equal(toast.canvas().height, height, `dpr ${dpr}`);
    }
  });

  it('a long capture shows a stack of three layers with the thumbnail on top', () => {
    const t = setup();
    const toast = show(t, longSummary());
    const stack = findOne(toast.root, (e) => e.className === 'stack', 'stack');
    assert.equal(stack.attributes.get('aria-hidden'), 'true');
    assert.deepEqual(
      stack.children.map((c) => c.className),
      ['layer back', 'layer mid', 'thumb'],
    );
    const main = findOne(toast.root, (e) => e.className === 'main', 'main');
    assert.equal(main.children[0], stack, 'the stack leads');
    assert.equal(toast.thumb().style['width'], '30px');

    const short = show(t, summary());
    const shortMain = findOne(short.root, (e) => e.className === 'main', 'main');
    assert.equal(shortMain.children[0], short.thumb(), 'a short capture has the thumbnail alone');
    assert.equal(findAll(short.root, (e) => e.className === 'stack').length, 0);
  });
});

describe('toast.js: the parts of the card', () => {
  it('every button is a plain button, with its own label and no form behaviour', () => {
    const t = setup();
    const toast = show(t, longSummary({ save: { location: 'downloads', label: 'Downloads/Spool', files: 4, failed: 2, needsPermission: false, error: 'Disk full.' } }));
    const buttons = findAll(toast.root, (e) => e.tagName === 'BUTTON');
    assert.ok(buttons.every((b) => b.type === 'button'), 'no button submits a form of the page');
    const labels = buttons.map((b) => b.attributes.get('aria-label') ?? textOf(b).trim());
    assert.deepEqual(labels, [
      'Close (Esc)',
      'Screenshot 1 is on the clipboard',
      'Copy screenshot 2',
      'Copy screenshot 3',
      'Copy screenshot 4',
      'Copy screenshot 5',
      'Save',
      'Open',
      'Desktop app',
      'Copy full image',
      'Show in folder',
    ]);
    assert.equal(toast.button('Close (Esc)').title, 'Close (Esc)');
    assert.equal(toast.button('Open').title, 'See it, copy or save it again');
    assert.equal(toast.button('Save').title, 'Save the full image and the AI screenshots as files');
  });

  it('the order of a long card: the lead, the route, the warning, the numbers, the actions', () => {
    const t = setup();
    const toast = show(t, longSummary());
    assert.deepEqual(
      toast.card.children.map((c) => c.className),
      ['main', 'hint', 'problem', 'tray', 'actions', 'bar'],
    );
    const short = show(t, summary());
    assert.deepEqual(
      short.card.children.map((c) => c.className),
      ['main', 'problem', 'actions', 'bar'],
    );
  });

  it('the icon slot sits in line with the title', () => {
    const t = setup();
    assert.equal(show(t, summary()).iconSlot().style['display'], 'inline-flex');
  });

  it('the numbered buttons are a labelled group', () => {
    const t = setup();
    const toast = show(t, longSummary());
    const group = findOne(toast.root, (e) => e.className === 'chips', 'chips');
    assert.equal(group.attributes.get('role'), 'group');
    assert.equal(group.attributes.get('aria-label'), 'AI screenshots');
    assert.equal(group.children.length, 5);
  });

  it('the warning of a save is a note with an icon, and hidden without a problem', () => {
    const t = setup();
    const needs = { location: 'none', label: 'Not saved', files: 0, needsPermission: true, folderLabel: 'Shots' };
    const toast = show(t, summary({ save: needs }), 'copied', { ...CONFIG, settings: { autoSave: true } });
    const block = findOne(toast.root, (e) => e.className === 'problem', 'problem');
    assert.equal(block.attributes.get('role'), 'note');
    assert.equal(block.style['display'], 'flex');
    assert.equal(iconPath(block), ICON.warn);
    assert.equal(findOne(show(t, summary()).root, (e) => e.className === 'problem').style['display'], 'none');
  });

  it('the bar of the countdown is part of the card and hidden from a screen reader', () => {
    const t = setup();
    const toast = show(t, summary());
    const bar = findOne(toast.root, (e) => e.className === 'bar', 'bar');
    assert.equal(bar.attributes.get('aria-hidden'), 'true');
    assert.equal(bar.children.length, 1);
  });

  it('shows itself: the open mark is set and the countdown of a short toast starts for a finished copy', () => {
    const t = setup();
    const toast = show(t, summary());
    assert.equal('open' in toast.root.dataset, true);
    // The length is set on the bar itself: no custom property, which a page could register.
    const drain = (/** @type {any} */ x) => findOne(x.root, (e) => e.className === 'bar').children[0];
    assert.equal(drain(toast).style.animationDuration, '6000ms');
    assert.equal('--hide' in toast.root.style, false);
    const pending = show(t, summary(), 'pending');
    assert.equal('open' in pending.root.dataset, true);
    assert.equal('animationDuration' in drain(pending).style, false, 'no countdown while the copy is pending');
    const long = show(t, longSummary());
    assert.equal('open' in long.root.dataset, true);
    assert.equal('animationDuration' in drain(long).style, false, 'a long toast has no countdown');
    assert.equal('timing' in long.root.dataset, false);
  });
});

describe('toast.js: the countdown keeps exact time', () => {
  it('goes on with the time that is left, counted from when the countdown began', () => {
    const t = setup();
    t.timers.advance(1000); // the toast does not start at time 0
    const toast = show(t, summary());
    t.timers.advance(4000);
    toast.card.dispatch('pointerenter'); // 2000 ms are left
    t.timers.advance(30_000);
    toast.card.dispatch('pointerleave');
    t.timers.advance(1900);
    assert.equal(toast.host.removed, false);
    assert.equal('closing' in toast.root.dataset, false);
    t.timers.advance(200);
    assert.equal('closing' in toast.root.dataset, true);
  });

  it('a second hold does not take the time away twice', () => {
    const t = setup();
    const toast = show(t, summary());
    t.timers.advance(1000);
    toast.card.dispatch('pointerenter'); // 5000 ms are left
    t.timers.advance(2000);
    toast.card.dispatch('focusin'); // already held: nothing changes
    toast.card.dispatch('pointerleave');
    toast.card.dispatch('focusout');
    t.timers.advance(4900);
    assert.equal('closing' in toast.root.dataset, false);
    t.timers.advance(200);
    assert.equal('closing' in toast.root.dataset, true);
  });

  it('a second hold after a release counts from the new start', () => {
    const t = setup();
    const toast = show(t, summary());
    t.timers.advance(4000);
    toast.card.dispatch('pointerenter'); // 2000 ms are left
    t.timers.advance(10_000);
    toast.card.dispatch('pointerleave'); // runs again from here
    t.timers.advance(1000);
    toast.card.dispatch('pointerenter'); // 1000 ms are left
    t.timers.advance(10_000);
    toast.card.dispatch('pointerleave');
    t.timers.advance(900);
    assert.equal('closing' in toast.root.dataset, false);
    t.timers.advance(200);
    assert.equal('closing' in toast.root.dataset, true);
  });

  it('a hidden tab and a hover together: it waits for both to end', () => {
    const t = setup();
    const toast = show(t, summary());
    t.timers.advance(3000);
    toast.card.dispatch('pointerenter');
    t.page.visibility = 'hidden';
    t.doc.dispatch('visibilitychange');
    toast.card.dispatch('pointerleave');
    t.timers.advance(60_000);
    assert.equal('closing' in toast.root.dataset, false, 'the tab is still hidden');
    t.page.visibility = 'visible';
    t.doc.dispatch('visibilitychange');
    t.timers.advance(2900);
    assert.equal('closing' in toast.root.dataset, false);
    t.timers.advance(200);
    assert.equal('closing' in toast.root.dataset, true);
  });

  it('hover, leave and hover again hold it (the second hover pauses it too)', () => {
    const t = setup();
    const toast = show(t, summary());
    toast.card.dispatch('pointerenter');
    toast.card.dispatch('pointerleave');
    toast.card.dispatch('pointerenter');
    assert.equal('paused' in toast.root.dataset, true);
    t.timers.advance(60_000);
    assert.equal('closing' in toast.root.dataset, false);
  });

  it('a hold that came before the copy ended keeps the countdown from starting', () => {
    const t = setup();
    const toast = show(t, summary(), 'pending');
    toast.card.dispatch('pointerenter');
    toast.handle?.setCopy('copied');
    assert.equal('paused' in toast.root.dataset, true);
    assert.equal('timing' in toast.root.dataset, true);
    t.timers.advance(60_000);
    assert.equal('closing' in toast.root.dataset, false);
    toast.card.dispatch('pointerleave');
    t.timers.advance(5900);
    assert.equal('closing' in toast.root.dataset, false);
    t.timers.advance(200);
    assert.equal('closing' in toast.root.dataset, true);
  });

  it('a change of the copy state after the countdown began does not restart it', () => {
    const t = setup();
    const toast = show(t, summary(), 'pending');
    toast.handle?.setCopy('copied');
    t.timers.advance(3000);
    toast.handle?.setCopy('failed', 'Changed its mind.');
    t.timers.advance(2900);
    assert.equal('closing' in toast.root.dataset, false);
    t.timers.advance(200);
    assert.equal('closing' in toast.root.dataset, true, 'closed 6 s after the first start');
  });

  it('a request of Open holds the countdown while it runs', async () => {
    /** @type {(value: unknown) => void} */
    let answer = () => {};
    const t = setup({
      [MSG.PAGE_OPEN_RESULT]: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    });
    const toast = show(t, summary());
    toast.button('Open').dispatch('click');
    t.timers.advance(60_000);
    assert.equal('closing' in toast.root.dataset, false);
    answer({ ok: false, error: { code: ERR.INTERNAL, message: 'The tab did not open.' } });
    await flush();
    assert.equal(textOf(toast.note()), 'The tab did not open.');
    t.timers.advance(6200);
    assert.equal(t.hosts().length, 0, 'then it goes on');
  });
});

describe('toast.js: closing', () => {
  it('Open (short), the handle and dismiss() close with the animation', async () => {
    const t = setup();
    const opened = show(t, summary());
    opened.button('Open').dispatch('click');
    await flush();
    assert.equal('closing' in opened.root.dataset, true);
    assert.equal(opened.host.removed, false);
    t.timers.advance(166);
    assert.equal(opened.host.removed, false);
    t.timers.advance(1);
    assert.equal(opened.host.removed, true);

    const handled = show(t, longSummary());
    handled.handle?.close();
    assert.equal('closing' in handled.root.dataset, true);
    t.timers.advance(167);
    assert.equal(handled.host.removed, true);

    const dismissed = show(t, longSummary());
    t.ns.toast.dismiss();
    assert.equal('closing' in dismissed.root.dataset, true);
    t.timers.advance(167);
    assert.equal(dismissed.host.removed, true);
  });

  it('Esc closes with the animation and listens in the capture phase', () => {
    const t = setup();
    const toast = show(t, summary());
    assert.equal(t.win.listeners.get('keydown')?.[0]?.capture, true);
    t.win.dispatch('keydown', { key: 'Escape' });
    assert.equal('closing' in toast.root.dataset, true);
    assert.equal(toast.host.removed, false);
  });

  it('Esc is left alone while the user composes text, and with Meta or Alt', () => {
    const t = setup();
    const toast = show(t, summary());
    for (const more of [{ isComposing: true }, { metaKey: true }, { altKey: true }]) {
      const event = t.win.dispatch('keydown', { key: 'Escape', ...more });
      assert.equal(event.defaultPrevented, false, JSON.stringify(more));
    }
    assert.equal('closing' in toast.root.dataset, false);
  });

  it('a new toast closes the old one for good: no key listener, no timer, no animation', () => {
    const t = setup();
    const first = show(t, summary());
    const second = show(t, summary());
    assert.equal(first.host.removed, true, 'at once');
    assert.equal('closing' in first.root.dataset, false);
    assert.equal(t.win.listenerCount('keydown'), 1, 'only the new toast listens');
    t.timers.advance(6000 + 167);
    assert.equal(second.host.removed, true);
    assert.equal(t.timers.pending, 0);
  });

  it('a toast that the extension left behind goes at once, without an animation', () => {
    const t = setup();
    const toast = show(t, longSummary());
    t.extension.id = undefined;
    t.timers.advance(1000);
    assert.equal(toast.host.removed, true);
    assert.equal('closing' in toast.root.dataset, false);
    assert.equal(t.timers.pending, 0);
  });

  it('a screenshot that arrives after the toast closed changes nothing and leaves no timer', async () => {
    /** @type {(value: unknown) => void} */
    let answer = () => {};
    const t = setup({
      [MSG.PAGE_GET_TILE]: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    });
    const toast = show(t, longSummary(), 'skipped');
    const chip = /** @type {FakeElement} */ (toast.chips()[0]);
    chip.dispatch('click');
    toast.handle?.close();
    t.timers.advance(167);
    answer({ ok: true, pngBase64: PNG_BASE64 });
    await flush();
    assert.notEqual(chip.dataset['state'], 'clip', 'the request ended with the card');
    assert.equal(t.clipboard.landed.length, 0, 'and its write did not land');
    assert.equal(t.consoleErrors.length, 0);
    assert.equal(t.timers.pending, 0);
  });
});

describe('toast.js: text from the service worker is cut to its own length', () => {
  it('cuts the place, the folder, the error, the warning, the detail and the session', () => {
    const t = setup();
    const label = show(t, summary({ save: { location: 'folder', label: 'L'.repeat(100), files: 1, needsPermission: false } }));
    assert.equal(textOf(label.caption()), `1,500 × 2,210 px · Saved to ${'L'.repeat(80)}`);

    const auto = { ...CONFIG, settings: { autoSave: true } };
    const error = show(
      t,
      summary({ save: { location: 'none', label: 'x', files: 0, needsPermission: false, error: 'E'.repeat(150) } }),
      'copied',
      auto,
    );
    assert.equal(textOf(findOne(error.root, (e) => e.className === 'problem')), `Not saved: ${'E'.repeat(120)}`);
    const folder = show(
      t,
      summary({ save: { location: 'none', label: 'x', files: 0, needsPermission: true, folderLabel: 'F'.repeat(100) } }),
      'copied',
      auto,
    );
    assert.equal(
      textOf(findOne(folder.root, (e) => e.className === 'problem')),
      `Not saved: ${'F'.repeat(80)} needs your permission.`,
    );

    const warned = show(t, summary({ warnings: ['W'.repeat(200)] }));
    assert.equal(textOf(warned.note()), 'W'.repeat(140));

    const failed = show(t, summary(), 'pending');
    failed.handle?.setCopy('failed', 'D'.repeat(200));
    assert.equal(textOf(failed.note()), 'D'.repeat(160));

    const long = show(t, summary({ sessionId: 's'.repeat(70) }));
    long.button('Open').dispatch('click');
    assert.equal(t.sent.at(-1)?.sessionId, 's'.repeat(64));
  });

  it('cuts the message of a refused button to 140 characters', async () => {
    const t = setup({
      [MSG.PAGE_SAVE]: () => ({ ok: false, error: { code: ERR.INTERNAL, message: 'M'.repeat(190) } }),
    });
    const toast = show(t, summary());
    toast.button('Save').dispatch('click');
    await flush();
    assert.equal(textOf(toast.note()), 'M'.repeat(140));
  });

  it('cuts a thumbnail of more than 400,000 characters to a size that still decodes', async () => {
    const t = setup();
    t.context.atob = atob; // the strict one of the browser: a length of 4n + 1 is refused
    const toast = show(t, summary({ thumbnailPngBase64: 'A'.repeat(400_004) }));
    await flush();
    await flush();
    assert.equal(toast.canvas().drawn.length, 1);
  });

  it('draws the small icons at their own sizes', () => {
    const t = setup();
    const long = show(t, longSummary());
    const size = (/** @type {any} */ node) =>
      findAll(node, (e) => e.tagName === 'SVG')[0]?.attributes.get('width');
    assert.equal(size(long.button('Close (Esc)')), '16');
    assert.equal(size(long.button('Open')), '16');
    assert.equal(size(findOne(long.root, (e) => e.className === 'hint')), '16');
  });

  it('the close button closes with the animation', () => {
    const t = setup();
    const toast = show(t, summary());
    toast.button('Close (Esc)').dispatch('click');
    assert.equal('closing' in toast.root.dataset, true);
    assert.equal(toast.host.removed, false);
  });
});
