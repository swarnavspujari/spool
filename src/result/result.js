// @ts-check
/**
 * The capture page. It shows a finished capture, copies it one screenshot at a time, and saves
 * it. See docs/contracts.md section 6.2.
 *
 * It is also the place to paste from when no page script can run: a desktop app, or a terminal.
 * `result.html#<sessionId>&window` is the same page as a small window (420 × 560) that the user
 * switches back to: number keys copy that screenshot, Space copies the next one, and (when the
 * browser allows it) the next one is copied when the window gets the focus again.
 *
 * The offscreen document has already built the images when the user pressed Done. This page asks
 * for them by session ID: `offscreen/last-info` gives the summary (with the tile plan), and
 * `offscreen/last-get` gives one PNG (a tile, or the full image) as base64. Nothing is assembled
 * here. The tiles load one by one; the full image loads only when the user copies it. Saving is
 * `offscreen/last-save`: the offscreen document writes the files, into the chosen folder (this
 * page asks for the permission in the click) or into Downloads when no folder is chosen.
 *
 * The pure parts are in tray-model.js (chips, queue, keys, copy on return) and save-plan.js (the
 * save click, texts, checks of the summary).
 */

import { COMMANDS, MAX_CLIPBOARD_BITMAP_BYTES, MAX_TRANSFER_BYTES, PATHS, TILE_TIERS } from '../shared/constants.js';
import { ERR, MSG, SpoolError, makeMessage } from '../shared/protocol.js';
import { DEFAULT_SETTINGS, SETTINGS_STORAGE_KEY, loadSettings, normalizeSettings, saveSettings } from '../shared/settings.js';
import { exceedsClipboardLimit } from '../lib/clipboard-limit.js';
import { defaultShortcut, joinKeys, platformKind, shortcutParts } from '../lib/keys.js';
import { captureBaseName } from '../lib/names.js';
import { parseResultHash, resultHash } from '../lib/result-url.js';
import { getSaveTarget, readSaveTarget, requestFolderPermission } from '../ui/folder-store.js';
import { recallSaveDownload } from '../sw/downloads.js';
import {
  base64ToBlob,
  createSaveButton,
  focusOnOpen,
  formatBytes,
  formatDimensions,
  initialSaveView,
  plural,
  readSaveInfo,
  readTilePlan,
  saveAllHint,
  saveButtonLabel,
  saveOutcomeView,
  savePlan,
  stackLayout,
  startSave,
  summaryLine,
  targetLabel,
  tileLabelParts,
  windowSubtitle,
} from './save-plan.js';
import {
  NO_PLAN_TEXT,
  alreadyCopiedText,
  chipName,
  copyFailureReason,
  createCopyQueue,
  createReturnCopier,
  createTray,
  documentTitle,
  expiredText,
  keyAction,
  nextStepLine,
  planAction,
  replacedPageText,
  returnCopyTarget,
} from './tray-model.js';

/** @typedef {import('../shared/types.js').FinishSummary} FinishSummary */
/** @typedef {import('../shared/types.js').SessionManifest} SessionManifest */
/** @typedef {import('../shared/types.js').Settings} Settings */
/** @typedef {import('../shared/types.js').TilePlan} TilePlan */
/** @typedef {import('../shared/types.js').SaveItem} SaveWhat */
/** @typedef {import('./save-plan.js').SaveView} SaveView */
/** @typedef {import('./save-plan.js').SaveTargetLike} SaveTargetLike */
/** @typedef {import('./tray-model.js').CopySource} CopySource */
/** @typedef {import('./tray-model.js').CopyTarget} CopyTarget */
/** @typedef {import('./tray-model.js').KeyAction} KeyAction */
/** @typedef {import('./tray-model.js').KeyTexts} KeyTexts */
/** @typedef {import('./tray-model.js').QueueEvent} QueueEvent */
/** @typedef {import('./tray-model.js').Tray} Tray */

/**
 * @typedef {Object} TileEntry
 * @property {TilePlan} plan
 * @property {HTMLButtonElement} chip   The numbered chip in the row at the top.
 * @property {HTMLElement | null} frame        Preview box in the "For AI" grid (not in the window).
 * @property {HTMLElement | null} stackItem    Box in the "For people" column (not in the window).
 * @property {HTMLButtonElement | null} copyButton
 * @property {HTMLButtonElement | null} saveButton
 * @property {{ outWidth: number, skipHeight: number, visibleHeight: number }} stack
 * @property {Blob | null} blob   Set when the tile is loaded.
 * @property {Promise<Blob> | null} loading  The load on its way.
 * @property {string | null} url  Object URL of `blob`, used for the previews.
 */

/**
 * @template T
 * @typedef {Object} Deferred
 * @property {Promise<T>} promise
 * @property {(value: T) => void} resolve
 * @property {(reason: unknown) => void} reject
 */

const TEXT = Object.freeze({
  notInMemory: 'This capture is no longer in memory. Start a new capture.',
  badCapture: 'Something is wrong with this capture. Start a new capture.',
  buildFailed: 'Could not load the images. Start a new capture.',
  fullFailed: 'The full image could not be built. You can still use the AI screenshots.',
  fullTooLarge: 'The full image is too large to copy or save here. Use the AI screenshots.',
  tooTallToCopy: 'Too tall to copy as one image. Save it, or copy the AI screenshots.',
  returnRefused: 'Chrome did not allow a copy when you came back, so Spool stopped trying. Press Space to copy the next one.',
  saving: 'Saving…',
});

/** How long a button shows "Copied" before it shows its normal label again. */
const FLASH_MS = 1500;

/** The system of the browser: the keys are written for it ("⌃⇧V" on a Mac). */
const PLATFORM = platformKind(
  /** @type {any} */ (globalThis.navigator)?.userAgentData?.platform ??
    globalThis.navigator?.platform,
);

/** What the URL asks for: the capture, the small window, the Save button first. */
const target = parseResultHash(location.hash);
const isWindow = target.window;

// ---------------------------------------------------------------------------------------------
// DOM helpers
// ---------------------------------------------------------------------------------------------

/**
 * @template {HTMLElement} T
 * @param {string} id
 * @param {new () => T} type
 * @returns {T}
 */
function byId(id, type) {
  const node = document.getElementById(id);
  if (!(node instanceof type)) throw new Error(`Element #${id} is missing.`);
  return node;
}

/**
 * Creates an element. Text goes in with textContent, never as markup.
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {string} [className]
 * @param {string} [text]
 * @returns {HTMLElementTagNameMap[K]}
 */
function h(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * A button with an icon and a label. The icon is a mask (see src/ui/base.css).
 * @param {string} text
 * @param {'copy' | 'download'} iconName
 * @param {string} [className]
 * @returns {HTMLButtonElement}
 */
function makeButton(text, iconName, className = '') {
  const button = h('button', `sp-btn ${className}`.trim());
  button.type = 'button';
  const icon = h('span', `sp-icon sp-icon-${iconName}`);
  icon.setAttribute('aria-hidden', 'true');
  button.append(icon, h('span', 'sp-btn-label', text));
  return button;
}

/**
 * Keycaps for a list of keys, for a text: ["Alt", "Shift", "V"] → Alt+Shift+V as three keycaps.
 * @param {readonly string[]} parts
 * @returns {Array<Node | string>}
 */
function keycaps(parts) {
  /** @type {Array<Node | string>} */
  const out = [];
  parts.forEach((key, i) => {
    if (i > 0 && PLATFORM !== 'mac') out.push('+');
    out.push(h('kbd', 'sp-kbd', key));
  });
  return out;
}

const ui = {
  openSettings: byId('open-settings', HTMLButtonElement),
  pageTitle: byId('page-title', HTMLHeadingElement),
  summary: byId('summary', HTMLParagraphElement),
  tabAi: byId('tab-ai', HTMLButtonElement),
  tabAiCount: byId('tab-ai-count', HTMLElement),
  tabPeople: byId('tab-people', HTMLButtonElement),
  tabPeopleCount: byId('tab-people-count', HTMLElement),
  panelAi: byId('panel-ai', HTMLElement),
  panelPeople: byId('panel-people', HTMLElement),
  loading: byId('loading', HTMLElement),
  loadText: byId('load-text', HTMLParagraphElement),
  loadProgress: byId('load-progress', HTMLProgressElement),
  error: byId('error', HTMLElement),
  errorText: byId('error-text', HTMLParagraphElement),
  content: byId('content', HTMLElement),
  chips: byId('chips', HTMLDivElement),
  trayLine: byId('tray-line', HTMLParagraphElement),
  keysHelp: byId('keys-help', HTMLParagraphElement),
  returnSwitch: byId('return-switch', HTMLLabelElement),
  returnInput: byId('copy-on-return', HTMLInputElement),
  returnOff: byId('return-off', HTMLParagraphElement),
  saveNote: byId('save-note', HTMLParagraphElement),
  save: byId('save', HTMLButtonElement),
  saveLabel: byId('save-label', HTMLElement),
  saveSettings: byId('save-settings', HTMLButtonElement),
  showFolder: byId('show-folder', HTMLButtonElement),
  saveHint: byId('save-hint', HTMLParagraphElement),
  openFull: byId('open-full', HTMLAnchorElement),
  insertHint: byId('insert-hint', HTMLElement),
  smallWindow: byId('small-window', HTMLButtonElement),
  saveFull: byId('save-full', HTMLButtonElement),
  copyFull: byId('copy-full', HTMLButtonElement),
  fullInfo: byId('full-info', HTMLParagraphElement),
  peopleStack: byId('people-stack', HTMLElement),
  statusbar: byId('statusbar', HTMLElement),
  status: byId('status', HTMLParagraphElement),
  warnings: byId('warnings', HTMLElement),
  warningList: byId('warning-list', HTMLUListElement),
  buildText: byId('build-text', HTMLParagraphElement),
  buildProgress: byId('build-progress', HTMLProgressElement),
  tileGrid: byId('tile-grid', HTMLOListElement),
};

// ---------------------------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------------------------

/** @type {Settings} */
let settings = DEFAULT_SETTINGS;

/** @type {KeyTexts & { insertParts: string[] }} The keys of the two commands, as the browser has them. */
let keys = {
  start: joinKeys(shortcutParts(defaultShortcut(PLATFORM, 'start'), PLATFORM), PLATFORM),
  insert: joinKeys(shortcutParts(defaultShortcut(PLATFORM, 'insert'), PLATFORM), PLATFORM),
  insertParts: shortcutParts(defaultShortcut(PLATFORM, 'insert'), PLATFORM),
};

const state = {
  sessionId: target.sessionId,
  /** @type {FinishSummary | null} */
  summary: null,
  /** @type {TileEntry[]} */
  tiles: [],
  tilesReady: false,
  /** Text for the full image when it cannot be copied or saved here. Empty when it can. */
  fullBlocked: '',
  /** @type {Promise<Blob> | null} */
  fullPromise: null,
  /** @type {Blob | null} */
  fullBlob: null,
  /** @type {SaveTargetLike} The chosen folder, loaded when the page opens (null: Downloads). */
  saveTarget: null,
  /** Saves on their way (the main one and those of one item). */
  savesRunning: 0,
  /** @type {CopySource | null} */
  lastSource: null,
  /** A short message that replaces the line under the chips until the next copy. */
  notice: '',
};

/** @type {Tray | null} */
let tray = null;

const saveButton = createSaveButton();

const returnCopier = createReturnCopier({ enabled: DEFAULT_SETTINGS.copyOnFocus });

/** @template T @returns {Deferred<T>} */
function deferred() {
  /** @type {(value: T) => void} */
  let resolve = () => {};
  /** @type {(reason: unknown) => void} */
  let reject = () => {};
  /** @type {Promise<T>} */
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  // Nobody may read the promise (for example when the test hook is not used). Do not report it.
  promise.catch(() => {});
  return { promise, resolve, reject };
}

/** @type {Deferred<void>} */
const tilesDone = deferred();

// ---------------------------------------------------------------------------------------------
// Test hook (see docs/contracts.md section 6.2)
// ---------------------------------------------------------------------------------------------

/**
 * @typedef {Object} DebugApi
 * @property {FinishSummary | null} summary
 * @property {SessionManifest | null} manifest  The summary in the shape of a manifest. It has no
 *   slices (the offscreen document has freed them), and `scale` is 0 (it is not known here).
 * @property {TilePlan[]} tilePlan  The plan of the summary (`FinishSummary.tiles`).
 * @property {(index: number) => Promise<string>} getTileBase64
 * @property {() => Promise<string>} getFullBase64
 */

/**
 * What the end-to-end tests read: the summary, the tile plan and the finished images (as base64).
 * This page publishes it nowhere. The test build (e2e/build-extension.mjs) adds a module script
 * to its own copy of result.html that imports this object and sets a global.
 * The production extension has no such global, so no script can ask this page for image data.
 * @type {DebugApi}
 */
export const debugApi = {
  summary: null,
  manifest: null,
  tilePlan: [],
  async getTileBase64(index) {
    await tilesDone.promise;
    const blob = state.tiles[index]?.blob;
    if (!blob) throw new RangeError(`There is no tile ${index}.`);
    return blobToBase64(blob);
  },
  async getFullBase64() {
    return blobToBase64(await getFullBlob());
  },
};

/**
 * Converts a Blob to base64 (without a data-URL prefix). Used by the test hook only.
 * @param {Blob} blob
 * @returns {Promise<string>}
 */
function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result);
      resolve(text.slice(text.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the image.'));
    reader.readAsDataURL(blob);
  });
}

/** @param {'loading' | 'ready' | 'error'} value */
function setPageState(value) {
  document.body.dataset['state'] = value;
}

// ---------------------------------------------------------------------------------------------
// Status and progress
// ---------------------------------------------------------------------------------------------

/**
 * Shows a message in the live status line at the bottom of the page.
 * @param {string} text
 * @param {'info' | 'ok' | 'warn' | 'error'} [tone]
 */
function setStatus(text, tone = 'info') {
  ui.status.textContent = text;
  ui.status.dataset['tone'] = tone;
}

/**
 * @param {string} text
 * @param {number} fraction  0 to 1.
 */
function setLoad(text, fraction) {
  ui.loadText.textContent = text;
  ui.loadProgress.value = fraction;
}

/**
 * Text and progress bar for loading the tiles. An empty text hides the whole row.
 * @param {string} text
 * @param {number | null} fraction  0 to 1, or null to hide the bar.
 */
function setBuild(text, fraction) {
  ui.buildText.textContent = text;
  ui.buildText.parentElement?.toggleAttribute('hidden', text === '');
  ui.buildProgress.hidden = fraction === null;
  if (fraction !== null) ui.buildProgress.value = fraction;
}

/** @param {string} message */
function showFatal(message) {
  setPageState('error');
  ui.loading.hidden = true;
  ui.errorText.textContent = message;
  ui.error.hidden = false;
  // A failure after the page was built (a screenshot that did not load) keeps the chips: the
  // screenshots that loaded can still be copied.
  if (ui.content.hidden) document.title = isWindow ? 'Spool' : 'Capture not available - Spool';
}

function showContent() {
  ui.loading.hidden = true;
  ui.content.hidden = false;
  ui.statusbar.hidden = false;
}

/**
 * Switches between "For AI" and "For people". Only the selected tab is in the tab order.
 * @param {'ai' | 'people'} which
 * @param {boolean} [moveFocus]
 */
function selectTab(which, moveFocus = false) {
  const ai = which === 'ai';
  ui.tabAi.setAttribute('aria-selected', String(ai));
  ui.tabAi.tabIndex = ai ? 0 : -1;
  ui.tabPeople.setAttribute('aria-selected', String(!ai));
  ui.tabPeople.tabIndex = ai ? -1 : 0;
  ui.panelAi.hidden = !ai;
  ui.panelPeople.hidden = ai;
  if (moveFocus) (ai ? ui.tabAi : ui.tabPeople).focus();
}

/** Enables each button when the data it needs exists. */
function refreshButtons() {
  const full = state.fullBlocked === '';
  ui.saveFull.disabled = !full;
  ui.copyFull.disabled = !full;
  for (const tile of state.tiles) {
    if (tile.copyButton) tile.copyButton.disabled = false;
    if (tile.saveButton) tile.saveButton.disabled = false;
  }
}

/** @param {readonly string[]} warnings */
function renderWarnings(warnings) {
  ui.warningList.replaceChildren(...warnings.map((line) => h('li', undefined, line)));
  ui.warnings.hidden = warnings.length === 0;
}

// ---------------------------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------------------------

/**
 * Sends a message and checks the reply. A missing receiver or an unknown capture means that the
 * capture is gone from memory. Other error replies keep their code (E_CAPTURE_REPLACED,
 * E_CAPTURE_EXPIRED, and E_BAD_MESSAGE from a version of the offscreen document that does not
 * know the message): the caller treats them as "not done".
 * @param {Record<string, unknown>} message
 * @returns {Promise<Record<string, any>>}
 */
async function request(message) {
  /** @type {unknown} */
  let reply;
  try {
    reply = await chrome.runtime.sendMessage(message);
  } catch {
    throw new SpoolError(ERR.SESSION_NOT_FOUND, TEXT.notInMemory);
  }
  if (typeof reply !== 'object' || reply === null) {
    throw new SpoolError(ERR.SESSION_NOT_FOUND, TEXT.notInMemory);
  }
  const data = /** @type {Record<string, any>} */ (reply);
  if (data['ok'] === true) return data;
  const code = data['error']?.code;
  if (typeof code !== 'string' || code === ERR.SESSION_NOT_FOUND) {
    throw new SpoolError(ERR.SESSION_NOT_FOUND, TEXT.notInMemory);
  }
  const text = typeof data['error']?.message === 'string' ? data['error'].message : TEXT.buildFailed;
  throw new SpoolError(code, text);
}

/**
 * Checks the summary from the offscreen document and fills in safe defaults. The tile plan comes
 * from the summary (`tiles`): only the offscreen document knows the cuts.
 * @param {unknown} raw
 * @returns {{ summary: FinishSummary, plan: TilePlan[] }}
 */
function readSummary(raw) {
  const m = /** @type {Record<string, any>} */ (typeof raw === 'object' && raw !== null ? raw : {});
  const valid =
    Number.isSafeInteger(m['widthPx']) &&
    m['widthPx'] > 0 &&
    Number.isSafeInteger(m['heightPx']) &&
    m['heightPx'] > 0 &&
    Number.isSafeInteger(m['tileCount']) &&
    m['tileCount'] >= 1 &&
    typeof m['tileTier'] === 'string' &&
    Object.hasOwn(TILE_TIERS, m['tileTier']);
  if (!valid) throw new SpoolError(ERR.INTERNAL, TEXT.badCapture);
  const plan = readTilePlan(m['tiles'], m['tileCount']);
  if (plan === null) throw new SpoolError(ERR.INTERNAL, NO_PLAN_TEXT);
  /** @type {FinishSummary} */
  const summary = {
    sessionId: typeof m['sessionId'] === 'string' ? m['sessionId'] : '',
    title: typeof m['title'] === 'string' ? m['title'] : '',
    sourceHost: typeof m['sourceHost'] === 'string' ? m['sourceHost'] : '',
    createdAt: Number.isFinite(m['createdAt']) ? m['createdAt'] : Date.now(),
    widthPx: m['widthPx'],
    heightPx: m['heightPx'],
    tileCount: m['tileCount'],
    tileTier: m['tileTier'],
    tiles: plan,
    fitsOneImage: typeof m['fitsOneImage'] === 'boolean' ? m['fitsOneImage'] : m['tileCount'] === 1,
    fullBytes: Number.isFinite(m['fullBytes']) && m['fullBytes'] > 0 ? m['fullBytes'] : 0,
    thumbnailPngBase64: '',
    thumbnailWidthPx: 0,
    thumbnailHeightPx: 0,
    save: readSaveInfo(m['save']),
    warnings: Array.isArray(m['warnings'])
      ? m['warnings'].filter((w) => typeof w === 'string' && w.trim() !== '')
      : [],
  };
  return { summary, plan };
}

/**
 * @param {Record<string, any>} reply  A reply of offscreen/last-get.
 * @returns {Blob}
 */
function pngBlobOf(reply) {
  const base64 = reply['pngBase64'];
  if (typeof base64 !== 'string' || base64 === '') {
    throw new SpoolError(ERR.INTERNAL, TEXT.badCapture);
  }
  return base64ToBlob(base64);
}

/**
 * Gets one PNG of the capture: a tile (index) or the full image.
 * @param {number | 'full'} item
 * @returns {Promise<Blob>}
 */
async function fetchOutput(item) {
  const reply = await request(makeMessage(MSG.OFF_LAST_GET, { sessionId: state.sessionId, item }));
  return pngBlobOf(reply);
}

/**
 * The full image. It loads once, on the first copy. A failure can be tried again.
 * @returns {Promise<Blob>}
 */
function getFullBlob() {
  if (state.fullBlocked !== '') {
    return Promise.reject(new SpoolError(ERR.INTERNAL, state.fullBlocked));
  }
  const promise = (state.fullPromise ??= fetchOutput('full').then((blob) => {
    state.fullBlob = blob;
    return blob;
  }));
  promise.catch(() => {
    if (state.fullPromise === promise) state.fullPromise = null;
  });
  return promise;
}

/**
 * One tile: at once when it is loaded, else its load (which starts now when the page has not
 * come to it yet, so a key for screenshot 9 does not wait for 1 to 8).
 * @param {number} index
 * @returns {Promise<Blob>}
 */
function getTileBlob(index) {
  const entry = state.tiles[index];
  if (!entry) return Promise.reject(new SpoolError(ERR.INTERNAL, TEXT.badCapture));
  if (entry.blob) return Promise.resolve(entry.blob);
  const promise = (entry.loading ??= fetchOutput(index).then((blob) => {
    showTile(index, blob);
    return blob;
  }));
  promise.catch(() => {
    if (entry.loading === promise) entry.loading = null;
  });
  return promise;
}

// ---------------------------------------------------------------------------------------------
// Tiles: chips, previews
// ---------------------------------------------------------------------------------------------

/**
 * Creates the chip of one tile, and in the full page its card and its box in the "For people"
 * column. The previews show a placeholder until the tile is loaded. The small window has no
 * previews.
 * @param {TilePlan} plan
 * @param {number} count
 * @param {{ index: number, outWidth: number, skipHeight: number, visibleHeight: number }} stack
 *   Place of the tile in the "For people" column (see stackLayout in save-plan.js).
 * @returns {TileEntry}
 */
function createTileEntry(plan, count, stack) {
  const index = plan.index;
  const number = index + 1;

  const chip = h('button', 'chip');
  chip.type = 'button';
  chip.dataset['index'] = String(index);
  const mark = h('span', 'chip-mark');
  mark.setAttribute('aria-hidden', 'true');
  chip.append(h('span', 'chip-num', String(number)), mark);
  chip.addEventListener('click', (event) => {
    if (!event.isTrusted) return;
    // A key press on the focused chip (detail 0) right after a copy on return would copy the one
    // after it: the user meant the one that is already on the clipboard.
    if (event.detail === 0 && tray && index === tray.next() && returnCopier.blocksNext(Date.now())) {
      noteAlreadyCopied();
      return;
    }
    requestCopy(index, 'click');
  });
  ui.chips.append(chip);

  /** @type {TileEntry} */
  const entry = {
    plan,
    chip,
    frame: null,
    stackItem: null,
    copyButton: null,
    saveButton: null,
    stack,
    blob: null,
    loading: null,
    url: null,
  };
  if (isWindow) return entry;

  const frame = h('div', 'tile-frame');
  frame.style.aspectRatio = `${plan.outWidth} / ${plan.outHeight}`;
  frame.append(h('span', 'tile-placeholder', 'Loading…'));

  const copyButton = makeButton('Copy', 'copy');
  copyButton.setAttribute('aria-label', `Copy screenshot ${number}`);
  const saveButton = makeButton('Save', 'download');
  saveButton.setAttribute('aria-label', `Save screenshot ${number}`);

  const actions = h('div', 'tile-actions');
  actions.append(copyButton, saveButton);
  const parts = tileLabelParts(index, count, plan.outWidth, plan.outHeight);
  const label = h('p', 'tile-label');
  label.append(h('span', 'tile-name', parts.name), ` · ${parts.size}`);
  const card = h('li', 'tile');
  card.append(frame, label, actions);
  ui.tileGrid.append(card);

  // The rows that the tile above already shows are cut off at the top of this box.
  const stackItem = h('div', 'stack-item');
  if (stack.visibleHeight >= 1) {
    stackItem.style.aspectRatio = `${stack.outWidth} / ${stack.visibleHeight.toFixed(3)}`;
  } else {
    stackItem.hidden = true;
  }
  ui.peopleStack.append(stackItem);

  copyButton.addEventListener('click', (event) => {
    if (event.isTrusted) requestCopy(index, 'click');
  });
  saveButton.addEventListener('click', (event) => {
    if (event.isTrusted) saveItem(index);
  });
  Object.assign(entry, { frame, stackItem, copyButton, saveButton });
  return entry;
}

/**
 * Keeps a loaded tile, and in the full page shows it in the grid and in the "For people" column.
 * Both pictures use the same blob URL, so the browser decodes the tile once, and only when a
 * picture is on screen.
 * @param {number} index
 * @param {Blob} blob
 */
function showTile(index, blob) {
  const entry = state.tiles[index];
  if (!entry || entry.blob) return;
  entry.blob = blob;
  if (!entry.frame || !entry.stackItem) return;
  entry.url = URL.createObjectURL(blob);

  const image = h('img', 'tile-img');
  image.alt = `Preview of screenshot ${index + 1} of ${state.tiles.length}`;
  image.decoding = 'async';
  image.loading = 'lazy';
  image.src = entry.url;
  entry.frame.replaceChildren(image);

  const stackImage = h('img', 'stack-img');
  stackImage.alt = '';
  stackImage.decoding = 'async';
  stackImage.loading = 'lazy';
  stackImage.src = entry.url;
  const { skipHeight, outWidth } = entry.stack;
  if (skipHeight > 0) {
    stackImage.style.marginTop = `${((-skipHeight / outWidth) * 100).toFixed(4)}%`;
  }
  entry.stackItem.replaceChildren(stackImage);
}

/** @param {number} count */
async function loadTiles(count) {
  for (let i = 0; i < count; i += 1) {
    setBuild(`Loading screenshot ${i + 1} of ${count}`, i / count);
    await getTileBlob(i);
  }
  state.tilesReady = true;
  tilesDone.resolve();
  setBuild('', null);
}

// ---------------------------------------------------------------------------------------------
// The tray: chips, line, keys
// ---------------------------------------------------------------------------------------------

/** Timers of the buttons that show "Copied", so a second copy restarts the 1.5 s. */
const flashTimers = new WeakMap();

/**
 * Shows "Copied" with a check on a button for a moment (amber tint, see src/ui/base.css).
 * @param {HTMLButtonElement} button
 * @param {string} text
 */
function flashLabel(button, text) {
  const label = button.querySelector('.sp-btn-label');
  if (!label) return;
  const original = button.dataset['label'] ?? label.textContent ?? '';
  button.dataset['label'] = original;
  button.dataset['flash'] = '';
  label.textContent = text;
  clearTimeout(flashTimers.get(button));
  flashTimers.set(
    button,
    setTimeout(() => {
      delete button.dataset['flash'];
      label.textContent = original;
    }, FLASH_MS),
  );
}

/** Updates every chip, the line under them and the document title from the state. */
function renderTray() {
  if (!tray) return;
  for (const [i, entry] of state.tiles.entries()) {
    const chip = tray.chip(i);
    entry.chip.dataset['state'] = chip.state;
    entry.chip.setAttribute('aria-label', chipName(i, chip));
    entry.chip.title = chipName(i, chip);
    entry.chip.toggleAttribute('aria-busy', chip.state === 'loading');
    if (chip.state === 'clipboard') entry.chip.setAttribute('aria-current', 'true');
    else entry.chip.removeAttribute('aria-current');
  }
  const line = nextStepLine(tray, {
    pending: queue.pending(),
    lastSource: state.lastSource,
    copyOnReturn: returnCopier.willCopy(),
    notice: state.notice,
  });
  if (ui.trayLine.textContent !== line) ui.trayLine.textContent = line;
  document.title = documentTitle(tray, { window: isWindow, title: state.summary?.title ?? '' });
  const refused = returnCopier.refused;
  ui.returnSwitch.hidden = refused;
  ui.returnOff.hidden = !refused;
}

/** @param {string} text */
function setNotice(text) {
  state.notice = text;
  renderTray();
}

function noteAlreadyCopied() {
  if (!tray || tray.onClipboard < 0) return;
  setNotice(alreadyCopiedText(tray.onClipboard));
}

/**
 * Asks the queue for a copy. The clipboard call starts in this turn, so a key press or a click is
 * still fresh for the browser.
 * @param {CopyTarget} what
 * @param {CopySource} source
 */
function requestCopy(what, source) {
  if (!tray) return;
  if (typeof what === 'number' && (what < 0 || what >= tray.count)) return;
  state.notice = '';
  queue.request(what, source);
  renderTray();
}

/** "Copy image" and the F key. Not for a full image that is too tall to copy. @param {CopySource} source */
function copyFullImage(source) {
  const full = state.summary;
  if (state.fullBlocked !== '') {
    setStatus(state.fullBlocked, 'error');
    return;
  }
  // A very tall image decodes to hundreds of MB and can crash this tab: save it or copy a tile.
  if (full && exceedsClipboardLimit(full.widthPx, full.heightPx, MAX_CLIPBOARD_BITMAP_BYTES)) {
    setStatus(TEXT.tooTallToCopy, 'error');
    return;
  }
  requestCopy('full', source);
}

/**
 * After a copy, the focus goes to the chip of the next screenshot (when it was on a chip or
 * nowhere), so the focus ring shows what Space or Enter does next.
 */
function moveFocusToNext() {
  if (!tray) return;
  const active = document.activeElement;
  const onChip = active instanceof HTMLElement && active.classList.contains('chip');
  if (!onChip && active !== document.body && active !== null) return;
  const next = tray.next();
  const index = next >= 0 ? next : tray.onClipboard;
  state.tiles[index]?.chip.focus();
}

/** @param {QueueEvent} event */
function onCopyEvent(event) {
  if (!tray) return;
  const what = event.target;
  switch (event.type) {
    case 'start':
    case 'queued':
      if (typeof what === 'number') tray.loading(what);
      break;
    case 'cancelled':
      if (typeof what === 'number') tray.cancelled(what);
      break;
    case 'copied':
      state.lastSource = event.source;
      state.notice = '';
      if (what === 'full') {
        tray.fullCopied();
        setStatus('Copied the full image to the clipboard.', 'ok');
        flashLabel(ui.copyFull, 'Copied');
      } else {
        tray.copied(what);
        returnCopier.arm();
        const button = state.tiles[what]?.copyButton;
        if (button) flashLabel(button, 'Copied');
        moveFocusToNext();
      }
      break;
    case 'failed': {
      const error = /** @type {any} */ (event.error);
      if (event.source === 'focus') {
        // Nobody pressed a key: no chip turns red. A refusal turns the feature off.
        if (typeof what === 'number') tray.cancelled(what);
        if (returnCopier.failed(error ?? {}, { hasFocus: document.hasFocus() })) {
          setStatus(TEXT.returnRefused, 'error');
        }
        break;
      }
      console.error('Spool: copy failed.', error);
      const reason = copyFailureReason(
        { code: typeof error?.code === 'string' ? error.code : '', message: String(error?.message ?? '') },
        what,
        keys,
      );
      if (typeof what === 'number') tray.failed(what, reason);
      else setStatus(reason, 'error');
      break;
    }
  }
  renderTray();
}

const queue = createCopyQueue({
  write: (image) => navigator.clipboard.write([new ClipboardItem({ 'image/png': image })]),
  load: (what) => (what === 'full' ? getFullBlob() : getTileBlob(what)),
  onEvent: onCopyEvent,
});

/**
 * Where the focus is, for the keys (see keyAction in tray-model.js).
 * @param {EventTarget | null} node
 * @returns {import('./tray-model.js').FocusKind}
 */
function focusKind(node) {
  if (!(node instanceof HTMLElement)) return 'other';
  // The switch is a check box: Space and Enter are its own, the other keys stay the tray's.
  if (node instanceof HTMLInputElement && (node.type === 'checkbox' || node.type === 'radio')) return 'button';
  if (
    node instanceof HTMLInputElement ||
    node instanceof HTMLSelectElement ||
    node instanceof HTMLTextAreaElement ||
    node.isContentEditable
  ) {
    return 'form';
  }
  if (node.classList.contains('chip')) return 'chip';
  if (node.getAttribute('role') === 'tab') return 'tab';
  if (node instanceof HTMLButtonElement || node instanceof HTMLAnchorElement) return 'button';
  // Any other focusable element (the scroll area of the full image) keeps Space and Enter.
  if (node !== document.body && node.tabIndex >= 0) return 'button';
  return 'other';
}

/**
 * Runs what a key asked for.
 * @param {KeyAction} action
 */
function runAction(action) {
  if (!tray) return;
  const step = planAction(action, tray, { blocksNext: returnCopier.blocksNext(Date.now()) });
  if (step === null) return;
  switch (step.type) {
    case 'copy':
      if (step.target === 'full') copyFullImage('key');
      else requestCopy(step.target, 'key');
      break;
    case 'notice':
      setNotice(step.text);
      break;
    case 'save':
      saveAll();
      break;
    case 'close':
      closeWindow();
      break;
  }
}

addEventListener('keydown', (event) => {
  if (!event.isTrusted || !tray) return;
  const focus = focusKind(event.target);
  let action = keyAction(event, focus, { window: isWindow });
  // Space or Enter on the chip that is on the clipboard copies the next one: pressing that chip
  // again would copy the same screenshot.
  if (
    !action &&
    focus === 'chip' &&
    (event.key === ' ' || event.key === 'Enter') &&
    !event.repeat &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.shiftKey &&
    !event.metaKey &&
    event.target instanceof HTMLElement &&
    Number(event.target.dataset['index']) === tray.onClipboard
  ) {
    action = { type: 'next' };
  }
  if (!action) return;
  event.preventDefault();
  runAction(action);
});

// ---------------------------------------------------------------------------------------------
// Copy the next one when I come back
// ---------------------------------------------------------------------------------------------

function onReturn() {
  if (!tray) return;
  // Back from another app with the focus on the switch: Space would flip it. The focus goes back
  // to the chips, where Space copies the next screenshot.
  if (document.hasFocus() && document.activeElement === ui.returnInput) {
    const next = tray.next();
    state.tiles[next >= 0 ? next : Math.max(0, tray.onClipboard)]?.chip.focus();
  }
  const next = returnCopyTarget(returnCopier, tray, { hasFocus: document.hasFocus(), now: Date.now() });
  if (next >= 0) requestCopy(next, 'focus');
}

addEventListener('blur', (event) => {
  if (event.target === window) returnCopier.left();
});
addEventListener('focus', (event) => {
  if (event.target !== window) return;
  onReturn();
  void refreshSaveTarget();
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') returnCopier.left();
  else {
    onReturn();
    void refreshSaveTarget();
  }
});

ui.returnInput.addEventListener('change', () => {
  const on = ui.returnInput.checked;
  returnCopier.setEnabled(on);
  renderTray();
  saveSettings({ copyOnFocus: on }).catch((error) => {
    console.error('Spool: could not store the setting.', error);
    setStatus('Could not store the setting.', 'error');
  });
});

// The other Spool page (the small window, or Settings) can change the setting.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'sync' || !Object.hasOwn(changes, SETTINGS_STORAGE_KEY)) return;
  const next = normalizeSettings(changes[SETTINGS_STORAGE_KEY]?.newValue);
  settings = next;
  returnCopier.setEnabled(next.copyOnFocus);
  ui.returnInput.checked = next.copyOnFocus;
  renderTray();
});

// ---------------------------------------------------------------------------------------------
// Save
// ---------------------------------------------------------------------------------------------

/** @returns {import('./save-plan.js').SaveDeps} */
function saveDeps() {
  return {
    target: state.saveTarget,
    requestPermission: (handle) => requestFolderPermission(handle),
    send: (item) =>
      request(
        makeMessage(MSG.OFF_LAST_SAVE, {
          sessionId: state.sessionId,
          item,
          saveTiles: settings.saveTiles,
          saveFull: settings.saveFull,
          folderName: settings.folderName,
        }),
      ),
  };
}

/**
 * True when two save targets are the same folder: the same label and, for a folder, the same
 * entry (a folder chosen again elsewhere can have the same name).
 * @param {import('./save-plan.js').SaveTargetLike} a
 * @param {import('./save-plan.js').SaveTargetLike} b
 * @returns {Promise<boolean>}
 */
async function sameTarget(a, b) {
  if (targetLabel(a) !== targetLabel(b)) return false;
  if (!a || !b) return a === b;
  try {
    return await /** @type {FileSystemDirectoryHandle} */ (a.handle).isSameEntry(
      /** @type {FileSystemDirectoryHandle} */ (b.handle),
    );
  } catch {
    return false;
  }
}

/**
 * Reads the save target again (the page got the focus back: the user may have chosen a folder in
 * Settings meanwhile). When it changed, the Save button names the new place and saves there; a
 * Save area that says "Saved", or a save on its way, stays as it is. Never rejects.
 */
async function refreshSaveTarget() {
  // Before the page is built the first read is still on its way.
  if (!state.summary || !tray) return;
  /** @type {import('./save-plan.js').SaveTargetLike} */
  let next;
  try {
    next = await readSaveTarget();
  } catch {
    return; // Could not read: keep what the page knows rather than guess "no folder".
  }
  if (await sameTarget(state.saveTarget, next)) return;
  state.saveTarget = next;
  if (saveButton.state === 'saving' || saveButton.state === 'saved') return;
  applySaveView(
    initialSaveView(state.summary.save, {
      autoSave: settings.autoSave,
      saveFlag: target.save,
      target: state.saveTarget,
    }),
  );
}

/**
 * Shows a state of the Save area.
 * @param {SaveView} view
 */
function applySaveView(view) {
  ui.saveNote.textContent = view.text;
  ui.saveNote.dataset['tone'] = view.tone;
  ui.saveNote.hidden = view.text === '';
  saveButton.show(view);
  const settingsButton = view.button === 'settings';
  ui.save.hidden = settingsButton;
  ui.saveSettings.hidden = !settingsButton;
  ui.save.disabled = view.button !== 'save';
  ui.save.dataset['saved'] = String(view.button === 'saved');
  ui.saveLabel.textContent = view.button === 'saved' ? 'Saved' : saveButtonLabel(state.saveTarget);
  ui.showFolder.hidden = !view.showFolder;
  // What a save includes matters only while there is something to save.
  ui.saveHint.hidden = view.button !== 'save';
}

/**
 * Counts a save that is on its way. While one is, leaving the window and coming back is not a
 * return: a permission prompt takes the focus away and gives it back.
 * @param {number} delta  +1 or -1.
 */
function countSave(delta) {
  state.savesRunning += delta;
  returnCopier.hold(state.savesRunning > 0);
}

/** The main Save button and the S key. Starts in the same turn as the click (see startSave). */
function saveAll() {
  if (!saveButton.begin()) return;
  const outcome = startSave('all', saveDeps());
  ui.save.disabled = true;
  ui.saveLabel.textContent = TEXT.saving;
  countSave(1);
  void outcome.then((result) => {
    countSave(-1);
    const view = saveOutcomeView(result, 'all', keys);
    if (view.tone === 'error') console.error('Spool: save failed.', result);
    applySaveView(view);
  });
}

/**
 * The Save button of one screenshot, and "Save full image". The main Save button keeps its state.
 * @param {number | 'full'} item
 */
function saveItem(item) {
  const outcome = startSave(item, saveDeps());
  countSave(1);
  setStatus(TEXT.saving);
  void outcome.then((result) => {
    countSave(-1);
    const view = saveOutcomeView(result, item, keys);
    if (view.tone === 'error') console.error('Spool: save failed.', result);
    setStatus(view.text, view.tone);
    if (view.showFolder) ui.showFolder.hidden = false;
  });
}

ui.save.addEventListener('click', (event) => {
  if (event.isTrusted) saveAll();
});
ui.saveFull.addEventListener('click', (event) => {
  if (event.isTrusted) saveItem('full');
});
ui.saveSettings.addEventListener('click', () => openSettings('save'));
ui.showFolder.addEventListener('click', () => {
  void showInFolder();
});

/** Reveals the last file that a save put in Downloads, or the Downloads folder. */
async function showInFolder() {
  const id = await recallSaveDownload();
  try {
    if (id !== undefined) {
      const [item] = await chrome.downloads.search({ id });
      if (item && item.exists !== false) {
        chrome.downloads.show(id);
        return;
      }
    }
    chrome.downloads.showDefaultFolder();
  } catch (error) {
    console.error('Spool: could not show the folder.', error);
    setStatus('Could not show the folder.', 'error');
  }
}

/** @param {string} [section] */
function openSettings(section) {
  const url = chrome.runtime.getURL(section ? `${PATHS.options}#${section}` : PATHS.options);
  chrome.tabs.create({ url }).catch(() => setStatus('Could not open the settings.', 'error'));
}

// ---------------------------------------------------------------------------------------------
// Window, hints, keys
// ---------------------------------------------------------------------------------------------

function closeWindow() {
  chrome.windows
    .getCurrent()
    .then((win) => (win.id === undefined ? window.close() : chrome.windows.remove(win.id)))
    .catch(() => window.close());
}

/** The keys of the two commands, as the browser has them now (the user can change them). */
async function loadKeys() {
  try {
    const commands = await chrome.commands.getAll();
    /** @param {string} name */
    const shortcutOf = (name) => commands.find((c) => c.name === name)?.shortcut;
    const start = shortcutOf(COMMANDS.START);
    const insert = shortcutOf(COMMANDS.INSERT);
    const startParts = start === undefined ? null : shortcutParts(start, PLATFORM);
    const insertParts = insert === undefined ? null : shortcutParts(insert, PLATFORM);
    keys = {
      start: startParts === null ? keys.start : joinKeys(startParts, PLATFORM),
      insert: insertParts === null ? keys.insert : joinKeys(insertParts, PLATFORM),
      insertParts: insertParts ?? keys.insertParts,
    };
  } catch {
    // The default keys are right unless the user changed them.
  }
}

/**
 * "In a chat tab: press Alt+Shift+V, click 1, then paste once per screenshot. In a desktop app or a
 * terminal: use this page, or press Desktop app." The key is the one that the browser has for the
 * paste command. "Desktop app" is the button that opens the small window, named as on the cards.
 */
function showInsertHint() {
  const desktop = 'In a desktop app or a terminal: use this page, or press Desktop app.';
  if (keys.insertParts.length === 0) {
    ui.insertHint.textContent = desktop;
    return;
  }
  ui.insertHint.replaceChildren(
    'In a chat tab: press ',
    ...keycaps(keys.insertParts),
    `, click 1, then paste once per screenshot. ${desktop}`,
  );
}

/**
 * The line of keys under the chips: "1–9 copy that screenshot · Space next · ← previous · F full
 * image · S save · Esc close".
 * @param {number} count
 */
function showKeysHelp(count) {
  /** @type {Array<[string[], string]>} */
  const entries = [];
  if (count === 1) entries.push([['1'], 'copies it']);
  else if (count <= 9) entries.push([['1', `${count}`], 'copy that screenshot']);
  else entries.push([['1', '9', '0'], count === 10 ? 'copy that screenshot (0 is 10)' : 'copy screenshots 1 to 10']);
  entries.push([['Space'], 'next'], [['←'], 'previous']);
  if (state.fullBlocked === '') entries.push([['F'], 'full image']);
  entries.push([['S'], 'save']);
  if (isWindow) entries.push([['Esc'], 'close']);
  /** @type {Array<Node | string>} */
  const content = [];
  entries.forEach(([caps, text], i) => {
    if (i > 0) content.push(' · ');
    caps.forEach((cap, j) => {
      if (j > 0) content.push(caps.length === 2 ? '–' : ', ');
      content.push(h('kbd', 'sp-kbd', cap));
    });
    content.push(` ${text}`);
  });
  ui.keysHelp.replaceChildren(...content);
}

// ---------------------------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------------------------

/**
 * The text of a failure that ends the page.
 * @param {unknown} error
 * @returns {string}
 */
function fatalText(error) {
  if (error instanceof SpoolError) {
    if (error.code === ERR.CAPTURE_REPLACED) return replacedPageText(keys);
    if (error.code === ERR.CAPTURE_EXPIRED) return expiredText(keys);
    return error.message;
  }
  return TEXT.buildFailed;
}

/**
 * @param {FinishSummary} summary
 * @param {TilePlan[]} plan
 */
function buildPage(summary, plan) {
  const count = plan.length;
  ui.pageTitle.textContent = summary.title || 'Untitled capture';
  ui.summary.textContent = isWindow
    ? windowSubtitle(count, summary.sourceHost)
    : summaryLine({ createdAt: summary.createdAt, widthPx: summary.widthPx, heightPx: summary.heightPx });

  // The full image: its size is known now, the picture loads on the first copy.
  if (summary.fullBytes === 0) state.fullBlocked = TEXT.fullFailed;
  else if (summary.fullBytes > MAX_TRANSFER_BYTES) state.fullBlocked = TEXT.fullTooLarge;
  ui.fullInfo.textContent =
    state.fullBlocked === ''
      ? `${formatDimensions(summary.widthPx, summary.heightPx)} · ${formatBytes(summary.fullBytes)}`
      : state.fullBlocked;
  ui.tabAiCount.textContent = plural(count, 'screenshot');
  ui.tabPeopleCount.textContent = '1 image';
  renderWarnings(summary.warnings);

  const stacks = stackLayout(plan);
  state.tiles = plan.map((tile, i) =>
    createTileEntry(tile, count, /** @type {(typeof stacks)[number]} */ (stacks[i])),
  );
  tray = createTray(count);
  showKeysHelp(count);
  if (!isWindow) showInsertHint();

  // Save: the target and the settings are loaded already, so the click needs no `await`.
  try {
    ui.saveHint.textContent = saveAllHint(
      savePlan({
        root: settings.folderName,
        base: captureBaseName(new Date(summary.createdAt), summary.title),
        tileCount: count,
        includeTiles: settings.saveTiles,
        includeFull: settings.saveFull,
        fitsOneImage: summary.fitsOneImage,
      }),
    );
  } catch {
    ui.saveHint.textContent = '';
  }
  applySaveView(
    initialSaveView(summary.save, {
      autoSave: settings.autoSave,
      saveFlag: target.save,
      target: state.saveTarget,
    }),
  );

  ui.returnInput.checked = settings.copyOnFocus;
  returnCopier.setEnabled(settings.copyOnFocus);
  const fullHash = resultHash(state.sessionId);
  ui.openFull.href = `result.html#${fullHash}`;

  refreshButtons();
  renderTray();
  showContent();

  const focus = focusOnOpen({ saveFlag: target.save, window: isWindow, button: saveButton.state });
  if (focus === 'save') ui.save.focus();
  else if (focus === 'settings') ui.saveSettings.focus();
  else if (focus === 'first-chip') state.tiles[0]?.chip.focus();
}

async function main() {
  if (!target.sessionId) throw new SpoolError(ERR.SESSION_NOT_FOUND, TEXT.notInMemory);
  const keysReady = loadKeys();
  // The save target and the settings load next to the summary: a Save click must not wait.
  const targetReady = getSaveTarget().then((value) => {
    state.saveTarget = value;
  });
  const settingsReady = loadSettings()
    .catch(() => DEFAULT_SETTINGS)
    .then((value) => {
      settings = value;
    });

  setLoad('Loading the capture', 0);
  /** @type {Record<string, any>} */
  let reply;
  try {
    reply = await request(makeMessage(MSG.OFF_LAST_INFO, { sessionId: target.sessionId }));
  } finally {
    await keysReady;
  }
  const { summary, plan } = readSummary(reply['summary']);
  state.summary = summary;
  debugApi.summary = summary;
  debugApi.tilePlan = plan;
  debugApi.manifest = {
    sessionId: summary.sessionId,
    title: summary.title,
    sourceHost: summary.sourceHost,
    createdAt: summary.createdAt,
    widthPx: summary.widthPx,
    totalHeightPx: summary.heightPx,
    scale: 0,
    slices: [],
    warnings: summary.warnings,
  };
  await Promise.all([targetReady, settingsReady]);

  buildPage(summary, plan);
  await loadTiles(plan.length);
  setPageState('ready');
}

ui.copyFull.addEventListener('click', (event) => {
  if (event.isTrusted) copyFullImage('click');
});
ui.openSettings.addEventListener('click', () => {
  chrome.runtime.openOptionsPage().catch(() => setStatus('Could not open the settings.', 'error'));
});
ui.smallWindow.addEventListener('click', () => {
  if (!state.sessionId) return;
  const url = chrome.runtime.getURL(`${PATHS.result}#${resultHash(state.sessionId, { window: true })}`);
  // The small window takes over: this page stops copying when it gets the focus back, so the two
  // pages do not both write the clipboard.
  returnCopier.disarm();
  renderTray();
  chrome.windows
    .create({ url, type: 'popup', width: 420, height: 560 })
    .catch(() => setStatus('Could not open the small window.', 'error'));
});
ui.openFull.addEventListener('click', (event) => {
  event.preventDefault();
  if (!state.sessionId) return;
  const url = chrome.runtime.getURL(`${PATHS.result}#${resultHash(state.sessionId)}`);
  chrome.tabs.create({ url }).catch(() => setStatus('Could not open the full page.', 'error'));
});
for (const tab of [ui.tabAi, ui.tabPeople]) {
  tab.addEventListener('click', () => selectTab(tab === ui.tabAi ? 'ai' : 'people'));
  // Arrow keys, Home and End move between the two tabs (the tab pattern of the ARIA guide).
  tab.addEventListener('keydown', (event) => {
    const tabKeys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
    if (!tabKeys.includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'ArrowLeft' || event.key === 'Home' ? 'ai' : 'people';
    selectTab(next, true);
  });
}

addEventListener('pagehide', (event) => {
  if (event.persisted) return;
  for (const tile of state.tiles) {
    if (tile.url) URL.revokeObjectURL(tile.url);
  }
});

document.body.dataset['view'] = isWindow ? 'window' : 'page';
setPageState('loading');
main().catch((error) => {
  console.error('Spool: the capture page failed.', error);
  tilesDone.reject(error);
  showFatal(fatalText(error));
});
