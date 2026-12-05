// @ts-check
/**
 * Tests for src/lib/result-url.js: the URL hash of the capture page (docs/contracts.md section 8).
 * The service worker writes it and the capture page reads it, so both sides are checked here.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { parseResultHash, resultHash } from '../../src/lib/result-url.js';
import { RESULT_FLAGS, RESULT_VIEWS } from '../../src/shared/constants.js';
import { isSessionId } from '../../src/shared/protocol.js';

const SESSION = '3f2b8c1e-9d4a-4b6f-8a21-5c7e9d0b1a34';

describe('resultHash', () => {
  it('is the session ID alone for a page with no flags (the hash of version 1)', () => {
    assert.equal(resultHash(SESSION), SESSION);
    assert.equal(resultHash(SESSION, {}), SESSION);
    assert.equal(resultHash(SESSION, { window: false, save: false }), SESSION);
  });

  it('adds the flags after the session ID, window first', () => {
    assert.equal(resultHash(SESSION, { window: true }), `${SESSION}&window`);
    assert.equal(resultHash(SESSION, { save: true }), `${SESSION}&save`);
    assert.equal(resultHash(SESSION, { save: true, window: true }), `${SESSION}&window&save`);
  });

  it('refuses anything that is not a session ID, so a hash can never carry other text', () => {
    for (const bad of ['', 'abc', SESSION.toUpperCase(), `${SESSION}&save`, `#${SESSION}`, ' ']) {
      assert.throws(() => resultHash(bad), RangeError, bad);
    }
    assert.throws(() => resultHash(/** @type {any} */ (undefined)), RangeError);
    assert.throws(() => resultHash(/** @type {any} */ (5)), RangeError);
  });

  it('uses the flag names of the constants', () => {
    assert.deepEqual({ ...RESULT_FLAGS }, { WINDOW: 'window', SAVE: 'save' });
    assert.ok(Object.isFrozen(RESULT_FLAGS));
    assert.deepEqual([...RESULT_VIEWS], ['page', 'window']);
    assert.ok(Object.isFrozen(RESULT_VIEWS));
  });
});

describe('parseResultHash', () => {
  it('reads what resultHash writes, with and without the "#"', () => {
    for (const window of [false, true]) {
      for (const save of [false, true]) {
        const hash = resultHash(SESSION, { window, save });
        assert.deepEqual(parseResultHash(hash), { sessionId: SESSION, window, save });
        assert.deepEqual(parseResultHash(`#${hash}`), { sessionId: SESSION, window, save });
      }
    }
  });

  it('reads a hash of version 1: the session ID alone', () => {
    assert.deepEqual(parseResultHash(`#${SESSION}`), { sessionId: SESSION, window: false, save: false });
  });

  it('takes the flags in any order and ignores what it does not know', () => {
    assert.deepEqual(parseResultHash(`#${SESSION}&save&window`), {
      sessionId: SESSION,
      window: true,
      save: true,
    });
    assert.deepEqual(parseResultHash(`#${SESSION}&later&save&`), {
      sessionId: SESSION,
      window: false,
      save: true,
    });
    assert.deepEqual(parseResultHash(`#${SESSION}&Window&SAVE`), {
      sessionId: SESSION,
      window: false,
      save: false,
    });
  });

  it('gives no session for a hash that does not start with a session ID, and never throws', () => {
    const none = { sessionId: '', window: false, save: false };
    for (const bad of [
      '',
      '#',
      '#save',
      `#window&${SESSION}`,
      `#${SESSION.toUpperCase()}`,
      `#${SESSION}x&save`,
      `# ${SESSION}`,
      undefined,
      null,
      5,
      {},
    ]) {
      assert.deepEqual(parseResultHash(bad), none, String(bad));
    }
  });

  it('gives a session ID that the protocol accepts', () => {
    assert.ok(isSessionId(parseResultHash(`#${SESSION}&window`).sessionId));
  });
});
