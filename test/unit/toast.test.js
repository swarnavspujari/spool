// @ts-check
/**
 * Tests for src/page/toast.js: what the toast says for a short and a long capture, the tray of a
 * long capture (it never hides by itself), Save, the countdown of a short toast (6 s, held by
 * hover, focus and a hidden tab), Esc, and the rules of the page scripts (closed shadow root,
 * trusted events only, text only, no <img>, no focus taken).
 * The script is a classic script in a node:vm context with the fake page of
 * test/helpers/fake-card-dom.js. The look is covered by the e2e tests.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ERR, MSG, PROTOCOL_VERSION, TARGET } from '../../src/shared/protocol.js';
import {
  FakeElement,
  FakePopoverElement,
  findAll,
  findOne,
  flush,
  setupCards,
  textOf,
  walk,
} from '../helpers/fake-card-dom.js';

const SESSION = '11111111-1111-4111-8111-111111111111';
const PNG_BASE64 = 'iVBORw0KGgo=';
const NOT_SAVED = Object.freeze({ location: 'none', label: 'Not saved', files: 0, needsPermission: false });
const IN_FOLDER = Object.freeze({ location: 'folder', label: 'Pictures/Screenshots', files: 6, needsPermission: false });
const IN_DOWNLOADS = Object.freeze({ location: 'downloads', label: 'Downloads/Spool', files: 6, needsPermission: false });

/** @param {Record<string, unknown>} [more] */
function config(more = {}) {
  return {
    protocolVersion: PROTOCOL_VERSION,
    sessionId: SESSION,
    msg: MSG,
    err: ERR,
    target: TARGET,
    ...more,
  };
}

/** A short capture, not saved (the default of version 2). @param {Record<string, unknown>} [more] */
function summary(more = {}) {
  return {
    sessionId: SESSION,
    title: 'Draft 3 review',
    createdAt: Date.now(),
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

/** A long capture: five AI screenshots. @param {Record<string, unknown>} [more] */
function longSummary(more = {}) {
  return summary({ heightPx: 9000, tileCount: 5, fitsOneImage: false, ...more });
}

/** @param {Parameters<typeof setupCards>[0]['replies']} [replies] */
function setup(replies = {}) {
  const t = setupCards({
    files: ['src/page/ui-kit.js', 'src/page/toast.js'],
    replies: {
      [MSG.PAGE_GET_TILE]: () => ({ ok: true, pngBase64: PNG_BASE64 }),
      [MSG.PAGE_GET_CLIPBOARD]: () => ({ ok: true, pngBase64: PNG_BASE64 }),
      ...replies,
    },
  });
  assert.ok(t.ns.toast, 'toast.js must register __spool.toast');
  return t;
}

/**
 * Shows a toast and returns the pieces of its card.
 * @param {ReturnType<typeof setup>} t
 * @param {Record<string, unknown>} info
 * @param {'pending' | 'copied' | 'failed' | 'skipped'} [copy]
 * @param {Record<string, unknown>} [cfg]
 */
function show(t, info, copy = 'copied', cfg = config()) {
  const handle = t.ns.toast.show({ config: cfg, summary: info, copy });
  const host = t.hosts().at(-1);
  assert.ok(host, 'a toast host is on screen');
  const root = t.rootOf(host);
  const byClass = (/** @type {string} */ name) => findAll(root, (e) => e.className === name);
  const button = (/** @type {string} */ label) =>
    findOne(
      root,
      (e) => e.tagName === 'BUTTON' && (textOf(e).trim() === label || e.attributes.get('aria-label') === label),
      `button "${label}"`,
    );
  return {
    handle,
    host,
    root,
    card: findOne(root, (e) => e.className === 'card', 'card'),
    byClass,
    text: () => textOf(root),
    title: () => textOf(findOne(root, (e) => e.className === 'title', 'title')),
    caption: () => textOf(byClass('caption')[0]),
    note: () => /** @type {FakeElement} */ (byClass('caption')[1]),
    /** The text of the note, or '' while it is hidden. */
    noteText: () => {
      const note = /** @type {FakeElement} */ (byClass('caption')[1]);
      return note.style['display'] === 'none' ? '' : textOf(note);
    },
    problem: () => {
      const block = findOne(root, (e) => e.className === 'problem', 'problem block');
      return block.style['display'] === 'none' ? '' : textOf(block);
    },
    button,
    /** True when the button is drawn. @param {string} label */
    shows: (label) => {
      const found = findAll(root, (e) => e.tagName === 'BUTTON' && textOf(e).trim() === label);
      return found.length === 1 && found[0]?.style['display'] !== 'none';
    },
    chips: () => findAll(root, (e) => e.className === 'chip'),
    chip: (/** @type {number} */ n) => /** @type {FakeElement} */ (findAll(root, (e) => e.className === 'chip')[n - 1]),
    states: () => findAll(root, (e) => e.className === 'chip').map((c) => c.dataset['state']),
  };
}

/** @param {ReturnType<typeof setup>} t @param {string} type */
const sentOf = (t, type) => t.sent.filter((m) => m.type === type);

describe('toast.js: short capture', () => {
  it('says "Copied" and the size, and offers Save, Open and the paste keys', () => {
    const t = setup();
    const toast = show(t, summary());
    assert.equal(toast.title(), 'Copied');
    assert.equal(toast.caption(), '1,500 × 2,210 px', 'nothing was saved: no word about a save');
    assert.equal(toast.card.attributes.get('role'), 'status');
    assert.equal(toast.card.attributes.get('aria-live'), 'polite');
    assert.equal(toast.card.attributes.get('aria-label'), 'Spool: capture result');
    assert.ok(toast.shows('Save'));
    assert.ok(toast.shows('Open'));
    assert.equal(toast.shows('Show in folder'), false);
    assert.equal(toast.chips().length, 0, 'no numbered buttons for one image');
    assert.equal(findAll(toast.root, (e) => e.className === 'hint').length, 0);
    const paste = findOne(toast.root, (e) => e.className === 'paste small', 'paste hint');
    assert.equal(textOf(paste), 'PasteCtrlV');
    assert.notEqual(paste.style['display'], 'none');
    assert.equal(toast.noteText(), '');
    assert.equal(toast.problem(), '');
  });

  it('a capture of one scaled screenshot is a short toast too: the count decides', () => {
    const t = setup();
    const toast = show(t, summary({ tileCount: 1, fitsOneImage: false }));
    assert.equal(toast.chips().length, 0);
    assert.equal(toast.title(), 'Copied');
  });

  it('shows "Copying…" first, and the paste hint only when the copy worked', () => {
    const t = setup();
    const toast = show(t, summary(), 'pending');
    assert.equal(toast.title(), 'Copying…');
    const paste = findOne(toast.root, (e) => e.className === 'paste small');
    assert.equal(paste.style['display'], 'none');
    toast.handle?.setCopy('copied');
    assert.equal(toast.title(), 'Copied');
    assert.equal(paste.style['display'], 'flex');
  });

  it('says what failed, and how to get the image', () => {
    const t = setup();
    const failed = show(t, summary(), 'failed');
    assert.equal(failed.title(), 'Not copied');
    assert.equal(failed.noteText(), 'Use Open to copy it.');
    assert.equal(failed.note().dataset['level'], 'error');
    assert.equal(findOne(failed.root, (e) => e.className === 'paste small').style['display'], 'none');
  });

  it('shows the reason that the service worker gave for a failed copy', () => {
    const t = setup();
    const toast = show(t, summary(), 'pending');
    toast.handle?.setCopy('failed', 'This image is too large to copy. Use the AI screenshots.');
    assert.equal(toast.title(), 'Not copied');
    assert.equal(toast.noteText(), 'This image is too large to copy. Use the AI screenshots.');
  });

  it('"Ready" when the copy was left out on purpose (the setting is off)', () => {
    const t = setup();
    const toast = show(t, summary(), 'skipped');
    assert.equal(toast.title(), 'Ready');
    assert.equal(findOne(toast.root, (e) => e.className === 'paste small').style['display'], 'none');
    assert.equal(toast.noteText(), '');
  });

  it('shows the first warning of the capture', () => {
    const t = setup();
    const toast = show(t, summary({ warnings: ['The page moved while it was captured.', 'second'] }));
    assert.equal(toast.noteText(), 'The page moved while it was captured.');
    assert.equal(toast.note().dataset['level'], 'warn');
  });

  it('"The full image is too large for most chats" shows only after a press on Copy full image', async () => {
    const t = setup();
    const tooLarge = 'The full image is too large for most chats. Use the AI screenshots.';
    const many = 'This capture has 24 screenshots. Most AI chats take 20 in one message.';
    const toast = show(t, summary({ heightPx: 7000, tileCount: 3, fitsOneImage: false, warnings: [many, tooLarge] }));
    assert.equal(toast.noteText(), '', 'no standing warning under the title');
    toast.button('Copy full image').dispatch('click');
    assert.equal(toast.noteText(), tooLarge);
    await flush();
    assert.equal(toast.noteText(), tooLarge, 'it stays while the full image is on the clipboard');
    assert.equal(toast.note().dataset['level'], 'warn');
    // Another warning still shows at once.
    const other = show(t, summary({ heightPx: 7000, tileCount: 3, fitsOneImage: false, warnings: [tooLarge, 'The page moved.'] }));
    assert.equal(other.noteText(), 'The page moved.');
  });

  it('Open asks the service worker for the capture page and closes the toast', async () => {
    const t = setup();
    const toast = show(t, summary());
    toast.button('Open').dispatch('click');
    await flush();
    assert.deepEqual(t.sent, [
      { v: PROTOCOL_VERSION, target: TARGET.SW, type: MSG.PAGE_OPEN_RESULT, sessionId: SESSION },
    ]);
    t.timers.advance(200);
    assert.equal(t.hosts().length, 0);
  });

  it('Open that the service worker refuses stays open and says why', async () => {
    const t = setup({
      [MSG.PAGE_OPEN_RESULT]: () => ({
        ok: false,
        error: { code: ERR.CAPTURE_EXPIRED, message: 'This capture has expired. Capture again.' },
      }),
    });
    const toast = show(t, summary());
    toast.button('Open').dispatch('click');
    toast.button('Open').dispatch('click'); // a second press while it runs does nothing
    await flush();
    assert.equal(sentOf(t, MSG.PAGE_OPEN_RESULT).length, 1);
    assert.equal(t.hosts().length, 1);
    // The words of the card, with the key: the worker's text names none.
    assert.equal(toast.noteText(), 'This capture has expired. Capture again with Alt+Shift+S.');
    assert.equal(toast.note().dataset['level'], 'error');
    assert.equal(toast.title(), 'This capture is gone');
    assert.equal(toast.button('Open').disabled, true);
    assert.equal(toast.button('Save').disabled, true);
  });

  it('every button of a short toast that finds the capture gone says it has ended, with the key (correctness 2)', async () => {
    const nothing = 'Nothing to paste yet. Press Alt+Shift+S to spool a page.';
    const refuse = () => ({ ok: false, error: { code: ERR.SESSION_NOT_FOUND, message: nothing } });
    for (const label of ['Open', 'Save']) {
      const t = setup({ [MSG.PAGE_OPEN_RESULT]: refuse, [MSG.PAGE_SAVE]: refuse });
      const toast = show(t, summary());
      toast.button(label).dispatch('click');
      await flush();
      await flush();
      assert.equal(toast.noteText(), 'This capture has ended. Capture again with Alt+Shift+S.', label);
      assert.ok(!toast.noteText().includes('Nothing to paste'), label);
    }
  });

  it('Open with no answer from the extension says so', async () => {
    const t = setup();
    t.runtime.sendMessage = () => Promise.reject(new Error('gone'));
    const toast = show(t, summary());
    toast.button('Open').dispatch('click');
    await flush();
    assert.equal(toast.noteText(), 'Could not reach the extension. Try again.');
  });

  it('draws the thumbnail on a canvas from the bytes: no <img>, no blob URL', async () => {
    const t = setup();
    const toast = show(t, summary());
    await flush();
    const canvas = findOne(toast.root, (e) => e.tagName === 'CANVAS', 'canvas');
    assert.equal(canvas.drawn.length, 1);
    assert.ok(!t.createdTags.includes('img'));
    assert.equal(t.bitmaps.closed, 1);
  });
});

describe('toast.js: long capture, the tray', () => {
  it('says what is on the clipboard, counts the AI screenshots and gives the route', () => {
    const t = setup();
    const toast = show(t, longSummary());
    assert.equal(toast.title(), 'Screenshot 1 of 5 is on your clipboard');
    assert.equal(toast.caption(), '5 AI screenshots · 1,500 × 9,000 px');
    const hint = findOne(toast.root, (e) => e.className === 'hint', 'hint');
    assert.equal(
      textOf(hint),
      'Paste it, then click 2 for the next one. In another tab: press Alt+Shift+V, click 1, then paste once per screenshot.',
    );
    assert.deepEqual(findAll(hint, (e) => e.tagName === 'KBD').map(textOf), ['Alt', 'Shift', 'V']);
    assert.deepEqual(toast.chips().map(textOf), ['1', '2', '3', '4', '5']);
    assert.deepEqual(toast.states(), ['clip', 'idle', 'idle', 'idle', 'idle']);
    assert.equal(toast.chip(1).attributes.get('aria-label'), 'Screenshot 1 is on the clipboard');
    assert.equal(toast.chip(2).dataset['next'], '', 'the next one has the outline');
    for (const label of ['Save', 'Open', 'Desktop app', 'Copy full image']) assert.ok(toast.shows(label), label);
    assert.equal(toast.shows('Show in folder'), false);
    assert.equal(findAll(toast.root, (e) => e.className === 'paste small').length, 0, 'the hint says it');
  });

  it('the titles of the copy that finish made: copying, on the clipboard, not copied, ready', () => {
    const t = setup();
    const toast = show(t, longSummary(), 'pending');
    assert.equal(toast.title(), 'Copying screenshot 1…');
    assert.ok(toast.chips().every((c) => c.disabled), 'the numbers wait for that copy');
    assert.equal(toast.chip(1).dataset['state'], 'loading');
    toast.handle?.setCopy('copied');
    assert.equal(toast.title(), 'Screenshot 1 of 5 is on your clipboard');
    assert.ok(toast.chips().every((c) => !c.disabled));

    const failed = show(t, longSummary(), 'pending');
    failed.handle?.setCopy('failed', 'The page lost the focus.');
    assert.equal(failed.title(), 'Not copied');
    assert.equal(failed.noteText(), 'The page lost the focus.');
    assert.equal(failed.chip(1).dataset['state'], 'failed');
    assert.equal(
      failed.chip(1).attributes.get('aria-label'),
      'Screenshot 1 was not copied: The page lost the focus.',
    );
    const bare = show(t, longSummary(), 'failed');
    assert.equal(bare.noteText(), 'Click 1 to try again.');

    const skipped = show(t, longSummary(), 'skipped');
    assert.equal(skipped.title(), '5 screenshots ready');
    assert.deepEqual(skipped.states(), ['idle', 'idle', 'idle', 'idle', 'idle']);
    assert.equal(skipped.chip(1).dataset['next'], '');
    assert.ok(
      textOf(findOne(skipped.root, (e) => e.className === 'hint')).startsWith(
        'Click 1, paste it, then click the next number.',
      ),
    );
  });

  it('a long toast never hides by itself', () => {
    const t = setup();
    const toast = show(t, longSummary());
    assert.equal(toast.root.dataset['timing'], undefined, 'no countdown and no bar');
    t.timers.advance(6000);
    assert.equal(t.hosts().length, 1);
    // Not after the pointer left it, not after an hour in a hidden tab.
    toast.card.dispatch('pointerenter');
    toast.card.dispatch('pointerleave');
    t.page.visibility = 'hidden';
    t.doc.dispatch('visibilitychange');
    t.timers.advance(60 * 60 * 1000);
    assert.equal(t.hosts().length, 1);
    assert.equal(toast.root.dataset['closing'], undefined);
    // It keeps its state, but not the clipboard: another tab may have written it meanwhile, so
    // screenshot 1 shows as copied and the next number is the one to click.
    assert.deepEqual(toast.states(), ['done', 'idle', 'idle', 'idle', 'idle']);
    t.page.visibility = 'visible';
    t.doc.dispatch('visibilitychange');
    assert.equal(toast.title(), '5 screenshots ready');
    assert.equal(toast.noteText(), 'Click 2 to copy the next one.');
  });

  it('`summary.teach` changes nothing: every long toast stays, and no short one does', () => {
    const t = setup();
    show(t, longSummary({ teach: false }));
    t.timers.advance(60_000);
    assert.equal(t.hosts().length, 1);
    show(t, summary({ teach: true }));
    t.timers.advance(6200);
    assert.equal(t.hosts().length, 0);
  });

  it('a chip click starts the clipboard write at once, with a promise of that screenshot', async () => {
    const t = setup();
    const toast = show(t, longSummary(), 'skipped');
    toast.chip(3).dispatch('click');
    assert.equal(t.clipboard.writes.length, 1, 'the write starts in the click');
    assert.deepEqual(sentOf(t, MSG.PAGE_GET_TILE), [
      { v: PROTOCOL_VERSION, target: TARGET.SW, type: MSG.PAGE_GET_TILE, sessionId: SESSION, index: 2 },
    ]);
    assert.equal(toast.title(), 'Copying screenshot 3…');
    await flush();
    assert.equal(toast.title(), 'Screenshot 3 of 5 is on your clipboard');
    assert.equal(toast.chip(3).attributes.get('aria-label'), 'Screenshot 3 is on the clipboard');
    assert.ok(
      textOf(findOne(toast.root, (e) => e.className === 'hint')).startsWith('Paste it, then click 4 for the next one.'),
    );
  });

  it('a chip keeps its state until the card closes: the user sees what is done after the trip to the chat', async () => {
    const t = setup();
    const toast = show(t, longSummary());
    await flush();
    toast.chip(2).dispatch('click');
    await flush();
    t.timers.advance(30 * 60 * 1000);
    toast.chip(3).dispatch('click');
    await flush();
    t.timers.advance(30 * 60 * 1000);
    assert.deepEqual(toast.states(), ['done', 'done', 'clip', 'idle', 'idle']);
    assert.deepEqual(
      toast.chips().map((c) => c.attributes.get('aria-label')),
      ['Screenshot 1 copied', 'Screenshot 2 copied', 'Screenshot 3 is on the clipboard', 'Copy screenshot 4', 'Copy screenshot 5'],
    );
    assert.equal(toast.chip(4).dataset['next'], '');
  });

  it('a newer chip click supersedes a pending one: only the second is on the clipboard', async () => {
    /** @type {Record<number, (value: unknown) => void>} */
    const answer = {};
    const t = setup({
      [MSG.PAGE_GET_TILE]: (msg) =>
        new Promise((resolve) => {
          answer[msg.index] = resolve;
        }),
    });
    const toast = show(t, longSummary(), 'skipped');
    toast.chip(2).dispatch('click');
    toast.chip(4).dispatch('click');
    assert.deepEqual(toast.states(), ['idle', 'idle', 'idle', 'loading', 'idle']);
    answer[1]?.({ ok: true, pngBase64: PNG_BASE64 });
    await flush();
    assert.equal(t.clipboard.landed.length, 0, 'the older write did not land');
    answer[3]?.({ ok: true, pngBase64: PNG_BASE64 });
    await flush();
    assert.equal(t.clipboard.landed.length, 1);
    assert.deepEqual(toast.states(), ['idle', 'idle', 'idle', 'clip', 'idle']);
    assert.equal(toast.title(), 'Screenshot 4 of 5 is on your clipboard');
  });

  it('an expired capture disables every chip and says why', async () => {
    const t = setup({
      [MSG.PAGE_GET_TILE]: () => ({
        ok: false,
        error: { code: ERR.CAPTURE_EXPIRED, message: 'This capture has expired. Capture again.' },
      }),
    });
    const toast = show(t, longSummary(), 'skipped');
    toast.chip(2).dispatch('click');
    await flush();
    assert.equal(toast.title(), 'This capture is gone');
    assert.equal(toast.noteText(), 'This capture has expired. Capture again with Alt+Shift+S.');
    assert.equal(toast.note().dataset['level'], 'error');
    assert.ok(toast.chips().every((c) => c.disabled === true));
    assert.equal(toast.button('Copy full image').disabled, true);
    assert.equal(toast.button('Desktop app').disabled, true);
    assert.equal(t.hosts().length, 1, 'the card stays and shows the reason');
  });

  it('a newer capture in any tab: "A newer capture replaced this one."', async () => {
    const t = setup({
      [MSG.PAGE_GET_TILE]: () => ({ ok: false, error: { code: ERR.CAPTURE_REPLACED, message: 'x' } }),
    });
    const toast = show(t, longSummary(), 'skipped');
    toast.chip(1).dispatch('click');
    await flush();
    assert.equal(toast.noteText(), 'A newer capture replaced this one. Press Alt+Shift+V to paste it.');
    assert.ok(toast.chips().every((c) => c.disabled));
  });

  it('Open, Desktop app, Save and Copy full image on a capture that is gone: the numbers go off, and the note says why with the key (correctness 2, 11)', async () => {
    const nothing = 'Nothing to paste yet. Press Alt+Shift+S to spool a page.';
    const refuse = () => ({ ok: false, error: { code: ERR.SESSION_NOT_FOUND, message: nothing } });
    for (const label of ['Open', 'Desktop app', 'Save', 'Copy full image']) {
      const t = setup({
        [MSG.PAGE_OPEN_RESULT]: refuse,
        [MSG.PAGE_OPEN_WINDOW]: refuse,
        [MSG.PAGE_SAVE]: refuse,
        [MSG.PAGE_GET_CLIPBOARD]: refuse,
      });
      const toast = show(t, longSummary());
      toast.button(label).dispatch('click');
      await flush();
      await flush();
      assert.equal(toast.noteText(), 'This capture has ended. Capture again with Alt+Shift+S.', label);
      assert.equal(toast.title(), 'This capture is gone', label);
      assert.ok(toast.chips().every((c) => c.disabled), `${label}: the numbers are off`);
      for (const other of ['Open', 'Desktop app', 'Save', 'Copy full image']) {
        assert.equal(toast.button(other).disabled, true, `${label}: ${other} is off`);
      }
    }
  });

  it('a blocked page tries the worker and then offers Open', async () => {
    const t = setup({ [MSG.PAGE_CLIPBOARD_FALLBACK]: () => ({ ok: true, copied: false }) });
    const toast = show(t, longSummary(), 'skipped');
    t.clipboard.reject = true;
    toast.chip(2).dispatch('click');
    await flush();
    assert.deepEqual(sentOf(t, MSG.PAGE_CLIPBOARD_FALLBACK), [
      { v: PROTOCOL_VERSION, target: TARGET.SW, type: MSG.PAGE_CLIPBOARD_FALLBACK, sessionId: SESSION, item: 1 },
    ]);
    assert.equal(toast.noteText(), 'This page blocks copying. Open the capture page and copy there.');
    assert.equal(toast.note().dataset['level'], 'error');
    assert.equal(toast.button('Open').className, 'btn primary', 'Open is the way: it stands out');
    assert.equal(toast.chip(2).dataset['state'], 'failed');
    // The next action takes the line and the highlight away.
    t.clipboard.reject = false;
    toast.chip(2).dispatch('click');
    await flush();
    assert.equal(toast.button('Open').className, 'btn');
    assert.equal(toast.noteText(), '');
  });

  it('the worker writes when the page cannot: the chip is on the clipboard', async () => {
    const t = setup({ [MSG.PAGE_CLIPBOARD_FALLBACK]: () => ({ ok: true, copied: true }) });
    const toast = show(t, longSummary(), 'skipped');
    t.clipboard.reject = true;
    toast.chip(2).dispatch('click');
    await flush();
    assert.equal(toast.title(), 'Screenshot 2 of 5 is on your clipboard');
    assert.equal(toast.noteText(), '');
  });

  it('an untrusted click on a chip does nothing', () => {
    const t = setup();
    const toast = show(t, longSummary(), 'skipped');
    toast.chip(1).dispatchEvent({ type: 'click', isTrusted: false });
    assert.equal(t.sent.length, 0);
    assert.equal(t.clipboard.writes.length, 0);
  });

  it('"Copy full image" reads the full image through the same queue; after it no chip is on the clipboard', async () => {
    const t = setup();
    const toast = show(t, longSummary());
    await flush();
    const before = t.sent.length;
    toast.button('Copy full image').dispatch('click');
    assert.equal(t.clipboard.writes.length, 1, 'in the click');
    assert.equal(toast.title(), 'Copying the full image…');
    await flush();
    assert.deepEqual(t.sent.slice(before), [
      { v: PROTOCOL_VERSION, target: TARGET.SW, type: MSG.PAGE_GET_CLIPBOARD, sessionId: SESSION },
    ]);
    assert.equal(toast.title(), 'The full image is on your clipboard');
    assert.equal(textOf(toast.button('Full image copied')), 'Full image copied');
    assert.equal(toast.states().includes('clip'), false);
    assert.equal(toast.chip(1).attributes.get('aria-label'), 'Screenshot 1 copied');
  });

  it('"Copy full image" is left out when there is no full image, or it is too tall to copy', () => {
    const t = setup();
    assert.equal(show(t, longSummary({ fullBytes: 0 })).shows('Copy full image'), false);
    assert.equal(show(t, longSummary({ widthPx: 1500, heightPx: 70_000 })).shows('Copy full image'), false);
    assert.equal(show(t, longSummary({ widthPx: 1500, heightPx: 40_000 })).shows('Copy full image'), true);
    const small = show(t, longSummary(), 'copied', config({ limits: { maxImagesPerMessage: 20, maxClipboardBitmapBytes: 1000 } }));
    assert.equal(small.shows('Copy full image'), false, 'the limit of the worker counts');
  });

  it('Open and Desktop app ask the service worker, and the toast stays', async () => {
    const t = setup();
    const toast = show(t, longSummary(), 'skipped');
    toast.button('Open').dispatch('click');
    await flush();
    toast.button('Desktop app').dispatch('click');
    await flush();
    assert.deepEqual(t.sent, [
      { v: PROTOCOL_VERSION, target: TARGET.SW, type: MSG.PAGE_OPEN_RESULT, sessionId: SESSION },
      { v: PROTOCOL_VERSION, target: TARGET.SW, type: MSG.PAGE_OPEN_WINDOW, sessionId: SESSION },
    ]);
    t.timers.advance(1000);
    assert.equal(t.hosts().length, 1, 'the numbers are still needed');
    assert.equal(
      toast.button('Desktop app').title,
      'A small window with the numbers, for apps outside the browser',
    );
  });

  it('Desktop app that the service worker refuses says why', async () => {
    const t = setup({
      [MSG.PAGE_OPEN_WINDOW]: () => ({ ok: false, error: { code: ERR.BAD_MESSAGE, message: 'Unknown message.' } }),
    });
    const toast = show(t, longSummary(), 'skipped');
    toast.button('Desktop app').dispatch('click');
    await flush();
    assert.equal(toast.noteText(), 'Unknown message.');
    assert.equal(t.hosts().length, 1);
  });

  it('more than 20 screenshots: a line after chip 20 and the note about one message', () => {
    const t = setup();
    const toast = show(t, longSummary({ tileCount: 26 }));
    assert.equal(toast.chips().length, 26);
    assert.equal(findAll(toast.root, (e) => e.className === 'chipbreak').length, 1);
    assert.ok(toast.text().includes('Most AI chats take 20 images in one message. Send after 20, then go on.'));
    const five = show(t, longSummary());
    assert.ok(!five.text().includes('Most AI chats'));
  });

  it('has no "drag" hint, no menu and nothing draggable', () => {
    const t = setup();
    const toast = show(t, longSummary({ save: IN_FOLDER }));
    assert.ok(!/drag/i.test(toast.text()));
    for (const node of walk(toast.root)) {
      assert.notEqual(node.attributes?.get('draggable'), 'true');
      assert.equal(node.attributes?.get('aria-haspopup'), undefined);
    }
  });
});

describe('toast.js: paste-to-advance in the captured tab', () => {
  it('a trusted image paste loads the next screenshot after 250 ms', async () => {
    const t = setup();
    const toast = show(t, longSummary());
    await flush(); // screenshot 2 is fetched ahead
    assert.deepEqual(sentOf(t, MSG.PAGE_GET_TILE).map((m) => m.index), [1]);
    const event = t.win.dispatch('paste', { clipboardData: { types: ['Files'] } });
    assert.equal(event.defaultPrevented, false);
    assert.equal(event.propagationStopped, false);
    assert.equal(toast.chip(1).attributes.get('aria-label'), 'Screenshot 1 pasted');
    assert.equal(t.clipboard.writes.length, 0);
    t.timers.advance(249);
    assert.equal(t.clipboard.writes.length, 0);
    t.timers.advance(1);
    assert.equal(t.clipboard.writes.length, 1);
    await flush();
    assert.equal(toast.title(), 'Screenshot 2 of 5 is on your clipboard');
    assert.deepEqual(toast.states(), ['done', 'clip', 'idle', 'idle', 'idle']);
    assert.equal(toast.noteText(), '', 'the title says it');
    assert.equal(t.hosts().length, 1);
  });

  it('a text paste pauses auto-advance', async () => {
    const t = setup();
    const toast = show(t, longSummary());
    await flush();
    t.win.dispatch('paste', { clipboardData: { types: ['text/plain'] } });
    assert.equal(toast.noteText(), 'Paused. Click a number to go on.');
    assert.equal(toast.note().dataset['level'], 'info');
    assert.equal(toast.title(), '5 screenshots ready');
    t.timers.advance(2000);
    assert.equal(t.clipboard.writes.length, 0);
  });

  it('an untrusted paste does nothing', async () => {
    const t = setup();
    const toast = show(t, longSummary());
    await flush();
    t.win.dispatchEvent({ type: 'paste', isTrusted: false, clipboardData: { types: ['Files'] } });
    t.timers.advance(2000);
    assert.equal(t.clipboard.writes.length, 0);
    assert.deepEqual(toast.states(), ['clip', 'idle', 'idle', 'idle', 'idle']);
  });

  it('a second paste before the next one is there warns, and the warning stays in the note', async () => {
    const t = setup();
    const toast = show(t, longSummary());
    await flush();
    t.win.dispatch('paste', { clipboardData: { types: ['Files'] } });
    t.win.dispatch('paste', { clipboardData: { types: ['Files'] } });
    assert.equal(toast.noteText(), 'Screenshot 1 may be in twice. Remove one.');
    t.timers.advance(250);
    await flush();
    assert.equal(toast.title(), 'Screenshot 2 of 5 is on your clipboard');
    assert.ok(toast.noteText().startsWith('Screenshot 1 may be in twice. Remove one.'));
    assert.equal(toast.note().dataset['level'], 'error');
  });

  it('with the setting `pasteAdvance` off, a paste has no effect', async () => {
    const t = setup();
    const toast = show(t, longSummary(), 'copied', config({ settings: { pasteAdvance: false } }));
    await flush();
    t.win.dispatch('paste', { clipboardData: { types: ['Files'] } });
    t.timers.advance(2000);
    assert.equal(t.clipboard.writes.length, 0);
    assert.deepEqual(toast.states(), ['clip', 'idle', 'idle', 'idle', 'idle']);
  });

  it('a short toast has no paste listener at all', () => {
    const t = setup();
    show(t, summary());
    assert.equal(t.win.listenerCount('paste'), 0);
    assert.equal(t.win.listenerCount('copy'), 0);
  });
});

describe('toast.js: Save', () => {
  /** @param {Record<string, unknown>} save @param {boolean} [opened] */
  const saved = (save, opened = false) => () => ({ ok: true, save, opened });

  it('Save sends page/save and never says Saved for zero files', async () => {
    /** @type {(value: unknown) => void} */
    let answer = () => {};
    const t = setup({
      [MSG.PAGE_SAVE]: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    });
    const toast = show(t, longSummary(), 'skipped');
    assert.ok(!toast.text().includes('Saved'), 'nothing was saved: the word is not there');
    toast.button('Save').dispatch('click');
    assert.deepEqual(t.sent, [
      { v: PROTOCOL_VERSION, target: TARGET.SW, type: MSG.PAGE_SAVE, sessionId: SESSION },
    ]);
    assert.equal(textOf(toast.button('Saving…')), 'Saving…');
    toast.button('Saving…').dispatch('click'); // a second press is ignored
    assert.equal(t.sent.length, 1);

    // A reply that names a place but wrote no file is not a save.
    answer({ ok: true, save: { location: 'downloads', label: 'Downloads/Spool', files: 0, needsPermission: false }, opened: false });
    await flush();
    assert.ok(!toast.text().includes('Saved'), 'zero files: never "Saved"');
    assert.equal(toast.caption(), '5 AI screenshots · 1,500 × 9,000 px');
    assert.equal(toast.noteText(), 'Not saved. Try again.');
    assert.equal(toast.button('Save').disabled, false, 'the button stays');
    assert.equal(toast.shows('Show in folder'), false);
  });

  it('a save that wrote the files: the caption says where, and the button says "Saved" and is off', async () => {
    const t = setup({ [MSG.PAGE_SAVE]: saved(IN_DOWNLOADS) });
    const toast = show(t, longSummary(), 'skipped');
    toast.button('Save').dispatch('click');
    await flush();
    assert.equal(toast.caption(), '5 AI screenshots · 1,500 × 9,000 px · Saved to Downloads › Spool');
    assert.equal(toast.button('Saved').disabled, true);
    assert.equal(toast.noteText(), '');
    assert.ok(toast.shows('Show in folder'), 'the browser can reveal a file that it downloaded');
    toast.button('Saved').dispatch('click');
    assert.equal(sentOf(t, MSG.PAGE_SAVE).length, 1);

    const folder = setup({ [MSG.PAGE_SAVE]: saved(IN_FOLDER) });
    const short = show(folder, summary());
    short.button('Save').dispatch('click');
    await flush();
    assert.equal(short.caption(), '1,500 × 2,210 px · Saved to Pictures › Screenshots');
    assert.equal(short.shows('Show in folder'), false, 'not for a folder that the user picked');
  });

  it('the chosen folder needs a click: the worker opened the capture page, and the toast says so', async () => {
    const needs = { location: 'none', label: 'Not saved', files: 0, needsPermission: true, folderLabel: 'Pictures/Screenshots' };
    const t = setup({ [MSG.PAGE_SAVE]: saved(needs, true) });
    const toast = show(t, longSummary(), 'skipped');
    toast.button('Save').dispatch('click');
    await flush();
    assert.equal(
      toast.noteText(),
      'Chrome needs one click to save to Pictures › Screenshots. Finish it in the tab that opened.',
    );
    assert.equal(toast.note().dataset['level'], 'warn', 'news, not a failure');
    assert.equal(textOf(toast.button('Save')), 'Save');
    assert.equal(toast.button('Save').disabled, false);
    assert.ok(!toast.text().includes('Saved'));

    const gone = { location: 'none', label: 'Not saved', files: 0, needsPermission: false, folderMissing: true, folderLabel: 'Pictures/Screenshots' };
    const missing = setup({ [MSG.PAGE_SAVE]: saved(gone, true) });
    const other = show(missing, longSummary(), 'skipped');
    other.button('Save').dispatch('click');
    await flush();
    assert.equal(other.noteText(), 'Pictures › Screenshots is missing. Choose a folder in the tab that opened.');
  });

  it('a folder that needs a click when the worker could not open the page: the note says what is wrong', async () => {
    const needs = { location: 'none', label: 'Not saved', files: 0, needsPermission: true, folderLabel: 'Shots' };
    const t = setup({ [MSG.PAGE_SAVE]: saved(needs, false) });
    const toast = show(t, summary());
    toast.button('Save').dispatch('click');
    await flush();
    assert.equal(toast.noteText(), 'Not saved: Shots needs your permission.');
    assert.equal(toast.note().dataset['level'], 'error');
  });

  it('a save that failed: the error, and how many files when some were written', async () => {
    const failed = { location: 'none', label: 'Not saved', files: 0, needsPermission: false, error: 'The disk is full.' };
    const t = setup({ [MSG.PAGE_SAVE]: saved(failed) });
    const toast = show(t, longSummary(), 'skipped');
    toast.button('Save').dispatch('click');
    await flush();
    assert.equal(toast.noteText(), 'Not saved: The disk is full.');
    assert.equal(toast.button('Save').disabled, false);

    const partial = { location: 'downloads', label: 'Downloads/Spool', files: 4, failed: 2, needsPermission: false, error: 'The disk is full.' };
    const some = setup({ [MSG.PAGE_SAVE]: saved(partial) });
    const other = show(some, longSummary(), 'skipped');
    other.button('Save').dispatch('click');
    await flush();
    assert.equal(other.noteText(), "2 of 6 files didn't save. The disk is full.");
    assert.ok(!other.text().includes('Saved to'), 'not every file is there');
    assert.equal(textOf(other.button('Save')), 'Save');
  });

  it('an error reply (no handler yet: E_BAD_MESSAGE) shows its message, and the button stays', async () => {
    const t = setup({
      [MSG.PAGE_SAVE]: () => ({ ok: false, error: { code: ERR.BAD_MESSAGE, message: 'Unknown message.' } }),
    });
    const toast = show(t, summary());
    toast.button('Save').dispatch('click');
    await flush();
    assert.equal(toast.noteText(), 'Unknown message.');
    assert.equal(toast.note().dataset['level'], 'error');
    assert.equal(textOf(toast.button('Save')), 'Save');
    // A second try is a new request.
    toast.button('Save').dispatch('click');
    assert.equal(sentOf(t, MSG.PAGE_SAVE).length, 2);
  });

  it('an untrusted click on Save does nothing', () => {
    const t = setup();
    const toast = show(t, summary());
    toast.button('Save').dispatchEvent({ type: 'click', isTrusted: false });
    assert.equal(t.sent.length, 0);
  });

  it('a short toast waits while the save runs, and then gives 6 s to read the answer', async () => {
    /** @type {(value: unknown) => void} */
    let answer = () => {};
    const t = setup({
      [MSG.PAGE_SAVE]: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    });
    const toast = show(t, summary());
    t.timers.advance(5000);
    toast.button('Save').dispatch('click');
    t.timers.advance(60_000);
    assert.equal(t.hosts().length, 1, 'it does not hide under a running save');
    answer({ ok: true, save: IN_DOWNLOADS, opened: false });
    await flush();
    t.timers.advance(5900);
    assert.equal(t.hosts().length, 1);
    t.timers.advance(400);
    assert.equal(t.hosts().length, 0);
  });
});

describe('toast.js: what finish saved (the setting `autoSave`)', () => {
  const AUTO = config({ settings: { autoSave: true } });

  it('auto-save off and nothing saved: no save text, and the button Save', () => {
    const t = setup();
    const toast = show(t, longSummary(), 'copied', config({ settings: { autoSave: false } }));
    assert.equal(toast.caption(), '5 AI screenshots · 1,500 × 9,000 px');
    assert.equal(toast.problem(), '');
    assert.equal(toast.button('Save').className, 'btn');
    assert.ok(!/saved/i.test(toast.text()));
  });

  it('a save that wrote the files shows "Saved to <place>", and needs no Save button', () => {
    const t = setup();
    const long = show(t, longSummary({ save: IN_FOLDER }), 'copied', AUTO);
    assert.equal(long.caption(), '5 AI screenshots · 1,500 × 9,000 px · Saved to Pictures › Screenshots');
    assert.equal(long.shows('Save'), false);
    assert.equal(long.problem(), '');
    assert.equal(long.shows('Show in folder'), false);
    const short = show(t, summary({ save: IN_DOWNLOADS }), 'copied', AUTO);
    assert.equal(short.caption(), '1,500 × 2,210 px · Saved to Downloads › Spool');
    assert.ok(short.shows('Show in folder'));
  });

  it('the folder needs permission: a warning, and Save is the main button', async () => {
    const t = setup({ [MSG.PAGE_SAVE]: () => ({ ok: true, save: IN_FOLDER, opened: false }) });
    const needs = { location: 'none', label: 'Not saved', files: 0, needsPermission: true, folderLabel: 'Pictures/Screenshots' };
    const toast = show(t, longSummary({ save: needs }), 'copied', AUTO);
    assert.equal(toast.problem(), 'Not saved: Pictures › Screenshots needs your permission.');
    assert.equal(toast.button('Save').className, 'btn primary');
    assert.equal(toast.caption(), '5 AI screenshots · 1,500 × 9,000 px', 'the block says it');
    assert.ok(!toast.text().includes('Saved'));
    assert.ok(!toast.text().includes('Downloads'), 'a chosen folder never falls back to Downloads');
    // The same Save as everywhere.
    toast.button('Save').dispatch('click');
    assert.equal(toast.problem(), '', 'the warning ends with the press');
    await flush();
    assert.deepEqual(sentOf(t, MSG.PAGE_SAVE), [
      { v: PROTOCOL_VERSION, target: TARGET.SW, type: MSG.PAGE_SAVE, sessionId: SESSION },
    ]);
    assert.equal(toast.caption(), '5 AI screenshots · 1,500 × 9,000 px · Saved to Pictures › Screenshots');
  });

  it('the folder is missing, and a save that failed', () => {
    const t = setup();
    const gone = { location: 'none', label: 'Not saved', files: 0, needsPermission: false, folderMissing: true, folderLabel: 'Pictures/Screenshots' };
    assert.equal(show(t, summary({ save: gone }), 'copied', AUTO).problem(), 'Not saved: Pictures › Screenshots is missing.');
    const failed = { location: 'none', label: 'Not saved', files: 0, needsPermission: false, error: 'The disk is full.' };
    const toast = show(t, summary({ save: failed }), 'copied', AUTO);
    assert.equal(toast.problem(), 'Not saved: The disk is full.');
    assert.equal(toast.button('Save').className, 'btn primary');
    const bare = { location: 'none', label: 'Not saved', files: 0, needsPermission: true };
    assert.equal(show(t, summary({ save: bare }), 'copied', AUTO).problem(), 'Not saved: Your folder needs your permission.');
  });

  it('some files did not save: how many, the error, and never "Saved to"', () => {
    const t = setup();
    const partial = { location: 'downloads', label: 'Downloads/Spool', files: 4, failed: 2, needsPermission: false, error: 'The disk is full.' };
    const toast = show(t, longSummary({ save: partial }), 'copied', AUTO);
    assert.equal(toast.problem(), "2 of 6 files didn't save. The disk is full.");
    assert.ok(!toast.text().includes('Saved to'));
    assert.ok(toast.shows('Save'));
    assert.ok(toast.shows('Show in folder'), 'the files that did save are in Downloads');
    const unknown = { ...partial, failed: undefined };
    assert.equal(show(t, summary({ save: unknown }), 'copied', AUTO).problem(), "Some files didn't save. The disk is full.");
  });

  it('auto-save on and nothing written, with no reason given: "Not saved"', () => {
    const t = setup();
    const toast = show(t, summary(), 'copied', AUTO);
    assert.equal(toast.caption(), '1,500 × 2,210 px · Not saved');
    assert.ok(toast.shows('Save'));
  });

  it('never the word "Saved" when no file was written, whatever the reply says', () => {
    const t = setup();
    const saves = [
      NOT_SAVED,
      { location: 'downloads', label: 'Downloads/Spool', files: 0, needsPermission: false },
      { location: 'folder', label: 'Pictures', files: 0, needsPermission: true, folderLabel: 'Pictures' },
      { location: 'none', label: 'Saved', files: 3, needsPermission: false },
      { location: 'downloads', label: 'Downloads/Spool', files: 'many', needsPermission: false },
      undefined,
      null,
      'Saved',
    ];
    for (const save of saves) {
      for (const copy of /** @type {const} */ (['pending', 'copied', 'failed', 'skipped'])) {
        for (const cfg of [config(), AUTO]) {
          for (const info of [summary({ save }), longSummary({ save })]) {
            const toast = show(t, info, copy, cfg);
            // "Not saved" is fine: the word with a capital is the claim that must not be made.
            assert.equal(toast.text().includes('Saved'), false, JSON.stringify({ save, copy }));
          }
        }
      }
    }
  });

  it('the first-save question, Reconnect and Change are gone, and Settings is never opened', async () => {
    const t = setup();
    const asking = { location: 'downloads', label: 'Downloads/Spool', files: 6, needsPermission: true, askFolder: true, folderLabel: 'Pictures' };
    for (const info of [summary({ save: asking }), longSummary({ save: asking, teach: true })]) {
      const toast = show(t, info, 'copied', AUTO);
      const labels = findAll(toast.root, (e) => e.tagName === 'BUTTON').map((b) => textOf(b).trim());
      for (const gone of ['Set up', 'Not now', 'Reconnect', 'Change']) assert.ok(!labels.includes(gone), gone);
      assert.ok(!/Reconnect|Save to Pictures|this time/.test(toast.text()));
      for (const b of findAll(toast.root, (e) => e.tagName === 'BUTTON' && !e.disabled)) {
        if (b.attributes.get('aria-label') !== 'Close (Esc)') b.dispatch('click');
      }
      await flush();
    }
    assert.equal(t.sent.some((/** @type {any} */ m) => m.type === 'page/open-options'), false);
  });
});

describe('toast.js: Show in folder', () => {
  it('a click sends page/show-in-folder with the session ID, and the toast stays', async () => {
    const t = setup();
    const toast = show(t, summary({ save: IN_DOWNLOADS }));
    toast.button('Show in folder').dispatch('click');
    await flush();
    assert.deepEqual(t.sent, [
      { v: PROTOCOL_VERSION, target: TARGET.SW, type: MSG.PAGE_SHOW_IN_FOLDER, sessionId: SESSION },
    ]);
    assert.equal(t.hosts().length, 1);
    assert.equal(toast.noteText(), '');
  });

  it('shows the message of the worker when it cannot reveal the files', async () => {
    const t = setup({
      [MSG.PAGE_SHOW_IN_FOLDER]: () => ({ ok: false, error: { code: ERR.INTERNAL, message: 'The file was moved.' } }),
    });
    const toast = show(t, longSummary({ save: IN_DOWNLOADS }));
    toast.button('Show in folder').dispatch('click');
    await flush();
    assert.equal(toast.noteText(), 'The file was moved.');
  });

  it('a click that is not trusted does nothing', () => {
    const t = setup();
    const toast = show(t, summary({ save: IN_DOWNLOADS }));
    toast.button('Show in folder').dispatchEvent({ type: 'click', isTrusted: false });
    assert.equal(t.sent.length, 0);
  });
});

describe('toast.js: countdown of a short toast', () => {
  it('hides after 6 s, with a short closing animation', () => {
    const t = setup();
    const toast = show(t, summary());
    assert.equal(toast.root.dataset['timing'], '');
    t.timers.advance(5999);
    assert.equal(t.hosts().length, 1);
    t.timers.advance(1);
    assert.equal(toast.root.dataset['closing'], '');
    assert.equal(t.hosts().length, 1, 'still there while it fades');
    t.timers.advance(167);
    assert.equal(t.hosts().length, 0);
  });

  it('does not count while the copy is pending, and starts when it ends', () => {
    const t = setup();
    const toast = show(t, summary(), 'pending');
    t.timers.advance(20_000);
    assert.equal(t.hosts().length, 1);
    toast.handle?.setCopy('copied');
    t.timers.advance(6200);
    assert.equal(t.hosts().length, 0);
  });

  it('hover and focus hold it, and it goes on with the time that was left', () => {
    const t = setup();
    const toast = show(t, summary());
    t.timers.advance(4000);
    toast.card.dispatch('pointerenter');
    assert.equal(toast.root.dataset['paused'], '');
    t.timers.advance(60_000);
    assert.equal(t.hosts().length, 1);
    toast.card.dispatch('pointerleave');
    assert.equal(toast.root.dataset['paused'], undefined);
    t.timers.advance(1999);
    assert.equal(toast.root.dataset['closing'], undefined);
    t.timers.advance(1);
    assert.equal(toast.root.dataset['closing'], '');

    const other = show(t, summary());
    other.card.dispatch('focusin');
    t.timers.advance(60_000);
    assert.equal(t.hosts().length, 1);
    other.card.dispatch('focusout');
    t.timers.advance(6200);
    assert.equal(t.hosts().length, 0);
  });

  it('a tab that is not shown holds it: the toast is still there when the user comes back', () => {
    const t = setup();
    const toast = show(t, summary());
    t.timers.advance(2000);
    t.page.visibility = 'hidden';
    t.doc.dispatch('visibilitychange');
    assert.equal(toast.root.dataset['paused'], '');
    t.timers.advance(10 * 60 * 1000);
    assert.equal(t.hosts().length, 1, 'no countdown in a hidden tab');
    t.page.visibility = 'visible';
    t.doc.dispatch('visibilitychange');
    t.timers.advance(3999);
    assert.equal(toast.root.dataset['closing'], undefined, 'it goes on with the 4 s that were left');
    t.timers.advance(1);
    assert.equal(toast.root.dataset['closing'], '');
  });

  it('a toast that appears in a hidden tab does not count until the tab is shown', () => {
    const t = setup();
    t.page.visibility = 'hidden';
    show(t, summary());
    t.timers.advance(60_000);
    assert.equal(t.hosts().length, 1);
    t.page.visibility = 'visible';
    t.doc.dispatch('visibilitychange');
    t.timers.advance(6200);
    assert.equal(t.hosts().length, 0);
  });

  it('a fake visibility event or a fake pointer does not hold it', () => {
    const t = setup();
    const toast = show(t, summary());
    toast.card.dispatchEvent({ type: 'pointerenter', isTrusted: false });
    t.page.visibility = 'hidden';
    t.doc.dispatchEvent({ type: 'visibilitychange', isTrusted: false });
    t.page.visibility = 'visible';
    t.timers.advance(6200);
    assert.equal(t.hosts().length, 0);
  });
});

describe('toast.js: Esc, close and show again', () => {
  it('Esc closes a short toast and the page does not get that key', () => {
    const t = setup();
    show(t, summary());
    const event = t.win.dispatch('keydown', { key: 'Escape' });
    assert.equal(event.defaultPrevented, true);
    assert.equal(event.immediatelyStopped, true);
    t.timers.advance(200);
    assert.equal(t.hosts().length, 0);
  });

  it('Esc with the pointer outside a long toast reaches the page, and the toast stays', () => {
    const t = setup();
    show(t, longSummary());
    const event = t.win.dispatch('keydown', { key: 'Escape' });
    assert.equal(event.defaultPrevented, false, 'a chat stops its answer with Esc');
    assert.equal(event.propagationStopped, false);
    t.timers.advance(1000);
    assert.equal(t.hosts().length, 1);
  });

  it('Esc closes a long toast while the pointer is over it or the focus is inside it', () => {
    const t = setup();
    const toast = show(t, longSummary());
    toast.card.dispatch('pointerenter');
    const event = t.win.dispatch('keydown', { key: 'Escape' });
    assert.equal(event.defaultPrevented, true);
    t.timers.advance(200);
    assert.equal(t.hosts().length, 0);

    const other = show(t, longSummary());
    /** @type {any} */ (other.host).shadow.activeElement = other.chip(1);
    t.win.dispatch('keydown', { key: 'Escape' });
    t.timers.advance(200);
    assert.equal(t.hosts().length, 0);
  });

  it('a fake Escape, other keys and Esc with a modifier do nothing', () => {
    const t = setup();
    show(t, summary());
    t.win.dispatchEvent({ type: 'keydown', key: 'Escape', isTrusted: false });
    t.win.dispatch('keydown', { key: 'Enter' });
    t.win.dispatch('keydown', { key: 'Escape', ctrlKey: true });
    t.timers.advance(1000);
    assert.equal(t.hosts().length, 1);
  });

  it('the close button closes it, short and long', () => {
    const t = setup();
    for (const info of [summary(), longSummary()]) {
      const toast = show(t, info);
      toast.button('Close (Esc)').dispatch('click');
      t.timers.advance(200);
      assert.equal(t.hosts().length, 0);
    }
  });

  it('a new toast replaces the old one at once; dismiss() closes the current one', () => {
    const t = setup();
    show(t, longSummary());
    show(t, summary());
    assert.equal(t.hosts().length, 1, 'a new capture closes a long toast');
    assert.equal(t.win.listenerCount('paste'), 0, 'and its listeners are gone');
    t.ns.toast.dismiss();
    t.timers.advance(200);
    assert.equal(t.hosts().length, 0);
    t.ns.toast.dismiss(); // nothing to close: no error
  });

  it('a long toast that closes leaves no timer and no listener', async () => {
    const t = setup();
    const toast = show(t, longSummary());
    await flush();
    t.win.dispatch('paste', { clipboardData: { types: ['Files'] } }); // the next write waits 250 ms
    toast.button('Close (Esc)').dispatch('click');
    t.timers.advance(200);
    assert.equal(t.hosts().length, 0);
    assert.equal(t.timers.pending, 0);
    for (const type of ['keydown', 'paste', 'copy', 'cut']) assert.equal(t.win.listenerCount(type), 0, type);
    assert.equal(t.doc.listenerCount('visibilitychange'), 0);
    t.timers.advance(1000);
    assert.equal(t.clipboard.writes.length, 0, 'nothing is written after the close');
  });

  it('the handle is safe after the toast closed', () => {
    const t = setup();
    const toast = show(t, summary(), 'pending');
    toast.handle?.close();
    t.timers.advance(200);
    toast.handle?.setCopy('copied');
    toast.handle?.close();
    assert.equal(t.hosts().length, 0);
  });

  it('does not show for a summary without a session', () => {
    const t = setup();
    assert.equal(t.ns.toast.show({ config: config(), summary: summary({ sessionId: '' }), copy: 'copied' }), null);
    assert.equal(t.ns.toast.show({ config: config(), summary: null, copy: 'copied' }), null);
    assert.equal(t.hosts().length, 0);
  });

  it('closes when the extension is reloaded (nobody can use the buttons then)', () => {
    const t = setup();
    show(t, longSummary());
    t.extension.id = undefined;
    t.timers.advance(1000);
    assert.equal(t.hosts().length, 0);
  });
});

describe('toast.js: what the page can see and do', () => {
  it('the host has no attribute but the popover, and the content is a closed shadow root', () => {
    const t = setup();
    const toast = show(t, longSummary());
    const host = /** @type {FakePopoverElement} */ (toast.host);
    assert.equal(host.attributes.size, 0);
    assert.equal(host.className, '');
    assert.equal(host.id, '');
    assert.equal(host.popover, 'manual');
    assert.equal(host.shadowRoot, null, 'closed: the page cannot reach the content');
  });

  it('text of the capture is text only: markup in a folder name or an error stays text', () => {
    const t = setup();
    const evil = '<img src=x onerror=alert(1)>';
    const toast = show(
      t,
      longSummary({
        save: { location: 'none', label: evil, files: 0, needsPermission: true, folderLabel: evil, error: evil },
        warnings: [evil],
      }),
      'failed',
      config({ settings: { autoSave: true } }),
    );
    toast.handle?.setCopy('failed', evil);
    assert.ok(toast.text().includes(evil));
    assert.ok(!t.createdTags.includes('img'));
    assert.ok(!t.createdTags.includes('script'));
  });

  it('never takes the focus', () => {
    const t = setup();
    show(t, longSummary());
    for (const el of t.created) assert.equal(el.focusCalls, 0);
  });

  it('keeps a press on the toast from moving the focus away from the page', () => {
    const t = setup();
    const toast = show(t, summary());
    const event = toast.card.dispatch('mousedown');
    assert.equal(event.defaultPrevented, true);
  });

  it('survives a toast with odd values (no tiles field, no save field, no settings)', () => {
    const t = setup();
    const toast = show(t, summary({ tileCount: undefined, save: undefined, widthPx: 'x', heightPx: null, warnings: 'no' }));
    assert.equal(toast.caption(), '0 × 0 px');
    assert.equal(toast.chips().length, 0);
    assert.equal(t.consoleErrors.length, 0);
  });
});
