// @ts-check
/**
 * What the buttons of the folder block do: pick a folder, allow a folder that Chrome stopped
 * allowing, and use Downloads. Each action gives a plain result, and no DOM and no message: the
 * page decides what to show.
 *
 * Every function that opens the picker or asks for permission needs the click that started it.
 * Call it first in the click handler, before any `await`: the browser checks the click when the
 * call starts, and a call that starts later is refused. Each of these functions starts that call
 * in its first statement.
 *
 * The browser calls are arguments (`deps`), so Node tests use fakes.
 */

import {
  chooseScreenshotsFolder,
  clearSaveFolder,
  ensureSubPath,
  folderPermission,
  pickSaveFolder,
  requestFolderAccess,
  setSaveFolder,
} from '../ui/folder-store.js';

/** @typedef {import('../ui/folder-store.js').SaveTarget} SaveTarget */
/** @typedef {import('../ui/folder-store.js').FolderPermission} FolderPermission */

/**
 * @typedef {{ status: 'saved', handle: FileSystemDirectoryHandle, subPath: string[] }
 *   | { status: 'cancelled' } | { status: 'blocked' } | { status: 'no-picker' }
 *   | { status: 'failed' }} PickOutcome
 */

/**
 * @param {unknown} e
 * @returns {string}
 */
function nameOf(e) {
  return typeof e === 'object' && e !== null ? String(/** @type {any} */ (e).name ?? '') : '';
}

/**
 * Picks the folder and stores it. `pictures`: the picker opens in Pictures, and Spool makes the
 * `Screenshots` folder in it. `other`: the user picks the folder, and Spool writes in it.
 * @param {'pictures' | 'other'} kind
 * @param {{
 *   picker?: unknown,
 *   save?: (handle: FileSystemDirectoryHandle, subPath: string[]) => Promise<void>,
 * }} [deps]
 * @returns {Promise<PickOutcome>}
 */
export async function chooseFolder(kind, deps = {}) {
  const picker = deps.picker ?? /** @type {any} */ (globalThis).showDirectoryPicker;
  if (typeof picker !== 'function') return { status: 'no-picker' };
  try {
    /** @type {SaveTarget | null} */
    let target;
    if (kind === 'pictures') {
      target = await chooseScreenshotsFolder(/** @type {any} */ (picker));
    } else {
      const handle = await pickSaveFolder(/** @type {any} */ (picker));
      target = handle === null ? null : { handle, subPath: [] };
    }
    if (target === null) return { status: 'cancelled' };
    await (deps.save ?? setSaveFolder)(target.handle, target.subPath);
    return { status: 'saved', handle: target.handle, subPath: target.subPath };
  } catch (e) {
    return { status: nameOf(e) === 'SecurityError' ? 'blocked' : 'failed' };
  }
}

/**
 * What "Allow now" gave.
 * @typedef {Object} AllowOutcome
 * @property {'granted' | 'prompt' | 'denied' | 'missing' | 'failed'} state
 *   `granted`: Spool can write now. `prompt` and `denied`: the user closed the prompt or said no,
 *   or Chrome refused to show it. `missing`: the folder is gone. `failed`: another error.
 * @property {boolean} prompted  False when Chrome showed no prompt (the call had no user
 *   activation): the page then says "Chrome didn't show the prompt. Click again."
 */

/**
 * Asks Chrome for write access to the stored folder, and makes the sub folder when it is missing
 * (which also shows that the picked folder still exists). The prompt needs the click that called
 * this, so the request starts in the first statement.
 * @param {SaveTarget} target
 * @param {{
 *   request?: (handle: FileSystemDirectoryHandle) =>
 *     Promise<import('../ui/folder-store.js').FolderAccess>,
 *   ensure?: (root: FileSystemDirectoryHandle, subPath: readonly string[]) => Promise<unknown>,
 * }} [deps]
 * @returns {Promise<AllowOutcome>}
 */
export async function allowFolder(target, deps = {}) {
  const asking = (deps.request ?? requestFolderAccess)(target.handle);
  const access = await asking;
  if (access.error === 'NotFoundError') return { state: 'missing', prompted: true };
  if (access.state !== 'granted') return { state: access.state, prompted: access.prompted };
  try {
    await (deps.ensure ?? ensureSubPath)(target.handle, target.subPath);
    return { state: 'granted', prompted: access.prompted };
  } catch (e) {
    return { state: nameOf(e) === 'NotFoundError' ? 'missing' : 'failed', prompted: true };
  }
}

/**
 * "Use Downloads instead": forgets the folder.
 * @param {{ clear?: () => Promise<void> }} [deps]
 * @returns {Promise<void>}
 */
export async function useDownloads(deps = {}) {
  await (deps.clear ?? clearSaveFolder)();
}

/**
 * The permission of a stored target, for the page. A missing target is `prompt`: nothing to ask.
 * @param {SaveTarget | null} target
 * @param {(handle: FileSystemDirectoryHandle) => Promise<FolderPermission>} [read]
 * @returns {Promise<FolderPermission>}
 */
export async function permissionOf(target, read = folderPermission) {
  return target === null ? 'prompt' : read(target.handle);
}
