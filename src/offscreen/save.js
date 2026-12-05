// @ts-check
/**
 * The save step of a finished capture (docs/contracts.md 7.3, saving rules of section 8):
 *
 * 0. `autoSave: false` (the automatic save at finish, turned off: the default) → nothing is
 *    written, and the folder store and the downloads are not even asked.
 * 1. No folder is chosen → `chrome.downloads` through the service worker (`sw/download`), with
 *    blob URLs made here. No file bytes travel in a message. When the folder store cannot be read,
 *    nothing is written and `error` says so: a folder may be chosen, and Downloads never takes its
 *    place.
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
 * A request with a `captureId` (the session ID) is remembered for the last few captures: where its
 * files went (the place and the base name) and which files are written. A later save of the same
 * capture to the same place uses the same base name, so the screenshots saved one at a time end up
 * in one capture folder. Memory never stands in for the files: a save says "saved" only for files
 * that are there now, as far as Spool can know.
 *  - Chosen folder: before a save of the same capture, each remembered file is checked; one that
 *    is gone (the user deleted or moved it) is forgotten and written again. A save of every file
 *    then writes only the files that are not there, so a retry after a save that stopped part-way
 *    writes the files that failed and not a second set.
 *  - Downloads: Spool cannot check a file there, so a save of every file downloads all of them
 *    again (Chrome names a second copy " (1)"), except a retry right after a save of every file
 *    that stopped part-way: that one downloads only the files that did not complete.
 * A save of one item that the user asks for writes that file again (in the same set). In the chosen
 * folder a file that is there but was not written by Spool for this capture is never replaced: the
 * save then starts a new set under a free name.
 *
 * The layout and the names come from src/lib/names.js. Browser calls are injected (`folderStore`,
 * `requestDownloads`, `makeUrl`, `revokeUrl`), so unit tests run this with fakes.
 *
 * `save` never rejects: every failure becomes `SaveInfo.error`.
 */

import { captureBaseName, captureFiles } from '../lib/names.js';
import { ensureSubPath } from '../ui/folder-store.js';
import {
  isAccessError,
  isMissingError,
  pickFreeBase,
  someFileExists,
  writeFiles,
} from './folder-writer.js';

/** @typedef {import('../shared/types.js').SaveInfo} SaveInfo */
/** @typedef {import('../lib/names.js').CaptureFile} CaptureFile */

/** @typedef {import('../ui/folder-store.js').SaveTarget} SaveTarget */

/**
 * @typedef {Object} FolderStore  The part of src/ui/folder-store.js that the pipeline uses.
 * @property {() => Promise<SaveTarget | null>} getSaveTarget  Never rejects: a store that cannot be
 *   read gives null.
 * @property {() => Promise<SaveTarget | null>} [readSaveTarget]  Null only when no folder is
 *   chosen; rejects when the store cannot be read. Used when present.
 * @property {(handle: FileSystemDirectoryHandle) => Promise<'granted' | 'prompt' | 'denied'>} folderPermission
 * @property {(handle: FileSystemDirectoryHandle) => Promise<boolean>} [folderExists]  Never
 *   rejects. Missing: the folder counts as there (the first write still tells).
 */

/**
 * @typedef {Object} DownloadResult
 * @property {number} saved        Files that are complete.
 * @property {number} rejected     Files that Chrome refused to start (for example a bad name).
 * @property {number} interrupted  Files that started and did not finish.
 * @property {boolean[]} [done]    For each file, in order: true when it is complete. Missing: not
 *   known, and no file of this download is remembered as written.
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
 * @property {string} [captureId]         The session ID of the capture. With it, the saver
 *                                       remembers the base name and the files written (see above).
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
const MSG_TARGET_UNREADABLE = 'Spool could not read where to save. Try again.';
/** Captures whose saved files the saver remembers. */
export const MAX_REMEMBERED_CAPTURES = 4;

/** @type {SaveInfo} */
const NOT_SAVED = Object.freeze({ location: 'none', label: LABEL_NONE, files: 0, needsPermission: false });

/**
 * @param {SaveTarget} target
 * @returns {string}  "Pictures/Screenshots": the folder and its sub folders.
 */
function labelOf(target) {
  return [String(target.handle.name ?? ''), ...target.subPath].join('/');
}

/** @param {CaptureFile} file @returns {string} The path of the file, as a key. */
function keyOf(file) {
  return file.path.join('/');
}

/**
 * Where the files of one capture went: the place ("folder:Pictures/Screenshots" or
 * "downloads:Downloads/Spool"), the base name, and the paths of the files that are written.
 * `retry` (Downloads only): the last save of every file stopped part-way, so the next one is a
 * retry and downloads only the files that did not complete.
 * @typedef {{ place: string, base: string, written: Set<string>, retry?: boolean }} SavedSet
 */

/**
 * @param {SaverDeps} deps
 */
export function createSaver(deps) {
  const { folderStore, requestDownloads, makeUrl, revokeUrl } = deps;

  /**
   * The saved sets of the last captures, by capture ID, oldest first.
   * @type {Map<string, SavedSet>}
   */
  const remembered = new Map();

  /**
   * The saved set of this capture at this place, or null (no capture ID, nothing saved there yet).
   * @param {SaveRequest} request
   * @param {string} place
   * @returns {SavedSet | null}
   */
  function recall(request, place) {
    const set = request.captureId === undefined ? undefined : remembered.get(request.captureId);
    return set !== undefined && set.place === place ? set : null;
  }

  /**
   * Keeps the saved set of a capture (a new one replaces the set of another place).
   * @param {SaveRequest} request
   * @param {SavedSet} set
   */
  function keep(request, set) {
    const id = request.captureId;
    if (id === undefined) return;
    remembered.delete(id);
    remembered.set(id, set);
    while (remembered.size > MAX_REMEMBERED_CAPTURES) {
      const oldest = remembered.keys().next().value;
      if (oldest === undefined) break;
      remembered.delete(oldest);
    }
  }

  /**
   * The SaveInfo of a save into `location`: every file of `all` that is written now counts, the
   * others failed.
   * @param {'folder' | 'downloads'} location
   * @param {string} label
   * @param {CaptureFile[]} all  The files that this request asks for.
   * @param {SavedSet} set
   * @param {SaveInfo} nothing   What to answer when no file of `all` is written.
   * @returns {SaveInfo}
   */
  function outcomeOf(location, label, all, set, nothing) {
    const files = all.filter((file) => set.written.has(keyOf(file))).length;
    if (files === 0) return nothing;
    if (files === all.length) return { location, label, files, needsPermission: false };
    return {
      location,
      label,
      files,
      needsPermission: false,
      failed: all.length - files,
      error: MSG_SOME_FAILED,
    };
  }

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
   * The files of `all` that this request writes in the chosen folder, once the files of `set`
   * that are gone are forgotten (`forgetMissing`): for a save of every file, the ones that are not
   * there; for one item, that item (the user asked for it again).
   * @template {CaptureFile} F
   * @param {SaveRequest} request
   * @param {F[]} all
   * @param {SavedSet} set
   * @returns {F[]}
   */
  function toWrite(request, all, set) {
    return request.only === undefined ? all.filter((file) => !set.written.has(keyOf(file))) : all;
  }

  /**
   * Forgets each file of `files` that this capture wrote and that is not in the folder now (the
   * user deleted or moved it): the save writes it again, under its own name.
   * @param {FileSystemDirectoryHandle} root
   * @param {CaptureFile[]} files
   * @param {Set<string>} written
   */
  async function forgetMissing(root, files, written) {
    for (const file of files) {
      if (written.has(keyOf(file)) && !(await someFileExists(root, [file]))) written.delete(keyOf(file));
    }
  }

  /**
   * The files of `all` that this request downloads. Spool cannot see whether a file in Downloads
   * is still there (`exists` of `chrome.downloads` may be out of date, and a cleared download list
   * knows nothing), so a save never counts on an earlier one, with one exception: a retry, right
   * after a save of every file that stopped part-way (`set.retry`), downloads only the files that
   * did not complete. Every other save downloads all of its files; a file that is still there gets
   * a second copy, which Chrome names with " (1)".
   * @template {CaptureFile} F
   * @param {SaveRequest} request
   * @param {F[]} all
   * @param {SavedSet} set
   * @returns {F[]}
   */
  function toDownload(request, all, set) {
    if (request.only !== undefined || set.retry !== true) return all;
    const failed = all.filter((file) => !set.written.has(keyOf(file)));
    return failed.length > 0 ? failed : all;
  }

  /**
   * Downloads the files, and adds the ones that are complete to `set`. A file that goes again
   * counts as written only when this download completes it. No file: nothing to ask.
   * @param {SaveRequest} request
   * @param {(CaptureFile & { blob: Blob })[]} files
   * @param {SavedSet} set
   * @returns {Promise<DownloadResult>}
   */
  async function downloadAll(request, files, set) {
    for (const file of files) set.written.delete(keyOf(file));
    if (files.length === 0) return { saved: 0, rejected: 0, interrupted: 0, done: [] };
    /** @type {string[]} */
    const urls = [];
    try {
      const list = files.map((file) => {
        const url = makeUrl(file.blob);
        urls.push(url);
        return { path: [request.folderName, ...file.path].join('/'), url };
      });
      const result = await requestDownloads(list);
      files.forEach((file, i) => {
        if (result.done?.[i] === true) set.written.add(keyOf(file));
      });
      return result;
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
    const place = `downloads:${label}`;
    const earlier = recall(request, place);
    try {
      /** @type {SavedSet} */
      let set = earlier ?? {
        place,
        base: captureBaseName(request.date, request.title),
        written: new Set(),
      };
      let all = withBlobs(makeFiles(set.base), request);
      let result = await downloadAll(request, toDownload(request, all, set), set);
      // Chrome refuses a name that its rules do not accept. The sanitized title can still hold
      // something new. Then the whole set goes again, once, without the title.
      if (earlier === null && result.saved === 0 && result.rejected > 0) {
        const bare = captureBaseName(request.date, '');
        if (bare !== set.base) {
          set = { place, base: bare, written: new Set() };
          all = withBlobs(makeFiles(bare), request);
          result = await downloadAll(request, all, set);
        }
      }
      // A downloader that does not say which files are complete: only the count is known.
      if (result.done === undefined) {
        if (result.saved === all.length) {
          return { location: 'downloads', label, files: result.saved, needsPermission: false };
        }
        return result.saved > 0
          ? {
              location: 'downloads',
              label,
              files: result.saved,
              needsPermission: false,
              failed: all.length - result.saved,
              error: MSG_SOME_FAILED,
            }
          : { ...NOT_SAVED, error: MSG_FAILED };
      }
      // A save of every file that did not complete them all makes the next one a retry.
      if (request.only === undefined) set.retry = all.some((file) => !set.written.has(keyOf(file)));
      keep(request, set);
      return outcomeOf('downloads', label, all, set, { ...NOT_SAVED, error: MSG_FAILED });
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
    const place = `folder:${folderLabel}`;
    /** @type {SavedSet | null} */
    let set = null;
    /** @type {(CaptureFile & { blob: Blob })[]} */
    let all = [];
    const progress = { written: 0 };
    try {
      // Makes a missing sub folder again. Throws when the picked folder is gone.
      const root = await ensureSubPath(handle, subPath);
      const earlier = recall(request, place);
      if (earlier !== null) {
        const known = earlier.written;
        const files = withBlobs(makeFiles(earlier.base), request);
        // Memory is not trusted: a file that this capture wrote and that is gone is written again.
        await forgetMissing(root, files, known);
        // A file at a place that this capture has not written: start a new set under a free name.
        if (!(await someFileExists(root, files.filter((file) => !known.has(keyOf(file)))))) {
          set = earlier;
          all = files;
        }
      }
      if (set === null) {
        const base = await pickFreeBase(root, captureBaseName(request.date, request.title), makeFiles);
        set = { place, base, written: new Set() };
        all = withBlobs(makeFiles(base), request);
      }
      keep(request, set);
      const known = set.written;
      const todo = toWrite(request, all, set);
      // A file that goes again counts as written only when this write completes it.
      for (const file of todo) known.delete(keyOf(file));
      try {
        await writeFiles(root, todo, progress);
      } finally {
        for (const file of todo.slice(0, progress.written)) known.add(keyOf(file));
      }
      return outcomeOf('folder', folderLabel, all, set, { ...NOT_SAVED, error: MSG_FOLDER_FAILED, folderLabel });
    } catch (e) {
      // Stopped part-way: the files that were written stay, and nothing goes to Downloads.
      const kept = set;
      if (kept !== null && all.some((file) => kept.written.has(keyOf(file)))) {
        const partial = outcomeOf('folder', folderLabel, all, kept, NOT_SAVED);
        return { ...partial, failed: Math.max(partial.failed ?? 0, 1), error: MSG_SOME_FAILED };
      }
      if (isMissingError(e)) return { ...NOT_SAVED, folderMissing: true, folderLabel };
      if (isAccessError(e)) return { ...NOT_SAVED, needsPermission: true, folderLabel };
      return { ...NOT_SAVED, error: MSG_FOLDER_FAILED, folderLabel };
    }
  }

  /**
   * @param {SaveRequest} request
   * @returns {Promise<{ save: SaveInfo, warnings: string[] }>}
   */
  async function saveNow(request) {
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
      target = folderStore.readSaveTarget
        ? await folderStore.readSaveTarget()
        : await folderStore.getSaveTarget();
    } catch {
      // A folder may be chosen: writing to Downloads would break the rule. Nothing is written.
      return { save: { ...NOT_SAVED, error: MSG_TARGET_UNREADABLE }, warnings };
    }
    const save = target === null ? await saveToDownloads(request) : await saveToFolder(request, target);
    return { save, warnings };
  }

  /** The end of the save that runs now: saves run one after the other. @type {Promise<unknown>} */
  let tail = Promise.resolve();

  return Object.freeze({
    /**
     * Saves the capture. Never rejects. Saves run one after the other, so two saves of one
     * capture (two screenshots saved one at a time) see each other's files and share one set.
     * @param {SaveRequest} request
     * @returns {Promise<{ save: SaveInfo, warnings: string[] }>}  `warnings` are lines to add to
     *   the summary (none in version 2: a save reports in `save` only).
     */
    save(request) {
      const run = tail.then(() => saveNow(request));
      tail = run.catch(() => undefined);
      return run;
    },
  });
}
