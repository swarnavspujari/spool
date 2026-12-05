// @ts-check
/**
 * Writes the files of a finished capture into the folder that the user chose (docs/contracts.md
 * 7.3), with the File System Access API. It gets a `FileSystemDirectoryHandle` with write access;
 * it never asks for permission (only an extension page can, in a click).
 *
 * The API objects are used through four calls only (`getDirectoryHandle`, `getFileHandle`,
 * `createWritable` and `removeEntry`), so unit tests run it with fakes and the browser test with an
 * OPFS directory.
 *
 * A name that exists is never replaced: `pickFreeBase` adds " (2)", " (3)" ... to the base name
 * until no file or folder of this capture exists (best effort: a file that appears between the
 * check and the write is not seen). A write goes through `createWritable`, which keeps the data in
 * a temporary file until `close()`. But `getFileHandle(name, { create: true })` makes an EMPTY file
 * under the final name before that, so a write that fails (`createWritable`, `write` or `close`)
 * aborts the writable and removes that file again (best effort), and leaves no empty file behind.
 */

/** @typedef {import('../lib/names.js').CaptureFile} CaptureFile */

/** @typedef {CaptureFile & { blob: Blob }} CaptureFileData */

/** Most names that `pickFreeBase` tries. */
export const MAX_NAME_TRIES = 100;

/**
 * @param {unknown} e
 * @param {string} name  Error name, for example 'NotFoundError'.
 * @returns {boolean}
 */
function isDomError(e, name) {
  return typeof e === 'object' && e !== null && /** @type {{ name?: unknown }} */ (e).name === name;
}

/**
 * True when a file or a folder exists at the path (relative to `root`).
 * @param {FileSystemDirectoryHandle} root
 * @param {string[]} path  Folder names, then the name of a file or a folder.
 * @returns {Promise<boolean>}
 */
async function pathExists(root, path) {
  /** @type {FileSystemDirectoryHandle} */
  let dir = root;
  for (const [i, name] of path.entries()) {
    const isLast = i === path.length - 1;
    try {
      if (isLast) {
        try {
          await dir.getFileHandle(name);
          return true;
        } catch (e) {
          if (isDomError(e, 'NotFoundError')) {
            await dir.getDirectoryHandle(name);
            return true;
          }
          if (isDomError(e, 'TypeMismatchError')) return true; // It is a folder.
          throw e;
        }
      }
      dir = await dir.getDirectoryHandle(name);
    } catch (e) {
      if (isDomError(e, 'NotFoundError')) return false;
      if (isDomError(e, 'TypeMismatchError')) return true; // A file stands where a folder goes.
      throw e;
    }
  }
  return false;
}

/**
 * The first base name for which this capture writes no name that exists: `wanted`, then
 * `wanted (2)`, `wanted (3)` ... A file that goes into the tiles folder counts as its folder.
 * @param {FileSystemDirectoryHandle} root
 * @param {string} wanted
 * @param {(base: string) => CaptureFile[]} makeFiles  The files for one base name.
 * @returns {Promise<string>}
 */
export async function pickFreeBase(root, wanted, makeFiles) {
  for (let n = 1; n <= MAX_NAME_TRIES; n += 1) {
    const base = n === 1 ? wanted : `${wanted} (${n})`;
    const claims = new Map();
    for (const file of makeFiles(base)) {
      const claim = file.path.length > 1 ? file.path.slice(0, -1) : file.path;
      claims.set(claim.join('/'), claim);
    }
    let free = true;
    for (const claim of claims.values()) {
      if (await pathExists(root, claim)) {
        free = false;
        break;
      }
    }
    if (free) return base;
  }
  throw new Error('No free name in the folder.');
}

/**
 * True when a file (or a folder) exists at the place of one of `files`. A save that goes on with
 * the base name of an earlier save of the same capture checks this first: it never replaces a
 * file that it did not write.
 * @param {FileSystemDirectoryHandle} root
 * @param {readonly CaptureFile[]} files
 * @returns {Promise<boolean>}
 */
export async function someFileExists(root, files) {
  for (const file of files) {
    if (await pathExists(root, file.path)) return true;
  }
  return false;
}

/**
 * Removes a file, and ignores every failure (best effort).
 * @param {FileSystemDirectoryHandle} dir
 * @param {string} name
 */
async function removeQuietly(dir, name) {
  try {
    await dir.removeEntry(name);
  } catch {
    // Nothing more to do: the file may be gone already, or the access was lost.
  }
}

/**
 * Writes the files, one after the other. Throws at the first failure (the files before it stay,
 * the failed one does not).
 * @param {FileSystemDirectoryHandle} root
 * @param {CaptureFileData[]} files
 * @param {{ written: number }} [progress]  Counts the files that are complete. It is still right
 *   when this call throws, so the caller can say how many files stay in the folder.
 * @returns {Promise<number>}  Files written.
 */
export async function writeFiles(root, files, progress = { written: 0 }) {
  let written = 0;
  for (const file of files) {
    /** @type {FileSystemDirectoryHandle} */
    let dir = root;
    for (const name of file.path.slice(0, -1)) {
      dir = await dir.getDirectoryHandle(name, { create: true });
    }
    const fileName = file.path[file.path.length - 1] ?? '';
    const handle = await dir.getFileHandle(fileName, { create: true });
    /** @type {FileSystemWritableFileStream | null} */
    let writable = null;
    try {
      writable = await handle.createWritable();
      await writable.write(file.blob);
      await writable.close();
    } catch (e) {
      if (writable !== null) await writable.abort().catch(() => undefined);
      // The handle call made an empty file under the final name: take it away again.
      await removeQuietly(dir, fileName);
      throw e;
    }
    written += 1;
    progress.written = written;
  }
  return written;
}

/**
 * True for the errors that mean "the browser has not given write access (now)".
 * @param {unknown} e
 * @returns {boolean}
 */
export function isAccessError(e) {
  return isDomError(e, 'NotAllowedError') || isDomError(e, 'SecurityError');
}

/**
 * True for "the folder is gone" (deleted, renamed, or on a drive that is not there). A write goes
 * through folders that it makes itself, so this error can only come from the chosen folder.
 * @param {unknown} e
 * @returns {boolean}
 */
export function isMissingError(e) {
  return isDomError(e, 'NotFoundError');
}
