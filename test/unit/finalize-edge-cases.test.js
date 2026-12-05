// @ts-check
/**
 * Tests added by mutation testing for finalize (src/offscreen/finalize.js): each one pins
 * behaviour that a mutation run showed to be unchecked by the older tests. The finalizer runs
 * with a real session store and a real last capture, and with fake render ops.
 * Split out of offscreen-edge-cases.test.js. None uses a real timer.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createFinalizer } from '../../src/offscreen/finalize.js';
import { createLastCapture } from '../../src/offscreen/last-capture.js';
import { createSessionStore } from '../../src/offscreen/session-store.js';
import { SIGNATURE_MAX_COLS } from '../../src/shared/constants.js';
import { ERR, SpoolError } from '../../src/shared/protocol.js';

// ---------------------------------------------------------------------------------------------
// Fakes for the session store (the same model as offscreen-store.test.js: a "data URL" holds JSON)
// ---------------------------------------------------------------------------------------------

const SESSION = '11111111-1111-4111-8111-111111111111';
const TAB = 7;
const PNG_PREFIX = 'data:image/png;base64,';
const VIEWPORT = Object.freeze({ width: 1000, height: 800 });
const RECT = Object.freeze({ x: 0, y: 100, width: 1000, height: 600 });
const BLOB_BYTES = 1000;

/** @param {number} row @param {number} col */
function noise(row, col) {
  let h = (Math.imul(row, 374761393) + Math.imul(col, 668265263)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return (h ^ (h >>> 16)) & 255;
}

/**
 * @param {{ blobSize?: number, decodeError?: unknown, holdCrop?: boolean }} [options]
 */
function createFake({ blobSize = BLOB_BYTES, decodeError, holdCrop = false } = {}) {
  const stats = {
    decoded: 0,
    closed: 0,
    /** @type {(() => void) | null} */
    releaseCrop: null,
    /** @type {Promise<void> | null} */
    decodeGate: null,
  };
  const ops = {
    /** @param {string} dataUrl */
    async decode(dataUrl) {
      if (decodeError !== undefined) throw decodeError;
      if (stats.decodeGate !== null) await stats.decodeGate;
      const spec = JSON.parse(Buffer.from(dataUrl.slice(PNG_PREFIX.length), 'base64').toString());
      stats.decoded += 1;
      return {
        widthPx: spec.w,
        heightPx: spec.h,
        /** @param {{ sx: number, sy: number, sw: number, sh: number }} box */
        async crop(box) {
          if (holdCrop) {
            await new Promise((resolve) => {
              stats.releaseCrop = () => resolve(undefined);
            });
          }
          const cols = Math.min(SIGNATURE_MAX_COLS, box.sw);
          const signature = new Uint8Array(box.sh * cols);
          for (let r = 0; r < box.sh; r++) {
            for (let c = 0; c < cols; c++) signature[r * cols + c] = noise(spec.origin + box.sy + r, c);
          }
          return {
            blob: new Blob([new Uint8Array(blobSize)]),
            signature,
            cols,
            width: box.sw,
            height: box.sh,
          };
        },
        close() {
          stats.closed += 1;
        },
      };
    },
  };
  return { ops, stats };
}

/**
 * @param {{ contentY: number, direction?: 'initial' | 'down' | 'up', scale?: number,
 *   rect?: { x: number, y: number, width: number, height: number },
 *   viewport?: { width: number, height: number }, bitmapWidth?: number }} o
 */
function frame({
  contentY,
  direction = 'down',
  scale = 1,
  rect = RECT,
  viewport = VIEWPORT,
  bitmapWidth,
}) {
  const w = bitmapWidth ?? Math.round(viewport.width * scale);
  const h = Math.round(viewport.height * scale);
  const origin = Math.round(contentY * scale) - Math.round(rect.y * scale);
  const dataUrl = PNG_PREFIX + Buffer.from(JSON.stringify({ w, h, origin })).toString('base64');
  return {
    dataUrl,
    meta: { direction, viewport: { ...viewport }, rect: { ...rect }, contentY },
  };
}

/** @param {ReturnType<typeof createSessionStore>} store @param {ReturnType<typeof frame>} f @param {string} [id] */
function add(store, f, id = SESSION) {
  return store.addFrame(id, TAB, f.dataUrl, f.meta);
}

/** @param {Promise<unknown>} promise @param {string} code @param {string} [message] */
async function rejectsWith(promise, code, message) {
  await assert.rejects(promise, (e) => {
    assert.ok(e instanceof SpoolError, `expected a SpoolError, got ${String(e)}`);
    assert.equal(e.code, code);
    if (message !== undefined) assert.equal(e.message, message);
    return true;
  });
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

// ---------------------------------------------------------------------------------------------
// Finalize
// ---------------------------------------------------------------------------------------------

/**
 * A finalizer with a real store and last capture and fake render ops.
 * @param {{ failFull?: boolean, saver?: any, store?: any, widthPx?: number, rowHeight?: number }} [o]
 */
function finalizerSetup(o = {}) {
  const store = o.store ?? createSessionStore({
    imageOps: /** @type {any} */ (createFake().ops),
    setTimer: () => 0,
    clearTimer: () => {},
  });
  const last = createLastCapture({ setTimer: () => 0, clearTimer: () => {} });
  /** @type {unknown[][]} */
  const logged = [];
  /** @type {any[]} */
  const rendered = [];
  const renderOps = {
    /** @param {any} _input */
    open(_input) {
      return {
        /** @param {any} plan */
        async renderTile(plan) {
          rendered.push(plan);
          return new Blob([new Uint8Array(100 + plan.index)], { type: 'image/png' });
        },
        async buildFullPng() {
          if (o.failFull) throw new Error('full failed');
          return new Blob([new Uint8Array(1000)], { type: 'image/png' });
        },
        dispose() {},
      };
    },
  };
  const saver =
    o.saver ??
    /** @type {any} */ ({
      async save() {
        return {
          save: { location: 'downloads', label: 'Downloads/Spool', files: 2, needsPermission: false },
          warnings: [],
        };
      },
    });
  const finalizer = createFinalizer({
    store,
    last,
    renderOps,
    saver,
    log: (message, error) => logged.push([message, error]),
  });
  const request = { sessionId: SESSION, tabId: TAB, saveTiles: true, saveFull: true, folderName: 'Spool' };
  return { store, last, finalizer, request, logged, rendered };
}

/** @param {ReturnType<typeof createSessionStore>} store @param {number} frames */
async function captureFrames(store, frames) {
  store.open(SESSION, TAB, 'My page', 'high');
  for (let i = 0; i < frames; i++) {
    const f = frame({ contentY: i * 520, direction: i === 0 ? 'initial' : 'down' });
    await add(store, f);
  }
}

describe('finalize', () => {
  it('says "This capture has ended" for a session that is not there (the user message)', async () => {
    const env = finalizerSetup();
    await rejectsWith(env.finalizer.finalize(env.request), ERR.SESSION_NOT_FOUND, 'This capture has ended. Start a new capture.');
  });

  it('keeps the session of an error that is not "nothing was captured"', async () => {
    const real = createSessionStore({
      imageOps: /** @type {any} */ (createFake().ops),
      setTimer: () => 0,
      clearTimer: () => {},
    });
    await captureFrames(real, 1);
    let released = 0;
    const store = /** @type {any} */ ({
      ...real,
      takeForAssembly() {
        throw new SpoolError(ERR.INTERNAL, 'x');
      },
      release(/** @type {string} */ id) {
        released += 1;
        return real.release(id);
      },
    });
    const env = finalizerSetup({ store });
    await rejectsWith(env.finalizer.finalize(env.request), ERR.INTERNAL);
    assert.equal(released, 0, 'only "nothing was captured" frees the session');
  });

  it('frees a session with no slice when Done finds nothing to build', async () => {
    const store = createSessionStore({
      imageOps: /** @type {any} */ (createFake().ops),
      setTimer: () => 0,
      clearTimer: () => {},
    });
    store.open(SESSION, TAB, 'Empty', 'high');
    const env = finalizerSetup({ store });
    await rejectsWith(env.finalizer.finalize(env.request), ERR.CAPTURE_FAILED);
    assert.equal(store.ping().sessions, 0, 'the empty session was released');
  });

  it('logs the failure of the full image and still gives the tiles', async () => {
    const env = finalizerSetup({ failFull: true });
    // Two tall frames, so there is more than one tile and the full image is not one of them.
    await captureFrames(env.store, 8);
    const summary = await env.finalizer.finalize(env.request);
    assert.ok(summary.tileCount > 1);
    assert.equal(summary.fullBytes, 0, 'no full image: no bytes');
    assert.ok(summary.warnings.includes('The full image could not be built. You can still use the AI screenshots.'));
    assert.equal(env.logged.length, 1);
    assert.equal(env.logged[0]?.[0], 'Spool offscreen: the full image failed');
    assert.equal(/** @type {Error} */ (env.logged[0]?.[1]).message, 'full failed');
  });

  it('shows the capture as "Not saved" while the save step still runs', async () => {
    /** @type {() => void} */
    let finishSave = () => {};
    const saver = /** @type {any} */ ({
      save() {
        return new Promise((resolve) => {
          finishSave = () =>
            resolve({
              save: { location: 'downloads', label: 'Downloads/Spool', files: 2, needsPermission: false },
              warnings: [],
            });
        });
      },
    });
    const env = finalizerSetup({ saver });
    await captureFrames(env.store, 2);
    const pending = env.finalizer.finalize(env.request);
    for (let i = 0; i < 50 && !env.last.has(); i++) await tick();
    assert.ok(env.last.has(), 'the outputs are kept before the save step ends');
    assert.deepEqual(env.last.latest()?.summary.save, {
      location: 'none',
      label: 'Not saved',
      files: 0,
      needsPermission: false,
    });
    finishSave();
    const summary = await pending;
    assert.equal(summary.save.location, 'downloads');
    assert.equal(env.last.latest()?.summary.save.location, 'downloads');
  });

  it('a save step that throws gives the exact "Not saved" answer with the error text', async () => {
    const saver = /** @type {any} */ ({
      async save() {
        throw new Error('saver bug');
      },
    });
    const env = finalizerSetup({ saver });
    await captureFrames(env.store, 2);
    const summary = await env.finalizer.finalize(env.request);
    assert.deepEqual(summary.save, {
      location: 'none',
      label: 'Not saved',
      files: 0,
      needsPermission: false,
      error: 'Could not save the files.',
    });
    assert.equal(env.logged.at(-1)?.[0], 'Spool offscreen: the save step failed');
  });

  it('a capture 1 px tall and wider than the tile limit is a scaled tile, not the full image', async () => {
    // Width 3000, 1 row: the tile is 2576 x 1. Its width differs from the source, its height does
    // not, and it is still not the source 1:1, so it must be rendered and not shared with the full
    // image.
    const real = createSessionStore({
      imageOps: /** @type {any} */ ({
        async decode() {
          return {
            widthPx: 3000,
            heightPx: 800,
            async crop(/** @type {any} */ box) {
              const cols = Math.min(SIGNATURE_MAX_COLS, box.sw);
              return {
                blob: new Blob([new Uint8Array(10)]),
                signature: new Uint8Array(box.sh * cols),
                cols,
                width: box.sw,
                height: box.sh,
              };
            },
            close() {},
          };
        },
      }),
      setTimer: () => 0,
      clearTimer: () => {},
    });
    real.open(SESSION, TAB, 'Wide', 'high');
    await real.addFrame(SESSION, TAB, PNG_PREFIX + 'AA==', {
      direction: 'initial',
      viewport: { width: 3000, height: 800 },
      rect: { x: 0, y: 10, width: 3000, height: 1 },
      contentY: 0,
    });
    const env = finalizerSetup({ store: real });
    const summary = await env.finalizer.finalize(env.request);
    assert.equal(summary.tileCount, 1);
    assert.equal(env.rendered.length, 2, 'the tile and the thumbnail were rendered');
    assert.equal(env.rendered[0].outWidth, 2576);
    assert.equal(env.rendered[0].outHeight, 1);
  });
});
