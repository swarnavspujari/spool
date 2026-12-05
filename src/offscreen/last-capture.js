// @ts-check
/**
 * The last finished capture (docs/contracts.md 7.6): its outputs (the tile PNGs, the full PNG and
 * the summary), kept in the memory of the offscreen document for the toast, the shelf and the
 * result page. One capture at a time. A new capture replaces it.
 *
 * The outputs are `Blob`s. The browser owns Blob storage, like the slices of a session: the
 * extension writes nothing to any storage here (see "Memory" in docs/contracts.md section 4).
 *
 * It ends: when `set` replaces it, when `clear` is called (the next capture starts to finalize, or
 * a new frame needs the memory), and `ttlMs` after `set`. Reading does not extend the time.
 *
 * Why it ended is remembered for the last few captures (`MAX_ENDED`, ids only): 'replaced' when a
 * newer capture took its place, 'expired' for the time limit or memory pressure. `require` then
 * says E_CAPTURE_REPLACED or E_CAPTURE_EXPIRED instead of E_SESSION_NOT_FOUND, so a toast or a
 * card can tell the user what happened. A `clear()` without a reason forgets the capture.
 *
 * Document binding (docs/contracts.md 7.4): an entry may carry the `documentId` of the page that
 * finished it. A request that names another document of the same tab gets the same error as a
 * request of another tab. No document recorded, or none asked: no check (the capture page reads
 * by session ID only).
 *
 * No browser dependency: time goes through `setTimer` and `clearTimer`, so tests run in Node.
 */

import { LAST_CAPTURE_TTL_MS } from '../shared/constants.js';
import { ERR, SpoolError } from '../shared/protocol.js';

/** @typedef {import('../shared/types.js').FinishSummary} FinishSummary */

/**
 * @typedef {Object} LastCaptureEntry
 * @property {string} sessionId
 * @property {number} tabId        The tab of the page agent that finished the capture.
 * @property {string} [documentId] The document of that page agent. Missing: not checked.
 * @property {FinishSummary} summary
 * @property {Blob[]} tiles        Tile PNGs by tile index. Entry 0 may be the same Blob as `full`.
 * @property {Blob | null} full    The full PNG, or null when it could not be built.
 */

/** Why a capture ended: a newer one took its place, or its time (or the memory) ran out. */
/** @typedef {'replaced' | 'expired'} EndReason */

/**
 * @typedef {Object} LastCaptureOptions
 * @property {(fn: () => void, ms: number) => unknown} [setTimer]   Default: setTimeout.
 * @property {(handle: unknown) => void} [clearTimer]               Default: clearTimeout.
 * @property {number} [ttlMs]                                       Default: LAST_CAPTURE_TTL_MS.
 * @property {() => void} [onChange]  Called after the capture was set or ended (a failing callback
 *                                    is ignored).
 * @property {(sessionId: string, tabId: number) => string | undefined} [documentOf]  The document
 *   that owns a session, for an entry that `set` gets without `documentId` (finalize does not know
 *   it; the session store does). Default: none.
 */

/** Captures whose end reason is remembered. */
export const MAX_ENDED = 4;

const MSG_NONE = 'This capture has ended. Start a new capture.';
const MSG_REPLACED = 'A newer capture replaced this one.';
const MSG_EXPIRED = 'This capture has expired. Capture again.';
const MSG_UNKNOWN_PART = 'Unknown part.';
const MSG_NO_FULL = 'The full image could not be built. Use the AI screenshots.';
const MSG_FULL_TOO_LARGE = 'This image is too large to copy. Use the AI screenshots.';
const MSG_TILE_TOO_LARGE = 'This screenshot is too large to copy.';

/**
 * @param {LastCaptureOptions} [options]
 */
export function createLastCapture(options = {}) {
  const {
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = (handle) => clearTimeout(/** @type {ReturnType<typeof setTimeout>} */ (handle)),
    ttlMs = LAST_CAPTURE_TTL_MS,
    onChange = () => {},
    documentOf = () => undefined,
  } = options;

  /** @type {LastCaptureEntry | null} */
  let entry = null;
  /** @type {{ handle: unknown } | null} */
  let timer = null;
  /**
   * The captures that ended, newest last, at most MAX_ENDED. Ids, tabs and documents only.
   * @type {{ sessionId: string, tabId: number, documentId: string | undefined, reason: EndReason }[]}
   */
  const ended = [];

  /**
   * Remembers why the current capture ends. Call before it is dropped.
   * @param {EndReason} reason
   */
  function remember(reason) {
    if (entry === null) return;
    const { sessionId, tabId, documentId } = entry;
    const at = ended.findIndex((e) => e.sessionId === sessionId);
    if (at >= 0) ended.splice(at, 1);
    ended.push({ sessionId, tabId, documentId, reason });
    while (ended.length > MAX_ENDED) ended.shift();
  }

  /**
   * @param {string | undefined} recorded
   * @param {string | undefined} asked
   */
  function sameDocument(recorded, asked) {
    return recorded === undefined || asked === undefined || recorded === asked;
  }

  function changed() {
    try {
      onChange();
    } catch {
      // A failing callback must not break the capture.
    }
  }

  function stopTimer() {
    if (timer === null) return;
    clearTimer(timer.handle);
    timer = null;
  }

  /** Drops the capture without a callback. @returns {boolean} True when one existed. */
  function drop() {
    stopTimer();
    const had = entry !== null;
    entry = null;
    return had;
  }

  return Object.freeze({
    /**
     * Keeps `next` as the last capture and ends the one before. Starts the time limit.
     * @param {LastCaptureEntry} next
     */
    set(next) {
      remember('replaced');
      drop();
      const documentId = next.documentId ?? documentOf(next.sessionId, next.tabId);
      entry = documentId === undefined ? next : { ...next, documentId };
      // An id that ended once and is set again (a retry) is current, not ended.
      const at = ended.findIndex((e) => e.sessionId === next.sessionId);
      if (at >= 0) ended.splice(at, 1);
      /** @type {{ handle: unknown }} */
      const t = { handle: null };
      t.handle = setTimer(() => {
        // A timer that was replaced or stopped does nothing, also if it had already fired.
        if (timer !== t) return;
        remember('expired');
        if (drop()) changed();
      }, ttlMs);
      timer = t;
      changed();
    },

    /**
     * Ends the last capture. Does nothing when there is none.
     * @param {EndReason} [reason]  'replaced' (a newer capture takes its place) or 'expired' (memory
     *   pressure). Without one the capture is forgotten: `require` says E_SESSION_NOT_FOUND.
     */
    clear(reason) {
      if (reason !== undefined) remember(reason);
      if (drop()) changed();
    },

    /**
     * Why a capture of this session ended, when it is one of the last MAX_ENDED. Null for the
     * current capture and for an id that is not remembered.
     * @param {string} sessionId
     * @returns {EndReason | null}
     */
    reasonOf(sessionId) {
      return ended.find((e) => e.sessionId === sessionId)?.reason ?? null;
    },

    /** Replaces the summary of the current capture (the save step finished). @param {FinishSummary} summary */
    setSummary(summary) {
      if (entry !== null && entry.summary.sessionId === summary.sessionId) entry.summary = summary;
    },

    /** @returns {boolean} */
    has() {
      return entry !== null;
    },

    /** @returns {LastCaptureEntry | null} The last capture of any session, for the shelf. */
    latest() {
      return entry;
    },

    /**
     * The last capture when it is the capture of this session (and of this tab, when `tabId` is
     * given, and of this document, when `documentId` is given and one is recorded).
     * A capture of this session that ended gives E_CAPTURE_REPLACED or E_CAPTURE_EXPIRED; any other
     * case E_SESSION_NOT_FOUND. A session of another tab or document looks like an unknown one,
     * also when it ended: the reason is told only to the tab (and document) that owned it.
     * @param {string} sessionId
     * @param {number} [tabId]
     * @param {string} [documentId]
     * @returns {LastCaptureEntry}
     */
    require(sessionId, tabId, documentId) {
      if (entry !== null && entry.sessionId === sessionId) {
        if ((tabId === undefined || entry.tabId === tabId) && sameDocument(entry.documentId, documentId)) {
          return entry;
        }
        throw new SpoolError(ERR.SESSION_NOT_FOUND, MSG_NONE);
      }
      const gone = ended.find((e) => e.sessionId === sessionId);
      if (
        gone !== undefined &&
        (tabId === undefined || gone.tabId === tabId) &&
        sameDocument(gone.documentId, documentId)
      ) {
        if (gone.reason === 'replaced') throw new SpoolError(ERR.CAPTURE_REPLACED, MSG_REPLACED);
        throw new SpoolError(ERR.CAPTURE_EXPIRED, MSG_EXPIRED);
      }
      throw new SpoolError(ERR.SESSION_NOT_FOUND, MSG_NONE);
    },

    /**
     * Bytes that the outputs hold. A Blob that is in the list twice counts once.
     * @returns {number}
     */
    bytes() {
      if (entry === null) return 0;
      const blobs = new Set(entry.tiles);
      if (entry.full !== null) blobs.add(entry.full);
      let total = 0;
      for (const blob of blobs) total += blob.size;
      return total;
    },
  });
}

/**
 * The Blob of one output: a tile by index, or the full image. Fails with E_BAD_MESSAGE for a tile
 * that does not exist, E_INTERNAL when the full image was not built, and E_SESSION_TOO_LARGE when
 * the Blob is over `maxBytes` (it cannot travel in one message).
 * @param {LastCaptureEntry} entry
 * @param {number | 'full'} item
 * @param {number} maxBytes
 * @returns {Blob}
 */
export function pickOutput(entry, item, maxBytes) {
  if (item === 'full') {
    if (entry.full === null) throw new SpoolError(ERR.INTERNAL, MSG_NO_FULL);
    if (entry.full.size > maxBytes) throw new SpoolError(ERR.SESSION_TOO_LARGE, MSG_FULL_TOO_LARGE);
    return entry.full;
  }
  const tile = Number.isSafeInteger(item) ? entry.tiles[item] : undefined;
  if (tile === undefined) throw new SpoolError(ERR.BAD_MESSAGE, MSG_UNKNOWN_PART);
  if (tile.size > maxBytes) throw new SpoolError(ERR.SESSION_TOO_LARGE, MSG_TILE_TOO_LARGE);
  return tile;
}
