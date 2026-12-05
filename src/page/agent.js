// @ts-check
/**
 * Page agent. Runs one capture session inside the page (classic script, isolated world).
 * Contract: docs/contracts.md section 5, "agent.js".
 *
 * The user selects an area. The agent finds the element that scrolls under it, scrolls it step
 * by step, asks the service worker to capture every frame, and shows the progress in the overlay.
 * By default Auto starts as soon as the first frame is stored: it scrolls down to the end, then
 * goes back to the top of what it covered and scrolls up to the top of the content.
 *
 * Every frame is placed by what moved, not by the scroll position: anchors (elements of the
 * content, page-lib.js) are measured before and after each step, so scroll anchoring, content that
 * loads above and a list that renders late do not give duplicate or missing bands. A frame whose
 * content moved while it was captured is dropped and taken again.
 *
 * The page is ALWAYS restored when the session closes: inline styles, then the scroll position,
 * then the overlay (done, cancel, error, invalid extension context, pagehide). Closing is
 * idempotent.
 *
 * Finish (docs/contracts.md section 7.1): in the same task as the key press or click, with no
 * await before it, the agent starts the clipboard write of AI screenshot 1 (a promise:
 * page/finish, then page/get-tile with index 0). When the service worker has finished the capture,
 * the page is restored and the toast (toast.js) shows the result. A rejected write or a missing
 * clipboard API goes to the service worker (page/clipboard-fallback with item 0). With the setting
 * `copyOnDone` off nothing is written. In mode 'shelf', start() opens the shelf (shelf.js).
 *
 * Nothing in this file may throw into the page: every listener and every promise is guarded. The
 * page cannot drive the agent: it acts only on trusted `pagehide` events, and it reads the page's
 * DOM and its own namespace in ways that page markup cannot shadow (see page-lib.js).
 */
(() => {
  'use strict';

  /** @typedef {import('../shared/types.js').Rect} Rect */
  /** @typedef {import('../shared/types.js').Settings} Settings */
  /** @typedef {import('../shared/types.js').PageConfig} PageConfig */
  /** @typedef {import('../shared/types.js').FrameMeta} FrameMeta */
  /** @typedef {import('../shared/types.js').Direction} Direction */
  /** @typedef {import('../../types/page-globals.js').ScrollTarget} ScrollTarget */
  /** @typedef {import('../../types/page-globals.js').ScrollRange} ScrollRange */
  /** @typedef {import('../../types/page-globals.js').Anchor} Anchor */
  /** @typedef {import('../../types/page-globals.js').PageLib} PageLib */
  /** @typedef {import('../../types/page-globals.js').StyleJar} StyleJar */
  /** @typedef {import('../../types/page-globals.js').OverlayScanner} OverlayScanner */
  /** @typedef {import('../../types/page-globals.js').OverlayHandle} OverlayHandle */
  /** @typedef {import('../../types/page-globals.js').OverlayCommand} OverlayCommand */

  /**
   * @typedef {'idle' | 'selecting' | 'ready' | 'stepping' | 'auto' | 'finishing' | 'closed'} State
   */
  /** @typedef {'info' | 'warn' | 'error'} Level */
  /** @typedef {'ok' | 'end' | 'limit' | 'paused' | 'error' | 'closed'} Outcome */
  /** @typedef {{ ok: true, data: Record<string, any> }} ReplyOk */
  /** @typedef {{ ok: false, code: string, message: string }} ReplyFail */
  /** @typedef {ReplyOk | ReplyFail} Reply */
  /**
   * The window and the visible box of the scroll target, as they were at selection (or when the
   * area last followed a box that moved). A frame is taken only while they are the same.
   * @typedef {{ width: number, height: number, box: Rect }} Layout
   */
  /**
   * The capture area. `scanner` finds what is painted over it; it is created at the first capture
   * (its full scan runs once per session). `rect` and `layout` change only when the panel moved
   * before the second frame (the area follows it).
   * @typedef {{ target: ScrollTarget, rect: Rect, originalScrollTop: number,
   *   scanner: OverlayScanner | null, layout: Layout }} Area
   */
  /**
   * Anchors of a frame: elements in the band that stays on screen after a step down (the bottom
   * of the area) and after a step up (the top of the area), with their top when the frame was taken.
   * @typedef {{ down: Anchor[], up: Anchor[] }} FrameAnchors
   */
  /**
   * A stored frame that the next frames are measured from: its contentY, the scroll position and
   * the anchors when it was taken, and whether it was at the top of the scroll range.
   * @typedef {{ contentY: number, scrollTop: number, anchors: FrameAnchors | null,
   *   atTop: boolean }} FrameRef
   */
  /**
   * What the agent read right before it asked for a frame.
   * @typedef {{ meta: FrameMeta, anchors: FrameAnchors | null, scrollTop: number,
   *   shift: number | null, layout: Layout | null, atTop: boolean }} Taken
   */
  /**
   * The outcome of page/finish: the summary of the capture, or the message to show.
   * @typedef {{ ok: true, summary: unknown } | { ok: false, message: string }} FinishOutcome
   */
  /**
   * A gate that holds page/finish back while a step runs (Done came in during it).
   * @typedef {{ promise: Promise<boolean>, open(go: boolean): void }} Gate
   */
  /**
   * Finish under way: the answer of page/finish, whether the capture copies to the clipboard
   * (`copy`: the setting `copyOnDone`; when false there is no write and no fetch of the image),
   * the clipboard write of AI screenshot 1 (resolves true when the browser accepted it; never
   * rejects), and the reason when the image could not be fetched (the message of the service
   * worker, for the toast).
   * @typedef {{ finish: Promise<FinishOutcome>, copy: boolean, copied: Promise<boolean>,
   *   reason: () => string }} FinishRun
   */
  /**
   * The part of an IntakeResult that the agent uses.
   * @typedef {{ index: number, sliceCount: number, totalHeightPx: number, tileCount: number,
   *   seamStatus: string }} Intake
   */

  /**
   * @typedef {Object} Session
   * @property {PageConfig} config      Copied at start(). A later injection replaces the global.
   * @property {Settings} settings
   * @property {PageLib} lib
   * @property {OverlayHandle} overlay
   * @property {StyleJar} jar
   * @property {State} state
   * @property {Area | null} area       Set when the service worker accepted the session.
   * @property {boolean} sessionOpened  The service worker holds a session for us.
   * @property {number} seq             Frames stored so far (0: nothing to finish yet).
   * @property {Direction | null} retry The frame whose capture failed last (or has not been
   *   tried yet: 'initial' at the start), by its direction. The page has scrolled to it already.
   *   The next step captures it first, at the current position, and scrolls on only when it
   *   is stored. Null when every frame so far was stored.
   * @property {number | null} lastScrollTop  Scroll position of the last frame that was taken or
   *   tried (null before the first one). The fallback of `resync()` when no anchor is left.
   * @property {FrameRef | null} ref    The last stored frame: the next frame is placed from it.
   * @property {FrameRef | null} topRef The stored frame that is highest in the content: Auto goes
   *   back to it for its way up.
   * @property {FrameRef | null} bottomRef The stored frame that is lowest in the content: Auto goes
   *   back to it for its way down.
   * @property {boolean} bottomDone  A step down reached the end of the content. Auto then goes only
   *   up. Cleared when a later frame adds content below every stored frame, and when the area
   *   follows a panel that moved.
   * @property {{ offset: number | null, direction: Direction }} tried  Where the last frame that
   *   was taken or tried lies from `ref`: the anchor shift then (0 for `ref` itself; null when it
   *   could not be measured) and the anchors it was measured with. A step starts there.
   * @property {number | null} storedIndex  Slice index of the last frame that added a slice.
   * @property {'down' | 'up'} autoPhase    The way Auto goes now.
   * @property {number} finishingSince  Epoch ms when Finish started (for the elapsed hint and the
   *   time limit).
   * @property {(() => void) | null} limitFinish  Ends the wait for page/finish with the time-out
   *   message. Set by beginFinish(); the watchdog calls it when it takes too long.
   * @property {number} minContentY     Smallest contentY of a stored frame.
   * @property {number} maxContentY     Largest contentY of a stored frame.
   * @property {boolean} lastStored     The last frame added a slice (it was not a duplicate).
   * @property {{ slices: number, heightPx: number, tiles: number }} totals
   * @property {boolean} limitReached   Covered height reached settings.maxHeightCss.
   * @property {boolean} endHit         The last downward scroll did not move: the end of the panel,
   *   also when the scroll range says otherwise. Cleared by the next scroll that moves.
   * @property {'done' | 'cancel' | null} pendingEnd  Honoured after the current step.
   * @property {FinishRun | null} finishRun  Done pressed during a step: the clipboard write was
   *   started in that gesture and waits behind `gate`. Used by finishSession().
   * @property {Gate | null} gate
   * @property {boolean} autoStop       The user toggled Auto off while it runs.
   * @property {Level} level            Last status line.
   * @property {string} message
   * @property {(event: Event) => void} pageHide  The pagehide listener of this session.
   * @property {ReturnType<typeof setInterval> | null} watch  The watchdog timer (see watchdog()).
   */

  const SUPPORTED_PROTOCOL = 1;
  /** How often a session checks that the extension is still there, and that its overlay is on top. */
  const WATCH_INTERVAL_MS = 1000;
  /** Finish is still working after this long: the status line says so. */
  const FINISHING_HINT_MS = 2000;
  /**
   * Finish waits this long for page/finish. Then the session is ready again, with a message, and
   * Cancel works: a save that hangs cannot hold the person in "Finishing…". A long capture builds
   * and saves in well under a minute; the browser's own wait for one download is 2 minutes.
   */
  const FINISH_TIMEOUT_MS = 180_000;
  /** Smallest scroll step, CSS px. */
  const MIN_STEP_CSS = 8;
  /** A scroll that moves the content less than this did not move: the end of the content. */
  const END_EPSILON_CSS = 0.5;
  /** At most this far from the end of the scroll range counts as the end (or the top). */
  const AT_END_SLACK_CSS = 1;
  /** The content moved while a frame was captured when it moved more than this, CSS px. */
  const MOVE_TOLERANCE_CSS = 1;
  /** A frame whose content moved is taken again at most this often. */
  const MAX_RETAKES = 2;
  const MAX_TITLE_LENGTH = 200;
  const MAX_ERROR_LENGTH = 200;
  /** Auto stops after this many frames in a row that added nothing. */
  const MAX_STALE_FRAMES = 3;
  /** Same tolerance as isFrameMeta() in src/shared/protocol.js; also for a window or a box. */
  const VIEWPORT_TOLERANCE_CSS = 1;
  const REQUIRED_MSG = Object.freeze([
    'PAGE_SESSION_OPEN',
    'PAGE_CAPTURE_FRAME',
    'PAGE_FINISH',
    'PAGE_CANCEL',
  ]);
  /** Local error code for failures that have no protocol code. */
  const CODE_UNREACHABLE = 'E_UNREACHABLE';

  const TEXT = Object.freeze({
    outside: 'Select an area inside the page.',
    endUp: 'Reached the top.',
    autoDown: 'Auto: going down…',
    autoUp: 'Auto: going up…',
    unmatched: 'Spool could not verify the last seam.',
    keepsMoving: 'The page keeps moving. Spool could not verify this step.',
    tabHidden: 'Go back to this tab to continue.',
    stopping: 'Stopping after this step.',
    finishingLongSave: 'Still saving. A long capture takes a few seconds.',
    finishingLong: 'Still working. A long capture takes a few seconds.',
    finishTimeout: 'This is taking too long. Try again, or Cancel.',
    nothingYet: 'Nothing was captured yet. Scroll once, or Cancel.',
    noNewContent: 'No new content found.',
    resized:
      'The window or the panel changed size. Finish now to keep what you have, or cancel and start again.',
    generic: 'Something went wrong. Try again.',
    unreachable: 'Could not reach the extension. Try again.',
  });

  /**
   * The session that is not closed, if any.
   * @type {Session | null}
   */
  let current = null;

  // -------------------------------------------------------------------------------------------
  // Page-proof access to the DOM and to the namespace (see page-lib.js)
  // -------------------------------------------------------------------------------------------
  // `<img name="title">` replaces `document.title`, an element with `id="__spool"` replaces the
  // namespace. The accessors come from the prototypes when the script loads; without a prototype
  // (a unit test with a fake DOM) the plain property is used.

  /**
   * @param {object | undefined} proto
   * @param {string} name
   * @returns {(self: any) => any}
   */
  function getterFrom(proto, name) {
    const get = proto ? Object.getOwnPropertyDescriptor(proto, name)?.get : undefined;
    return get ? (self) => get.call(self) : (self) => self[name];
  }

  const DocumentProto = globalThis.Document?.prototype;
  const docTitle = getterFrom(DocumentProto, 'title');
  const docElement = getterFrom(DocumentProto, 'documentElement');

  /**
   * The shared namespace: an own, plain-object property of the global. Another kind of value, for
   * example an element that markup put there, is not trusted: a fresh namespace takes its place.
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

  // -------------------------------------------------------------------------------------------
  // Small helpers
  // -------------------------------------------------------------------------------------------

  function noop() {}

  /** Runs `fn` and ignores any error: the page must keep working. @param {() => void} fn */
  function attempt(fn) {
    try {
      fn();
    } catch {
      // ignored on purpose
    }
  }

  /** @param {Promise<unknown>} promise */
  function fireAndForget(promise) {
    promise.catch(noop);
  }

  /** @param {Session} s */
  function isClosed(s) {
    return s.state === 'closed';
  }

  /** @param {unknown} e @returns {string} */
  function messageOf(e) {
    if (typeof e === 'object' && e !== null && 'message' in e) return String(e.message);
    return String(e);
  }

  /** False when the extension was reloaded, updated or removed (this script is orphaned). */
  function contextValid() {
    try {
      return Boolean(globalThis.chrome?.runtime?.id);
    } catch {
      return false;
    }
  }

  /** @param {unknown} e */
  function isContextInvalidated(e) {
    return !contextValid() || /context invalidated/i.test(messageOf(e));
  }

  /** @returns {Rect} The viewport as a rect. */
  function viewportRect() {
    return { x: 0, y: 0, width: innerWidth, height: innerHeight };
  }

  /** @param {Rect} r @returns {Rect} */
  function copyRect(r) {
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  }

  /**
   * True when `r` lies inside the viewport (same tolerance as the check in the service worker).
   * @param {Rect} r
   */
  function fitsViewport(r) {
    const t = VIEWPORT_TOLERANCE_CSS;
    return (
      r.x >= -t &&
      r.y >= -t &&
      r.x + r.width <= innerWidth + t &&
      r.y + r.height <= innerHeight + t
    );
  }

  /** "100,000": a whole number with thousands separators. @param {number} n */
  function formatNumber(n) {
    return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  /** The warning at the length limit, with the limit of the settings. @param {Session} s */
  function limitText(s) {
    return `Reached the length limit (${formatNumber(s.settings.maxHeightCss)} px). Finish, or raise it in Settings.`;
  }

  /**
   * The setting `copyOnDone` is on unless it is false (an older config has no such key); the
   * setting `autoSave` is on only when it is true.
   * @param {Settings} settings
   */
  function finishMode(settings) {
    return { copy: settings.copyOnDone !== false, save: settings.autoSave === true };
  }

  /** The status line while Finish works. @param {Session} s */
  function finishingText(s) {
    const { copy, save } = finishMode(s.settings);
    if (copy && save) return 'Saving and copying…';
    if (copy) return 'Copying…';
    return save ? 'Saving…' : 'Finishing…';
  }

  /** @param {Session} s */
  function finishingLongText(s) {
    return finishMode(s.settings).save ? TEXT.finishingLongSave : TEXT.finishingLong;
  }

  // -------------------------------------------------------------------------------------------
  // Messages
  // -------------------------------------------------------------------------------------------

  /**
   * Sends one message. The envelope is the one makeMessage() builds in src/shared/protocol.js.
   * @param {PageConfig} config
   * @param {string} type
   * @param {Record<string, unknown>} fields
   * @returns {Promise<any>}
   */
  function sendRaw(config, type, fields) {
    return chrome.runtime.sendMessage({
      v: config.protocolVersion,
      target: config.target['SW'],
      type,
      ...fields,
    });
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
      const text = e && 'message' in e && typeof e.message === 'string' ? e.message : '';
      return { ok: false, code, message: text.slice(0, MAX_ERROR_LENGTH) || TEXT.generic };
    }
    return { ok: false, code: CODE_UNREACHABLE, message: TEXT.unreachable };
  }

  /**
   * Sends a message for session `s` and waits for the reply. Never throws. When the extension
   * context is invalid, it closes the session (the page is restored) and returns a failure.
   * @param {Session} s
   * @param {string} type
   * @param {Record<string, unknown>} fields
   * @returns {Promise<Reply>}
   */
  async function send(s, type, fields) {
    if (!contextValid()) {
      closeSession(s, false);
      return { ok: false, code: CODE_UNREACHABLE, message: TEXT.unreachable };
    }
    try {
      return parseReply(await sendRaw(s.config, type, fields));
    } catch (e) {
      if (isContextInvalidated(e)) closeSession(s, false);
      return { ok: false, code: CODE_UNREACHABLE, message: TEXT.unreachable };
    }
  }

  /**
   * Best effort: tells the service worker to drop the session. Never throws, never waits.
   * @param {Session} s
   */
  function notifyCancel(s) {
    if (!contextValid()) return;
    try {
      const sent = sendRaw(s.config, s.config.msg['PAGE_CANCEL'] ?? '', {
        sessionId: s.config.sessionId,
      });
      Promise.resolve(sent).catch(noop);
    } catch {
      // ignored on purpose
    }
  }

  /**
   * Reads the fields of an IntakeResult that the agent needs. Null when the reply is malformed.
   * @param {any} v
   * @returns {Intake | null}
   */
  function readIntake(v) {
    if (typeof v !== 'object' || v === null) return null;
    const { index, sliceCount, totalHeightPx, tileCount, seam } = v;
    const numbers = [index, sliceCount, totalHeightPx, tileCount];
    if (!numbers.every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
    if (typeof seam !== 'object' || seam === null || typeof seam.status !== 'string') return null;
    return { index, sliceCount, totalHeightPx, tileCount, seamStatus: seam.status };
  }

  // -------------------------------------------------------------------------------------------
  // Scroll range, layout and anchors (through page-lib; each with a fallback for an older lib)
  // -------------------------------------------------------------------------------------------

  /**
   * The range of the scroll position: 0 to the maximum, or negative to 0 for a column-reverse
   * scroller. Null when it cannot be read (a step then counts from 0, as before).
   * @param {Session} s
   * @param {ScrollTarget} target
   * @returns {ScrollRange | null}
   */
  function scrollRangeOf(s, target) {
    try {
      if (typeof s.lib.scrollRange === 'function') {
        const range = s.lib.scrollRange(target);
        if (Number.isFinite(range?.min) && Number.isFinite(range?.max)) return range;
      }
      const max = s.lib.maxScrollTop(target);
      return Number.isFinite(max) ? { min: 0, max } : null;
    } catch {
      return null;
    }
  }

  /** The top of the scroll range (0 when it cannot be read). @param {Session} s @param {ScrollTarget} target */
  function rangeMin(s, target) {
    return scrollRangeOf(s, target)?.min ?? 0;
  }

  /**
   * The window size and the visible box of the target now. Null when the target has no box on
   * screen any more.
   * @param {Session} s
   * @param {ScrollTarget} target
   * @returns {Layout | null}
   */
  function measureLayout(s, target) {
    const box = typeof s.lib.targetBox === 'function' ? s.lib.targetBox(target) : target.box;
    return box ? { width: innerWidth, height: innerHeight, box: copyRect(box) } : null;
  }

  /**
   * How the layout changed: 'resized' (the window, or the size of the box, by more than 1 CSS px,
   * or the box is gone), 'moved' (only the place of the box), or 'same'.
   * @param {Layout} was
   * @param {Layout | null} now
   * @returns {'same' | 'moved' | 'resized'}
   */
  function compareLayout(was, now) {
    if (!now) return 'resized';
    const t = VIEWPORT_TOLERANCE_CSS;
    const off = (/** @type {number} */ a, /** @type {number} */ b) => Math.abs(a - b) > t;
    if (
      off(now.width, was.width) ||
      off(now.height, was.height) ||
      off(now.box.width, was.box.width) ||
      off(now.box.height, was.box.height)
    ) {
      return 'resized';
    }
    return off(now.box.x, was.box.x) || off(now.box.y, was.box.y) ? 'moved' : 'same';
  }

  /** One scroll step, CSS px. @param {Session} s @param {Area} area */
  function stepDistance(s, area) {
    return Math.max(MIN_STEP_CSS, area.rect.height - s.settings.overlapCss);
  }

  /**
   * Anchors of the frame that is taken now: in the band at the bottom of the area (it stays on
   * screen after a step down) and in the band at the top (after a step up). Null without the lib
   * helper, or when it fails.
   * @param {Session} s
   * @param {Area} area
   * @returns {FrameAnchors | null}
   */
  function pickFrameAnchors(s, area) {
    const pick = s.lib.pickAnchors;
    if (typeof pick !== 'function') return null;
    try {
      const { rect, target } = area;
      const keep = Math.max(1, rect.height - stepDistance(s, area));
      const band = (/** @type {number} */ y) => ({ x: rect.x, y, width: rect.width, height: keep });
      return {
        down: Array.from(pick(target, band(rect.y + rect.height - keep), rect.height)),
        up: Array.from(pick(target, band(rect.y), rect.height)),
      };
    } catch {
      return null;
    }
  }

  /**
   * How far the content moved up since `ref` was taken, by its anchors, CSS px. After a step down
   * the anchors of the bottom band are tried first (they are still on screen), after a step up
   * those of the top band; otherwise all of them. Null when no anchor is left.
   * @param {Session} s
   * @param {FrameRef | null} ref
   * @param {Direction} direction
   * @returns {number | null}
   */
  function shiftSince(s, ref, direction) {
    const measure = s.lib.anchorShift;
    if (!ref || !ref.anchors || typeof measure !== 'function') return null;
    const { down, up } = ref.anchors;
    /** @type {Anchor[][]} */
    const lists =
      direction === 'down' ? [down, up] : direction === 'up' ? [up, down] : [[...down, ...up]];
    for (const list of lists) {
      if (list.length === 0) continue;
      try {
        const shift = measure(list);
        if (shift !== null && Number.isFinite(shift)) return shift;
      } catch {
        // Not measurable: the next list, or the scroll position.
      }
    }
    return null;
  }

  // -------------------------------------------------------------------------------------------
  // Status line and close
  // -------------------------------------------------------------------------------------------

  /**
   * Where the target is along its scroll range. `progress` is 0 at the top and 1 at the bottom
   * (1 when there is nothing to scroll). `atEnd` is true at the bottom, and after a downward
   * scroll that did not move.
   * @param {Session} s
   * @returns {{ progress: number, atEnd: boolean }}
   */
  function scrollProgress(s) {
    const area = s.area;
    if (!area) return { progress: 0, atEnd: false };
    try {
      const range = scrollRangeOf(s, area.target);
      if (!range) return { progress: 0, atEnd: s.endHit };
      const { min, max } = range;
      const top = s.lib.getScrollTop(area.target);
      if (!(max - min > AT_END_SLACK_CSS)) return { progress: 1, atEnd: true };
      const ratio = (top - min) / (max - min);
      return {
        progress: Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0,
        atEnd: s.endHit || max - top <= AT_END_SLACK_CSS,
      };
    } catch {
      return { progress: 0, atEnd: s.endHit };
    }
  }

  /** Sends the current status to the overlay. @param {Session} s */
  function refreshStatus(s) {
    if (isClosed(s)) return;
    const { progress, atEnd } = scrollProgress(s);
    attempt(() =>
      s.overlay.setStatus({
        slices: s.totals.slices,
        heightPx: s.totals.heightPx,
        tiles: s.totals.tiles,
        auto: s.state === 'auto',
        finishing: s.state === 'finishing',
        level: s.level,
        message: s.message,
        progress,
        atEnd,
      }),
    );
  }

  /** @param {Session} s @param {Level} level @param {string} message */
  function publish(s, level, message) {
    s.level = level;
    s.message = message;
    refreshStatus(s);
  }

  /** @param {Session} s @param {boolean} busy */
  function setBusy(s, busy) {
    if (!isClosed(s)) attempt(() => s.overlay.setBusy(busy));
  }

  /**
   * Restores the page and removes the overlay. Idempotent and never throws. The restore steps are
   * independent: one that fails does not skip the next.
   * @param {Session} s
   * @param {boolean} notify  Also tell the service worker (best effort) to drop the session.
   *   Not sent while finishing: the service worker keeps a finished session for the result page.
   */
  function closeSession(s, notify) {
    if (isClosed(s)) return;
    const wasFinishing = s.state === 'finishing';
    s.state = 'closed';
    if (current === s) current = null;
    attempt(() => removeEventListener('pagehide', s.pageHide));
    stopWatch(s);
    s.gate?.open(false); // a Done that waited for a step does not finish a closed session
    const area = s.area;
    // Styles first: a scrollbar or a sticky inset that comes back changes the layout, and the
    // scroll position is then set in the layout of the page (scrollTo is instant either way).
    attempt(() => s.jar.restoreAll());
    if (area) attempt(() => s.lib.setScrollTop(area.target, area.originalScrollTop));
    attempt(() => s.overlay.destroy());
    if (notify && s.sessionOpened && !wasFinishing) notifyCancel(s);
  }

  // -------------------------------------------------------------------------------------------
  // Watchdog
  // -------------------------------------------------------------------------------------------

  /**
   * Runs every WATCH_INTERVAL_MS while a session is open. When the extension was reloaded,
   * updated or removed, nothing else would tell this script (it gets no event), so the page
   * would stay changed: overlays hidden, sticky elements released, the overlay on screen. The
   * session closes then and the page is restored. Otherwise the overlay is kept above what the
   * page opens later (a modal dialog, a popover).
   * @param {Session} s
   */
  function watchdog(s) {
    if (isClosed(s)) return;
    if (!contextValid()) {
      closeSession(s, false);
      return;
    }
    attempt(() => s.overlay.keepOnTop());
    // A long capture takes seconds to build: after 2 s the pill says that it is still working.
    const waited = Date.now() - s.finishingSince;
    const hint = finishingLongText(s);
    const hintDue = s.state === 'finishing' && waited >= FINISHING_HINT_MS;
    if (hintDue && s.message !== hint) publish(s, 'info', hint);
    // Cancel is off while it finishes, so the wait has an end: see FINISH_TIMEOUT_MS.
    if (s.state === 'finishing' && waited >= FINISH_TIMEOUT_MS) s.limitFinish?.();
  }

  /** @param {Session} s */
  function startWatch(s) {
    s.watch = setInterval(() => attempt(() => watchdog(s)), WATCH_INTERVAL_MS);
  }

  /** @param {Session} s */
  function stopWatch(s) {
    const timer = s.watch;
    s.watch = null;
    if (timer !== null) attempt(() => clearInterval(timer));
  }

  // -------------------------------------------------------------------------------------------
  // Capture and steps
  // -------------------------------------------------------------------------------------------

  /** The message of a frame that went well: what Auto does, or nothing. @param {Session} s */
  function runningText(s) {
    if (s.state !== 'auto') return '';
    return s.autoPhase === 'up' ? TEXT.autoUp : TEXT.autoDown;
  }

  /**
   * Adds the intake of a stored frame to the session and updates the status line. The frame
   * becomes the one that the next frames are measured from.
   * @param {Session} s
   * @param {Area} area
   * @param {Taken} taken
   * @param {Intake} intake
   * @param {boolean} unverified  The content moved while the frame was taken, and the frame stays.
   * @returns {Outcome}
   */
  function acceptFrame(s, area, taken, intake, unverified) {
    const { meta } = taken;
    s.seq += 1;
    s.retry = null;
    s.totals = {
      slices: intake.sliceCount,
      heightPx: intake.totalHeightPx,
      tiles: intake.tileCount,
    };
    /** @type {FrameRef} */
    const ref = {
      contentY: meta.contentY,
      scrollTop: taken.scrollTop,
      anchors: taken.anchors,
      atTop: taken.atTop,
    };
    s.ref = ref;
    s.tried = { offset: 0, direction: 'initial' };
    // A duplicate was not stored: it covers nothing new.
    s.lastStored = intake.index >= 0;
    if (s.lastStored) {
      s.storedIndex = intake.index;
      // Content below every stored frame: the end that a step reached earlier is not the end.
      if (meta.contentY > s.maxContentY) s.bottomDone = false;
      s.minContentY = Math.min(s.minContentY, meta.contentY);
      s.maxContentY = Math.max(s.maxContentY, meta.contentY);
      if (s.topRef === null || meta.contentY < s.topRef.contentY) s.topRef = ref;
      if (s.bottomRef === null || meta.contentY > s.bottomRef.contentY) s.bottomRef = ref;
    }
    const coveredCss = s.maxContentY + area.rect.height - s.minContentY;
    if (coveredCss >= s.settings.maxHeightCss) {
      s.limitReached = true;
      publish(s, 'warn', limitText(s));
      return 'limit';
    }
    if (unverified) publish(s, 'warn', TEXT.keepsMoving);
    else if (intake.seamStatus === 'unmatched') publish(s, 'warn', TEXT.unmatched);
    else publish(s, 'info', runningText(s));
    return 'ok';
  }

  /**
   * Makes what is painted over the capture area show once, at its own place, or not at all, in
   * the stitched image. Runs before every frame (new elements can appear while the page scrolls).
   * Every change goes through the style jar and is undone when the session closes.
   *  - overlay (outside the scroll target, whatever its position) and fixed: hidden with
   *    `visibility: hidden` and `opacity: 0` (a child with its own `visibility: visible` stays
   *    hidden too), and `transition-property: none` first, so that no transition keeps it on
   *    screen for the capture. It is not content and would repeat in every frame or cover content.
   *  - sticky: `top`, `bottom`, `inset-block-start` and `inset-block-end` set to `auto`. It stops
   *    sticking and shows once, at its place in the content (a header at the top, a date divider
   *    between its messages). It stays a positioned element: its absolutely positioned children
   *    stay where they belong and its `z-index` still applies. Hiding it would leave a gap.
   * @param {Session} s
   * @param {Area} area
   */
  function releasePinned(s, area) {
    area.scanner ??= s.lib.createOverlayScanner(s.overlay.host, area.target);
    for (const { el, kind } of area.scanner.collect(area.rect)) {
      if (kind === 'sticky') {
        for (const prop of ['top', 'bottom', 'inset-block-start', 'inset-block-end']) {
          s.jar.set(el, prop, 'auto');
        }
      } else {
        s.jar.set(el, 'transition-property', 'none');
        s.jar.set(el, 'visibility', 'hidden');
        s.jar.set(el, 'opacity', '0');
      }
    }
  }

  /**
   * The contentY of the first frame: the content coordinate of the top of the area, counted from
   * the top of the scroll range. Only the differences between frames count, so content that a chat
   * loads above while Auto goes up simply gets a negative contentY (the frame check of the service
   * worker accepts either sign).
   * @param {Session} s
   * @param {Area} area
   */
  function initialContentY(s, area) {
    return s.lib.contentYOf(area.target, area.rect) - rangeMin(s, area.target);
  }

  /**
   * Reads everything the frame needs, with no await in between: the anchors of this frame, its
   * contentY (from the last stored frame and the anchor shift since then; from the scroll position
   * when no anchor is left; or the first contentY), the scroll position and the layout.
   * @param {Session} s
   * @param {Area} area
   * @param {Direction} direction
   * @returns {Taken}
   */
  function takeMeta(s, area, direction) {
    const { target, rect } = area;
    const scrollTop = s.lib.getScrollTop(target);
    const atTop = scrollTop - rangeMin(s, target) <= AT_END_SLACK_CSS;
    const ref = s.ref;
    const shift = shiftSince(s, ref, direction);
    const contentY =
      ref === null
        ? initialContentY(s, area)
        : ref.contentY + (shift ?? scrollTop - ref.scrollTop);
    return {
      meta: {
        direction,
        viewport: { width: innerWidth, height: innerHeight },
        rect: copyRect(rect),
        contentY,
      },
      anchors: pickFrameAnchors(s, area),
      scrollTop,
      shift,
      layout: measureLayout(s, target),
      atTop,
    };
  }

  /**
   * True when the frame may not show what its contentY says: after the reply the window, the box
   * of the target or the content moved (by its anchors, or by the scroll position when no anchor
   * is left) by more than 1 CSS px since `taken` was read.
   * @param {Session} s
   * @param {Area} area
   * @param {Taken} taken
   */
  function movedSince(s, area, taken) {
    if (compareLayout(taken.layout ?? area.layout, measureLayout(s, area.target)) !== 'same') {
      return true;
    }
    /** @type {FrameRef} */
    const self = { contentY: 0, scrollTop: taken.scrollTop, anchors: taken.anchors, atTop: false };
    const shift = shiftSince(s, self, 'initial');
    const moved = shift ?? s.lib.getScrollTop(area.target) - taken.scrollTop;
    return Math.abs(moved) > MOVE_TOLERANCE_CSS;
  }

  /**
   * Asks the service worker to take a stored slice out again. True only when it did.
   * @param {Session} s
   * @param {number} index
   */
  async function dropFrame(s, index) {
    const reply = await send(s, s.config.msg['PAGE_DROP_FRAME'] ?? '', {
      sessionId: s.config.sessionId,
      index,
    });
    return reply.ok && reply.data['dropped'] === true;
  }

  /**
   * The panel moved on screen (a header collapsed on the first scroll) but kept its size: the area
   * follows it. Allowed while at most one frame is stored: that frame is dropped (it may show a
   * strip of the header), and the next capture is the first frame again, at the place where the
   * page is now. False when the area cannot follow (more frames, a refused drop, or the moved area
   * would be cut by the window): the capture stops.
   * @param {Session} s
   * @param {Area} area
   * @param {Layout} layout  The layout now.
   */
  async function followBox(s, area, layout) {
    if (s.totals.slices > 1) return false;
    const dx = layout.box.x - area.layout.box.x;
    const dy = layout.box.y - area.layout.box.y;
    const shifted = { ...area.rect, x: area.rect.x + dx, y: area.rect.y + dy };
    const inBox = s.lib.clipRect(shifted, layout.box);
    const rect = inBox && s.lib.clipRect(inBox, viewportRect());
    if (!rect) return false;
    const t = VIEWPORT_TOLERANCE_CSS;
    if (Math.abs(rect.width - area.rect.width) > t || Math.abs(rect.height - area.rect.height) > t) {
      return false;
    }
    if (s.totals.slices === 1) {
      if (s.storedIndex === null || !(await dropFrame(s, s.storedIndex))) return false;
      if (isClosed(s)) return false;
    }
    s.seq = 0;
    s.totals = { slices: 0, heightPx: 0, tiles: 0 };
    s.ref = null;
    s.topRef = null;
    s.bottomRef = null;
    s.bottomDone = false;
    s.storedIndex = null;
    s.minContentY = Infinity;
    s.maxContentY = -Infinity;
    s.tried = { offset: null, direction: 'initial' };
    area.rect = copyRect(rect);
    area.target.box = copyRect(layout.box);
    area.layout = layout;
    s.retry = 'initial';
    attempt(() => s.overlay.showSession(area.rect));
    return true;
  }

  /**
   * Captures one frame: checks the window and the panel, frees what is painted over the area and
   * hides the overlay, asks the service worker for the capture, checks that nothing moved while
   * it was taken (else drops it and takes it again), shows the overlay again. Throws only on
   * unexpected errors; the caller catches.
   * @param {Session} s
   * @param {Area} area
   * @param {Direction} direction
   * @returns {Promise<Outcome>}
   */
  async function captureFrame(s, area, direction) {
    const { target } = area;
    // Cleared only when the frame is stored (acceptFrame): every other way out, an error or an
    // exception included, leaves it set.
    s.retry = direction;
    let dir = direction;
    for (let retakes = 0; ; retakes += 1) {
      const layout = measureLayout(s, target);
      const change = compareLayout(area.layout, layout);
      if (change === 'moved' && layout && (await followBox(s, area, layout))) {
        dir = 'initial';
      } else if (change !== 'same' || !fitsViewport(area.rect)) {
        if (isClosed(s)) return 'closed';
        publish(s, 'error', TEXT.resized);
        return 'error';
      }
      if (isClosed(s)) return 'closed';
      s.lastScrollTop = s.lib.getScrollTop(target);
      try {
        if (s.settings.hideOverlays) releasePinned(s, area);
        await s.overlay.hideForCapture();
        if (isClosed(s)) return 'closed';
        const taken = takeMeta(s, area, dir);
        s.tried = { offset: taken.shift, direction: dir };
        const reply = await send(s, s.config.msg['PAGE_CAPTURE_FRAME'] ?? '', {
          sessionId: s.config.sessionId,
          meta: taken.meta,
        });
        if (isClosed(s)) return 'closed';
        if (!reply.ok) {
          if (reply.code === s.config.err['TAB_NOT_VISIBLE']) {
            publish(s, 'warn', TEXT.tabHidden);
            return 'paused';
          }
          publish(s, 'error', reply.message);
          return 'error';
        }
        const intake = readIntake(reply.data['intake']);
        if (!intake) {
          publish(s, 'error', TEXT.unreachable);
          return 'error';
        }
        // The capture comes up to ~0.6 s after the contentY was read. When the page moved in that
        // time, the image may show other content than the contentY says: take it again.
        const moved = movedSince(s, area, taken);
        if (moved && retakes < MAX_RETAKES) {
          // A duplicate was not stored: there is nothing to take out.
          if (intake.index >= 0 && !(await dropFrame(s, intake.index))) {
            if (isClosed(s)) return 'closed';
            return acceptFrame(s, area, taken, intake, true); // refused: the frame stays
          }
          if (isClosed(s)) return 'closed';
          continue;
        }
        return acceptFrame(s, area, taken, intake, moved);
      } finally {
        if (!isClosed(s)) attempt(() => s.overlay.showAfterCapture());
      }
    }
  }

  /**
   * Puts the content back where the last frame was taken (or tried), when something else moved
   * it (a wheel notch that reached the page, a key, the user's own scroll while Auto ran). Every
   * step is measured from the last frame: from another place the next frame lies too far from the
   * last one, the service worker refuses it ("The page moved too far."), and every later step fails
   * the same way. The measure is the anchors: scroll anchoring changes the scroll position without
   * moving the content, and then nothing is done. Without anchors the scroll position is compared,
   * as before. The scroll back waits like a normal step does.
   * @param {Session} s
   * @param {Area} area
   * @returns {Promise<boolean>} False when the session closed meanwhile.
   */
  async function resync(s, area) {
    const { target } = area;
    const { offset, direction } = s.tried;
    const now = offset === null ? null : shiftSince(s, s.ref, direction);
    if (now !== null && offset !== null) {
      const stray = now - offset;
      if (Math.abs(stray) < END_EPSILON_CSS) return true;
      s.lib.setScrollTop(target, s.lib.getScrollTop(target) - stray);
    } else {
      const at = s.lastScrollTop;
      if (at === null) return true;
      if (Math.abs(s.lib.getScrollTop(target) - at) < END_EPSILON_CSS) return true;
      s.lib.setScrollTop(target, at);
    }
    await s.lib.nextFrames(2);
    if (isClosed(s)) return false;
    await s.lib.sleep(s.settings.settleMs);
    return !isClosed(s);
  }

  /**
   * One step: scroll, wait, capture. Reports 'end' when the content did not move (by the anchors,
   * or by the scroll position when no anchor is left). When the last frame is not stored
   * (Session.retry), that frame is captured first, before any scroll. Before either, the page goes
   * back to the place of the last frame (`resync`).
   * @param {Session} s
   * @param {Area} area
   * @param {'down' | 'up'} direction
   * @returns {Promise<Outcome>}
   */
  async function runStep(s, area, direction) {
    if (s.limitReached) {
      publish(s, 'warn', limitText(s));
      return 'limit';
    }
    if (!(await resync(s, area))) return 'closed';
    if (s.retry !== null) {
      // The last frame is not stored (its capture failed, or it was never tried), and the page
      // is already scrolled to it. Capture it now, at the current position and without scrolling:
      // a scroll first would skip the content of that frame and leave a gap in the image.
      const missed = await captureFrame(s, area, s.retry);
      if (missed !== 'ok') return missed;
    }
    const { target } = area;
    const before = s.lib.getScrollTop(target);
    const startShift = shiftSince(s, s.ref, direction);
    const distance = stepDistance(s, area);
    const to = direction === 'down' ? before + distance : Math.max(rangeMin(s, target), before - distance);
    s.lib.setScrollTop(target, to);
    await s.lib.nextFrames(2);
    if (isClosed(s)) return 'closed';
    await s.lib.sleep(s.settings.settleMs);
    if (isClosed(s)) return 'closed';
    const endShift = startShift === null ? null : shiftSince(s, s.ref, direction);
    const moved =
      startShift !== null && endShift !== null
        ? endShift - startShift
        : s.lib.getScrollTop(target) - before;
    if (Math.abs(moved) < END_EPSILON_CSS) {
      // The overlay shows "End of panel" for the bottom (atEnd). The top gets a message.
      s.endHit = direction === 'down';
      if (direction === 'down') s.bottomDone = true;
      publish(s, 'info', direction === 'down' ? '' : TEXT.endUp);
      return 'end';
    }
    s.endHit = false;
    return captureFrame(s, area, direction);
  }

  /**
   * Steps in one direction until the end, the length limit, an error, a pause request, Done or
   * Cancel, or three frames in a row that add nothing.
   * @param {Session} s
   * @param {Area} area
   * @param {'down' | 'up'} direction
   * @returns {Promise<Outcome | 'stale' | 'stopped'>}
   */
  async function autoRun(s, area, direction) {
    let stale = 0;
    while (!isClosed(s) && s.pendingEnd === null && !s.autoStop) {
      const outcome = await runStep(s, area, direction);
      if (outcome !== 'ok') return outcome;
      stale = s.lastStored ? 0 : stale + 1;
      if (stale >= MAX_STALE_FRAMES) {
        publish(s, 'info', TEXT.noNewContent);
        return 'stale';
      }
    }
    return 'stopped';
  }

  /**
   * Makes a stored frame the one that the next step starts from: the next step scrolls back to it
   * first (`resync`), then on in its direction. Nothing changes when it is that frame already, so a
   * frame that is still to be taken again (Session.retry) is taken first.
   * @param {Session} s
   * @param {FrameRef} ref
   */
  function resumeFrom(s, ref) {
    if (s.ref === ref) return;
    s.ref = ref;
    s.tried = { offset: 0, direction: 'initial' };
    s.lastScrollTop = ref.scrollTop;
    // The frame that was not stored lies between stored frames: nothing is missing there.
    s.retry = null;
  }

  /**
   * Auto mode, in two phases: down from the lowest stored frame to the end of the content; then,
   * when the highest stored frame was not at the top of the scroll range, back to that frame (it is
   * stored: the next frame is an up step from it) and up to the top. A start at the bottom ends the
   * first phase at once; a start at the top has no second phase. Each phase starts from the stored
   * frame at its own end, so a manual step in between does not make Auto walk over stored rows.
   * When a step down reached the end already (an earlier Auto, or a manual step) and there is still
   * content above, Auto goes only up: pressed again after a pause or a Stop on the way up, it goes
   * on from the highest stored frame. The length limit, an error, a pause request, Done, Cancel or
   * Stop end both.
   * @param {Session} s
   * @param {Area} area
   */
  async function autoLoop(s, area) {
    const upLeft = () => s.topRef !== null && !s.topRef.atTop;
    if (!s.bottomDone || !upLeft()) {
      s.autoPhase = 'down';
      publish(s, 'info', TEXT.autoDown);
      if (s.bottomRef) resumeFrom(s, s.bottomRef);
      if ((await autoRun(s, area, 'down')) !== 'end') return;
    }
    const top = s.topRef;
    if (!top || top.atTop || isClosed(s) || s.pendingEnd !== null || s.autoStop) return;
    resumeFrom(s, top);
    s.endHit = false;
    s.autoPhase = 'up';
    publish(s, 'info', TEXT.autoUp);
    await autoRun(s, area, 'up');
  }

  /**
   * Runs after every step: back to 'ready', then the Done or Cancel that came in meanwhile.
   * @param {Session} s
   */
  async function settle(s) {
    if (isClosed(s)) return;
    s.state = 'ready';
    setBusy(s, false);
    refreshStatus(s);
    const pending = s.pendingEnd;
    s.pendingEnd = null;
    if (pending === 'cancel') closeSession(s, true);
    else if (pending === 'done') {
      s.gate?.open(true);
      await finishSession(s);
    }
  }

  /**
   * Runs one command (a manual step or Auto) while the state is 'ready'.
   * @param {Session} s
   * @param {'down' | 'up' | 'auto'} cmd
   */
  async function drive(s, cmd) {
    const area = s.area;
    if (!area) return;
    const auto = cmd === 'auto';
    s.autoStop = false;
    s.state = auto ? 'auto' : 'stepping';
    // Auto keeps the buttons enabled so the user can toggle it off.
    setBusy(s, !auto);
    publish(s, 'info', '');
    try {
      if (auto) await autoLoop(s, area);
      else await runStep(s, area, /** @type {'down' | 'up'} */ (cmd));
    } catch {
      if (!isClosed(s)) publish(s, 'error', TEXT.generic);
    }
    // "Auto: going down…" says what runs: it goes when Auto stops.
    if (s.message === TEXT.autoDown || s.message === TEXT.autoUp) s.message = '';
    await settle(s);
  }

  // -------------------------------------------------------------------------------------------
  // Finish, Cancel, region
  // -------------------------------------------------------------------------------------------

  /** @returns {Gate} */
  function makeGate() {
    /** @type {(go: boolean) => void} */
    let open = noop;
    const promise = new Promise((resolve) => {
      open = resolve;
    });
    return { promise, open };
  }

  /**
   * Writes the image to the clipboard. It must run in the task of the user's key press or click,
   * with no await before it (docs/contracts.md section 7.1).
   * @param {Promise<Blob>} image
   * @returns {Promise<boolean>}
   */
  function writeClipboard(image) {
    const ui = sharedNamespace().ui;
    if (ui) return ui.copyImage(image);
    image.catch(noop);
    return Promise.resolve(false);
  }

  /**
   * Starts Finish: asks the service worker to finish the capture and starts the clipboard write at
   * once. The image is AI screenshot 1: a promise that waits for page/finish and then
   * page/get-tile with index 0, so the write runs in the gesture and the bytes arrive when they are
   * ready. Nothing in here awaits before the write.
   * @param {Session} s
   * @param {Gate | null} gate  Holds page/finish back until it opens (true), or drops it (false).
   * @returns {FinishRun}
   */
  function beginFinish(s, gate) {
    const sessionId = s.config.sessionId;
    // The watchdog opens this when Finish has taken FINISH_TIMEOUT_MS. The clipboard write below
    // waits on `finish`, so it fails at the same moment and does not copy later.
    const limit = makeGate();
    s.limitFinish = () => limit.open(false);
    /** @type {Promise<FinishOutcome>} */
    const finish = (async () => {
      if (gate && !(await gate.promise)) return { ok: false, message: TEXT.generic };
      const reply = await Promise.race([
        send(s, s.config.msg['PAGE_FINISH'] ?? '', { sessionId }),
        limit.promise.then(() => null),
      ]);
      if (reply === null) return { ok: false, message: TEXT.finishTimeout };
      return reply.ok
        ? { ok: true, summary: reply.data['summary'] }
        : { ok: false, message: reply.message };
    })();
    // Off: no clipboard write, and no image leaves the offscreen document.
    if (!finishMode(s.settings).copy) {
      return { finish, copy: false, copied: Promise.resolve(false), reason: () => '' };
    }
    let reason = '';
    const image = finish.then(async (outcome) => {
      if (!outcome.ok) throw new Error(outcome.message);
      if (isClosed(s)) throw new Error(TEXT.generic); // Cancel came in while it was finishing
      const reply = await send(s, s.config.msg['PAGE_GET_TILE'] ?? '', { sessionId, index: 0 });
      if (!reply.ok) {
        reason = reply.message;
        throw new Error(reply.message);
      }
      const ui = sharedNamespace().ui;
      if (!ui) throw new Error(TEXT.generic);
      return ui.pngBlob(reply.data['pngBase64']);
    });
    return { finish, copy: true, copied: writeClipboard(image), reason: () => reason };
  }

  /**
   * After the page is restored: shows the toast, then tells it how the copy of AI screenshot 1
   * ended (when the setting `copyOnDone` is off there is no copy: 'skipped'). A copy that the
   * browser refused (or that has no API) goes to the service worker, which writes it with its own
   * clipboard permission when it can. Never throws.
   * @param {Session} s
   * @param {unknown} summary
   * @param {FinishRun} run
   */
  async function presentResult(s, summary, run) {
    const ns = sharedNamespace();
    /** @type {{ handle: import('../../types/page-globals.js').ToastHandle | null }} */
    const toast = { handle: null };
    attempt(() => {
      toast.handle =
        ns.toast?.show({
          config: s.config,
          summary: /** @type {any} */ (summary),
          copy: run.copy ? 'pending' : 'skipped',
        }) ?? null;
    });
    if (!run.copy) return;
    let done = await run.copied;
    if (!done) {
      const reply = await send(s, s.config.msg['PAGE_CLIPBOARD_FALLBACK'] ?? '', {
        sessionId: s.config.sessionId,
        item: 0,
      });
      done = reply.ok && reply.data['copied'] === true;
    }
    attempt(() => toast.handle?.setCopy(done ? 'copied' : 'failed', done ? '' : run.reason()));
  }

  /**
   * Finish: the clipboard write starts first (it needs the gesture), the service worker finishes
   * the capture, the page is restored and the overlay removed, and the toast shows the result.
   * When the service worker refuses, the session stays open (Finish and Cancel stay available)
   * with the message shown.
   * @param {Session} s
   */
  async function finishSession(s) {
    if (s.seq === 0) {
      // Nothing was captured: there is nothing to finish. Say so and stay open, so the press
      // does not look like a success that left no trace.
      s.state = 'ready';
      publish(s, 'error', TEXT.nothingYet);
      return;
    }
    s.state = 'finishing';
    setBusy(s, true);
    s.finishingSince = Date.now();
    publish(s, 'info', finishingText(s));
    // The clipboard write starts here, in the task of the key press or click (no await before it).
    // When Done came in during a step, it started then and waits behind the gate.
    const run = s.finishRun ?? beginFinish(s, null);
    s.finishRun = null;
    s.gate = null;
    const outcome = await run.finish;
    s.limitFinish = null;
    if (isClosed(s)) return;
    if (outcome.ok) {
      closeSession(s, false);
      fireAndForget(presentResult(s, outcome.summary, run));
      return;
    }
    s.state = 'ready';
    setBusy(s, false);
    publish(s, 'error', outcome.message);
  }

  /**
   * Done or Cancel. While a step runs it waits for the step to end (the page is not restored in
   * the middle of a scroll). Cancel is final: a pending Done becomes Cancel.
   * @param {Session} s
   * @param {'done' | 'cancel'} kind
   */
  async function requestEnd(s, kind) {
    switch (s.state) {
      case 'idle':
      case 'selecting':
        closeSession(s, false); // nothing was opened yet
        return;
      case 'ready':
        if (kind === 'cancel') closeSession(s, true);
        else await finishSession(s);
        return;
      case 'stepping':
      case 'auto':
        if (kind === 'cancel' || s.pendingEnd === null) s.pendingEnd = kind;
        if (kind === 'done' && s.seq > 0 && s.finishRun === null) {
          // The gesture is now: start the clipboard write, and hold page/finish back until the
          // step is over (settle() opens the gate).
          s.gate = makeGate();
          s.finishRun = beginFinish(s, s.gate);
        }
        publish(s, 'info', TEXT.stopping);
        return;
      case 'finishing':
        // Too late to cancel: the build is under way in the offscreen document, and the toast will
        // report the result. The overlay disables Cancel and ignores Esc; this keeps the same rule
        // for any other caller. A finish that hangs ends by itself (FINISH_TIMEOUT_MS), and the
        // session is then ready again.
        return;
      default:
        return; // 'closed' has nothing left to do
    }
  }

  /** @param {Session} s @param {OverlayCommand} cmd */
  async function onCommand(s, cmd) {
    if (isClosed(s)) return;
    if (cmd === 'cancel' || cmd === 'done') {
      await requestEnd(s, cmd);
      return;
    }
    if (cmd === 'auto' && s.state === 'auto') {
      s.autoStop = true; // toggle off: stops after the current step
      return;
    }
    if (s.state !== 'ready') return; // one step at a time: ignore while busy
    await drive(s, cmd);
  }

  /**
   * Back to area selection with an error message (the region was rejected or the service worker
   * refused the session).
   * @param {Session} s
   * @param {string} message
   */
  function returnToSelecting(s, message) {
    if (s.pendingEnd !== null) {
      closeSession(s, false); // Done or Cancel came in while the region was being opened
      return;
    }
    s.state = 'selecting';
    s.area = null;
    publish(s, 'error', message);
    try {
      s.overlay.beginSelect();
    } catch {
      closeSession(s, false);
    }
  }

  /**
   * Finds the scroll target under the region and clips the region to it and to the viewport.
   * @param {Session} s
   * @param {Rect} region
   * @returns {Area | null} Null when nothing is left of the region.
   */
  function pickArea(s, region) {
    const target = s.lib.findScrollTarget(region);
    const inTarget = s.lib.clipRect(region, target.box);
    const rect = inTarget && s.lib.clipRect(inTarget, viewportRect());
    if (!rect) return null;
    return {
      target,
      rect: copyRect(rect),
      originalScrollTop: s.lib.getScrollTop(target),
      scanner: null,
      layout: { width: innerWidth, height: innerHeight, box: copyRect(target.box) },
    };
  }

  /**
   * Hides the scrollbars for the session where that changes no layout. An overlay scrollbar
   * (macOS, Windows 11 with auto-hide) is drawn over the content and would be in the crop, at a
   * new height in every frame. A classic scrollbar takes room beside the content: it is not in
   * the crop, and hiding it would make the content wider after the area was measured, so it stays.
   * The jar puts it back when the session closes.
   * @param {Session} s
   * @param {Area} area
   */
  function hideScrollbars(s, area) {
    const takesSpace = s.lib.scrollbarTakesSpace;
    for (const el of [area.target.el, docElement(document)]) {
      if (typeof takesSpace === 'function' && takesSpace(el)) continue;
      s.jar.set(el, 'scrollbar-width', 'none');
    }
  }

  /**
   * The user selected a region: open the session, capture the initial frame, and start Auto
   * (the setting `autoStart`, on unless it is false).
   * @param {Session} s
   * @param {Rect} region
   */
  async function onRegion(s, region) {
    if (s.state !== 'selecting') return;
    s.state = 'stepping'; // busy: commands wait until the initial frame is done
    /** @type {Outcome | null} */
    let first = null;
    try {
      const area = pickArea(s, region);
      if (!area) {
        returnToSelecting(s, TEXT.outside);
        return;
      }
      const title = String(docTitle(document)).slice(0, MAX_TITLE_LENGTH);
      const reply = await send(s, s.config.msg['PAGE_SESSION_OPEN'] ?? '', {
        sessionId: s.config.sessionId,
        title,
      });
      if (isClosed(s)) {
        if (reply.ok) notifyCancel(s); // the page closed while the service worker opened it
        return;
      }
      if (!reply.ok) {
        returnToSelecting(s, reply.message);
        return;
      }
      s.sessionOpened = true;
      s.area = area;
      if (s.pendingEnd === null) {
        s.jar.set(area.target.el, 'scroll-behavior', 'auto');
        s.jar.set(docElement(document), 'scroll-behavior', 'auto');
        hideScrollbars(s, area);
        s.overlay.showSession(area.rect);
        setBusy(s, true);
        publish(s, 'info', '');
        first = await captureFrame(s, area, 'initial');
      }
    } catch {
      if (isClosed(s)) return;
      if (!s.sessionOpened) {
        returnToSelecting(s, TEXT.generic);
        return;
      }
      publish(s, 'error', TEXT.generic);
    }
    await settle(s);
    // settle() may have finished or closed the session (a Done or Cancel that came in).
    const state = /** @type {State} */ (s.state);
    if (first === 'ok' && s.settings.autoStart !== false && state === 'ready') {
      await drive(s, 'auto');
    }
  }

  // -------------------------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------------------------

  /**
   * Returns the config only when this agent can use it.
   * @param {unknown} raw
   * @returns {PageConfig | null}
   */
  function readConfig(raw) {
    const c = /** @type {Partial<PageConfig> | null | undefined} */ (raw);
    if (!c || c.protocolVersion !== SUPPORTED_PROTOCOL) return null;
    const { sessionId, settings, msg, err, target } = c;
    if (typeof sessionId !== 'string' || sessionId === '') return null;
    if (!settings || !msg || !err || !target) return null;
    if (typeof target['SW'] !== 'string' || typeof err['TAB_NOT_VISIBLE'] !== 'string') return null;
    if (!REQUIRED_MSG.every((key) => typeof msg[key] === 'string')) return null;
    const { overlapCss, settleMs, maxHeightCss, hideOverlays } = settings;
    if (![overlapCss, settleMs, maxHeightCss].every((n) => Number.isFinite(n))) return null;
    if (typeof hideOverlays !== 'boolean') return null;
    return /** @type {PageConfig} */ (c);
  }

  /**
   * Starts a session: shows the selection overlay. Does nothing without a valid config (the
   * service worker sets globalThis.__spool.config before it calls this).
   */
  function start() {
    try {
      if (isActive()) return;
      const ns = sharedNamespace();
      // The command Alt+Shift+V opens the shelf with the last capture, not a capture.
      if (ns.config?.mode === 'shelf') {
        ns.shelf?.start();
        return;
      }
      const config = readConfig(ns.config);
      const lib = ns.lib;
      const overlayModule = ns.overlay;
      if (!config || !lib || !overlayModule) return;
      // A new capture closes the toast and the shelf of the earlier one.
      attempt(() => ns.toast?.dismiss());
      attempt(() => ns.shelf?.dismiss());
      // Each injection loads new instances of the toast and the shelf: they have no state for the
      // card of an earlier capture. The registry in the shared kit closes every card.
      attempt(() => ns.ui?.dismissCards());

      const jar = lib.createStyleJar();
      // The overlay needs its callbacks before the session exists: they call through `bridge`.
      const bridge = {
        /** @type {(rect: Rect) => void} */
        onRegion: noop,
        /** @type {(cmd: OverlayCommand) => void} */
        onCommand: noop,
      };
      const mode = finishMode(config.settings);
      const overlay = overlayModule.createOverlay({
        onRegion: (rect) => bridge.onRegion(rect),
        onCommand: (cmd) => bridge.onCommand(cmd),
        copyOnDone: mode.copy,
        autoSave: mode.save,
      });
      /** @type {Session} */
      const s = {
        config,
        settings: config.settings,
        lib,
        overlay,
        jar,
        state: 'idle',
        area: null,
        sessionOpened: false,
        seq: 0,
        retry: 'initial',
        lastScrollTop: null,
        ref: null,
        topRef: null,
        bottomRef: null,
        bottomDone: false,
        tried: { offset: null, direction: 'initial' },
        storedIndex: null,
        autoPhase: 'down',
        finishingSince: 0,
        limitFinish: null,
        minContentY: Infinity,
        maxContentY: -Infinity,
        lastStored: true,
        totals: { slices: 0, heightPx: 0, tiles: 0 },
        limitReached: false,
        endHit: false,
        pendingEnd: null,
        finishRun: null,
        gate: null,
        autoStop: false,
        level: 'info',
        message: '',
        // A script of the page can dispatch a fake pagehide: only the browser's own counts.
        pageHide: (event) => {
          if (event.isTrusted === true) closeSession(s, true);
        },
        watch: null,
      };
      bridge.onRegion = (rect) => fireAndForget(onRegion(s, rect));
      bridge.onCommand = (cmd) => fireAndForget(onCommand(s, cmd));
      current = s;
      try {
        addEventListener('pagehide', s.pageHide);
        startWatch(s);
        s.state = 'selecting';
        overlay.beginSelect();
      } catch {
        closeSession(s, false);
      }
    } catch {
      // Never throw into the page.
    }
  }

  /**
   * True while a session runs. When the extension context is invalid (the extension was
   * reloaded or removed), it closes the session, restores the page and returns false.
   * @returns {boolean}
   */
  function isActive() {
    try {
      const s = current;
      if (!s || isClosed(s)) return false;
      if (!contextValid()) {
        closeSession(s, false);
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  // No "already loaded" guard: this registers on every injection, so stale code is replaced.
  const ns = sharedNamespace();
  ns.agent = Object.freeze({ start, isActive });
})();
