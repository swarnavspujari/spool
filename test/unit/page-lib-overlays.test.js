// @ts-check
/**
 * Tests for the version 2 capture helpers of src/page/page-lib.js:
 *  - what the overlay scanner returns: everything painted over the area that is outside the scroll
 *    target ('overlay', whatever its position), fixed elements inside it, and sticky elements that
 *    stick (a block inset that is not `auto`);
 *  - anchors: elements of the content whose top tells how far the content really moved;
 *  - the real scroll range (column-reverse), the visible box of the target, and whether a
 *    scrollbar takes room.
 * The script runs in a node:vm context over a small fake DOM: boxes, a computed style, a paint
 * order (later is on top) and a tree order (the order the elements were made in).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadClassic } from '../helpers/load-classic.js';

/** @typedef {import('../../src/shared/types.js').Rect} Rect */
/** @typedef {import('../../types/page-globals.js').PageLib} PageLib */
/** @typedef {import('../../types/page-globals.js').ScrollTarget} ScrollTarget */

/** @param {number} x @param {number} y @param {number} width @param {number} height @returns {Rect} */
const box = (x, y, width, height) => ({ x, y, width, height });

/**
 * @typedef {Object} FakeEl
 * @property {string} name
 * @property {FakeEl | null} parentElement
 * @property {null} assignedSlot
 * @property {null} shadowRoot
 * @property {number} order
 * @property {Rect} rect
 * @property {Record<string, string>} css
 * @property {boolean} isConnected
 * @property {number} clientLeft
 * @property {number} clientTop
 * @property {number} clientWidth
 * @property {number} clientHeight
 * @property {number} scrollHeight
 * @property {number} scrollTop
 * @property {number | undefined} offsetWidth
 */

class FakeDom {
  constructor() {
    /** @type {FakeEl[]} Paint order: later entries are on top. */
    this.paint = [];
    /** @type {FakeEl[]} Tree order. */
    this.tree = [];
    this.innerWidth = 1000;
    this.innerHeight = 800;
    /** @type {any} */
    this.document = {
      nodeType: 9,
      elementsFromPoint: (/** @type {number} */ x, /** @type {number} */ y) => this.hit(x, y),
      createTreeWalker: () => {
        let i = 0;
        return { nextNode: () => this.tree[i++] ?? null };
      },
    };
    this.html = this.add('html', { rect: box(0, 0, 1000, 800) });
    this.body = this.add('body', { parent: this.html, rect: box(0, 0, 1000, 800) });
    Object.assign(this.document, {
      documentElement: this.html,
      body: this.body,
      scrollingElement: this.html,
    });
    /** @type {Record<string, any>} */
    this.ns = {};
  }

  /** @param {number} x @param {number} y */
  hit(x, y) {
    return this.paint
      .filter((el) => {
        const { x: left, y: top, width, height } = el.rect;
        return (
          el.isConnected &&
          el.css['display'] !== 'none' &&
          el.css['pointerEvents'] !== 'none' &&
          el.css['visibility'] !== 'hidden' &&
          x >= left &&
          x < left + width &&
          y >= top &&
          y < top + height
        );
      })
      .reverse();
  }

  /**
   * @param {string} name
   * @param {{ parent?: FakeEl, rect?: Rect, css?: Record<string, string>, scrollHeight?: number,
   *   clientWidth?: number, offsetWidth?: number, under?: boolean }} [options]  `under`: painted
   *   below everything made so far (a background).
   * @returns {FakeEl}
   */
  add(name, options = {}) {
    const rect = options.rect ?? box(0, 0, 0, 0);
    const dom = this;
    /** @type {any} */
    const el = {
      name,
      parentElement: options.parent ?? null,
      assignedSlot: null,
      shadowRoot: null,
      order: this.tree.length,
      rect,
      css: {
        position: 'static',
        overflowX: 'visible',
        overflowY: 'visible',
        display: 'block',
        transform: 'none',
        pointerEvents: 'auto',
        top: 'auto',
        bottom: 'auto',
        zIndex: 'auto',
        ...options.css,
      },
      isConnected: true,
      clientLeft: 0,
      clientTop: 0,
      clientWidth: options.clientWidth ?? rect.width,
      clientHeight: rect.height,
      scrollHeight: options.scrollHeight ?? rect.height,
      scrollTop: 0,
      offsetWidth: options.offsetWidth,
      getBoundingClientRect() {
        const r = this.css.display === 'none' ? box(0, 0, 0, 0) : this.rect;
        return { left: r.x, top: r.y, width: r.width, height: r.height, right: r.x + r.width, bottom: r.y + r.height };
      },
      getRootNode() {
        return dom.document;
      },
      /** @param {FakeEl} other */
      compareDocumentPosition(other) {
        return other.order < this.order ? 2 : 4;
      },
      scrollTo() {},
    };
    this.tree.push(el);
    if (options.under) this.paint.unshift(el);
    else this.paint.push(el);
    return el;
  }

  /** @returns {PageLib} */
  load() {
    const lib = loadClassic('src/page/page-lib.js', {
      document: this.document,
      getComputedStyle: (/** @type {FakeEl} */ el) => el.css,
      innerWidth: this.innerWidth,
      innerHeight: this.innerHeight,
      requestAnimationFrame: (/** @type {() => void} */ cb) => setImmediate(cb),
      setTimeout,
      __spool: this.ns,
    }).__spool?.lib;
    assert.ok(lib, 'page-lib.js must register __spool.lib');
    return lib;
  }
}

/** @param {unknown} fake @returns {Element} */
const asEl = (fake) => /** @type {Element} */ (fake);

/**
 * "name:kind" of each hit, sorted.
 * @param {{ el: Element, kind: string }[]} hits
 */
const described = (hits) =>
  Array.from(hits, (h) => `${/** @type {FakeEl} */ (/** @type {unknown} */ (h.el)).name}:${h.kind}`).sort();

/**
 * A chat app: the page does not scroll; a panel (x 200..800, y 100..700) does. The panel is
 * positioned, like most chat threads.
 */
function chatApp() {
  const dom = new FakeDom();
  const app = dom.add('app', { parent: dom.body, rect: box(0, 0, 1000, 800) });
  const main = dom.add('main', { parent: app, rect: box(200, 0, 600, 800) });
  const panel = dom.add('panel', {
    parent: main,
    rect: box(200, 100, 600, 600),
    css: { overflowY: 'auto', position: 'relative' },
    scrollHeight: 5000,
  });
  const message = dom.add('message', { parent: panel, rect: box(220, 120, 560, 300) });
  /** @type {ScrollTarget} */
  const target = { kind: 'element', el: asEl(panel), box: box(200, 100, 600, 600) };
  return { dom, app, main, panel, message, target, area: box(200, 100, 600, 600) };
}

describe('the overlay scanner: what is painted over the area and is not content', () => {
  it('an element over the area that is not in the scroller is hidden, whatever its position', () => {
    for (const position of ['absolute', 'relative', 'static', 'fixed', 'sticky']) {
      const { dom, main, target, area } = chatApp();
      // A composer drawn over the bottom of the panel: a sibling of the panel, painted above it.
      dom.add('composer', { parent: main, rect: box(200, 600, 600, 100), css: { position } });
      const found = described(dom.load().createOverlayScanner(null, target).collect(area));
      assert.deepEqual(found, ['composer:overlay'], position);
    }
  });

  it('returns the outermost element of the branch, which also hides a wrapper that takes no clicks', () => {
    const { dom, main, target, area } = chatApp();
    const dock = dom.add('dock', {
      parent: main,
      rect: box(200, 560, 600, 140),
      css: { position: 'absolute', pointerEvents: 'none' },
    });
    const fade = dom.add('fade', { parent: dock, rect: box(200, 560, 600, 40), css: { pointerEvents: 'none' } });
    dom.add('button', { parent: dock, rect: box(740, 620, 40, 40), css: { pointerEvents: 'auto' } });
    const found = dom.load().createOverlayScanner(null, target).collect(area);
    assert.deepEqual(described(found), ['dock:overlay']);
    assert.ok(!found.some((f) => f.el === asEl(fade)));
  });

  it('leaves alone what is painted under the scroller (a background behind it)', () => {
    const { dom, main, target, area } = chatApp();
    dom.add('backdrop', { parent: main, rect: box(0, 0, 1000, 800), under: true });
    assert.deepEqual(described(dom.load().createOverlayScanner(null, target).collect(area)), []);
  });

  it('finds an overlay that takes no pointer events with the full scan, and only one that is on top', () => {
    const { dom, main, target, area } = chatApp();
    dom.add('fade', {
      parent: main,
      rect: box(200, 560, 600, 60),
      css: { position: 'absolute', pointerEvents: 'none' },
    });
    assert.deepEqual(described(dom.load().createOverlayScanner(null, target).collect(area)), ['fade:overlay']);

    // Before the scroller in tree order, or with a negative z-index: painted under it.
    const before = chatApp();
    const glow = before.dom.add('glow', {
      parent: before.main,
      rect: box(200, 100, 600, 600),
      css: { position: 'absolute', pointerEvents: 'none' },
    });
    glow.order = -1;
    before.dom.add('shade', {
      parent: before.main,
      rect: box(200, 100, 600, 600),
      css: { position: 'absolute', pointerEvents: 'none', zIndex: '-1' },
    });
    assert.deepEqual(described(before.dom.load().createOverlayScanner(null, before.target).collect(before.area)), []);
  });

  it('does not count absolutely positioned content inside the scroller', () => {
    const { dom, message, target, area } = chatApp();
    dom.add('copy-button', { parent: message, rect: box(740, 130, 30, 30), css: { position: 'absolute' } });
    dom.add('decor', {
      parent: message,
      rect: box(220, 120, 560, 300),
      css: { position: 'absolute', pointerEvents: 'none' },
    });
    assert.deepEqual(described(dom.load().createOverlayScanner(null, target).collect(area)), []);
  });

  it('inside the scroller: fixed elements, and sticky ones only while they stick', () => {
    const { dom, panel, target, area } = chatApp();
    dom.add('fab', { parent: panel, rect: box(740, 640, 40, 40), css: { position: 'fixed' } });
    const header = dom.add('header', { parent: panel, rect: box(200, 100, 600, 48), css: { position: 'sticky', top: '0px' } });
    dom.add('divider', { parent: panel, rect: box(200, 300, 600, 16), css: { position: 'sticky', bottom: '0px' } });
    const scanner = dom.load().createOverlayScanner(null, target);
    assert.deepEqual(described(scanner.collect(area)), ['divider:sticky', 'fab:fixed', 'header:sticky']);
    // The agent set the insets to auto: the header no longer sticks and is not found again.
    header.css['top'] = 'auto';
    assert.deepEqual(described(scanner.collect(area)), ['divider:sticky', 'fab:fixed']);
  });

  it('for a page target everything is inside: only fixed and sticky elements count', () => {
    const dom = new FakeDom();
    dom.add('article', { parent: dom.body, rect: box(0, 0, 1000, 3000) });
    dom.add('badge', { parent: dom.body, rect: box(900, 700, 60, 60), css: { position: 'absolute' } });
    dom.add('bar', { parent: dom.body, rect: box(0, 740, 1000, 60), css: { position: 'fixed' } });
    /** @type {ScrollTarget} */
    const target = { kind: 'document', el: asEl(dom.html), box: box(0, 0, 1000, 800) };
    assert.deepEqual(described(dom.load().createOverlayScanner(null, target).collect(box(0, 0, 1000, 800))), ['bar:fixed']);
  });

  it("never returns Spool's own hosts or what is inside them", () => {
    const { dom, target, area } = chatApp();
    const toast = dom.add('toast-host', { parent: dom.html, rect: box(600, 600, 300, 100), css: { position: 'fixed' } });
    const overlay = dom.add('overlay-host', { parent: dom.html, rect: box(0, 0, 1000, 800), css: { position: 'fixed' } });
    dom.add('old-host', { parent: dom.html, rect: box(0, 0, 1000, 800), css: { position: 'fixed' } });
    dom.ns['cardHosts'] = new Set([toast]);
    dom.ns['overlayHosts'] = new Set([overlay]);
    const found = described(dom.load().createOverlayScanner(null, target).collect(area));
    assert.deepEqual(found, ['old-host:overlay'], 'only the host that is not ours');
  });

  it('leaves out an overlay that lies inside another one', () => {
    const { dom, main, target, area } = chatApp();
    const sheet = dom.add('sheet', { parent: main, rect: box(200, 500, 600, 200), css: { position: 'absolute' } });
    dom.add('inner-fixed', { parent: sheet, rect: box(300, 520, 100, 50), css: { position: 'fixed' } });
    assert.deepEqual(described(dom.load().createOverlayScanner(null, target).collect(area)), ['sheet:overlay']);
  });
});

describe('anchors: how far the content moved', () => {
  /** Panel with three short messages in its lower half and one tall block. */
  function thread() {
    const app = chatApp();
    const { dom, panel } = app;
    const tall = dom.add('tall', { parent: panel, rect: box(220, 430, 560, 900) });
    const a = dom.add('a', { parent: tall, rect: box(220, 560, 560, 40) });
    const b = dom.add('b', { parent: tall, rect: box(220, 610, 560, 40) });
    const c = dom.add('c', { parent: tall, rect: box(220, 660, 560, 30) });
    return { ...app, tall, a, b, c };
  }

  it('picks up to three short elements of the content in the band, with their top', () => {
    const { dom, target, a, b, c } = thread();
    const lib = dom.load();
    const anchors = lib.pickAnchors?.(target, box(200, 550, 600, 150), 600) ?? [];
    assert.equal(anchors.length, 3);
    assert.deepEqual(
      Array.from(anchors, (x) => /** @type {any} */ (x.el).name).sort(),
      ['a', 'b', 'c'],
    );
    for (const anchor of anchors) {
      const el = /** @type {any} */ (anchor.el);
      assert.equal(anchor.top, [a, b, c].find((x) => x === el)?.rect.y);
    }
  });

  it('prefers short elements, and takes a tall one only when there is nothing else', () => {
    const { dom, target, tall } = thread();
    const lib = dom.load();
    // The band holds only the tall block (between the messages there is no short element).
    const anchors = lib.pickAnchors?.(target, box(200, 450, 600, 60), 600) ?? [];
    assert.deepEqual(Array.from(anchors, (x) => x.el), [asEl(tall)]);
  });

  it('skips fixed and sticking elements and what is inside them, and Spool hosts', () => {
    const { dom, panel, target } = thread();
    const bar = dom.add('bar', { parent: panel, rect: box(200, 550, 600, 150), css: { position: 'sticky', top: '0px' } });
    dom.add('bar-text', { parent: bar, rect: box(220, 560, 560, 40) });
    const host = dom.add('host', { parent: dom.html, rect: box(0, 0, 1000, 800) });
    dom.ns['overlayHosts'] = new Set([host]);
    const anchors = dom.load().pickAnchors?.(target, box(200, 550, 600, 150), 600) ?? [];
    const picked = Array.from(anchors, (x) => /** @type {any} */ (x.el).name);
    assert.ok(picked.length > 0, 'the content below the bar is used');
    assert.ok(!picked.includes('bar') && !picked.includes('bar-text') && !picked.includes('host'), picked.join());
  });

  it('measures the median shift of the anchors that are still there', () => {
    const { dom, target, a, b, c } = thread();
    const lib = dom.load();
    const anchors = lib.pickAnchors?.(target, box(200, 550, 600, 150), 600) ?? [];
    for (const el of [a, b, c]) el.rect = { ...el.rect, y: el.rect.y - 300 };
    assert.equal(lib.anchorShift?.(anchors), 300);
    // One anchor that moved on its own does not change the median.
    c.rect = { ...c.rect, y: c.rect.y + 77 };
    assert.equal(lib.anchorShift?.(anchors), 300);
    // An anchor that left the page, or has no box any more, is not counted.
    c.isConnected = false;
    b.css['display'] = 'none';
    assert.equal(lib.anchorShift?.(anchors), 300);
    a.isConnected = false;
    assert.equal(lib.anchorShift?.(anchors), null, 'none is left: the caller falls back to scrollTop');
    assert.equal(lib.anchorShift?.([]), null);
  });

  it('the median of two anchors is their mean, and a move down is negative', () => {
    const { dom, a, b } = thread();
    const lib = dom.load();
    const anchors = [
      { el: asEl(a), top: a.rect.y },
      { el: asEl(b), top: b.rect.y },
    ];
    a.rect = { ...a.rect, y: a.rect.y + 100 };
    b.rect = { ...b.rect, y: b.rect.y + 102 };
    assert.equal(lib.anchorShift?.(anchors), -101);
  });

  it('returns no anchor for a band outside the viewport', () => {
    const { dom, target } = thread();
    assert.equal(dom.load().pickAnchors?.(target, box(0, 900, 100, 50), 600)?.length, 0);
  });
});

describe('scroll range, target box and scrollbars', () => {
  it('the range of an ordinary scroller is 0 to its maximum', () => {
    const { dom, target } = chatApp();
    assert.deepEqual({ ...dom.load().scrollRange?.(target) }, { min: 0, max: 4400 });
  });

  it('a column-reverse scroller goes from minus its maximum (top) to 0 (bottom)', () => {
    const { dom, panel, target } = chatApp();
    panel.css['display'] = 'flex';
    panel.css['flexDirection'] = 'column-reverse';
    assert.deepEqual({ ...dom.load().scrollRange?.(target) }, { min: -4400, max: 0 });
    // A negative position says the same, whatever the style.
    const other = chatApp();
    other.panel.scrollTop = -120;
    assert.deepEqual({ ...other.dom.load().scrollRange?.(other.target) }, { min: -4400, max: 0 });
  });

  it('the page has the usual range', () => {
    const dom = new FakeDom();
    dom.html.scrollHeight = 3000;
    /** @type {ScrollTarget} */
    const target = { kind: 'document', el: asEl(dom.html), box: box(0, 0, 1000, 800) };
    assert.deepEqual({ ...dom.load().scrollRange?.(target) }, { min: 0, max: 2200 });
  });

  it('the box of the target is its visible client box now, the viewport for the page', () => {
    const { dom, panel, target } = chatApp();
    const lib = dom.load();
    assert.deepEqual({ ...lib.targetBox?.(target) }, box(200, 100, 600, 600));
    panel.rect = box(200, 60, 600, 600); // a header above collapsed
    assert.deepEqual({ ...lib.targetBox?.(target) }, box(200, 60, 600, 600));
    /** @type {ScrollTarget} */
    const page = { kind: 'document', el: asEl(dom.html), box: box(0, 0, 1000, 800) };
    assert.deepEqual({ ...lib.targetBox?.(page) }, box(0, 0, 1000, 800));
  });

  it('a classic scrollbar takes room, an overlay scrollbar does not', () => {
    const dom = new FakeDom();
    const classic = dom.add('classic', { parent: dom.body, rect: box(0, 0, 300, 300), clientWidth: 283, offsetWidth: 300 });
    const bordered = dom.add('bordered', {
      parent: dom.body,
      rect: box(0, 0, 300, 300),
      clientWidth: 298,
      offsetWidth: 300,
      css: { borderLeftWidth: '1px', borderRightWidth: '1px' },
    });
    const overlay = dom.add('overlay', { parent: dom.body, rect: box(0, 0, 300, 300), clientWidth: 300, offsetWidth: 300 });
    const lib = dom.load();
    assert.equal(lib.scrollbarTakesSpace?.(asEl(classic)), true);
    assert.equal(lib.scrollbarTakesSpace?.(asEl(bordered)), false, 'the borders are not a scrollbar');
    assert.equal(lib.scrollbarTakesSpace?.(asEl(overlay)), false);
  });

  it('for <html> the viewport scrollbar counts', () => {
    const dom = new FakeDom();
    dom.html.clientWidth = 985; // innerWidth 1000: a 15 px scrollbar
    assert.equal(dom.load().scrollbarTakesSpace?.(asEl(dom.html)), true);
    const flat = new FakeDom();
    assert.equal(flat.load().scrollbarTakesSpace?.(asEl(flat.html)), false);
  });
});
