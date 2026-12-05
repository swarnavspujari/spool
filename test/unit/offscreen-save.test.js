// @ts-check
/**
 * The save step (docs/contracts.md 7.3): the folder writer with an in-memory directory, and the
 * saver that chooses between the chosen folder and chrome.downloads. Version 2: a chosen folder
 * that cannot be written never falls back to Downloads (more cases in
 * offscreen-save-rules.test.js).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  isAccessError,
  isMissingError,
  pickFreeBase,
  writeFiles,
} from '../../src/offscreen/folder-writer.js';
import { createSaver } from '../../src/offscreen/save.js';
import { captureBaseName, captureFiles } from '../../src/lib/names.js';

const DATE = new Date(2026, 10, 6, 15, 22, 48);
const BASE = 'Spool 2026-11-06 15.22.48 Inbox - Mail';

// ---------------------------------------------------------------------------------------------
// An in-memory directory with the three calls that the writer uses
// ---------------------------------------------------------------------------------------------

/**
 * @param {string} [name]
 * @param {{ failWriteOf?: string, denyWrites?: boolean, missing?: boolean }} [options]
 *   `missing`: the folder is gone (a deleted folder: every call fails with NotFoundError).
 * @returns {any}
 */
function makeDir(name = 'Screenshots', options = {}) {
  /** @type {Map<string, any>} */
  const dirs = new Map();
  /** @type {Map<string, Blob>} */
  const files = new Map();
  const dir = {
    name,
    dirs,
    files,
    /** @param {string} n @param {{ create?: boolean }} [o] */
    async getDirectoryHandle(n, o = {}) {
      if (options.missing) throw new DOMException('gone', 'NotFoundError');
      if (files.has(n)) throw new DOMException('is a file', 'TypeMismatchError');
      const existing = dirs.get(n);
      if (existing) return existing;
      if (!o.create) throw new DOMException('not found', 'NotFoundError');
      const created = makeDir(n, options);
      dirs.set(n, created);
      return created;
    },
    /** @param {string} n @param {{ create?: boolean }} [o] */
    async getFileHandle(n, o = {}) {
      if (options.missing) throw new DOMException('gone', 'NotFoundError');
      if (dirs.has(n)) throw new DOMException('is a directory', 'TypeMismatchError');
      if (!files.has(n) && !o.create) throw new DOMException('not found', 'NotFoundError');
      return {
        name: n,
        async createWritable() {
          if (options.denyWrites) throw new DOMException('no access', 'NotAllowedError');
          /** @type {Blob | null} */
          let pending = null;
          return {
            async write(/** @type {Blob} */ blob) {
              if (options.failWriteOf === n) throw new Error('disk full');
              pending = blob;
            },
            async close() {
              if (pending) files.set(n, pending);
              else files.set(n, new Blob([]));
            },
            async abort() {
              pending = null;
            },
          };
        },
      };
    },
  };
  return dir;
}

/** Lists every file below a directory as "a/b/c.png". @param {any} dir @param {string} [prefix] @returns {string[]} */
function listFiles(dir, prefix = '') {
  /** @type {string[]} */
  const out = [];
  for (const n of dir.files.keys()) out.push(`${prefix}${n}`);
  for (const [n, d] of dir.dirs) out.push(...listFiles(d, `${prefix}${n}/`));
  return out.sort();
}

const blob = (/** @type {number} */ n) => new Blob([new Uint8Array(n)]);

// ---------------------------------------------------------------------------------------------
// Folder writer
// ---------------------------------------------------------------------------------------------

describe('folder writer', () => {
  /** @param {string} base */
  const makeFiles = (base) => captureFiles({ base, tileCount: 3, saveTiles: true, saveFull: true });

  it('writes the full image flat and the tiles below "Spool for AI/<base>/"', async () => {
    const root = makeDir();
    const files = makeFiles(BASE).map((f) => ({ ...f, blob: blob(10) }));
    assert.equal(await writeFiles(root, files), 4);
    assert.deepEqual(listFiles(root), [
      `${BASE}.png`,
      `Spool for AI/${BASE}/screenshot-01-of-03.png`,
      `Spool for AI/${BASE}/screenshot-02-of-03.png`,
      `Spool for AI/${BASE}/screenshot-03-of-03.png`,
    ]);
  });

  it('writes the bytes of each file', async () => {
    const root = makeDir();
    const a = blob(7);
    await writeFiles(root, [{ kind: 'full', path: ['a.png'], blob: a }]);
    assert.equal(root.files.get('a.png'), a);
  });

  it('stops at the first failure, and leaves no half file under the final name', async () => {
    const root = makeDir('Screenshots', { failWriteOf: 'screenshot-02-of-03.png' });
    const files = makeFiles(BASE).map((f) => ({ ...f, blob: blob(10) }));
    await assert.rejects(writeFiles(root, files), /disk full/);
    assert.deepEqual(listFiles(root), [
      `${BASE}.png`,
      `Spool for AI/${BASE}/screenshot-01-of-03.png`,
    ]);
  });

  it('counts the files that are complete, also when a later write fails', async () => {
    const root = makeDir('Screenshots', { failWriteOf: 'screenshot-02-of-03.png' });
    const files = makeFiles(BASE).map((f) => ({ ...f, blob: blob(10) }));
    const progress = { written: 0 };
    await assert.rejects(writeFiles(root, files, progress), /disk full/);
    assert.equal(progress.written, 2, 'the full image and the first screenshot');
    const done = { written: 0 };
    assert.equal(await writeFiles(makeDir(), files, done), 4);
    assert.equal(done.written, 4);
  });

  it('pickFreeBase keeps the wanted name when nothing of this capture exists', async () => {
    const root = makeDir();
    await root.getFileHandle('other.png', { create: true });
    assert.equal(await pickFreeBase(root, BASE, makeFiles), BASE);
  });

  it('pickFreeBase adds a number when the full image exists', async () => {
    const root = makeDir();
    root.files.set(`${BASE}.png`, blob(1));
    assert.equal(await pickFreeBase(root, BASE, makeFiles), `${BASE} (2)`);
  });

  it('pickFreeBase adds a number when the tiles folder exists', async () => {
    const root = makeDir();
    const tiles = makeDir('Spool for AI');
    tiles.dirs.set(BASE, makeDir(BASE));
    root.dirs.set('Spool for AI', tiles);
    assert.equal(await pickFreeBase(root, BASE, makeFiles), `${BASE} (2)`);
  });

  it('pickFreeBase goes on past (2) and (3)', async () => {
    const root = makeDir();
    root.files.set(`${BASE}.png`, blob(1));
    root.files.set(`${BASE} (2).png`, blob(1));
    root.files.set(`${BASE} (3).png`, blob(1));
    assert.equal(await pickFreeBase(root, BASE, makeFiles), `${BASE} (4)`);
  });

  it('pickFreeBase treats a folder where a file goes as taken', async () => {
    const root = makeDir();
    root.dirs.set(`${BASE}.png`, makeDir());
    assert.equal(await pickFreeBase(root, BASE, makeFiles), `${BASE} (2)`);
  });

  it('pickFreeBase checks only what this capture writes (tiles only: the flat name is free)', async () => {
    const root = makeDir();
    root.files.set(`${BASE}.png`, blob(1));
    const tilesOnly = (/** @type {string} */ base) =>
      captureFiles({ base, tileCount: 3, saveTiles: true, saveFull: false });
    assert.equal(await pickFreeBase(root, BASE, tilesOnly), BASE);
  });

  it('pickFreeBase gives up after 100 names', async () => {
    const root = makeDir();
    root.files.set(`${BASE}.png`, blob(1));
    for (let n = 2; n <= 100; n++) root.files.set(`${BASE} (${n}).png`, blob(1));
    await assert.rejects(pickFreeBase(root, BASE, makeFiles), /No free name/);
  });

  it('isAccessError knows the two errors that mean no write access', () => {
    assert.equal(isAccessError(new DOMException('x', 'NotAllowedError')), true);
    assert.equal(isAccessError(new DOMException('x', 'SecurityError')), true);
    assert.equal(isAccessError(new DOMException('x', 'NotFoundError')), false);
    assert.equal(isAccessError(new Error('x')), false);
    assert.equal(isAccessError(null), false);
  });

  it('isMissingError knows NotFoundError, and only that', () => {
    assert.equal(isMissingError(new DOMException('x', 'NotFoundError')), true);
    assert.equal(isMissingError(new DOMException('x', 'NotAllowedError')), false);
    assert.equal(isMissingError(new Error('x')), false);
    assert.equal(isMissingError(undefined), false);
  });
});

// ---------------------------------------------------------------------------------------------
// Saver
// ---------------------------------------------------------------------------------------------

/**
 * @param {{
 *   folder?: any,
 *   subPath?: string[],
 *   permission?: 'granted' | 'prompt' | 'denied',
 *   storeFails?: boolean,
 *   permissionFails?: boolean,
 *   downloads?: (files: { path: string, url: string }[], call: number) => any,
 * }} [o]
 */
function makeSaver(o = {}) {
  /** @type {{ path: string, url: string }[][]} */
  const downloadCalls = [];
  /** @type {string[]} */
  const revoked = [];
  /** @type {Blob[]} */
  const urlBlobs = [];
  const saver = createSaver({
    folderStore: {
      async getSaveTarget() {
        if (o.storeFails) throw new Error('IndexedDB failed');
        return o.folder ? { handle: o.folder, subPath: o.subPath ?? [] } : null;
      },
      async folderPermission() {
        if (o.permissionFails) throw new Error('no state');
        return o.permission ?? 'granted';
      },
    },
    async requestDownloads(files) {
      downloadCalls.push(files);
      const custom = o.downloads?.(files, downloadCalls.length - 1);
      return custom ?? { saved: files.length, rejected: 0, interrupted: 0 };
    },
    makeUrl: (b) => {
      urlBlobs.push(b);
      return `blob:chrome-extension://x/${urlBlobs.length}`;
    },
    revokeUrl: (url) => {
      revoked.push(url);
    },
  });
  return { saver, downloadCalls, revoked, urlBlobs };
}

/** @param {Partial<Parameters<ReturnType<typeof createSaver>['save']>[0]>} [over] */
function request(over = {}) {
  const full = blob(100);
  return {
    date: DATE,
    title: 'Inbox - Mail',
    tileCount: 3,
    tiles: [blob(11), blob(12), blob(13)],
    full,
    saveTiles: true,
    saveFull: true,
    folderName: 'Spool',
    ...over,
  };
}

describe('saver: the chosen folder', () => {
  it('writes the files into a granted folder and says so', async () => {
    const folder = makeDir('Screenshots');
    const { saver, downloadCalls } = makeSaver({ folder });
    const req = request();
    const { save, warnings } = await saver.save(req);
    assert.deepEqual(save, { location: 'folder', label: 'Screenshots', files: 4, needsPermission: false });
    assert.deepEqual(warnings, []);
    assert.deepEqual(listFiles(folder), [
      `${BASE}.png`,
      `Spool for AI/${BASE}/screenshot-01-of-03.png`,
      `Spool for AI/${BASE}/screenshot-02-of-03.png`,
      `Spool for AI/${BASE}/screenshot-03-of-03.png`,
    ]);
    assert.equal(folder.files.get(`${BASE}.png`), req.full);
    assert.equal(downloadCalls.length, 0, 'no download');
  });

  it('uses the layout of captureBaseName and captureFiles', async () => {
    const folder = makeDir();
    const { saver } = makeSaver({ folder });
    await saver.save(request({ title: 'a.exe' }));
    assert.ok(folder.files.has(`${captureBaseName(DATE, 'a.exe')}.png`));
  });

  it('respects saveFull and saveTiles', async () => {
    for (const [saveFull, saveTiles, expected] of /** @type {const} */ ([
      [true, false, 1],
      [false, true, 3],
      [true, true, 4],
    ])) {
      const folder = makeDir();
      const { saver } = makeSaver({ folder });
      const { save } = await saver.save(request({ saveFull, saveTiles }));
      assert.equal(save.files, expected, `full ${saveFull} tiles ${saveTiles}`);
      assert.equal(listFiles(folder).length, expected);
    }
  });

  it('writes one flat file for one tile, and never both the tile and the full image', async () => {
    const folder = makeDir();
    const { saver } = makeSaver({ folder });
    const one = blob(5);
    const { save } = await saver.save(request({ tileCount: 1, tiles: [one], full: one }));
    assert.equal(save.files, 1);
    assert.deepEqual(listFiles(folder), [`${BASE}.png`]);
    // Only tiles on: the tile is the flat file.
    const folder2 = makeDir();
    const tile = blob(6);
    await makeSaver({ folder: folder2 }).saver.save(
      request({ tileCount: 1, tiles: [tile], full: blob(9), saveFull: false }),
    );
    assert.equal(folder2.files.get(`${BASE}.png`), tile);
  });

  it('does not replace a file that exists: it adds a number', async () => {
    const folder = makeDir();
    const old = blob(1);
    folder.files.set(`${BASE}.png`, old);
    const { saver } = makeSaver({ folder });
    await saver.save(request());
    assert.equal(folder.files.get(`${BASE}.png`), old);
    assert.ok(folder.files.has(`${BASE} (2).png`));
    assert.ok(folder.dirs.get('Spool for AI').dirs.has(`${BASE} (2)`));
  });

  it('leaves the title out of the name when the title is empty', async () => {
    const folder = makeDir();
    await makeSaver({ folder }).saver.save(request({ title: '' }));
    assert.ok(folder.files.has('Spool 2026-11-06 15.22.48.png'));
  });
});

describe('saver: a folder below the folder that the user picked', () => {
  it('writes below the sub folder, makes it, and labels it with both names', async () => {
    const pictures = makeDir('Pictures');
    const { saver, downloadCalls } = makeSaver({ folder: pictures, subPath: ['Screenshots'] });
    const req = request();
    const { save, warnings } = await saver.save(req);
    assert.deepEqual(save, {
      location: 'folder',
      label: 'Pictures/Screenshots',
      files: 4,
      needsPermission: false,
    });
    assert.deepEqual(warnings, []);
    assert.deepEqual(listFiles(pictures), [
      `Screenshots/${BASE}.png`,
      `Screenshots/Spool for AI/${BASE}/screenshot-01-of-03.png`,
      `Screenshots/Spool for AI/${BASE}/screenshot-02-of-03.png`,
      `Screenshots/Spool for AI/${BASE}/screenshot-03-of-03.png`,
    ]);
    assert.equal(pictures.dirs.get('Screenshots').files.get(`${BASE}.png`), req.full);
    assert.equal(downloadCalls.length, 0);
  });

  it('makes a deleted sub folder again, so the next save works', async () => {
    const pictures = makeDir('Pictures');
    const { saver } = makeSaver({ folder: pictures, subPath: ['Screenshots'] });
    await saver.save(request());
    pictures.dirs.delete('Screenshots'); // The user deleted it.
    const { save } = await saver.save(request());
    assert.equal(save.location, 'folder');
    assert.equal(save.files, 4);
    assert.ok(pictures.dirs.get('Screenshots').files.has(`${BASE}.png`));
  });

  it('puts the files in the folder itself when it has no sub folder (version 1.0.0)', async () => {
    const folder = makeDir('Screenshots');
    const { saver } = makeSaver({ folder, subPath: [] });
    const { save } = await saver.save(request());
    assert.equal(save.label, 'Screenshots');
    assert.ok(folder.files.has(`${BASE}.png`));
    assert.equal(folder.dirs.size, 1, 'only the folder of the AI screenshots');
  });

  it('writes nothing and asks for access when access is not granted (no Downloads)', async () => {
    for (const permission of /** @type {const} */ (['prompt', 'denied'])) {
      const pictures = makeDir('Pictures');
      const { saver, downloadCalls } = makeSaver({
        folder: pictures,
        subPath: ['Screenshots'],
        permission,
      });
      const { save, warnings } = await saver.save(request());
      assert.deepEqual(
        save,
        {
          location: 'none',
          label: 'Not saved',
          files: 0,
          needsPermission: true,
          folderLabel: 'Pictures/Screenshots',
        },
        permission,
      );
      assert.deepEqual(warnings, []);
      assert.equal(pictures.dirs.size, 0, 'nothing is made without access');
      assert.equal(downloadCalls.length, 0, 'no download');
    }
  });

  it('says folderMissing when the picked folder is gone, and writes nowhere', async () => {
    const pictures = makeDir('Pictures', { missing: true });
    const { saver, downloadCalls } = makeSaver({ folder: pictures, subPath: ['Screenshots'] });
    const { save, warnings } = await saver.save(request());
    assert.deepEqual(save, {
      location: 'none',
      label: 'Not saved',
      files: 0,
      needsPermission: false,
      folderMissing: true,
      folderLabel: 'Pictures/Screenshots',
    });
    assert.deepEqual(warnings, []);
    assert.equal(downloadCalls.length, 0);
  });

  it('also finds a gone folder that has no sub folder (version 1.0.0)', async () => {
    const gone = makeDir('Screenshots', { missing: true });
    const { saver, downloadCalls } = makeSaver({ folder: gone, subPath: [] });
    const { save } = await saver.save(request());
    assert.equal(save.location, 'none');
    assert.equal(save.folderMissing, true);
    assert.equal(save.needsPermission, false);
    assert.equal(downloadCalls.length, 0);
  });

  it('reports a write error that is not about access, and does not download', async () => {
    const pictures = makeDir('Pictures', { failWriteOf: `${BASE}.png` });
    const { saver, downloadCalls } = makeSaver({ folder: pictures, subPath: ['Screenshots'] });
    const { save } = await saver.save(request());
    assert.deepEqual(save, {
      location: 'none',
      label: 'Not saved',
      files: 0,
      needsPermission: false,
      error: 'Could not write to the chosen folder.',
      folderLabel: 'Pictures/Screenshots',
    });
    assert.equal(downloadCalls.length, 0);
  });
});

describe('saver: downloads', () => {
  it('downloads under Downloads/<folderName> when no folder is chosen', async () => {
    const { saver, downloadCalls, urlBlobs } = makeSaver();
    const req = request();
    const { save, warnings } = await saver.save(req);
    assert.deepEqual(save, { location: 'downloads', label: 'Downloads/Spool', files: 4, needsPermission: false });
    assert.deepEqual(warnings, []);
    assert.deepEqual(
      downloadCalls[0]?.map((f) => f.path),
      [
        `Spool/${BASE}.png`,
        `Spool/Spool for AI/${BASE}/screenshot-01-of-03.png`,
        `Spool/Spool for AI/${BASE}/screenshot-02-of-03.png`,
        `Spool/Spool for AI/${BASE}/screenshot-03-of-03.png`,
      ],
    );
    assert.equal(urlBlobs[0], req.full, 'the URL is made from the Blob of the file');
    assert.equal(urlBlobs[1], req.tiles[0]);
  });

  it('uses the folder name of the settings', async () => {
    const { saver, downloadCalls } = makeSaver();
    const { save } = await saver.save(request({ folderName: 'Shots' }));
    assert.equal(save.label, 'Downloads/Shots');
    assert.ok(downloadCalls[0]?.every((f) => f.path.startsWith('Shots/')));
  });

  it('revokes every blob URL after the service worker replied, also when it fails', async () => {
    const ok = makeSaver();
    await ok.saver.save(request());
    assert.equal(ok.revoked.length, 4);

    const failing = createSaver({
      folderStore: { getSaveTarget: async () => null, folderPermission: async () => 'denied' },
      requestDownloads: async () => {
        throw new Error('the worker is gone');
      },
      makeUrl: () => 'blob:chrome-extension://x/1',
      revokeUrl: (url) => revoked.push(url),
    });
    /** @type {string[]} */
    const revoked = [];
    const { save } = await failing.save(request());
    assert.equal(revoked.length, 4);
    assert.deepEqual(save, {
      location: 'none',
      label: 'Not saved',
      files: 0,
      needsPermission: false,
      error: 'Could not save the files.',
    });
  });

  it('does not download when a chosen folder is not granted: it names the folder', async () => {
    for (const permission of /** @type {const} */ (['prompt', 'denied'])) {
      const folder = makeDir();
      const { saver, downloadCalls } = makeSaver({ folder, permission });
      const { save, warnings } = await saver.save(request());
      assert.equal(save.location, 'none', permission);
      assert.equal(save.needsPermission, true, permission);
      assert.equal(save.folderLabel, 'Screenshots', 'the page names the folder that needs a click');
      assert.deepEqual(warnings, []);
      assert.equal(downloadCalls.length, 0);
      assert.deepEqual(listFiles(folder), [], 'nothing written without access');
    }
  });

  it('treats a permission state that cannot be read as denied', async () => {
    const { saver, downloadCalls } = makeSaver({ folder: makeDir(), permissionFails: true });
    const { save } = await saver.save(request());
    assert.equal(save.location, 'none');
    assert.equal(save.needsPermission, true);
    assert.equal(downloadCalls.length, 0);
  });

  it('writes nothing when the store cannot be read: a folder may be chosen, so no Downloads', async () => {
    const { saver, downloadCalls } = makeSaver({ storeFails: true });
    const { save } = await saver.save(request());
    assert.deepEqual(save, {
      location: 'none',
      label: 'Not saved',
      files: 0,
      needsPermission: false,
      error: 'Spool could not read where to save. Try again.',
    });
    assert.equal(downloadCalls.length, 0);
  });

  it('reads the target with readSaveTarget when the store has it: null is "no folder"', async () => {
    let fails = true;
    const downloads = [];
    const saver = createSaver({
      folderStore: {
        getSaveTarget: async () => null, // the lenient reader would hide the failure
        readSaveTarget: async () => {
          if (fails) throw new Error('IndexedDB failed');
          return null;
        },
        folderPermission: async () => 'granted',
      },
      requestDownloads: async (files) => {
        downloads.push(files);
        return { saved: files.length, rejected: 0, interrupted: 0 };
      },
      makeUrl: () => 'blob:chrome-extension://x/1',
      revokeUrl: () => {},
    });
    const failed = await saver.save(request());
    assert.equal(failed.save.location, 'none');
    assert.match(failed.save.error ?? '', /could not read where to save/);
    assert.equal(downloads.length, 0);
    fails = false;
    const saved = await saver.save(request());
    assert.equal(saved.save.location, 'downloads', 'no folder chosen: Downloads');
  });

  it('does not download when a write in the folder fails before the first file', async () => {
    const folder = makeDir('Screenshots', { failWriteOf: `${BASE}.png` });
    const { saver, downloadCalls } = makeSaver({ folder });
    const { save, warnings } = await saver.save(request());
    assert.equal(save.location, 'none');
    assert.equal(save.needsPermission, false, 'not an access problem');
    assert.equal(save.error, 'Could not write to the chosen folder.');
    assert.deepEqual(warnings, [], 'no line about Downloads');
    assert.equal(downloadCalls.length, 0);
  });

  it('keeps the files of a write that stops half way, and says how many failed', async () => {
    // The full image and the first screenshot are written, the second one fails.
    const folder = makeDir('Screenshots', { failWriteOf: 'screenshot-02-of-03.png' });
    const { saver, downloadCalls } = makeSaver({ folder });
    const { save, warnings } = await saver.save(request());
    assert.deepEqual(save, {
      location: 'folder',
      label: 'Screenshots',
      files: 2,
      needsPermission: false,
      failed: 2,
      error: 'Some files could not be saved.',
    });
    assert.deepEqual(warnings, []);
    assert.equal(downloadCalls.length, 0, 'no copy to Downloads');
    assert.deepEqual(listFiles(folder), [
      `${BASE}.png`,
      `Spool for AI/${BASE}/screenshot-01-of-03.png`,
    ]);
  });

  it('asks for access when the folder refuses the write with NotAllowedError', async () => {
    const folder = makeDir('Screenshots', { denyWrites: true });
    const { saver, downloadCalls } = makeSaver({ folder });
    const { save, warnings } = await saver.save(request());
    assert.equal(save.location, 'none');
    assert.equal(save.needsPermission, true);
    assert.equal(save.folderLabel, 'Screenshots');
    assert.deepEqual(warnings, []);
    assert.equal(downloadCalls.length, 0);
  });

  it('tries the whole set again without the title when Chrome refuses the first names', async () => {
    const { saver, downloadCalls } = makeSaver({
      downloads: (files, call) =>
        call === 0
          ? { saved: 0, rejected: files.length, interrupted: 0 }
          : { saved: files.length, rejected: 0, interrupted: 0 },
    });
    const { save } = await saver.save(request());
    assert.equal(downloadCalls.length, 2);
    assert.ok(downloadCalls[0]?.[0]?.path.includes('Inbox - Mail'));
    assert.ok(!downloadCalls[1]?.[0]?.path.includes('Inbox'));
    assert.equal(downloadCalls[1]?.[0]?.path, 'Spool/Spool 2026-11-06 15.22.48.png');
    assert.equal(save.location, 'downloads');
    assert.equal(save.files, 4);
    assert.equal(save.error, undefined);
  });

  it('does not try again when the name has no title anyway', async () => {
    const { saver, downloadCalls } = makeSaver({
      downloads: (files) => ({ saved: 0, rejected: files.length, interrupted: 0 }),
    });
    const { save } = await saver.save(request({ title: '' }));
    assert.equal(downloadCalls.length, 1);
    assert.equal(save.location, 'none');
    assert.equal(save.error, 'Could not save the files.');
  });

  it('does not try again for a download that started and was interrupted', async () => {
    const { saver, downloadCalls } = makeSaver({
      downloads: () => ({ saved: 0, rejected: 0, interrupted: 4 }),
    });
    const { save } = await saver.save(request());
    assert.equal(downloadCalls.length, 1);
    assert.equal(save.location, 'none');
  });

  it('reports some files as saved when not all of them were', async () => {
    const { saver } = makeSaver({ downloads: () => ({ saved: 3, rejected: 0, interrupted: 1 }) });
    const { save } = await saver.save(request());
    // `failed` lets the toast say "1 of 4 files didn't save".
    assert.deepEqual(save, {
      location: 'downloads',
      label: 'Downloads/Spool',
      files: 3,
      needsPermission: false,
      failed: 1,
      error: 'Some files could not be saved.',
    });
  });
});

describe('saver: the saves of one capture', () => {
  const ID = '22222222-2222-4222-8222-222222222222';

  it('a retry after a save that stopped part-way writes only the files that failed', async () => {
    const options = { failWriteOf: 'screenshot-02-of-03.png' };
    const folder = makeDir('Screenshots', options);
    const { saver } = makeSaver({ folder });
    const first = await saver.save(request({ captureId: ID }));
    assert.equal(first.save.files, 2);
    assert.equal(first.save.failed, 2);
    // The disk has room again: the retry writes screenshots 2 and 3, in the same folder.
    delete (/** @type {any} */ (options)).failWriteOf;
    const fullBefore = folder.files.get(`${BASE}.png`);
    const retry = await saver.save(request({ captureId: ID }));
    assert.deepEqual(retry.save, { location: 'folder', label: 'Screenshots', files: 4, needsPermission: false });
    assert.deepEqual(listFiles(folder), [
      `${BASE}.png`,
      `Spool for AI/${BASE}/screenshot-01-of-03.png`,
      `Spool for AI/${BASE}/screenshot-02-of-03.png`,
      `Spool for AI/${BASE}/screenshot-03-of-03.png`,
    ], 'no second set "(2)"');
    assert.equal(folder.files.get(`${BASE}.png`), fullBefore, 'the full image is not written again');
  });

  it('screenshots saved one at a time go into one capture folder', async () => {
    const folder = makeDir('Screenshots');
    const { saver } = makeSaver({ folder });
    for (const only of [0, 2, 'full']) {
      const { save } = await saver.save(request({ captureId: ID, only: /** @type {any} */ (only) }));
      assert.equal(save.files, 1);
    }
    assert.deepEqual(listFiles(folder), [
      `${BASE}.png`,
      `Spool for AI/${BASE}/screenshot-01-of-03.png`,
      `Spool for AI/${BASE}/screenshot-03-of-03.png`,
    ]);
    // A save of every file afterwards writes the one that is missing, in the same folder.
    const all = await saver.save(request({ captureId: ID }));
    assert.equal(all.save.files, 4);
    assert.equal(listFiles(folder).length, 4);
    assert.ok(listFiles(folder).every((path) => !path.includes('(2)')));
  });

  it('two screenshots saved at the same time also go into one capture folder', async () => {
    const folder = makeDir('Screenshots');
    const { saver } = makeSaver({ folder });
    const saves = await Promise.all(
      [0, 1].map((only) => saver.save(request({ captureId: ID, only }))),
    );
    assert.deepEqual(saves.map((s) => s.save.files), [1, 1]);
    // The next save of every file writes only what is missing: no second set.
    const all = await saver.save(request({ captureId: ID }));
    assert.equal(all.save.files, 4);
    assert.deepEqual(listFiles(folder), [
      `${BASE}.png`,
      `Spool for AI/${BASE}/screenshot-01-of-03.png`,
      `Spool for AI/${BASE}/screenshot-02-of-03.png`,
      `Spool for AI/${BASE}/screenshot-03-of-03.png`,
    ]);
  });

  it('another capture, or a save with no capture ID, still gets a free name', async () => {
    const folder = makeDir('Screenshots');
    const { saver } = makeSaver({ folder });
    await saver.save(request({ captureId: ID }));
    await saver.save(request({ captureId: '33333333-3333-4333-8333-333333333333' }));
    await saver.save(request());
    const names = listFiles(folder).filter((path) => !path.includes('/'));
    assert.deepEqual(names, [`${BASE} (2).png`, `${BASE} (3).png`, `${BASE}.png`]);
  });

  it('a file that is there but was not written for this capture is never replaced', async () => {
    const folder = makeDir('Screenshots');
    const { saver } = makeSaver({ folder });
    await saver.save(request({ captureId: ID, only: 0 }));
    // Someone else's file stands where screenshot 2 of this capture goes.
    const theirs = blob(1);
    folder.dirs.get('Spool for AI').dirs.get(BASE).files.set('screenshot-02-of-03.png', theirs);
    const { save } = await saver.save(request({ captureId: ID }));
    assert.equal(save.files, 4);
    assert.equal(folder.dirs.get('Spool for AI').dirs.get(BASE).files.get('screenshot-02-of-03.png'), theirs);
    assert.ok(listFiles(folder).includes(`${BASE} (2).png`), 'a new set under a free name');
  });

  it('a retry in Downloads downloads only the files that did not complete', async () => {
    const { saver, downloadCalls } = makeSaver({
      downloads: (files, call) =>
        call === 0
          ? { saved: 3, rejected: 0, interrupted: 1, done: [true, true, false, true] }
          : { saved: files.length, rejected: 0, interrupted: 0, done: files.map(() => true) },
    });
    const first = await saver.save(request({ captureId: ID }));
    assert.equal(first.save.failed, 1);
    const retry = await saver.save(request({ captureId: ID }));
    assert.deepEqual(downloadCalls[1]?.map((f) => f.path), [
      `Spool/Spool for AI/${BASE}/screenshot-02-of-03.png`,
    ]);
    assert.deepEqual(retry.save, { location: 'downloads', label: 'Downloads/Spool', files: 4, needsPermission: false });
  });

  it('one screenshot saved again after a full save is written again, in the same set', async () => {
    const { saver, downloadCalls } = makeSaver({
      downloads: (files) => ({ saved: files.length, rejected: 0, interrupted: 0, done: files.map(() => true) }),
    });
    await saver.save(request({ captureId: ID }));
    const one = await saver.save(request({ captureId: ID, only: 1 }));
    assert.deepEqual(downloadCalls[1]?.map((f) => f.path), [`Spool/Spool for AI/${BASE}/screenshot-02-of-03.png`]);
    assert.equal(one.save.files, 1);
    assert.equal(one.save.error, undefined);

    const folder = makeDir('Screenshots');
    const inFolder = makeSaver({ folder });
    await inFolder.saver.save(request({ captureId: ID }));
    const again = await inFolder.saver.save(request({ captureId: ID, only: 1 }));
    assert.equal(again.save.files, 1);
    assert.equal(listFiles(folder).length, 4, 'the same file, not a second set');
  });

  it('folder: a save of every file after the user deleted some writes them again, in the same set', async () => {
    const folder = makeDir('Screenshots');
    const { saver } = makeSaver({ folder });
    await saver.save(request({ captureId: ID }));
    const tilesDir = folder.dirs.get('Spool for AI').dirs.get(BASE);
    const keptTile = tilesDir.files.get('screenshot-01-of-03.png');
    // The user deletes the full image and screenshot 2.
    folder.files.delete(`${BASE}.png`);
    tilesDir.files.delete('screenshot-02-of-03.png');
    const req = request({ captureId: ID });
    const again = await saver.save(req);
    assert.deepEqual(again.save, { location: 'folder', label: 'Screenshots', files: 4, needsPermission: false });
    assert.deepEqual(listFiles(folder), [
      `${BASE}.png`,
      `Spool for AI/${BASE}/screenshot-01-of-03.png`,
      `Spool for AI/${BASE}/screenshot-02-of-03.png`,
      `Spool for AI/${BASE}/screenshot-03-of-03.png`,
    ], 'the same names: no second set "(2)"');
    assert.equal(folder.files.get(`${BASE}.png`), req.full, 'the deleted full image is written again');
    assert.equal(tilesDir.files.get('screenshot-02-of-03.png'), req.tiles[1]);
    assert.equal(tilesDir.files.get('screenshot-01-of-03.png'), keptTile, 'a file that is there is not written again');
  });

  it('folder: a save of every file after the user deleted the whole tiles folder writes it again', async () => {
    const folder = makeDir('Screenshots');
    const { saver } = makeSaver({ folder });
    await saver.save(request({ captureId: ID }));
    folder.dirs.delete('Spool for AI');
    const again = await saver.save(request({ captureId: ID }));
    assert.equal(again.save.files, 4);
    assert.equal(again.save.error, undefined);
    assert.equal(listFiles(folder).length, 4);
    assert.ok(listFiles(folder).every((path) => !path.includes('(2)')));
  });

  it('folder: a save of every file when every file is still there writes nothing and says saved', async () => {
    const folder = makeDir('Screenshots');
    const { saver } = makeSaver({ folder });
    await saver.save(request({ captureId: ID }));
    const before = new Map(folder.dirs.get('Spool for AI').dirs.get(BASE).files);
    const fullBefore = folder.files.get(`${BASE}.png`);
    const again = await saver.save(request({ captureId: ID }));
    assert.deepEqual(again.save, { location: 'folder', label: 'Screenshots', files: 4, needsPermission: false });
    assert.equal(folder.files.get(`${BASE}.png`), fullBefore);
    assert.deepEqual(new Map(folder.dirs.get('Spool for AI').dirs.get(BASE).files), before);
    assert.equal(listFiles(folder).length, 4);
  });

  it('folder: one screenshot saved again after the user deleted it is written again, in the same set', async () => {
    const folder = makeDir('Screenshots');
    const { saver } = makeSaver({ folder });
    await saver.save(request({ captureId: ID, only: 0 }));
    folder.dirs.get('Spool for AI').dirs.get(BASE).files.delete('screenshot-01-of-03.png');
    const again = await saver.save(request({ captureId: ID, only: 0 }));
    assert.equal(again.save.files, 1);
    assert.deepEqual(listFiles(folder), [`Spool for AI/${BASE}/screenshot-01-of-03.png`]);
  });

  it('folder: a retry after the user deleted a file that the failed save wrote writes that file too', async () => {
    const options = { failWriteOf: 'screenshot-02-of-03.png' };
    const folder = makeDir('Screenshots', options);
    const { saver } = makeSaver({ folder });
    await saver.save(request({ captureId: ID }));
    delete (/** @type {any} */ (options)).failWriteOf;
    folder.files.delete(`${BASE}.png`);
    const retry = await saver.save(request({ captureId: ID }));
    assert.deepEqual(retry.save, { location: 'folder', label: 'Screenshots', files: 4, needsPermission: false });
    assert.equal(listFiles(folder).length, 4);
    assert.ok(listFiles(folder).every((path) => !path.includes('(2)')));
  });

  /** A downloader that completes every file. */
  const allComplete = (/** @type {{ path: string }[]} */ files) => ({
    saved: files.length,
    rejected: 0,
    interrupted: 0,
    done: files.map(() => true),
  });

  it('Downloads: a save of every file after a complete one downloads every file again (it cannot check them)', async () => {
    const { saver, downloadCalls } = makeSaver({ downloads: allComplete });
    await saver.save(request({ captureId: ID }));
    const again = await saver.save(request({ captureId: ID }));
    assert.equal(downloadCalls.length, 2, 'memory does not stand in for the files');
    assert.deepEqual(
      downloadCalls[1]?.map((f) => f.path),
      downloadCalls[0]?.map((f) => f.path),
      'the same names: Chrome makes " (1)" only for a file that is still there',
    );
    assert.deepEqual(again.save, { location: 'downloads', label: 'Downloads/Spool', files: 4, needsPermission: false });
  });

  it('Downloads: a save again whose downloads fail says so, and does not count the earlier files', async () => {
    const { saver } = makeSaver({
      downloads: (files, call) =>
        call === 0 ? allComplete(files) : { saved: 0, rejected: 0, interrupted: files.length, done: files.map(() => false) },
    });
    await saver.save(request({ captureId: ID }));
    const again = await saver.save(request({ captureId: ID }));
    assert.equal(again.save.location, 'none');
    assert.equal(again.save.files, 0);
    assert.equal(again.save.error, 'Could not save the files.');
  });

  it('Downloads: one screenshot saved again whose download fails is not counted as saved', async () => {
    const { saver } = makeSaver({
      downloads: (files, call) =>
        call === 0 ? allComplete(files) : { saved: 0, rejected: 0, interrupted: 1, done: [false] },
    });
    await saver.save(request({ captureId: ID }));
    const one = await saver.save(request({ captureId: ID, only: 1 }));
    assert.equal(one.save.location, 'none');
    assert.equal(one.save.files, 0);
  });

  it('Downloads: after a retry completes, the next save of every file downloads all of them again', async () => {
    const { saver, downloadCalls } = makeSaver({
      downloads: (files, call) =>
        call === 0
          ? { saved: 3, rejected: 0, interrupted: 1, done: [true, true, false, true] }
          : allComplete(files),
    });
    await saver.save(request({ captureId: ID }));
    await saver.save(request({ captureId: ID }));
    assert.equal(downloadCalls[1]?.length, 1, 'the retry downloads only the file that failed');
    await saver.save(request({ captureId: ID }));
    assert.equal(downloadCalls[2]?.length, 4, 'not a retry any more');
    assert.ok(downloadCalls.flat().every((f) => f.path.includes(BASE)), 'one set: one base name');
  });

  it('Downloads: screenshots saved one at a time share one folder, and a later save of every file downloads all', async () => {
    const { saver, downloadCalls } = makeSaver({ downloads: allComplete });
    await saver.save(request({ captureId: ID, only: 0 }));
    await saver.save(request({ captureId: ID, only: 2 }));
    assert.deepEqual(downloadCalls.map((call) => call.map((f) => f.path)), [
      [`Spool/Spool for AI/${BASE}/screenshot-01-of-03.png`],
      [`Spool/Spool for AI/${BASE}/screenshot-03-of-03.png`],
    ]);
    // Not a retry: the two files saved one at a time may be gone, so they go again too.
    const all = await saver.save(request({ captureId: ID }));
    assert.equal(downloadCalls[2]?.length, 4);
    assert.equal(all.save.files, 4);
  });

  it('Downloads: a retry still skips the files that completed, also after one screenshot was saved meanwhile', async () => {
    const { saver, downloadCalls } = makeSaver({
      downloads: (files, call) =>
        call === 0
          ? { saved: 2, rejected: 0, interrupted: 2, done: [true, true, false, false] }
          : allComplete(files),
    });
    await saver.save(request({ captureId: ID }));
    await saver.save(request({ captureId: ID, only: 1 })); // screenshot 2, one of the two that failed
    const retry = await saver.save(request({ captureId: ID }));
    assert.deepEqual(downloadCalls[2]?.map((f) => f.path), [`Spool/Spool for AI/${BASE}/screenshot-03-of-03.png`]);
    assert.deepEqual(retry.save, { location: 'downloads', label: 'Downloads/Spool', files: 4, needsPermission: false });
  });

  it('the saver forgets the oldest capture after MAX_REMEMBERED_CAPTURES', async () => {
    const folder = makeDir('Screenshots');
    const { saver } = makeSaver({ folder });
    const ids = ['a', 'b', 'c', 'd', 'e'];
    for (const id of ids) await saver.save(request({ captureId: id, only: 0, title: `T ${id}` }));
    // 'a' is forgotten: a second save of it goes to a new folder; 'e' is remembered.
    await saver.save(request({ captureId: 'a', only: 1, title: 'T a' }));
    await saver.save(request({ captureId: 'e', only: 1, title: 'T e' }));
    const tiles = [...folder.dirs.get('Spool for AI').dirs.keys()].sort();
    assert.ok(tiles.some((name) => name.endsWith('T a (2)')), tiles.join(', '));
    assert.ok(!tiles.some((name) => name.endsWith('T e (2)')), tiles.join(', '));
  });
});

describe('saver: nothing to save', () => {
  it('says "none" when both settings are off, and touches nothing', async () => {
    const folder = makeDir();
    const { saver, downloadCalls } = makeSaver({ folder });
    const { save } = await saver.save(request({ saveFull: false, saveTiles: false }));
    assert.deepEqual(save, { location: 'none', label: 'Not saved', files: 0, needsPermission: false });
    assert.deepEqual(listFiles(folder), []);
    assert.equal(downloadCalls.length, 0);
  });

  it('leaves out the full image when it was not built, and saves the tiles', async () => {
    const { saver, downloadCalls } = makeSaver();
    const { save } = await saver.save(request({ full: null }));
    assert.equal(save.files, 3);
    assert.ok(downloadCalls[0]?.every((f) => f.path.includes('screenshot-')));
  });

  it('says "none" when only the full image was asked for and it was not built', async () => {
    const { saver } = makeSaver();
    const { save } = await saver.save(request({ full: null, saveTiles: false }));
    assert.equal(save.location, 'none');
    assert.equal(save.error, undefined);
  });
});
