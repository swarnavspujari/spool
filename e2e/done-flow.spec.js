// @ts-check
/**
 * The flow after Finish (docs/contracts.md section 7.1), version 2 "copy-first": Finish puts AI
 * screenshot 1 on the clipboard and writes nothing to disk; no result tab opens by itself; a short
 * capture shows a toast that closes with Esc; a long capture shows the numbered tray, which stays
 * until the user closes it, and a number copies that screenshot; Save on the toast writes the
 * files (to Downloads › Spool when no folder is chosen).
 *
 * The toast lives in a closed shadow root: the tests read and press it through the accessibility
 * tree of the browser (see e2e/driver.js). The clipboard is read through a page on another origin
 * that has `clipboard-read`, as the browser spike did (docs/browser-behavior.md).
 */
import {
  expect,
  offscreenStatus,
  recordDownloads,
  savedDownloads,
  test,
  waitForResult,
  workerCounts,
} from './fixtures.js';
import {
  axNodes,
  axTexts,
  beginCapture,
  clickSelect,
  diffSnapshots,
  dismissToast,
  frameCount,
  overlayHostCount,
  pressCardButton,
  readClipboardImage,
  scrollState,
  snapshotPage,
  waitForAx,
  waitForFrameCount,
  waitForText,
} from './driver.js';
import { PANEL, panelBox, panelClickPoint } from './scenarios.js';
import {
  COPIED_TITLE,
  captureChatAndFinish,
  describeImageDifference,
  savedFileProblems,
  thumbnailCheck,
  waitForCopiedToast,
} from './post-capture.js';

/** The title of the fixture page chat-inner.html: it is in the names of the saved files. */
const PAGE_TITLE = 'Chat with an inner scroller';

/** What `summary.save` is when nothing was written. */
const NOT_SAVED = { location: 'none', label: 'Not saved', files: 0, needsPermission: false };

/** @typedef {import('@playwright/test').BrowserContext} BrowserContext */
/** @typedef {import('@playwright/test').Page} Page */

/** Pages of the browser that show the result page. @param {BrowserContext} context */
const resultTabs = (context) => context.pages().filter((p) => p.url().includes('/src/result/'));

/**
 * The accessible names of the numbered buttons of the toast, in order.
 * @param {Page} page
 * @returns {Promise<string[]>}
 */
async function chipNames(page) {
  return (await axNodes(page))
    .filter((n) => n.role === 'button' && /^(Copy|Copying) screenshot \d+$|^Screenshot \d+ /.test(n.name))
    .map((n) => n.name);
}

test('done-flow: Finish copies the one screenshot, writes nothing, opens no result tab, and the toast closes with Esc', async ({
  page,
  context,
  server,
}) => {
  await page.goto(server.url('/chat-inner.html?bands=100'));
  const before = await snapshotPage(page, PANEL);
  await recordDownloads(context);

  // The flow of a user: select the panel, Auto starts by itself, Enter finishes.
  await captureChatAndFinish(page, server, { bands: 100, auto: true });

  // The toast takes the place of the overlay: one host on the page, and it says what happened.
  expect(await waitForCopiedToast(page), 'a capture of one screenshot says "Copied"').toBe('Copied');
  expect(await overlayHostCount(page), 'the toast is on the page').toBe(1);
  expect(await waitForText(page, /\d,?\d* × \d,?\d* px/)).toMatch(/px/);
  await waitForAx(page, 'button', 'Open');
  await waitForAx(page, 'button', 'Save');
  expect(await chipNames(page), 'one screenshot: no numbered buttons').toEqual([]);
  const texts = (await axTexts(page)).join(' | ');
  expect(texts, 'nothing claims a save').not.toMatch(/Saved/);

  // The content script could write to the clipboard itself: the service worker was not asked.
  expect((await workerCounts(context))['in page/clipboard-fallback'] ?? 0).toBe(0);

  // No result tab opened by itself, also not a moment later.
  await page.waitForTimeout(1500);
  expect(resultTabs(context), 'no result tab').toHaveLength(0);
  expect(context.pages(), 'only the page under test is open').toHaveLength(1);

  // Esc closes the short toast (and the page does not see the key).
  await page.keyboard.press('Escape');
  await expect.poll(() => overlayHostCount(page), { message: 'Esc closes a short toast' }).toBe(0);
  expect(diffSnapshots(before, await snapshotPage(page, PANEL)), 'page state after the capture').toEqual([]);

  // The clipboard holds screenshot 1, which for a capture this short is the full image, 1:1.
  const clipboard = await readClipboardImage(context, server);
  const result = await waitForResult(context);
  expect(result.tilePlan, 'a short capture is one screenshot').toHaveLength(1);
  expect(describeImageDifference(clipboard, await result.decodeTile(0)), 'clipboard against screenshot 1').toBe('');
  expect(describeImageDifference(clipboard, await result.decodeFull()), 'clipboard against the full image').toBe('');

  // Nothing was written to disk.
  expect((await result.offscreenSummary()).save, 'the summary says not saved').toEqual(NOT_SAVED);
  expect(await savedDownloads(context), 'no download').toEqual([]);
  expect(await thumbnailCheck(result), 'thumbnail of the summary').toEqual([]);
  // The slices are freed once the outputs exist; the outputs stay for the toast and the shelf.
  expect(await offscreenStatus(context), 'the offscreen document after Finish').toEqual({
    exists: true,
    sessions: 0,
    lastCapture: true,
  });
});

test('done-flow: a long capture puts screenshot 1 on the clipboard and shows a numbered tray that stays; a number copies that screenshot', async ({
  page,
  context,
  server,
}) => {
  await recordDownloads(context);
  await captureChatAndFinish(page, server, { bands: 900, auto: true });

  const title = await waitForText(page, /^Screenshot 1 of \d+ is on your clipboard$/, 90_000);
  const tiles = Number(/of (\d+)/.exec(title)?.[1]);
  expect(tiles, 'a long capture has several screenshots').toBeGreaterThan(1);
  await waitForText(page, new RegExp(`^${tiles} AI screenshots · [\\d,]+ × [\\d,]+ px$`));

  // The hint is a tinted block with keycaps, so its text comes in pieces: one for each key.
  await waitForText(page, /^Paste it, then click 2 for the next one\. In another tab: press$/);
  const pieces = (await axTexts(page)).map((t) => t.trim());
  const at = pieces.indexOf('Paste it, then click 2 for the next one. In another tab: press');
  expect(pieces.slice(at + 1, at + 7), 'the real key, as keycaps').toEqual([
    'Alt',
    '+',
    'Shift',
    '+',
    'V',
    ', click 1, then paste once per screenshot.',
  ]);

  // The numbered tray: screenshot 1 is on the clipboard, the others wait.
  expect(await chipNames(page)).toEqual([
    'Screenshot 1 is on the clipboard',
    ...Array.from({ length: tiles - 1 }, (_, i) => `Copy screenshot ${i + 2}`),
  ]);
  const buttons = (await axNodes(page)).filter((n) => n.role === 'button').map((n) => n.name);
  for (const name of ['Save', 'Open', 'Desktop app', 'Copy full image', 'Close (Esc)']) {
    expect(buttons, name).toContain(name);
  }
  expect(buttons.join(' | '), 'no "insert" and no drag hint').not.toMatch(/insert|drag/i);

  const result = await waitForResult(context);
  expect(result.tilePlan, 'the toast counts the screenshots of the capture (compact detail)').toHaveLength(tiles);
  const first = await readClipboardImage(context, server);
  expect(describeImageDifference(first, await result.decodeTile(0)), 'clipboard against screenshot 1').toBe('');

  // The toast of a long capture never hides by itself (a short one hides after 6 s).
  await page.bringToFront();
  await page.waitForTimeout(7000);
  expect(await overlayHostCount(page), 'the tray is still on the page').toBe(1);

  // A number copies that screenshot; the buttons keep their state.
  const last = tiles;
  await pressCardButton(page, `Copy screenshot ${last}`);
  await waitForAx(page, 'button', `Screenshot ${last} is on the clipboard`);
  await waitForText(page, new RegExp(`^Screenshot ${last} of ${tiles} is on your clipboard$`));
  const names = await chipNames(page);
  expect(names[0], 'screenshot 1 is done').toBe('Screenshot 1 copied');
  expect(names.filter((n) => / is on the clipboard$/.test(n)), 'one number is on the clipboard').toEqual([
    `Screenshot ${last} is on the clipboard`,
  ]);
  const clipboard = await readClipboardImage(context, server);
  expect(describeImageDifference(clipboard, await result.decodeTile(last - 1)), `clipboard against screenshot ${last}`).toBe('');

  // Nothing was written to disk.
  expect((await result.offscreenSummary()).save).toEqual(NOT_SAVED);
  expect(await savedDownloads(context), 'no download').toEqual([]);

  // Esc with the pointer away from the card is the page's key: the tray stays. The close button closes it.
  await page.bringToFront();
  await page.mouse.move(5, 5);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  expect(await overlayHostCount(page), 'Esc away from the card leaves the tray').toBe(1);
  await dismissToast(page);
  expect(await overlayHostCount(page)).toBe(0);
});

test('done-flow: Open on a short toast opens the capture page in a tab, and the toast closes', async ({
  page,
  context,
  server,
}) => {
  await captureChatAndFinish(page, server, { bands: 100, auto: true });
  expect(await waitForCopiedToast(page)).toBe('Copied');
  const opened = context.waitForEvent('page');
  await pressCardButton(page, 'Open');
  const capturePage = await opened;
  await capturePage.waitForURL(/\/src\/result\/result\.html#/);
  expect(capturePage.url()).toMatch(/\/src\/result\/result\.html#[0-9a-f-]{36}$/);
  await capturePage.waitForFunction(() => document.body.dataset['state'] === 'ready', null, { timeout: 60_000 });
  await expect.poll(() => overlayHostCount(page), { message: 'a short toast closes after Open' }).toBe(0);
});

test('done-flow: Save on the toast writes the files to Downloads › Spool when no folder is chosen', async ({
  page,
  context,
  server,
}) => {
  await recordDownloads(context);
  const startedAt = Date.now();
  await captureChatAndFinish(page, server, { bands: 900, auto: true });
  const title = await waitForCopiedToast(page);
  const tiles = Number(/of (\d+)/.exec(title)?.[1]);
  expect(await savedDownloads(context), 'Finish wrote nothing').toEqual([]);

  await pressCardButton(page, 'Save');
  await waitForAx(page, 'button', 'Saved');
  await waitForText(page, new RegExp(`^${tiles} AI screenshots · [\\d,]+ × [\\d,]+ px · Saved to Downloads › Spool$`));
  expect((await axNodes(page)).find((n) => n.role === 'button' && n.name === 'Saved')?.disabled, 'Saved is off').toBe(true);

  const result = await waitForResult(context);
  // The files: the full image and every screenshot, each one the picture of the capture.
  expect(await savedFileProblems(context, result, { title: PAGE_TITLE, notBefore: startedAt }), 'saved files').toEqual([]);
  expect((await result.offscreenSummary()).save).toMatchObject({
    location: 'downloads',
    label: 'Downloads/Spool',
    files: 1 + tiles,
    needsPermission: false,
  });
  await dismissToast(page);
});

test('done-flow: a page that blocks the clipboard still gets screenshot 1, through the service worker', async ({
  page,
  context,
  server,
}) => {
  // Permissions-Policy: clipboard-write=() (the server adds it for ?noclip): a content script
  // cannot write. The agent asks the service worker, which has the clipboardWrite permission.
  await recordDownloads(context);
  await captureChatAndFinish(page, server, { bands: 100, query: '&noclip', auto: true });
  expect(await waitForCopiedToast(page), 'the toast shows the final state').toBe('Copied');
  await dismissToast(page);

  const counts = await workerCounts(context);
  expect(counts['in page/clipboard-fallback'] ?? 0, 'the service worker was asked to copy').toBeGreaterThanOrEqual(1);
  const clipboard = await readClipboardImage(context, server);
  const result = await waitForResult(context);
  expect(describeImageDifference(clipboard, await result.decodeTile(0)), 'clipboard against screenshot 1').toBe('');
  // The blocked clipboard does not start a save either.
  expect(await savedDownloads(context), 'no download').toEqual([]);
});

test('done-flow: Finish while Auto runs finishes after the step and copies once', async ({ page, context, server }) => {
  await page.goto(server.url('/chat-inner.html?bands=900'));
  const box = await panelBox(page);
  const point = panelClickPoint(box);
  await beginCapture(page, () => clickSelect(page, point.x, point.y));
  // Auto started by itself: let it take two steps, then press Enter while it still runs.
  await waitForFrameCount(context, (await frameCount(context)) + 2);
  await page.keyboard.press('Enter');

  expect(await waitForCopiedToast(page), 'screenshot 1 of what was captured is on the clipboard').toMatch(COPIED_TITLE);
  const scroll = await scrollState(page, PANEL);
  expect(scroll.top, 'Auto stopped before the end of the panel').toBeLessThan(scroll.max - 1);
  expect(resultTabs(context), 'no result tab').toHaveLength(0);
  const counts = await workerCounts(context);
  expect(counts['in page/finish'], 'one finish').toBe(1);
  expect(counts['in page/clipboard-fallback'] ?? 0, 'the page wrote the clipboard itself').toBe(0);
  const clipboard = await readClipboardImage(context, server);
  const result = await waitForResult(context);
  expect(describeImageDifference(clipboard, await result.decodeTile(0))).toBe('');
  await dismissToast(page);
});
