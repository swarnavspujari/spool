// @ts-check
/**
 * The save step of a finished capture (docs/contracts.md 7.3, saving rules of section 8):
 *
 * 0. `autoSave: false` (the automatic save at finish, turned off: the default) → nothing is
 *    written, and the folder store and the downloads are not even asked.
 * 1. No folder is chosen (or the folder store cannot be read) → `chrome.downloads` through the
 *    service worker (`sw/download`), with blob URLs made here. No file bytes travel in a message.
 * 2. A folder is chosen and the browser has granted write access now → write the files in its
 *    sub folder (`Pictures` + `Screenshots`), which is made when it is missing (folder-writer.js).
 * 3. A folder is chosen and cannot be written → nothing goes to Downloads, ever. No access now:
 *    `needsPermission`. The folder is gone: `folderMissing`. Another failure before the first file:
 *    `error`. A write that stops part-way keeps the files that it wrote and says how many failed.
 *    The capture stays in memory, and one click on the capture page (which may ask for access)
 *    saves it. The offscreen document never asks for access: only an extension page can, in a
 *    click.
 *
 * `only` saves one file (the full image or one AI screenshot) under the names of a full save.
 *
 * The layout and the names come from src/lib/names.js. Browser calls are injected (`folderStore`,
 * `requestDownloads`, `makeUrl`, `revokeUrl`), so unit tests run this with fakes.
 *
 * `save` never rejects: every failure becomes `SaveInfo.error`.
 */

import { captureBaseName, captureFiles } from '../lib/names.js';
import { ensureSubPath } from '../ui/folder-store.js';
import { isAccessError, isMissingError, pickFreeBase, writeFiles } from './folder-writer.js';

/** @typedef {import('../shared/types.js').SaveInfo} SaveInfo */
/** @typedef {import('../lib/names.js').CaptureFile} CaptureFile */

/** @typedef {import('../ui/folder-store.js').SaveTarget} SaveTarget */

/**
 * @typedef {Object} FolderStore  The part of src/ui/folder-store.js that the pipeline uses.
 * @property {() => Promise<SaveTarget | null>} getSaveTarget
 * @property {(handle: FileSystemDirectoryHandle) => Promise<'granted' | 'prompt' | 'denied'>} folderPermission
 * @property {(handle: FileSystemDirectoryHandle) => Promise<boolean>} [folderExists]  Never
 *   rejects. Missing: the folder counts as there (the first write still tells).
 */

/**
 * @typedef {Object} DownloadResult
 * @property {number} saved        Files that are complete.
 * @property {number} rejected     Files that Chrome refused to start (for example a bad name).
 * @property {number} interrupted  Files that started and did not finish.
 */

/**
 * @typedef {Object} SaverDeps
 * @property {FolderStore} folderStore
 * @property {(files: { path: string, url: string }[]) => Promise<DownloadResult>} requestDownloads
 *   Asks the service worker to download the files. Paths are relative to Downloads.
 * @property {(blob: Blob) => string} makeUrl     URL.createObjectURL.
 * @property {(url: string) => void} revokeUrl    URL.revokeObjectURL.
 */

/**
 * @typedef {Object} SaveRequest
 * @property {Date} date                 The time in the names (local time).
 * @property {string} title              Page title. The names sanitize it.
 * @property {number} tileCount
 * @property {boolean} [fitsOneImage]    One tile that is the full image 1:1 (one flat file).
 *                                       Default: `tileCount === 1`.
 * @property {Blob[]} tiles              Tile PNGs by index. An entry may be the full Blob.
 * @property {Blob | null} full          The full PNG, or null when it could not be built.
 * @property {boolean} [autoSave]        Set only by finalize: `Settings.autoSave`. `false` means
 *                                       "this is the automatic save and it is turned off": nothing
 *                                       is written and the reply is `location: 'none'` with no
 *                                       error. A save that the user asked for does not set it.
 * @property {'full' | number} [only]    One file: the full image, or the AI screenshot with this
 *                                       index. `saveTiles` and `saveFull` do not apply then.
 * @property {boolean} saveTiles
 * @property {boolean} saveFull
 * @property {string} folderName         Root folder below Downloads. Already sanitized.
 */

/**
 * The files of the capture for one base name.
 * @param {SaveRequest} request
 * @returns {(base: string) => CaptureFile[]}
 */
function layoutOf(request) {
  const { only } = request;
  const fits = request.fitsOneImage === undefined ? {} : { fitsOneImage: request.fitsOneImage };
  if (only === undefined) {
    return (base) =>
      captureFiles({
        base,
        tileCount: request.tileCount,
        ...fits,
        saveTiles: request.saveTiles,
        saveFull: request.saveFull,
      });
  }
  // One file, with the name that it has in a full save.
  return (base) =>
    captureFiles({
      base,
      tileCount: request.tileCount,
      ...fits,
      saveTiles: only !== 'full',
      saveFull: only === 'full',
    }).filter((file) => (only === 'full' ? file.kind === 'full' : file.kind !== 'full' && file.index === only));
}

const LABEL_NONE = 'Not saved';
const MSG_FAILED = 'Could not save the files.';
const MSG_SOME_FAILED = 'Some files could not be saved.';
const MSG_FOLDER_FAILED = 'Could not write to the chosen folder.';

/** @type {SaveInfo} */
const NOT_SAVED = Object.freeze({ location: 'none', label: LABEL_NONE, files: 0, needsPermission: false });

/**
 * @param {SaveTarget} target
 * @returns {string}  "Pictures/Screenshots": the folder and its sub folders.
 */
function labelOf(target) {
  return [String(target.handle.name ?? ''), ...target.subPath].join('/');
}

/**
 * @param {SaverDeps} deps
 */
export function createSaver(deps) {
  const { folderStore, requestDownloads, makeUrl, revokeUrl } = deps;

  /**
   * The files with their data. A file with no data (the full image that could not be built) is
   * left out.
   * @param {CaptureFile[]} files
   * @param {SaveRequest} request
   * @returns {(CaptureFile & { blob: Blob })[]}
   */
  function withBlobs(files, request) {
    /** @type {(CaptureFile & { blob: Blob })[]} */
    const out = [];
    for (const file of files) {
      const blob = file.kind === 'full' ? request.full : request.tiles[file.index ?? -1];
      if (blob) out.push({ ...file, blob });
    }
    return out;
  }

  /**
   * @param {SaveRequest} request
   * @param {(base: string) => CaptureFile[]} makeFiles
   * @param {string} base
   * @returns {Promise<DownloadResult & { total: number }>}
   */
  async function downloadAll(request, makeFiles, base) {
    const files = withBlobs(makeFiles(base), request);
    /** @type {string[]} */
    const urls = [];
    try {
      const list = files.map((file) => {
        const url = makeUrl(file.blob);
        urls.push(url);
        return { path: [request.folderName, ...file.path].join('/'), url };
      });
      return { total: list.length, ...(await requestDownloads(list)) };
    } finally {
      // Chrome has read the files (or given up) when the service worker replied.
      for (const url of urls) revokeUrl(url);
    }
  }

  /**
   * Saves in Downloads. Only when no folder is chosen.
   * @param {SaveRequest} request
   * @returns {Promise<SaveInfo>}
   */
  async function saveToDownloads(request) {
    const makeFiles = layoutOf(request);
    const label = `Downloads/${request.folderName}`;
    try {
      const wanted = captureBaseName(request.date, request.title);
      let result = await downloadAll(request, makeFiles, wanted);
      // Chrome refuses a name that its rules do not accept. The sanitized title can still hold
      // something new. Then the whole set goes again, once, without the title.
      if (result.saved === 0 && result.rejected > 0) {
        const bare = captureBaseName(request.date, '');
        if (bare !== wanted) result = await downloadAll(request, makeFiles, bare);
      }
      if (result.saved === result.total) {
        return { location: 'downloads', label, files: result.saved, needsPermission: false };
      }
      return result.saved > 0
        ? {
            location: 'downloads',
            label,
            files: result.saved,
            needsPermission: false,
            failed: result.total - result.saved,
            error: MSG_SOME_FAILED,
          }
        : { ...NOT_SAVED, error: MSG_FAILED };
    } catch {
      return { ...NOT_SAVED, error: MSG_FAILED };
    }
  }

  /**
   * Saves in the chosen folder. Never falls back to Downloads.
   * @param {SaveRequest} request
   * @param {SaveTarget} target
   * @returns {Promise<SaveInfo>}
   */
  async function saveToFolder(request, target) {
    const { handle, subPath } = target;
    const folderLabel = labelOf(target);
    /** @type {'granted' | 'prompt' | 'denied'} */
    let permission = 'denied';
    try {
      permission = await folderStore.folderPermission(handle);
    } catch {
      permission = 'denied';
    }
    // No access now: the capture page asks for it in a click and saves.
    if (permission !== 'granted') return { ...NOT_SAVED, needsPermission: true, folderLabel };
    // The browser keeps a permission by path, so a deleted folder can still read as granted.
    let exists = true;
    try {
      exists = folderStore.folderExists === undefined ? true : await folderStore.folderExists(handle);
    } catch {
      exists = true; // The write tells.
    }
    if (!exists) return { ...NOT_SAVED, folderMissing: true, folderLabel };

    const makeFiles = layoutOf(request);
    const progress = { written: 0 };
    let planned = 0;
    try {
      // Makes a missing sub folder again. Throws when the picked folder is gone.
      const root = await ensureSubPath(handle, subPath);
      const base = await pickFreeBase(root, captureBaseName(request.date, request.title), makeFiles);
      const files = withBlobs(makeFiles(base), request);
      planned = files.length;
      const written = await writeFiles(root, files, progress);
      return { location: 'folder', label: folderLabel, files: written, needsPermission: false };
    } catch (e) {
      // Stopped part-way: the files that were written stay, and nothing goes to Downloads.
      if (progress.written > 0) {
        return {
          location: 'folder',
          label: folderLabel,
          files: progress.written,
          needsPermission: false,
          failed: Math.max(planned - progress.written, 1),
          error: MSG_SOME_FAILED,
        };
      }
      if (isMissingError(e)) return { ...NOT_SAVED, folderMissing: true, folderLabel };
      if (isAccessError(e)) return { ...NOT_SAVED, needsPermission: true, folderLabel };
      return { ...NOT_SAVED, error: MSG_FOLDER_FAILED, folderLabel };
    }
  }

  return Object.freeze({
    /**
     * Saves the capture. Never rejects.
     * @param {SaveRequest} request
     * @returns {Promise<{ save: SaveInfo, warnings: string[] }>}  `warnings` are lines to add to
     *   the summary (none in version 2: a save reports in `save` only).
     */
    async save(request) {
      /** @type {string[]} */
      const warnings = [];
      // The automatic save is off: write nothing, ask nothing.
      if (request.autoSave === false) return { save: { ...NOT_SAVED }, warnings };
      const makeFiles = layoutOf(request);
      if (withBlobs(makeFiles(captureBaseName(request.date, request.title)), request).length === 0) {
        return { save: { ...NOT_SAVED }, warnings };
      }
      /** @type {SaveTarget | null} */
      let target = null;
      try {
        target = await folderStore.getSaveTarget();
      } catch {
        target = null; // An unreadable store counts as "no folder chosen".
      }
      const save = target === null ? await saveToDownloads(request) : await saveToFolder(request, target);
      return { save, warnings };
    },
  });
}
