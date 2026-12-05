// @ts-check
/**
 * Tests for the numbered copy buttons of the capture page (src/result/tray-model.js): chip states,
 * the clipboard queue, the keys, the line under the chips, and "copy the next one when I come
 * back" (docs/contracts.md section 6.2).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  CANCELLED,
  RETURN_GUARD_MS,
  chipName,
  copyFailureReason,
  createCopyQueue,
  createReturnCopier,
  createTray,
  documentTitle,
  expiredText,
  keyAction,
  nextStepLine,
  pastEndNotice,
  planAction,
  replacedPageText,
  returnCopyTarget,
} from '../../src/result/tray-model.js';

/** The default keys of the two commands (the page reads the real ones from the browser). */
const DEFAULT_KEYS = Object.freeze({ start: 'Alt+Shift+S', insert: 'Alt+Shift+V' });

/** @typedef {import('../../src/result/tray-model.js').QueueEvent} QueueEvent */

describe('tray-model: no export that nothing calls', () => {
  it('has no DEFAULT_KEYS: the page reads the keys from the browser', async () => {
    const model = await import('../../src/result/tray-model.js');
    assert.equal('DEFAULT_KEYS' in model, false);
  });
});
/** @typedef {import('../../src/result/tray-model.js').CopyTarget} CopyTarget */
/** @typedef {import('../../src/result/tray-model.js').Tray} Tray */

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** @template T */
function deferred() {
  /** @type {(value: T) => void} */
  let resolve = () => {};
  /** @type {(reason: unknown) => void} */
  let reject = () => {};
  /** @type {Promise<T>} */
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** A key event with no modifier. @param {string} key */
const press = (key) => ({ key });

/**
 * A tray with its queue, wired like result.js: queue events change the chips. `write` is a fake
 * clipboard: it waits for the image and records it. Images load at once unless `slow` holds them.
 * @param {number} count
 * @param {{ slow?: Set<CopyTarget>, refuse?: (target: CopyTarget) => unknown }} [options]
 */
function setup(count, options = {}) {
  const tray = createTray(count);
  /** @type {QueueEvent[]} */
  const events = [];
  /** @type {string[]} What landed on the clipboard, in order. */
  const clipboard = [];
  /** @type {Map<CopyTarget, ReturnType<typeof deferred<Blob>>>} */
  const held = new Map();
  /** @type {CopyTarget[]} */
  const writes = [];
  /** @type {CopyTarget | null} */
  let writing = null;
  const queue = createCopyQueue({
    write: (image) => {
      const target = /** @type {CopyTarget} */ (writing);
      writes.push(target);
      return image.then(async (blob) => {
        const refusal = options.refuse?.(target);
        if (refusal) throw refusal;
        clipboard.push(await blob.text());
      });
    },
    load: (target) => {
      if (options.slow?.has(target)) {
        const d = deferred();
        held.set(target, /** @type {any} */ (d));
        return /** @type {Promise<Blob>} */ (d.promise);
      }
      return Promise.resolve(new Blob([String(target)]));
    },
    onEvent: (event) => {
      events.push(event);
      const what = event.target;
      // The queue reports the start just before it calls `write`.
      if (event.type === 'start') writing = what;
      if (typeof what !== 'number') {
        if (event.type === 'copied') tray.fullCopied();
        return;
      }
      if (event.type === 'start' || event.type === 'queued') tray.loading(what);
      else if (event.type === 'cancelled') tray.cancelled(what);
      else if (event.type === 'copied') tray.copied(what);
      else if (event.type === 'failed') tray.failed(what, 'Could not copy. Try again.');
    },
  });
  /** @param {CopyTarget} target */
  const release = (target) => held.get(target)?.resolve(new Blob([String(target)]));
  return { tray, queue, events, clipboard, writes, release };
}

/** @param {Tray} tray */
const states = (tray) => Array.from({ length: tray.count }, (_, i) => tray.chip(i).state);

describe('keys', () => {
  it('digit keys copy that screenshot and Space copies the next', async () => {
    const { tray, queue, clipboard } = setup(5);
    const digit = keyAction(press('3'), 'other', { window: true });
    assert.deepEqual(digit, { type: 'copy', index: 2 });
    const first = planAction(/** @type {any} */ (digit), tray, { blocksNext: false });
    assert.deepEqual(first, { type: 'copy', target: 2 });
    queue.request(2, 'key');
    await flush();
    assert.equal(tray.onClipboard, 2);

    const space = keyAction(press(' '), 'other', { window: true });
    assert.deepEqual(space, { type: 'next' });
    assert.deepEqual(planAction(/** @type {any} */ (space), tray, { blocksNext: false }), { type: 'copy', target: 3 });
    queue.request(3, 'key');
    await flush();
    assert.equal(tray.onClipboard, 3);
    assert.deepEqual(clipboard, ['2', '3']);

    // Enter and → copy the next one too; ← the previous one.
    assert.deepEqual(keyAction(press('Enter'), 'other', { window: false }), { type: 'next' });
    assert.deepEqual(keyAction(press('ArrowRight'), 'chip', { window: false }), { type: 'next' });
    assert.deepEqual(keyAction(press('ArrowLeft'), 'other', { window: false }), { type: 'previous' });
    assert.deepEqual(planAction({ type: 'previous' }, tray, { blocksNext: false }), { type: 'copy', target: 2 });
  });

  it('Space copies screenshot 1 when none was copied, and 0 is screenshot 10', () => {
    const tray = createTray(12);
    assert.deepEqual(planAction({ type: 'next' }, tray, { blocksNext: false }), { type: 'copy', target: 0 });
    assert.equal(planAction({ type: 'previous' }, tray, { blocksNext: false }), null);
    assert.deepEqual(keyAction(press('0'), 'other', { window: true }), { type: 'copy', index: 9 });
    assert.deepEqual(keyAction(press('1'), 'button', { window: true }), { type: 'copy', index: 0 });
    assert.deepEqual(keyAction(press('9'), 'chip', { window: true }), { type: 'copy', index: 8 });
  });

  it('a digit for a screenshot that does not exist does nothing', () => {
    const tray = createTray(4);
    const action = keyAction(press('7'), 'other', { window: true });
    assert.equal(planAction(/** @type {any} */ (action), tray, { blocksNext: false }), null);
    assert.equal(planAction({ type: 'copy', index: 9 }, createTray(9), { blocksNext: false }), null);
    assert.deepEqual(planAction({ type: 'copy', index: 9 }, createTray(10), { blocksNext: false }), {
      type: 'copy',
      target: 9,
    });
  });

  it('Space after the last one says "All N copied." and copies nothing', () => {
    const tray = createTray(3);
    for (const i of [0, 1, 2]) tray.copied(i);
    assert.deepEqual(planAction({ type: 'next' }, tray, { blocksNext: false }), {
      type: 'notice',
      text: 'All 3 copied.',
    });
    // The last one, but not all of them: it says so.
    const partial = createTray(3);
    partial.copied(2);
    assert.equal(pastEndNotice(partial), 'Screenshot 3 is the last one. Press a number to copy another.');
  });

  it('F copies the full image, S saves, Esc closes only the small window', () => {
    assert.deepEqual(keyAction(press('f'), 'other', { window: false }), { type: 'full' });
    assert.deepEqual(keyAction(press('F'), 'button', { window: false }), { type: 'full' });
    assert.deepEqual(keyAction(press('s'), 'chip', { window: true }), { type: 'save' });
    assert.deepEqual(keyAction(press('Escape'), 'other', { window: true }), { type: 'close' });
    assert.equal(keyAction(press('Escape'), 'other', { window: false }), null);
    const tray = createTray(2);
    assert.deepEqual(planAction({ type: 'full' }, tray, { blocksNext: false }), { type: 'copy', target: 'full' });
    assert.deepEqual(planAction({ type: 'save' }, tray, { blocksNext: false }), { type: 'save' });
    assert.deepEqual(planAction({ type: 'close' }, tray, { blocksNext: false }), { type: 'close' });
  });

  it('no key acts with a modifier, on repeat, while composing, or in a form control', () => {
    for (const mod of ['ctrlKey', 'altKey', 'shiftKey', 'metaKey']) {
      assert.equal(keyAction({ key: '3', [mod]: true }, 'other', { window: true }), null, mod);
    }
    assert.equal(keyAction({ key: ' ', repeat: true }, 'other', { window: true }), null);
    assert.equal(keyAction({ key: '2', isComposing: true }, 'other', { window: true }), null);
    for (const key of ['1', ' ', 'Enter', 'ArrowRight', 's', 'Escape']) {
      assert.equal(keyAction(press(key), 'form', { window: true }), null, key);
    }
    assert.equal(keyAction(press('x'), 'other', { window: true }), null);
  });

  it('Space and Enter press a focused button or chip; the arrows stay with the output tabs', () => {
    assert.equal(keyAction(press(' '), 'button', { window: false }), null);
    assert.equal(keyAction(press('Enter'), 'chip', { window: false }), null);
    assert.equal(keyAction(press('ArrowRight'), 'tab', { window: false }), null);
    assert.equal(keyAction(press('ArrowLeft'), 'tab', { window: false }), null);
    // Digits still work on a tab.
    assert.deepEqual(keyAction(press('2'), 'tab', { window: false }), { type: 'copy', index: 1 });
  });
});

describe('chips', () => {
  it('one chip is on the clipboard at a time', async () => {
    const { tray, queue } = setup(4);
    queue.request(0, 'key');
    await flush();
    assert.deepEqual(states(tray), ['clipboard', 'idle', 'idle', 'idle']);
    queue.request(2, 'click');
    await flush();
    assert.deepEqual(states(tray), ['copied', 'idle', 'clipboard', 'idle']);
    queue.request(1, 'key');
    await flush();
    assert.deepEqual(states(tray), ['copied', 'clipboard', 'copied', 'idle']);
    assert.equal(states(tray).filter((s) => s === 'clipboard').length, 1);
    // The full image takes the place of the screenshot: no chip is on the clipboard.
    queue.request('full', 'key');
    await flush();
    assert.deepEqual(states(tray), ['copied', 'copied', 'copied', 'idle']);
    assert.equal(tray.onClipboard, -1);
    assert.equal(tray.fullOnClipboard, true);
    // "next" counts from the last screenshot, not from the full image.
    assert.equal(tray.next(), 2);
  });

  it('a chip keeps its state for the life of the page and a failure says why', () => {
    const tray = createTray(3);
    tray.copied(0);
    tray.copied(1);
    tray.failed(2, 'A newer capture replaced this one.');
    assert.equal(chipName(0, tray.chip(0)), 'Screenshot 1 copied');
    assert.equal(chipName(1, tray.chip(1)), 'Screenshot 2 is on the clipboard');
    assert.equal(chipName(2, tray.chip(2)), 'Screenshot 3 was not copied: A newer capture replaced this one.');
    tray.loading(0);
    assert.equal(chipName(0, tray.chip(0)), 'Copying screenshot 1');
    tray.cancelled(0);
    assert.equal(tray.chip(0).state, 'copied', 'a dropped copy goes back to its earlier state');
    assert.equal(chipName(0, createTray(1).chip(0)), 'Copy screenshot 1');
    assert.throws(() => tray.chip(3), RangeError);
    assert.throws(() => createTray(0), RangeError);
  });

  it('a failed copy of the chip on the clipboard can be tried again with Space', () => {
    const tray = createTray(3);
    tray.copied(0);
    tray.failed(1, 'Could not copy screenshot 2. Try again.');
    assert.equal(tray.next(), 1, 'next is still the one that failed');
    assert.equal(
      nextStepLine(tray, { pending: null, lastSource: 'key', copyOnReturn: false }),
      'Screenshot 2 was not copied: Could not copy screenshot 2. Try again. Press Space to try again.',
    );
  });
});

describe('the clipboard queue', () => {
  it('calls the clipboard in the same turn as the request (the key press is still fresh)', () => {
    const { queue, writes } = setup(3);
    assert.equal(queue.request(1, 'key'), 'started');
    assert.deepEqual(writes, [1], 'write was called before any await');
  });

  it('a key while a copy waits for its image supersedes it: the browser writes only the newest', async () => {
    const { tray, queue, events, clipboard, release } = setup(5, { slow: new Set([3]) });
    assert.equal(queue.request(3, 'key'), 'started');
    await flush();
    assert.equal(tray.chip(3).state, 'loading', 'a screenshot that is still loading shows loading');
    assert.equal(queue.pending(), 3);
    assert.equal(queue.request(4, 'key'), 'queued');
    await flush();
    release(3);
    await flush();
    assert.deepEqual(clipboard, ['4']);
    assert.equal(tray.chip(3).state, 'idle');
    assert.equal(tray.onClipboard, 4);
    assert.deepEqual(
      events.map((e) => `${e.type} ${e.target}`),
      ['start 3', 'queued 4', 'cancelled 3', 'start 4', 'copied 4'],
    );
  });

  it('only the newest waiting request is kept', async () => {
    const { tray, queue, clipboard, release } = setup(6, { slow: new Set([0]) });
    queue.request(0, 'key');
    queue.request(1, 'key');
    queue.request(2, 'key');
    assert.equal(tray.chip(1).state, 'idle', 'the dropped waiting request goes back');
    await flush();
    release(0);
    await flush();
    assert.deepEqual(clipboard, ['2']);
    assert.equal(queue.busy(), false);
  });

  it('a running write is not cut: it lands, then the newer one', async () => {
    /** @type {ReturnType<typeof deferred<void>>} */
    const gate = deferred();
    const landed = /** @type {string[]} */ ([]);
    let n = 0;
    const queue = createCopyQueue({
      write: async (image) => {
        n += 1;
        const blob = await image;
        if (n === 1) await gate.promise;
        landed.push(await blob.text());
      },
      load: async (target) => new Blob([String(target)]),
      onEvent: () => {},
    });
    queue.request(0, 'key');
    await flush(); // the image of 0 is in the browser's hands now
    assert.equal(queue.request(1, 'key'), 'queued');
    gate.resolve();
    await flush();
    await flush();
    assert.deepEqual(landed, ['0', '1'], 'the clipboard ends with the newest');
  });

  it('a request for what is on its way does nothing', async () => {
    const { queue, events } = setup(3, { slow: new Set([1]) });
    queue.request(1, 'key');
    assert.equal(queue.request(1, 'key'), 'same');
    assert.equal(events.filter((e) => e.type === 'start').length, 1);
  });

  it('a dropped copy rejects its image with CANCELLED, so nothing is written', async () => {
    /** @type {unknown} */
    let reason = null;
    const queue = createCopyQueue({
      write: (image) => image.catch((error) => {
        reason = error;
        throw error;
      }),
      load: () => new Promise(() => {}),
      onEvent: () => {},
    });
    queue.request(0, 'key');
    queue.request(1, 'key');
    await flush();
    assert.equal(reason, CANCELLED);
  });

  it('a failed write is reported with its error, and the next request runs', async () => {
    const refusal = { name: 'NotAllowedError', message: 'Document is not focused.' };
    const { tray, queue, events } = setup(3, { refuse: (t) => (t === 0 ? refusal : null) });
    queue.request(0, 'key');
    await flush();
    const failed = events.find((e) => e.type === 'failed');
    assert.ok(failed && failed.type === 'failed');
    assert.equal(failed.error, refusal);
    assert.equal(tray.chip(0).state, 'failed');
    queue.request(1, 'key');
    await flush();
    assert.equal(tray.onClipboard, 1);
  });

  it('a write that throws at once is a failure, not a crash', async () => {
    /** @type {QueueEvent[]} */
    const events = [];
    const queue = createCopyQueue({
      write: () => {
        throw new TypeError('no clipboard');
      },
      load: async () => new Blob(['x']),
      onEvent: (e) => events.push(e),
    });
    queue.request(0, 'key');
    await flush();
    assert.deepEqual(events.map((e) => e.type), ['start', 'failed']);
  });
});

describe('the line under the chips and the title', () => {
  it('says what is on the clipboard and what Space does next', () => {
    const tray = createTray(12);
    const line = (/** @type {Partial<import('../../src/result/tray-model.js').LineInput>} */ input = {}) =>
      nextStepLine(tray, { pending: null, lastSource: null, copyOnReturn: false, ...input });
    assert.equal(line(), 'Press Space to copy screenshot 1.');
    assert.equal(line({ pending: 2 }), 'Copying screenshot 3…');
    assert.equal(line({ pending: 'full' }), 'Copying the full image…');
    tray.copied(2);
    assert.equal(line({ lastSource: 'key' }), 'Screenshot 3 is on the clipboard. Paste it, then press Space for 4.');
    assert.equal(
      line({ lastSource: 'key', copyOnReturn: true }),
      'Screenshot 3 is on the clipboard. Paste it; screenshot 4 is copied when you come back.',
    );
    tray.copied(3);
    assert.equal(
      line({ lastSource: 'focus', copyOnReturn: true }),
      'Screenshot 4 is on the clipboard: copied when you came back. Paste it; screenshot 5 is copied when you come back.',
    );
    assert.equal(line({ notice: 'All 12 copied.' }), 'All 12 copied.');
    tray.fullCopied();
    assert.equal(line(), 'The full image is on the clipboard. Press Space for screenshot 5.');
    assert.equal(
      nextStepLine(createTray(1), { pending: null, lastSource: null, copyOnReturn: false }),
      'Press Space to copy the screenshot.',
    );
  });

  it('at the last one: "All N copied." when every one was copied', () => {
    const tray = createTray(3);
    tray.copied(2);
    const input = { pending: null, lastSource: /** @type {const} */ ('key'), copyOnReturn: true };
    assert.equal(nextStepLine(tray, input), 'Screenshot 3 is on the clipboard. It is the last one.');
    tray.copied(0);
    tray.copied(1);
    tray.copied(2);
    assert.equal(nextStepLine(tray, input), 'Screenshot 3 is on the clipboard. All 3 copied.');
    tray.fullCopied();
    assert.equal(nextStepLine(tray, input), 'The full image is on the clipboard.');
  });

  it('the small window title says which one is on the clipboard (10+ screenshots too)', () => {
    const tray = createTray(12);
    assert.equal(documentTitle(tray, { window: true, title: 'Chat' }), 'Spool · 12 screenshots');
    assert.equal(documentTitle(createTray(1), { window: true, title: '' }), 'Spool · 1 screenshot');
    tray.copied(10);
    assert.equal(documentTitle(tray, { window: true, title: 'Chat' }), 'Spool · 11 of 12');
    assert.equal(documentTitle(tray, { window: false, title: 'Chat' }), '11 of 12 · Chat - Spool');
    tray.fullCopied();
    assert.equal(documentTitle(tray, { window: true, title: 'Chat' }), 'Spool · full image');
    assert.equal(documentTitle(createTray(2), { window: false, title: '' }), 'Capture - Spool');
  });
});

describe('texts with the real keys', () => {
  it('expired, replaced and the reasons of a failed copy', () => {
    assert.equal(expiredText(DEFAULT_KEYS), 'This capture has expired. Capture again with Alt+Shift+S.');
    assert.equal(expiredText({ start: '⌃⇧S', insert: '⌃⇧V' }), 'This capture has expired. Capture again with ⌃⇧S.');
    assert.equal(expiredText({ start: '', insert: '' }), 'This capture has expired. Capture again.');
    assert.equal(
      replacedPageText(DEFAULT_KEYS),
      'A newer capture replaced this one. Open it from its toast, or press Alt+Shift+V in a tab.',
    );
    assert.equal(replacedPageText({ start: '', insert: '' }), 'A newer capture replaced this one. Open it from its toast.');
    assert.equal(copyFailureReason({ code: 'E_CAPTURE_EXPIRED' }, 2, DEFAULT_KEYS), expiredText(DEFAULT_KEYS));
    assert.equal(copyFailureReason({ code: 'E_CAPTURE_REPLACED' }, 2, DEFAULT_KEYS), 'A newer capture replaced this one.');
    assert.equal(
      copyFailureReason({ code: 'E_SESSION_TOO_LARGE', message: 'This screenshot is too large to copy.' }, 2, DEFAULT_KEYS),
      'This screenshot is too large to copy.',
    );
    assert.equal(copyFailureReason({ code: 'E_BAD_MESSAGE', message: 'Unknown message.' }, 2, DEFAULT_KEYS), 'Could not copy screenshot 3. Try again.');
    assert.equal(copyFailureReason({}, 'full', DEFAULT_KEYS), 'Could not copy the full image. Try again.');
  });
});

describe('copy the next one when I come back', () => {
  /** @param {boolean} [enabled] */
  function make(enabled = true) {
    const copier = createReturnCopier({ enabled });
    const tray = createTray(3);
    /** Leaves the window and comes back: the screenshot to copy, or -1. */
    const roundTrip = (hasFocus = true, now = 0) => {
      copier.left();
      return returnCopyTarget(copier, tray, { hasFocus, now });
    };
    return { copier, tray, roundTrip };
  }

  it('copy on focus arms after the first copy and stops after the last', () => {
    const { copier, tray, roundTrip } = make();
    // Focus regained before anything was copied here: no write.
    assert.equal(roundTrip(), -1);
    assert.equal(copier.willCopy(), false);
    tray.copied(0);
    copier.arm();
    assert.equal(copier.willCopy(), true);
    assert.equal(roundTrip(), 1);
    tray.copied(1);
    assert.equal(roundTrip(), 2);
    tray.copied(2);
    // The last one is on the clipboard: nothing more.
    assert.equal(roundTrip(), -1);
  });

  it('one return gives one copy (focus and visibilitychange both fire), and only after leaving', () => {
    const { copier, tray } = make();
    tray.copied(0);
    copier.arm();
    // Focus without having left first: nothing.
    assert.equal(returnCopyTarget(copier, tray, { hasFocus: true, now: 0 }), -1);
    copier.left(); // blur
    copier.left(); // visibilitychange: hidden
    assert.equal(returnCopyTarget(copier, tray, { hasFocus: true, now: 0 }), 1); // focus
    assert.equal(returnCopyTarget(copier, tray, { hasFocus: true, now: 0 }), -1); // visible
  });

  it('a window that becomes visible without the focus is not a return', () => {
    const { copier, tray } = make();
    tray.copied(0);
    copier.arm();
    copier.left();
    assert.equal(returnCopyTarget(copier, tray, { hasFocus: false, now: 0 }), -1);
    // The focus comes later: that is the return.
    assert.equal(returnCopyTarget(copier, tray, { hasFocus: true, now: 0 }), 1);
  });

  it('a refused focus write turns the feature off', () => {
    const { copier, tray, roundTrip } = make();
    tray.copied(0);
    copier.arm();
    assert.equal(roundTrip(), 1);
    const refused = copier.failed({ name: 'NotAllowedError' }, { hasFocus: true });
    assert.equal(refused, true);
    assert.equal(copier.refused, true);
    assert.equal(copier.willCopy(), false);
    // Never again on this page: no retry loop.
    assert.equal(roundTrip(), -1);
    assert.equal(roundTrip(), -1);
    // The line no longer promises a copy on return.
    assert.equal(
      nextStepLine(tray, { pending: null, lastSource: 'key', copyOnReturn: copier.willCopy() }),
      'Screenshot 1 is on the clipboard. Paste it, then press Space for 2.',
    );
  });

  it('a write that failed because the focus left again is not a refusal: the next return tries', () => {
    const { copier, tray, roundTrip } = make();
    tray.copied(0);
    copier.arm();
    assert.equal(roundTrip(), 1);
    assert.equal(copier.failed({ name: 'NotAllowedError' }, { hasFocus: false }), false);
    assert.equal(copier.refused, false);
    assert.equal(returnCopyTarget(copier, tray, { hasFocus: true, now: 0 }), 1);
    // Another error with the focus is not a refusal either.
    assert.equal(copier.failed({ name: 'DataError' }, { hasFocus: true }), false);
    assert.equal(copier.refused, false);
  });

  it('off in the settings, held during a save, or handed to the small window: no copy', () => {
    const off = make(false);
    off.tray.copied(0);
    off.copier.arm();
    assert.equal(off.roundTrip(), -1);
    off.copier.setEnabled(true);
    assert.equal(off.roundTrip(), 1);

    const held = make();
    held.tray.copied(0);
    held.copier.arm();
    held.copier.hold(true); // the folder permission prompt takes the focus
    assert.equal(held.roundTrip(), -1);
    held.copier.hold(false);
    assert.equal(returnCopyTarget(held.copier, held.tray, { hasFocus: true, now: 0 }), -1, 'not away');
    assert.equal(held.roundTrip(), 1);

    const handed = make();
    handed.tray.copied(0);
    handed.copier.arm();
    handed.copier.disarm();
    assert.equal(handed.roundTrip(), -1);
  });

  it('Space right after a copy on return does not skip the screenshot it copied', () => {
    const { copier, tray, roundTrip } = make();
    tray.copied(0);
    copier.arm();
    assert.equal(roundTrip(true, 1000), 1);
    tray.copied(1);
    assert.equal(copier.blocksNext(1000 + RETURN_GUARD_MS - 1), true);
    assert.deepEqual(planAction({ type: 'next' }, tray, { blocksNext: true }), {
      type: 'notice',
      text: 'Screenshot 2 is already on the clipboard. Paste it first.',
    });
    assert.equal(copier.blocksNext(1000 + RETURN_GUARD_MS), false);
    // A failed copy on return does not block Space.
    assert.equal(roundTrip(true, 5000), 2);
    copier.failed({ name: 'DataError' }, { hasFocus: true });
    assert.equal(copier.blocksNext(5001), false);
  });
});
