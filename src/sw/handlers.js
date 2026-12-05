// @ts-check
/**
 * Message handlers of the service worker (docs/contracts.md sections 2 and 3).
 *
 * The service worker keeps no session state: the offscreen document owns it. A handler gets a
 * message that already passed routeCheck(). It reads tabId and windowId only from `sender.tab`,
 * and the document of the page only from `sender.documentId`. Every request of a page that the
 * worker passes to the offscreen document carries both, so a session, the last capture and a
 * shelf token serve only the document that owns them (a page that the tab loads later is refused).
 *
 * Not done here, on purpose: `copyOnDone` is not enforced in the worker. Finish and a click on a
 * numbered button both read with `page/get-tile`, and the worker cannot see a click, so that rule
 * stays in the page script (docs/contracts.md 7.2).
 */

import { resultHash } from '../lib/result-url.js';
import { sourceHostOf } from '../lib/source-host.js';
import { PATHS, SEAM_STATUSES } from '../shared/constants.js';
import { ERR, MSG, SpoolError, isDocumentId, isNonNegativeInt } from '../shared/protocol.js';
import {
  DEFAULT_SETTINGS,
  loadSettings as loadStoredSettings,
  normalizeSettings,
} from '../shared/settings.js';
import { captureQueue } from './capture.js';
import { setCapturing as defaultSetCapturing } from './capturing.js';
import { writeImageToClipboard } from './clipboard.js';
import { downloader, recallSaveDownload, rememberSaveDownload } from './downloads.js';
import * as defaultOffscreen from './offscreen-client.js';
import { parsePngBase64, parseSave, parseSummary, toShelfSummary } from './summary.js';

/** @typedef {import('../shared/types.js').PageIntake} PageIntake */
/** @typedef {import('../shared/types.js').FinishSummary} FinishSummary */
/** @typedef {import('../shared/types.js').Settings} Settings */
/**
 * @typedef {Pick<
 *   typeof import('./offscreen-client.js'),
 *   'ensureAndSend' | 'sendToOffscreen' | 'offscreenExists' | 'closeIfIdle'
 * >} OffscreenApi
 */
/**
 * @typedef {(
 *   windowId: number,
 *   options?: { beforeAttempt?: () => Promise<void> },
 * ) => Promise<string>} CaptureFn
 *   Captures the visible tab of a window. The function awaits `options.beforeAttempt` before every
 *   call to the browser (also before a retry), and stops with its error when it throws.
 */
/**
 * @typedef {Object} HandlerDeps
 * @property {CaptureFn} [capture]  Returns a PNG data URL.
 * @property {OffscreenApi} [offscreen]
 * @property {() => Promise<Settings>} [loadSettings]
 * @property {(pngBase64: string) => Promise<boolean>} [writeClipboard]  Default: the worker
 *   clipboard (`navigator.clipboard` with `clipboardWrite`, feature-detected; src/sw/clipboard.js).
 * @property {(files: { path: string, url: string }[], onComplete?: (id: number) => void) => Promise<import('./downloads.js').DownloadOutcome>} [downloadFiles]
 *   Default: chrome.downloads. `onComplete` gets the ID of each file that is complete.
 * @property {(id: number) => Promise<void>} [rememberDownload]  Keeps the ID of the first file
 *   that the last save made in Downloads, for "Show in folder". Default: chrome.storage.session.
 *   Never rejects.
 * @property {() => Promise<number | undefined>} [recallDownload]  The ID that `rememberDownload`
 *   kept. Default: chrome.storage.session. Never rejects.
 * @property {(tabId: number, on: boolean) => Promise<void>} [setCapturing]  Shows or clears the
 *   "capturing" badge on the button of a tab. Default: chrome.action. Never rejects.
 * @property {(createData: chrome.windows.CreateData) => Promise<unknown>} [createWindow]
 *   Opens the capture page in a small window. Default: chrome.windows.create (no permission).
 * @property {(downloadId: number) => void} [showDownload]  Reveals a downloaded file in the file
 *   manager. Default: chrome.downloads.show.
 * @property {(query: Record<string, unknown>) => Promise<{ id: number }[]>} [searchDownloads]
 *   Default: chrome.downloads.search. "Show in folder" asks it for the remembered ID, to see that
 *   the file is complete and still on the disk.
 */

const MSG_NOT_VISIBLE = 'Go back to this tab to continue.';
const MSG_SESSION_ENDED = 'This capture has ended. Start a new capture.';
const MSG_FORBIDDEN = 'Sender not allowed.';
const MSG_RESULT_FAILED = 'Could not open the capture page. Try again.';
const MSG_OPTIONS_FAILED = 'Could not open Settings. Try again.';
const MSG_NO_FOLDER_TO_SHOW = 'Spool cannot show these files. Open your Downloads folder.';
const MSG_FILE_GONE = 'Spool cannot find the saved files. Open your Downloads folder.';
const MSG_NOTHING_YET = 'Nothing to paste yet. Press Alt+Shift+S to spool a page.';
const MSG_UNEXPECTED = 'Something went wrong. Try again.';

/** Size of the small capture window (`page/open-window`, `page/shelf-open` with 'window'). */
export const RESULT_WINDOW = Object.freeze({ width: 420, height: 560 });

/**
 * Tab data of a content-script sender. Throws when the sender has no usable tab.
 * @param {chrome.runtime.MessageSender} sender
 * @returns {{ tab: chrome.tabs.Tab, tabId: number, windowId: number }}
 */
function senderTab(sender) {
  const tab = sender.tab;
  if (!tab || !isNonNegativeInt(tab.id) || !isNonNegativeInt(tab.windowId)) {
    throw new SpoolError(ERR.FORBIDDEN_SENDER, MSG_FORBIDDEN);
  }
  return { tab, tabId: tab.id, windowId: tab.windowId };
}

/**
 * Tab data and document of a page sender, for a request that reaches a session, the last capture
 * or a shelf token. A sender without a `documentId` is refused (Chrome sets it since 106; the
 * minimum is 120).
 * @param {chrome.runtime.MessageSender} sender
 * @returns {{ tab: chrome.tabs.Tab, tabId: number, windowId: number, documentId: string }}
 */
function pageSender(sender) {
  const target = senderTab(sender);
  const documentId = /** @type {{ documentId?: unknown }} */ (sender).documentId;
  if (!isDocumentId(documentId)) throw new SpoolError(ERR.FORBIDDEN_SENDER, MSG_FORBIDDEN);
  return { ...target, documentId };
}

/**
 * Throws E_TAB_NOT_VISIBLE unless the tab is the active tab of its window.
 * @param {number} tabId
 * @param {number} windowId
 */
async function requireActiveTab(tabId, windowId) {
  const active = await chrome.tabs.query({ active: true, windowId });
  if (!active.some((t) => t.id === tabId)) {
    throw new SpoolError(ERR.TAB_NOT_VISIBLE, MSG_NOT_VISIBLE);
  }
}

/**
 * Captures the visible tab of a window for the page in `tabId`, and fails with E_TAB_NOT_VISIBLE
 * when the image can show another tab.
 *
 * `captureVisibleTab(windowId)` captures the tab that is visible at the moment of the call, not
 * the tab of the sender. The queue can wait for a rate slot (and for quota retries) between the
 * first check and the capture, and a tab that the user used before keeps its `activeTab` grant.
 * Two "is this tab active" checks are not enough: the user can leave the tab after the first
 * check and come back before the second one (Ctrl+Tab and back), and both checks pass while the
 * capture shows the other tab.
 *
 * So a temporary `tabs.onActivated` listener counts every tab switch in this window from before
 * the first check to after the second one. Any switch fails the call, and the caller does not
 * send the image on. The queue also runs both checks (the active tab and the switch count) right
 * before every attempt, so a retry after a transient failure never captures a tab that the user
 * has left. The listener lives only while this call runs: the worker is awake then, and
 * a listener at the top level would wake the worker at every tab switch of every window.
 *
 * Limit: events and replies of `tabs.query` travel over different channels, so an event can
 * arrive a little after a later reply. This cannot hide a wrong image: a tab that the capture
 * shows was activated before the capture started, so its event is older than the capture and
 * than the second query, and it arrives first.
 * @param {CaptureFn} capture  Returns a PNG data URL.
 * @param {number} tabId
 * @param {number} windowId
 * @returns {Promise<string>}
 */
async function captureOwnTab(capture, tabId, windowId) {
  let switches = 0;
  const onActivated = (/** @type {{ tabId: number, windowId: number }} */ info) => {
    if (info.windowId === windowId) switches += 1;
  };
  const requireNoSwitch = () => {
    if (switches > 0) throw new SpoolError(ERR.TAB_NOT_VISIBLE, MSG_NOT_VISIBLE);
  };
  chrome.tabs.onActivated.addListener(onActivated);
  try {
    await requireActiveTab(tabId, windowId);
    requireNoSwitch(); // Do not capture a tab that the user has already left.
    const dataUrl = await capture(windowId, {
      beforeAttempt: async () => {
        await requireActiveTab(tabId, windowId);
        requireNoSwitch();
      },
    });
    await requireActiveTab(tabId, windowId);
    requireNoSwitch();
    return dataUrl;
  } finally {
    chrome.tabs.onActivated.removeListener(onActivated);
  }
}

/**
 * The part of an IntakeResult that the page agent uses. The page is the least trusted context.
 * `seam.meanDiff`, `seam.shiftPx`, `storedBytes` and `widthPx` come from the pixels of the
 * capture, and nothing in the page needs them. Throws E_INTERNAL when a field the agent needs is
 * missing, so the page never sees a half answer.
 * @param {unknown} intake  The `intake` of the offscreen reply.
 * @returns {PageIntake}
 */
function toPageIntake(intake) {
  const i = /** @type {any} */ (intake);
  const status = i?.seam?.status;
  const numbers = [i?.index, i?.sliceCount, i?.totalHeightPx, i?.tileCount];
  if (
    !numbers.every((n) => typeof n === 'number' && Number.isFinite(n)) ||
    !SEAM_STATUSES.includes(status)
  ) {
    throw new SpoolError(ERR.INTERNAL, MSG_UNEXPECTED);
  }
  return {
    index: i.index,
    sliceCount: i.sliceCount,
    totalHeightPx: i.totalHeightPx,
    tileCount: i.tileCount,
    seam: { status },
  };
}

/**
 * @param {HandlerDeps} [deps]
 * @returns {Record<string, import('./router.js').Handler>}  Keyed by message type.
 */
export function createHandlers(deps = {}) {
  const capture = deps.capture ?? ((windowId, options) => captureQueue.capture(windowId, options));
  const offscreen = deps.offscreen ?? defaultOffscreen;
  const readSettings = deps.loadSettings ?? (() => loadStoredSettings());
  const writeClipboard = deps.writeClipboard ?? ((pngBase64) => writeImageToClipboard(pngBase64));
  const downloadFiles = deps.downloadFiles ?? ((files) => downloader.downloadFiles(files));
  const setCapturing = deps.setCapturing ?? defaultSetCapturing;
  const createWindow = deps.createWindow ?? ((createData) => chrome.windows.create(createData));
  const showDownload = deps.showDownload ?? ((id) => chrome.downloads.show(id));
  const searchDownloads = deps.searchDownloads ?? ((query) => chrome.downloads.search(query));
  const rememberDownload = deps.rememberDownload ?? ((id) => rememberSaveDownload(id));
  const recallDownload = deps.recallDownload ?? (() => recallSaveDownload());

  /**
   * Shows or clears the badge. Never throws, and never holds the reply back.
   * @param {number} tabId
   * @param {boolean} on
   */
  function badge(tabId, on) {
    void Promise.resolve()
      .then(() => setCapturing(tabId, on))
      .catch(() => undefined);
  }

  /** The user's settings. Falls back to the defaults when storage fails. @returns {Promise<Settings>} */
  async function settingsOrDefaults() {
    try {
      return normalizeSettings(await readSettings());
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  /**
   * One output (a tile index or 'full') of the last capture of the sender's session, tab and
   * document, as base64. The offscreen document checks all three.
   * @param {string} sessionId
   * @param {{ tabId: number, documentId: string }} page
   * @param {number | 'full'} item
   * @returns {Promise<string>}
   */
  async function readOutput(sessionId, { tabId, documentId }, item) {
    await requireOffscreen();
    const reply = await offscreen.sendToOffscreen(MSG.OFF_GET_OUTPUT, {
      sessionId,
      tabId,
      item,
      documentId,
    });
    return parsePngBase64(reply);
  }

  /**
   * Writes an output with the worker clipboard. An output that cannot travel in one message, or
   * no full image: not copied (no error). Other failures (the capture is gone) are thrown, so the
   * page can say why.
   * @param {() => Promise<string>} read  Reads the output as base64.
   * @returns {Promise<{ copied: boolean }>}
   */
  async function copyWithWorker(read) {
    let pngBase64;
    try {
      pngBase64 = await read();
    } catch (e) {
      if (e instanceof SpoolError && (e.code === ERR.SESSION_TOO_LARGE || e.code === ERR.INTERNAL)) {
        return { copied: false };
      }
      throw e;
    }
    return { copied: await writeClipboard(pngBase64) };
  }

  /**
   * The capture page of a session, in a tab next to the sender or in a small window.
   * @param {{ tab: chrome.tabs.Tab, tabId: number, windowId: number }} target
   * @param {string} sessionId
   * @param {{ window?: boolean, save?: boolean }} flags
   */
  async function openResult(target, sessionId, flags) {
    const url = `${chrome.runtime.getURL(PATHS.result)}#${resultHash(sessionId, flags)}`;
    if (flags.window !== true) {
      await openNextTo(target, url, MSG_RESULT_FAILED);
      return;
    }
    try {
      await createWindow({ url, type: 'popup', ...RESULT_WINDOW, focused: true });
    } catch {
      throw new SpoolError(ERR.INTERNAL, MSG_RESULT_FAILED);
    }
  }

  /**
   * Checks that the last capture is the capture of this session, tab and document (the offscreen
   * document throws otherwise).
   * @param {string} sessionId
   * @param {{ tabId: number, documentId: string }} page
   * @returns {Promise<Record<string, any>>}  The reply, with the unchecked `summary`.
   */
  async function requireCapture(sessionId, { tabId, documentId }) {
    await requireOffscreen();
    return offscreen.sendToOffscreen(MSG.OFF_OUTPUT_INFO, { sessionId, tabId, documentId });
  }

  /**
   * The capture that a shelf token is bound to. No offscreen document, or no capture:
   * E_SESSION_NOT_FOUND "Nothing to paste yet…".
   * @param {string} token
   * @param {{ tabId: number, documentId: string }} page
   * @returns {Promise<FinishSummary>}
   */
  async function shelfSummary(token, { tabId, documentId }) {
    if (!(await offscreen.offscreenExists())) {
      throw new SpoolError(ERR.SESSION_NOT_FOUND, MSG_NOTHING_YET);
    }
    const reply = await offscreen.sendToOffscreen(MSG.OFF_SHELF_INFO, { token, tabId, documentId });
    if (reply.summary === null) throw new SpoolError(ERR.SESSION_NOT_FOUND, MSG_NOTHING_YET);
    return parseSummary(reply.summary);
  }

  /**
   * Opens an extension page in a new tab next to the tab of the sender.
   * @param {{ tab: chrome.tabs.Tab, tabId: number, windowId: number }} sender
   * @param {string} url
   * @param {string} failedMessage
   */
  async function openNextTo({ tab, tabId, windowId }, url, failedMessage) {
    try {
      await chrome.tabs.create({ url, windowId, index: tab.index + 1, openerTabId: tabId });
    } catch {
      throw new SpoolError(ERR.INTERNAL, failedMessage);
    }
  }

  /** Throws E_SESSION_NOT_FOUND when there is no offscreen document (so no session). */
  async function requireOffscreen() {
    if (!(await offscreen.offscreenExists())) {
      throw new SpoolError(ERR.SESSION_NOT_FOUND, MSG_SESSION_ENDED);
    }
  }

  /**
   * Removes a session from the offscreen document. `type` is OFF_SESSION_DROP (an unfinished
   * session of the sender tab: cancel). Does nothing when there is no document (it never creates
   * one) or no such session, so cancel can be repeated.
   * @param {string} type
   * @param {Record<string, unknown>} fields
   * @returns {Promise<number | undefined>}  Sessions left in the offscreen document, or
   *   undefined when this call did not learn it.
   */
  async function removeSession(type, fields) {
    if (!(await offscreen.offscreenExists())) return undefined;
    try {
      const reply = await offscreen.sendToOffscreen(type, fields);
      return typeof reply.remaining === 'number' ? reply.remaining : undefined;
    } catch (e) {
      if (e instanceof SpoolError && e.code === ERR.SESSION_NOT_FOUND) return undefined;
      throw e;
    }
  }

  return {
    [MSG.PAGE_SESSION_OPEN]: async (msg, sender) => {
      const { tab, tabId, documentId } = pageSender(sender);
      const { tileTier, tileDetail } = await settingsOrDefaults();
      await offscreen.ensureAndSend(MSG.OFF_SESSION_OPEN, {
        sessionId: msg.sessionId,
        tabId,
        title: msg.title,
        // From the sender (the browser's own value), never from a field of the page's message.
        host: sourceHostOf(sender.url ?? tab.url),
        tileTier,
        tileDetail,
        documentId,
      });
      badge(tabId, true); // The toolbar button shows a dot while the capture is open.
      return {};
    },

    [MSG.PAGE_CAPTURE_FRAME]: async (msg, sender) => {
      const { tabId, windowId, documentId } = pageSender(sender);
      await requireOffscreen();
      // Fails when the image can show another tab: then it is not sent on.
      const dataUrl = await captureOwnTab(capture, tabId, windowId);
      const reply = await offscreen.sendToOffscreen(MSG.OFF_ADD_FRAME, {
        sessionId: msg.sessionId,
        tabId,
        dataUrl,
        meta: msg.meta,
        documentId,
      });
      return { intake: toPageIntake(reply.intake) };
    },

    // The agent saw that the page moved while the last frame was captured: that slice goes out
    // again. No offscreen document, or a slice that is not the last one stored: nothing changes.
    [MSG.PAGE_DROP_FRAME]: async (msg, sender) => {
      const { tabId, documentId } = pageSender(sender);
      if (!(await offscreen.offscreenExists())) return { dropped: false };
      const reply = await offscreen.sendToOffscreen(MSG.OFF_DROP_FRAME, {
        sessionId: msg.sessionId,
        tabId,
        index: msg.index,
        documentId,
      });
      return { dropped: reply.dropped === true };
    },

    // Done: the offscreen document builds the tiles and the full image, keeps the outputs as the
    // last capture, and saves the files only when auto-save is on (docs/contracts.md 7.9). No tab
    // opens. The page gets a checked copy of the summary.
    [MSG.PAGE_FINISH]: async (msg, sender) => {
      const { tabId, documentId } = pageSender(sender);
      await requireOffscreen();
      const settings = await settingsOrDefaults();
      const reply = await offscreen.sendToOffscreen(MSG.OFF_FINALIZE, {
        sessionId: msg.sessionId,
        tabId,
        autoSave: settings.autoSave,
        saveTiles: settings.saveTiles,
        saveFull: settings.saveFull,
        folderName: settings.folderName,
        documentId,
      });
      badge(tabId, false);
      return { summary: parseSummary(reply.summary) };
    },

    // "Copy full image". The page calls this inside the promise that it gave to
    // navigator.clipboard.write.
    [MSG.PAGE_GET_CLIPBOARD]: async (msg, sender) => {
      return { pngBase64: await readOutput(msg.sessionId, pageSender(sender), 'full') };
    },

    // The page could not write the clipboard (an AI screenshot or the full image). The worker
    // writes it with navigator.clipboard (clipboardWrite: no focus and no gesture needed).
    [MSG.PAGE_CLIPBOARD_FALLBACK]: async (msg, sender) => {
      const page = pageSender(sender);
      return copyWithWorker(() => readOutput(msg.sessionId, page, msg.item));
    },

    [MSG.PAGE_GET_TILE]: async (msg, sender) => {
      return { pngBase64: await readOutput(msg.sessionId, pageSender(sender), msg.index) };
    },

    // Opens the capture page for the last capture of this session, tab and document.
    [MSG.PAGE_OPEN_RESULT]: async (msg, sender) => {
      const target = pageSender(sender);
      await requireCapture(msg.sessionId, target);
      await openResult(target, msg.sessionId, {});
      return {};
    },

    // The same, in a small window (next to a desktop chat app).
    [MSG.PAGE_OPEN_WINDOW]: async (msg, sender) => {
      const target = pageSender(sender);
      await requireCapture(msg.sessionId, target);
      await openResult(target, msg.sessionId, { window: true });
      return {};
    },

    // "Save" on the toast: the offscreen document saves every file of the last capture when it
    // can. A chosen folder that needs a click for access (or that is gone) is never replaced by
    // Downloads: the capture page opens with the save first, where one click finishes the save.
    [MSG.PAGE_SAVE]: async (msg, sender) => {
      const target = pageSender(sender);
      await requireOffscreen();
      const settings = await settingsOrDefaults();
      const reply = await offscreen.sendToOffscreen(MSG.OFF_SAVE_OUTPUT, {
        sessionId: msg.sessionId,
        tabId: target.tabId,
        saveTiles: settings.saveTiles,
        saveFull: settings.saveFull,
        folderName: settings.folderName,
        documentId: target.documentId,
      });
      const save = parseSave(reply.save);
      if (!save.needsPermission && save.folderMissing !== true) return { save, opened: false };
      try {
        await openResult(target, msg.sessionId, { save: true });
        return { save, opened: true };
      } catch {
        return { save, opened: false };
      }
    },

    // "Show in folder" of the toast, for a save in Downloads only: the browser can reveal a file
    // that it downloaded. A folder that the user picked has no such call. The last capture must be
    // this session and tab, and its files must be in Downloads. The file is the one that the save
    // made (its ID was kept at the download), never one found by the name of a folder: another
    // folder can have the same name.
    [MSG.PAGE_SHOW_IN_FOLDER]: async (msg, sender) => {
      const reply = await requireCapture(msg.sessionId, pageSender(sender));
      const { save } = parseSummary(reply.summary);
      if (save.location !== 'downloads') throw new SpoolError(ERR.INTERNAL, MSG_NO_FOLDER_TO_SHOW);
      const id = await recallDownload();
      if (id === undefined) throw new SpoolError(ERR.SESSION_NOT_FOUND, MSG_FILE_GONE);
      // The file must still be complete and on the disk: the person may have deleted it.
      const found = await searchDownloads({ id, state: 'complete', exists: true, limit: 1 });
      if (found[0]?.id !== id) throw new SpoolError(ERR.SESSION_NOT_FOUND, MSG_FILE_GONE);
      showDownload(id);
      return {};
    },

    [MSG.PAGE_OPEN_OPTIONS]: async (msg, sender) => {
      const target = senderTab(sender);
      await openNextTo(
        target,
        `${chrome.runtime.getURL(PATHS.options)}#${msg.section}`,
        MSG_OPTIONS_FAILED,
      );
      return {};
    },

    // The shelf asks for the capture that its token is bound to. Without an offscreen document
    // there is none. The shelf runs in any tab, so it gets only what it shows (`toShelfSummary`):
    // the summary is checked in full, and then cut down.
    [MSG.PAGE_SHELF_INFO]: async (msg, sender) => {
      const { tabId, documentId } = pageSender(sender);
      if (!(await offscreen.offscreenExists())) return { summary: null };
      const reply = await offscreen.sendToOffscreen(MSG.OFF_SHELF_INFO, {
        token: msg.token,
        tabId,
        documentId,
      });
      return {
        summary: reply.summary === null ? null : toShelfSummary(parseSummary(reply.summary)),
      };
    },

    [MSG.PAGE_SHELF_GET]: async (msg, sender) => {
      const { tabId, documentId } = pageSender(sender);
      if (!(await offscreen.offscreenExists())) {
        throw new SpoolError(ERR.SESSION_NOT_FOUND, MSG_NOTHING_YET);
      }
      const reply = await offscreen.sendToOffscreen(MSG.OFF_SHELF_GET, {
        token: msg.token,
        tabId,
        item: msg.item,
        documentId,
      });
      return { pngBase64: parsePngBase64(reply) };
    },

    // The card could not write the clipboard: the worker writes the output of the capture that
    // the token is bound to.
    [MSG.PAGE_SHELF_CLIPBOARD_FALLBACK]: async (msg, sender) => {
      const { tabId, documentId } = pageSender(sender);
      return copyWithWorker(async () => {
        if (!(await offscreen.offscreenExists())) {
          throw new SpoolError(ERR.SESSION_NOT_FOUND, MSG_NOTHING_YET);
        }
        const reply = await offscreen.sendToOffscreen(MSG.OFF_SHELF_GET, {
          token: msg.token,
          tabId,
          item: msg.item,
          documentId,
        });
        return parsePngBase64(reply);
      });
    },

    // The card opens the capture page of the capture that its token is bound to. The session ID
    // stays in the worker: the card in another tab never learns it.
    [MSG.PAGE_SHELF_OPEN]: async (msg, sender) => {
      const target = pageSender(sender);
      const { sessionId } = await shelfSummary(msg.token, target);
      await openResult(target, sessionId, { window: msg.view === 'window' });
      return {};
    },

    // The agent sends cancel on a best-effort basis (also on pagehide), so an unknown session
    // or a missing offscreen document is not an error. The offscreen document drops only an
    // unfinished session of the sender tab: a page cannot remove the session of another tab, or
    // a finished session that waits for its result page. The agent may have been the last user
    // of the document: close it when no session is left.
    [MSG.PAGE_CANCEL]: async (msg, sender) => {
      const { tabId, documentId } = pageSender(sender);
      badge(tabId, false);
      const remaining = await removeSession(MSG.OFF_SESSION_DROP, {
        sessionId: msg.sessionId,
        tabId,
        documentId,
      });
      if (remaining === 0) await offscreen.closeIfIdle().catch(() => false);
      return {};
    },

    [MSG.SW_OFFSCREEN_IDLE]: async () => {
      await offscreen.closeIfIdle();
      return {};
    },

    // The offscreen document asks for downloads: it made blob URLs (the worker cannot) and chose
    // the names. A URL of another origin is refused, so this cannot be a way to download an
    // address that a page picked.
    [MSG.SW_DOWNLOAD]: async (msg) => {
      const prefix = `blob:${chrome.runtime.getURL('')}`;
      for (const file of msg.files) {
        if (!file.url.startsWith(prefix)) throw new SpoolError(ERR.BAD_MESSAGE, 'Bad field: files');
      }
      // The first complete file of the save: the full image when there is one, else the first
      // tile. "Show in folder" reveals it.
      /** @type {number | undefined} */
      let first;
      const outcome = await downloadFiles(msg.files, (id) => {
        first ??= id;
      });
      if (first !== undefined) await rememberDownload(first);
      return { ...outcome };
    },
  };
}

/**
 * Drops the unfinished sessions of a tab (the tab closed).
 * Does nothing when no offscreen document exists: it never creates one. Never rejects.
 * @param {number} tabId
 * @param {OffscreenApi} [offscreen]
 * @returns {Promise<void>}
 */
export async function dropTabSessions(tabId, offscreen = defaultOffscreen) {
  if (!isNonNegativeInt(tabId)) return;
  try {
    if (!(await offscreen.offscreenExists())) return;
    await offscreen.sendToOffscreen(MSG.OFF_DROP_TAB, { tabId });
  } catch {
    // Best effort: a finished or missing session is cleaned up by its TTL.
  }
}
