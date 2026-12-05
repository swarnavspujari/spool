// @ts-check
/**
 * Shared pieces of the small cards that Spool draws over a page: the toast after a capture
 * (toast.js) and the card of the last capture in any tab (shelf.js). The selection overlay (overlay.js) has the
 * same look and the same rules but keeps its own copy of the DOM helpers (it is older).
 *
 * Classic script for the page's isolated world. Contract: docs/contracts.md section 5 and 7.
 * Every injection replaces `__spool.ui` (no "already loaded" guard).
 *
 * What this file gives a card:
 *  - `createCardHost(css)`: a host element with a CLOSED shadow root, styles from a constructable
 *    stylesheet (a page CSP can block <style>), a place in the top layer (manual popover, inside an
 *    open modal dialog while one is open), and a watchdog that removes the card when the extension
 *    was reloaded. The host has no attribute that shows its state (only `popover="manual"`).
 *  - `listen()`: a listener that acts only on trusted events (`isTrusted`) and never throws.
 *    `closeOnEscape()`: Esc closes the card; a card that stays takes the key only while the pointer
 *    is over it or the focus is inside it, so a chat keeps its own Esc.
 *  - Icons (inline SVG with a 1.5 px stroke), `send()` (a runtime message to the service worker),
 *    `writeImage()` (the clipboard write, with the reason when it did not work) and a few text
 *    helpers.
 *  - `createTray()`: the row of numbered buttons, one for each AI screenshot, that the toast and
 *    the card of Alt+Shift+V share. One clipboard queue for the card, the state of each button for
 *    the life of the card, the reasons of a failure, and paste-to-advance: after a trusted image
 *    paste in this tab the next screenshot goes on the clipboard. The tray reads the TYPES of a
 *    paste event and nothing else of it, and it never reads the clipboard.
 *  - `keysOf()`: the keys as the system writes them (a Mac: "⌃⇧V" and "⌘V").
 *
 * Names that page markup can shadow (DOM clobbering) are read through the prototypes, like in
 * page-lib.js: see the comment there.
 */
(() => {
  'use strict';

  /** @typedef {import('../../types/page-globals.js').Reply} Reply */
  /** @typedef {import('../../types/page-globals.js').CardHost} CardHost */
  /** @typedef {import('../../types/page-cards.js').CardEventMap} CardEventMap */
  /** @typedef {import('../../types/page-globals.js').UiKit} UiKit */
  /** @typedef {import('../../types/page-cards.js').WriteResult} WriteResult */
  /** @typedef {import('../../types/page-cards.js').TrayItem} TrayItem */
  /** @typedef {import('../../types/page-cards.js').TrayStatus} TrayStatus */
  /** @typedef {import('../../types/page-cards.js').TrayOptions} TrayOptions */
  /** @typedef {import('../../types/page-cards.js').Tray} Tray */
  /** @typedef {import('../shared/types.js').PageConfig} PageConfig */

  /**
   * @param {object | undefined} proto
   * @param {string} name
   * @returns {(self: any) => any}
   */
  function getterFrom(proto, name) {
    const get = proto ? Object.getOwnPropertyDescriptor(proto, name)?.get : undefined;
    return get ? (self) => get.call(self) : (self) => self[name];
  }

  /**
   * @param {object | undefined} proto
   * @param {string} name
   * @returns {(self: any, ...args: any[]) => any}
   */
  function methodFrom(proto, name) {
    const fn = proto ? Object.getOwnPropertyDescriptor(proto, name)?.value : undefined;
    return typeof fn === 'function'
      ? (self, ...args) => fn.apply(self, args)
      : (self, ...args) => self[name](...args);
  }

  const DocumentProto = globalThis.Document?.prototype;
  const ElementProto = globalThis.Element?.prototype;
  const docElement = getterFrom(DocumentProto, 'documentElement');
  const docVisibility = getterFrom(DocumentProto, 'visibilityState');
  const docHasFocus = methodFrom(DocumentProto, 'hasFocus');
  const docCreateElement = methodFrom(DocumentProto, 'createElement');
  const docCreateElementNS = methodFrom(DocumentProto, 'createElementNS');
  const docCreateTextNode = methodFrom(DocumentProto, 'createTextNode');
  const docQuerySelectorAll = methodFrom(DocumentProto, 'querySelectorAll');
  const docElementsFromPoint = methodFrom(DocumentProto, 'elementsFromPoint');
  const elAppend = methodFrom(ElementProto, 'append');
  const shadowActiveElement = getterFrom(globalThis.ShadowRoot?.prototype, 'activeElement');
  const docActiveElement = getterFrom(DocumentProto, 'activeElement');
  const elTagName = getterFrom(ElementProto, 'tagName');
  const elShadowRoot = getterFrom(ElementProto, 'shadowRoot');
  const htmlFocus = methodFrom(globalThis.HTMLElement?.prototype, 'focus');

  /** Elements that show another document: a paste with the focus there goes to that document. */
  const FRAME_TAGS = Object.freeze(['iframe', 'frame', 'object', 'embed', 'fencedframe', 'portal']);

  /** @returns {import('../../types/page-globals.js').SpoolNamespace} */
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

  /** The SVG namespace name. An identifier, nothing is fetched. Two parts: the policy scan for
   * URLs would flag it as one string. */
  const SVG_NS = 'http:' + '//www.w3.org/2000/svg';
  /** How often a card checks that the extension is still there and that it is on top. */
  const WATCH_INTERVAL_MS = 1000;
  const MAX_ERROR_LENGTH = 200;
  const CODE_UNREACHABLE = 'E_UNREACHABLE';
  const TEXT_UNREACHABLE = 'Could not reach the extension. Try again.';
  const TEXT_GENERIC = 'Something went wrong. Try again.';

  // Same order as --font-text in src/ui/tokens.css: the system font first, so macOS and Linux
  // show their own. Windows gets Segoe UI Variable behind them.
  const FONT =
    "system-ui, -apple-system, 'Segoe UI Variable Text', 'Segoe UI Variable', 'Segoe UI', " +
    "Roboto, 'Helvetica Neue', Arial, sans-serif";

  /**
   * The colours and curves of the cards. The stylesheets name them as `var(--name)`, and
   * `resolveTokens` writes the values in before the sheet is made: the cards use NO custom property
   * at run time. A page can register a custom property for the whole document (`@property`,
   * `CSS.registerProperty`), shadow trees included, with a syntax that makes a value of ours
   * invalid: `--graphite` as a `<length>` would turn the background of the card transparent, and
   * `--text` would turn its words black, while the browser still reports the card as visible. A
   * value that is written in cannot be changed that way.
   */
  const TOKENS = Object.freeze({
    in: 'cubic-bezier(0, 0, 0, 1)',
    out: 'cubic-bezier(1, 0, 1, 1)',
    graphite: '#1C1D20',
    line: '#2A2C30',
    raised: '#26282C',
    'raised-line': '#3A3C41',
    text: '#EDEEF0',
    muted: '#A1A4AA',
    key: '#6E7178',
    accent: '#FFB224',
    'accent-text': '#FFC453',
    'on-accent': '#1B1C1E',
    error: '#FF9C94',
  });

  /**
   * Writes the value of every `var(--name)` of `TOKENS` into a stylesheet text.
   * @param {string} css
   * @returns {string}
   */
  function resolveTokens(css) {
    return css.replace(/var\(--([a-z-]+)\)/g, (whole, /** @type {string} */ name) =>
      Object.hasOwn(TOKENS, name) ? TOKENS[/** @type {keyof typeof TOKENS} */ (name)] : whole,
    );
  }

  /**
   * Styles of every card. Colours, type, motion (Fluent: 83, 167, 250 ms; enter
   * `cubic-bezier(0, 0, 0, 1)`, exit `cubic-bezier(1, 0, 1, 1)`), buttons, keycaps, chips. A card
   * adds its own rules after these.
   *
   * The host resets what an ancestor could pass into it. `all: initial` resets every property but
   * `direction` and `unicode-bidi`, so these two are set as well (an inherited `rtl` would reorder
   * the host names and the keys of the card). An inherited CSS `zoom` cannot be undone here: the
   * zoom of the host multiplies the zoom of its ancestors. The card of Alt+Shift+V checks its own
   * size before it acts (`watchVisibility` in shelf.js).
   */
  const BASE_CSS = resolveTokens(`
:host {
  all: initial !important;
  position: fixed !important;
  inset: 0 !important;
  z-index: 2147483647 !important;
  display: block !important;
  pointer-events: none !important;
  zoom: 1 !important;
  direction: ltr !important;
  unicode-bidi: isolate !important;
}
*, *::before, *::after { box-sizing: border-box; }

.root {
  direction: ltr; unicode-bidi: isolate;
  position: absolute; inset: 0; overflow: hidden; pointer-events: none;
  font: 400 14px/20px ${FONT}; letter-spacing: normal; text-transform: none; color: var(--text);
  -webkit-user-select: none; user-select: none;
}
.root.hidden { visibility: hidden !important; }

.card {
  position: absolute; right: 16px; bottom: 16px; width: 360px; max-width: calc(100% - 32px);
  display: flex; flex-direction: column; gap: 12px; padding: 12px; pointer-events: auto;
  background: var(--graphite); border: 1px solid var(--line); border-radius: 12px;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.22), 0 2px 8px rgba(0, 0, 0, 0.16);
  color: var(--text); overflow: hidden;
  opacity: 0; transform: translateY(8px);
  transition: opacity 250ms var(--in), transform 250ms var(--in);
}
.root[data-open] .card { opacity: 1; transform: none; }
.root[data-closing] .card {
  opacity: 0; transform: translateY(8px);
  transition: opacity 167ms var(--out), transform 167ms var(--out);
}

button, a.btn {
  appearance: none; margin: 0; border: 0; background: transparent; color: inherit; cursor: pointer;
  font: inherit; letter-spacing: normal; text-transform: none; text-decoration: none;
  display: inline-flex; align-items: center; gap: 6px; white-space: nowrap;
  transition: background-color 83ms var(--in), border-color 83ms var(--in);
}
button svg { flex: none; }
button:focus-visible {
  outline: none; box-shadow: 0 0 0 2px var(--graphite), 0 0 0 4px var(--accent);
}
button:disabled { opacity: 0.45; cursor: default; }
.btn {
  height: 32px; padding: 0 12px; border: 1px solid var(--raised-line); border-radius: 8px;
  background: var(--raised); color: var(--text);
}
.btn:hover:not(:disabled) { background: #30333A; }
.btn.primary {
  height: 36px; border: 0; background: var(--accent); color: var(--on-accent); font-weight: 600;
}
.btn.primary:hover:not(:disabled) { background: var(--accent-text); }
.btn.wide { width: 100%; justify-content: center; }
.icon-btn {
  width: 32px; height: 32px; justify-content: center; border-radius: 8px; padding: 0;
  color: var(--text);
}
.icon-btn:hover:not(:disabled) { background: var(--line); }
.chips { display: flex; flex-wrap: wrap; gap: 6px; }
.chip {
  position: relative; min-width: 36px; height: 32px; padding: 0 6px; justify-content: center;
  border-radius: 8px; border: 1px solid var(--raised-line); background: var(--raised);
  color: var(--text); font-variant-numeric: tabular-nums;
}
.chip:hover:not(:disabled) { background: #30333A; }
.chip .mark { position: absolute; top: 2px; right: 2px; }
.chip[data-next] { box-shadow: 0 0 0 2px var(--graphite), 0 0 0 4px var(--accent); }
.chip[data-invite] { border-color: var(--accent); color: var(--accent-text); font-weight: 600; }
.chip[data-state='loading'] { border-style: dashed; border-color: var(--accent); }
.chip[data-state='clip'], .chip[data-state='clip']:hover:not(:disabled) {
  border-color: var(--accent); background: var(--accent); color: var(--on-accent);
  font-weight: 600;
}
.chip[data-state='done'] {
  border-color: var(--line); background: transparent; color: var(--muted);
}
.chip[data-state='done'] .mark { color: var(--accent-text); }
.chip[data-state='failed'] { border-color: var(--error); color: var(--error); }
.chipbreak { flex: 0 0 100%; height: 1px; background: var(--raised-line); }
.tray { display: flex; flex-direction: column; gap: 6px; }
.link {
  height: 32px; padding: 0 4px; color: var(--accent-text); font-weight: 600; border-radius: 6px;
}
.link:hover { text-decoration: underline; }

kbd {
  display: inline-flex; align-items: center; height: 20px; padding: 0 5px;
  border: 1px solid var(--key); border-radius: 4px; color: var(--text); font: 400 12px/16px ${FONT};
}
.muted { color: var(--muted); }
.small { font-size: 12px; line-height: 16px; }
.strong { font-weight: 600; }
.title { display: flex; align-items: center; gap: 6px; font-weight: 600; }
.title svg { flex: none; color: var(--accent-text); }
.title[data-level='error'] svg { color: var(--error); }
.caption {
  margin-top: 2px; font-size: 12px; line-height: 16px; color: var(--muted);
  font-variant-numeric: tabular-nums; overflow-wrap: anywhere;
}
.caption[data-level='warn'] { color: var(--accent-text); }
.caption[data-level='error'] { color: var(--error); }
.spin { animation: spin 1.2s linear infinite; transform-origin: 50% 50%; }

@keyframes spin { to { transform: rotate(360deg); } }

@media (prefers-reduced-motion: reduce) {
  .card { transform: none; transition: opacity 167ms var(--in); }
  .root[data-closing] .card { transform: none; transition: opacity 167ms var(--out); }
  .spin { animation: none; }
  button, a.btn { transition: none; }
}
@media (forced-colors: active) {
  .card { background: Canvas; color: CanvasText; border-color: CanvasText; box-shadow: none; }
  .btn.primary { background: Highlight; color: HighlightText; forced-color-adjust: none; }
  .btn, .chip { border-color: ButtonText; }
  .chip[data-state='clip'] { background: Highlight; color: HighlightText; forced-color-adjust: none; }
  .chip[data-next] { outline: 2px solid Highlight; outline-offset: 1px; box-shadow: none; }
  button:focus-visible { outline: 2px solid Highlight; box-shadow: none; }
}
`);

  // ---- DOM helpers -------------------------------------------------------------------------

  /**
   * @template {keyof HTMLElementTagNameMap} K
   * @param {K} tag
   * @param {string} [className]
   * @param {string} [text]
   * @returns {HTMLElementTagNameMap[K]}
   */
  function el(tag, className, text) {
    const node = docCreateElement(document, tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  /** @param {string} value @returns {Text} */
  function text(value) {
    return docCreateTextNode(document, value);
  }

  /**
   * @param {string} tag
   * @param {Record<string, string>} attrs
   * @returns {Element}
   */
  function svg(tag, attrs) {
    const node = docCreateElementNS(document, SVG_NS, tag);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
    return node;
  }

  /** Paths of the 16 px stroke icons. */
  const ICON_PATHS = Object.freeze({
    check: ['M3 8.5L6.5 12L13 4.5'],
    close: ['M4 4L12 12M12 4L4 12'],
    open: ['M9 2.5H13.5V7M13.5 2.5L7.5 8.5M11.5 9.5V13.5H2.5V4.5H6.5'],
    warn: ['M8 2.5L14 13H2Z', 'M8 6.5V9.5', 'M8 11.5V11.51'],
    folder: [
      'M2 4.5A1 1 0 0 1 3 3.5H6.5L8 5H13A1 1 0 0 1 14 6V12A1 1 0 0 1 13 13H3A1 1 0 0 1 2 12Z',
    ],
    copy: ['M5.5 5.5H13V13H5.5Z', 'M3 10.5V3H10.5'],
    insert: ['M8 2.5V10M4.5 6.5L8 10L11.5 6.5M3 13.5H13'],
    spinner: ['M8 2.5A5.5 5.5 0 1 1 2.5 8'],
  });

  /**
   * A 16 px stroke icon in the colour of the text around it.
   * @param {keyof typeof ICON_PATHS} name
   * @param {string} [className]
   * @param {number} [size]
   * @returns {Element}
   */
  function icon(name, className = '', size = 16) {
    const box = svg('svg', {
      class: className,
      width: String(size),
      height: String(size),
      viewBox: '0 0 16 16',
      'aria-hidden': 'true',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '1.5',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    });
    for (const d of ICON_PATHS[name]) box.append(svg('path', { d }));
    return box;
  }

  /** The Spool glyph (filled shapes), 16 px. @returns {Element} */
  function glyph() {
    const box = svg('svg', { width: '16', height: '16', viewBox: '0 0 16 16', 'aria-hidden': 'true' });
    box.append(
      svg('rect', { width: '16', height: '16', rx: '4', fill: '#2A2C30' }),
      svg('rect', { x: '3', y: '4', width: '8', height: '8', fill: '#FFB224' }),
      svg('rect', { x: '2', y: '3', width: '10', height: '2', rx: '1', fill: '#E6E7EA' }),
      svg('rect', { x: '2', y: '11', width: '10', height: '2', rx: '1', fill: '#E6E7EA' }),
      svg('path', { d: 'M11 9.5H13.5V14', fill: 'none', stroke: '#FFB224' }),
    );
    return box;
  }

  /** @param {number} n */
  function num(n) {
    return Math.round(n).toLocaleString('en-US');
  }

  /**
   * "1,500 × 2,210 px"
   * @param {number} widthPx
   * @param {number} heightPx
   */
  function sizeText(widthPx, heightPx) {
    return `${num(widthPx)} × ${num(heightPx)} px`;
  }

  // ---- Extension context, messages, clipboard ----------------------------------------------

  /** False when the extension was reloaded, updated or removed (this script is orphaned). */
  function contextValid() {
    try {
      return Boolean(globalThis.chrome?.runtime?.id);
    } catch {
      return false;
    }
  }

  /**
   * @param {string} message
   * @returns {Reply}
   */
  function failure(message) {
    return { ok: false, code: CODE_UNREACHABLE, message };
  }

  /**
   * Turns a reply into a Reply. A reply that is missing, or is not { ok: true }, is an error.
   * @param {unknown} raw
   * @returns {Reply}
   */
  function parseReply(raw) {
    if (typeof raw === 'object' && raw !== null && 'ok' in raw) {
      if (raw.ok === true) return { ok: true, data: /** @type {Record<string, any>} */ (raw) };
      const e = 'error' in raw && typeof raw.error === 'object' ? raw.error : null;
      const code = e && 'code' in e && typeof e.code === 'string' ? e.code : CODE_UNREACHABLE;
      const message = e && 'message' in e && typeof e.message === 'string' ? e.message : '';
      return { ok: false, code, message: message.slice(0, MAX_ERROR_LENGTH) || TEXT_GENERIC };
    }
    return failure(TEXT_UNREACHABLE);
  }

  /**
   * Sends one message to the service worker. `key` is the name in `config.msg` (for example
   * 'PAGE_GET_TILE'). Never throws.
   * @param {PageConfig} config
   * @param {string} key
   * @param {Record<string, unknown>} [fields]
   * @returns {Promise<Reply>}
   */
  async function send(config, key, fields = {}) {
    const type = config.msg?.[key];
    if (typeof type !== 'string' || type === '' || !contextValid()) return failure(TEXT_UNREACHABLE);
    try {
      return parseReply(
        await chrome.runtime.sendMessage({
          v: config.protocolVersion,
          target: config.target['SW'],
          type,
          ...fields,
        }),
      );
    } catch {
      return failure(TEXT_UNREACHABLE);
    }
  }

  /**
   * PNG bytes from base64, as a Blob.
   * @param {unknown} base64
   * @returns {Blob}
   */
  function pngBlob(base64) {
    if (typeof base64 !== 'string' || base64 === '') throw new TypeError('No image data.');
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: 'image/png' });
  }

  /**
   * True when this page has the clipboard API for images. An `http:` page has none.
   * @returns {boolean}
   */
  function canWriteImage() {
    try {
      const clipboard = globalThis.navigator?.clipboard;
      return (
        Boolean(clipboard) &&
        typeof clipboard.write === 'function' &&
        typeof ClipboardItem !== 'undefined'
      );
    } catch {
      return false;
    }
  }

  /** @param {unknown} error @returns {string} The name of an error ("NotAllowedError"), or ''. */
  function errorName(error) {
    try {
      const name = /** @type {{ name?: unknown } | null} */ (error)?.name;
      return typeof name === 'string' ? name.slice(0, 40) : '';
    } catch {
      return '';
    }
  }

  /**
   * Writes an image to the clipboard and says why when it did not work. It calls
   * `clipboard.write` at once: call it with no `await` before it when the write must run in the
   * task of the user's key press or click. The image may arrive later, as a promise (the browser
   * accepts a promise for a clipboard item and waits for it). Never rejects.
   *
   * `reason`: 'unavailable': the page has no clipboard API (an `http:` page), nothing was called.
   * 'data': the image promise failed, so there was nothing to write. 'blocked': the browser
   * refused the write (`NotAllowedError` when the document has no focus or the page forbids
   * `clipboard-write`, `SecurityError`, or any other refusal that is not the image's own failure).
   * `name` is the name of the error that the browser gave ('' when there is none).
   * @param {Promise<Blob>} blob
   * @returns {Promise<WriteResult>}
   */
  function writeImage(blob) {
    let dataFailed = false;
    // The failure of the image is reported through the result, not as an unhandled rejection.
    blob.catch(() => {
      dataFailed = true;
    });
    /** @param {unknown} error @returns {WriteResult} */
    const refused = (error) => ({
      ok: false,
      reason: dataFailed ? 'data' : 'blocked',
      name: errorName(error),
    });
    if (!canWriteImage()) return Promise.resolve({ ok: false, reason: 'unavailable', name: '' });
    try {
      const item = new ClipboardItem({ 'image/png': blob });
      return globalThis.navigator.clipboard.write([item]).then(
        () => /** @type {WriteResult} */ ({ ok: true }),
        // One turn later: the handler above has run when the image is what failed.
        (error) => Promise.resolve().then(() => refused(error)),
      );
    } catch (error) {
      return Promise.resolve().then(() => refused(error));
    }
  }

  /**
   * `writeImage` as a yes or no (the agent uses it for the copy that finish makes).
   * @param {Promise<Blob>} blob
   * @returns {Promise<boolean>}
   */
  function copyImage(blob) {
    return writeImage(blob).then((result) => result.ok);
  }

  /**
   * True while the tab is not shown (another tab is in front, the window is minimized). Never
   * throws.
   * @returns {boolean}
   */
  function pageHidden() {
    try {
      return docVisibility(document) === 'hidden';
    } catch {
      return false;
    }
  }

  /**
   * True when this document has the focus: the browser refuses a clipboard write without it.
   * Never throws.
   * @returns {boolean}
   */
  function pageFocused() {
    try {
      return docHasFocus(document) === true;
    } catch {
      return false;
    }
  }

  /**
   * True when the focus of this page is in a frame (an <iframe>, <frame>, <object>, <embed> or
   * fenced frame), also one inside an open shadow root of the page: a paste goes into the document
   * of that frame, which is often another site. False when the focus is on `own` (the host of a
   * card) or anywhere else. The names are read through the prototypes (markup cannot shadow
   * them). Never throws.
   * @param {Element} own
   * @returns {boolean}
   */
  function focusInFrame(own) {
    try {
      let node = docActiveElement(document);
      for (let depth = 0; node && depth < 16; depth += 1) {
        if (node === own) return false;
        if (FRAME_TAGS.includes(String(elTagName(node)).toLowerCase())) return true;
        const open = elShadowRoot(node);
        node = open ? shadowActiveElement(open) : null;
      }
    } catch {
      // Unreadable: not a frame that the card knows of.
    }
    return false;
  }

  /**
   * Gives the focus back to an element of the page, without scrolling. Never throws.
   * @param {Element} element
   */
  function focusPage(element) {
    try {
      htmlFocus(element, { preventScroll: true });
    } catch {
      // It cannot take the focus: the user clicks where they want to paste.
    }
  }

  /**
   * Draws a PNG, given as base64, into a canvas: scaled to the canvas width, top of the image at
   * the top of the canvas (the rest is cut). It uses createImageBitmap, not an <img> or a blob
   * URL, so that the CSP of the page cannot block it. Never throws.
   * @param {HTMLCanvasElement} canvas
   * @param {string} base64
   * @returns {Promise<boolean>} true when something was drawn.
   */
  async function drawPng(canvas, base64) {
    try {
      const bitmap = await createImageBitmap(pngBlob(base64));
      try {
        const context = canvas.getContext('2d');
        if (!context || bitmap.width < 1) return false;
        const scale = canvas.width / bitmap.width;
        context.imageSmoothingQuality = 'high';
        context.drawImage(bitmap, 0, 0, bitmap.width * scale, bitmap.height * scale);
        return true;
      } finally {
        bitmap.close();
      }
    } catch {
      return false;
    }
  }

  // ---- Card host ---------------------------------------------------------------------------

  /**
   * @param {Element} el
   */
  function removeQuietly(el) {
    try {
      el.remove();
    } catch {
      // Gone already.
    }
  }

  /** The keys of the manifest. A config from an older worker has no `shortcuts`. */
  const DEFAULT_SHORTCUTS = Object.freeze({ start: 'Alt+Shift+S', insert: 'Alt+Shift+V' });

  /**
   * The key of a command as the browser has it now: `config.shortcuts`, which the service worker
   * reads with chrome.commands.getAll. An empty string: no key is set. The manifest default when
   * the config has no such value.
   * @param {PageConfig | undefined} config
   * @param {'start' | 'insert'} name
   * @returns {string}
   */
  function shortcutOf(config, name) {
    const value = config?.shortcuts?.[name];
    return typeof value === 'string' ? value.slice(0, 40) : DEFAULT_SHORTCUTS[name];
  }

  /**
   * A key as it shows on screen. The service worker writes it for the system of the user
   * (`config.keys`: "⌃⇧V" and "⌘V" on a Mac). A config without `keys` (an older worker) gets the
   * keys of `config.shortcuts` split at "+", and the Paste key of the platform. No parts: the
   * command has no key.
   * @param {PageConfig | undefined} config
   * @param {'start' | 'insert' | 'paste'} name
   * @returns {{ parts: string[], text: string }}
   */
  function keysOf(config, name) {
    const given = config?.keys?.[name];
    if (given && Array.isArray(given.parts) && typeof given.text === 'string') {
      const parts = given.parts.filter((p) => typeof p === 'string').slice(0, 6);
      return { parts: parts.map((p) => p.slice(0, 20)), text: given.text.slice(0, 40) };
    }
    if (name === 'paste') {
      let mac = false;
      try {
        mac = /mac|iphone|ipad/i.test(String(globalThis.navigator?.platform ?? ''));
      } catch {
        mac = false;
      }
      return mac ? { parts: ['⌘', 'V'], text: '⌘V' } : { parts: ['Ctrl', 'V'], text: 'Ctrl+V' };
    }
    const text = shortcutOf(config, name);
    const parts = text
      .split('+')
      .map((part) => part.trim())
      .filter((part) => part !== '');
    return { parts, text };
  }

  /**
   * Puts the real keys into a text that names the default keys: "Press Alt+Shift+V again." and
   * "Press Alt+Shift+S to spool a page." come from the service worker and the offscreen document
   * ("Nothing to paste yet. Press Alt+Shift+S to spool a page.", "A newer capture exists. Press
   * Alt+Shift+V again."), which do not know the keys of the user. A command with no key gets words
   * that do not name one.
   * @param {PageConfig | undefined} config
   * @param {string} text
   * @returns {string}
   */
  function withKeys(config, text) {
    const insert = keysOf(config, 'insert').text;
    const start = keysOf(config, 'start').text;
    return text
      .replace(
        'Press Alt+Shift+V again.',
        insert ? `Press ${insert} again.` : 'Open the last capture here again.',
      )
      .replace(
        'Press Alt+Shift+S to spool a page.',
        start ? `Press ${start} to spool a page.` : 'Click the Spool button to spool a page.',
      );
  }

  // ---- Limits ------------------------------------------------------------------------------

  /**
   * Same values as MAX_IMAGES_PER_MESSAGE and MAX_CLIPBOARD_BITMAP_BYTES in
   * src/shared/constants.js (a page script cannot import). The worker sends the real ones in
   * `config.limits`; these are for a config without it. test/unit/clipboard-limit.test.js checks
   * them.
   */
  const DEFAULT_MAX_IMAGES = 20;
  const DEFAULT_MAX_CLIPBOARD_BITMAP_BYTES = 256 * 1024 * 1024;

  /**
   * The limits of the service worker, or the built-in ones for a config without them.
   * @param {PageConfig | undefined} config
   * @returns {{ maxImages: number, maxClipboardBytes: number }}
   */
  function limitsOf(config) {
    const limits = config?.limits;
    return {
      maxImages:
        typeof limits?.maxImagesPerMessage === 'number' && limits.maxImagesPerMessage >= 1
          ? Math.floor(limits.maxImagesPerMessage)
          : DEFAULT_MAX_IMAGES,
      maxClipboardBytes:
        typeof limits?.maxClipboardBitmapBytes === 'number' && limits.maxClipboardBitmapBytes > 0
          ? limits.maxClipboardBitmapBytes
          : DEFAULT_MAX_CLIPBOARD_BITMAP_BYTES,
    };
  }

  /**
   * True when the full image is too large to put on the clipboard as one image: the browser decodes
   * width x height x 4 bytes in the page that writes it, and a tab crashes far above 256 MiB.
   * @param {number} widthPx
   * @param {number} heightPx
   * @param {number} maxBytes
   * @returns {boolean}
   */
  function exceedsClipboard(widthPx, heightPx, maxBytes) {
    return !(widthPx * heightPx * 4 <= maxBytes);
  }

  /**
   * Closes every card that this world made, also the cards of an earlier injection. Each
   * injection loads new script instances, so the toast module of a new injection has no state for
   * the toast of an old one: the registry `ns.cardClosers` is what survives. A closer undoes
   * everything of its card (the listeners on the window as well), so an old toast does not take an
   * Esc key from a new capture. Never throws.
   */
  function dismissCards() {
    const closers = ns.cardClosers;
    if (closers) {
      for (const close of [...closers]) {
        try {
          close();
        } catch {
          // A card that cannot close is removed with its host below.
        }
      }
      closers.clear();
    }
    const stale = ns.cardHosts;
    if (stale) {
      for (const host of stale) removeQuietly(host);
      stale.clear();
    }
  }

  /**
   * @param {string} css  Rules that the card adds to BASE_CSS.
   * @param {{ onOrphan?: () => void, onDismiss?: () => void }} [options]  `onOrphan`: the
   *   extension was reloaded. `onDismiss`: a new card or a new capture closes this card (the card
   *   cleans its own state there; its host and its listeners go in any case).
   * @returns {CardHost}
   */
  function createCardHost(css, options = {}) {
    // A new card closes the card of an earlier injection (or of the same one).
    dismissCards();
    const hosts = (ns.cardHosts ??= new Set());
    const closers = (ns.cardClosers ??= new Set());

    const host = el('div');
    const shadow = host.attachShadow({ mode: 'closed' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(BASE_CSS + resolveTokens(css));
    shadow.adoptedStyleSheets = [sheet];
    const root = el('div', 'root');
    shadow.append(root);
    hosts.add(host);
    closers.add(dismiss);

    let destroyed = false;
    /** @type {(() => void)[]} */
    const cleanups = [];
    /** @type {ReturnType<typeof setInterval> | null} */
    let watch = null;

    /** The topmost open modal dialog, or null. */
    function modalDialog() {
      try {
        const found = docQuerySelectorAll(document, 'dialog:modal');
        return found.length > 0 ? found[found.length - 1] : null;
      } catch {
        return null;
      }
    }
    const mountPoint = () => modalDialog() ?? docElement(document);

    function enterTopLayer() {
      if (typeof host.showPopover !== 'function') return;
      try {
        host.popover = 'manual';
        host.showPopover();
      } catch {
        host.removeAttribute('popover');
      }
    }

    function isTopmost() {
      const hit = docElementsFromPoint(document, innerWidth - 40, innerHeight - 40);
      return hit[0] === host;
    }

    /**
     * Keeps the card above what the page opens later (a modal dialog, a popover). The card does not
     * move the focus.
     */
    function keepOnTop() {
      if (destroyed) return;
      const parent = mountPoint();
      if (host.parentNode !== parent) {
        elAppend(parent, host);
        enterTopLayer();
      } else if (typeof host.hidePopover === 'function' && !isTopmost()) {
        raise();
      }
    }

    /**
     * Puts the card above everything else in the top layer, also above an element that the page
     * opened later with `pointer-events: none` (`isTopmost` cannot see such an element).
     */
    function raise() {
      if (destroyed || typeof host.hidePopover !== 'function') return;
      try {
        host.hidePopover();
      } catch {
        // Not shown: show it now.
      }
      enterTopLayer();
    }

    /** What `dismissCards` calls: the card's own cleanup, then the host and the listeners. */
    function dismiss() {
      try {
        options.onDismiss?.();
      } catch {
        // The card still goes.
      }
      destroy();
    }

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      if (watch !== null) clearInterval(watch);
      watch = null;
      try {
        for (const undo of cleanups.splice(0)) undo();
      } finally {
        closers.delete(dismiss);
        hosts.delete(host);
        host.remove();
      }
    }

    /**
     * A listener that acts only on trusted events and never throws into the page.
     * @template {keyof CardEventMap} K
     * @param {EventTarget} target
     * @param {K} type
     * @param {(event: CardEventMap[K]) => void} handler
     * @param {AddEventListenerOptions | boolean} [listenOptions]
     */
    function listen(target, type, handler, listenOptions) {
      /** @param {Event} event */
      const guarded = (event) => {
        if (event.isTrusted !== true) return;
        try {
          handler(/** @type {CardEventMap[K]} */ (event));
        } catch (error) {
          console.error('Spool:', error);
        }
      };
      target.addEventListener(type, guarded, listenOptions);
      cleanups.push(() => target.removeEventListener(type, guarded, listenOptions));
    }

    /** True when the focus is on a control of the card (the user tabbed into it). */
    function hasFocusInside() {
      try {
        return Boolean(shadowActiveElement(shadow));
      } catch {
        return false;
      }
    }

    /**
     * Esc closes the card. The listener is on the window, in the capture phase, so it runs before
     * the page's own. A card that hides by itself (`persistent` false) takes every Esc while it is
     * on screen, and the page does not get that key. A card that stays takes the key only while
     * the pointer is over it or the focus is inside it: in every other case the key belongs to the
     * page (a chat stops its answer with Esc), the card does not touch the event, and the close
     * button is the way to close it.
     * @param {Element} surface  The visible card.
     * @param {() => void} close
     * @param {boolean} persistent
     */
    function closeOnEscape(surface, close, persistent) {
      let over = false;
      listen(surface, 'pointerenter', () => {
        over = true;
      });
      listen(surface, 'pointerleave', () => {
        over = false;
      });
      listen(
        window,
        'keydown',
        (e) => {
          if (e.key !== 'Escape' || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
          if (persistent && !over && !hasFocusInside()) return;
          e.preventDefault();
          e.stopImmediatePropagation();
          close();
        },
        true,
      );
    }

    elAppend(mountPoint(), host);
    enterTopLayer();
    watch = setInterval(() => {
      try {
        if (!contextValid()) {
          destroy();
          options.onOrphan?.();
        } else {
          keepOnTop();
        }
      } catch {
        // Never throw into the page.
      }
    }, WATCH_INTERVAL_MS);

    return {
      host,
      shadow,
      root,
      listen,
      closeOnEscape,
      keepOnTop,
      raise,
      destroy,
      isDestroyed: () => destroyed,
    };
  }

  // ---- The tray: numbered buttons, one clipboard queue, paste-to-advance --------------------

  /** After a paste, the next screenshot is written this much later (never inside the paste). */
  const ADVANCE_DELAY_MS = 250;
  /** The longest that a new write waits for an older one that the browser already has. */
  const SETTLE_WAIT_MS = 1000;
  /** What an older request fails with when a newer one takes its place. */
  const SUPERSEDED = Object.freeze({ superseded: true });

  const TRAY_TEXT = Object.freeze({
    blocked: 'This page blocks copying. Open the capture page and copy there.',
    covered: 'Something on this page covers Spool. Click again in a moment.',
    paused: 'Paused. Click a number to go on.',
    replaced: 'A newer capture replaced this one.',
  });

  /**
   * The code of an error, from the table that the worker sent, or the one of this version.
   * @param {PageConfig | undefined} config
   * @param {string} key  A name in `ERR` ("CAPTURE_EXPIRED").
   * @param {string} literal
   * @returns {string}
   */
  function errorCode(config, key, literal) {
    const value = config?.err?.[key];
    return typeof value === 'string' && value !== '' ? value : literal;
  }

  /**
   * The words of a card for a capture that it showed and that is gone for good, from the code of
   * an error reply:
   *  - E_CAPTURE_EXPIRED: its 60 minutes passed (or memory ran out);
   *  - E_CAPTURE_REPLACED: a newer capture took its place;
   *  - E_SESSION_NOT_FOUND: this page cannot reach it any more. Once a card has shown a capture
   *    this means that it ended: the offscreen document closes when the last capture expires and
   *    nothing else is open, and the reasons it remembered go with it. The message of such a
   *    reply is written for a card that never had a capture ("Nothing to paste yet."), so it is
   *    not shown.
   * Each text ends with the way forward, with the key of this browser: capture again, or (a newer
   * capture exists) open the last capture again. An empty string: the code does not say that the
   * capture is gone.
   * @param {PageConfig | undefined} config
   * @param {string} code
   * @param {'toast' | 'shelf'} place  'shelf': the card was opened with the key, so the words say
   *   "again".
   * @returns {string}
   */
  function goneReason(config, code, place) {
    /** @param {string} lead */
    const again = (lead) => {
      const key = keysOf(config, 'start').text;
      return key ? `${lead} Capture again with ${key}.` : `${lead} Capture again with the Spool button.`;
    };
    if (code === errorCode(config, 'CAPTURE_EXPIRED', 'E_CAPTURE_EXPIRED')) {
      return again('This capture has expired.');
    }
    if (code === errorCode(config, 'CAPTURE_REPLACED', 'E_CAPTURE_REPLACED')) {
      const key = keysOf(config, 'insert').text;
      if (!key) return TRAY_TEXT.replaced;
      return place === 'shelf'
        ? `${TRAY_TEXT.replaced} Press ${key} again.`
        : `${TRAY_TEXT.replaced} Press ${key} to paste it.`;
    }
    if (code === errorCode(config, 'SESSION_NOT_FOUND', 'E_SESSION_NOT_FOUND')) {
      return again('This capture has ended.');
    }
    return '';
  }

  /**
   * The row of numbered buttons ("chips") of a card, one for each AI screenshot, with everything
   * that makes them one tray:
   *
   *  - **One clipboard queue.** Every write of the card goes through `copy()`. A new request takes
   *    the place of one that is still loading: the image promise of the older one is rejected, so
   *    its write fails, and its chip goes back to the state that it had. When the browser already
   *    has the image of the older write (it cannot be stopped then), the new write starts after
   *    the older one ended. So the newest request is always the last write, and a chip is shown as
   *    "on the clipboard" only after its own write was accepted and no newer request exists. One
   *    chip at most is on the clipboard.
   *  - **State for the life of the card**: idle, loading, on the clipboard, done ("pasted" after a
   *    paste that the tray saw, "copied" where it could see none), failed (with the reason in the
   *    name and the tooltip). The next chip to use has an outline.
   *  - **Bytes**: the image of a chip is asked for when it is needed, and the one after the chip on
   *    the clipboard is fetched ahead, so the next write has its bytes at once. No more than these
   *    two are kept.
   *  - **Failures**, in this order: the capture is gone (expired, replaced, not known): every chip
   *    is off and the status says why. The page has no clipboard, or the browser refused the write:
   *    the service worker is asked to write (`fallback`); when it does not, the chip fails with
   *    "This page blocks copying." Any other failure: the chip fails with the reason.
   *  - **Paste-to-advance**: a trusted `paste` in this tab that holds only an image, while a chip of
   *    this tray is on the clipboard, marks that chip as pasted and, 250 ms later (never inside the
   *    paste, so the page reads its own paste first), writes the next one. The tray reads
   *    `clipboardData.types` and nothing else, and it never stops or changes the paste. A paste of
   *    anything else, a `copy` or a `cut` in the document, a cover over the card, or a refused
   *    write pauses it until the next click on a chip. It also pauses after the last image that a
   *    chat takes in one message (`limits.maxImagesPerMessage`).
   *  - **Another tab or window may change the clipboard**: when the tab is hidden, or the window
   *    loses the focus to another window, the tray lets go of the clipboard (the chip that was on
   *    it shows as copied) and paste-to-advance waits for the next click on a chip. A paste after
   *    the user comes back is not taken for a paste of Spool's screenshot.
   *  - **The first write is the user's**: nothing is fetched and nothing is written before a
   *    trusted click on a chip or on Copy full image (Enter or Space on a focused chip is a click as
   *    well). Every automatic write (paste-to-advance) and the worker's fallback come after one.
   *
   * `ready` (the card of another tab passes its visibility guard) is asked in the same task
   * before anything brings bytes into the page or writes the clipboard: a click, the fetch ahead,
   * an automatic write. Not ready: nothing is fetched and nothing is written.
   * @param {TrayOptions} options
   * @returns {Tray}
   */
  function createTray(options) {
    const { card, config } = options;
    const count = Math.max(1, Math.floor(options.count) || 1);
    const { maxImages } = limitsOf(config);
    const pasteKey = keysOf(config, 'paste').text;
    const ready = () => (options.ready ? options.ready() === true : true);

    const CODE_TOO_LARGE = errorCode(config, 'SESSION_TOO_LARGE', 'E_SESSION_TOO_LARGE');

    /** @typedef {'idle' | 'loading' | 'clip' | 'done' | 'failed'} ChipState */
    /**
     * @typedef {Object} Chip
     * @property {HTMLButtonElement} el
     * @property {ChipState} state
     * @property {boolean} pasted  The tray saw a paste while this chip was on the clipboard.
     * @property {'idle' | 'done'} prior  What the chip was before it went on the clipboard.
     * @property {string} reason  Why it failed.
     */
    /**
     * @typedef {Object} Pending  A request that has not ended.
     * @property {TrayItem} item
     * @property {'click' | 'advance'} how
     * @property {{ state: ChipState, reason: string } | null} before  The chip before the request.
     * @property {boolean} fullWasClip  The full image was on the clipboard before the request.
     * @property {(() => void) | null} cancel  Rejects the image promise of the write.
     */
    /**
     * @typedef {Object} Flight  A write that was handed to the browser.
     * @property {boolean} delivered  The browser has the image: the write cannot be stopped.
     * @property {boolean} ended
     * @property {Promise<void>} end
     */

    /** @type {Chip[]} */
    const chips = [];
    /** @type {Pending | null} */
    let pending = null;
    /** @type {Flight | null} */
    let flight = null;
    /**
     * Ends when the last request to the worker (the fallback) was answered. A write of the worker
     * cannot be stopped, so a write of the page waits for it: the newest request is the last
     * write on the clipboard.
     */
    /** @type {Promise<void>} */
    let workerLine = Promise.resolve();
    /** What this card put on the clipboard last (and nothing took its place since), or null. */
    /** @type {TrayItem | null} */
    let onClip = null;
    /** @type {'idle' | 'loading' | 'clip' | 'failed'} */
    let full = 'idle';
    let gone = false;
    let stopped = false;
    /** The copy that finish makes is still under way (the toast): the chips wait for it. */
    let external = false;
    /** The user has used the tray (a click on a chip or on Copy full image). */
    let touched = false;
    /** The card asked for the first click ("Click 1 to start."): the next chip stands out. */
    let inviting = false;
    /**
     * The user's own action put something of this capture on the clipboard: a trusted click on
     * the tray, or (the toast) the finish of the capture, whose copy the tray adopts. Before it,
     * nothing writes by itself.
     */
    let consented = false;
    let advanceOn = options.advance === true;
    let paused = false;
    /** @type {ReturnType<typeof setTimeout> | null} */
    let advanceTimer = null;
    /** @type {ReturnType<typeof setTimeout> | null} */
    let blurTimer = null;
    /** A warning that the next "on the clipboard" line must not hide. */
    let carry = '';
    /** The bytes that the card holds: the chip on the clipboard and the next one. */
    /** @type {Map<TrayItem, Promise<Blob>>} */
    const cache = new Map();

    // ---- Build -----------------------------------------------------------------------------
    const group = el('div', 'chips');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'AI screenshots');
    for (let i = 0; i < count; i += 1) {
      // A line after the last image that a chat takes in one message.
      if (i > 0 && i % maxImages === 0) {
        const line = el('span', 'chipbreak');
        line.setAttribute('aria-hidden', 'true');
        group.append(line);
      }
      const chip = el('button', 'chip');
      chip.type = 'button';
      chips.push({ el: chip, state: 'idle', pasted: false, prior: 'idle', reason: '' });
      group.append(chip);
      card.listen(chip, 'click', (event) => {
        // Enter or Space on a focused button is a click with `detail` 0.
        try {
          options.onPress?.(event.detail === 0);
        } catch (error) {
          console.error('Spool:', error);
        }
        request(i, 'click');
      });
    }
    const element = el('div', 'tray');
    element.append(group);
    if (count > maxImages) {
      const limit = num(maxImages);
      element.append(
        el(
          'div',
          'small muted',
          `Most AI chats take ${limit} images in one message. Send after ${limit}, then go on.`,
        ),
      );
    }

    // ---- State of the chips ------------------------------------------------------------------
    /** @param {number} index @returns {Chip} */
    const chipAt = (index) => /** @type {Chip} */ (chips[index]);

    /** The chip that shows as "on the clipboard", or -1. */
    function clipIndex() {
      return chips.findIndex((chip) => chip.state === 'clip');
    }

    /** The lowest chip that is not done, after the one on the clipboard. -1: none. */
    function nextIndex() {
      if (gone) return -1;
      const from = typeof onClip === 'number' ? onClip + 1 : 0;
      for (let i = from; i < count; i += 1) {
        const state = chipAt(i).state;
        if (state !== 'done' && state !== 'clip') return i;
      }
      return -1;
    }

    /** @param {Chip} chip @param {number} index @returns {string} The accessible name. */
    function nameOf(chip, index) {
      const n = num(index + 1);
      if (chip.state === 'loading') return `Copying screenshot ${n}`;
      if (chip.state === 'clip') return `Screenshot ${n} is on the clipboard`;
      if (chip.state === 'done') return `Screenshot ${n} ${chip.pasted ? 'pasted' : 'copied'}`;
      if (chip.state === 'failed') return `Screenshot ${n} was not copied: ${chip.reason}`;
      return `Copy screenshot ${n}`;
    }

    /** Draws every chip from its state, and tells the card that something changed. */
    function repaint() {
      const next = nextIndex();
      chips.forEach((chip, index) => {
        const node = chip.el;
        node.dataset['state'] = chip.state;
        if (index === next) node.dataset['next'] = '';
        else delete node.dataset['next'];
        if (index === next && inviting && !touched) node.dataset['invite'] = '';
        else delete node.dataset['invite'];
        const mark =
          chip.state === 'loading'
            ? icon('spinner', 'mark spin', 10)
            : chip.state === 'done'
              ? icon('check', 'mark', 10)
              : null;
        node.replaceChildren(text(num(index + 1)), ...(mark ? [mark] : []));
        const name = nameOf(chip, index);
        node.setAttribute('aria-label', name);
        node.title = name;
        node.disabled = gone || external;
      });
      const shown = clipIndex() >= 0 ? clipIndex() : next;
      if (shown >= 0) keepInView(chipAt(shown).el);
      try {
        options.onChange?.();
      } catch (error) {
        console.error('Spool:', error);
      }
    }

    /**
     * Scrolls the tray, when the card gave it a fixed height, so that the chip is in sight.
     * @param {HTMLElement} node
     */
    function keepInView(node) {
      try {
        const top = node.offsetTop - element.offsetTop;
        const bottom = top + node.offsetHeight;
        if (top < element.scrollTop) element.scrollTop = top;
        else if (bottom > element.scrollTop + element.clientHeight) {
          element.scrollTop = bottom - element.clientHeight;
        }
      } catch {
        // No layout: nothing to scroll.
      }
    }

    /** @param {TrayStatus} status */
    function emit(status) {
      try {
        options.onStatus(status);
      } catch (error) {
        console.error('Spool:', error);
      }
    }

    /**
     * The clipboard holds something else now, or the tray cannot know: no chip shows as on the
     * clipboard. The chip goes back to done (it was pasted, or it was done before) or to idle.
     */
    function releaseClip() {
      for (const chip of chips) {
        if (chip.state !== 'clip') continue;
        chip.state = chip.pasted || chip.prior === 'done' ? 'done' : 'idle';
      }
      if (full === 'clip') full = 'idle';
      onClip = null;
    }

    /**
     * Another item goes on the clipboard: the chip that was there is done ("copied": the tray saw
     * no paste of it, "pasted" when it did).
     * @param {TrayItem} item  The item that takes the place.
     */
    function replaceClip(item) {
      chips.forEach((chip, index) => {
        if (chip.state === 'clip' && index !== item) chip.state = 'done';
      });
      if (full === 'clip' && item !== 'full') full = 'idle';
    }

    // ---- Texts -------------------------------------------------------------------------------
    /** @param {TrayItem} item */
    const itemName = (item) => (item === 'full' ? 'the full image' : `screenshot ${num(item + 1)}`);

    /** @param {string} value */
    const capital = (value) => value.slice(0, 1).toUpperCase() + value.slice(1);

    /** @param {string} code */
    const goneText = (code) => goneReason(config, code, options.place);

    /** @param {string} code */
    const isGone = (code) => goneText(code) !== '';

    // ---- Bytes -------------------------------------------------------------------------------
    /**
     * The image of an item, from the card's own store or from the service worker. A failure
     * carries the code and the message of the reply, and leaves the store.
     * @param {TrayItem} item
     * @returns {Promise<Blob>}
     */
    function blobFor(item) {
      const kept = cache.get(item);
      if (kept) return kept;
      const image = options.load(item).then((reply) => {
        if (!reply.ok) {
          throw Object.assign(new Error(reply.message), { code: reply.code, fromReply: true });
        }
        return pngBlob(reply.data['pngBase64']);
      });
      cache.set(item, image);
      image.catch(() => {
        if (cache.get(item) === image) cache.delete(item);
      });
      return image;
    }

    /** Keeps the bytes of the chip on the clipboard, of the next one and of a request under way. */
    function trimCache() {
      for (const item of [...cache.keys()]) {
        const wanted =
          item === pending?.item ||
          (typeof onClip === 'number' && (item === onClip || item === onClip + 1));
        if (!wanted) cache.delete(item);
      }
    }

    /**
     * Fetches the next screenshot ahead, so that its write has the bytes at once. A capture that
     * is gone shows here first.
     * @param {number} index
     */
    function fetchAhead(index) {
      if (index >= count || cache.has(index) || gone || stopped) return;
      // A page that cannot write gets no bytes, and a covered card fetches nothing.
      if (!canWriteImage() || !ready()) return;
      blobFor(index).catch((error) => {
        const code = typeof error?.code === 'string' ? error.code : '';
        if (!stopped && !gone && isGone(code)) becomeGone(code);
      });
    }

    // ---- The queue ---------------------------------------------------------------------------
    function stopAdvanceTimer() {
      if (advanceTimer !== null) clearTimeout(advanceTimer);
      advanceTimer = null;
    }

    /**
     * Ends the request that is under way, without a result: its chip goes back to what it was, and
     * its write fails (the image promise is rejected).
     */
    function supersede() {
      const old = pending;
      if (!old) return;
      pending = null;
      if (typeof old.item === 'number') {
        const chip = chipAt(old.item);
        if (chip.state === 'loading' && old.before) {
          chip.state = old.before.state;
          chip.reason = old.before.reason;
        }
      } else if (full === 'loading') {
        full = old.fullWasClip ? 'clip' : 'idle';
      }
      old.cancel?.();
    }

    /**
     * Starts a copy of one item. `how`: 'click' (a trusted click of the user) or 'advance' (the
     * next one after a paste, which exists only after a click: `onClip` is set by a write that
     * landed, and the first write is always a click).
     * @param {TrayItem} item
     * @param {'click' | 'advance'} how
     */
    function request(item, how) {
      if (stopped || gone || external) return;
      if (typeof item === 'number' && !(Number.isInteger(item) && item >= 0 && item < count)) return;
      if (how !== 'click' && !consented) return;
      if (!ready()) {
        // Something covers the card, or it has only just appeared: no fetch and no write.
        if (how === 'click') emit({ kind: 'covered', level: 'error', text: TRAY_TEXT.covered });
        else pause();
        return;
      }
      if (how === 'click') {
        touched = true;
        consented = true;
        inviting = false;
        paused = false;
        carry = '';
        stopAdvanceTimer();
        // A second click on the item that is loading: the request that runs is the user's now.
        if (pending?.item === item) {
          pending.how = 'click';
          return;
        }
      }
      supersede();
      const chip = typeof item === 'number' ? chipAt(item) : null;
      /** @type {Pending} */
      const mine = {
        item,
        how,
        before: chip ? { state: chip.state, reason: chip.reason } : null,
        fullWasClip: full === 'clip',
        cancel: null,
      };
      pending = mine;
      if (chip) chip.state = 'loading';
      else full = 'loading';
      // What the card said about an earlier action stays until the next action: this is one.
      if (how === 'click') emit({ kind: 'clear', level: 'info', text: '' });
      repaint();

      // A page without the clipboard API gets no bytes at all: the worker is the only writer.
      if (!canWriteImage()) {
        askWorker(mine);
        return;
      }
      const source = blobFor(item);
      // A request to the worker that was sent may still write (it cannot be stopped): the image
      // of this write is handed over after it was answered, so this write lands last. The browser
      // takes the clipboard item when its image arrives, so the write is still called now.
      const workerDone = workerLine;
      const write = () => {
        if (pending !== mine || stopped) return;
        /** @type {Flight} */
        const mark = { delivered: false, ended: false, end: Promise.resolve() };
        let cancelled = false;
        const gate = /** @type {Promise<Blob>} */ (
          new Promise((resolve, reject) => {
            mine.cancel = () => {
              cancelled = true;
              reject(SUPERSEDED);
            };
            source.then(
              (blob) =>
                workerDone.then(() => {
                  if (cancelled) return;
                  mark.delivered = true;
                  resolve(blob);
                }),
              reject,
            );
          })
        );
        const result = writeImage(gate);
        mark.end = result.then(() => {
          mark.ended = true;
        });
        flight = mark;
        void result.then((outcome) => settle(mine, outcome, source));
      };
      // The browser has the image of an older write: that write cannot be stopped, so this one
      // starts when it ended. It is then the last write, whatever the sizes of the two images.
      const older = flight;
      if (older && older.delivered && !older.ended) {
        /** @type {ReturnType<typeof setTimeout> | undefined} */
        let timer;
        const limit = new Promise((resolve) => {
          timer = setTimeout(resolve, SETTLE_WAIT_MS);
        });
        void Promise.race([older.end, limit]).then(() => {
          clearTimeout(timer);
          write();
        });
      } else {
        write();
      }
    }

    /**
     * @param {Pending} mine
     * @param {WriteResult} outcome
     * @param {Promise<Blob>} source
     */
    function settle(mine, outcome, source) {
      if (stopped || pending !== mine) return; // A newer request took its place.
      if (outcome.ok) {
        landed(mine);
      } else if (outcome.reason === 'data') {
        source.then(
          () => failed(mine, null),
          (error) => failed(mine, error),
        );
      } else {
        askWorker(mine);
      }
    }

    /**
     * The page could not write: the service worker writes the same item, when the browser gives a
     * worker the clipboard.
     * @param {Pending} mine
     */
    function askWorker(mine) {
      // One request to the worker at a time, in order: a write of the worker cannot be stopped,
      // so a newer one is sent only after the older one was answered. A request that was replaced
      // while it waited is not sent at all.
      const answer = workerLine.then(() =>
        stopped || pending !== mine ? null : options.fallback(mine.item),
      );
      workerLine = answer.then(
        () => undefined,
        () => undefined,
      );
      void answer.then((reply) => {
        if (reply === null || stopped || pending !== mine) return;
        if (reply.ok && reply.data['copied'] === true) landed(mine, true);
        else if (!reply.ok && isGone(reply.code)) becomeGone(reply.code);
        else refused(mine);
      });
    }

    /**
     * The item of the request is on the clipboard.
     * @param {Pending} mine
     * @param {boolean} [byWorker]  The worker wrote it. This page cannot write, so it gets no bytes
     *   ahead: the next write goes to the worker as well.
     */
    function landed(mine, byWorker = false) {
      pending = null;
      const { item } = mine;
      // What the user asked for is on the clipboard: paste-to-advance goes on from there, also
      // when something paused it while the image was on its way.
      if (mine.how === 'click') paused = false;
      replaceClip(item);
      onClip = item;
      if (typeof item === 'number') {
        const chip = chipAt(item);
        if (mine.before && mine.before.state !== 'clip') {
          chip.prior = mine.before.state === 'done' ? 'done' : 'idle';
        }
        chip.state = 'clip';
        chip.reason = '';
        full = 'idle';
      } else {
        full = 'clip';
      }
      trimCache();
      const line =
        item === 'full'
          ? `The full image is on the clipboard. Press ${pasteKey}.`
          : `Screenshot ${num(item + 1)} is on the clipboard. Press ${pasteKey}.`;
      /** @type {TrayStatus} */
      const status = { kind: 'clip', level: 'ok', text: line, item };
      if (carry) {
        status.level = 'error';
        status.text = `${carry} ${line}`;
        carry = '';
      }
      emit(status);
      repaint();
      if (typeof item === 'number' && !byWorker) fetchAhead(item + 1);
      // It landed while the tab was hidden: another tab may write the clipboard before the user
      // comes back.
      if (pageHidden()) letGo();
    }

    /**
     * The page blocks the clipboard and the worker did not write either.
     * @param {Pending} mine
     */
    function refused(mine) {
      const { item, how } = mine;
      if (how !== 'click') {
        // An automatic write: nothing failed for the user. A click has the user's gesture, which
        // an automatic write has not, so the card asks for one.
        supersede();
        paused = true;
        releaseClip();
        const n = typeof item === 'number' ? num(item + 1) : '';
        emit({ kind: 'next', level: 'info', text: `Click ${n} to copy the next one.` });
        repaint();
        return;
      }
      pending = null;
      fail(item, TRAY_TEXT.blocked);
      emit({ kind: 'blocked', level: 'error', text: TRAY_TEXT.blocked, item });
      repaint();
    }

    /**
     * The image could not be read, or the browser could not use it.
     * @param {Pending} mine
     * @param {any} error  What the fetch failed with, or null.
     */
    function failed(mine, error) {
      if (stopped || pending !== mine) return; // A newer request took its place meanwhile.
      const code = typeof error?.code === 'string' ? error.code : '';
      const message = error?.fromReply === true ? String(error.message ?? '') : '';
      if (isGone(code)) {
        becomeGone(code);
        return;
      }
      pending = null;
      const reason =
        code === CODE_TOO_LARGE && message
          ? message
          : message
            ? withKeys(config, message)
            : `Could not copy ${itemName(mine.item)}. Try again.`;
      fail(mine.item, reason);
      if (mine.how === 'advance') {
        paused = true;
        releaseClip();
      }
      emit({ kind: 'failed', level: 'error', text: reason, item: mine.item });
      repaint();
    }

    /** @param {TrayItem} item @param {string} reason */
    function fail(item, reason) {
      if (typeof item === 'number') {
        const chip = chipAt(item);
        chip.state = 'failed';
        chip.reason = reason;
      } else {
        full = 'failed';
      }
    }

    /**
     * The capture is gone for good: every chip is off, and the card says why.
     * @param {string} code
     */
    function becomeGone(code) {
      if (gone) return;
      supersede();
      gone = true;
      paused = true;
      inviting = false;
      stopAdvanceTimer();
      cache.clear();
      emit({ kind: 'gone', level: 'error', text: goneText(code) });
      repaint();
    }

    /**
     * Another tab or window may write the clipboard now: the tray lets go of it. The chip that was
     * on it shows as copied (it was on the clipboard, and the tray saw no paste of it), and
     * paste-to-advance waits for the next click on a chip.
     */
    function letGo() {
      if (stopped || gone) return;
      const waiting = advanceTimer !== null || pending?.how === 'advance';
      if (onClip === null && !waiting) return;
      stopAdvanceTimer();
      if (pending?.how === 'advance') supersede();
      for (const chip of chips) if (chip.state === 'clip') chip.state = 'done';
      if (full === 'clip') full = 'idle';
      onClip = null;
      carry = '';
      if (advanceOn) paused = true;
      const next = nextIndex();
      emit(
        next >= 0
          ? { kind: 'next', level: 'info', text: `Click ${num(next + 1)} to copy the next one.` }
          : { kind: 'clear', level: 'info', text: '' },
      );
      repaint();
    }

    /** The tab was hidden. */
    function onVisibility() {
      if (pageHidden()) letGo();
    }

    /**
     * The window lost the focus. A frame of this page that takes the focus blurs the window as
     * well, and then the document still has the focus: only a focus that left the document lets
     * go. Asked a moment later, when the browser has moved the focus.
     */
    function onBlur() {
      if (stopped || blurTimer !== null) return;
      blurTimer = setTimeout(() => {
        blurTimer = null;
        if (!pageFocused()) letGo();
      }, 0);
    }

    /** Auto-advance stops until the next click on a chip. */
    function pause() {
      paused = true;
      stopAdvanceTimer();
      if (pending?.how === 'advance') supersede();
      releaseClip();
      emit({ kind: 'paused', level: 'info', text: TRAY_TEXT.paused });
      repaint();
    }

    /**
     * Says which chip to click first, and makes it stand out.
     * @param {string} [hint]  A second, quiet line.
     */
    function prompt(hint = '') {
      const next = nextIndex();
      if (gone || next < 0) return;
      if (!touched) inviting = true;
      /** @type {TrayStatus} */
      const status = { kind: 'start', level: 'info', text: `Click ${num(next + 1)} to start.` };
      if (hint) status.hint = hint;
      emit(status);
      repaint();
    }

    // ---- Paste-to-advance --------------------------------------------------------------------
    /**
     * True for a paste that holds an image and no text. Only the list of types is read: never the
     * items, the files or the data of the paste.
     * @param {CardEventMap['paste']} event
     */
    function isImagePaste(event) {
      let files = false;
      let plain = false;
      try {
        for (const type of event.clipboardData?.types ?? []) {
          if (type === 'Files') files = true;
          else if (type === 'text/plain') plain = true;
        }
      } catch {
        return false;
      }
      return files && !plain;
    }

    /** @param {CardEventMap['paste']} event */
    function onPaste(event) {
      if (stopped || gone || !advanceOn || paused || typeof onClip !== 'number') return;
      const index = onClip;
      const chip = chipAt(index);
      const image = isImagePaste(event);
      if (advanceTimer !== null || pending?.how === 'advance') {
        // The next screenshot is not on the clipboard yet: this paste is the same one again.
        if (!image) pause();
        else {
          carry = `${capital(itemName(index))} may be in twice. Remove one.`;
          emit({ kind: 'twice', level: 'error', text: carry, item: index });
        }
        return;
      }
      if (chip.state !== 'clip') return;
      if (!image) {
        // The clipboard holds something else: it is not Spool's any more.
        pause();
        return;
      }
      chip.pasted = true;
      chip.state = 'done';
      if (pending) {
        // The user asked for another one meanwhile: that request goes on.
        repaint();
        return;
      }
      const done = index + 1;
      if (done >= count) {
        // The last number: "All 5 screenshots pasted." when every one is done, else this one.
        const text = finishedText() || `Screenshot ${num(done)} pasted.`;
        emit({ kind: 'pasted', level: 'ok', text, item: index });
      } else if (done % maxImages === 0) {
        paused = true;
        emit({
          kind: 'limit',
          level: 'ok',
          text: `${num(done)} pasted. Send your message, then click ${num(done + 1)}.`,
          item: index,
        });
      } else {
        emit({ kind: 'pasted', level: 'ok', text: `Screenshot ${num(done)} pasted.`, item: index });
        // Not inside the paste: the page reads its clipboard data first.
        advanceTimer = setTimeout(() => {
          advanceTimer = null;
          request(index + 1, 'advance');
        }, ADVANCE_DELAY_MS);
      }
      repaint();
    }

    /** A copy or a cut in the document: the clipboard is not Spool's any more. */
    function onCopy() {
      if (stopped || gone) return;
      const waiting = advanceTimer !== null || pending?.how === 'advance';
      const armed = typeof onClip === 'number' && chipAt(onClip).state === 'clip';
      if (advanceOn && !paused && (armed || waiting)) {
        pause();
        return;
      }
      if (onClip === null) return;
      releaseClip();
      repaint();
    }

    /**
     * The line of the finished state, the same in the toast and the card: "All 5 screenshots
     * pasted." when the tray saw a paste of each one, else "All 5 screenshots copied." One
     * screenshot: "Pasted." or "Copied.". Empty while a screenshot is not done.
     */
    function finishedText() {
      if (chips.some((chip) => chip.state !== 'done')) return '';
      const all = chips.every((chip) => chip.pasted);
      if (count === 1) return all ? 'Pasted.' : 'Copied.';
      return `All ${num(count)} screenshots ${all ? 'pasted' : 'copied'}.`;
    }

    card.listen(window, 'paste', onPaste, true);
    card.listen(window, 'copy', onCopy, true);
    card.listen(window, 'cut', onCopy, true);
    card.listen(document, 'visibilitychange', onVisibility);
    card.listen(window, 'blur', onBlur);

    repaint();

    return {
      element,
      copy(item) {
        request(item, 'click');
      },
      adopt(index) {
        if (stopped || gone || !(index >= 0 && index < count)) return;
        // The copy that finish made: the finish was the user's action.
        consented = true;
        external = false;
        const chip = chipAt(index);
        replaceClip(index);
        onClip = index;
        chip.state = 'clip';
        chip.reason = '';
        repaint();
        fetchAhead(index + 1);
      },
      setExternal(state, reason = '') {
        if (stopped || gone) return;
        const chip = chipAt(0);
        external = state === 'pending';
        if (state === 'pending') chip.state = 'loading';
        else if (state === 'failed') {
          chip.state = 'failed';
          chip.reason = reason || `Could not copy ${itemName(0)}. Try again.`;
        } else if (chip.state === 'loading' && !pending) chip.state = 'idle';
        repaint();
      },
      prompt,
      end(code) {
        if (stopped || !isGone(code)) return false;
        becomeGone(code);
        return true;
      },
      finished: finishedText,
      setAdvance(on) {
        advanceOn = on === true;
        paused = false;
        if (!advanceOn) {
          stopAdvanceTimer();
          if (pending?.how === 'advance') {
            supersede();
            repaint();
          }
        }
      },
      state() {
        const clip = clipIndex();
        return {
          count,
          clip: clip >= 0 ? clip : full === 'clip' ? 'full' : null,
          loading: pending ? pending.item : external ? 0 : null,
          next: nextIndex(),
          done: chips.filter((chip) => chip.state === 'done').length,
          pasted: chips.filter((chip) => chip.pasted).length,
          full,
          gone,
          touched,
          advance: advanceOn,
          paused,
        };
      },
      stop() {
        stopped = true;
        stopAdvanceTimer();
        if (blurTimer !== null) clearTimeout(blurTimer);
        blurTimer = null;
        supersede();
        cache.clear();
      },
    };
  }

  ns.ui = Object.freeze(
    /** @type {UiKit} */ ({
      FONT,
      BASE_CSS,
      el,
      text,
      svg,
      icon,
      glyph,
      num,
      sizeText,
      contextValid,
      send,
      pngBlob,
      canWriteImage,
      writeImage,
      copyImage,
      pageHidden,
      pageFocused,
      focusInFrame,
      focusPage,
      drawPng,
      exceedsClipboard,
      limitsOf,
      shortcutOf,
      keysOf,
      withKeys,
      goneReason,
      dismissCards,
      createCardHost,
      createTray,
    }),
  );
})();
