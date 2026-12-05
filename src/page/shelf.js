// @ts-check
/**
 * The card of the last capture, in any tab. It opens with the command Alt+Shift+V
 * (docs/contracts.md section 7.1). The service worker injects the page scripts with
 * `config.mode = 'shelf'` and a `config.shelfToken` that belongs to this tab and to the capture
 * that is the last one now. (The file keeps its name; on screen it is never called a shelf.)
 *
 * Classic script for the page's isolated world. Every injection replaces `__spool.shelf` (no
 * "already loaded" guard). Needs ui-kit.js.
 *
 * What it is: a tray that stays. One numbered button for each AI screenshot (`ui.createTray`),
 * "Copy full image", "Open" and "Desktop app". The user pastes with their own Ctrl+V, once for
 * each screenshot: every paste is a real one, so it works in every chat. After each image paste
 * that the card sees in this tab, it puts the next screenshot on the clipboard (the switch "Load
 * the next one after each paste"). The card writes nothing into the page: there is no synthetic
 * paste and no search for a message box.
 *
 * What it guards:
 *  - The card gets only the summary (count, size, age, the host name of the captured page, the
 *    thumbnail) when it opens. Its token is bound to one capture: when a newer one exists, or the
 *    capture expired, the service worker refuses, and the card says why and turns its buttons off.
 *  - It says where the pixels come from and into which page they go, in every state: "5 AI
 *    screenshots from github.com · 4 min ago" and "Into chat.example.com" (the host of the origin
 *    for a `blob:` page, "Into this page (no web address)" when the page has none, "Into a frame
 *    on chat.example.com" while the focus is in a frame, where a paste goes to another document).
 *  - Consent: nothing goes on the clipboard and no screenshot comes into this page until the
 *    user's own action on the card: a click on a number, or Enter or Space on a focused number.
 *    The card opens with "Click 1 to start." and number 1 standing out. After that action, each
 *    paste loads the next one. The worker's fallback write comes only after it too.
 *  - Clickjacking: a page can open an element over the card (even one that ignores the pointer)
 *    and draw its own button there, or change the size of the card with a CSS `zoom` on an
 *    ancestor (IntersectionObserver v2 does not see a zoom). One guard watches the card from the
 *    open to the close: IntersectionObserver v2 on the card, its real size wholly inside the
 *    window, and 400 ms after both. EVERYTHING that brings bytes into this page or writes the
 *    clipboard asks the guard first, in the same task: a click on a number, Copy full image, each
 *    write after a paste, the fetch ahead. Not ready: no fetch and no write. "Open" and "Desktop
 *    app" bring nothing into the page and need no guard, so they are the way out when the page
 *    keeps the card from its size (a zoom of its own) or the window is too small: the card says so.
 *  - The card has ONE size in every state (loading, nothing to paste, a capture of 2 or of 60
 *    screenshots, an expired capture). A page can find the outline of the card with hit tests, so
 *    an outline that followed the content would tell it whether a capture exists and how long it
 *    is. Many numbers scroll inside the card.
 *
 * The card never takes the focus from the page: a press on it does not move the focus. Tab reaches
 * its buttons; a number pressed with Enter or Space gives the focus back to where it was before,
 * once its screenshot is on the clipboard, so that the paste goes there. Esc closes
 * it only while the pointer is over it or the focus is inside it: in every other case the key is
 * the page's. It stays until the close button, that Esc, a new capture or a new card in this tab,
 * or the end of the page. Every listener acts only on trusted events.
 */
(() => {
  'use strict';

  /** @typedef {import('../../types/page-globals.js').ShelfModule} ShelfModule */
  /** @typedef {import('../../types/page-cards.js').Tray} Tray */
  /** @typedef {import('../../types/page-cards.js').TrayStatus} TrayStatus */
  /** @typedef {import('../shared/types.js').PageConfig} PageConfig */

  /**
   * @returns {import('../../types/page-globals.js').SpoolNamespace}
   */
  function sharedNamespace() {
    if (Object.hasOwn(globalThis, '__spool')) {
      const existing = globalThis.__spool;
      if (existing && Object.prototype.toString.call(existing) === '[object Object]') return existing;
    }
    /** @type {import('../../types/page-globals.js').SpoolNamespace} */
    const fresh = {};
    Object.defineProperty(globalThis, '__spool', {
      value: fresh,
      writable: true,
      configurable: true,
      enumerable: false,
    });
    return fresh;
  }

  const ns = sharedNamespace();
  const loadedUi = ns.ui;
  if (!loadedUi) throw new Error('Spool: ui-kit.js must load before shelf.js.');
  const ui = loadedUi;

  const SUPPORTED_PROTOCOL = 1;
  const CLOSE_MS = 167;
  const THUMB_WIDTH = 56;
  const THUMB_MAX_HEIGHT = 56;
  const MAX_TEXT_LENGTH = 200;
  const MAX_HOST_LENGTH = 253;
  /** The most characters of a host name that a line of the card shows. */
  const MAX_SHOWN_HOST = 48;
  const MAX_TOKEN_LENGTH = 64;
  /** A click is acted on only after the card has been visible and still for this long. */
  const DWELL_MS = 400;
  /** The least time between two answers of IntersectionObserver v2 (the API needs 100 or more). */
  const VISIBILITY_DELAY_MS = 100;
  /** The card goes above what covers it at most this often. */
  const RAISE_EVERY_MS = 1000;
  /** The width and the height of the card, in CSS px (BASE_CSS sets the width). */
  const CARD_PX = 360;
  /** The space between the card and the edges of the window (`right: 16px; bottom: 16px`). */
  const CARD_MARGIN_PX = 16;
  /**
   * How far the box of the card may be from its real size and place, in CSS px. Layout snaps
   * edges to device pixels, which at a fractional scale moves an edge by less than one CSS px. A
   * zoom that changes a 360 px card by less than 1 px (between 0.9972 and 1.0028) changes nothing
   * that a user could see.
   */
  const FIT_TOLERANCE_PX = 1;
  /** A window so small that the card would be smaller than this does not get a usable card. */
  const MIN_CARD_PX = 160;

  /**
   * Reads a property through the getter of the prototype that defines it, as ui-kit.js does: an
   * own property of the object, or a named element of the page, cannot stand in for it.
   * @param {object | undefined} proto
   * @param {string} name
   * @returns {(self: any) => any}
   */
  function getterFrom(proto, name) {
    const get = proto ? Object.getOwnPropertyDescriptor(proto, name)?.get : undefined;
    return get ? (self) => get.call(self) : (self) => self[name];
  }

  // `visualViewport` is an own accessor of the window (a [Global] interface), else on its prototype.
  const windowVisualViewport = getterFrom(
    Object.getOwnPropertyDescriptor(globalThis, 'visualViewport')?.get ? globalThis : globalThis.Window?.prototype,
    'visualViewport',
  );
  const VisualViewportProto = globalThis.VisualViewport?.prototype;
  const viewportWidth = getterFrom(VisualViewportProto, 'width');
  const viewportHeight = getterFrom(VisualViewportProto, 'height');
  const viewportLeft = getterFrom(VisualViewportProto, 'offsetLeft');
  const viewportTop = getterFrom(VisualViewportProto, 'offsetTop');
  const viewportScale = getterFrom(VisualViewportProto, 'scale');

  const TEXT = Object.freeze({
    empty: 'Nothing to paste yet. Press Alt+Shift+S to spool a page.', // The keys: ui.withKeys.
    emptyKeep: 'Captures stay ready for 60 minutes.',
    unreachable: 'Could not reach the extension. Try again.',
    noAddress: 'Into this page (no web address)',
    frameNoAddress: 'Into a frame on this page (no web address)',
    advance: 'Load the next one after each paste',
    thenAdvance: 'Then each paste here loads the next one.',
    thenClick: 'Then paste it, and click the next number.',
    consent: 'Nothing is copied before you click.',
    // The guard refuses for a reason that waiting does not clear (see `watchVisibility`).
    resized: 'This page changes the size of Spool, so it cannot copy here. Use Open or Desktop app.',
    tooSmall: 'The window is too small for Spool to copy. Make it larger, or use Open or Desktop app.',
  });

  // The card has one height for every state: see "ONE size" in the file comment.
  const CSS = `
.card { height: ${CARD_PX}px; max-height: calc(100% - ${2 * CARD_MARGIN_PX}px); overflow-x: hidden; overflow-y: auto; }
.main { display: flex; align-items: flex-start; gap: 12px; flex: none; }
.thumb {
  position: relative; flex: none; border-radius: 6px; background: #FFFFFF; overflow: hidden;
  box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.08);
}
.thumb canvas { display: block; width: 100%; height: 100%; }
.body { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.head { display: flex; align-items: flex-start; gap: 6px; }
.head .title { flex: 1; min-width: 0; padding-top: 2px; }
.head .icon-btn { margin: -6px -6px 0 0; width: 28px; height: 28px; flex: none; }
.tray {
  flex: 1 1 0; min-height: 40px; overflow-x: hidden; overflow-y: auto; padding: 4px;
  margin: -4px;
}
.says {
  flex: none; height: 48px; overflow-x: hidden; overflow-y: auto; display: flex;
  flex-direction: column;
}
.status {
  display: flex; align-items: flex-start; gap: 6px; font-size: 12px; line-height: 16px;
  color: var(--muted);
}
.status svg { flex: none; margin-top: 1px; }
.status[data-level='ok'] { color: var(--accent-text); }
.status[data-level='error'] { color: var(--error); }
.hintline { margin: 0; }
.row { display: flex; align-items: center; gap: 6px; flex: none; }
.switch {
  height: 24px; padding: 0; gap: 8px; color: var(--muted); font-size: 12px; line-height: 16px;
  border-radius: 6px; flex: none; align-self: flex-start;
}
.switch .track {
  width: 28px; height: 16px; border-radius: 8px; background: var(--raised-line);
  position: relative; flex: none; transition: background-color 83ms var(--in);
}
.switch .track::after {
  content: ''; position: absolute; top: 2px; left: 2px; width: 12px; height: 12px;
  border-radius: 6px; background: var(--text); transition: transform 83ms var(--in);
}
.switch[aria-checked='true'] .track { background: var(--accent); }
.switch[aria-checked='true'] .track::after { transform: translateX(12px); background: var(--on-accent); }
.empty { display: flex; align-items: flex-start; gap: 12px; flex: 1; min-width: 0; }
.empty .tile {
  width: 40px; height: 40px; flex: none; border-radius: 8px; background: var(--line);
  display: flex; align-items: center; justify-content: center;
}
.emptytext { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
.emptytext p { margin: 0; }
.emptytext .lead { padding-top: 10px; }
@media (prefers-reduced-motion: reduce) {
  .switch .track, .switch .track::after { transition: none; }
}
@media (forced-colors: active) {
  .switch .track { border: 1px solid ButtonText; }
  .switch[aria-checked='true'] .track { background: Highlight; }
}
`;

  /**
   * The card on screen, if any.
   * @type {{ token: object, close(immediately?: boolean): void } | null}
   */
  let current = null;

  /** @param {unknown} v @param {number} [max] @returns {string} */
  function safeText(v, max = MAX_TEXT_LENGTH) {
    return typeof v === 'string' ? v.slice(0, max) : '';
  }

  /** @param {unknown} v @returns {number} */
  function safeCount(v) {
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
  }

  /**
   * "just now", "3 min ago", "2 h ago". Empty when the time is not known.
   * @param {unknown} createdAt  Epoch ms.
   */
  function ageText(createdAt) {
    if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return '';
    const minutes = Math.floor((Date.now() - createdAt) / 60000);
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes} min ago`;
    return `${Math.floor(minutes / 60)} h ago`;
  }

  /**
   * A host name for a line of the card. A very long name is cut at its START: the end of a host
   * name is the part that says whose it is ("…attacker.example"), so the end is what must stay in
   * sight. The whole name is in the tooltip of the line.
   * @param {string} host
   * @returns {string}
   */
  function shownHost(host) {
    return host.length > MAX_SHOWN_HOST ? `…${host.slice(1 - MAX_SHOWN_HOST)}` : host;
  }

  /** The time that the page and the guard count in. @returns {number} */
  function clock() {
    return typeof performance?.now === 'function' ? performance.now() : Date.now();
  }

  /**
   * The host name of the page that the card is in: where the screenshots would go. For a `blob:`
   * page it is the host of the origin that made the blob (its `hostname` is empty, and a page
   * without a name could pass for any chat). `location` cannot be replaced by page markup. Empty
   * when the page has no web address (a local file, an opaque origin).
   * @returns {string}
   */
  function destinationHost() {
    try {
      const { href, hostname } = globalThis.location;
      const direct = safeText(hostname, MAX_HOST_LENGTH);
      if (direct) return direct;
      // The origin of a `blob:` address is the origin of the page that made the blob.
      const origin = new URL(String(href)).origin;
      return origin === 'null' ? '' : safeText(new URL(origin).hostname, MAX_HOST_LENGTH);
    } catch {
      return '';
    }
  }

  /**
   * Returns the config only when the card can use it.
   * @param {unknown} raw
   * @returns {PageConfig | null}
   */
  function readConfig(raw) {
    const c = /** @type {Partial<PageConfig> | null | undefined} */ (raw);
    if (!c || c.protocolVersion !== SUPPORTED_PROTOCOL || c.mode !== 'shelf') return null;
    const { shelfToken, msg, err, target } = c;
    if (typeof shelfToken !== 'string' || shelfToken === '') return null;
    if (shelfToken.length > MAX_TOKEN_LENGTH || !msg || !err || !target) return null;
    if (typeof target['SW'] !== 'string') return null;
    return /** @type {PageConfig} */ (c);
  }

  /**
   * Reads what the card needs from the summary (the `ShelfSummary` of the service worker: count,
   * size, age, host name, thumbnail). Null when it is not a summary.
   * @param {unknown} raw
   */
  function readSummary(raw) {
    if (typeof raw !== 'object' || raw === null) return null;
    const s = /** @type {Record<string, any>} */ (raw);
    const tiles = safeCount(s['tileCount']);
    if (tiles < 1) return null;
    return {
      tiles,
      widthPx: safeCount(s['widthPx']),
      heightPx: safeCount(s['heightPx']),
      createdAt: s['createdAt'],
      sourceHost: safeText(s['sourceHost'], MAX_HOST_LENGTH),
      thumbnail: safeText(s['thumbnailPngBase64'], 400_000),
      thumbWidth: safeCount(s['thumbnailWidthPx']),
      thumbHeight: safeCount(s['thumbnailHeightPx']),
    };
  }

  /**
   * What the user can see of the page, in the coordinates of `getBoundingClientRect`: the visual
   * viewport. Null when the browser does not say (then nothing fits).
   *
   * Why this source: the visual viewport is the part of the window that the browser draws the page
   * into, less its scroll bars, in CSS px at the browser's page zoom. A page cannot make it larger
   * than what is on screen: a scroll bar that the page styles (`::-webkit-scrollbar`,
   * `scrollbar-width`, `scrollbar-gutter`) only takes room from it, pinch zoom only makes it
   * smaller, and no box of the page (`<html>` included) is part of it. A CSS `zoom` on `<html>` is
   * refused before this is read. Unlike `innerWidth` it leaves out the scroll bars, whatever their
   * width at a low browser zoom (a 17 px scroll bar is 51 CSS px at 33 %). Unlike
   * `documentElement.clientWidth` it does not depend on the page: in quirks mode (a page without a
   * doctype) that is the width of `<html>`, which the page sets.
   * @returns {{ left: number, top: number, right: number, bottom: number,
   *   layoutWidth: number, layoutHeight: number } | null}  `layoutWidth` and `layoutHeight`: the
   *   window less its scroll bars, without pinch zoom (the box that a fixed `inset: 0` host fills).
   */
  function visibleArea() {
    const view = windowVisualViewport(globalThis);
    if (!view || typeof view !== 'object') return null;
    const width = Number(viewportWidth(view));
    const height = Number(viewportHeight(view));
    const left = Number(viewportLeft(view));
    const top = Number(viewportTop(view));
    const scale = Number(viewportScale(view));
    if (![width, height, left, top, scale].every(Number.isFinite)) return null;
    if (width <= 0 || height <= 0 || scale <= 0) return null;
    return {
      left,
      top,
      right: left + width,
      bottom: top + height,
      layoutWidth: width * scale,
      layoutHeight: height * scale,
    };
  }

  /**
   * Whether the card is at its real size and wholly in sight: what the user sees is the card as it
   * was built. IntersectionObserver v2 does not see a CSS `zoom` of an ancestor: the host inherits
   * it (`all: initial` cannot undo it), and a page can shrink the card to a few pixels (or blow it
   * up past the edges of the window) while the browser still reports it as visible. So the card
   * checks its own box:
   *  - its effective CSS zoom (`currentCSSZoom`, without the browser's page zoom) is 1;
   *  - the box of the host (fixed, `inset: 0`) is the window less its scroll bars (`visibleArea`):
   *    the host was not moved into an element of the page;
   *  - the card is 360 × 360 CSS px, or as large as the window lets it be (`max-width` and
   *    `max-height` of the card), and wholly inside the host and inside what the user can see.
   * The answer says why not, because some reasons do not go away by waiting:
   *  - '' it fits;
   *  - 'zoom' a CSS zoom, 'size' the card is not at the size it was built for (a transform, for
   *    one), 'small' the window is too small for a usable card: these stay until the page or the
   *    window changes;
   *  - 'place' the host or the card is not where it belongs (the host moved into an element of the
   *    page, the card moving in, a part of it out of sight). It counts as covered.
   * @param {Element} card
   * @param {Element} area  The box that fills the host (`.root`).
   * @returns {'' | 'zoom' | 'size' | 'small' | 'place'}
   */
  function cardFits(card, area) {
    try {
      const zoom = /** @type {{ currentCSSZoom?: unknown }} */ (card).currentCSSZoom;
      if (typeof zoom === 'number' && Math.abs(zoom - 1) > 1e-6) return 'zoom';
      const view = visibleArea();
      if (!view) return 'place';
      const box = area.getBoundingClientRect();
      const tol = FIT_TOLERANCE_PX;
      const isWindow =
        Math.abs(box.left) <= tol &&
        Math.abs(box.top) <= tol &&
        Math.abs(box.right - view.layoutWidth) <= tol &&
        Math.abs(box.bottom - view.layoutHeight) <= tol;
      if (!isWindow) return 'place';
      const wantWidth = Math.min(CARD_PX, box.width - 2 * CARD_MARGIN_PX);
      const wantHeight = Math.min(CARD_PX, box.height - 2 * CARD_MARGIN_PX);
      if (wantWidth < MIN_CARD_PX || wantHeight < MIN_CARD_PX) return 'small';
      const r = card.getBoundingClientRect();
      if (Math.abs(r.width - wantWidth) > tol || Math.abs(r.height - wantHeight) > tol) return 'size';
      const inside =
        r.left >= Math.max(box.left, view.left) - tol &&
        r.top >= Math.max(box.top, view.top) - tol &&
        r.right <= Math.min(box.right, view.right) + tol &&
        r.bottom <= Math.min(box.bottom, view.bottom) + tol;
      return inside ? '' : 'place';
    } catch {
      return 'place';
    }
  }

  /**
   * Tells when it is safe to act on a click on the card. A page can open an element over the card
   * (also one with `pointer-events: none`, which a click goes through) and draw its own button
   * there, or change the size of the card with a CSS `zoom` on an ancestor. So the card is "ready"
   * only while the browser says that nothing covers it (IntersectionObserver v2: `isVisible`),
   * while it is at its real size and wholly in the window (`cardFits`), and only 400 ms after both
   * became true. Without v2 the size and the wait apply. `onChange` runs when the answer may have
   * changed.
   *
   * The size is checked in the task of every question, and whenever it may change: a
   * ResizeObserver on the device pixels of the card (a zoom changes them; the browser delivers it
   * before the frame is painted, so a card that was drawn at another size for one frame starts the
   * 400 ms again), a resize of the window, and each answer of the IntersectionObserver.
   * @param {Element} element  The card.
   * @param {{ onChange: () => void, raise: () => void, area: Element }} hooks  `raise` puts the
   *   card above what covers it. `area` is the box that fills the host.
   */
  function watchVisibility(element, { onChange, raise, area }) {
    let visible = true;
    /** The browser has said, with v2, that the card is visible (not only assumed). */
    let confirmed = false;
    let since = clock();
    let raisedAt = -Infinity;
    let stopped = false;
    /** @type {ReturnType<typeof setTimeout> | null} */
    let timer = null;
    /** @type {IntersectionObserver | null} */
    let observer = null;
    /** @type {ResizeObserver | null} */
    let sizes = null;
    /** Why the card did not fit when it was last checked ('' : it fitted). */
    let misfit = cardFits(element, area);
    /** The card was at its real size when it was last checked. */
    let fit = misfit === '';
    /** @param {Event} event */
    const onResize = (event) => {
      if (event.isTrusted === true) checkFit();
    };

    function stopTimer() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    }

    function restart() {
      since = clock();
      stopTimer();
      timer = setTimeout(() => {
        timer = null;
        if (!stopped) onChange();
      }, DWELL_MS);
    }

    /**
     * Checks the size of the card now. A card that is back at its real size waits 400 ms again.
     * @returns {boolean}
     */
    function checkFit() {
      if (stopped) return false;
      misfit = cardFits(element, area);
      const now = misfit === '';
      if (now !== fit) {
        fit = now;
        if (now) restart();
        else {
          stopTimer();
          onChange();
        }
      }
      return now;
    }

    restart();
    try {
      if (typeof ResizeObserver === 'function') {
        sizes = new ResizeObserver(() => {
          checkFit();
        });
        try {
          sizes.observe(element, { box: 'device-pixel-content-box' });
        } catch {
          sizes.observe(element);
        }
      }
    } catch {
      sizes = null;
    }
    try {
      globalThis.addEventListener('resize', onResize, true);
    } catch {
      // No window events: the check in each question remains.
    }
    try {
      if (typeof IntersectionObserver === 'function') {
        observer = new IntersectionObserver(
          (entries) => {
            const entry = entries[entries.length - 1];
            if (!entry || stopped) return;
            checkFit();
            // `isVisible` is missing without v2: then only the wait counts.
            const answer = /** @type {any} */ (entry).isVisible;
            const seen = entry.isIntersecting && answer !== false;
            const sure = entry.isIntersecting && answer === true;
            const wasConfirmed = confirmed;
            confirmed = sure;
            if (seen === visible) {
              // The first answer of v2 for a card that was assumed visible: it counts from now.
              if (sure && !wasConfirmed) restart();
              return;
            }
            visible = seen;
            if (seen) {
              restart();
            } else {
              stopTimer();
              if (clock() - raisedAt >= RAISE_EVERY_MS) {
                raisedAt = clock();
                raise();
              }
              onChange();
            }
          },
          // trackVisibility and delay are IntersectionObserver v2: not in the DOM typings.
          /** @type {IntersectionObserverInit} */ (
            /** @type {unknown} */ ({
              threshold: [0, 1],
              trackVisibility: true,
              delay: VISIBILITY_DELAY_MS,
            })
          ),
        );
        observer.observe(element);
      }
    } catch {
      observer = null;
    }

    return {
      /** True when a click may act now: visible, at its real size, and both for 400 ms. */
      ready() {
        return checkFit() && !stopped && visible && clock() - since >= DWELL_MS;
      },
      /** True when the browser itself (v2) has said that the card is visible (not only assumed). */
      confirmed() {
        return confirmed;
      },
      /** True when the browser says that something covers the card, or it is not at its size. */
      covered() {
        return !visible || !fit;
      },
      /**
       * Why the card cannot take a click until the page or the window changes, as of the last
       * check: 'resized' (a CSS zoom, or the card is not at its size) or 'small' (the window).
       * Empty when waiting may be enough (a cover, the 400 ms, the card out of place).
       * @returns {'' | 'resized' | 'small'}
       */
      lasting() {
        if (stopped) return '';
        if (misfit === 'zoom' || misfit === 'size') return 'resized';
        return misfit === 'small' ? 'small' : '';
      },
      stop() {
        stopped = true;
        stopTimer();
        try {
          observer?.disconnect();
          sizes?.disconnect();
          globalThis.removeEventListener('resize', onResize, true);
        } catch {
          // Gone already.
        }
      },
    };
  }

  function start() {
    try {
      open();
    } catch {
      // Never throw into the page.
    }
  }

  function open() {
    const read = readConfig(ns.config);
    if (!read) return;
    /** @type {PageConfig} */
    const config = read;
    const token = config.shelfToken ?? '';
    const settings = /** @type {Partial<PageConfig['settings']>} */ (config.settings ?? {});
    const { maxClipboardBytes } = ui.limitsOf(config);
    current?.close(true);

    let closed = false;
    const mark = {};
    const card = ui.createCardHost(CSS, {
      onOrphan: () => close(true),
      onDismiss: () => close(true),
    });
    const { root } = card;
    const surface = ui.el('div', 'card');
    surface.setAttribute('role', 'dialog');
    surface.setAttribute('aria-label', 'Spool: last capture');
    root.append(surface);

    /** @type {ReturnType<typeof watchVisibility> | null} */
    let guard = null;
    /** @type {Tray | null} */
    let tray = null;
    /** @type {ReturnType<typeof setTimeout> | null} */
    let blurTimer = null;

    /** @param {boolean} [immediately] */
    function close(immediately = false) {
      if (closed) return;
      closed = true;
      guard?.stop();
      tray?.stop();
      if (blurTimer !== null) clearTimeout(blurTimer);
      blurTimer = null;
      if (current?.token === mark) current = null;
      if (immediately) {
        card.destroy();
        return;
      }
      root.dataset.closing = '';
      setTimeout(() => card.destroy(), CLOSE_MS);
    }

    current = { token: mark, close };

    // The same close button for every state.
    const closeButton = ui.el('button', 'icon-btn');
    closeButton.type = 'button';
    closeButton.setAttribute('aria-label', 'Close (Esc)');
    closeButton.title = 'Close (Esc)';
    closeButton.append(ui.icon('close'));
    card.listen(closeButton, 'click', () => close(false));

    // A card starts by asking the service worker for the last capture.
    surface.append(ui.el('div', 'small muted', 'Loading…'));
    root.dataset.open = '';

    card.listen(surface, 'mousedown', (e) => e.preventDefault());
    // The card stays, so Esc is its key only while the pointer is over it or the focus is inside.
    card.closeOnEscape(surface, () => close(false), true);

    /**
     * The words of the card for an error reply. Before a capture was shown, "not found" is the
     * worker's own message ("Nothing to paste yet.", "This capture has expired here."); an expired
     * or replaced capture gets the card's words. Any other refusal: the message of the service
     * worker with the real keys.
     * @param {{ code: string, message: string }} reply
     * @param {boolean} shown  The card shows a capture: every "gone" code means that it ended.
     * @returns {string}
     */
    function refusal(reply, shown) {
      const notFound = config.err?.['SESSION_NOT_FOUND'] || 'E_SESSION_NOT_FOUND';
      const gone = shown || reply.code !== notFound ? ui.goneReason(config, reply.code, 'shelf') : '';
      return gone || ui.withKeys(config, reply.message || TEXT.unreachable);
    }

    /**
     * @param {string} message
     * @param {boolean} nothingYet  There is no capture: say how long one stays. Else `message`
     *   is a refusal of the service worker, and it stands alone.
     */
    function showEmpty(message, nothingYet) {
      surface.replaceChildren();
      const tile = ui.el('span', 'tile');
      tile.setAttribute('aria-hidden', 'true');
      tile.append(ui.glyph());
      const text = ui.el('div', 'emptytext');
      text.append(ui.el('p', 'lead', message));
      if (nothingYet) text.append(ui.el('p', 'small muted', TEXT.emptyKeep));
      const row = ui.el('div', 'empty');
      row.setAttribute('role', 'status');
      row.append(tile, text);
      const top = ui.el('div', 'head');
      top.append(row, closeButton);
      surface.append(top);
      void surface.offsetWidth;
    }

    /** @param {NonNullable<ReturnType<typeof readSummary>>} info */
    function showCapture(info) {
      surface.replaceChildren();
      const { tiles } = info;
      const many = tiles > 1;
      const tooTall = ui.exceedsClipboard(info.widthPx, info.heightPx, maxClipboardBytes);

      // Thumbnail and title.
      const known = info.thumbWidth > 0 && info.thumbHeight > 0;
      const ratio = known ? info.thumbHeight / info.thumbWidth : 1;
      const thumbHeight = Math.round(Math.min(THUMB_MAX_HEIGHT, Math.max(28, THUMB_WIDTH * ratio)));
      const thumb = ui.el('div', 'thumb');
      thumb.setAttribute('aria-hidden', 'true');
      thumb.style.width = `${THUMB_WIDTH}px`;
      thumb.style.height = `${thumbHeight}px`;
      const canvas = ui.el('canvas');
      const dpr = Math.max(1, Math.min(3, Number(globalThis.devicePixelRatio) || 1));
      canvas.width = Math.round(THUMB_WIDTH * dpr);
      canvas.height = Math.round(thumbHeight * dpr);
      thumb.append(canvas);
      void ui.drawPng(canvas, info.thumbnail);

      const title = ui.el('div', 'title');
      title.append(ui.glyph(), ui.text('Paste the last capture'));
      // Where the pixels come from and how old they are, and into which page they go. Both lines
      // are part of the card in every state: the user sees them before anything is copied.
      const age = ageText(info.createdAt);
      const count = `${ui.num(tiles)} AI screenshot${many ? 's' : ''}`;
      const from = info.sourceHost ? `from ${shownHost(info.sourceHost)}` : 'from a local file';
      const source = ui.el('div', 'caption', `${count} ${from}${age ? ` · ${age}` : ''}`);
      const into = destinationHost();
      const destination = ui.el('div', 'caption');
      /**
       * The focus is in a frame of this page (an <iframe> of another site, often): a paste goes
       * there, not into the page whose host the line names. The tray cannot see a paste in a frame.
       */
      let intoFrame = ui.focusInFrame(card.host);
      /** Writes the destination line for where the focus is now. */
      function nameDestination() {
        const text = into
          ? `Into ${intoFrame ? 'a frame on ' : ''}${shownHost(into)}`
          : intoFrame
            ? TEXT.frameNoAddress
            : TEXT.noAddress;
        if (destination.textContent !== text) destination.textContent = text;
      }
      nameDestination();
      if (info.sourceHost) source.title = info.sourceHost;
      if (into) destination.title = into;
      const head = ui.el('div', 'head');
      head.append(title, closeButton);
      const body = ui.el('div', 'body');
      body.append(head, source, destination);
      const main = ui.el('div', 'main');
      main.append(thumb, body);

      // The status line, and a second, quiet line.
      const status = ui.el('div', 'status');
      status.setAttribute('role', 'status');
      status.setAttribute('aria-live', 'polite');
      const hint = ui.el('p', 'small muted hintline');
      const says = ui.el('div', 'says');
      says.append(status, hint);
      /** What the status line shows now. */
      let shown = '';

      /**
       * @param {string} message
       * @param {'info' | 'ok' | 'error'} [level]
       * @param {string} [more]  The quiet line.
       */
      function say(message, level = 'info', more = '') {
        shown = message;
        status.dataset.level = level;
        /** @type {Record<'ok' | 'error', import('../../types/page-globals.js').IconName>} */
        const marks = { ok: 'check', error: 'warn' };
        const icon = level === 'info' || message === '' ? null : ui.icon(marks[level], '', 14);
        status.replaceChildren(...(icon ? [icon] : []), ui.text(message));
        hint.textContent = more;
      }

      // Buttons.
      const fullButton = ui.el('button', 'btn');
      fullButton.type = 'button';
      const fullLabel = ui.text('Copy full image');
      fullButton.append(fullLabel);
      const openButton = ui.el('button', 'btn');
      openButton.type = 'button';
      openButton.append(ui.icon('open'), ui.text('Open'));
      openButton.title = 'See it, copy or save it on the capture page';
      const windowButton = ui.el('button', 'btn', 'Desktop app');
      windowButton.type = 'button';
      windowButton.title = 'A small window with the numbers, for apps outside the browser';
      const row = ui.el('div', 'row');
      // A very tall image decodes to hundreds of MB. Writing it would crash this tab.
      if (!tooTall) row.append(fullButton);
      row.append(openButton, windowButton);

      // The switch for paste-to-advance: this card only, the setting is not changed. With the focus
      // in a frame it starts off: the card would not see the pastes there, and the page around the
      // frame is not where they go.
      let advance = settings.pasteAdvance !== false && !intoFrame;
      const advanceSwitch = ui.el('button', 'switch');
      advanceSwitch.type = 'button';
      advanceSwitch.setAttribute('role', 'switch');
      const track = ui.el('span', 'track');
      track.setAttribute('aria-hidden', 'true');
      advanceSwitch.append(track, ui.text(TEXT.advance));
      advanceSwitch.setAttribute('aria-checked', String(advance));

      // The guard watches the card for its whole life. Not a button: a disabled button is drawn at
      // 45% opacity, and the browser then says that it is not visible. What covers part of the
      // card, also what ignores the pointer, makes the answer "not visible".
      const watch = watchVisibility(surface, {
        onChange: guardChanged,
        raise: () => card.raise(),
        area: root,
      });
      guard = watch;

      let built = false;
      /** A covered card said so in the status line: it goes when the card is ready again. */
      let coveredShown = false;
      /**
       * A number was pressed with the keyboard (Enter or Space on a focused number): when its
       * screenshot is on the clipboard, the focus goes back to where it was before it entered the
       * card, so that the user's next key, the paste, goes there. A press with the pointer never
       * moves the focus.
       */
      let keyed = false;
      /** What had the focus in the page before it entered the card. @type {Element | null} */
      let focusBefore = null;

      const numbers = ui.createTray({
        card,
        config,
        count: tiles,
        place: 'shelf',
        load: (item) => ui.send(config, 'PAGE_SHELF_GET', { token, item }),
        fallback: (item) => ui.send(config, 'PAGE_SHELF_CLIPBOARD_FALLBACK', { token, item }),
        ready: () => watch.ready(),
        onPress: (keyboard) => {
          keyed = keyboard;
        },
        advance,
        onStatus,
        onChange: () => {
          if (built) paint();
        },
      });
      tray = numbers;

      /** @param {TrayStatus} s */
      function onStatus(s) {
        coveredShown = s.kind === 'covered';
        // "Click again in a moment" would not be true when waiting cannot help: say what can.
        const lasting = coveredShown ? watch.lasting() : '';
        const text = lasting === 'resized' ? TEXT.resized : lasting === 'small' ? TEXT.tooSmall : s.text;
        say(text, s.level, s.hint ?? '');
        // The page blocks the clipboard: the capture page is the way, so Open stands out.
        openButton.className = s.kind === 'blocked' ? 'btn primary' : 'btn';
        if (s.kind === 'clear') return;
        if (keyed && s.kind === 'clip' && focusBefore) ui.focusPage(focusBefore);
        keyed = false;
      }

      /** The buttons that follow the state of the tray. */
      function paint() {
        const s = numbers.state();
        fullButton.disabled = s.gone;
        openButton.disabled = s.gone;
        windowButton.disabled = s.gone;
        fullLabel.data =
          s.full === 'loading' ? 'Copying…' : s.full === 'clip' ? 'Full image copied' : 'Copy full image';
      }

      /** The card has asked for the first click. */
      let firstDone = false;

      /**
       * When the card is ready the first time it asks for a click on 1: nothing goes on the
       * clipboard and no screenshot comes into this page before the user's own action on the card
       * (a click on a number, or Enter or Space on a focused number). That action is the consent
       * to share this capture with this page. A page that can read the clipboard (it was granted
       * `clipboard-read`) gets nothing from a card that the user only opened.
       */
      function first() {
        if (firstDone || closed || !watch.ready()) return;
        firstDone = true;
        if (numbers.state().touched) return;
        numbers.prompt(many && advance ? TEXT.thenAdvance : many ? TEXT.thenClick : TEXT.consent);
      }

      /** The guard has a new answer. */
      function guardChanged() {
        if (closed) return;
        if (coveredShown && watch.ready()) {
          coveredShown = false;
          if (shown !== '') say('');
        }
        first();
      }

      card.listen(fullButton, 'click', () => numbers.copy('full'));
      card.listen(advanceSwitch, 'click', () => {
        advance = !advance;
        advanceSwitch.setAttribute('aria-checked', String(advance));
        numbers.setAdvance(advance);
      });

      /** True while a request of Open or Desktop app waits for its answer. */
      let opening = false;
      /** @param {'page' | 'window'} view */
      function openCapture(view) {
        if (opening) return;
        opening = true;
        void ui.send(config, 'PAGE_SHELF_OPEN', { token, view }).then((reply) => {
          opening = false;
          if (closed || reply.ok) return;
          // The capture is gone: the numbers go off as well, and the tray says why.
          if (numbers.end(reply.code)) return;
          say(refusal(reply, true), 'error');
        });
      }
      card.listen(openButton, 'click', () => openCapture('page'));
      card.listen(windowButton, 'click', () => openCapture('window'));

      // Where the focus is decides the destination line.
      const refocus = () => {
        if (closed) return;
        intoFrame = ui.focusInFrame(card.host);
        nameDestination();
      };
      card.listen(document, 'focusin', refocus, true);
      card.listen(window, 'focus', refocus);
      // The window blurs when a frame takes the focus; the frame is the active element after it.
      card.listen(window, 'blur', () => {
        if (blurTimer !== null) return;
        blurTimer = setTimeout(() => {
          blurTimer = null;
          refocus();
        }, 0);
      });

      // Keyboard: Tab reaches the numbers (the card never takes the focus by itself).
      card.listen(surface, 'focusin', (e) => {
        const from = e.relatedTarget;
        if (from && typeof from === 'object' && from !== card.host && !surface.contains(/** @type {Node} */ (from))) {
          focusBefore = /** @type {Element} */ (from);
        }
      });


      surface.append(main, numbers.element, says, row);
      if (many) surface.append(advanceSwitch);
      built = true;
      paint();
      void surface.offsetWidth;
    }

    // Ask for the last capture.
    void ui.send(config, 'PAGE_SHELF_INFO', { token }).then((reply) => {
      if (closed) return;
      if (!reply.ok) {
        showEmpty(refusal(reply, false), false);
        return;
      }
      const info = readSummary(reply.data['summary']);
      if (!info) showEmpty(ui.withKeys(config, TEXT.empty), true);
      else showCapture(info);
    });
  }

  function dismiss() {
    current?.close(false);
  }

  ns.shelf = Object.freeze(/** @type {ShelfModule} */ ({ start, dismiss }));
})();
