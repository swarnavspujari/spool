// @ts-check
/**
 * Tests for the page agent and the setting `copyOnDone` (src/page/agent.js): with the setting
 * off, Done skips the clipboard write and the toast is told "skipped".
 * Split out of shelf-isolation-and-copy-on-done.test.js.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { MSG } from '../../src/shared/protocol.js';
import { agentPage } from '../helpers/agent-page.js';
import { flush } from '../helpers/fake-card-dom.js';

const SESSION_A = '11111111-1111-4111-8111-111111111111';

describe('the agent and copyOnDone', () => {
  it('on (the default): Done writes the clipboard in the gesture, and the toast starts as "pending"', async () => {
    const a = agentPage({});
    await a.begin();
    a.done();
    assert.equal(a.writes.length, 1, 'clipboard.write ran in the task of Done');
    await flush();
    await flush();
    // Version 2: AI screenshot 1 (tile 0) goes on the clipboard, not the full image.
    assert.ok(a.types().includes(MSG.PAGE_GET_TILE));
    assert.ok(!a.types().includes(MSG.PAGE_GET_CLIPBOARD));
    assert.equal(a.toasts.length, 1);
    assert.equal(a.toasts[0].copy, 'pending');
    assert.deepEqual(a.copies, ['copied']);
  });

  it('an older config with no copyOnDone key counts as on', async () => {
    const b = agentPage({ copyOnDone: /** @type {any} */ (undefined) });
    await b.begin();
    b.done();
    assert.equal(b.writes.length, 1);
  });

  it('off: Done writes nothing, asks for no image, and the toast is "skipped"', async () => {
    const a = agentPage({ copyOnDone: false });
    await a.begin();
    a.done();
    assert.equal(a.writes.length, 0, 'no clipboard.write');
    await flush();
    await flush();
    await flush();
    // The capture still finishes (the files are saved by the worker).
    assert.equal(a.types().filter((t) => t === MSG.PAGE_FINISH).length, 1);
    // No image leaves the offscreen document: no get-tile, no get-clipboard, no fallback.
    assert.ok(!a.types().includes(MSG.PAGE_GET_TILE));
    assert.ok(!a.types().includes(MSG.PAGE_GET_CLIPBOARD));
    assert.ok(!a.types().includes(MSG.PAGE_CLIPBOARD_FALLBACK));
    assert.equal(a.toasts.length, 1);
    assert.equal(a.toasts[0].copy, 'skipped');
    assert.deepEqual(a.copies, [], 'the toast is not told about a copy');
    assert.equal(a.toasts[0].summary.sessionId, SESSION_A);
  });

  it('off: the toast gets the config and the summary like before', async () => {
    const a = agentPage({ copyOnDone: false });
    await a.begin();
    a.done();
    await flush();
    await flush();
    assert.equal(a.toasts[0].config.sessionId, SESSION_A);
    assert.equal(a.toasts[0].summary.tileCount, 3);
  });
});
