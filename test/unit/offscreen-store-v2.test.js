// @ts-check
/**
 * The session store, version 2 (docs/contracts.md section 4, "Offscreen store"):
 *  - `dropFrame`: the agent takes the slice that it just stored out again;
 *  - the binding of a session to the document of the page (`documentId`).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createOffscreenHandler } from '../../src/offscreen/handlers.js';
import { createLastCapture } from '../../src/offscreen/last-capture.js';
import { createSessionStore } from '../../src/offscreen/session-store.js';
import { createShelfTokens } from '../../src/offscreen/shelf-tokens.js';
import { SIGNATURE_MAX_COLS } from '../../src/shared/constants.js';
import { ERR, MSG, SpoolError } from '../../src/shared/protocol.js';

const SESSION = '11111111-1111-4111-8111-111111111111';
const TAB = 7;
const DOC = '0123456789ABCDEF0123456789ABCDEF';
const OTHER_DOC = 'FEDCBA9876543210FEDCBA9876543210';
const PNG_PREFIX = 'data:image/png;base64,';
const VIEWPORT = { width: 1000, height: 800 };
const RECT = { x: 0, y: 100, width: 1000, height: 600 };
const STEP = 520;
const BLOB_BYTES = 1000;

/** Noise that makes every row different, so seams match only at the right place. */
function noise(/** @type {number} */ row, /** @type {number} */ col) {
  let h = (Math.imul(row, 374761393) + Math.imul(col, 668265263)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return (h ^ (h >>> 16)) & 255;
}

/** Fake image code: a "data URL" holds the page row at bitmap row 0. */
const imageOps = {
  /** @param {string} dataUrl */
  async decode(dataUrl) {
    const spec = JSON.parse(Buffer.from(dataUrl.slice(PNG_PREFIX.length), 'base64').toString());
    return {
      widthPx: spec.w,
      heightPx: spec.h,
      /** @param {{ sx: number, sy: number, sw: number, sh: number }} box */
      async crop(box) {
        const cols = Math.min(SIGNATURE_MAX_COLS, box.sw);
        const signature = new Uint8Array(box.sh * cols);
        for (let r = 0; r < box.sh; r++) {
          for (let c = 0; c < cols; c++) signature[r * cols + c] = noise(spec.origin + box.sy + r, c);
        }
        return { blob: new Blob([new Uint8Array(BLOB_BYTES)]), signature, cols, width: box.sw, height: box.sh };
      },
      close() {},
    };
  },
};

/** @param {number} contentY @param {'initial' | 'down' | 'up'} [direction] */
function frame(contentY, direction = 'down') {
  const origin = contentY - RECT.y;
  const dataUrl = PNG_PREFIX + Buffer.from(JSON.stringify({ w: 1000, h: 800, origin })).toString('base64');
  return { dataUrl, meta: { direction, viewport: { ...VIEWPORT }, rect: { ...RECT }, contentY } };
}

function makeStore() {
  return createSessionStore({
    imageOps: /** @type {any} */ (imageOps),
    setTimer: () => 0,
    clearTimer: () => {},
  });
}

/** @param {unknown} e @param {string} code */
function isSpoolError(e, code) {
  assert.ok(e instanceof SpoolError, `expected SpoolError, got ${String(e)}`);
  assert.equal(e.code, code);
  return true;
}

/**
 * @param {ReturnType<typeof makeStore>} store
 * @param {number} y
 * @param {string} [documentId]
 */
function add(store, y, documentId = DOC) {
  const f = frame(y, y === 0 ? 'initial' : 'down');
  return store.addFrame(SESSION, TAB, f.dataUrl, f.meta, documentId);
}

describe('dropFrame', () => {
  it('drop-frame removes only the last slice of an open session of the tab', async () => {
    const store = makeStore();
    store.open(SESSION, TAB, 'Page', 'high', '', 'full', DOC);
    const first = await add(store, 0);
    const second = await add(store, STEP);
    assert.deepEqual([first.index, second.index], [0, 1]);
    assert.equal(second.storedBytes, 2 * BLOB_BYTES);

    // Not the last slice: nothing changes.
    assert.deepEqual(await store.dropFrame(SESSION, TAB, 0, DOC), { dropped: false });
    // Another tab, another document: nothing changes, and no error.
    assert.deepEqual(await store.dropFrame(SESSION, TAB + 1, 1, DOC), { dropped: false });
    assert.deepEqual(await store.dropFrame(SESSION, TAB, 1, OTHER_DOC), { dropped: false });
    // An unknown session.
    assert.deepEqual(await store.dropFrame('22222222-2222-4222-8222-222222222222', TAB, 1, DOC), { dropped: false });

    // The last one goes, once.
    assert.deepEqual(await store.dropFrame(SESSION, TAB, 1, DOC), { dropped: true });
    assert.deepEqual(await store.dropFrame(SESSION, TAB, 1, DOC), { dropped: false });
    // The one before it does not become droppable.
    assert.deepEqual(await store.dropFrame(SESSION, TAB, 0, DOC), { dropped: false });

    // The bytes are free, and the next frame takes the place again (with a new index).
    const again = await add(store, STEP);
    assert.equal(again.storedBytes, 2 * BLOB_BYTES);
    assert.equal(again.sliceCount, 2);
    assert.equal(again.index, 2, 'an index is never used twice');
    await store.finish(SESSION, TAB, DOC);
    const { manifest } = store.takeForAssembly(SESSION, TAB, DOC);
    assert.deepEqual(manifest.slices.map((s) => s.index), [0, 2]);
  });

  it('does nothing for a finished session', async () => {
    const store = makeStore();
    store.open(SESSION, TAB, 'Page', 'high', '', 'full', DOC);
    const { index } = await add(store, 0);
    await store.finish(SESSION, TAB, DOC);
    assert.deepEqual(await store.dropFrame(SESSION, TAB, index, DOC), { dropped: false });
    assert.equal(store.takeForAssembly(SESSION, TAB).manifest.slices.length, 1);
  });

  it('does nothing after a duplicate (the duplicate stored no slice)', async () => {
    const store = makeStore();
    store.open(SESSION, TAB, 'Page', 'high', '', 'full', DOC);
    const { index } = await add(store, 0);
    const dup = await add(store, 0);
    assert.equal(dup.index, -1);
    assert.deepEqual(await store.dropFrame(SESSION, TAB, index, DOC), { dropped: false });
  });

  it('a dropped first slice makes the next frame the first again', async () => {
    const store = makeStore();
    store.open(SESSION, TAB, 'Page', 'high', '', 'full', DOC);
    const { index } = await add(store, 0);
    assert.deepEqual(await store.dropFrame(SESSION, TAB, index, DOC), { dropped: true });
    const next = await add(store, 5000); // Far away: fine, there is nothing to join.
    assert.equal(next.seam.status, 'first');
    assert.equal(next.sliceCount, 1);
    assert.equal(next.widthPx, 1000);
  });

  it('runs after a frame in progress: a slice stored after it is the last one', async () => {
    const store = makeStore();
    store.open(SESSION, TAB, 'Page', 'high', '', 'full', DOC);
    const { index } = await add(store, 0);
    const pending = add(store, STEP); // Not awaited: it is in the queue.
    const drop = store.dropFrame(SESSION, TAB, index, DOC);
    await pending;
    assert.deepEqual(await drop, { dropped: false });
  });

  it('works without a document for callers of version 1', async () => {
    const store = makeStore();
    store.open(SESSION, TAB, 'Page', 'high');
    const f = frame(0, 'initial');
    const { index } = await store.addFrame(SESSION, TAB, f.dataUrl, f.meta);
    assert.deepEqual(await store.dropFrame(SESSION, TAB, index), { dropped: true });
  });

  it('offscreen/drop-frame replies { dropped } from the store', async () => {
    const store = makeStore();
    const handle = createOffscreenHandler({
      store,
      last: createLastCapture({ setTimer: () => 0, clearTimer: () => {} }),
      tokens: createShelfTokens(),
      finalizer: /** @type {any} */ ({}),
    });
    store.open(SESSION, TAB, 'Page', 'high', '', 'full', DOC);
    const { index } = await add(store, 0);
    assert.deepEqual(
      await handle(MSG.OFF_DROP_FRAME, { sessionId: SESSION, tabId: TAB, index: index + 1, documentId: DOC }),
      { dropped: false },
    );
    assert.deepEqual(
      await handle(MSG.OFF_DROP_FRAME, { sessionId: SESSION, tabId: TAB, index, documentId: OTHER_DOC }),
      { dropped: false },
    );
    assert.deepEqual(await handle(MSG.OFF_DROP_FRAME, { sessionId: SESSION, tabId: TAB, index, documentId: DOC }), {
      dropped: true,
    });
  });
});

describe('a session belongs to the document that opened it', () => {
  it('another document of the tab gets the error of another tab for every call', async () => {
    const store = makeStore();
    store.open(SESSION, TAB, 'Page', 'high', '', 'full', DOC);
    await add(store, 0);
    const f = frame(STEP);
    await assert.rejects(store.addFrame(SESSION, TAB, f.dataUrl, f.meta, OTHER_DOC), (e) =>
      isSpoolError(e, ERR.SESSION_NOT_FOUND),
    );
    await assert.rejects(store.finish(SESSION, TAB, OTHER_DOC), (e) => isSpoolError(e, ERR.SESSION_NOT_FOUND));
    assert.throws(() => store.open(SESSION, TAB, 'Page', 'high', '', 'full', OTHER_DOC), (e) =>
      isSpoolError(e, ERR.SESSION_NOT_FOUND),
    );
    assert.equal(store.stateOf(SESSION, TAB, OTHER_DOC), null);
    assert.equal(store.stateOf(SESSION, TAB, DOC), 'open');
    assert.deepEqual(store.drop(SESSION, TAB, OTHER_DOC), { remaining: 1 }, 'cancel of another document');
    await store.finish(SESSION, TAB, DOC);
    assert.throws(() => store.takeForAssembly(SESSION, TAB, OTHER_DOC), (e) => isSpoolError(e, ERR.SESSION_NOT_FOUND));
    assert.equal(store.takeForAssembly(SESSION, TAB, DOC).manifest.slices.length, 1);
    assert.equal(store.documentOf(SESSION), DOC);
  });

  it('callers that pass no document are not checked (finalize, version 1 tests)', async () => {
    const store = makeStore();
    store.open(SESSION, TAB, 'Page', 'high', '', 'full', DOC);
    await add(store, 0);
    await store.finish(SESSION, TAB);
    assert.equal(store.stateOf(SESSION, TAB), 'finished');
    assert.equal(store.takeForAssembly(SESSION, TAB).manifest.slices.length, 1);
    assert.equal(store.documentOf('22222222-2222-4222-8222-222222222222'), undefined);
  });
});
