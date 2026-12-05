// @ts-check
/**
 * Tests for the numbers and names that src/page/agent.js has built in, because a page script
 * cannot import src/shared/constants.js.
 *
 * Version 2: Finish copies AI screenshot 1, which is small, so the agent no longer has a copy of
 * the clipboard limit (MAX_CLIPBOARD_BITMAP_BYTES), nor the full-image message or the "too large"
 * state; and a sticky element is never made static.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const AGENT = readFileSync(new URL('../../src/page/agent.js', import.meta.url), 'utf8');

describe('what agent.js has built in', () => {
  it('has no clipboard limit of its own any more', () => {
    assert.doesNotMatch(AGENT, /DEFAULT_MAX_CLIPBOARD/);
    assert.doesNotMatch(AGENT, /maxClipboardBitmapBytes/);
  });

  it('asks for AI screenshot 1, never for the full image, and has no "too large" state', () => {
    assert.doesNotMatch(AGENT, /PAGE_GET_CLIPBOARD/);
    assert.doesNotMatch(AGENT, /toolarge/);
    assert.match(AGENT, /'PAGE_GET_TILE'/);
  });

  it('never makes a sticky element static', () => {
    assert.doesNotMatch(AGENT, /'position', 'static'/);
  });
});
