// @ts-check
/**
 * Tests for the version 2 capture flow of src/page/agent.js:
 *  - frames are placed by what moved (anchors), not by scrollTop;
 *  - a frame whose content moved while it was captured is dropped and taken again;
 *  - a window or a panel that changed size stops the capture, a panel that only moved is followed;
 *  - Auto goes down, then up from the start, and starts by itself;
 *  - what is painted over the area is hidden, sticky elements lose their insets, scrollbars that
 *    take room stay;
 *  - Finish copies AI screenshot 1 and names what it does.
 *
 * The agent runs in a node:vm context. The page is a model: a scroll position, and the content as
 * a list of items with a content coordinate. An item is on screen at `box.y + y - scrollTop`. The
 * fake page-lib picks anchors among the items and measures them like the real one does. A test
 * can grow the content above (scroll anchoring keeps it in place), move it, or detach the items.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { ERR, MSG, PROTOCOL_VERSION, TARGET, isFrameMeta } from '../../src/shared/protocol.js';
import { DEFAULT_SETTINGS } from '../../src/shared/settings.js';

const read = (/** @type {string} */ path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const AGENT_SOURCE = read('../../src/page/agent.js');
const UI_KIT_SOURCE = read('../../src/page/ui-kit.js');

const SESSION_ID = '11111111-1111-4111-8111-111111111111';
const PNG_BASE64 = 'iVBORw0KGgo=';
/** The visible box of the scroller, and the region the user drags (inside it). */
const BOX = Object.freeze({ x: 100, y: 100, width: 600, height: 500 });
const REGION = Object.freeze({ x: 150, y: 120, width: 400, height: 400 });
/** One step: the region height 400 minus the overlap 100. */
const STEP = 300;
/** The offset of the region in the box: contentY = scrollTop + 20. */
const OFFSET = REGION.y - BOX.y;
const MSG_MOVING = 'The page keeps moving. Spool could not verify this step.';
const MSG_RESIZED =
  'The window or the panel changed size. Finish now to keep what you have, or cancel and start again.';

const flush = () => new Promise((resolve) => setImmediate(resolve));
/**
 * Lets the agent run until it waits for nothing (a whole Auto run takes a few turns of the event
 * loop per step): until no message was sent for 10 turns in a row.
 * @param {() => number} [count]  How many messages were sent so far.
 */
async function settleAll(count = () => 0) {
  let quiet = 0;
  let seen = count();
  for (let i = 0; i < 20_000 && quiet < 10; i++) {
    await flush();
    const now = count();
    quiet = now === seen ? quiet + 1 : 0;
    seen = now;
  }
}

/** @param {unknown} v @returns {any} */
const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

/**
 * @typedef {{ name: string, y: number, height: number, isConnected: boolean, style: Record<string, string> }} Item
 */

/**
 * @param {Partial<import('../../src/shared/types.js').Settings>} [settings]
 * @param {{ scrollTop?: number, max?: number, reversed?: boolean, classicScrollbar?: boolean }} [options]
 */
function harness(settings = {}, options = {}) {
  const reversed = options.reversed === true;
  const page = {
    scrollTop: options.scrollTop ?? 0,
    /** The largest scroll position (0 for a column-reverse scroller, whose top is negative). */
    max: options.max ?? 2000,
    min: 0,
    /** Content above the first item (grows when content loads above). */
    pad: 0,
  };
  if (reversed) {
    page.min = -(options.max ?? 2000);
    page.max = 0;
  }
  /** Items every 50 CSS px of content, each 40 px tall. @type {Item[]} */
  const items = [];
  for (let y = 0; y < 3000; y += 50) {
    items.push({ name: `item${y}`, y, height: 40, isConnected: true, style: {} });
  }
  /** Content coordinate of the top of the range: items are placed from it. */
  const contentTop = () => page.min;
  /** @param {Item} item */
  const topOf = (item) => BOX.y + page.pad + item.y - (page.scrollTop - contentTop());
  /** @type {{ box: { x: number, y: number, width: number, height: number } }} */
  const layout = { box: { ...BOX } };
  const scroller = { name: 'scroller', style: /** @type {Record<string, string>} */ ({}) };
  const html = { name: 'html', style: /** @type {Record<string, string>} */ ({}) };
  const target = { kind: 'element', el: scroller, box: { ...BOX } };
  /** @type {{ el: any, kind: string }[]} */
  const pinned = [];
  /** @type {string[]} */
  const events = [];
  /** @type {Record<string, any>[]} */
  const sent = [];
  /** @type {Record<string, unknown[]>} */
  const queues = {};
  /** Called while a step settles (after the scroll, before the frame). @type {(() => void) | null} */
  let onSettle = null;
  /** Called when a frame is captured (before the reply). @type {((n: number) => void) | null} */
  let onCapture = null;
  let stored = 0;
  let captures = 0;
  /** @type {{ onRegion(r: any): void, onCommand(c: string): void, copyOnDone?: boolean, autoSave?: boolean } | null} */
  let handlers = null;
  /** @type {any[]} */
  const statuses = [];
  /** @type {any[]} */
  const sessions = [];
  /** @type {{ images: Promise<Blob>[] }[]} */
  const writes = [];
  const clipboard = { reject: false };
  /** @type {any[]} */
  const toasts = [];
  /** @type {string[]} */
  const copies = [];

  /** @param {string} type @param {unknown} fallback */
  function next(type, fallback) {
    const queue = queues[type];
    if (queue && queue.length > 0) {
      const entry = queue.shift();
      return typeof entry === 'function' ? entry() : entry;
    }
    return fallback;
  }

  /** @param {Record<string, any>} msg */
  function reply(msg) {
    switch (msg['type']) {
      case MSG.PAGE_CAPTURE_FRAME: {
        captures += 1;
        onCapture?.(captures);
        const queued = next(MSG.PAGE_CAPTURE_FRAME, undefined);
        if (queued !== undefined) return queued;
        stored += 1;
        return {
          ok: true,
          intake: {
            index: stored - 1,
            sliceCount: stored,
            totalHeightPx: stored * 600,
            tileCount: 1,
            seam: { status: stored === 1 ? 'first' : 'exact' },
          },
        };
      }
      case MSG.PAGE_DROP_FRAME: {
        const answer = next(MSG.PAGE_DROP_FRAME, { ok: true, dropped: true });
        if (answer && /** @type {any} */ (answer).dropped === true) stored -= 1;
        return answer;
      }
      case MSG.PAGE_FINISH:
        return {
          ok: true,
          summary: { sessionId: SESSION_ID, widthPx: 600, heightPx: 4000, tileCount: 3, warnings: [] },
        };
      case MSG.PAGE_GET_TILE:
        return next(MSG.PAGE_GET_TILE, { ok: true, pngBase64: PNG_BASE64 });
      case MSG.PAGE_CLIPBOARD_FALLBACK:
        return next(MSG.PAGE_CLIPBOARD_FALLBACK, { ok: true, copied: true });
      default:
        return { ok: true };
    }
  }

  class FakeClipboardItem {
    /** @param {Record<string, Promise<Blob>>} data */
    constructor(data) {
      this.data = data;
    }
  }

  const lib = {
    findScrollTarget: () => target,
    clipRect: (/** @type {any} */ a, /** @type {any} */ b) => {
      const x = Math.max(a.x, b.x);
      const y = Math.max(a.y, b.y);
      const w = Math.min(a.x + a.width, b.x + b.width) - x;
      const h = Math.min(a.y + a.height, b.y + b.height) - y;
      return w < 1 || h < 1 ? null : { x, y, width: w, height: h };
    },
    getScrollTop: () => page.scrollTop,
    maxScrollTop: () => Math.max(0, page.max - page.min),
    scrollRange: () => ({ min: page.min, max: page.max }),
    setScrollTop: (/** @type {unknown} */ _t, /** @type {number} */ top) => {
      events.push(`scroll:${top}`);
      page.scrollTop = Math.min(page.max, Math.max(page.min, top));
    },
    contentYOf: (/** @type {any} */ t, /** @type {any} */ rect) => page.scrollTop + rect.y - t.box.y,
    targetBox: () => ({ ...layout.box }),
    scrollbarTakesSpace: (/** @type {any} */ el) => el === scroller && options.classicScrollbar === true,
    createOverlayScanner: () => ({ collect: () => [...pinned] }),
    pickAnchors: (/** @type {unknown} */ _t, /** @type {any} */ band) =>
      items
        .filter((item) => {
          const top = topOf(item);
          return item.isConnected && top >= band.y && top + item.height <= band.y + band.height;
        })
        .slice(0, 3)
        .map((item) => ({ el: item, top: topOf(item) })),
    anchorShift: (/** @type {{ el: Item, top: number }[]} */ anchors) => {
      const shifts = anchors.filter((a) => a.el.isConnected).map((a) => a.top - topOf(a.el));
      if (shifts.length === 0) return null;
      shifts.sort((a, b) => a - b);
      const mid = shifts.length >> 1;
      return shifts.length % 2 ? shifts[mid] : ((shifts[mid - 1] ?? 0) + (shifts[mid] ?? 0)) / 2;
    },
    createStyleJar: () => {
      /** @type {{ el: any, prop: string, old: string | undefined }[]} */
      let saved = [];
      return {
        set(/** @type {any} */ el, /** @type {string} */ prop, /** @type {string} */ value) {
          if (!saved.some((x) => x.el === el && x.prop === prop)) saved.push({ el, prop, old: el.style[prop] });
          el.style[prop] = value;
          events.push(`set:${el.name}:${prop}:${value}`);
        },
        restoreAll() {
          events.push('restoreAll');
          for (const { el, prop, old } of saved.reverse()) {
            if (old === undefined) delete el.style[prop];
            else el.style[prop] = old;
          }
          saved = [];
        },
        get size() {
          return saved.length;
        },
      };
    },
    nextFrames: () => Promise.resolve(),
    sleep: () => {
      const fn = onSettle;
      fn?.();
      return Promise.resolve();
    },
  };

  const sandbox = /** @type {Record<string, any>} */ ({
    chrome: {
      runtime: {
        id: 'ext-id',
        sendMessage: (/** @type {Record<string, any>} */ msg) => {
          sent.push(clone(msg));
          return Promise.resolve(reply(msg));
        },
      },
    },
    document: { title: 'Test page', documentElement: html },
    innerWidth: 1000,
    innerHeight: 800,
    devicePixelRatio: 1,
    setInterval: () => 1,
    clearInterval: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    navigator: {
      clipboard: {
        write: (/** @type {FakeClipboardItem[]} */ list) => {
          writes.push({ images: list.map((item) => item.data['image/png']) });
          if (clipboard.reject) return Promise.reject(new Error('NotAllowedError'));
          return Promise.all(list.map((item) => item.data['image/png'])).then(() => undefined);
        },
      },
    },
    ClipboardItem: FakeClipboardItem,
    atob,
    Blob,
    __spool: {
      config: {
        protocolVersion: PROTOCOL_VERSION,
        sessionId: SESSION_ID,
        settings: { ...DEFAULT_SETTINGS, overlapCss: 100, settleMs: 0, autoStart: false, ...settings },
        msg: MSG,
        err: ERR,
        target: TARGET,
      },
      lib,
      overlay: {
        createOverlay: (/** @type {any} */ h) => {
          handlers = h;
          return {
            host: {},
            keepOnTop() {},
            beginSelect() {},
            showSession: (/** @type {any} */ rect) => void sessions.push(clone(rect)),
            setStatus: (/** @type {any} */ status) => void statuses.push(clone(status)),
            setBusy() {},
            hideForCapture: () => Promise.resolve(),
            showAfterCapture() {},
            destroy: () => void events.push('destroy'),
          };
        },
      },
      toast: {
        show: (/** @type {any} */ opts) => {
          toasts.push(opts);
          return { setCopy: (/** @type {string} */ state) => void copies.push(state), close() {} };
        },
        dismiss() {},
      },
    },
  });
  vm.createContext(sandbox);
  vm.runInContext(UI_KIT_SOURCE, sandbox, { filename: 'ui-kit.js' });
  vm.runInContext(AGENT_SOURCE, sandbox, { filename: 'agent.js' });

  return {
    sandbox,
    page,
    items,
    layout,
    scroller,
    html,
    pinned,
    events,
    sent,
    statuses,
    sessions,
    writes,
    clipboard,
    toasts,
    copies,
    handlers: () => handlers,
    /** Content loads above the viewport: everything moves down, scroll anchoring follows. @param {number} by */
    growAbove(by) {
      page.pad += by;
      page.max += by;
      page.scrollTop += by;
    },
    /** @param {(() => void) | null} fn */
    settleHook(fn) {
      onSettle = fn;
    },
    /** @param {((n: number) => void) | null} fn */
    captureHook(fn) {
      onCapture = fn;
    },
    /** @param {string} type @param {unknown[]} replies */
    queue(type, ...replies) {
      queues[type] = [...(queues[type] ?? []), ...replies];
    },
    /** FrameMeta of every capture-frame message. */
    frames: () => sent.filter((m) => m['type'] === MSG.PAGE_CAPTURE_FRAME).map((m) => m['meta']),
    /** @param {string} type */
    messages: (type) => sent.filter((m) => m['type'] === type),
    status: () => statuses.at(-1),
    /** Waits until the agent is idle. */
    idle: () => settleAll(() => sent.length + statuses.length),
    async begin() {
      sandbox['__spool'].agent.start();
      handlers?.onRegion({ ...REGION });
      await settleAll(() => sent.length + statuses.length);
    },
    /** @param {string} name */
    async cmd(name) {
      handlers?.onCommand(name);
      await settleAll(() => sent.length + statuses.length);
    },
    done() {
      handlers?.onCommand('done');
    },
  };
}

/** [direction, contentY] of every frame. @param {ReturnType<typeof harness>} h */
const log = (h) => h.frames().map((/** @type {any} */ f) => [f.direction, f.contentY]);

describe('frames are placed by what moved, not by scrollTop', () => {
  it('the next frame is placed by the anchor, not by scrollTop', async () => {
    const h = harness();
    await h.begin();
    // While the step settles, 500 px of content loads above the viewport. Scroll anchoring adds
    // them to scrollTop, so scrollTop moved by 800 but the content by 300 (one step).
    h.settleHook(() => {
      h.settleHook(null);
      h.growAbove(500);
    });
    await h.cmd('down');
    assert.equal(h.page.scrollTop, STEP + 500);
    assert.deepEqual(log(h), [
      ['initial', OFFSET],
      ['down', OFFSET + STEP], // not OFFSET + 800: no duplicate band
    ]);
    await h.cmd('down');
    assert.deepEqual(log(h).at(-1), ['down', OFFSET + 2 * STEP]);
  });

  it('older messages prepended while going up: the frame is placed by the anchors, not spliced', async () => {
    const h = harness({}, { scrollTop: 1000 });
    await h.begin();
    h.settleHook(() => {
      h.settleHook(null);
      h.growAbove(2000); // a page of older messages loads at the top
    });
    await h.cmd('up');
    await h.cmd('up');
    assert.deepEqual(log(h), [
      ['initial', 1000 + OFFSET],
      ['up', 1000 + OFFSET - STEP],
      ['up', 1000 + OFFSET - 2 * STEP],
    ]);
  });

  it('content that loads above the first frame gets a negative contentY, and the frame check takes it', async () => {
    const h = harness({}, { scrollTop: STEP });
    await h.begin();
    h.settleHook(() => {
      h.settleHook(null);
      h.growAbove(2000); // older messages load while the first up step settles
    });
    await h.cmd('up');
    await h.cmd('up');
    await h.cmd('up');
    // The first frame has its place in the scroll range; the frames above it count down from there.
    assert.deepEqual(log(h), [
      ['initial', STEP + OFFSET],
      ['up', OFFSET],
      ['up', OFFSET - STEP],
      ['up', OFFSET - 2 * STEP],
    ]);
    for (const meta of h.frames()) assert.equal(isFrameMeta(meta), true, JSON.stringify(meta));
  });

  it('a detached anchor falls back to scrollTop', async () => {
    const h = harness();
    await h.begin();
    h.settleHook(() => {
      h.settleHook(null);
      for (const item of h.items) item.isConnected = false; // the list was rendered again
    });
    await h.cmd('down');
    assert.deepEqual(log(h), [
      ['initial', OFFSET],
      ['down', OFFSET + STEP],
    ]);
  });

  it('a stray scroll is put back by the anchors; scroll anchoring alone is not a stray scroll', async () => {
    const h = harness();
    await h.begin();
    await h.cmd('down'); // at 300
    h.growAbove(400); // anchoring: scrollTop 700, the content did not move
    h.events.length = 0;
    await h.cmd('down');
    assert.deepEqual(
      h.events.filter((e) => e.startsWith('scroll:')),
      ['scroll:1000'],
      'no scroll back, only the step (700 + 300)',
    );
    assert.deepEqual(log(h).at(-1), ['down', OFFSET + 2 * STEP]);

    h.page.scrollTop += 120; // the user scrolled: the content moved
    h.events.length = 0;
    await h.cmd('down');
    assert.deepEqual(h.events.filter((e) => e.startsWith('scroll:')), ['scroll:1000', 'scroll:1300']);
    assert.deepEqual(log(h).at(-1), ['down', OFFSET + 3 * STEP]);
  });

  it('a step that moves no content is the end, also when scrollTop changed', async () => {
    const h = harness({}, { scrollTop: 1700 });
    await h.begin();
    await h.cmd('down'); // 2000
    h.settleHook(() => {
      h.settleHook(null);
      h.growAbove(100); // scrollTop changes, the content stays
    });
    await h.cmd('down');
    assert.equal(h.frames().length, 2, 'no frame at the end');
    assert.equal(h.status().atEnd, true);
  });

  it('a column-reverse scroller (scrollTop from -max to 0) can step up from the bottom', async () => {
    const h = harness({}, { scrollTop: 0, reversed: true });
    await h.begin();
    await h.cmd('up');
    await h.cmd('up');
    assert.equal(h.page.scrollTop, -2 * STEP);
    assert.deepEqual(log(h), [
      ['initial', 2000 + OFFSET],
      ['up', 2000 + OFFSET - STEP],
      ['up', 2000 + OFFSET - 2 * STEP],
    ]);
    assert.ok(h.status().progress < 1 && h.status().progress > 0);
  });
});

describe('a frame whose content moved during the capture', () => {
  it('a frame is dropped and taken again when the content moved during the capture', async () => {
    const h = harness();
    await h.begin();
    h.captureHook((n) => {
      if (n === 2) h.page.scrollTop += 5; // the content moves 5 px while frame 2 is taken
    });
    await h.cmd('down');
    assert.deepEqual(h.messages(MSG.PAGE_DROP_FRAME), [
      { v: 1, target: 'sw', type: 'page/drop-frame', sessionId: SESSION_ID, index: 1 },
    ]);
    assert.deepEqual(log(h), [
      ['initial', OFFSET],
      ['down', OFFSET + STEP],
      ['down', OFFSET + STEP + 5], // taken again where the content is now
    ]);
    assert.equal(h.status().level, 'info');
    assert.equal(h.status().slices, 2);
  });

  it('a refused drop keeps the frame and warns', async () => {
    for (const refusal of [
      { ok: true, dropped: false },
      { ok: false, error: { code: 'E_BAD_MESSAGE', message: 'Unknown message.' } },
    ]) {
      const h = harness();
      await h.begin();
      h.captureHook((n) => {
        if (n === 2) h.page.scrollTop += 5;
      });
      h.queue(MSG.PAGE_DROP_FRAME, refusal);
      await h.cmd('down');
      assert.equal(h.frames().length, 2, JSON.stringify(refusal));
      assert.equal(h.status().level, 'warn');
      assert.equal(h.status().message, MSG_MOVING);
      // The capture goes on from the frame that stayed.
      await h.cmd('down');
      assert.equal(h.frames().length, 3);
    }
  });

  it('takes a frame again at most twice, then keeps it and warns', async () => {
    const h = harness();
    await h.begin();
    h.captureHook((n) => {
      if (n >= 2) h.page.scrollTop += 3; // the page keeps moving
    });
    await h.cmd('down');
    assert.equal(h.frames().length, 4, 'the frame and two more tries');
    assert.equal(h.messages(MSG.PAGE_DROP_FRAME).length, 2);
    assert.equal(h.status().message, MSG_MOVING);
  });

  it('a duplicate needs no drop: it is taken again without one', async () => {
    const h = harness();
    await h.begin();
    h.captureHook((n) => {
      if (n === 2) h.page.scrollTop += 5;
    });
    h.queue(MSG.PAGE_CAPTURE_FRAME, {
      ok: true,
      intake: { index: -1, sliceCount: 1, totalHeightPx: 600, tileCount: 1, seam: { status: 'duplicate' } },
    });
    await h.cmd('down');
    assert.equal(h.messages(MSG.PAGE_DROP_FRAME).length, 0);
    assert.equal(h.frames().length, 3);
  });
});

describe('the window or the panel changed', () => {
  it('a larger window stops the capture', async () => {
    const h = harness({ autoStart: true });
    h.settleHook(() => {
      if (h.frames().length === 3) h.sandbox['innerWidth'] = 1200; // maximised during Auto
    });
    await h.begin();
    assert.equal(h.frames().length, 3, 'no frame after the change');
    assert.equal(h.status().level, 'error');
    assert.equal(h.status().message, MSG_RESIZED);
    assert.equal(h.status().auto, false, 'Auto stopped');
  });

  it('a panel that changed size stops the capture', async () => {
    const h = harness();
    await h.begin();
    h.layout.box = { ...h.layout.box, height: BOX.height + 40 };
    await h.cmd('down');
    assert.equal(h.frames().length, 1);
    assert.equal(h.status().message, MSG_RESIZED);
  });

  it('a panel that only moved before the second frame: the first is dropped and taken again there', async () => {
    const h = harness();
    await h.begin();
    h.layout.box = { ...h.layout.box, y: BOX.y - 40 }; // a header collapsed on the first scroll
    await h.cmd('down');
    assert.deepEqual(h.messages(MSG.PAGE_DROP_FRAME).map((m) => m['index']), [0]);
    const frames = h.frames();
    assert.equal(frames.length, 2);
    assert.equal(frames[1].direction, 'initial');
    assert.deepEqual(frames[1].rect, { ...REGION, y: REGION.y - 40 });
    assert.deepEqual(h.sessions.at(-1), { ...REGION, y: REGION.y - 40 }, 'the outline follows');
    // From there the capture goes on as usual.
    await h.cmd('down');
    assert.equal(h.frames().at(-1).direction, 'down');
    assert.deepEqual(h.frames().at(-1).rect, { ...REGION, y: REGION.y - 40 });
  });

  it('a panel that moved later, or whose first frame cannot be dropped, stops the capture', async () => {
    const later = harness();
    await later.begin();
    await later.cmd('down');
    later.layout.box = { ...later.layout.box, y: BOX.y - 40 };
    await later.cmd('down');
    assert.equal(later.frames().length, 2);
    assert.equal(later.status().message, MSG_RESIZED);

    const refused = harness();
    await refused.begin();
    refused.queue(MSG.PAGE_DROP_FRAME, { ok: false, error: { code: 'E_BAD_MESSAGE', message: 'Unknown message.' } });
    refused.layout.box = { ...refused.layout.box, y: BOX.y - 40 };
    await refused.cmd('down');
    assert.equal(refused.frames().length, 1);
    assert.equal(refused.status().message, MSG_RESIZED);
  });
});

describe('Auto goes both ways and starts by itself', () => {
  it('Auto goes down, then up from the start position', async () => {
    const h = harness({}, { scrollTop: 1000 });
    await h.begin();
    await h.cmd('auto');
    const directions = h.frames().map((/** @type {any} */ f) => f.direction);
    // Down to the end (1300, 1600, 1900, 2000), back to 1000 without a frame, up to the top.
    assert.deepEqual(directions, ['initial', 'down', 'down', 'down', 'down', 'up', 'up', 'up', 'up']);
    assert.deepEqual(log(h).slice(5), [
      ['up', 700 + OFFSET],
      ['up', 400 + OFFSET],
      ['up', 100 + OFFSET],
      ['up', OFFSET],
    ]);
    assert.ok(h.statuses.some((s) => s.auto && s.message === 'Auto: going down…'));
    assert.ok(h.statuses.some((s) => s.auto && s.message === 'Auto: going up…'));
    assert.equal(h.status().message, 'Reached the top.');
    assert.equal(h.status().auto, false);
  });

  it('Auto from the bottom goes up at once; from the top it only goes down', async () => {
    const bottom = harness({}, { scrollTop: 2000 });
    await bottom.begin();
    await bottom.cmd('auto');
    const way = bottom.frames().map((/** @type {any} */ f) => f.direction);
    assert.equal(way[1], 'up', 'the way down ended at once');
    assert.ok(way.slice(1).every((d) => d === 'up'));
    assert.equal(bottom.page.scrollTop, 0);

    const top = harness();
    await top.begin();
    await top.cmd('auto');
    assert.ok(top.frames().slice(1).every((/** @type {any} */ f) => f.direction === 'down'));
    assert.equal(top.status().atEnd, true);
    assert.equal(top.status().message, '');
  });

  it('Auto starts by itself unless the setting is off', async () => {
    const on = harness({ autoStart: true }, { scrollTop: 600 });
    await on.begin();
    assert.ok(on.frames().length > 3, 'Auto ran after the first frame');
    assert.equal(on.page.scrollTop, 0, 'down to the end, then up to the top');
    assert.ok(on.statuses.some((s) => s.auto));

    const off = harness({ autoStart: false });
    await off.begin();
    assert.equal(off.frames().length, 1, 'only the first frame');
    assert.ok(!off.statuses.some((s) => s.auto));
  });

  it('Stop during the way down leaves the manual steps, and no way up', async () => {
    const h = harness({ autoStart: true }, { scrollTop: 1000 });
    h.settleHook(() => {
      if (h.frames().length === 2) h.handlers()?.onCommand('auto'); // Stop
    });
    await h.begin();
    assert.ok(h.frames().every((/** @type {any} */ f) => f.direction !== 'up'));
    assert.equal(h.status().auto, false);
    assert.equal(h.status().message, '', 'the Auto text goes with Auto');
    const before = h.frames().length;
    await h.cmd('down');
    assert.equal(h.frames().length, before + 1);
  });

  describe('Auto pressed again goes on where the content is still missing', () => {
    /**
     * Makes the fake service worker answer like the real one for a frame at a place that is stored
     * already: a duplicate (index -1), nothing stored.
     * @param {ReturnType<typeof harness>} h
     */
    function storeLikeTheWorker(h) {
      /** @type {number[]} */
      const stored = [];
      h.captureHook(() => {
        const y = h.frames().at(-1).contentY;
        if (stored.some((at) => Math.abs(at - y) <= 1)) {
          h.queue(MSG.PAGE_CAPTURE_FRAME, {
            ok: true,
            intake: {
              index: -1,
              sliceCount: stored.length,
              totalHeightPx: stored.length * 600,
              tileCount: 1,
              seam: { status: 'duplicate' },
            },
          });
        } else {
          stored.push(y);
        }
      });
      return stored;
    }

    /** Stops Auto (its button) while the step after the `n`-th up frame settles. @param {ReturnType<typeof harness>} h @param {number} n */
    function stopAfterUpFrames(h, n) {
      h.settleHook(() => {
        if (h.frames().filter((/** @type {any} */ f) => f.direction === 'up').length !== n) return;
        h.settleHook(null);
        h.handlers()?.onCommand('auto');
      });
    }

    const ALL = [0, 100, 400, 700, 1000, 1300, 1600, 1900, 2000].map((top) => top + OFFSET);
    /** @param {number[]} stored */
    const sorted = (stored) => [...stored].sort((a, b) => a - b);

    it('Stop on the way up, then Auto: it goes on up from the highest frame, not down', async () => {
      const h = harness({}, { scrollTop: 1000 });
      const stored = storeLikeTheWorker(h);
      await h.begin();
      stopAfterUpFrames(h, 1);
      await h.cmd('auto');
      assert.equal(h.page.scrollTop, 400, 'stopped after the frame at 400');
      const before = h.frames().length;
      await h.cmd('auto');
      assert.deepEqual(log(h).slice(before), [
        ['up', 100 + OFFSET],
        ['up', OFFSET],
      ]);
      assert.equal(h.status().message, 'Reached the top.');
      assert.deepEqual(sorted(stored), ALL);
    });

    it('a tab switch on the way up, then Auto: the missed frame first, then up to the top', async () => {
      const h = harness({}, { scrollTop: 1000 });
      const stored = storeLikeTheWorker(h);
      await h.begin();
      const hidden = { ok: false, error: { code: ERR.TAB_NOT_VISIBLE, message: 'hidden' } };
      h.captureHook((n) => {
        // The second up frame (at 400) meets a hidden tab.
        if (n === 7) h.queue(MSG.PAGE_CAPTURE_FRAME, hidden);
        else if (n < 7) stored.push(h.frames().at(-1).contentY);
      });
      await h.cmd('auto');
      assert.equal(h.status().message, 'Go back to this tab to continue.');
      storeLikeTheWorker(h).push(...stored);
      const before = h.frames().length;
      await h.cmd('auto');
      assert.deepEqual(log(h).slice(before), [
        ['up', 400 + OFFSET],
        ['up', 100 + OFFSET],
        ['up', OFFSET],
      ]);
      assert.equal(h.status().message, 'Reached the top.');
    });

    it('a manual step down between two Auto runs: Auto goes back to the highest frame and up', async () => {
      const h = harness({}, { scrollTop: 1000 });
      const stored = storeLikeTheWorker(h);
      await h.begin();
      stopAfterUpFrames(h, 1);
      await h.cmd('auto');
      await h.cmd('down'); // over a stored row: a duplicate
      assert.equal(h.page.scrollTop, 700);
      const before = h.frames().length;
      await h.cmd('auto');
      assert.deepEqual(log(h).slice(before), [
        ['up', 100 + OFFSET],
        ['up', OFFSET],
      ]);
      assert.equal(h.status().message, 'Reached the top.');
      assert.deepEqual(sorted(stored), ALL);
    });

    it('manual steps up before Auto: it goes down from the lowest frame, then up', async () => {
      const h = harness({}, { scrollTop: 1000 });
      const stored = storeLikeTheWorker(h);
      await h.begin();
      for (let i = 0; i < 3; i++) await h.cmd('up'); // 700, 400, 100
      const before = h.frames().length;
      await h.cmd('auto');
      assert.deepEqual(log(h).slice(before), [
        ['down', 1300 + OFFSET],
        ['down', 1600 + OFFSET],
        ['down', 1900 + OFFSET],
        ['down', 2000 + OFFSET],
        ['up', OFFSET],
      ]);
      assert.equal(h.status().message, 'Reached the top.');
      assert.deepEqual(sorted(stored), ALL);
    });

    it('a tab switch on the way down, then Auto: down from there, then up', async () => {
      const h = harness({}, { scrollTop: 1000 });
      const stored = storeLikeTheWorker(h);
      await h.begin();
      const hidden = { ok: false, error: { code: ERR.TAB_NOT_VISIBLE, message: 'hidden' } };
      h.captureHook((n) => {
        if (n === 3) h.queue(MSG.PAGE_CAPTURE_FRAME, hidden); // the frame at 1600
        else stored.push(h.frames().at(-1).contentY);
      });
      await h.cmd('auto');
      storeLikeTheWorker(h).push(...stored);
      const before = h.frames().length;
      await h.cmd('auto');
      assert.deepEqual(
        log(h).slice(before).map(([d]) => d),
        ['down', 'down', 'down', 'up', 'up', 'up', 'up'],
      );
      assert.deepEqual(log(h).at(before), ['down', 1600 + OFFSET], 'the missed frame first');
      assert.equal(h.status().message, 'Reached the top.');
    });

    it('everything captured, then Auto: it checks the end from the lowest frame and adds nothing', async () => {
      const h = harness({}, { scrollTop: 1000 });
      storeLikeTheWorker(h);
      await h.begin();
      await h.cmd('auto');
      const before = h.frames().length;
      await h.cmd('auto');
      assert.equal(h.frames().length, before, 'no frame: the end is where it was');
      assert.equal(h.status().atEnd, true);
      assert.notEqual(h.status().message, 'No new content found.');
    });

    it('a panel that moved before the second frame: the end reached before it does not count', async () => {
      const h = harness({}, { scrollTop: 2000 });
      await h.begin();
      await h.cmd('down'); // the end: no frame
      assert.equal(h.status().atEnd, true);
      h.layout.box = { ...h.layout.box, y: BOX.y - 40 }; // the area follows on the next frame
      await h.cmd('up');
      assert.deepEqual(h.messages(MSG.PAGE_DROP_FRAME).map((m) => m['index']), [0]);
      const before = h.frames().length;
      await h.cmd('auto');
      // The frame at the end was dropped with the old area: Auto goes down to it again, then up.
      assert.equal(log(h)[before]?.[0], 'down', 'the end is captured again');
      assert.equal(h.page.scrollTop, 0);
      assert.equal(h.status().message, 'Reached the top.');
    });
  });

  it('says the length limit with the number of the setting', async () => {
    const h = harness({ maxHeightCss: 1000 });
    await h.begin();
    await h.cmd('auto');
    assert.equal(h.status().message, 'Reached the length limit (1,000 px). Finish, or raise it in Settings.');
    assert.equal(h.status().level, 'warn');
    const big = harness({ maxHeightCss: 12_500 }, { max: 20_000 });
    for (let y = 3000; y < 20_000; y += 50) {
      big.items.push({ name: `item${y}`, y, height: 40, isConnected: true, style: {} });
    }
    await big.begin();
    await big.cmd('auto');
    assert.equal(big.status().message, 'Reached the length limit (12,500 px). Finish, or raise it in Settings.');
  });
});

describe('what is painted over the area, and the scrollbars', () => {
  it('an overlay outside the scroller is hidden like a fixed element, without a transition', async () => {
    const h = harness();
    const composer = { name: 'composer', style: {} };
    h.pinned.push({ el: composer, kind: 'overlay' });
    await h.begin();
    assert.deepEqual(
      h.events.filter((e) => e.startsWith('set:composer')),
      ['set:composer:transition-property:none', 'set:composer:visibility:hidden', 'set:composer:opacity:0'],
    );
  });

  it('a sticky element keeps its position and loses its insets', async () => {
    const h = harness();
    const header = { name: 'header', style: /** @type {Record<string, string>} */ ({ position: 'sticky' }) };
    h.pinned.push({ el: header, kind: 'sticky' });
    await h.begin();
    assert.deepEqual(header.style, {
      position: 'sticky',
      top: 'auto',
      bottom: 'auto',
      'inset-block-start': 'auto',
      'inset-block-end': 'auto',
    });
    await h.cmd('cancel');
    assert.deepEqual(header.style, { position: 'sticky' });
  });

  it('a classic scrollbar that takes room is not hidden; an overlay scrollbar is', async () => {
    const classic = harness({}, { classicScrollbar: true });
    await classic.begin();
    assert.equal(classic.scroller.style['scrollbar-width'], undefined);
    assert.equal(classic.html.style['scrollbar-width'], 'none');

    const overlay = harness();
    await overlay.begin();
    assert.equal(overlay.scroller.style['scrollbar-width'], 'none');
  });

  it('on close the styles come back first, then the scroll position', async () => {
    const h = harness({}, { scrollTop: 500 });
    await h.begin();
    await h.cmd('down');
    h.events.length = 0;
    await h.cmd('cancel');
    assert.deepEqual(h.events.slice(0, 2), ['restoreAll', 'scroll:500']);
    assert.equal(h.page.scrollTop, 500);
  });
});

describe('Finish copies AI screenshot 1', () => {
  it('finish asks for tile 0 and falls back with item 0', async () => {
    const h = harness();
    await h.begin();
    h.done();
    assert.equal(h.writes.length, 1, 'the write starts in the gesture');
    await h.idle();
    assert.deepEqual(h.messages(MSG.PAGE_GET_TILE).map((m) => m['index']), [0]);
    assert.equal(h.messages(MSG.PAGE_GET_CLIPBOARD).length, 0);
    assert.deepEqual(h.copies, ['copied']);

    const refused = harness();
    refused.clipboard.reject = true;
    await refused.begin();
    refused.done();
    await refused.idle();
    assert.deepEqual(refused.messages(MSG.PAGE_CLIPBOARD_FALLBACK).map((m) => m['item']), [0]);
    assert.deepEqual(refused.copies, ['copied']);

    // A fallback that is not there yet (an error reply) ends as "failed".
    const missing = harness();
    missing.clipboard.reject = true;
    missing.queue(MSG.PAGE_CLIPBOARD_FALLBACK, { ok: false, error: { code: 'E_BAD_MESSAGE', message: 'Unknown message.' } });
    await missing.begin();
    missing.done();
    await missing.idle();
    assert.deepEqual(missing.copies, ['failed']);
  });

  it('with copyOnDone off: no write, no tile, and the toast says "skipped"', async () => {
    const h = harness({ copyOnDone: false });
    await h.begin();
    h.done();
    await h.idle();
    assert.equal(h.writes.length, 0);
    assert.equal(h.messages(MSG.PAGE_GET_TILE).length, 0);
    assert.equal(h.messages(MSG.PAGE_CLIPBOARD_FALLBACK).length, 0);
    assert.equal(h.toasts[0].copy, 'skipped');
  });

  it('the finish button follows copyOnDone and autoSave (the agent tells the overlay)', async () => {
    for (const [copyOnDone, autoSave] of [
      [true, false],
      [true, true],
      [false, true],
      [false, false],
    ]) {
      const h = harness({ copyOnDone, autoSave });
      await h.begin();
      assert.equal(h.handlers()?.copyOnDone, copyOnDone);
      assert.equal(h.handlers()?.autoSave, autoSave);
    }
  });
});
