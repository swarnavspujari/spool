// @ts-check
/**
 * A chat whose composer, fade and round button are NOT fixed or sticky (fixture chat-overlay.html):
 * they are absolutely positioned siblings of the scrolling panel, drawn over it. Version 1 hid only
 * fixed and sticky elements, so these repeated in every frame and covered the text under them.
 * Version 2 hides what is painted over the area and is outside the panel, whatever its position,
 * keeps a sticky header positioned (its absolute child stays inside it), places each frame by what
 * moved (content that loads above the view gives no duplicate band), and starts Auto by itself, in
 * both directions (a chat that opens at the bottom is captured up to the top).
 */
import { expect, test, waitForResult } from './fixtures.js';
import {
  beginCapture,
  clickSelect,
  diffSnapshots,
  dismissToast,
  frameCount,
  scrollState,
  snapshotPage,
} from './driver.js';
import { CHAT_HEADER_CSS, PANEL, chatForeignProblems, panelBox, panelClickPoint } from './scenarios.js';
import { checkCapture, expectNoProblems } from './verify.js';
import { pollUntil } from './util.js';

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('@playwright/test').BrowserContext} BrowserContext */

/**
 * Waits until Auto has stopped by itself: no frame was stored for `quietMs` (a step stores a frame
 * at least every ~1.2 s: 350 ms of settle time and the capture rate of the browser).
 * @param {BrowserContext} context
 * @param {number} [quietMs]
 */
async function waitForAutoToStop(context, quietMs = 3000) {
  let last = await frameCount(context);
  let since = Date.now();
  await pollUntil(
    async () => {
      const now = await frameCount(context);
      if (now !== last) {
        last = now;
        since = Date.now();
        return false;
      }
      return Date.now() - since >= quietMs;
    },
    { timeoutMs: 180_000, intervalMs: 200, message: 'Auto did not stop by itself' },
  );
}

/**
 * During the session: the overlays are hidden, the header keeps its position and loses its inset,
 * and the badge of the header is still inside the header.
 * @param {Page} page
 */
async function expectReleased(page) {
  const live = await page.evaluate(() => {
    /** @param {string} id */
    const el = (id) => /** @type {HTMLElement} */ (document.getElementById(id));
    const header = el('header').getBoundingClientRect();
    const badge = el('badge').getBoundingClientRect();
    return {
      dock: getComputedStyle(el('dock')).visibility,
      dockOpacity: getComputedStyle(el('dock')).opacity,
      jump: getComputedStyle(el('jump')).visibility,
      topbar: getComputedStyle(el('topbar')).visibility,
      headerPosition: getComputedStyle(el('header')).position,
      headerTop: getComputedStyle(el('header')).top,
      badgeInHeader:
        badge.top >= header.top && badge.bottom <= header.bottom && badge.left >= header.left,
    };
  });
  expect(live.dock, 'the dock (fade and composer) is hidden').toBe('hidden');
  expect(live.dockOpacity, 'and fully transparent').toBe('0');
  expect(live.jump, 'the round button is hidden').toBe('hidden');
  expect(live.topbar, 'a bar outside the capture area is left alone').toBe('visible');
  expect(live.headerPosition, 'the sticky header stays positioned').toBe('sticky');
  expect(live.headerTop, 'and no longer sticks').toBe('auto');
  expect(live.badgeInHeader, 'the absolutely positioned badge stays inside the header').toBe(true);
}

test(
  'capture-chat-overlay: an absolute composer, fade and button are hidden; Auto starts by itself',
  { tag: '@core' },
  async ({ page, context, server, scale }) => {
    await page.goto(server.url('/chat-overlay.html'));
    const bands = await page.evaluate(() => Number(document.documentElement.dataset['bands']));
    const box = await panelBox(page);
    const before = await snapshotPage(page, PANEL);

    const point = panelClickPoint(box);
    // The default settings: Auto starts as soon as the first frame is stored.
    await beginCapture(page, () => clickSelect(page, point.x, point.y));
    await expectReleased(page);
    await waitForAutoToStop(context);
    const end = await scrollState(page, PANEL);
    expect(end.top, 'Auto went down to the end by itself').toBeGreaterThanOrEqual(end.max - 1);
    await page.keyboard.press('Enter'); // Finish

    const result = await waitForResult(context);
    const checks = await checkCapture(result, {
      scale,
      firstIndex: 0,
      lastIndex: bands - 1,
      widthCss: box.width,
      extraCss: CHAT_HEADER_CSS,
    });
    test.info().annotations.push({ type: 'capture', description: checks.summary });
    // No composer, no fade and no button in the image, and every band under them is there.
    await expectNoProblems(checks, scale, chatForeignProblems(checks.bands));

    await dismissToast(page);
    expect(diffSnapshots(before, await snapshotPage(page, PANEL)), 'page state after the capture').toEqual([]);
  },
);

test('capture-chat-overlay: content that loads above the view between two steps gives no duplicate band', async ({
  page,
  context,
  server,
  scale,
}) => {
  // 300 CSS px load above the view the first time the panel passes 600 px: more than the seam can
  // correct (256 device rows), so a frame placed by scrollTop would repeat a band of 300 px.
  await page.goto(server.url('/chat-overlay.html?grow=300'));
  const bands = await page.evaluate(() => Number(document.documentElement.dataset['bands']));
  const box = await panelBox(page);
  const before = await snapshotPage(page, PANEL, '.late');

  const point = panelClickPoint(box);
  await beginCapture(page, () => clickSelect(page, point.x, point.y));
  await waitForAutoToStop(context);
  expect(await page.evaluate(() => /** @type {any} */ (globalThis).growState.grown), 'the content grew').toBe(true);
  await page.keyboard.press('Enter');

  const result = await waitForResult(context);
  const checks = await checkCapture(result, {
    scale,
    firstIndex: 0,
    lastIndex: bands - 1,
    widthCss: box.width,
    extraCss: CHAT_HEADER_CSS, // The late block loaded above what was captured already: not in the image.
  });
  test.info().annotations.push({ type: 'capture', description: checks.summary });
  await expectNoProblems(checks, scale, chatForeignProblems(checks.bands));

  await dismissToast(page);
  expect(diffSnapshots(before, await snapshotPage(page, PANEL, '.late')), 'page state after the capture').toEqual([]);
});

test('capture-chat-overlay: a chat that opens at the bottom is captured up to the top by Auto', async ({
  page,
  context,
  server,
  scale,
}) => {
  await page.goto(server.url('/chat-overlay.html?start=bottom'));
  const bands = await page.evaluate(() => Number(document.documentElement.dataset['bands']));
  const box = await panelBox(page);
  const start = await scrollState(page, PANEL);
  expect(start.top, 'the panel opens at the newest message').toBeGreaterThanOrEqual(start.max - 1);
  const before = await snapshotPage(page, PANEL);

  const point = panelClickPoint(box);
  await beginCapture(page, () => clickSelect(page, point.x, point.y));
  await waitForAutoToStop(context);
  expect((await scrollState(page, PANEL)).top, 'Auto went up to the top').toBeLessThanOrEqual(0.5);
  await page.keyboard.press('Enter');

  const result = await waitForResult(context);
  const checks = await checkCapture(result, {
    scale,
    firstIndex: 0,
    lastIndex: bands - 1,
    widthCss: box.width,
    extraCss: CHAT_HEADER_CSS,
  });
  test.info().annotations.push({ type: 'capture', description: checks.summary });
  await expectNoProblems(checks, scale, chatForeignProblems(checks.bands));

  // The panel is back at the bottom, where it was.
  await dismissToast(page);
  expect(diffSnapshots(before, await snapshotPage(page, PANEL)), 'page state after the capture').toEqual([]);
});
