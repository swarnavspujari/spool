// @ts-check
/**
 * The version 2 saving rules of the saver (docs/contracts.md 7.3 and section 8): nothing is written
 * by default, a chosen folder that cannot be written never falls back to Downloads, a write that
 * fails leaves no empty file, and one item can be saved alone.
 *
 * The folder fake here behaves like the File System Access API where it matters:
 * `getFileHandle(name, { create: true })` makes an EMPTY file at once, and a writable keeps its data
 * apart until `close()`.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { writeFiles } from '../../src/offscreen/folder-writer.js';
import { createSaver } from '../../src/offscreen/save.js';

const DATE = new Date(2026, 10, 6, 15, 22, 48);
const BASE = 'Spool 2026-11-06 15.22.48 Inbox - Mail';

/**
 * @typedef {Object} DirOptions
 * @property {string} [failWriteOf]     `write` of this file name throws (a full disk).
 * @property {string} [failCreateOf]    `createWritable` of this file name throws.
 * @property {string} [failCloseOf]     `close` of this file name throws.
 * @property {string} [failRemoveOf]    `removeEntry` of this file name throws.
 * @property {boolean} [denyWrites]     Every `createWritable` throws NotAllowedError.
 * @property {boolean} [missing]        The folder is gone: every call throws NotFoundError.
 */

/**
 * @param {string} name
 * @param {DirOptions} [options]
 * @returns {any}
 */
function makeDir(name, options = {}) {
  /** @type {Map<string, any>} */
  const dirs = new Map();
  /** @type {Map<string, Blob>} */
  const files = new Map();
  /** @type {string[]} */
  const removed = [];
  const gone = () => new DOMException('gone', 'NotFoundError');
  const dir = {
    kind: 'directory',
    name,
    dirs,
    files,
    removed,
    /** @param {string} n @param {{ create?: boolean }} [o] */
    async getDirectoryHandle(n, o = {}) {
      if (options.missing) throw gone();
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
      if (options.missing) throw gone();
      if (dirs.has(n)) throw new DOMException('is a directory', 'TypeMismatchError');
      if (!files.has(n)) {
        if (!o.create) throw new DOMException('not found', 'NotFoundError');
        files.set(n, new Blob([])); // Like the real API: the empty file exists now.
      }
      return {
        name: n,
        async createWritable() {
          if (options.denyWrites) throw new DOMException('no access', 'NotAllowedError');
          if (options.failCreateOf === n) throw new Error('cannot open');
          /** @type {Blob | null} */
          let pending = null;
          return {
            async write(/** @type {Blob} */ blob) {
              if (options.failWriteOf === n) throw new Error('disk full');
              pending = blob;
            },
            async close() {
              if (options.failCloseOf === n) throw new Error('close failed');
              if (pending) files.set(n, pending);
            },
            async abort() {
              pending = null;
            },
          };
        },
      };
    },
    /** @param {string} n */
    async removeEntry(n) {
      if (options.failRemoveOf === n) throw new Error('locked');
      if (!files.delete(n)) throw new DOMException('not found', 'NotFoundError');
      removed.push(n);
    },
    async *values() {
      if (options.missing) throw gone();
      yield* dirs.values();
    },
  };
  return dir;
}

/** Every file below a directory as "a/b/c.png" with its size. @param {any} dir @param {string} [prefix] @returns {string[]} */
function listFiles(dir, prefix = '') {
  /** @type {string[]} */
  const out = [];
  for (const [n, b] of dir.files) out.push(`${prefix}${n} (${b.size})`);
  for (const [n, d] of dir.dirs) out.push(...listFiles(d, `${prefix}${n}/`));
  return out.sort();
}

const blob = (/** @type {number} */ n) => new Blob([new Uint8Array(n)]);

/**
 * @param {{
 *   folder?: any,
 *   subPath?: string[],
 *   permission?: 'granted' | 'prompt' | 'denied',
 *   exists?: boolean,
 *   noExistsCheck?: boolean,
 * }} [o]
 */
function makeSaver(o = {}) {
  /** @type {string[]} */
  const calls = [];
  /** @type {{ path: string, url: string }[][]} */
  const downloads = [];
  /** @type {import('../../src/offscreen/save.js').FolderStore} */
  const folderStore = {
    async getSaveTarget() {
      calls.push('getSaveTarget');
      return o.folder ? { handle: o.folder, subPath: o.subPath ?? [] } : null;
    },
    async folderPermission() {
      calls.push('folderPermission');
      return o.permission ?? 'granted';
    },
  };
  if (!o.noExistsCheck) {
    folderStore.folderExists = async () => {
      calls.push('folderExists');
      return o.exists ?? true;
    };
  }
  const saver = createSaver({
    folderStore,
    async requestDownloads(files) {
      downloads.push(files);
      return { saved: files.length, rejected: 0, interrupted: 0 };
    },
    makeUrl: () => 'blob:chrome-extension://x/1',
    revokeUrl: () => {},
  });
  return { saver, calls, downloads };
}

/** @param {Partial<import('../../src/offscreen/save.js').SaveRequest>} [over] */
function request(over = {}) {
  return {
    date: DATE,
    title: 'Inbox - Mail',
    tileCount: 4,
    tiles: [blob(11), blob(12), blob(13), blob(14)],
    full: blob(100),
    saveTiles: true,
    saveFull: true,
    folderName: 'Spool',
    ...over,
  };
}

const NOT_SAVED = { location: 'none', label: 'Not saved', files: 0, needsPermission: false };

describe('auto-save', () => {
  it('auto-save off writes nothing', async () => {
    const folder = makeDir('Pictures');
    for (const withFolder of [true, false]) {
      const { saver, calls, downloads } = makeSaver(withFolder ? { folder, subPath: ['Screenshots'] } : {});
      const { save, warnings } = await saver.save(request({ autoSave: false }));
      assert.deepEqual(save, NOT_SAVED);
      assert.deepEqual(warnings, []);
      assert.deepEqual(calls, [], 'the folder store is not even asked');
      assert.deepEqual(downloads, [], 'no sw/download');
    }
    assert.deepEqual(listFiles(folder), []);
  });

  it('auto-save on, or a save the user asked for (no autoSave field), saves', async () => {
    for (const over of [{ autoSave: true }, {}]) {
      const { saver, downloads } = makeSaver();
      const { save } = await saver.save(request(over));
      assert.equal(save.location, 'downloads');
      assert.equal(downloads.length, 1);
    }
  });
});

describe('a chosen folder never falls back to Downloads', () => {
  it('a chosen folder that is not writable never falls back to Downloads', async () => {
    for (const permission of /** @type {const} */ (['prompt', 'denied'])) {
      const pictures = makeDir('Pictures');
      const { saver, downloads, calls } = makeSaver({ folder: pictures, subPath: ['Screenshots'], permission });
      const { save } = await saver.save(request());
      assert.deepEqual(save, { ...NOT_SAVED, needsPermission: true, folderLabel: 'Pictures/Screenshots' });
      assert.deepEqual(downloads, [], permission);
      assert.deepEqual(calls, ['getSaveTarget', 'folderPermission'], 'no write is tried');
      assert.deepEqual(listFiles(pictures), []);
    }
  });

  it('a write refused for access (NotAllowedError, SecurityError) needs the permission, no Downloads', async () => {
    const pictures = makeDir('Pictures', { denyWrites: true });
    const { saver, downloads } = makeSaver({ folder: pictures, subPath: ['Screenshots'] });
    const { save } = await saver.save(request());
    assert.deepEqual(save, { ...NOT_SAVED, needsPermission: true, folderLabel: 'Pictures/Screenshots' });
    assert.deepEqual(downloads, []);
    assert.deepEqual(listFiles(pictures), [], 'the empty file of the refused write is gone too');
  });

  it('Downloads is used only when no folder is chosen', async () => {
    const { saver, downloads } = makeSaver();
    const { save } = await saver.save(request());
    assert.deepEqual(save, { location: 'downloads', label: 'Downloads/Spool', files: 5, needsPermission: false });
    assert.equal(downloads[0]?.length, 5);
  });
});

describe('a missing folder', () => {
  it('a missing folder says folderMissing', async () => {
    // The browser still says granted (a permission is kept by path); folderExists says gone.
    const pictures = makeDir('Pictures');
    const { saver, downloads, calls } = makeSaver({ folder: pictures, subPath: ['Screenshots'], exists: false });
    const { save } = await saver.save(request());
    assert.deepEqual(save, { ...NOT_SAVED, folderMissing: true, folderLabel: 'Pictures/Screenshots' });
    assert.deepEqual(calls, ['getSaveTarget', 'folderPermission', 'folderExists']);
    assert.deepEqual(downloads, []);
    assert.deepEqual(listFiles(pictures), [], 'nothing is made in a folder that is gone');
  });

  it('a NotFoundError of the folder itself says folderMissing too (no folderExists in the store)', async () => {
    for (const subPath of [['Screenshots'], []]) {
      const gone = makeDir('Pictures', { missing: true });
      const { saver, downloads } = makeSaver({ folder: gone, subPath, noExistsCheck: true });
      const { save } = await saver.save(request());
      assert.equal(save.location, 'none');
      assert.equal(save.folderMissing, true);
      assert.equal(save.needsPermission, false);
      assert.deepEqual(downloads, []);
    }
  });
});

describe('a write that fails', () => {
  it('a failed write leaves no empty file', async () => {
    // 5 files: the full image, then 4 AI screenshots. The 2nd file fails.
    const pictures = makeDir('Pictures', { failWriteOf: 'screenshot-01-of-04.png' });
    const { saver, downloads } = makeSaver({ folder: pictures, subPath: ['Screenshots'] });
    const { save, warnings } = await saver.save(request());
    assert.deepEqual(save, {
      location: 'folder',
      label: 'Pictures/Screenshots',
      files: 1,
      needsPermission: false,
      failed: 4,
      error: 'Some files could not be saved.',
    });
    assert.deepEqual(warnings, [], 'no line about Downloads');
    assert.deepEqual(downloads, [], 'no copy to Downloads');
    assert.deepEqual(listFiles(pictures), [`Screenshots/${BASE}.png (100)`], 'one file stays, no empty file');
  });

  it('removes the empty file when createWritable or close fails, and keeps the first error', async () => {
    for (const options of [{ failCreateOf: 'a.png' }, { failCloseOf: 'a.png' }, { failWriteOf: 'a.png' }]) {
      const root = makeDir('Root', options);
      await assert.rejects(writeFiles(root, [{ kind: 'full', path: ['a.png'], blob: blob(3) }]), (e) =>
        e instanceof Error && /cannot open|close failed|disk full/.test(e.message),
      );
      assert.deepEqual(listFiles(root), [], JSON.stringify(options));
      assert.deepEqual(root.removed, ['a.png']);
    }
  });

  it('a removal that fails is ignored: the write error is what the caller gets', async () => {
    const root = makeDir('Root', { failWriteOf: 'a.png', failRemoveOf: 'a.png' });
    const progress = { written: 0 };
    await assert.rejects(writeFiles(root, [{ kind: 'full', path: ['a.png'], blob: blob(3) }], progress), /disk full/);
    assert.equal(progress.written, 0);
  });

  it('a failure before the first file says so, with the folder, and does not download', async () => {
    const pictures = makeDir('Pictures', { failWriteOf: `${BASE}.png` });
    const { saver, downloads } = makeSaver({ folder: pictures, subPath: ['Screenshots'] });
    const { save } = await saver.save(request());
    assert.deepEqual(save, {
      ...NOT_SAVED,
      error: 'Could not write to the chosen folder.',
      folderLabel: 'Pictures/Screenshots',
    });
    assert.deepEqual(downloads, []);
    assert.deepEqual(listFiles(pictures), [], 'no empty file and no empty name');
  });
});

describe('one item (`only`)', () => {
  it('saves the full image alone, under the name of a full save', async () => {
    const pictures = makeDir('Pictures');
    const { saver } = makeSaver({ folder: pictures, subPath: ['Screenshots'] });
    const { save } = await saver.save(request({ only: 'full', saveFull: false, saveTiles: false }));
    assert.deepEqual(save, { location: 'folder', label: 'Pictures/Screenshots', files: 1, needsPermission: false });
    assert.deepEqual(listFiles(pictures), [`Screenshots/${BASE}.png (100)`]);
  });

  it('saves one AI screenshot alone, under the name of a full save', async () => {
    const pictures = makeDir('Pictures');
    const { saver } = makeSaver({ folder: pictures, subPath: ['Screenshots'] });
    const { save } = await saver.save(request({ only: 2, saveTiles: false }));
    assert.equal(save.files, 1);
    assert.deepEqual(listFiles(pictures), [`Screenshots/Spool for AI/${BASE}/screenshot-03-of-04.png (13)`]);
  });

  it('saves one item in Downloads when no folder is chosen', async () => {
    const { saver, downloads } = makeSaver();
    await saver.save(request({ only: 0 }));
    await saver.save(request({ only: 'full' }));
    assert.deepEqual(
      downloads.map((list) => list.map((f) => f.path)),
      [[`Spool/Spool for AI/${BASE}/screenshot-01-of-04.png`], [`Spool/${BASE}.png`]],
    );
  });

  it('for a capture that is one image, item 0 and the full image are the same flat file', async () => {
    const one = blob(5);
    for (const only of /** @type {const} */ ([0, 'full'])) {
      const pictures = makeDir('Pictures');
      const { saver } = makeSaver({ folder: pictures, subPath: [] });
      const { save } = await saver.save(request({ only, tileCount: 1, tiles: [one], full: one, fitsOneImage: true }));
      assert.equal(save.files, 1, String(only));
      assert.deepEqual(listFiles(pictures), [`${BASE}.png (5)`]);
    }
  });

  it('an item that does not exist saves nothing', async () => {
    const { saver, downloads, calls } = makeSaver();
    // Tile 9 of a capture with 4, and the full image that could not be built.
    for (const only of /** @type {const} */ ([9, 'full'])) {
      const { save } = await saver.save(request({ only, full: null }));
      assert.deepEqual(save, NOT_SAVED, String(only));
    }
    assert.deepEqual(downloads, []);
    assert.deepEqual(calls, [], 'nothing to save: no folder lookup');
  });

  it('never replaces a file: a second save of the same item gets a free name', async () => {
    const pictures = makeDir('Pictures');
    const { saver } = makeSaver({ folder: pictures, subPath: [] });
    await saver.save(request({ only: 'full' }));
    await saver.save(request({ only: 'full' }));
    assert.deepEqual(listFiles(pictures), [`${BASE} (2).png (100)`, `${BASE}.png (100)`]);
  });
});
