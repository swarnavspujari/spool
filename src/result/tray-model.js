// @ts-check
/**
 * The numbered copy buttons of the capture page (docs/contracts.md section 6.2): the state of each
 * chip, the one queue that writes the clipboard, the keys, the line that says what to do next,
 * and "copy the next one when I come back". Pure: no DOM and no `chrome.*`, so Node tests import
 * it. `result.js` connects it to the page.
 *
 * Words: a tile is an "AI screenshot" or "screenshot N" in every text here.
 */

/** @typedef {'idle' | 'loading' | 'clipboard' | 'copied' | 'failed'} ChipState */
/** What a copy writes: a tile (its 0-based index) or the full image. @typedef {number | 'full'} CopyTarget */
/** Why a copy was asked for. 'focus': the window got the focus again. @typedef {'key' | 'click' | 'focus'} CopySource */

/**
 * @typedef {Object} Chip
 * @property {ChipState} state
 * @property {boolean} done    This screenshot was on the clipboard at least once.
 * @property {string} reason   The reason of the last failure ('' when the state is not 'failed').
 */

/** The default keys of the two commands, as the texts below write them. */
export const DEFAULT_KEYS = Object.freeze({ start: 'Alt+Shift+S', insert: 'Alt+Shift+V' });

/**
 * The keys of the two commands as the browser has them now, in one piece ("Alt+Shift+S", or
 * "⌃⇧S" on a Mac). An empty string: the command has no key.
 * @typedef {{ start: string, insert: string }} KeyTexts
 */

// ---------------------------------------------------------------------------------------------
// Texts
// ---------------------------------------------------------------------------------------------

/**
 * "This capture has expired. Capture again with Alt+Shift+S." with the real key.
 * @param {KeyTexts} keys
 * @returns {string}
 */
export function expiredText(keys) {
  return keys.start === ''
    ? 'This capture has expired. Capture again.'
    : `This capture has expired. Capture again with ${keys.start}.`;
}

/**
 * What the page says when it opens for a capture that a newer one replaced.
 * @param {KeyTexts} keys
 * @returns {string}
 */
export function replacedPageText(keys) {
  return keys.insert === ''
    ? 'A newer capture replaced this one. Open it from its toast.'
    : `A newer capture replaced this one. Open it from its toast, or press ${keys.insert} in a tab.`;
}

/** The page cannot show a capture whose summary has no tile plan. */
export const NO_PLAN_TEXT = 'This capture cannot be shown. Capture again.';

/**
 * The reason of a failed copy (docs/contracts.md section 8: one sentence each).
 * @param {{ code?: string, message?: string }} failure  `code`: the error code of a reply
 *   (E_CAPTURE_EXPIRED, ...). `message`: the reply's text, shown only for "too large".
 * @param {CopyTarget} target
 * @param {KeyTexts} keys
 * @returns {string}
 */
export function copyFailureReason(failure, target, keys) {
  if (failure.code === 'E_CAPTURE_EXPIRED') return expiredText(keys);
  if (failure.code === 'E_CAPTURE_REPLACED') return 'A newer capture replaced this one.';
  if (failure.code === 'E_SESSION_TOO_LARGE' && failure.message) return failure.message;
  return target === 'full'
    ? 'Could not copy the full image. Try again.'
    : `Could not copy screenshot ${target + 1}. Try again.`;
}

/**
 * The accessible name of a chip (docs/contracts.md section 8). On this page no paste can be seen,
 * so "done" reads "copied".
 * @param {number} index  0-based.
 * @param {Chip} chip
 * @returns {string}
 */
export function chipName(index, chip) {
  const n = index + 1;
  switch (chip.state) {
    case 'loading':
      return `Copying screenshot ${n}`;
    case 'clipboard':
      return `Screenshot ${n} is on the clipboard`;
    case 'copied':
      return `Screenshot ${n} copied`;
    case 'failed':
      return `Screenshot ${n} was not copied: ${chip.reason}`;
    default:
      return `Copy screenshot ${n}`;
  }
}

// ---------------------------------------------------------------------------------------------
// Chips
// ---------------------------------------------------------------------------------------------

/**
 * The state of the chips. Exactly one screenshot can be on the clipboard; a copy of the full
 * image takes its place. `last` is the screenshot that was copied last: "next" and "previous"
 * count from it, so a second press of Space while a copy is on its way asks for the same one and
 * never skips a screenshot.
 * @param {number} count  Number of screenshots, at least 1.
 */
export function createTray(count) {
  if (!Number.isSafeInteger(count) || count < 1) throw new RangeError('count must be at least 1');
  /** @type {Chip[]} */
  const chips = Array.from({ length: count }, () => ({ state: 'idle', done: false, reason: '' }));
  let onClipboard = -1;
  let fullOnClipboard = false;
  let last = -1;
  /** @type {{ index: number, reason: string } | null} */
  let lastFailure = null;

  /** @param {number} i */
  const check = (i) => {
    if (!Number.isSafeInteger(i) || i < 0 || i >= count) throw new RangeError(`no screenshot ${i}`);
    return /** @type {Chip} */ (chips[i]);
  };
  /** The state a chip has when nothing is on its way for it. @param {number} i */
  const restingState = (i) =>
    i === onClipboard ? 'clipboard' : /** @type {Chip} */ (chips[i]).done ? 'copied' : 'idle';

  return {
    count,
    /** @param {number} i @returns {Readonly<Chip>} */
    chip: (i) => ({ ...check(i) }),
    get onClipboard() {
      return onClipboard;
    },
    get fullOnClipboard() {
      return fullOnClipboard;
    },
    get last() {
      return last;
    },
    get lastFailure() {
      return lastFailure;
    },
    /** True when every screenshot was on the clipboard once. */
    allDone: () => chips.every((c) => c.done),
    /** A copy of screenshot i is on its way. @param {number} i */
    loading(i) {
      const chip = check(i);
      chip.state = 'loading';
      chip.reason = '';
    },
    /** Screenshot i is on the clipboard now. @param {number} i */
    copied(i) {
      const chip = check(i);
      if (onClipboard >= 0 && onClipboard !== i) {
        const before = /** @type {Chip} */ (chips[onClipboard]);
        if (before.state === 'clipboard') before.state = 'copied';
      }
      chip.state = 'clipboard';
      chip.done = true;
      chip.reason = '';
      onClipboard = i;
      fullOnClipboard = false;
      last = i;
      lastFailure = null;
    },
    /** The copy of screenshot i failed. The clipboard did not change. @param {number} i @param {string} reason */
    failed(i, reason) {
      const chip = check(i);
      chip.state = 'failed';
      chip.reason = reason;
      lastFailure = { index: i, reason };
    },
    /** The copy of screenshot i was dropped (a newer one took its place). @param {number} i */
    cancelled(i) {
      const chip = check(i);
      if (chip.state === 'loading') chip.state = restingState(i);
    },
    /** The full image is on the clipboard now: no screenshot is. */
    fullCopied() {
      if (onClipboard >= 0) {
        const before = /** @type {Chip} */ (chips[onClipboard]);
        if (before.state === 'clipboard') before.state = 'copied';
      }
      onClipboard = -1;
      fullOnClipboard = true;
      lastFailure = null;
    },
    /** The screenshot that "next" copies: after the last one copied, or the first. -1 after the end. */
    next: () => (last + 1 < count ? last + 1 : -1),
    /** The screenshot that "previous" copies. -1 when there is none. */
    previous: () => (last > 0 ? last - 1 : -1),
  };
}

/** @typedef {ReturnType<typeof createTray>} Tray */

// ---------------------------------------------------------------------------------------------
// The line under the chips
// ---------------------------------------------------------------------------------------------

/**
 * @typedef {Object} LineInput
 * @property {CopyTarget | null} pending   What is on its way to the clipboard, if anything.
 * @property {CopySource | null} lastSource  How the copy that is on the clipboard was asked for.
 * @property {boolean} copyOnReturn  The next screenshot is copied when the window gets the focus
 *   again (the setting is on, the browser allows it, and a screenshot was copied here).
 * @property {string} [notice]  A short message that replaces the line until the next copy
 *   ("All 12 copied." after Space at the end).
 */

/**
 * The line under the chips: what is on the clipboard and what the next key press does.
 * @param {Tray} tray
 * @param {LineInput} input
 * @returns {string}
 */
export function nextStepLine(tray, input) {
  const { count } = tray;
  if (input.pending === 'full') return 'Copying the full image…';
  if (typeof input.pending === 'number') return `Copying screenshot ${input.pending + 1}…`;
  if (input.notice) return input.notice;

  const failure = tray.lastFailure;
  if (failure) {
    const retry = tray.next() === failure.index ? ' Press Space to try again.' : '';
    return `Screenshot ${failure.index + 1} was not copied: ${failure.reason}${retry}`;
  }
  const next = tray.next();
  if (tray.fullOnClipboard) {
    return next >= 0
      ? `The full image is on the clipboard. Press Space for screenshot ${next + 1}.`
      : 'The full image is on the clipboard.';
  }
  const k = tray.onClipboard;
  if (k >= 0) {
    const n = k + 1;
    const head =
      input.lastSource === 'focus'
        ? `Screenshot ${n} is on the clipboard: copied when you came back.`
        : `Screenshot ${n} is on the clipboard.`;
    if (next < 0) {
      return tray.allDone() ? `${head} All ${count} copied.` : `${head} It is the last one.`;
    }
    return input.copyOnReturn
      ? `${head} Paste it; screenshot ${next + 1} is copied when you come back.`
      : `${head} Paste it, then press Space for ${next + 1}.`;
  }
  if (next < 0) return `All ${count} copied.`;
  return count === 1 ? 'Press Space to copy the screenshot.' : `Press Space to copy screenshot ${next + 1}.`;
}

/**
 * What the page says when Space (or →) is pressed after the last screenshot.
 * @param {Tray} tray
 * @returns {string}
 */
export function pastEndNotice(tray) {
  return tray.allDone()
    ? `All ${tray.count} copied.`
    : `Screenshot ${tray.count} is the last one. Press a number to copy another.`;
}

/**
 * The document title. In the small window it is what the switcher of the system (Alt+Tab) shows,
 * so it says which screenshot is on the clipboard: "Spool · 3 of 12".
 * @param {Tray} tray
 * @param {{ window: boolean, title: string }} input  `title`: the title of the captured page.
 * @returns {string}
 */
export function documentTitle(tray, { window, title }) {
  const k = tray.onClipboard;
  if (window) {
    if (k >= 0) return `Spool · ${k + 1} of ${tray.count}`;
    if (tray.fullOnClipboard) return 'Spool · full image';
    return `Spool · ${tray.count} ${tray.count === 1 ? 'screenshot' : 'screenshots'}`;
  }
  const prefix = k >= 0 ? `${k + 1} of ${tray.count} · ` : '';
  return `${prefix}${title || 'Capture'} - Spool`;
}

// ---------------------------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------------------------

/**
 * Where the focus is when a key is pressed. 'form': a text field, a check box, a list (the key is
 * theirs). 'button': a button or link that is not a chip. 'chip': a chip. 'tab': a tab of the
 * output switch (the arrows are its keys). 'other': anything else.
 * @typedef {'form' | 'button' | 'chip' | 'tab' | 'other'} FocusKind
 */

/**
 * @typedef {{ type: 'copy', index: number } | { type: 'next' } | { type: 'previous' } |
 *   { type: 'full' } | { type: 'save' } | { type: 'close' }} KeyAction
 */

/**
 * What a key press does on the capture page. Null: the page leaves the key alone.
 *
 * - `1`…`9` copy that screenshot, `0` copies screenshot 10.
 * - Space and Enter copy the next one, except on a button or a chip, where they press it (the
 *   page moves the focus to the next chip after a copy, so pressing it is the same thing).
 * - `→` copies the next one, `←` the previous one (not on the output tabs).
 * - `F` copies the full image, `S` saves, `Esc` closes the small window.
 * No key acts with Ctrl, Alt, Shift or Meta held, while a text is being composed, or when the key
 * repeats. Nothing acts while the focus is in a form control.
 * @param {{ key: string, ctrlKey?: boolean, altKey?: boolean, shiftKey?: boolean,
 *   metaKey?: boolean, repeat?: boolean, isComposing?: boolean }} event
 * @param {FocusKind} focus
 * @param {{ window: boolean }} view
 * @returns {KeyAction | null}
 */
export function keyAction(event, focus, view) {
  if (event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return null;
  if (event.repeat || event.isComposing || focus === 'form') return null;
  const key = event.key;
  if (/^[0-9]$/.test(key)) {
    const digit = Number(key);
    return { type: 'copy', index: digit === 0 ? 9 : digit - 1 };
  }
  switch (key) {
    case ' ':
    case 'Enter':
      return focus === 'other' ? { type: 'next' } : null;
    case 'ArrowRight':
      return focus === 'tab' ? null : { type: 'next' };
    case 'ArrowLeft':
      return focus === 'tab' ? null : { type: 'previous' };
    case 'f':
    case 'F':
      return { type: 'full' };
    case 's':
    case 'S':
      return { type: 'save' };
    case 'Escape':
      return view.window ? { type: 'close' } : null;
    default:
      return null;
  }
}

/**
 * @typedef {{ type: 'copy', target: CopyTarget } | { type: 'notice', text: string } |
 *   { type: 'save' } | { type: 'close' }} TrayStep
 */

/**
 * What a key action does with the tray as it is now. Null: nothing (a digit for a screenshot that
 * does not exist, ← at the first one).
 * @param {KeyAction} action
 * @param {Tray} tray
 * @param {{ blocksNext: boolean }} context  `blocksNext`: a return
 *   just copied the next screenshot (see createReturnCopier), so "next" would skip it.
 * @returns {TrayStep | null}
 */
export function planAction(action, tray, { blocksNext }) {
  switch (action.type) {
    case 'copy':
      return action.index < tray.count ? { type: 'copy', target: action.index } : null;
    case 'next': {
      if (blocksNext && tray.onClipboard >= 0) return { type: 'notice', text: alreadyCopiedText(tray.onClipboard) };
      const next = tray.next();
      return next < 0 ? { type: 'notice', text: pastEndNotice(tray) } : { type: 'copy', target: next };
    }
    case 'previous': {
      const previous = tray.previous();
      return previous < 0 ? null : { type: 'copy', target: previous };
    }
    case 'full':
      return { type: 'copy', target: 'full' };
    case 'save':
      return { type: 'save' };
    case 'close':
      return { type: 'close' };
    default:
      return null;
  }
}

/**
 * @param {number} index  The screenshot on the clipboard, 0-based.
 * @returns {string}
 */
export function alreadyCopiedText(index) {
  return `Screenshot ${index + 1} is already on the clipboard. Paste it first.`;
}

// ---------------------------------------------------------------------------------------------
// The clipboard queue
// ---------------------------------------------------------------------------------------------

/** The reason a dropped copy rejects with. */
export const CANCELLED = Object.freeze({ name: 'SpoolCancelled', message: 'A newer copy took its place.' });

/**
 * @typedef {{ type: 'start' | 'queued' | 'copied' | 'cancelled', target: CopyTarget, source: CopySource } |
 *   { type: 'failed', target: CopyTarget, source: CopySource, error: unknown }} QueueEvent
 */

/**
 * One queue for every clipboard write of the page, so the clipboard and the chips always agree.
 *
 * - The first request starts at once: `write` is called in the same turn, so the key press or
 *   click that asked for it is still fresh. `write` gets a promise of the image; `load` gives it
 *   (at once for a loaded screenshot, later for one that is still loading).
 * - A request while a copy is on its way supersedes: a copy that still waits for its image is
 *   dropped (its image promise rejects with CANCELLED, so the browser writes nothing), and the
 *   newest request waits for the running write to end. Only the newest waiting request is kept.
 * - A request for what is already on its way does nothing.
 * @param {{ write: (image: Promise<Blob>) => Promise<unknown>,
 *   load: (target: CopyTarget) => Promise<Blob>, onEvent: (event: QueueEvent) => void }} deps
 */
export function createCopyQueue({ write, load, onEvent }) {
  /** @type {{ target: CopyTarget, source: CopySource, cancelled: boolean, writing: boolean, cancel: () => void } | null} */
  let current = null;
  /** @type {{ target: CopyTarget, source: CopySource } | null} */
  let waiting = null;

  /** @param {CopyTarget} target @param {CopySource} source */
  function start(target, source) {
    /** @type {(reason: unknown) => void} */
    let reject = () => {};
    const job = {
      target,
      source,
      cancelled: false,
      writing: false,
      cancel: () => {
        job.cancelled = true;
        reject(CANCELLED);
      },
    };
    current = job;
    /** @type {Promise<Blob>} */
    const image = new Promise((resolve, rejectImage) => {
      reject = rejectImage;
      Promise.resolve()
        .then(() => load(target))
        .then(
          (blob) => {
            if (job.cancelled) return;
            job.writing = true;
            resolve(blob);
          },
          rejectImage,
        );
    });
    image.catch(() => {});
    onEvent({ type: 'start', target, source });
    /** @type {Promise<unknown>} */
    let written;
    try {
      written = Promise.resolve(write(image));
    } catch (error) {
      written = Promise.reject(error);
    }
    written.then(
      () => finish(job, null),
      (error) => finish(job, error ?? new Error('The copy failed.')),
    );
  }

  /** @param {NonNullable<typeof current>} job @param {unknown} error */
  function finish(job, error) {
    if (current === job) current = null;
    if (job.cancelled) onEvent({ type: 'cancelled', target: job.target, source: job.source });
    else if (error) onEvent({ type: 'failed', target: job.target, source: job.source, error });
    else onEvent({ type: 'copied', target: job.target, source: job.source });
    const next = waiting;
    waiting = null;
    if (next) start(next.target, next.source);
  }

  return {
    /**
     * @param {CopyTarget} target
     * @param {CopySource} source
     * @returns {'started' | 'queued' | 'same'}
     */
    request(target, source) {
      if (current && !current.cancelled && current.target === target) return 'same';
      if (waiting && waiting.target === target) return 'same';
      if (!current) {
        start(target, source);
        return 'started';
      }
      if (!current.writing && !current.cancelled) current.cancel();
      const dropped = waiting;
      waiting = { target, source };
      if (dropped) onEvent({ type: 'cancelled', target: dropped.target, source: dropped.source });
      onEvent({ type: 'queued', target, source });
      return 'queued';
    },
    /** What is on its way: the waiting request, else the running one. Null when idle. */
    pending() {
      if (waiting) return waiting.target;
      return current && !current.cancelled ? current.target : null;
    },
    busy: () => current !== null || waiting !== null,
  };
}

// ---------------------------------------------------------------------------------------------
// Copy when I come back
// ---------------------------------------------------------------------------------------------

/**
 * How long after a copy on return a "next" key does nothing (ms). Someone who comes back and
 * presses Space out of habit means the screenshot that is now on the clipboard, not the one after.
 */
export const RETURN_GUARD_MS = 1500;

/**
 * "Copy the next one when I come back" (`Settings.copyOnFocus`). The window must have lost the
 * focus first (blur, or hidden), and the user must have copied a screenshot here (that arms it).
 * The focus and the visibility event of one return give one copy. A write that the browser
 * refuses while the page has the focus turns the feature off for this page: there is no retry.
 * @param {{ enabled: boolean }} options
 */
export function createReturnCopier({ enabled }) {
  let on = enabled;
  let armed = false;
  let refused = false;
  let away = false;
  let held = false;
  let guardUntil = 0;

  return {
    get enabled() {
      return on;
    },
    get armed() {
      return armed;
    },
    get refused() {
      return refused;
    },
    /** The setting changed. @param {boolean} value */
    setEnabled(value) {
      on = value;
    },
    /** True when a return would copy (the line says so). */
    willCopy: () => on && armed && !refused,
    /** A screenshot was copied here (by a key or a click). */
    arm() {
      armed = true;
    },
    /** This page hands over to another Spool page (the small window): it stops copying on return. */
    disarm() {
      armed = false;
    },
    /** While true (a save asks for the folder permission), leaving and coming back count for nothing. @param {boolean} value */
    hold(value) {
      held = value;
      away = false;
    },
    /** The window lost the focus or was hidden. */
    left() {
      if (!held) away = true;
    },
    /**
     * The window got the focus, or became visible.
     * @param {{ hasFocus: boolean }} page  `document.hasFocus()` now. A window that becomes
     *   visible without the focus (it was uncovered) is not a return.
     * @returns {boolean}  True: copy the next screenshot now.
     */
    returned({ hasFocus }) {
      if (held || !away || !hasFocus) return false;
      away = false;
      return on && armed && !refused;
    },
    /** A return started a copy now. @param {number} now  Date.now(). */
    copiedOnReturn(now) {
      guardUntil = now + RETURN_GUARD_MS;
    },
    /** True while a "next" key would skip the screenshot that a return just copied. @param {number} now */
    blocksNext: (now) => now < guardUntil,
    /**
     * A copy that a return started failed.
     * @param {{ name?: string }} error
     * @param {{ hasFocus: boolean }} page
     * @returns {boolean}  True when the browser refused the write: the feature is now off.
     */
    failed(error, { hasFocus }) {
      guardUntil = 0;
      if (error?.name === 'NotAllowedError' && hasFocus) {
        refused = true;
        return true;
      }
      // The window lost the focus again before the write: the next return tries again.
      if (!hasFocus) away = true;
      return false;
    },
  };
}

/** @typedef {ReturnType<typeof createReturnCopier>} ReturnCopier */

/**
 * The screenshot to copy now that the window got the focus back, or -1 for none: not armed, the
 * setting is off, the browser refused before, it was no real return, or the last screenshot was
 * copied already (it stops after the last one).
 * @param {ReturnCopier} copier
 * @param {Tray} tray
 * @param {{ hasFocus: boolean, now: number }} page
 * @returns {number}
 */
export function returnCopyTarget(copier, tray, { hasFocus, now }) {
  if (!copier.returned({ hasFocus })) return -1;
  const next = tray.next();
  if (next < 0) return -1;
  copier.copiedOnReturn(now);
  return next;
}
