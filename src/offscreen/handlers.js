// @ts-check
/**
 * Message handlers of the offscreen document (docs/contracts.md sections 3 and 7). A handler gets a
 * message that already passed routeCheck(), so its fields are valid. It returns the reply data and
 * throws SpoolError for expected failures. The wiring (listeners, replies) is in offscreen.js.
 *
 * Who may ask what is decided in the protocol (`from` of each type) and here:
 * - A request of the worker for a session carries the `tabId` and the `documentId` that the
 *   worker read from the sender. The session store and the last capture answer only when the
 *   session, its tab and its document are the ones asked. Another document of the same tab (the
 *   tab went to another page) gets the same error as another tab.
 * - A shelf request carries a token, the tab and the document of the sender: the token must
 *   belong to that tab and document, and it serves only the capture that was the last one when it
 *   was granted.
 * - The capture page reads (and saves) the last capture by its session ID.
 */

import { MAX_TRANSFER_BYTES } from '../shared/constants.js';
import { ERR, MSG, SpoolError } from '../shared/protocol.js';
import { blobToBase64Text } from '../render/util.js';
import { pickOutput } from './last-capture.js';

/** @typedef {import('../shared/types.js').SaveInfo} SaveInfo */
/** @typedef {import('../shared/types.js').SaveItem} SaveItem */
/** @typedef {import('./last-capture.js').LastCaptureEntry} LastCaptureEntry */

const MSG_NOTHING_YET = 'Nothing to paste yet. Press Alt+Shift+S to spool a page.';
const MSG_NEWER_CAPTURE = 'A newer capture exists. Press Alt+Shift+V again.';
const MSG_EXPIRED_HERE = 'This capture has expired here. Press Alt+Shift+V again.';
const MSG_NOT_FOUND = 'Capture not found. Start a new capture.';
const MSG_SAVE_FAILED = 'Could not save the files.';

/**
 * @typedef {Object} OffscreenHandlerDeps
 * @property {ReturnType<typeof import('./session-store.js').createSessionStore>} store
 * @property {ReturnType<typeof import('./last-capture.js').createLastCapture>} last
 * @property {ReturnType<typeof import('./shelf-tokens.js').createShelfTokens>} tokens
 * @property {ReturnType<typeof import('./finalize.js').createFinalizer>} finalizer
 * @property {Pick<ReturnType<typeof import('./save.js').createSaver>, 'save'>} [saver]  For
 *   `offscreen/save-output` and `offscreen/last-save`. Missing: those fail with E_INTERNAL.
 * @property {number} [maxTransferBytes]  Default: MAX_TRANSFER_BYTES.
 * @property {(blob: Blob) => Promise<string>} [blobToBase64]  Default: base64 without a prefix.
 */

/**
 * The save settings of a save request.
 * @typedef {{ saveTiles: boolean, saveFull: boolean, folderName: string }} SaveSettings
 */

/**
 * The save settings of a checked message.
 * @param {Record<string, any>} m
 * @returns {SaveSettings}
 */
function settingsOf(m) {
  return { saveTiles: m.saveTiles, saveFull: m.saveFull, folderName: m.folderName };
}

/**
 * True when `save` says that every file of the capture was written (nothing to do again).
 * @param {SaveInfo} save
 */
function savedCompletely(save) {
  return save.location !== 'none' && save.error === undefined;
}

/**
 * @param {OffscreenHandlerDeps} deps
 * @returns {(type: string, m: Record<string, any>) => Promise<Record<string, unknown>>}
 */
export function createOffscreenHandler(deps) {
  const { store, last, tokens, finalizer, saver } = deps;
  const maxTransferBytes = deps.maxTransferBytes ?? MAX_TRANSFER_BYTES;
  const toBase64 = deps.blobToBase64 ?? blobToBase64Text;

  /**
   * Saves of every file that run now, by session ID: a second request joins the running one.
   * @type {Map<string, Promise<SaveInfo>>}
   */
  const savesInFlight = new Map();

  /**
   * @param {LastCaptureEntry} entry
   * @param {number | 'full'} item
   * @returns {Promise<{ pngBase64: string }>}
   */
  async function outputOf(entry, item) {
    return { pngBase64: await toBase64(pickOutput(entry, item, maxTransferBytes)) };
  }

  /**
   * The capture that a shelf token may read: the one that was the last capture when the token was
   * granted, and only while it still is. A newer capture took its place: E_CAPTURE_REPLACED. It
   * ended (time, memory): E_CAPTURE_EXPIRED. The token is unknown: E_SESSION_NOT_FOUND; it ran out
   * of time: E_CAPTURE_EXPIRED; it is of another tab or document: E_FORBIDDEN_SENDER. A token that
   * was granted with no capture serves nothing: null while there is still none.
   * @param {string} token
   * @param {number} tabId
   * @param {string} documentId
   * @returns {LastCaptureEntry | null}
   */
  function shelfCapture(token, tabId, documentId) {
    const bound = tokens.check(token, tabId, documentId);
    const entry = last.latest();
    if (bound === null) {
      if (entry === null) return null;
      throw new SpoolError(ERR.CAPTURE_REPLACED, MSG_NEWER_CAPTURE);
    }
    if (entry !== null && entry.sessionId === bound) return entry;
    if (entry !== null || last.reasonOf(bound) === 'replaced') {
      throw new SpoolError(ERR.CAPTURE_REPLACED, MSG_NEWER_CAPTURE);
    }
    throw new SpoolError(ERR.CAPTURE_EXPIRED, MSG_EXPIRED_HERE);
  }

  /**
   * Refuses a finalize from another document of the tab that owns the session (or the capture
   * that the session became). The finalizer checks the tab and the session itself.
   * @param {string} sessionId
   * @param {number} tabId
   * @param {string} documentId
   */
  function requireFinalizeOwner(sessionId, tabId, documentId) {
    if (last.latest()?.sessionId === sessionId) {
      last.require(sessionId, tabId, documentId);
      return;
    }
    if (store.stateOf(sessionId, tabId) !== null && store.stateOf(sessionId, tabId, documentId) === null) {
      throw new SpoolError(ERR.SESSION_NOT_FOUND, MSG_NOT_FOUND);
    }
  }

  /**
   * Runs the saver on one output of the last capture.
   * @param {LastCaptureEntry} entry
   * @param {SaveSettings} settings
   * @param {'full' | number} [only]
   * @returns {Promise<SaveInfo>}
   */
  async function runSaver(entry, settings, only) {
    if (saver === undefined) throw new SpoolError(ERR.INTERNAL, MSG_SAVE_FAILED);
    const { summary } = entry;
    const { save } = await saver.save({
      date: new Date(summary.createdAt),
      title: summary.title,
      tileCount: summary.tileCount,
      fitsOneImage: summary.fitsOneImage,
      tiles: entry.tiles,
      full: entry.full,
      ...(only === undefined ? {} : { only }),
      captureId: entry.sessionId,
      saveTiles: settings.saveTiles,
      saveFull: settings.saveFull,
      folderName: settings.folderName,
    });
    return save;
  }

  /**
   * A save of the last capture that the user asked for (`page/save` through the worker, or the
   * capture page). Every file ('all'): when the summary says that every file was written already,
   * that answer comes back and nothing is written again; else the saver runs (one at a time per
   * capture) and the summary keeps the result. One item: it is saved, and the summary does not
   * change.
   * @param {LastCaptureEntry} entry
   * @param {SaveItem} item
   * @param {SaveSettings} settings
   * @returns {Promise<SaveInfo>}
   */
  function saveLast(entry, item, settings) {
    if (item !== 'all') return runSaver(entry, settings, item);
    if (savedCompletely(entry.summary.save)) return Promise.resolve(entry.summary.save);
    const running = savesInFlight.get(entry.sessionId);
    if (running !== undefined) return running;
    const task = runSaver(entry, settings).then((save) => {
      const current = last.latest();
      // The capture may have ended meanwhile: then there is no summary to update.
      if (current !== null && current.sessionId === entry.sessionId) {
        last.setSummary({ ...current.summary, save });
      }
      return save;
    });
    const tracked = task.finally(() => {
      if (savesInFlight.get(entry.sessionId) === tracked) savesInFlight.delete(entry.sessionId);
    });
    savesInFlight.set(entry.sessionId, tracked);
    return tracked;
  }

  return async function handle(type, m) {
    switch (type) {
      case MSG.OFF_SESSION_OPEN:
        store.open(m.sessionId, m.tabId, m.title, m.tileTier, m.host, m.tileDetail, m.documentId);
        return {};
      case MSG.OFF_ADD_FRAME:
        return { intake: await store.addFrame(m.sessionId, m.tabId, m.dataUrl, m.meta, m.documentId) };
      case MSG.OFF_SESSION_DROP:
        return store.drop(m.sessionId, m.tabId, m.documentId);
      case MSG.OFF_DROP_FRAME:
        return store.dropFrame(m.sessionId, m.tabId, m.index, m.documentId);
      case MSG.OFF_DROP_TAB:
        // The tab closed: its shelf is gone, and so is an unfinished capture.
        tokens.revokeTab(m.tabId);
        return store.dropTab(m.tabId);
      case MSG.OFF_PING:
        return { ...store.ping(), lastCapture: last.has() };

      case MSG.OFF_FINALIZE:
        requireFinalizeOwner(m.sessionId, m.tabId, m.documentId);
        return {
          summary: await finalizer.finalize({
            sessionId: m.sessionId,
            tabId: m.tabId,
            autoSave: m.autoSave,
            saveTiles: m.saveTiles,
            saveFull: m.saveFull,
            folderName: m.folderName,
          }),
        };
      case MSG.OFF_OUTPUT_INFO:
        return { summary: last.require(m.sessionId, m.tabId, m.documentId).summary };
      case MSG.OFF_GET_OUTPUT:
        return outputOf(last.require(m.sessionId, m.tabId, m.documentId), m.item);
      case MSG.OFF_SAVE_OUTPUT:
        return {
          save: await saveLast(last.require(m.sessionId, m.tabId, m.documentId), 'all', settingsOf(m)),
        };

      case MSG.OFF_SHELF_GRANT:
        // The token is bound to the capture that is the last one now (docs/contracts.md 7.8).
        tokens.grant(m.token, m.tabId, last.latest()?.sessionId ?? null, m.documentId);
        return { hasCapture: last.has() };
      case MSG.OFF_SHELF_INFO: {
        const entry = shelfCapture(m.token, m.tabId, m.documentId);
        return { summary: entry === null ? null : entry.summary };
      }
      case MSG.OFF_SHELF_GET: {
        const entry = shelfCapture(m.token, m.tabId, m.documentId);
        if (entry === null) throw new SpoolError(ERR.SESSION_NOT_FOUND, MSG_NOTHING_YET);
        return outputOf(entry, m.item);
      }

      case MSG.OFF_LAST_INFO:
        return { summary: last.require(m.sessionId).summary };
      case MSG.OFF_LAST_GET:
        return outputOf(last.require(m.sessionId), m.item);
      case MSG.OFF_LAST_SAVE:
        return { save: await saveLast(last.require(m.sessionId), m.item, settingsOf(m)) };

      default:
        throw new SpoolError(ERR.BAD_MESSAGE, 'Unknown message.');
    }
  };
}
