// @ts-check
/**
 * Tests for the tray of src/page/ui-kit.js (`ui.createTray`): the numbered buttons that the toast
 * and the card of Alt+Shift+V share. One clipboard queue, the state of each chip for the life of
 * the card, the reasons of a failure, the fallback to the service worker, and paste-to-advance.
 * The script is a classic script in a node:vm context with the fake page of
 * test/helpers/fake-card-dom.js. Real clipboard and real pastes are covered by
 * e2e/shelf-composer.spec.js.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ERR, MSG, PROTOCOL_VERSION, TARGET } from '../../src/shared/protocol.js';
import { FakeElement, findAll, flush, setupCards, textOf } from '../helpers/fake-card-dom.js';

const SESSION = '11111111-1111-4111-8111-111111111111';

/** The PNG of an item, as base64: one byte that names the item (the full image is 99). */
const pngOf = (/** @type {number | 'full'} */ item) =>
  Buffer.from([item === 'full' ? 99 : item + 1]).toString('base64');

/** @template T @returns {{ promise: Promise<T>, resolve: (value: T) => void }} */
function deferred() {
  /** @type {(value: T) => void} */
  let resolve = () => {};
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise: /** @type {Promise<T>} */ (promise), resolve };
}

/**
 * A page with one card and one tray.
 * @param {{ count?: number, place?: 'toast' | 'shelf', advance?: boolean,
 *   ready?: () => boolean, config?: Record<string, unknown>,
 *   replies?: Record<string, (msg: any) => unknown> }} [options]
 */
function setup({ count = 5, place = 'toast', advance = true, ready, config: more, replies = {} } = {}) {
  const t = setupCards({
    files: ['src/page/ui-kit.js'],
    replies: {
      [MSG.PAGE_GET_TILE]: (msg) => ({ ok: true, pngBase64: pngOf(msg.index) }),
      [MSG.PAGE_GET_CLIPBOARD]: () => ({ ok: true, pngBase64: pngOf('full') }),
      [MSG.PAGE_CLIPBOARD_FALLBACK]: () => ({ ok: true, copied: false }),
      ...replies,
    },
  });
  const ui = t.ns.ui;
  const config = {
    protocolVersion: PROTOCOL_VERSION,
    sessionId: SESSION,
    msg: MSG,
    err: ERR,
    target: TARGET,
    ...more,
  };
  const card = ui.createCardHost('');
  /** @type {import('../../types/page-cards.js').TrayStatus[]} */
  const statuses = [];
  let changes = 0;
  /** @type {import('../../types/page-cards.js').Tray} */
  const tray = ui.createTray({
    card,
    config,
    count,
    place,
    load: (/** @type {number | 'full'} */ item) =>
      item === 'full'
        ? ui.send(config, 'PAGE_GET_CLIPBOARD', { sessionId: SESSION })
        : ui.send(config, 'PAGE_GET_TILE', { sessionId: SESSION, index: item }),
    fallback: (/** @type {number | 'full'} */ item) =>
      ui.send(config, 'PAGE_CLIPBOARD_FALLBACK', { sessionId: SESSION, item }),
    ready,
    advance,
    // A copy: an object of the page's realm does not compare with one of the test's.
    onStatus: (/** @type {any} */ status) => statuses.push(JSON.parse(JSON.stringify(status))),
    onChange: () => {
      changes += 1;
    },
  });
  const element = /** @type {FakeElement} */ (/** @type {unknown} */ (tray.element));
  const chips = () => findAll(element, (e) => e.className === 'chip');
  const chip = (/** @type {number} */ n) => /** @type {FakeElement} */ (chips()[n - 1]);
  return {
    ...t,
    ui,
    card,
    tray,
    element,
    statuses,
    changes: () => changes,
    chips,
    chip,
    /** The accessible names of the chips. */
    names: () => chips().map((c) => c.attributes.get('aria-label')),
    states: () => chips().map((c) => c.dataset['state']),
    /** A trusted click on chip `n` (1-based), then everything that is ready runs. */
    async click(/** @type {number} */ n) {
      chip(n).dispatch('click');
      await flush();
    },
    /** A trusted paste in the page. @param {string[]} [types] */
    paste(types = ['Files']) {
      return t.win.dispatch('paste', { clipboardData: { types } });
    },
    /** The messages of one type that went to the service worker. @param {string} type */
    sentOf: (type) => t.sent.filter((m) => m.type === type),
    lastStatus: () => statuses.at(-1),
    /** Which items landed on the clipboard, by their marker byte. */
    async landed() {
      const out = [];
      for (const blob of t.clipboard.landed) out.push(new Uint8Array(await blob.arrayBuffer())[0]);
      return out;
    },
  };
}

describe('ui.createTray: the chips', () => {
  it('has one numbered button for each screenshot, and the first one has the outline', () => {
    const t = setup({ count: 5 });
    assert.deepEqual(t.chips().map(textOf), ['1', '2', '3', '4', '5']);
    assert.deepEqual(t.names(), [1, 2, 3, 4, 5].map((n) => `Copy screenshot ${n}`));
    assert.ok(t.chips().every((c) => c.type === 'button' && c.tagName === 'BUTTON'));
    assert.deepEqual(t.states(), ['idle', 'idle', 'idle', 'idle', 'idle']);
    assert.equal(t.chip(1).dataset['next'], '', 'chip 1 is the next one');
    assert.equal(t.chip(2).dataset['next'], undefined);
    const group = findAll(t.element, (e) => e.className === 'chips')[0];
    assert.equal(group?.attributes.get('role'), 'group');
    assert.equal(group?.attributes.get('aria-label'), 'AI screenshots');
    assert.deepEqual(JSON.parse(JSON.stringify(t.tray.state())), {
      count: 5,
      clip: null,
      loading: null,
      next: 0,
      done: 0,
      pasted: 0,
      full: 'idle',
      gone: false,
      touched: false,
      advance: true,
      paused: false,
    });
  });

  it('a click starts the clipboard write in the same task, with a promise of that screenshot', async () => {
    const t = setup();
    t.chip(3).dispatch('click');
    // No await before the write: the user's gesture covers it.
    assert.equal(t.clipboard.writes.length, 1);
    assert.deepEqual(t.clipboard.writes[0]?.types, ['image/png']);
    assert.deepEqual(t.sentOf(MSG.PAGE_GET_TILE)[0], {
      v: PROTOCOL_VERSION,
      target: TARGET.SW,
      type: MSG.PAGE_GET_TILE,
      sessionId: SESSION,
      index: 2,
    });
    assert.equal(t.chip(3).dataset['state'], 'loading');
    assert.equal(t.chip(3).attributes.get('aria-label'), 'Copying screenshot 3');
    await flush();
    assert.equal(t.chip(3).dataset['state'], 'clip');
    assert.equal(t.chip(3).attributes.get('aria-label'), 'Screenshot 3 is on the clipboard');
    assert.equal(t.chip(3).title, 'Screenshot 3 is on the clipboard');
    assert.deepEqual(await t.landed(), [3]);
    assert.deepEqual(t.lastStatus(), {
      kind: 'clip',
      level: 'ok',
      text: 'Screenshot 3 is on the clipboard. Press Ctrl+V.',
      item: 2,
    });
  });

  it('a chip keeps its state until the card closes', async () => {
    const t = setup();
    await t.click(1);
    assert.deepEqual(t.states(), ['clip', 'idle', 'idle', 'idle', 'idle']);
    // No reset after two seconds, or after an hour.
    t.timers.advance(2000);
    assert.equal(t.chip(1).dataset['state'], 'clip');
    t.timers.advance(60 * 60 * 1000);
    assert.equal(t.chip(1).dataset['state'], 'clip');

    await t.click(2);
    // The tray saw no paste of 1: it is done as "copied".
    assert.deepEqual(t.states(), ['done', 'clip', 'idle', 'idle', 'idle']);
    assert.equal(t.chip(1).attributes.get('aria-label'), 'Screenshot 1 copied');
    await t.click(4);
    t.timers.advance(60 * 60 * 1000);
    assert.deepEqual(t.states(), ['done', 'done', 'idle', 'clip', 'idle']);
    assert.deepEqual(t.names(), [
      'Screenshot 1 copied',
      'Screenshot 2 copied',
      'Copy screenshot 3',
      'Screenshot 4 is on the clipboard',
      'Copy screenshot 5',
    ]);
    assert.equal(t.tray.state().done, 2);
  });

  it('exactly one chip is on the clipboard at a time, also after the full image', async () => {
    const t = setup();
    for (const n of [1, 2, 3, 2, 5]) {
      await t.click(n);
      assert.equal(t.states().filter((s) => s === 'clip').length, 1, `after ${n}`);
      assert.equal(t.tray.state().clip, n - 1);
    }
    t.tray.copy('full');
    await flush();
    assert.equal(t.states().filter((s) => s === 'clip').length, 0, 'the full image: no chip');
    assert.equal(t.tray.state().clip, 'full');
    assert.equal(t.tray.state().full, 'clip');
    assert.equal(t.lastStatus()?.text, 'The full image is on the clipboard. Press Ctrl+V.');
    assert.deepEqual((await t.landed()).at(-1), 99);
    await t.click(1);
    assert.equal(t.tray.state().full, 'idle');
    assert.equal(t.tray.state().clip, 0);
  });

  it('the outline is on the lowest chip that is not done, after the one on the clipboard', async () => {
    const t = setup();
    const next = () => t.chips().findIndex((c) => c.dataset['next'] === '') + 1;
    assert.equal(next(), 1);
    await t.click(1);
    assert.equal(next(), 2);
    await t.click(2);
    assert.equal(next(), 3);
    await t.click(4); // The user jumps: the next one is after 4.
    assert.equal(next(), 5);
    await t.click(5);
    assert.equal(next(), 0, 'nothing after the last one');
    assert.equal(t.tray.state().next, -1);
  });

  it('a done chip has a check mark and a loading chip a spinner, both small and in the corner', async () => {
    const reply = deferred();
    const t = setup({ replies: { [MSG.PAGE_GET_TILE]: () => reply.promise } });
    t.chip(1).dispatch('click');
    const spinner = findAll(t.chip(1), (e) => e.tagName === 'SVG')[0];
    assert.equal(spinner?.attributes.get('class'), 'mark spin');
    assert.equal(spinner?.attributes.get('width'), '10');
    reply.resolve({ ok: true, pngBase64: pngOf(0) });
    await flush();
    assert.equal(findAll(t.chip(1), (e) => e.tagName === 'SVG').length, 0, 'on the clipboard: the colour says it');
    assert.equal(textOf(t.chip(1)), '1', 'the label is always the number');
  });

  it('an untrusted click does nothing', async () => {
    const t = setup();
    t.chip(1).dispatchEvent({ type: 'click', isTrusted: false });
    await flush();
    assert.equal(t.clipboard.writes.length, 0);
    assert.equal(t.sent.length, 0);
    assert.equal(t.chip(1).dataset['state'], 'idle');
  });

  it('a second click on a chip that is loading starts no second write', async () => {
    const reply = deferred();
    const t = setup({ replies: { [MSG.PAGE_GET_TILE]: () => reply.promise } });
    t.chip(2).dispatch('click');
    t.chip(2).dispatch('click');
    assert.equal(t.clipboard.writes.length, 1);
    assert.equal(t.sentOf(MSG.PAGE_GET_TILE).length, 1);
    reply.resolve({ ok: true, pngBase64: pngOf(1) });
    await flush();
    assert.equal(t.chip(2).dataset['state'], 'clip');
  });

  it('more screenshots than a chat takes in one message: a line after chip 20 and a note', () => {
    const t = setup({ count: 45 });
    const group = /** @type {FakeElement} */ (findAll(t.element, (e) => e.className === 'chips')[0]);
    const order = group.children.map((c) => c.className);
    assert.equal(order[20], 'chipbreak', 'after chip 20');
    assert.equal(order[41], 'chipbreak', 'and after chip 40');
    assert.equal(order.filter((c) => c === 'chipbreak').length, 2);
    assert.equal(t.chips().length, 45);
    assert.ok(
      textOf(t.element).includes('Most AI chats take 20 images in one message. Send after 20, then go on.'),
    );
  });

  it('20 screenshots or fewer have no line and no note; the limit comes from the config', () => {
    const t = setup({ count: 20 });
    assert.equal(findAll(t.element, (e) => e.className === 'chipbreak').length, 0);
    assert.ok(!textOf(t.element).includes('Most AI chats'));
    const small = setup({ count: 7, config: { limits: { maxImagesPerMessage: 3 } } });
    assert.equal(findAll(small.element, (e) => e.className === 'chipbreak').length, 2);
    assert.ok(textOf(small.element).includes('Most AI chats take 3 images in one message. Send after 3, then go on.'));
    const bad = setup({ count: 25, config: { limits: { maxImagesPerMessage: 0 } } });
    assert.equal(findAll(bad.element, (e) => e.className === 'chipbreak').length, 1, 'a bad limit is 20');
  });

  it('tells the card when a chip changes', async () => {
    const t = setup();
    const before = t.changes();
    await t.click(1);
    assert.ok(t.changes() > before);
  });
});

describe('ui.createTray: one clipboard queue', () => {
  it('a newer chip click supersedes a pending one', async () => {
    /** @type {Record<number, ReturnType<typeof deferred>>} */
    const replies = { 1: deferred(), 2: deferred() };
    const t = setup({ replies: { [MSG.PAGE_GET_TILE]: (msg) => replies[msg.index]?.promise } });
    t.chip(2).dispatch('click');
    assert.equal(t.chip(2).dataset['state'], 'loading');
    t.chip(3).dispatch('click');
    // The older chip is back to what it was at once; only the newer one is loading.
    assert.deepEqual(t.states(), ['idle', 'idle', 'loading', 'idle', 'idle']);
    assert.equal(t.clipboard.writes.length, 2, 'the newer write starts in its own click');

    // The older image arrives first, as it would when the sizes differ: its write must not land.
    replies[1]?.resolve({ ok: true, pngBase64: pngOf(1) });
    await flush();
    assert.deepEqual(await t.landed(), [], 'the older write failed: its image promise was rejected');
    assert.deepEqual(t.states(), ['idle', 'idle', 'loading', 'idle', 'idle']);
    await assert.rejects(/** @type {Promise<Blob>} */ (t.clipboard.writes[0]?.image));

    replies[2]?.resolve({ ok: true, pngBase64: pngOf(2) });
    await flush();
    assert.deepEqual(await t.landed(), [3], 'only the second one is on the clipboard');
    assert.deepEqual(t.states(), ['idle', 'idle', 'clip', 'idle', 'idle']);
    assert.equal(t.statuses.filter((s) => s.kind === 'clip').length, 1);
    assert.equal(t.statuses.filter((s) => s.kind === 'failed').length, 0, 'no failure is shown for the older one');
  });

  it('the older chip goes back to the state that it had: a done chip is done again', async () => {
    const t = setup();
    await t.click(1);
    await t.click(2); // 1 is done now
    const slow = deferred();
    t.runtime.sendMessage = (/** @type {any} */ msg) => {
      t.sent.push(msg);
      return msg.index === 0 ? slow.promise : Promise.resolve({ ok: true, pngBase64: pngOf(msg.index) });
    };
    t.chip(1).dispatch('click');
    assert.equal(t.chip(1).dataset['state'], 'loading');
    await t.click(4);
    assert.deepEqual(t.states(), ['done', 'done', 'idle', 'clip', 'idle']);
    slow.resolve({ ok: true, pngBase64: pngOf(0) });
    await flush();
    assert.deepEqual(t.states(), ['done', 'done', 'idle', 'clip', 'idle']);
  });

  it('when the browser already has the older image, the newer write starts after the older one ended', async () => {
    const t = setup();
    await t.click(1); // lands, and screenshot 2 is fetched ahead
    const hold = deferred();
    t.clipboard.hold = hold.promise;
    await t.click(2); // its bytes are there: the browser has them, and takes its time
    assert.equal(t.clipboard.writes.length, 2);
    assert.equal(t.chip(2).dataset['state'], 'loading');
    await t.click(3);
    // The write of 2 cannot be stopped any more, so the write of 3 waits for its end.
    assert.equal(t.clipboard.writes.length, 2, 'no third write yet');
    assert.deepEqual(t.states(), ['clip', 'idle', 'loading', 'idle', 'idle']);
    t.clipboard.hold = null;
    hold.resolve(undefined);
    await flush();
    await flush();
    assert.equal(t.clipboard.writes.length, 3);
    assert.deepEqual(await t.landed(), [1, 2, 3], 'the newest request is the last write');
    assert.deepEqual(t.states(), ['done', 'idle', 'clip', 'idle', 'idle']);
    assert.equal(t.tray.state().clip, 2);
  });

  it('a click during a pending fetch ahead uses that request: no second fetch', async () => {
    const ahead = deferred();
    const t = setup({
      replies: {
        [MSG.PAGE_GET_TILE]: (msg) =>
          msg.index === 1 ? ahead.promise : { ok: true, pngBase64: pngOf(msg.index) },
      },
    });
    await t.click(1);
    assert.deepEqual(t.sentOf(MSG.PAGE_GET_TILE).map((m) => m.index), [0, 1], '2 is fetched ahead');
    t.chip(2).dispatch('click');
    assert.equal(t.chip(2).dataset['state'], 'loading');
    assert.deepEqual(t.sentOf(MSG.PAGE_GET_TILE).map((m) => m.index), [0, 1], 'the same request');
    ahead.resolve({ ok: true, pngBase64: pngOf(1) });
    await flush();
    assert.equal(t.chip(2).dataset['state'], 'clip');
    assert.deepEqual(await t.landed(), [1, 2]);
  });

  it('fetches the next screenshot as soon as one is on the clipboard, and keeps no more than these two', async () => {
    const t = setup();
    const fetched = () => t.sentOf(MSG.PAGE_GET_TILE).map((m) => m.index);
    await t.click(1);
    assert.deepEqual(fetched(), [0, 1]);
    await t.click(2); // from the card's own store
    assert.deepEqual(fetched(), [0, 1, 2]);
    await t.click(3);
    assert.deepEqual(fetched(), [0, 1, 2, 3]);
    await t.click(1); // not kept any more: asked for again
    assert.deepEqual(fetched(), [0, 1, 2, 3, 0, 1]);
    await t.click(5); // the last one: nothing after it
    assert.deepEqual(fetched(), [0, 1, 2, 3, 0, 1, 4]);
  });

  it('the full image goes through the same queue and takes the place of a chip that is loading', async () => {
    const slow = deferred();
    const t = setup({ replies: { [MSG.PAGE_GET_TILE]: () => slow.promise } });
    t.chip(1).dispatch('click');
    t.tray.copy('full');
    assert.equal(t.tray.state().loading, 'full');
    assert.equal(t.tray.state().full, 'loading');
    assert.equal(t.chip(1).dataset['state'], 'idle');
    await flush();
    slow.resolve({ ok: true, pngBase64: pngOf(0) });
    await flush();
    assert.deepEqual(await t.landed(), [99]);
    assert.deepEqual(t.sentOf(MSG.PAGE_GET_CLIPBOARD).length, 1);
    assert.equal(t.tray.state().touched, true);
  });

  it('stop() ends a request that is under way, and nothing changes after it', async () => {
    const slow = deferred();
    const t = setup({ replies: { [MSG.PAGE_GET_TILE]: () => slow.promise } });
    t.chip(1).dispatch('click');
    t.tray.stop();
    slow.resolve({ ok: true, pngBase64: pngOf(0) });
    await flush();
    assert.deepEqual(await t.landed(), []);
    assert.equal(t.statuses.filter((s) => s.kind !== 'clear').length, 0);
    t.chip(2).dispatch('click');
    await flush();
    assert.equal(t.clipboard.writes.length, 1, 'a stopped tray starts nothing');
  });
});

describe('ui.createTray: failures', () => {
  /** @param {string} code @param {string} message */
  const refuse = (code, message) => () => ({ ok: false, error: { code, message } });

  it('an expired capture disables every chip and says why', async () => {
    const t = setup({
      replies: { [MSG.PAGE_GET_TILE]: refuse(ERR.CAPTURE_EXPIRED, 'This capture has expired. Capture again.') },
    });
    await t.click(2);
    assert.deepEqual(t.lastStatus(), {
      kind: 'gone',
      level: 'error',
      text: 'This capture has expired. Capture again with Alt+Shift+S.',
    });
    assert.ok(t.chips().every((c) => c.disabled === true), 'every chip is off');
    assert.equal(t.tray.state().gone, true);
    assert.equal(t.chip(2).dataset['state'], 'idle', 'the chip is not shown as a failure of its own');
    assert.equal(t.chips().some((c) => c.dataset['next'] === ''), false, 'nothing is next');
    // Nothing of the tray works any more: no message, no write.
    const sent = t.sent.length;
    const writes = t.clipboard.writes.length;
    await t.click(1);
    t.tray.copy('full');
    await flush();
    assert.equal(t.sent.length, sent);
    assert.equal(t.clipboard.writes.length, writes);
  });

  it('an expired capture names the real key, or the button when the command has no key', async () => {
    const reply = { [MSG.PAGE_GET_TILE]: refuse(ERR.CAPTURE_EXPIRED, 'x') };
    const mac = setup({ replies: reply, config: { keys: { start: { parts: ['⌃', '⇧', 'S'], text: '⌃⇧S' } } } });
    await mac.click(1);
    assert.equal(mac.lastStatus()?.text, 'This capture has expired. Capture again with ⌃⇧S.');
    const none = setup({ replies: reply, config: { shortcuts: { start: '', insert: '' } } });
    await none.click(1);
    assert.equal(none.lastStatus()?.text, 'This capture has expired. Capture again with the Spool button.');
  });

  it('a newer capture: the toast says so, and the card of another tab also names its key', async () => {
    const reply = { [MSG.PAGE_GET_TILE]: refuse(ERR.CAPTURE_REPLACED, 'A newer capture replaced this one.') };
    const toast = setup({ replies: reply });
    await toast.click(1);
    assert.equal(toast.lastStatus()?.text, 'A newer capture replaced this one. Press Alt+Shift+V to paste it.');
    assert.ok(toast.chips().every((c) => c.disabled));
    const shelf = setup({ replies: reply, place: 'shelf' });
    await shelf.click(1);
    assert.equal(shelf.lastStatus()?.text, 'A newer capture replaced this one. Press Alt+Shift+V again.');
    const noKey = setup({ replies: reply, place: 'shelf', config: { shortcuts: { start: '', insert: '' } } });
    await noKey.click(1);
    assert.equal(noKey.lastStatus()?.text, 'A newer capture replaced this one.');
  });

  it('a capture that the worker does not know any more has ended: the words of the card, with the keys', async () => {
    const t = setup({
      place: 'shelf',
      config: { shortcuts: { start: 'Alt+Shift+S', insert: 'Ctrl+Shift+9' } },
      replies: {
        // What the offscreen document says for a token that it does not know (it started again).
        [MSG.PAGE_GET_TILE]: refuse(ERR.SESSION_NOT_FOUND, 'This capture has expired here. Press Alt+Shift+V again.'),
      },
    });
    await t.click(1);
    assert.equal(t.lastStatus()?.kind, 'gone');
    assert.equal(t.lastStatus()?.text, 'This capture has ended. Capture again with Alt+Shift+S.');
    assert.ok(t.chips().every((c) => c.disabled));
  });

  it('the fetch ahead finds out that the capture is gone', async () => {
    const t = setup({
      replies: {
        [MSG.PAGE_GET_TILE]: (msg) =>
          msg.index === 0
            ? { ok: true, pngBase64: pngOf(0) }
            : { ok: false, error: { code: ERR.CAPTURE_EXPIRED, message: 'x' } },
      },
    });
    await t.click(1);
    await flush();
    assert.equal(t.tray.state().gone, true);
    assert.equal(t.lastStatus()?.kind, 'gone');
    assert.equal(t.chip(1).dataset['state'], 'clip', 'what is on the clipboard is still there');
    assert.ok(t.chips().every((c) => c.disabled));
  });

  it('a blocked page tries the worker and then offers Open', async () => {
    const t = setup();
    t.clipboard.reject = true; // Permissions-Policy: clipboard-write=()
    await t.click(3);
    assert.deepEqual(t.sentOf(MSG.PAGE_CLIPBOARD_FALLBACK), [
      {
        v: PROTOCOL_VERSION,
        target: TARGET.SW,
        type: MSG.PAGE_CLIPBOARD_FALLBACK,
        sessionId: SESSION,
        item: 2,
      },
    ]);
    const reason = 'This page blocks copying. Open the capture page and copy there.';
    assert.deepEqual(t.lastStatus(), { kind: 'blocked', level: 'error', text: reason, item: 2 });
    assert.equal(t.chip(3).dataset['state'], 'failed');
    assert.equal(t.chip(3).attributes.get('aria-label'), `Screenshot 3 was not copied: ${reason}`);
    assert.equal(t.chip(3).title, `Screenshot 3 was not copied: ${reason}`);
    assert.equal(t.tray.state().clip, null);
    assert.equal(t.chip(3).disabled, false, 'the chip can be tried again');
  });

  it('a blocked page whose worker can write: the chip is on the clipboard', async () => {
    const t = setup({ replies: { [MSG.PAGE_CLIPBOARD_FALLBACK]: () => ({ ok: true, copied: true }) } });
    t.clipboard.reject = true;
    t.clipboard.rejectName = 'SecurityError';
    await t.click(2);
    assert.equal(t.chip(2).dataset['state'], 'clip');
    assert.equal(t.lastStatus()?.kind, 'clip');
    assert.deepEqual(await t.landed(), [], 'the page wrote nothing: the worker did');
    assert.deepEqual(
      t.sentOf(MSG.PAGE_GET_TILE).map((m) => m.index),
      [1],
      'and the next screenshot is not fetched into a page that cannot write it',
    );
  });

  it('a fallback that answers with an error (no handler yet: E_BAD_MESSAGE) counts as not copied', async () => {
    const t = setup({
      replies: { [MSG.PAGE_CLIPBOARD_FALLBACK]: refuse(ERR.BAD_MESSAGE, 'Unknown message.') },
    });
    t.clipboard.reject = true;
    await t.click(1);
    assert.equal(t.lastStatus()?.kind, 'blocked');
    assert.equal(t.lastStatus()?.text, 'This page blocks copying. Open the capture page and copy there.');
    assert.equal(t.chip(1).dataset['state'], 'failed');
  });

  it('a fallback that says the capture is gone turns the tray off', async () => {
    const t = setup({
      replies: { [MSG.PAGE_CLIPBOARD_FALLBACK]: refuse(ERR.CAPTURE_REPLACED, 'x') },
    });
    t.clipboard.reject = true;
    await t.click(1);
    assert.equal(t.lastStatus()?.kind, 'gone');
    assert.ok(t.chips().every((c) => c.disabled));
  });

  it('an http: page (no clipboard API) asks the worker and brings no bytes into the page', async () => {
    const t = setup();
    t.clipboard.missing = true;
    await t.click(2);
    assert.equal(t.sentOf(MSG.PAGE_GET_TILE).length, 0, 'no image is fetched into this page');
    assert.equal(t.sentOf(MSG.PAGE_CLIPBOARD_FALLBACK).length, 1);
    assert.equal(t.lastStatus()?.kind, 'blocked', 'fallback `copied: false`');
    assert.equal(t.chip(2).dataset['state'], 'failed');

    const ok = setup({ replies: { [MSG.PAGE_CLIPBOARD_FALLBACK]: () => ({ ok: true, copied: true }) } });
    ok.clipboard.missing = true;
    await ok.click(2);
    assert.equal(ok.chip(2).dataset['state'], 'clip');
    assert.equal(ok.sentOf(MSG.PAGE_GET_TILE).length, 0, 'and nothing is fetched ahead either');
  });

  it('too large: the reason is the message of the reply', async () => {
    const message = 'This image is too large to copy. Use the AI screenshots.';
    const t = setup({ replies: { [MSG.PAGE_GET_CLIPBOARD]: refuse(ERR.SESSION_TOO_LARGE, message) } });
    t.tray.copy('full');
    await flush();
    assert.deepEqual(t.lastStatus(), { kind: 'failed', level: 'error', text: message, item: 'full' });
    assert.equal(t.tray.state().full, 'failed');
    assert.equal(t.sentOf(MSG.PAGE_CLIPBOARD_FALLBACK).length, 0, 'the image failed, not the page');
  });

  it('another error of the worker shows its message; an image that cannot be read has general words', async () => {
    const t = setup({
      replies: {
        [MSG.PAGE_GET_TILE]: (msg) =>
          msg.index === 0
            ? { ok: false, error: { code: 'E_UNREACHABLE', message: 'Could not reach the extension. Try again.' } }
            : { ok: true, pngBase64: '' },
        [MSG.PAGE_GET_CLIPBOARD]: () => ({ ok: true }),
      },
    });
    await t.click(1);
    assert.equal(t.lastStatus()?.text, 'Could not reach the extension. Try again.');
    assert.equal(t.chip(1).attributes.get('aria-label'), 'Screenshot 1 was not copied: Could not reach the extension. Try again.');
    await t.click(3);
    assert.equal(t.lastStatus()?.text, 'Could not copy screenshot 3. Try again.');
    assert.equal(t.chip(3).dataset['state'], 'failed');
    t.tray.copy('full');
    await flush();
    assert.equal(t.lastStatus()?.text, 'Could not copy the full image. Try again.');
  });

  it('the reason stays until the next action, and a failed chip can be clicked again', async () => {
    let fail = true;
    const t = setup({
      replies: {
        [MSG.PAGE_GET_TILE]: (msg) =>
          fail ? { ok: true, pngBase64: '' } : { ok: true, pngBase64: pngOf(msg.index) },
      },
    });
    await t.click(2);
    assert.equal(t.lastStatus()?.kind, 'failed');
    t.timers.advance(60_000);
    assert.equal(t.lastStatus()?.kind, 'failed', 'no timer clears it');
    assert.equal(t.chip(2).dataset['state'], 'failed');
    fail = false;
    t.chip(2).dispatch('click');
    assert.equal(t.lastStatus()?.kind, 'clear', 'a new action takes the old line away');
    await flush();
    assert.equal(t.chip(2).dataset['state'], 'clip');
    assert.equal(t.chip(2).attributes.get('aria-label'), 'Screenshot 2 is on the clipboard');
  });

  it('a failure of one chip leaves the chip that is on the clipboard as it is', async () => {
    const t = setup({
      replies: {
        [MSG.PAGE_GET_TILE]: (msg) => ({ ok: true, pngBase64: msg.index === 3 ? '' : pngOf(msg.index) }),
      },
    });
    await t.click(1);
    await t.click(4);
    assert.deepEqual(t.states(), ['clip', 'idle', 'idle', 'failed', 'idle']);
    assert.equal(t.tray.state().clip, 0);
  });
});

describe('ui.createTray: paste-to-advance', () => {
  it('a trusted image paste loads the next screenshot after 250 ms', async () => {
    const t = setup();
    await t.click(1);
    assert.equal(t.clipboard.writes.length, 1);
    const event = t.paste(['Files']);
    // The paste is the user's and the page's: the tray does not touch it.
    assert.equal(event.defaultPrevented, false);
    assert.equal(event.propagationStopped, false);
    assert.equal(t.chip(1).dataset['state'], 'done');
    assert.equal(t.chip(1).attributes.get('aria-label'), 'Screenshot 1 pasted');
    assert.equal(t.lastStatus()?.text, 'Screenshot 1 pasted.');
    // Not inside the paste, and not before 250 ms: the page reads its paste first.
    assert.equal(t.clipboard.writes.length, 1);
    t.timers.advance(249);
    assert.equal(t.clipboard.writes.length, 1);
    t.timers.advance(1);
    assert.equal(t.clipboard.writes.length, 2, 'the write of screenshot 2 starts');
    await flush();
    assert.deepEqual(await t.landed(), [1, 2]);
    assert.deepEqual(t.states(), ['done', 'clip', 'idle', 'idle', 'idle']);
    assert.deepEqual(t.lastStatus(), {
      kind: 'clip',
      level: 'ok',
      text: 'Screenshot 2 is on the clipboard. Press Ctrl+V.',
      item: 1,
    });
    // Its bytes were there already (fetched ahead), and the one after it is fetched now.
    assert.deepEqual(t.sentOf(MSG.PAGE_GET_TILE).map((m) => m.index), [0, 1, 2]);

    // And again: paste, paste, paste.
    t.paste();
    t.timers.advance(250);
    await flush();
    assert.deepEqual(t.states(), ['done', 'done', 'clip', 'idle', 'idle']);
    assert.equal(t.chip(2).attributes.get('aria-label'), 'Screenshot 2 pasted');
  });

  it('reads the types of the paste and nothing else', async () => {
    const t = setup();
    await t.click(1);
    let typeReads = 0;
    const clipboardData = {
      get types() {
        typeReads += 1;
        return ['Files'];
      },
      get items() {
        throw new Error('the tray must not read the items of a paste');
      },
      get files() {
        throw new Error('the tray must not read the files of a paste');
      },
      getData() {
        throw new Error('the tray must not read the data of a paste');
      },
    };
    t.win.dispatch('paste', { clipboardData });
    assert.equal(typeReads, 1);
    assert.equal(t.consoleErrors.length, 0);
    assert.equal(t.chip(1).dataset['state'], 'done');
  });

  it('listens on the window in the capture phase, like every listener through the card', () => {
    const t = setup();
    for (const type of ['paste', 'copy', 'cut']) {
      const listeners = t.win.listeners.get(type) ?? [];
      assert.equal(listeners.length, 1, type);
      assert.equal(listeners[0]?.capture, true, type);
    }
    t.card.destroy();
    assert.equal(t.win.listenerCount('paste'), 0, 'gone with the card');
  });

  it('a text paste pauses auto-advance', async () => {
    const t = setup();
    await t.click(1);
    const event = t.paste(['text/plain', 'text/html']);
    assert.equal(event.defaultPrevented, false);
    assert.deepEqual(t.lastStatus(), { kind: 'paused', level: 'info', text: 'Paused. Click a number to go on.' });
    // The clipboard is not Spool's any more: the chip goes back, and nothing is written.
    assert.equal(t.chip(1).dataset['state'], 'idle');
    assert.equal(t.tray.state().paused, true);
    t.timers.advance(1000);
    assert.equal(t.clipboard.writes.length, 1);
    // An image paste while it is paused changes nothing.
    t.paste(['Files']);
    t.timers.advance(1000);
    assert.equal(t.clipboard.writes.length, 1);
    assert.equal(t.chip(1).dataset['state'], 'idle');

    // A click on any chip arms it again from that chip.
    await t.click(3);
    assert.equal(t.tray.state().paused, false);
    t.paste(['Files']);
    t.timers.advance(250);
    await flush();
    assert.deepEqual(t.states(), ['idle', 'idle', 'done', 'clip', 'idle']);
  });

  it('a paste with Files and text/plain is not an image paste', async () => {
    const t = setup();
    await t.click(1);
    t.paste(['Files', 'text/plain']);
    assert.equal(t.lastStatus()?.kind, 'paused');
    t.timers.advance(1000);
    assert.equal(t.clipboard.writes.length, 1);
  });

  it('a chip that was done before goes back to done when a pause takes it off the clipboard', async () => {
    const t = setup();
    await t.click(1);
    await t.click(2);
    await t.click(1); // 1 was done ("copied"), and is on the clipboard again
    t.paste(['text/plain']);
    assert.deepEqual(t.states(), ['done', 'done', 'idle', 'idle', 'idle']);
  });

  it('an untrusted paste does nothing', async () => {
    const t = setup();
    await t.click(1);
    for (const types of [['Files'], ['text/plain']]) {
      t.win.dispatchEvent({ type: 'paste', isTrusted: false, clipboardData: { types } });
    }
    t.timers.advance(1000);
    await flush();
    assert.equal(t.chip(1).dataset['state'], 'clip', 'not pasted, not paused');
    assert.equal(t.clipboard.writes.length, 1);
    assert.equal(t.tray.state().paused, false);
    assert.equal(t.lastStatus()?.kind, 'clip');
  });

  it('a second image paste before the next write finished counts as a second paste of the same one', async () => {
    const t = setup();
    await t.click(1);
    t.paste();
    t.timers.advance(100);
    t.paste(); // screenshot 2 is not on the clipboard yet: this is screenshot 1 again
    assert.deepEqual(t.lastStatus(), {
      kind: 'twice',
      level: 'error',
      text: 'Screenshot 1 may be in twice. Remove one.',
      item: 0,
    });
    t.timers.advance(150);
    await flush();
    // The warning does not vanish behind the next line.
    assert.deepEqual(t.lastStatus(), {
      kind: 'clip',
      level: 'error',
      text: 'Screenshot 1 may be in twice. Remove one. Screenshot 2 is on the clipboard. Press Ctrl+V.',
      item: 1,
    });
    assert.deepEqual(t.states(), ['done', 'clip', 'idle', 'idle', 'idle']);
    assert.deepEqual(await t.landed(), [1, 2], 'one write of the next one, not two');
  });

  it('a second paste while the next write is loading is the same one again too', async () => {
    const ahead = deferred();
    const t = setup({
      replies: {
        [MSG.PAGE_GET_TILE]: (msg) =>
          msg.index === 1 ? ahead.promise : { ok: true, pngBase64: pngOf(msg.index) },
      },
    });
    await t.click(1);
    t.paste();
    t.timers.advance(250);
    assert.equal(t.chip(2).dataset['state'], 'loading');
    t.paste();
    assert.equal(t.lastStatus()?.kind, 'twice');
    ahead.resolve({ ok: true, pngBase64: pngOf(1) });
    await flush();
    assert.equal(t.chip(2).dataset['state'], 'clip');
  });

  it('after the paste of screenshot 20 it pauses: the chat takes no more in one message', async () => {
    const t = setup({ count: 25 });
    await t.click(20);
    t.paste();
    assert.deepEqual(t.lastStatus(), {
      kind: 'limit',
      level: 'ok',
      text: '20 pasted. Send your message, then click 21.',
      item: 19,
    });
    t.timers.advance(1000);
    await flush();
    assert.equal(t.clipboard.writes.length, 1, 'screenshot 21 is not loaded by itself');
    assert.equal(t.chip(20).attributes.get('aria-label'), 'Screenshot 20 pasted');
    assert.equal(t.chip(21).dataset['next'], '', 'the outline says where to go on');
    await t.click(21);
    t.paste();
    t.timers.advance(250);
    await flush();
    assert.equal(t.chip(22).dataset['state'], 'clip', 'and it goes on from there');
  });

  it('the last paste says that all are pasted, and loads nothing', async () => {
    const t = setup({ count: 3 });
    await t.click(3);
    t.paste();
    assert.equal(t.lastStatus()?.text, 'Screenshot 3 pasted.', '1 and 2 were never copied: not "all"');
    t.timers.advance(1000);
    assert.equal(t.clipboard.writes.length, 1);
    assert.deepEqual(t.states(), ['idle', 'idle', 'done']);
    // One more paste of it changes nothing.
    t.paste();
    assert.equal(t.lastStatus()?.text, 'Screenshot 3 pasted.');
    const one = setup({ count: 1 });
    await one.click(1);
    one.paste();
    assert.equal(one.lastStatus()?.text, 'Pasted.');
  });

  it('a copy or a cut in the document pauses it: the clipboard is not Spool\'s any more', async () => {
    for (const type of ['copy', 'cut']) {
      const t = setup();
      await t.click(2);
      const event = t.win.dispatch(type);
      assert.equal(event.defaultPrevented, false, type);
      assert.equal(t.lastStatus()?.kind, 'paused', type);
      assert.equal(t.chip(2).dataset['state'], 'idle', type);
      t.paste();
      t.timers.advance(1000);
      assert.equal(t.clipboard.writes.length, 1, type);
      // An untrusted one is ignored.
      await t.click(2);
      t.win.dispatchEvent({ type, isTrusted: false });
      assert.equal(t.chip(2).dataset['state'], 'clip', type);
    }
  });

  it('a copy while the next one waits to be written stops that write', async () => {
    const t = setup();
    await t.click(1);
    t.paste();
    t.win.dispatch('copy');
    t.timers.advance(1000);
    await flush();
    assert.equal(t.clipboard.writes.length, 1, 'the user\'s own copy is not overwritten');
    assert.equal(t.lastStatus()?.kind, 'paused');
    assert.deepEqual(t.states(), ['done', 'idle', 'idle', 'idle', 'idle']);
  });

  it('with paste-to-advance off (the setting `pasteAdvance`), a paste has no effect', async () => {
    const t = setup({ advance: false });
    await t.click(1);
    t.paste(['Files']);
    t.paste(['text/plain']);
    t.timers.advance(1000);
    await flush();
    assert.equal(t.clipboard.writes.length, 1);
    assert.equal(t.chip(1).dataset['state'], 'clip');
    assert.equal(t.lastStatus()?.kind, 'clip', 'no "pasted", no "paused"');
    // A copy in the document still takes the chip off the clipboard, without a word.
    t.win.dispatch('copy');
    assert.equal(t.chip(1).dataset['state'], 'idle');
    assert.equal(t.lastStatus()?.kind, 'clip');
  });

  it('the switch turns it on and off for this card', async () => {
    const t = setup({ advance: false });
    await t.click(1);
    t.tray.setAdvance(true);
    assert.equal(t.tray.state().advance, true);
    t.paste();
    t.timers.advance(250);
    await flush();
    assert.equal(t.chip(2).dataset['state'], 'clip');
    // Off while the next one waits: that write does not start.
    t.paste();
    t.tray.setAdvance(false);
    t.timers.advance(1000);
    await flush();
    assert.equal(t.clipboard.writes.length, 2);
    assert.deepEqual(t.states(), ['done', 'done', 'idle', 'idle', 'idle']);
  });

  it('a refused write after a paste, whose fallback also failed, asks for a click on the next number', async () => {
    const t = setup();
    await t.click(1);
    t.clipboard.reject = true; // the page lost the right to write (no focus, for example)
    t.paste();
    t.timers.advance(250);
    await flush();
    assert.equal(t.sentOf(MSG.PAGE_CLIPBOARD_FALLBACK).length, 1, 'the worker was asked');
    assert.deepEqual(t.lastStatus(), { kind: 'next', level: 'info', text: 'Click 2 to copy the next one.' });
    assert.deepEqual(t.states(), ['done', 'idle', 'idle', 'idle', 'idle'], 'no chip is marked as failed');
    assert.equal(t.chip(2).dataset['next'], '');
    assert.equal(t.tray.state().paused, true);
    // The click has the user's gesture.
    t.clipboard.reject = false;
    await t.click(2);
    assert.equal(t.chip(2).dataset['state'], 'clip');
  });

  it('a write after a paste that the worker makes instead works like the page\'s own', async () => {
    const t = setup({ replies: { [MSG.PAGE_CLIPBOARD_FALLBACK]: () => ({ ok: true, copied: true }) } });
    await t.click(1);
    t.clipboard.reject = true;
    t.paste();
    t.timers.advance(250);
    await flush();
    assert.equal(t.chip(2).dataset['state'], 'clip');
    assert.equal(t.lastStatus()?.text, 'Screenshot 2 is on the clipboard. Press Ctrl+V.');
  });

  it('a paste while the full image is on the clipboard, or while nothing is, does nothing', async () => {
    const t = setup();
    t.paste();
    t.paste(['text/plain']);
    assert.equal(t.statuses.length, 0);
    t.tray.copy('full');
    await flush();
    t.paste();
    t.timers.advance(1000);
    assert.equal(t.clipboard.writes.length, 1);
    assert.equal(t.lastStatus()?.kind, 'clip');
  });

  it('a paste while the user has asked for another number marks the old one, and that request goes on', async () => {
    const slow = deferred();
    const t = setup({
      replies: {
        [MSG.PAGE_GET_TILE]: (msg) =>
          msg.index === 3 ? slow.promise : { ok: true, pngBase64: pngOf(msg.index) },
      },
    });
    await t.click(1);
    t.chip(4).dispatch('click');
    t.paste(); // screenshot 1 is still what the clipboard holds
    assert.equal(t.chip(1).attributes.get('aria-label'), 'Screenshot 1 pasted');
    t.timers.advance(1000);
    slow.resolve({ ok: true, pngBase64: pngOf(3) });
    await flush();
    assert.deepEqual(t.states(), ['done', 'idle', 'idle', 'clip', 'idle']);
    assert.deepEqual(await t.landed(), [1, 4], 'screenshot 2 was not loaded on top of the request');
  });

  it('the paste key in the texts is the one of the system', async () => {
    const t = setup({ config: { keys: { paste: { parts: ['⌘', 'V'], text: '⌘V' } } } });
    await t.click(1);
    assert.equal(t.lastStatus()?.text, 'Screenshot 1 is on the clipboard. Press ⌘V.');
  });

  it('stop() leaves no timer of the tray', async () => {
    const t = setup();
    await t.click(1);
    const idle = t.timers.pending;
    t.paste();
    assert.equal(t.timers.pending, idle + 1, 'the wait before the next write');
    t.tray.stop();
    assert.equal(t.timers.pending, idle);
    t.timers.advance(1000);
    assert.equal(t.clipboard.writes.length, 1);
  });
});

describe('ui.createTray: the guard of the card (`ready`)', () => {
  it('a click while the card is not ready fetches nothing and writes nothing', async () => {
    let ready = false;
    const t = setup({ ready: () => ready });
    await t.click(1);
    t.tray.copy('full');
    await flush();
    assert.equal(t.sent.length, 0, 'no bytes come into the page');
    assert.equal(t.clipboard.writes.length, 0);
    assert.deepEqual(t.lastStatus(), {
      kind: 'covered',
      level: 'error',
      text: 'Something on this page covers Spool. Click again in a moment.',
    });
    assert.equal(t.chip(1).dataset['state'], 'idle');
    assert.equal(t.tray.state().touched, false);
    ready = true;
    await t.click(1);
    assert.equal(t.chip(1).dataset['state'], 'clip');
  });

  it('the guard is asked in the click, before anything else', () => {
    /** @type {number[]} */
    const calls = [];
    const t = setup({
      ready: () => {
        calls.push(t ? t.sent.length : -1);
        return true;
      },
    });
    t.chip(1).dispatch('click');
    assert.equal(calls[0], 0, 'asked before the first message');
  });

  it('the fetch ahead does not run under a cover', async () => {
    let ready = true;
    const t = setup({ ready: () => ready });
    t.chip(1).dispatch('click');
    ready = false; // the page covers the card while the image is on its way
    await flush();
    assert.equal(t.chip(1).dataset['state'], 'clip', 'the click was acted on');
    assert.deepEqual(t.sentOf(MSG.PAGE_GET_TILE).map((m) => m.index), [0], 'screenshot 2 is not fetched');
  });

  it('a write after a paste does not run under a cover: it pauses', async () => {
    let ready = true;
    const t = setup({ ready: () => ready });
    await t.click(1);
    t.paste();
    ready = false;
    t.timers.advance(250);
    await flush();
    assert.equal(t.clipboard.writes.length, 1);
    assert.equal(t.lastStatus()?.kind, 'paused');
    assert.deepEqual(t.states(), ['done', 'idle', 'idle', 'idle', 'idle']);
  });

  it('nothing writes by itself before the first click: a paste, a timer and the API have no way in (S2)', async () => {
    const t = setup({ place: 'shelf' });
    t.paste();
    t.timers.advance(5000);
    await flush();
    assert.equal(t.sent.length, 0, 'no bytes come into the page');
    assert.equal(t.clipboard.writes.length, 0);
    // `copy` is the click of the user: there is no "first" write without one any more.
    assert.equal(t.tray.copy.length, 1, 'copy takes the item only');
  });

  it('prompt() names the next number, makes it stand out, and the click ends that', async () => {
    const t = setup();
    t.tray.prompt('Then each paste here loads the next one.');
    assert.deepEqual(t.lastStatus(), {
      kind: 'start',
      level: 'info',
      text: 'Click 1 to start.',
      hint: 'Then each paste here loads the next one.',
    });
    assert.equal(t.chip(1).dataset['invite'], '');
    assert.equal(t.chip(2).dataset['invite'], undefined);
    await t.click(1);
    assert.equal(t.chip(1).dataset['invite'], undefined);
    assert.equal(t.chip(2).dataset['invite'], undefined, 'the outline of the next one is enough after that');
  });

  it('tells the card whether a number was pressed with the keyboard, before it acts', async () => {
    /** @type {boolean[]} */
    const presses = [];
    const t = setupCards({ files: ['src/page/ui-kit.js'] });
    const card = t.ns.ui.createCardHost('');
    const tray = t.ns.ui.createTray({
      card,
      config: { protocolVersion: PROTOCOL_VERSION, msg: MSG, err: ERR, target: TARGET },
      count: 2,
      place: 'shelf',
      load: () => Promise.resolve({ ok: true, data: { pngBase64: pngOf(0) } }),
      fallback: () => Promise.resolve({ ok: false, code: 'E_INTERNAL', message: 'x' }),
      onPress: (/** @type {boolean} */ keyboard) => presses.push(keyboard),
      onStatus: () => {},
    });
    const chips = findAll(/** @type {any} */ (tray.element), (e) => e.className === 'chip');
    chips[0]?.dispatch('click', { detail: 0 });
    chips[1]?.dispatch('click', { detail: 1 });
    assert.deepEqual(presses, [true, false]);
  });
});

describe('ui.createTray: a late write of the worker (correctness 7)', () => {
  it('a page write that follows a refused one lands after the worker has written the older item', async () => {
    /** @type {(reply: unknown) => void} */
    let answerWorker = () => {};
    const t = setup({
      replies: {
        // The worker writes the clipboard itself, and answers when it has.
        [MSG.PAGE_CLIPBOARD_FALLBACK]: (msg) =>
          new Promise((resolve) => {
            answerWorker = (reply) => {
              t.clipboard.landed.push(/** @type {any} */ ({ byWorker: msg.item }));
              resolve(reply);
            };
          }),
      },
    });
    // Screenshot 1: the browser refuses the page (a moment without the focus), so the worker is
    // asked to write it.
    t.clipboard.reject = true;
    t.chip(1).dispatch('click');
    await flush();
    await flush();
    assert.equal(t.sentOf(MSG.PAGE_CLIPBOARD_FALLBACK).length, 1);
    // The user clicks 2 while the worker is still at it: the page may write again.
    t.clipboard.reject = false;
    t.chip(2).dispatch('click');
    await flush();
    await flush();
    assert.equal(t.clipboard.landed.length, 0, 'the write of 2 waits for the worker');
    answerWorker({ ok: true, copied: true });
    await flush();
    await flush();
    await flush();
    assert.equal(t.clipboard.landed.length, 2);
    assert.deepEqual(/** @type {any} */ (t.clipboard.landed[0]), { byWorker: 0 }, 'the worker wrote 1 first');
    assert.equal(t.clipboard.landed[1]?.type, 'image/png', 'the page wrote 2 last');
    assert.deepEqual(t.states(), ['idle', 'clip', 'idle', 'idle', 'idle'], 'and the tray says 2, which is true');
  });

  it('with no worker request under way, the page write is not delayed', async () => {
    const t = setup();
    t.chip(1).dispatch('click');
    await flush();
    assert.equal(t.clipboard.landed.length, 1);
  });
});

describe('ui.createTray: another tab or window may change the clipboard (correctness 10)', () => {
  it('a hidden tab lets go of the clipboard and pauses: a paste after the user comes back loads nothing', async () => {
    const t = setup();
    await t.click(2);
    assert.deepEqual(t.states(), ['idle', 'clip', 'idle', 'idle', 'idle']);
    t.page.visibility = 'hidden';
    t.doc.dispatch('visibilitychange');
    assert.deepEqual(t.states(), ['idle', 'done', 'idle', 'idle', 'idle'], 'screenshot 2 shows as copied');
    assert.equal(t.names()[1], 'Screenshot 2 copied');
    assert.deepEqual(t.lastStatus(), { kind: 'next', level: 'info', text: 'Click 1 to copy the next one.' });
    // Another tab wrote the clipboard; the user comes back and pastes an image of their own.
    t.page.visibility = 'visible';
    t.doc.dispatch('visibilitychange');
    t.paste();
    t.timers.advance(1000);
    await flush();
    assert.equal(t.clipboard.writes.length, 1, 'nothing was written after the paste');
    assert.equal(t.tray.state().clip, null);
    // A click goes on as always.
    await t.click(3);
    t.paste();
    t.timers.advance(250);
    await flush();
    assert.deepEqual(t.states(), ['idle', 'done', 'done', 'clip', 'idle']);
  });

  it('a hide while the next write waits after a paste: that write does not happen', async () => {
    const t = setup();
    await t.click(1);
    t.paste();
    t.page.visibility = 'hidden';
    t.doc.dispatch('visibilitychange');
    t.timers.advance(1000);
    await flush();
    assert.equal(t.clipboard.writes.length, 1);
    assert.equal(t.tray.state().paused, true);
  });

  it('the focus leaving for another window lets go too; a frame of the page that takes the focus does not', async () => {
    const t = setup();
    await t.click(1);
    // A frame of this page takes the focus: the window blurs, the document keeps the focus.
    t.win.dispatch('blur');
    t.timers.advance(0);
    assert.equal(t.tray.state().clip, 0);
    // Another window takes it.
    t.page.focused = false;
    t.win.dispatch('blur');
    t.timers.advance(0);
    assert.equal(t.tray.state().clip, null);
    assert.equal(t.tray.state().paused, true);
  });

  it('a write that lands while the tab is hidden is let go at once', async () => {
    /** @type {(reply: unknown) => void} */
    let answer = () => {};
    const t = setup({
      replies: {
        [MSG.PAGE_GET_TILE]: () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
      },
    });
    t.chip(1).dispatch('click');
    t.page.visibility = 'hidden';
    t.doc.dispatch('visibilitychange');
    answer({ ok: true, pngBase64: pngOf(0) });
    await flush();
    await flush();
    assert.equal(t.tray.state().clip, null);
    assert.equal(t.chip(1).dataset['state'], 'done');
  });

  it('a card that closes leaves no timer of its blur behind', () => {
    const t = setup();
    t.win.dispatch('blur');
    t.tray.stop();
    t.card.destroy();
    t.timers.advance(10);
    assert.equal(t.consoleErrors.length, 0);
  });
});

describe('ui.createTray: the end of a capture that a button found (correctness 2, 11)', () => {
  it('end() turns the numbers off for a "gone" code, and says why with the key', async () => {
    const t = setup({ place: 'shelf' });
    assert.equal(t.tray.end('E_INTERNAL'), false);
    assert.ok(t.chips().every((c) => !c.disabled));
    assert.equal(t.tray.end(ERR.SESSION_NOT_FOUND), true);
    assert.ok(t.chips().every((c) => c.disabled));
    assert.deepEqual(t.lastStatus(), {
      kind: 'gone',
      level: 'error',
      text: 'This capture has ended. Capture again with Alt+Shift+S.',
    });
  });
});


describe('ui.createTray: the copy that finish made (the toast)', () => {
  it('while that copy is under way, chip 1 is loading and no chip takes a click', async () => {
    const t = setup();
    t.tray.setExternal('pending');
    assert.equal(t.chip(1).dataset['state'], 'loading');
    assert.ok(t.chips().every((c) => c.disabled === true));
    assert.equal(t.tray.state().loading, 0);
    await t.click(2);
    t.tray.copy('full');
    assert.equal(t.sent.length, 0);
    assert.equal(t.clipboard.writes.length, 0);
  });

  it('adopt: screenshot 1 is on the clipboard, the next one is fetched, and a paste advances', async () => {
    const t = setup();
    t.tray.setExternal('pending');
    t.tray.adopt(0);
    assert.deepEqual(t.states(), ['clip', 'idle', 'idle', 'idle', 'idle']);
    assert.ok(t.chips().every((c) => c.disabled === false));
    assert.equal(t.chip(2).dataset['next'], '');
    assert.equal(t.clipboard.writes.length, 0, 'the tray wrote nothing: the agent did');
    await flush();
    assert.deepEqual(t.sentOf(MSG.PAGE_GET_TILE).map((m) => m.index), [1]);
    t.paste();
    t.timers.advance(250);
    await flush();
    assert.deepEqual(t.states(), ['done', 'clip', 'idle', 'idle', 'idle']);
    assert.deepEqual(await t.landed(), [2]);
  });

  it('a failed copy marks chip 1 with the reason, and a click tries again', async () => {
    const t = setup();
    t.tray.setExternal('pending');
    t.tray.setExternal('failed', 'The page lost the focus.');
    assert.equal(t.chip(1).dataset['state'], 'failed');
    assert.equal(t.chip(1).attributes.get('aria-label'), 'Screenshot 1 was not copied: The page lost the focus.');
    assert.equal(t.chip(1).disabled, false);
    await t.click(1);
    assert.equal(t.chip(1).dataset['state'], 'clip');
    const bare = setup();
    bare.tray.setExternal('failed');
    assert.equal(bare.chip(1).attributes.get('aria-label'), 'Screenshot 1 was not copied: Could not copy screenshot 1. Try again.');
  });

  it('no copy (the setting is off): every chip is idle and ready', () => {
    const t = setup();
    t.tray.setExternal('pending');
    t.tray.setExternal('idle');
    assert.deepEqual(t.states(), ['idle', 'idle', 'idle', 'idle', 'idle']);
    assert.ok(t.chips().every((c) => c.disabled === false));
  });
});

describe('ui.createTray: edges of the queue', () => {
  it('a second copy of the full image that a number replaces leaves "full image copied" as it was', async () => {
    const slow = deferred();
    let hold = false;
    const t = setup({
      replies: {
        [MSG.PAGE_GET_CLIPBOARD]: () => (hold ? slow.promise : { ok: true, pngBase64: pngOf('full') }),
        [MSG.PAGE_GET_TILE]: () => slow.promise,
      },
    });
    t.tray.copy('full');
    await flush();
    assert.equal(t.tray.state().full, 'clip');
    hold = true;
    t.tray.copy('full'); // again, and it is slow this time
    assert.equal(t.tray.state().full, 'loading');
    t.chip(2).dispatch('click'); // the user changes their mind
    assert.equal(t.tray.state().full, 'clip', 'the clipboard still holds the full image');
    assert.equal(t.tray.state().clip, 'full');
  });

  it('a text paste while a clicked number is loading does not leave the tray paused when that number lands', async () => {
    const slow = deferred();
    const t = setup({
      replies: {
        [MSG.PAGE_GET_TILE]: (msg) =>
          msg.index === 2 ? slow.promise : { ok: true, pngBase64: pngOf(msg.index) },
      },
    });
    await t.click(1);
    t.chip(3).dispatch('click');
    t.paste(['text/plain']); // screenshot 1 is not on the clipboard any more
    assert.equal(t.tray.state().paused, true);
    slow.resolve({ ok: true, pngBase64: pngOf(2) });
    await flush();
    assert.equal(t.chip(3).dataset['state'], 'clip');
    assert.equal(t.tray.state().paused, false, 'the user asked for 3: it goes on from 3');
    t.paste();
    t.timers.advance(250);
    await flush();
    assert.equal(t.chip(4).dataset['state'], 'clip');
  });

  it('a fetch that fails for a request that was replaced meanwhile is not shown as a failure', async () => {
    const slow = deferred();
    const t = setup({
      replies: {
        [MSG.PAGE_GET_TILE]: (msg) =>
          msg.index === 0 ? slow.promise : { ok: true, pngBase64: pngOf(msg.index) },
      },
    });
    t.chip(1).dispatch('click');
    await t.click(2);
    slow.resolve({ ok: false, error: { code: ERR.INTERNAL, message: 'Something went wrong.' } });
    await flush();
    assert.deepEqual(t.states(), ['idle', 'clip', 'idle', 'idle', 'idle']);
    assert.equal(t.statuses.filter((s) => s.kind === 'failed').length, 0);
  });
});

describe('ui.createTray: the worker writes in the order of the requests', () => {
  /** A page that cannot write (http:), and a worker whose answers the test holds. */
  function page() {
    /** @type {{ item: unknown, answer: (value: unknown) => void }[]} */
    const asked = [];
    const t = setup({
      replies: {
        [MSG.PAGE_CLIPBOARD_FALLBACK]: (msg) =>
          new Promise((resolve) => {
            asked.push({ item: msg.item, answer: resolve });
          }),
      },
    });
    t.clipboard.missing = true;
    return { t, asked };
  }

  it('a newer request is sent to the worker only after the older one was answered', async () => {
    const { t, asked } = page();
    await t.click(2);
    assert.deepEqual(asked.map((a) => a.item), [1]);
    await t.click(3);
    // The worker may still be writing screenshot 2: a write of the worker cannot be stopped.
    assert.deepEqual(asked.map((a) => a.item), [1], 'screenshot 3 waits');
    assert.deepEqual(t.states(), ['idle', 'idle', 'loading', 'idle', 'idle']);
    asked[0]?.answer({ ok: true, copied: true });
    await flush();
    assert.deepEqual(asked.map((a) => a.item), [1, 2], 'now it is sent: it lands last');
    assert.deepEqual(t.states(), ['idle', 'idle', 'loading', 'idle', 'idle'], 'the older answer changes nothing');
    asked[1]?.answer({ ok: true, copied: true });
    await flush();
    assert.deepEqual(t.states(), ['idle', 'idle', 'clip', 'idle', 'idle']);
  });

  it('a request that was replaced before it was sent is not sent at all', async () => {
    const { t, asked } = page();
    await t.click(1);
    t.chip(2).dispatch('click');
    t.chip(3).dispatch('click');
    t.chip(4).dispatch('click');
    asked[0]?.answer({ ok: true, copied: false });
    await flush();
    assert.deepEqual(asked.map((a) => a.item), [0, 3], 'screenshots 2 and 3 were never asked for');
    asked[1]?.answer({ ok: true, copied: true });
    await flush();
    assert.deepEqual(t.states(), ['idle', 'idle', 'idle', 'clip', 'idle']);
    assert.equal(t.statuses.filter((s) => s.kind === 'blocked').length, 0, 'the old failure is not news');
  });

  it('a worker that never answers an old request does not stop the card from closing', async () => {
    const { t } = page();
    await t.click(1);
    t.tray.stop();
    await flush();
    assert.equal(t.consoleErrors.length, 0);
  });
});
