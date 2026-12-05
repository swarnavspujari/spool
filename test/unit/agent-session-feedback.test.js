// @ts-check
/**
 * Tests for the feedback that the page agent gives during a capture (src/page/agent.js):
 *  - a stray scroll of the user does not make every later step fail;
 *  - the status while Done saves says what happens;
 *  - a new capture closes the toast and the shelf of an earlier capture when the agent starts.
 * Split out of capture-session-feedback.test.js.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ERR, MSG, PROTOCOL_VERSION, TARGET } from '../../src/shared/protocol.js';
import { STEP, agentPage, flush } from '../helpers/agent-page.js';
import { loadClassic } from '../helpers/load-classic.js';
import { setupCards } from '../helpers/fake-card-dom.js';

const SESSION = '11111111-1111-4111-8111-111111111111';
const PNG_BASE64 = 'iVBORw0KGgo=';

// ---------------------------------------------------------------------------------------------
// A stray scroll
// ---------------------------------------------------------------------------------------------

/** The contentY of the frames that were sent, minus the offset of the region in the box (20). */
const positions = (/** @type {ReturnType<typeof agentPage>} */ a) =>
  a.frames().map((/** @type {any} */ meta) => meta.contentY - 20);

describe('the page goes back to the last frame before a step', () => {
  it('a stray scroll down: the next step scrolls back first, then takes the normal step', async () => {
    const a = agentPage();
    await a.begin();
    await a.cmd('down');
    assert.deepEqual(positions(a), [0, STEP]);
    a.scrollLog.length = 0;

    a.page.scrollTop = STEP + 100; // one wheel notch that reached the page
    await a.cmd('down');
    // Back to the place of the last frame, then one step from there.
    assert.deepEqual(a.scrollLog, [STEP, 2 * STEP]);
    assert.deepEqual(positions(a), [0, STEP, 2 * STEP], 'no gap and no jump');
    assert.equal(a.status().level, 'info');
  });

  it('a stray scroll up, and a stray scroll far away, are corrected the same way', async () => {
    const a = agentPage();
    await a.begin();
    await a.cmd('down');
    await a.cmd('down');
    assert.deepEqual(positions(a), [0, STEP, 2 * STEP]);

    a.page.scrollTop = 40;
    await a.cmd('down');
    a.page.scrollTop = 1500;
    await a.cmd('down');
    assert.deepEqual(positions(a), [0, STEP, 2 * STEP, 3 * STEP, 4 * STEP]);
  });

  it('every step after a stray scroll works: the "moved too far" chain does not start', async () => {
    const a = agentPage();
    await a.begin();
    await a.cmd('down');
    a.page.scrollTop = 900;
    for (let i = 0; i < 4; i += 1) await a.cmd('down');
    assert.deepEqual(positions(a), [0, STEP, 2 * STEP, 3 * STEP, 4 * STEP, 5 * STEP]);
  });

  it('works for a step up too', async () => {
    const a = agentPage();
    await a.begin();
    await a.cmd('down');
    await a.cmd('down'); // at 2 * STEP
    a.page.scrollTop = 2 * STEP + 77;
    await a.cmd('up');
    assert.deepEqual(positions(a).slice(-2), [2 * STEP, STEP]);
  });

  it('does not touch the page when it is where the last frame was (no extra scroll)', async () => {
    const a = agentPage();
    await a.begin();
    await a.cmd('down');
    a.scrollLog.length = 0;
    await a.cmd('down');
    assert.deepEqual(a.scrollLog, [2 * STEP], 'only the step itself');
  });

  it('a difference below half a pixel is not a scroll', async () => {
    const a = agentPage();
    await a.begin();
    await a.cmd('down');
    a.scrollLog.length = 0;
    a.page.scrollTop = STEP + 0.4;
    await a.cmd('down');
    assert.equal(a.scrollLog.length, 1);
  });

  it('a frame that failed is taken again at ITS place, also after a stray scroll', async () => {
    const a = agentPage();
    await a.begin();
    await a.cmd('down'); // frames at 0 and STEP
    a.queueFrameReplies({
      ok: false,
      error: { code: ERR.TAB_NOT_VISIBLE, message: 'Go back to this tab to continue.' },
    });
    await a.cmd('down'); // scrolls to 2 * STEP, and the capture fails
    assert.deepEqual(positions(a), [0, STEP, 2 * STEP]);

    a.page.scrollTop = 2 * STEP + 120; // the user scrolls, then comes back
    a.scrollLog.length = 0;
    await a.cmd('down');
    // Back to 2 * STEP, the frame that failed is taken there, and the step goes on from there.
    assert.deepEqual(positions(a).slice(3), [2 * STEP, 3 * STEP]);
    assert.deepEqual(a.scrollLog, [2 * STEP, 3 * STEP]);
  });

  it('Auto starts from the last frame too', async () => {
    const a = agentPage({}, {});
    a.page.max = 3 * STEP;
    await a.begin();
    await a.cmd('down');
    a.page.scrollTop = STEP + 150;
    await a.cmd('auto');
    // Auto goes down to the end: 2 * STEP and 3 * STEP, then the end.
    assert.deepEqual(positions(a).slice(0, 4), [0, STEP, 2 * STEP, 3 * STEP]);
    assert.ok(!a.status().message.includes('moved'));
  });
});

// ---------------------------------------------------------------------------------------------
// What the status says while Done saves
// ---------------------------------------------------------------------------------------------

describe('the status while Done saves', () => {
  // Version 2: the text follows the settings copyOnDone and autoSave; the default copies only.
  it('says "Copying…", and after 2 s that it still works', async () => {
    const a = agentPage({}, { holdFinish: true });
    await a.begin();
    a.done();
    await flush();
    assert.equal(a.status().message, 'Copying…');
    a.clock.now += 1900;
    await a.tick();
    assert.equal(a.status().message, 'Copying…');
    a.clock.now += 200;
    await a.tick();
    assert.equal(a.status().message, 'Still working. A long capture takes a few seconds.');
    a.releaseFinish();
    await flush();
    await flush();
    assert.equal(a.toasts.length, 1);
  });

  it('says "Saving and copying…" and "Still saving" when it also saves', async () => {
    const a = agentPage({ autoSave: true }, { holdFinish: true });
    await a.begin();
    a.done();
    await flush();
    assert.equal(a.status().message, 'Saving and copying…');
    a.clock.now += 2100;
    await a.tick();
    assert.equal(a.status().message, 'Still saving. A long capture takes a few seconds.');
    a.releaseFinish();
    await flush();
  });

  it('says "Saving…" when it only saves, and "Finishing…" when it neither copies nor saves', async () => {
    for (const [settings, text] of /** @type {const} */ ([
      [{ copyOnDone: false, autoSave: true }, 'Saving…'],
      [{ copyOnDone: false, autoSave: false }, 'Finishing…'],
    ])) {
      const a = agentPage(settings, { holdFinish: true });
      await a.begin();
      a.done();
      await flush();
      assert.equal(a.status().message, text, JSON.stringify(settings));
      a.releaseFinish();
      await flush();
    }
  });

  it('does not say "Opening the result." any more: no result page opens', async () => {
    const a = agentPage({}, { holdFinish: true });
    await a.begin();
    a.done();
    await flush();
    assert.ok(a.statuses.every((s) => s.message !== 'Opening the result.'));
    a.releaseFinish();
    await flush();
  });
});

// ---------------------------------------------------------------------------------------------
// A new capture closes the cards of an earlier capture
// ---------------------------------------------------------------------------------------------

/** A page with the cards loaded. @param {string[]} [files] */
function cardPage(files = ['src/page/ui-kit.js', 'src/page/toast.js', 'src/page/shelf.js']) {
  return setupCards({ files });
}

/** @param {Record<string, unknown>} [more] */
function captureConfig(more = {}) {
  return {
    protocolVersion: PROTOCOL_VERSION,
    sessionId: SESSION,
    mode: 'capture',
    shelfToken: '',
    msg: MSG,
    err: ERR,
    target: TARGET,
    ...more,
  };
}

/** @param {Record<string, unknown>} [more] */
function summary(more = {}) {
  return {
    sessionId: SESSION,
    title: 'Page',
    createdAt: Date.now(),
    widthPx: 1500,
    heightPx: 1800,
    tileCount: 1,
    tileTier: 'standard',
    fitsOneImage: true,
    fullBytes: 1000,
    thumbnailPngBase64: PNG_BASE64,
    thumbnailWidthPx: 320,
    thumbnailHeightPx: 480,
    save: { location: 'downloads', label: 'Downloads/Spool', files: 1, needsPermission: false },
    warnings: [],
    ...more,
  };
}

describe('ui.dismissCards closes every card, also one of an earlier injection', () => {
  it('the agent closes the old cards when a new capture starts (Esc then cancels the capture)', () => {
    const t = cardPage(['src/page/ui-kit.js', 'src/page/toast.js', 'src/page/shelf.js', 'src/page/agent.js']);
    t.ns.toast.show({ config: captureConfig(), summary: summary(), copy: 'copied' });
    assert.equal(t.hosts().length, 1);
    // Another injection (the next capture): new module instances, and then the agent starts.
    for (const file of ['src/page/ui-kit.js', 'src/page/toast.js', 'src/page/shelf.js', 'src/page/agent.js']) {
      loadClassic(file, t.context);
    }
    t.ns.lib = /** @type {any} */ ({
      createStyleJar: () => ({ set() {}, restoreAll() {} }),
      findScrollTarget: () => null,
    });
    t.ns.overlay = /** @type {any} */ ({
      createOverlay: () => ({ beginSelect() {}, destroy() {}, keepOnTop() {}, setStatus() {}, setBusy() {} }),
    });
    t.ns.config = /** @type {any} */ ({
      ...captureConfig(),
      settings: { overlapCss: 80, settleMs: 0, maxHeightCss: 40000, hideOverlays: true },
    });
    t.ns.agent.start();
    assert.equal(t.hosts().length, 0, 'the old toast is gone');
    assert.equal(t.win.listenerCount('keydown'), 0, 'it no longer takes the Esc key');
  });
});
