// @ts-check
/**
 * The toast after a capture: a small dark card at the bottom right of the page that was captured.
 *
 * Classic script for the page's isolated world. Contract: docs/contracts.md section 5 and 7.1.
 * Every injection replaces `__spool.toast` (no "already loaded" guard). Needs ui-kit.js.
 *
 * Short capture (one AI screenshot): thumbnail, "Copied", the size, [Save] and [Open], and the
 * paste hint. It hides after 6 s; hover, focus, a request that runs and a hidden tab hold the
 * countdown. Esc closes it.
 *
 * Long capture (more AI screenshots): the tray. It NEVER hides by itself: the user pastes one
 * screenshot, comes back and clicks the next number, so the card must still be there. It closes
 * with the close button, with Esc while the pointer is over it or the focus is inside it (in every
 * other case the page gets Esc), or when a new capture starts.
 *   - "Screenshot 1 of N is on your clipboard", "N AI screenshots · 1,152 × 60,000 px".
 *   - A tinted block with the route: "Paste it, then click 2 for the next one. In another tab:
 *     press [Alt]+[Shift]+[V], click 1, then paste once per screenshot."
 *   - One numbered button for each AI screenshot (`ui.createTray`): the state of each stays for
 *     the life of the card, one clipboard queue, the reason of a failure in the note, and
 *     paste-to-advance when the user pastes in this tab.
 *   - [Save] [Open] [Desktop app], the link "Copy full image", and "Show in folder" for a save in
 *     Downloads.
 *
 * Saving: nothing is saved unless the setting `autoSave` is on. [Save] sends `page/save`; the
 * service worker saves, or opens the capture page when the chosen folder needs a click there. The
 * toast never says "Saved" for a save that wrote no file.
 *
 * Rules: the toast never takes the focus. The thumbnail is drawn on a <canvas> from the bytes (no
 * <img>, no blob URL: the CSP of the page cannot block it). Every listener acts only on trusted
 * events. The text of the capture (folder, errors) is set with `textContent` only. The toast has
 * no guard against a cover and does not check its own size (a page can shrink it with a CSS
 * `zoom`, see watchVisibility in shelf.js): it only offers the capture that this same page just
 * made, and the page already shows that content. Its stylesheet shares the hardening of the card
 * (BASE_CSS: no custom property at run time, `direction` and `zoom` reset on the host).
 *
 * A capture that a button finds gone (expired, replaced, not known any more) reads as ended, with
 * the key that leads on, and turns off what needs it: the numbers, Copy full image, Save, Open and
 * Desktop app. "The full image is too large for most chats" shows only after a press on Copy full
 * image: copying the AI screenshots is the main way.
 */
(() => {
  'use strict';

  /** @typedef {import('../../types/page-globals.js').ToastHandle} ToastHandle */
  /** @typedef {import('../../types/page-globals.js').ToastModule} ToastModule */
  /** @typedef {import('../../types/page-globals.js').CopyState} CopyState */
  /** @typedef {import('../../types/page-cards.js').Tray} Tray */
  /** @typedef {import('../../types/page-cards.js').TrayStatus} TrayStatus */
  /** @typedef {import('../shared/types.js').FinishSummary} FinishSummary */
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
  if (!loadedUi) throw new Error('Spool: ui-kit.js must load before toast.js.');
  const ui = loadedUi;

  /** A short toast hides after this long (counted while nothing holds it). */
  const AUTO_HIDE_MS = 6000;
  /** Length of the closing animation (same as `--out` timing in ui-kit.js). */
  const CLOSE_MS = 167;
  const THUMB_WIDTH = 56;
  const THUMB_MAX_HEIGHT = 82;
  const STACK_THUMB_WIDTH = 30;
  const STACK_THUMB_MAX_HEIGHT = 60;
  const MAX_TEXT_LENGTH = 200;
  /**
   * The warning of the worker that the full image is too large for most chats. Copying the AI
   * screenshots is the main way, so the line shows only when the user asks for the full image.
   */
  const FULL_TOO_LARGE = /^The full image is too large/;
  /** The warning about the number of images in one message: the tray of a long toast says it. */
  const MANY_IMAGES = /^This capture has [\d,]+ screenshots\. Most AI chats take/;

  // A long toast with many numbers stays inside the window: the numbers scroll after five rows,
  // and the card scrolls when the window is lower than the card.
  const CSS = `
.card { max-height: calc(100% - 32px); overflow-x: hidden; overflow-y: auto; }
.tray { max-height: 192px; overflow-x: hidden; overflow-y: auto; padding: 4px; margin: -4px; }
.main { display: flex; align-items: flex-start; gap: 12px; }
.thumb {
  position: relative; flex: none; border-radius: 6px; background: #FFFFFF; overflow: hidden;
  box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.08);
}
.thumb canvas { display: block; width: 100%; height: 100%; }
.stack { position: relative; flex: none; width: 44px; height: 64px; }
.stack .layer { position: absolute; border-radius: 4px; width: 30px; height: 60px; }
.stack .back { left: 10px; top: 0; background: var(--raised-line); }
.stack .mid { left: 5px; top: 2px; background: var(--key); }
.stack .thumb { left: 0; top: 4px; border-radius: 4px; }
.body { flex: 1; min-width: 0; display: flex; flex-direction: column; align-self: stretch; }
.head { display: flex; align-items: flex-start; gap: 6px; }
.head .title { flex: 1; min-width: 0; padding-top: 2px; overflow-wrap: anywhere; }
.head .icon-btn { margin: -6px -6px 0 0; width: 28px; height: 28px; flex: none; }
.actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.actions .link { height: 28px; }
.grow { flex: 1; }
.paste { display: flex; align-items: center; gap: 4px; color: var(--muted); }
.hint {
  display: flex; align-items: flex-start; gap: 10px; margin: 0; padding: 10px 12px;
  border: 1px solid rgba(255, 178, 36, 0.6); border-radius: 10px;
  background: rgba(255, 178, 36, 0.12); color: var(--text); line-height: 24px;
}
.hint svg { flex: none; margin-top: 4px; color: var(--accent-text); }
.hint .say { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.keys { display: inline-flex; align-items: center; gap: 3px; vertical-align: middle; }
.keys .plus { color: var(--muted); }
.problem {
  display: flex; align-items: flex-start; gap: 8px; margin: 0; padding: 10px 12px;
  border-radius: 8px; background: var(--raised); color: var(--accent-text);
  overflow-wrap: anywhere;
}
.problem svg { flex: none; margin-top: 2px; }
.bar {
  position: absolute; left: 0; right: 0; bottom: 0; height: 2px; background: var(--line);
  display: none;
}
.root[data-timing] .bar { display: block; }
.bar span {
  display: block; height: 2px; background: var(--key); transform-origin: 0 50%;
  animation: drain 6s linear forwards; animation-play-state: running;
}
.root[data-paused] .bar span { animation-play-state: paused; }
@keyframes drain { from { transform: scaleX(1); } to { transform: scaleX(0); } }
@media (prefers-reduced-motion: reduce) {
  .bar { display: none !important; }
}
@media (forced-colors: active) {
  .hint, .problem { border: 1px solid CanvasText; background: Canvas; color: CanvasText; }
}
`;

  /**
   * The toast that is on screen, if any.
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
   * The text for the place of a save: "Downloads › Spool", "Screenshots". The offscreen document
   * writes "Downloads/Spool" for a save in Downloads. The capture page and Settings show the same
   * place with the same separator. This is a copy of `formatSaveLabel` in src/lib/labels.js (a
   * page script cannot import a module); test/unit/toast-labels.test.js checks that both agree.
   * @param {string} label
   * @returns {string}
   */
  function placeLabel(label) {
    return label
      .split('/')
      .map((part) => part.trim())
      .filter((part) => part !== '')
      .join(' › ');
  }

  /**
   * One keycap for each key, with a "+" between them (not on a Mac: "⌃⇧V" are three keycaps).
   * The keys come from `ui.keysOf`: written for the system of the user.
   * @param {{ parts: string[], text: string }} label
   * @returns {HTMLElement}
   */
  function keycaps({ parts, text }) {
    const keys = ui.el('span', 'keys');
    const plus = text.includes('+');
    parts.forEach((part, i) => {
      if (i > 0 && plus) keys.append(ui.el('span', 'plus', '+'));
      keys.append(ui.el('kbd', '', part));
    });
    return keys;
  }

  /**
   * What a `SaveInfo` says, read field by field (a reply is data, not a trusted object).
   * @param {unknown} raw
   */
  function readSave(raw) {
    const s = /** @type {Record<string, unknown>} */ (
      typeof raw === 'object' && raw !== null ? raw : {}
    );
    const files = safeCount(s['files']);
    const error = safeText(s['error'], 120);
    const located = s['location'] === 'folder' || s['location'] === 'downloads';
    return {
      /** Every file was written. Never true for a save of no file. */
      saved: located && files > 0 && error === '',
      /** Some files were written and others were not. */
      partial: located && files > 0 && error !== '',
      inDownloads: s['location'] === 'downloads' && files > 0,
      place: placeLabel(safeText(s['label'], 80)) || 'Downloads',
      folder: placeLabel(safeText(s['folderLabel'], 80)) || 'Your folder',
      needsPermission: s['needsPermission'] === true,
      folderMissing: s['folderMissing'] === true,
      error,
      files,
      failed: safeCount(s['failed']),
    };
  }

  /** @typedef {ReturnType<typeof readSave>} Save */

  /**
   * "2 of 6 files didn't save." A reply can come without the count: then it is "Some files".
   * @param {Save} save
   * @returns {string}
   */
  function missingText(save) {
    return save.failed > 0
      ? `${ui.num(save.failed)} of ${ui.num(save.files + save.failed)} files didn't save.`
      : "Some files didn't save.";
  }

  /**
   * Why a save that should have happened wrote nothing, or not everything. Empty: no problem.
   * @param {Save} save
   * @returns {string}
   */
  function problemText(save) {
    if (save.saved) return '';
    if (save.needsPermission) return `Not saved: ${save.folder} needs your permission.`;
    if (save.folderMissing) return `Not saved: ${save.folder} is missing.`;
    if (save.partial) return `${missingText(save)} ${save.error}`;
    if (save.error) return `Not saved: ${save.error}`;
    return '';
  }

  /**
   * @param {{ config: PageConfig, summary: FinishSummary, copy: CopyState }} opts
   * @returns {ToastHandle | null}
   */
  function show({ config, summary, copy }) {
    current?.close(true);
    const sessionId = safeText(summary?.sessionId, 64);
    if (!sessionId) return null;

    const tiles = Math.max(1, safeCount(summary.tileCount));
    const long = tiles > 1;
    const settings = /** @type {Partial<PageConfig['settings']>} */ (config.settings ?? {});
    const autoSave = settings.autoSave === true;
    const insertKeys = ui.keysOf(config, 'insert');
    const pasteKeys = ui.keysOf(config, 'paste');
    const widthPx = safeCount(summary.widthPx);
    const heightPx = safeCount(summary.heightPx);
    const size = ui.sizeText(widthPx, heightPx);
    const warnings = Array.isArray(summary.warnings)
      ? summary.warnings.map((line) => safeText(line, 140)).filter((line) => line !== '')
      : [];
    /** The standing warning: the first that is not about the full image or the tray's limit. */
    const warning =
      warnings.find((line) => !FULL_TOO_LARGE.test(line) && !(long && MANY_IMAGES.test(line))) ?? '';
    /** Shown after a press on "Copy full image" only. */
    const fullWarning = warnings.find((line) => FULL_TOO_LARGE.test(line)) ?? '';
    /** The user asked for the full image. */
    let fullAsked = false;
    /** The words for a capture that is gone (a short toast; a long one has them from the tray). */
    let ended = '';
    // The full image can be copied when there is one and the browser can decode it in this tab.
    const canCopyFull =
      safeCount(summary.fullBytes) > 0 &&
      !ui.exceedsClipboard(widthPx, heightPx, ui.limitsOf(config).maxClipboardBytes);

    let state = copy;
    let detail = '';
    /** What the capture says about its save, and after a press on Save what the reply says. */
    let save = readSave(summary.save);
    /** The warning of a save that finish made and that did not work. A press on Save ends it. */
    let problem = problemText(save);
    /** What a press on Save led to, when it did not save: a line for the note. */
    let saveNote = '';
    /** That line is a failure (not the news that a tab opened). */
    let saveFailed = false;
    let saving = false;
    /** The user saved from this toast: the button says "Saved" and is off. */
    let savedHere = false;
    /** Why a button did not work (the message of the service worker), or ''. */
    let actionMessage = '';
    /** The last line of the tray (a failure, a pause), for the note. */
    /** @type {TrayStatus | null} */
    let trayStatus = null;
    let closed = false;
    /** The card is built: the tray may ask for a new drawing. */
    let built = false;
    const token = {};
    const card = ui.createCardHost(CSS, {
      onOrphan: () => close(true),
      onDismiss: () => close(true),
    });
    const { root } = card;

    // ---- Build -------------------------------------------------------------------------------
    const surface = ui.el('div', 'card');
    surface.setAttribute('role', 'status');
    surface.setAttribute('aria-live', 'polite');
    surface.setAttribute('aria-label', 'Spool: capture result');

    // Thumbnail: the top of the image, drawn on a canvas.
    const ratio =
      safeCount(summary.thumbnailWidthPx) > 0 && safeCount(summary.thumbnailHeightPx) > 0
        ? safeCount(summary.thumbnailHeightPx) / safeCount(summary.thumbnailWidthPx)
        : 1.5;
    const thumbWidth = long ? STACK_THUMB_WIDTH : THUMB_WIDTH;
    const thumbMax = long ? STACK_THUMB_MAX_HEIGHT : THUMB_MAX_HEIGHT;
    const thumbHeight = Math.round(Math.min(thumbMax, Math.max(28, thumbWidth * ratio)));
    const thumb = ui.el('div', 'thumb');
    thumb.setAttribute('aria-hidden', 'true');
    thumb.style.width = `${thumbWidth}px`;
    thumb.style.height = `${thumbHeight}px`;
    const canvas = ui.el('canvas');
    const dpr = Math.max(1, Math.min(3, Number(globalThis.devicePixelRatio) || 1));
    canvas.width = Math.round(thumbWidth * dpr);
    canvas.height = Math.round(thumbHeight * dpr);
    thumb.append(canvas);
    let lead = thumb;
    if (long) {
      const stack = ui.el('div', 'stack');
      stack.setAttribute('aria-hidden', 'true');
      stack.append(ui.el('span', 'layer back'), ui.el('span', 'layer mid'), thumb);
      lead = stack;
    }
    void ui.drawPng(canvas, safeText(summary.thumbnailPngBase64, 400_000));

    // Title, caption and note.
    const iconSlot = ui.el('span', 'icon-slot');
    iconSlot.style.display = 'inline-flex';
    const titleText = ui.text('');
    const title = ui.el('div', 'title');
    title.append(iconSlot, titleText);
    const caption = ui.el('div', 'caption');
    const note = ui.el('div', 'caption');
    note.style.display = 'none';
    const close_ = ui.el('button', 'icon-btn');
    close_.type = 'button';
    close_.setAttribute('aria-label', 'Close (Esc)');
    close_.title = 'Close (Esc)';
    close_.append(ui.icon('close'));
    const head = ui.el('div', 'head');
    head.append(title, close_);
    const body = ui.el('div', 'body');
    body.append(head, caption, note);
    const main = ui.el('div', 'main');
    main.append(lead, body);
    surface.append(main);

    // Long toast: the route into a chat, in a tinted block.
    /** @type {HTMLElement | null} */
    let say = null;
    if (long) {
      say = ui.el('span', 'say');
      const hint = ui.el('p', 'hint');
      hint.append(ui.icon('insert'), say);
      surface.append(hint);
    }

    // A save that finish made and that did not work: say so, with Save as the main button.
    const problemLine = ui.text('');
    const problemBlock = ui.el('p', 'problem');
    problemBlock.setAttribute('role', 'note');
    problemBlock.append(ui.icon('warn'), problemLine);
    surface.append(problemBlock);

    // Long toast: the numbered buttons.
    /** @type {Tray | null} */
    let tray = null;
    if (long) {
      tray = ui.createTray({
        card,
        config,
        count: tiles,
        place: 'toast',
        load: (item) =>
          item === 'full'
            ? ui.send(config, 'PAGE_GET_CLIPBOARD', { sessionId })
            : ui.send(config, 'PAGE_GET_TILE', { sessionId, index: item }),
        fallback: (item) => ui.send(config, 'PAGE_CLIPBOARD_FALLBACK', { sessionId, item }),
        advance: settings.pasteAdvance !== false,
        onStatus: (status) => {
          // A new line of the tray takes the place of what an earlier action left. What is on
          // the clipboard is in the title, so that line shows only when it carries a warning.
          // The finished line is the title.
          const quiet =
            status.kind === 'clear' ||
            (status.kind === 'clip' && status.level !== 'error') ||
            (status.kind === 'pasted' && status.text !== '' && status.text === tray?.finished());
          trayStatus = quiet ? null : status;
          actionMessage = '';
          if (built) render();
        },
        onChange: () => {
          if (built) render();
        },
      });
      surface.append(tray.element);
    }

    // Actions.
    const saveButton = ui.el('button', 'btn');
    saveButton.type = 'button';
    const saveLabel = ui.text('Save');
    saveButton.append(saveLabel);
    saveButton.title = 'Save the full image and the AI screenshots as files';
    const openButton = ui.el('button', 'btn');
    openButton.type = 'button';
    openButton.append(ui.icon('open'), ui.text('Open'));
    openButton.title = 'See it, copy or save it again';
    const revealButton = ui.el('button', long ? 'link' : 'btn');
    revealButton.type = 'button';
    revealButton.append(ui.icon('folder'), ui.text('Show in folder'));
    const pasteHint = ui.el('span', 'paste small');
    pasteHint.append(ui.text('Paste'), ...pasteKeys.parts.map((part) => ui.el('kbd', '', part)));
    /** @type {HTMLButtonElement | null} */
    let windowButton = null;
    /** @type {HTMLButtonElement | null} */
    let fullButton = null;
    const fullLabel = ui.text('Copy full image');
    const actions = ui.el('div', 'actions');
    actions.append(saveButton, openButton);
    if (long) {
      windowButton = ui.el('button', 'btn', 'Desktop app');
      windowButton.type = 'button';
      windowButton.title = 'A small window with the numbers, for apps outside the browser';
      actions.append(windowButton, ui.el('span', 'grow'));
      if (canCopyFull) {
        fullButton = ui.el('button', 'link');
        fullButton.type = 'button';
        fullButton.append(fullLabel);
        actions.append(fullButton);
      }
      actions.append(revealButton);
    } else {
      actions.append(revealButton, ui.el('span', 'grow'), pasteHint);
    }
    surface.append(actions);

    const bar = ui.el('div', 'bar');
    bar.setAttribute('aria-hidden', 'true');
    // The length of the countdown is set on this element itself, not through a custom property:
    // a page can register a custom property for the whole document and so change its value.
    const drain = ui.el('span');
    bar.append(drain);
    surface.append(bar);
    root.append(surface);

    // ---- Countdown (a short toast only) ------------------------------------------------------
    /** Why the countdown waits: hover, focus, a request that runs, a tab that is not shown. */
    const holds = new Set();
    let started = false;
    let paused = false;
    let remaining = AUTO_HIDE_MS;
    let startedAt = 0;
    /** @type {ReturnType<typeof setTimeout> | null} */
    let hideTimer = null;

    function now() {
      return typeof performance?.now === 'function' ? performance.now() : Date.now();
    }

    function stopTimer() {
      if (hideTimer !== null) clearTimeout(hideTimer);
      hideTimer = null;
    }

    function armTimer() {
      stopTimer();
      startedAt = now();
      hideTimer = setTimeout(() => close(false), Math.max(0, remaining));
    }

    /** The countdown runs when nothing holds the toast. A long toast has none. */
    function syncTimer() {
      if (closed || !started || long) return;
      const hold = holds.size > 0;
      if (hold && !paused) {
        paused = true;
        stopTimer();
        remaining -= now() - startedAt;
        root.dataset.paused = '';
      } else if (!hold && paused) {
        paused = false;
        delete root.dataset.paused;
        armTimer();
      }
    }

    function startCountdown() {
      if (started || closed) return;
      started = true;
      if (long) return; // It stays until the user closes it.
      drain.style.animationDuration = `${remaining}ms`;
      root.dataset.timing = '';
      if (holds.size > 0) {
        paused = true;
        root.dataset.paused = '';
      } else {
        armTimer();
      }
    }

    /** @param {string} reason @param {boolean} on */
    function hold(reason, on) {
      if (on) holds.add(reason);
      else holds.delete(reason);
      syncTimer();
    }

    /** @param {boolean} [immediately] No closing animation. */
    function close(immediately = false) {
      if (closed) return;
      closed = true;
      stopTimer();
      tray?.stop();
      if (current?.token === token) current = null;
      const finish = () => card.destroy();
      if (immediately) {
        finish();
        return;
      }
      root.dataset.closing = '';
      setTimeout(finish, CLOSE_MS);
    }

    // ---- Texts -------------------------------------------------------------------------------
    /** The title of a short toast. */
    function shortTitle() {
      if (ended) return 'This capture is gone';
      if (state === 'pending') return 'Copying…';
      if (state === 'copied') return 'Copied';
      if (state === 'failed') return 'Not copied';
      return 'Ready';
    }

    /**
     * The title of a long toast: what is on the clipboard now. Until the user uses the tray it
     * follows the copy that finish made.
     * @param {Tray} t
     */
    function longTitle(t) {
      const s = t.state();
      const count = ui.num(tiles);
      if (s.gone) return 'This capture is gone';
      if (s.loading === 'full') return 'Copying the full image…';
      if (typeof s.loading === 'number') return `Copying screenshot ${ui.num(s.loading + 1)}…`;
      if (typeof s.clip === 'number') {
        return `Screenshot ${ui.num(s.clip + 1)} of ${count} is on your clipboard`;
      }
      if (s.clip === 'full') return 'The full image is on your clipboard';
      if (s.done === tiles) return t.finished();
      if (state === 'failed' && !s.touched) return 'Not copied';
      return `${count} screenshots ready`;
    }

    /** The words of the tinted block: the route into a chat. @param {Tray} t */
    function renderHint(t) {
      if (!say) return;
      const s = t.state();
      const here =
        typeof s.clip === 'number'
          ? s.clip + 1 < tiles
            ? `Paste it, then click ${ui.num(s.clip + 2)} for the next one.`
            : 'Paste it.'
          : s.next >= 0
            ? `Click ${ui.num(s.next + 1)}, paste it, then click the next number.`
            : 'Click a number to copy that screenshot again.';
      if (insertKeys.parts.length > 0) {
        say.replaceChildren(
          ui.text(`${here} In another tab: press `),
          keycaps(insertKeys),
          ui.text(', click 1, then paste once per screenshot.'),
        );
      } else {
        say.replaceChildren(
          ui.text(
            `${here} In another tab: set a shortcut for Spool in your browser, press it, click 1, ` +
              'then paste the rest.',
          ),
        );
      }
    }

    function render() {
      if (closed) return;
      const s = tray?.state() ?? null;
      const gone = s ? s.gone : ended !== '';
      const failedNow = s ? s.gone || (state === 'failed' && !s.touched) : state === 'failed' || gone;
      const busy = s ? s.loading !== null : state === 'pending';
      if (tray) renderHint(tray);
      titleText.data = tray ? longTitle(tray) : shortTitle();
      title.dataset.level = failedNow ? 'error' : 'info';
      iconSlot.replaceChildren(
        busy
          ? ui.icon('spinner', 'spin')
          : failedNow
            ? ui.icon('warn')
            : ui.icon('check'),
      );

      // The caption: what the capture is, and where it was saved (only when it was).
      const what = long ? `${ui.num(tiles)} AI screenshots · ${size}` : size;
      const where = save.saved
        ? ` · Saved to ${save.place}`
        : autoSave && !problem && !save.partial
          ? ' · Not saved'
          : '';
      caption.textContent = `${what}${where}`;
      caption.dataset.level = 'info';

      problemBlock.style.display = problem ? 'flex' : 'none';
      problemLine.data = problem;

      // The note. What the person must act on comes first.
      /** @type {string[]} */
      const lines = [];
      if (trayStatus) lines.push(trayStatus.text);
      else if (ended) lines.push(ended);
      else if (state === 'failed' && !s?.touched) {
        lines.push(detail || (long ? 'Click 1 to try again.' : 'Use Open to copy it.'));
      }
      if (saveNote) lines.push(saveNote);
      if (actionMessage) lines.push(actionMessage);
      if (warning) lines.push(warning);
      if (fullAsked && fullWarning && !gone) lines.push(fullWarning);
      const extra = lines.join(' ');
      note.style.display = extra ? 'block' : 'none';
      note.textContent = extra;
      const trouble =
        failedNow || saveFailed || actionMessage !== '' || trayStatus?.level === 'error';
      const news =
        trayStatus !== null && saveNote === '' && warning === '' && !(fullAsked && fullWarning);
      note.dataset.level = trouble ? 'error' : news ? 'info' : 'warn';

      // Buttons.
      const showSave = !save.saved || savedHere;
      saveButton.style.display = showSave ? 'inline-flex' : 'none';
      saveLabel.data = saving ? 'Saving…' : savedHere ? 'Saved' : 'Save';
      saveButton.disabled = savedHere || gone;
      const blocked = trayStatus?.kind === 'blocked';
      saveButton.className = problem && !blocked ? 'btn primary' : 'btn';
      // The page blocks the clipboard: the capture page is the way, so Open stands out.
      openButton.className = blocked ? 'btn primary' : 'btn';
      openButton.disabled = gone;
      revealButton.style.display = save.inDownloads ? 'inline-flex' : 'none';
      pasteHint.style.display = state === 'copied' && !gone ? 'flex' : 'none';
      if (fullButton && s) {
        fullButton.disabled = s.gone;
        fullLabel.data =
          s.full === 'loading' ? 'Copying…' : s.full === 'clip' ? 'Full image copied' : 'Copy full image';
      }
      if (windowButton) windowButton.disabled = gone;
    }

    // ---- Actions -----------------------------------------------------------------------------
    /** True while a request of a button waits for its answer. */
    let acting = false;

    /**
     * A button got an error reply. When its code says that the capture is gone (expired,
     * replaced, ended), the toast says so with the way forward and turns off what needs the
     * capture: the numbers, Copy full image, Save, Open and Desktop app. "Show in folder" stays:
     * the saved files are still there.
     * @param {string} code
     * @returns {boolean}  The capture is gone.
     */
    function endWith(code) {
      if (tray) return tray.end(code);
      const words = ui.goneReason(config, code, 'toast');
      if (!words) return false;
      ended = words;
      return true;
    }

    /**
     * Sends the request of a button and waits for the answer. The note says why when it did not
     * work (the capture is gone, the tab did not open). The countdown waits while it runs.
     * @param {string} key
     * @param {boolean} closeAfter  The toast closes when it worked (a short toast).
     */
    function act(key, closeAfter) {
      if (acting) return;
      acting = true;
      hold('action', true);
      void ui.send(config, key, { sessionId }).then((reply) => {
        acting = false;
        hold('action', false);
        if (closed) return;
        if (reply.ok) {
          actionMessage = '';
          if (closeAfter) close(false);
          else render();
          return;
        }
        if (endWith(reply.code)) actionMessage = '';
        else actionMessage = safeText(reply.message, 140);
        render();
      });
    }

    /**
     * Save: the service worker writes every file of this capture, or opens the capture page when
     * the chosen folder needs a click there. A second press while it runs does nothing.
     */
    function saveNow() {
      if (saving || savedHere) return;
      saving = true;
      problem = '';
      saveNote = '';
      saveFailed = false;
      hold('save', true);
      render();
      void ui.send(config, 'PAGE_SAVE', { sessionId }).then((reply) => {
        saving = false;
        if (closed) return;
        if (!reply.ok) {
          if (endWith(reply.code)) {
            saveNote = '';
          } else {
            saveNote = safeText(reply.message, 140) || 'Not saved. Try again.';
            saveFailed = true;
          }
        } else {
          const result = readSave(reply.data['save']);
          if (result.saved) {
            save = result;
            savedHere = true;
          } else if (reply.data['opened'] === true) {
            saveNote = result.folderMissing
              ? `${result.folder} is missing. Choose a folder in the tab that opened.`
              : `Chrome needs one click to save to ${result.folder}. Finish it in the tab that opened.`;
          } else {
            saveNote = problemText(result) || 'Not saved. Try again.';
            saveFailed = true;
          }
        }
        // The answer is new: a short toast gives the time to read it.
        remaining = AUTO_HIDE_MS;
        if (started && !long) drain.style.animationDuration = `${remaining}ms`;
        render();
        hold('save', false);
      });
    }

    /**
     * Reveals the saved file in the file manager. The toast stays: a failure shows in the note.
     */
    function reveal() {
      void ui.send(config, 'PAGE_SHOW_IN_FOLDER', { sessionId }).then((reply) => {
        if (closed || reply.ok) return;
        actionMessage = safeText(reply.message, 140);
        render();
      });
    }

    card.listen(close_, 'click', () => close(false));
    card.listen(saveButton, 'click', saveNow);
    card.listen(openButton, 'click', () => act('PAGE_OPEN_RESULT', !long));
    card.listen(revealButton, 'click', reveal);
    if (windowButton) card.listen(windowButton, 'click', () => act('PAGE_OPEN_WINDOW', false));
    if (fullButton) {
      card.listen(fullButton, 'click', () => {
        fullAsked = true;
        tray?.copy('full');
        render();
      });
    }

    // Hover, focus and a tab that is not shown hold the countdown. A press does not take the
    // focus from the page.
    card.listen(surface, 'pointerenter', () => hold('hover', true));
    card.listen(surface, 'pointerleave', () => hold('hover', false));
    card.listen(surface, 'focusin', () => hold('focus', true));
    card.listen(surface, 'focusout', () => hold('focus', false));
    card.listen(surface, 'mousedown', (e) => e.preventDefault());
    card.listen(document, 'visibilitychange', () => hold('hidden', ui.pageHidden()));
    if (ui.pageHidden()) holds.add('hidden');

    // Esc closes the toast. A long toast stays on the page for a long time, so it takes the key
    // only while the pointer is over it or the focus is inside it.
    card.closeOnEscape(surface, () => close(false), long);

    /**
     * The state of the copy that finish made, for the tray: chip 1 follows it.
     */
    function syncTray() {
      if (!tray) return;
      if (state === 'copied') tray.adopt(0);
      else if (state === 'pending') tray.setExternal('pending');
      else if (state === 'failed') tray.setExternal('failed', detail);
      else tray.setExternal('idle');
    }

    // ---- Handle ------------------------------------------------------------------------------
    /** @type {ToastHandle} */
    const handle = {
      setCopy(next, why = '') {
        if (closed) return;
        const text = safeText(why, 160);
        if (next === state && text === detail) return;
        state = next;
        detail = text;
        syncTray();
        render();
        if (state !== 'pending') startCountdown();
      },
      close() {
        close(false);
      },
    };

    built = true;
    syncTray();
    render();
    current = {
      token,
      close(immediately) {
        close(immediately === true);
      },
    };
    // Show: the card starts hidden; reading its size lets the transition start from there.
    void surface.offsetWidth;
    root.dataset.open = '';
    if (state !== 'pending') startCountdown();
    return handle;
  }

  function dismiss() {
    current?.close(false);
  }

  ns.toast = Object.freeze(/** @type {ToastModule} */ ({ show, dismiss }));
})();
