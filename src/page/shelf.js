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
 *    for a `blob:` page, "Into this page (no web address)" when the page has none).
 *  - Clickjacking: a page can open an element over the card (even one that ignores the pointer)
 *    and draw its own button there. One guard watches the card from the open to the close
 *    (IntersectionObserver v2 on the card, 400 ms after it became visible). EVERYTHING that brings
 *    bytes into this page or writes the clipboard asks the guard first, in the same task: a click
 *    on a number, Copy full image, the first screenshot, each write after a paste, the fetch
 *    ahead. Not ready: no fetch and no write. "Open" and "Desktop app" bring nothing into the
 *    page and need no guard.
 *  - The first screenshot goes on the clipboard without a click only when the browser has
 *    confirmed that the card is visible (v2) and the document has the focus. In every other case
 *    the card says "Click 1 to start."
 *  - The card has ONE size in every state (loading, nothing to paste, a capture of 2 or of 60
 *    screenshots, an expired capture). A page can find the outline of the card with hit tests, so
 *    an outline that followed the content would tell it whether a capture exists and how long it
 *    is. Many numbers scroll inside the card.
 *
 * The card never takes the focus from the page: a press on it does not move the focus. Esc closes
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
  /**
   * The first screenshot goes on the clipboard when the card opens, without a click (only with a
   * confirmed visible card and a focused document). False: the card always asks for a click on 1.
   */
  const COPY_FIRST_WITHOUT_CLICK = true;

  const TEXT = Object.freeze({
    empty: 'Nothing to paste yet. Press Alt+Shift+S to spool a page.', // The keys: ui.withKeys.
    emptyKeep: 'Captures stay ready for 60 minutes.',
    unreachable: 'Could not reach the extension. Try again.',
    noAddress: 'Into this page (no web address)',
    advance: 'Load the next one after each paste',
  });

  // The card has one height for every state: see "ONE size" in the file comment.
  const CSS = `
.card { height: 360px; max-height: calc(100% - 32px); overflow-x: hidden; overflow-y: auto; }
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
   * Tells when it is safe to act on a click on the card. A page can open an element over the card
   * (also one with `pointer-events: none`, which a click goes through) and draw its own button
   * there. So the card is "ready" only while the browser says that nothing covers it
   * (IntersectionObserver v2: `isVisible`), and only 400 ms after it became visible. Without v2 the
   * wait alone applies. `onChange` runs when the answer may have changed.
   * @param {Element} element  The card.
   * @param {{ onChange: () => void, raise: () => void }} hooks  `raise` puts the card above
   *   what covers it.
   */
  function watchVisibility(element, { onChange, raise }) {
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

    restart();
    try {
      if (typeof IntersectionObserver === 'function') {
        observer = new IntersectionObserver(
          (entries) => {
            const entry = entries[entries.length - 1];
            if (!entry || stopped) return;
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
      /** True when a click may act now. */
      ready() {
        return !stopped && visible && clock() - since >= DWELL_MS;
      },
      /**
       * True when the browser itself (v2) has said that the card is visible, for 400 ms: what a
       * write without a click needs.
       */
      sure() {
        return !stopped && visible && confirmed && clock() - since >= DWELL_MS;
      },
      /** True when the browser says that something covers the card. */
      covered() {
        return !visible;
      },
      stop() {
        stopped = true;
        stopTimer();
        try {
          observer?.disconnect();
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

    /** @param {boolean} [immediately] */
    function close(immediately = false) {
      if (closed) return;
      closed = true;
      guard?.stop();
      tray?.stop();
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
     * The words of the card for an error reply: its own for a capture that is gone, else the
     * message of the service worker with the real keys.
     * @param {{ code: string, message: string }} reply
     * @returns {string}
     */
    function refusal(reply) {
      return (
        ui.goneReason(config, reply.code, reply.message, 'shelf') ||
        ui.withKeys(config, reply.message || TEXT.unreachable)
      );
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
      const destination = ui.el(
        'div',
        'caption',
        into ? `Into ${shownHost(into)}` : TEXT.noAddress,
      );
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

      // The switch for paste-to-advance: this card only, the setting is not changed.
      let advance = settings.pasteAdvance !== false;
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
      const watch = watchVisibility(surface, { onChange: guardChanged, raise: () => card.raise() });
      guard = watch;

      let built = false;
      /** A covered card said so in the status line: it goes when the card is ready again. */
      let coveredShown = false;
      const numbers = ui.createTray({
        card,
        config,
        count: tiles,
        place: 'shelf',
        load: (item) => ui.send(config, 'PAGE_SHELF_GET', { token, item }),
        fallback: (item) => ui.send(config, 'PAGE_SHELF_CLIPBOARD_FALLBACK', { token, item }),
        ready: () => watch.ready(),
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
        say(s.text, s.level, s.hint ?? '');
        // The page blocks the clipboard: the capture page is the way, so Open stands out.
        openButton.className = s.kind === 'blocked' ? 'btn primary' : 'btn';
      }

      /** The buttons that follow the state of the tray. */
      function paint() {
        const s = numbers.state();
        fullButton.disabled = s.gone;
        fullLabel.data =
          s.full === 'loading' ? 'Copying…' : s.full === 'clip' ? 'Full image copied' : 'Copy full image';
      }

      /** The first screenshot was tried, or the user was told to click. */
      let firstDone = false;

      /**
       * When the card opens: screenshot 1 goes on the clipboard without a click, when the browser
       * has confirmed that the card is visible and the document has the focus. Else the card asks
       * for a click on 1.
       */
      function first() {
        if (firstDone || closed || !watch.ready()) return;
        firstDone = true;
        if (numbers.state().touched) return;
        if (COPY_FIRST_WITHOUT_CLICK && watch.sure() && ui.pageFocused()) numbers.copy(0, 'first');
        else numbers.prompt();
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
          say(refusal(reply), 'error');
        });
      }
      card.listen(openButton, 'click', () => openCapture('page'));
      card.listen(windowButton, 'click', () => openCapture('window'));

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
        showEmpty(refusal(reply), false);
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
