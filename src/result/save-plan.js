// @ts-check
/**
 * Pure helpers for the capture page. No DOM and no `chrome.*` calls, so Node unit tests can import
 * this file. It holds: what a save includes, the Save click (with its dependencies passed in) and
 * the texts of its outcome, the checks of the summary that the page reads (the save state and the
 * tile plan), number and date formatting, the layout of the "For people" column, and the base64 to
 * Blob step (the decoder is in src/render/util.js).
 *
 * The capture page writes no file itself: the offscreen document writes (`offscreen/last-save`),
 * into the chosen folder or, when no folder is chosen, into Downloads (docs/contracts.md 6.2, 8.3).
 */

import { formatSaveLabel, targetPlace } from '../lib/labels.js';
import { captureFiles } from '../lib/names.js';
import { base64ToBytes } from '../render/util.js';

/** @typedef {import('../shared/types.js').SaveInfo} SaveInfo */
/** @typedef {import('../shared/types.js').TilePlan} TilePlan */
/** @typedef {import('./tray-model.js').KeyTexts} KeyTexts */

// ---------------------------------------------------------------------------------------------
// What a save includes
// ---------------------------------------------------------------------------------------------

/**
 * One file of a save.
 * @typedef {Object} SaveItem
 * @property {'tile' | 'full'} kind
 * @property {number} [index]  0-based tile index. Present for tiles only.
 * @property {string} filename Path relative to Downloads: "<root>/<folders>/<file name>".
 */

/**
 * Lists the files of a save, in save order: the full image, then the tiles. The names and folders
 * are the ones of the capture itself (`captureFiles` in src/lib/names.js, docs/contracts.md
 * section 7.3): the full image flat as "<base>.png", the tiles in "Spool for AI/<base>/". One
 * tile that fits is one flat file, never two. The page uses the list for the hint under Save.
 * @param {{ root: string, base: string, tileCount: number, includeTiles: boolean,
 *   includeFull: boolean, fitsOneImage?: boolean }} input
 *   `root` is the folder in Downloads (the folder name of the settings). `base` is
 *   captureBaseName(date, title).
 * @returns {SaveItem[]}
 */
export function savePlan({ root, base, tileCount, includeTiles, includeFull, fitsOneImage }) {
  const prefix = root === '' ? '' : `${root}/`;
  return captureFiles({
    base,
    tileCount,
    saveTiles: includeTiles,
    saveFull: includeFull,
    ...(fitsOneImage === undefined ? {} : { fitsOneImage }),
  }).map((file) => ({
    kind: file.kind,
    ...(file.index === undefined ? {} : { index: file.index }),
    filename: `${prefix}${file.path.join('/')}`,
  }));
}

/**
 * Says what Save writes, from the planned files: "Saves 8 screenshots and the full image."
 * The settings never turn both kinds off, so an empty plan gives no text.
 * @param {ReadonlyArray<{ kind: 'tile' | 'full' }>} items  The result of savePlan().
 * @returns {string}
 */
export function saveAllHint(items) {
  const tiles = items.filter((item) => item.kind === 'tile').length;
  const full = items.some((item) => item.kind === 'full');
  if (tiles > 0 && full) return `Saves ${plural(tiles, 'screenshot')} and the full image.`;
  if (tiles > 0) return `Saves ${plural(tiles, 'screenshot')}.`;
  if (full) return 'Saves the full image.';
  return '';
}

// ---------------------------------------------------------------------------------------------
// The summary: save state and tile plan
// ---------------------------------------------------------------------------------------------

/**
 * A `SaveInfo` from a reply or a summary, field by field. Anything that is not valid falls back
 * to "not saved".
 * @param {unknown} raw
 * @returns {SaveInfo}
 */
export function readSaveInfo(raw) {
  const s = /** @type {Record<string, any>} */ (typeof raw === 'object' && raw !== null ? raw : {});
  const text = (/** @type {unknown} */ v) => (typeof v === 'string' && v !== '' ? v : '');
  const count = (/** @type {unknown} */ v) =>
    Number.isSafeInteger(v) && /** @type {number} */ (v) > 0 ? /** @type {number} */ (v) : 0;
  const files = count(s['files']);
  const failed = count(s['failed']);
  return {
    location: s['location'] === 'folder' || s['location'] === 'downloads' ? s['location'] : 'none',
    label: text(s['label']),
    files,
    needsPermission: s['needsPermission'] === true,
    ...(s['folderMissing'] === true ? { folderMissing: true } : {}),
    ...(text(s['error']) ? { error: text(s['error']) } : {}),
    ...(failed > 0 ? { failed } : {}),
    ...(text(s['folderLabel']) ? { folderLabel: text(s['folderLabel']) } : {}),
  };
}

/**
 * The tile plan of a capture, from `FinishSummary.tiles`. The offscreen document cut the tiles
 * and only it can know the cuts, so the page never computes a plan. Null when the plan is missing
 * or not valid: then the page cannot show the capture.
 * @param {unknown} raw
 * @param {number} tileCount  `FinishSummary.tileCount`.
 * @returns {TilePlan[] | null}
 */
export function readTilePlan(raw, tileCount) {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length !== tileCount) return null;
  /** @type {TilePlan[]} */
  const plan = [];
  for (const [i, entry] of raw.entries()) {
    if (typeof entry !== 'object' || entry === null) return null;
    const t = /** @type {Record<string, unknown>} */ (entry);
    const int = (/** @type {unknown} */ v, /** @type {number} */ min) =>
      Number.isSafeInteger(v) && /** @type {number} */ (v) >= min;
    if (t['index'] !== i || !int(t['srcY'], 0) || !int(t['srcHeight'], 1)) return null;
    if (!int(t['outWidth'], 1) || !int(t['outHeight'], 1)) return null;
    plan.push({
      index: i,
      srcY: /** @type {number} */ (t['srcY']),
      srcHeight: /** @type {number} */ (t['srcHeight']),
      outWidth: /** @type {number} */ (t['outWidth']),
      outHeight: /** @type {number} */ (t['outHeight']),
    });
  }
  return plan;
}

// ---------------------------------------------------------------------------------------------
// Save: the click and its outcome
// ---------------------------------------------------------------------------------------------

/**
 * Where a save goes: the chosen folder (`getSaveTarget()` of src/ui/folder-store.js), or null
 * when no folder is chosen (then the offscreen document saves in Downloads).
 * @typedef {{ handle: { name: string }, subPath: readonly string[] } | null} SaveTargetLike
 */

/**
 * What one save writes: 'all' (the main Save button), 'full', or a tile index.
 * @typedef {import('../shared/types.js').SaveItem} SaveWhat
 */

/**
 * @typedef {Object} SaveDeps
 * @property {SaveTargetLike} target  Loaded when the page opened, so the click needs no `await`.
 * @property {(handle: any) => Promise<string>} requestPermission  `requestFolderPermission`.
 * @property {(item: SaveWhat) => Promise<Record<string, any>>} send  Sends `offscreen/last-save`
 *   and gives the reply data; throws `{ code, message }` (a SpoolError) for an error reply.
 */

/**
 * @typedef {{ kind: 'not-granted', place: string } |
 *   { kind: 'reply', save: SaveInfo, place: string } |
 *   { kind: 'error', code: string, message: string, place: string }} SaveOutcome
 */

/**
 * The place of the chosen folder ("Pictures › Screenshots"), or '' when no folder is chosen.
 * @param {SaveTargetLike} target
 * @returns {string}
 */
export function folderPlace(target) {
  if (!target) return '';
  const name = typeof target.handle?.name === 'string' ? target.handle.name : '';
  return targetPlace(name, target.subPath ?? []) || 'the chosen folder';
}

/**
 * What tells one save target from another: the folder and its sub folders as the offscreen
 * document labels them ("Pictures/Screenshots"), or '' when no folder is chosen.
 * @param {SaveTargetLike} target
 * @returns {string}
 */
export function targetLabel(target) {
  if (!target) return '';
  const name = typeof target.handle?.name === 'string' ? target.handle.name : '';
  return [name, ...(target.subPath ?? [])].join('/');
}

/**
 * True when the folder state of a save (`needsPermission`, `folderMissing`) is about the folder
 * that is chosen now. A folder chosen since then (or Downloads) makes it old news.
 * @param {SaveInfo} save
 * @param {SaveTargetLike} target
 * @returns {boolean}
 */
function aboutTarget(save, target) {
  if (!target) return false;
  return !save.folderLabel || save.folderLabel === targetLabel(target);
}

/**
 * The label of the main Save button: "Save to Pictures › Screenshots", or "Save to Downloads"
 * when no folder is chosen.
 * @param {SaveTargetLike} target
 * @returns {string}
 */
export function saveButtonLabel(target) {
  return target ? `Save to ${folderPlace(target)}` : 'Save to Downloads';
}

/**
 * Runs one save. Call it straight from the click (or key) handler: with a chosen folder its first
 * statement is the permission request, with no `await` before it, because the browser shows the
 * prompt only while the click is fresh. Without a folder the message goes out at once (to
 * Downloads). The returned promise never rejects.
 * @param {SaveWhat} item
 * @param {SaveDeps} deps
 * @returns {Promise<SaveOutcome>}
 */
export function startSave(item, deps) {
  const asked = deps.target ? deps.requestPermission(deps.target.handle) : null;
  return finishSave(item, asked, deps);
}

/**
 * @param {SaveWhat} item
 * @param {Promise<string> | null} asked
 * @param {SaveDeps} deps
 * @returns {Promise<SaveOutcome>}
 */
async function finishSave(item, asked, deps) {
  const place = folderPlace(deps.target);
  if (asked) {
    /** @type {string} */
    let permission;
    try {
      permission = await asked;
    } catch {
      permission = 'prompt';
    }
    if (permission !== 'granted') return { kind: 'not-granted', place };
  }
  try {
    const reply = await deps.send(item);
    return { kind: 'reply', save: readSaveInfo(reply['save']), place };
  } catch (error) {
    const e = /** @type {Record<string, unknown>} */ (typeof error === 'object' && error !== null ? error : {});
    return {
      kind: 'error',
      code: typeof e['code'] === 'string' ? e['code'] : '',
      message: typeof e['message'] === 'string' ? e['message'] : '',
      place,
    };
  }
}

/**
 * What the Save area shows.
 * - `text`: the line above the button ('' for none).
 * - `button`: 'save' (the Save button, enabled), 'saved' ("Saved", disabled), 'settings' (the
 *   button opens Settings, because the folder is gone).
 * - `showFolder`: offer "Show in folder" (a save in Downloads: the browser can reveal it; a folder
 *   cannot be revealed).
 * @typedef {{ text: string, tone: 'info' | 'ok' | 'warn' | 'error',
 *   button: 'save' | 'saved' | 'settings', showFolder: boolean }} SaveView
 */

/** @param {SaveInfo} save @param {string} place */
function savedWhere(save, place) {
  return formatSaveLabel(save.label) || place || 'the chosen folder';
}

/** @param {SaveInfo} save @param {string} place */
function folderOf(save, place) {
  return formatSaveLabel(save.folderLabel ?? '') || place || 'The chosen folder';
}

/** @param {string} text @returns {string} The text with a capital first letter. */
function capital(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** @param {SaveWhat} item @returns {string} */
function itemName(item) {
  if (item === 'full') return 'the full image';
  if (typeof item === 'number') return `screenshot ${item + 1}`;
  return 'the files';
}

/**
 * The text of a save error with the count of the files that did not save: "The disk is full. 3 of
 * 13 files didn't save."
 * @param {SaveInfo} save
 * @returns {string}
 */
function errorText(save) {
  const error = save.error ?? 'Could not save the files.';
  const sentence = /[.!?]$/.test(error) ? error : `${error}.`;
  if (!save.failed) return sentence;
  return `${sentence} ${save.failed} of ${save.files + save.failed} files didn't save.`;
}

/**
 * The Save area after a save. For the main button (`item: 'all'`) the view replaces the Save area;
 * for one item (a screenshot, the full image) only `text` is used and the main button keeps its
 * state (docs/contracts.md 8.3: such a save does not change `summary.save`).
 * @param {SaveOutcome} outcome
 * @param {SaveWhat} item
 * @param {KeyTexts} keys
 * @returns {SaveView}
 */
export function saveOutcomeView(outcome, item, keys) {
  const all = item === 'all';
  if (outcome.kind === 'not-granted') {
    return {
      text: `Chrome did not give access to ${outcome.place || 'the chosen folder'}. Click Save to try again.`,
      tone: 'error',
      button: 'save',
      showFolder: false,
    };
  }
  if (outcome.kind === 'error') {
    let text = `Could not save ${itemName(item)}. Try again.`;
    if (outcome.code === 'E_CAPTURE_EXPIRED') {
      text = keys.start === ''
        ? 'This capture has expired, so it cannot be saved. Capture again.'
        : `This capture has expired, so it cannot be saved. Capture again with ${keys.start}.`;
    } else if (outcome.code === 'E_CAPTURE_REPLACED') {
      text = 'A newer capture replaced this one, so it cannot be saved.';
    }
    return { text, tone: 'error', button: 'save', showFolder: false };
  }
  const { save, place } = outcome;
  if (save.folderMissing) {
    return {
      text: `${capital(folderOf(save, place))} is missing. Choose a folder in Settings.`,
      tone: 'error',
      button: 'settings',
      showFolder: false,
    };
  }
  if (save.needsPermission) {
    return {
      text: `Chrome did not give access to ${folderOf(save, place)}. Click Save to try again.`,
      tone: 'error',
      button: 'save',
      showFolder: false,
    };
  }
  if (save.error) {
    return { text: errorText(save), tone: 'error', button: 'save', showFolder: save.files > 0 && save.location === 'downloads' };
  }
  if (save.files < 1 || save.location === 'none') {
    return { text: 'Nothing was saved. Try again.', tone: 'error', button: 'save', showFolder: false };
  }
  const where = savedWhere(save, place);
  return {
    text: all ? `Saved ${plural(save.files, 'file')} in ${where}.` : `Saved ${itemName(item)} in ${where}.`,
    tone: 'ok',
    button: all ? 'saved' : 'save',
    showFolder: save.location === 'downloads',
  };
}

/**
 * The Save area when the page opens, from `summary.save` (the latest save of the capture).
 * - Saved: "Saved N files in <place>." and the button reads "Saved".
 * - Not saved because of the folder, when auto-save is on or the page was opened to save: "Not
 *   saved: <folder> needs your permission." / "Not saved: <folder> is missing. Choose a folder in
 *   Settings." For a folder that is missing the button opens Settings: asking Chrome for access to
 *   a folder that is gone cannot help.
 * - Opened to save (`&save`): "One click: Chrome needs it to save to <folder>."
 * - Otherwise nothing: not saving is the default, and the page does not nag about it.
 * The folder state counts only while that folder is the chosen one (`target`): the page reads the
 * target again when it gets the focus back, and a folder chosen since then can be saved to.
 * @param {SaveInfo} save
 * @param {{ autoSave: boolean, saveFlag: boolean, target: SaveTargetLike }} input
 * @returns {SaveView}
 */
export function initialSaveView(save, { autoSave, saveFlag, target }) {
  const place = folderPlace(target);
  const none = /** @type {SaveView} */ ({ text: '', tone: 'info', button: 'save', showFolder: false });
  if (save.files > 0 && save.location !== 'none') {
    const where = savedWhere(save, place);
    const saved = `Saved ${plural(save.files, 'file')} in ${where}.`;
    if (save.error) {
      return { text: `${saved} ${errorText(save)}`, tone: 'error', button: 'save', showFolder: save.location === 'downloads' };
    }
    return { text: saved, tone: 'ok', button: 'saved', showFolder: save.location === 'downloads' };
  }
  const current = aboutTarget(save, target);
  if ((autoSave || saveFlag) && save.folderMissing && current) {
    return {
      ...none,
      text: `Not saved: ${folderOf(save, place)} is missing. Choose a folder in Settings.`,
      tone: 'warn',
      button: 'settings',
    };
  }
  if (saveFlag) {
    return target
      ? { ...none, text: `One click: Chrome needs it to save to ${place}.`, tone: 'warn' }
      : { ...none, text: 'One click saves this capture to Downloads.', tone: 'info' };
  }
  if (autoSave && save.needsPermission && current) {
    return { ...none, text: `Not saved: ${folderOf(save, place)} needs your permission.`, tone: 'warn' };
  }
  return none;
}

/**
 * The state of the main Save button. A save starts only from 'save': not while one is on its
 * way, not after a save that wrote everything ("Saved"), and not when the folder is gone (the
 * button opens Settings then). So a saved capture is never saved twice from this page.
 */
export function createSaveButton() {
  /** @type {'save' | 'saving' | SaveView['button']} */
  let state = 'save';
  return {
    get state() {
      return state;
    },
    /** @returns {boolean} True when a save may start now (the state is then 'saving'). */
    begin() {
      if (state !== 'save') return false;
      state = 'saving';
      return true;
    },
    /** A view was shown (on open, or after a save). @param {SaveView} view */
    show(view) {
      state = view.button;
    },
  };
}

/**
 * What gets the focus when the page opens. Opened to save (`&save`): the Save button (or "Open
 * Settings" when the folder is gone), because one click there finishes the save. The small window:
 * the first chip, so Space copies screenshot 1. The full page in a tab: nothing.
 * @param {{ saveFlag: boolean, window: boolean, button: 'saving' | SaveView['button'] }} input
 *   `button`: the state of the main Save button (createSaveButton).
 * @returns {'save' | 'settings' | 'first-chip' | null}
 */
export function focusOnOpen({ saveFlag, window, button }) {
  if (saveFlag && button === 'save') return 'save';
  if (saveFlag && button === 'settings') return 'settings';
  return window ? 'first-chip' : null;
}

// ---------------------------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------------------------

/**
 * Whole number with comma separators, independent of the browser locale: 18240 -> "18,240".
 * @param {number} n
 * @returns {string}
 */
export function formatInt(n) {
  const rounded = Number.isFinite(n) ? Math.round(n) : 0;
  return String(rounded).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/**
 * Image size, for example "1,500 × 18,240 px".
 * @param {number} width
 * @param {number} height
 * @returns {string}
 */
export function formatDimensions(width, height) {
  return `${formatInt(width)} × ${formatInt(height)} px`;
}

/**
 * File size with 1024-based units, for example "12.3 MB".
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (unit < units.length - 1 && Math.round(value * 10) / 10 >= 1024) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[unit]}`;
}

/**
 * The two parts of the label under an AI screenshot preview: the name ("Screenshot 3 of 8") and
 * the size ("1,500 × 2,576 px"). The page shows the name in a stronger weight.
 * @param {number} index  0-based.
 * @param {number} count
 * @param {number} width
 * @param {number} height
 * @returns {{ name: string, size: string }}
 */
export function tileLabelParts(index, count, width, height) {
  return { name: `Screenshot ${index + 1} of ${count}`, size: formatDimensions(width, height) };
}

/**
 * @param {number} n
 * @param {string} noun  Singular form. The plural adds "s".
 * @returns {string}
 */
export function plural(n, noun) {
  return `${formatInt(n)} ${noun}${n === 1 ? '' : 's'}`;
}

/**
 * Date and time of the capture, the same in every locale: "Nov 6, 2026, 10:42 AM".
 * @param {number} ms  Milliseconds since the epoch.
 * @param {string} [timeZone]  IANA name. The default is the time zone of the browser.
 * @returns {string}  An empty string when `ms` is not a time.
 */
export function formatDateTime(ms, timeZone) {
  if (!Number.isFinite(ms)) return '';
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    ...(timeZone ? { timeZone } : {}),
  })
    .format(date)
    .replace(/[  ]/g, ' ');
}

/**
 * Line under the page title, for example "Nov 6, 2026, 10:42 AM · 1,500 × 11,980 px · 8 parts".
 * A part that is not known is left out.
 * @param {{ createdAt?: number, widthPx: number, heightPx: number, partCount?: number,
 *   timeZone?: string }} input
 * @returns {string}
 */
export function summaryLine({ createdAt, widthPx, heightPx, partCount, timeZone }) {
  const when = createdAt === undefined ? '' : formatDateTime(createdAt, timeZone);
  return [
    when,
    formatDimensions(widthPx, heightPx),
    partCount === undefined ? '' : plural(partCount, 'part'),
  ]
    .filter((part) => part !== '')
    .join(' · ');
}

/**
 * The line of the small window under its title: "12 AI screenshots from github.com".
 * @param {number} tileCount
 * @param {string} sourceHost  '' for a page with no host (a local file).
 * @returns {string}
 */
export function windowSubtitle(tileCount, sourceHost) {
  const what = tileCount === 1 ? '1 AI screenshot' : `${formatInt(tileCount)} AI screenshots`;
  return sourceHost === '' ? what : `${what} from ${sourceHost}`;
}

// ---------------------------------------------------------------------------------------------
// People view: the tiles stacked without their overlap
// ---------------------------------------------------------------------------------------------

/**
 * Where each tile goes in the "For people" column. Adjacent tiles share rows (the overlap), so
 * a tile hides the rows that the tile above it already shows. Sizes are in output px of that
 * tile. The page uses `visibleHeight` for the box and `skipHeight` to move the picture up.
 * @param {ReadonlyArray<{ index: number, srcY: number, srcHeight: number, outWidth: number,
 *   outHeight: number }>} plan  Tiles of the summary's plan, top to bottom.
 * @returns {Array<{ index: number, outWidth: number, skipHeight: number, visibleHeight: number }>}
 */
export function stackLayout(plan) {
  let shownTo = 0;
  return plan.map((tile) => {
    const skipRows = Math.min(tile.srcHeight, Math.max(0, shownTo - tile.srcY));
    shownTo = Math.max(shownTo, tile.srcY + tile.srcHeight);
    const outPerSrc = tile.outHeight / tile.srcHeight;
    return {
      index: tile.index,
      outWidth: tile.outWidth,
      skipHeight: skipRows * outPerSrc,
      visibleHeight: (tile.srcHeight - skipRows) * outPerSrc,
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Base64
// ---------------------------------------------------------------------------------------------

/**
 * Converts base64 to a PNG Blob without a network call.
 * @param {string} base64
 * @param {string} [type]
 * @returns {Blob}
 */
export function base64ToBlob(base64, type = 'image/png') {
  return new Blob([base64ToBytes(base64)], { type });
}
