// @ts-check
import { expect, test, waitForResult } from './fixtures.js';
import {
  beginCapture,
  diffSnapshots,
  dragSelect,
  frameCount,
  scrollState,
  snapshotPage,
  dismissToast,
} from './driver.js';
import { BAND_CSS } from './bands.js';
import { DOC_BOX, planDocumentBox } from './scenarios.js';
import { checkCapture, expectNoProblems } from './verify.js';
import { pollUntil } from './util.js';

test(
  'capture-document: Auto starts by itself, goes down and then up, and gives continuous bands and valid tiles',
  { tag: '@core' },
  async ({ page, context, server, scale }) => {
    await page.goto(server.url('/long-document.html'));
    // Start below the top, so that "the scroll position is restored" is a real check, and so that
    // Auto has a way up after its way down.
    const plan = await planDocumentBox(page, 400);
    const before = await snapshotPage(page, null);

    // The default settings: Auto starts as soon as the first frame is stored.
    await beginCapture(page, () => dragSelect(page, plan.box));
    await pollUntil(async () => (await scrollState(page, null)).top >= plan.max - 1, {
      timeoutMs: 120_000,
      intervalMs: 100,
      message: `auto mode did not scroll the page to its end (${plan.max})`,
    });
    // Then back to the start and up to the top, where it stops by itself.
    await pollUntil(async () => (await scrollState(page, null)).top <= 0.5, {
      timeoutMs: 120_000,
      intervalMs: 100,
      message: 'auto mode did not go up to the top after its way down',
    });
    let frames = await frameCount(context);
    let since = Date.now();
    await pollUntil(
      async () => {
        const now = await frameCount(context);
        if (now !== frames) {
          frames = now;
          since = Date.now();
        }
        return Date.now() - since >= 3000;
      },
      { timeoutMs: 60_000, intervalMs: 200, message: 'auto mode did not stop at the top' },
    );
    await page.keyboard.press('Enter'); // Finish

    const result = await waitForResult(context);
    const checks = await checkCapture(result, {
      scale,
      // The whole page from the top: the band at the top edge of the box when the page is at 0.
      firstIndex: DOC_BOX.y / BAND_CSS,
      lastIndex: plan.lastIndex,
      widthCss: plan.box.width,
    });
    test.info().annotations.push({ type: 'capture', description: checks.summary });
    await expectNoProblems(checks, scale);

    // The page is as it was before: scroll position, inline styles, no overlay.
    await dismissToast(page); // Done shows the toast in place of the overlay
    const after = await snapshotPage(page, null);
    expect(diffSnapshots(before, after), 'page state after the capture').toEqual([]);
    expect((await scrollState(page, null)).top).toBeCloseTo(plan.startScroll, 0);
  },
);
