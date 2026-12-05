// @ts-check
import { expect, test, waitForResult } from './fixtures.js';
import {
  beginCapture,
  clickSelect,
  diffSnapshots,
  frameCount,
  scrollState,
  snapshotPage,
  stepUntil,
  dismissToast,
} from './driver.js';
import {
  CHAT_HEADER_CSS,
  PANEL,
  chatForeignProblems,
  panelBox,
  panelClickPoint,
  scrollPanel,
} from './scenarios.js';
import { checkCapture, expectNoProblems } from './verify.js';
import { pollUntil } from './util.js';

/** @typedef {import('@playwright/test').Worker} Worker */

/**
 * Sets the setting autoStart (on by default) for this browser.
 * @param {Worker} serviceWorker
 * @param {boolean} autoStart
 */
async function setAutoStart(serviceWorker, autoStart) {
  await serviceWorker.evaluate((on) => chrome.storage.sync.set({ settings: { autoStart: on } }), autoStart);
}

test('capture-up: start at the bottom, step up to the top, bands are continuous', async ({
  page,
  context,
  server,
  scale,
  serviceWorker,
}) => {
  await setAutoStart(serviceWorker, false); // the test steps by hand
  await page.goto(server.url('/chat-inner.html'));
  const bands = await page.evaluate(() => Number(document.documentElement.dataset['bands']));
  const box = await panelBox(page);
  await scrollPanel(page, 'bottom');
  const before = await snapshotPage(page, PANEL);

  const point = panelClickPoint(box);
  await beginCapture(page, () => clickSelect(page, point.x, point.y));

  const steps = await stepUntil(page, {
    key: 'ArrowUp',
    atEnd: async () => (await scrollState(page, PANEL)).top <= 0.5,
  });
  expect(steps, 'the panel needs several steps').toBeGreaterThan(3);
  await page.keyboard.press('Enter'); // Done

  const result = await waitForResult(context);
  const checks = await checkCapture(result, {
    scale,
    firstIndex: 0,
    lastIndex: bands - 1,
    widthCss: box.width,
    extraCss: CHAT_HEADER_CSS, // Header space at the top: the header itself or a blank gap.
  });
  test.info().annotations.push({ type: 'capture', description: `${steps} steps; ${checks.summary}` });
  await expectNoProblems(checks, scale, chatForeignProblems(checks.bands));

  // The panel is back at the bottom, where it was.
  await dismissToast(page); // Done shows the toast in place of the overlay
  expect(diffSnapshots(before, await snapshotPage(page, PANEL)), 'page state after the capture').toEqual([]);
});

test('capture-up: Auto from the bottom (it starts by itself) goes up to the top, bands are continuous', async ({
  page,
  context,
  server,
  scale,
  serviceWorker,
}) => {
  await setAutoStart(serviceWorker, true);
  await page.goto(server.url('/chat-inner.html'));
  const bands = await page.evaluate(() => Number(document.documentElement.dataset['bands']));
  const box = await panelBox(page);
  await scrollPanel(page, 'bottom');
  const before = await snapshotPage(page, PANEL);

  const point = panelClickPoint(box);
  await beginCapture(page, () => clickSelect(page, point.x, point.y));
  // Auto: the way down ends at once (the panel is at its end), then it goes up to the top and
  // stops there by itself. A step stores a frame at least every ~1.2 s.
  await pollUntil(async () => (await scrollState(page, PANEL)).top <= 0.5, {
    timeoutMs: 120_000,
    intervalMs: 100,
    message: 'Auto did not go up to the top',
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
    { timeoutMs: 60_000, intervalMs: 200, message: 'Auto did not stop at the top' },
  );
  await page.keyboard.press('Enter'); // Finish

  const result = await waitForResult(context);
  const checks = await checkCapture(result, {
    scale,
    firstIndex: 0,
    lastIndex: bands - 1,
    widthCss: box.width,
    extraCss: CHAT_HEADER_CSS,
  });
  test.info().annotations.push({ type: 'capture', description: `${frames} frames; ${checks.summary}` });
  await expectNoProblems(checks, scale, chatForeignProblems(checks.bands));

  await dismissToast(page);
  expect(diffSnapshots(before, await snapshotPage(page, PANEL)), 'page state after the capture').toEqual([]);
});
