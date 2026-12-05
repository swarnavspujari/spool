// @ts-check
/**
 * The card of the last capture (docs/contracts.md section 7.1, step 5): the command Alt+Shift+V in
 * any tab shows the last capture as a tray of numbered buttons. A click on a number copies that
 * screenshot; the numbers keep their state; the card says where the pixels come from and into
 * which page they go; it stays until the user closes it, and it leaves Esc to the page.
 * The command itself is started through the test hook of the service worker (a real shortcut is a
 * browser feature that a test cannot press). Paste-to-advance is in shelf-composer.spec.js.
 */
import { expect, startShelf, test, waitForResult, workerCounts } from './fixtures.js';
import {
  axNodes,
  overlayHostCount,
  pressCardButton,
  readClipboardImage,
  shownScreenshots,
  waitForAx,
  waitForText,
} from './driver.js';
import { captureChatAndFinish, describeImageDifference } from './post-capture.js';
import { pollUntil } from './util.js';

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('@playwright/test').BrowserContext} BrowserContext */

/** What the status line says first: nothing is copied before the user clicks a number. */
const FIRST_STATUS = /^Click 1 to start\.$/;

/**
 * Closes the card of a page with its close button. A card that stays does not take Esc from the
 * page, so the helper `dismissToast` (Esc) is not the way.
 * @param {Page} page
 */
async function closeCard(page) {
  await page.bringToFront();
  await pressCardButton(page, 'Close (Esc)');
  await pollUntil(async () => (await overlayHostCount(page)) === 0, {
    timeoutMs: 10_000,
    message: 'the card did not close',
  });
}

/**
 * Makes a capture of several AI screenshots in `page` and closes the toast. The last capture stays
 * in the offscreen document.
 * @param {Page} page
 * @param {{ url: (path: string) => string }} server
 */
async function makeLongCapture(page, server) {
  await captureChatAndFinish(page, server, { bands: 900, auto: true });
  await waitForText(page, /^Screenshot 1 of \d+ is on your clipboard$/, 60_000);
  await closeCard(page);
}

/**
 * Opens a second tab with a page that has an editor, puts the cursor into the editor and opens the
 * card. Waits until the card has said its first line.
 * @param {BrowserContext} context
 * @param {{ url: (path: string) => string }} server
 * @param {string} path
 */
async function openCardInEditor(context, server, path) {
  const tab = await context.newPage();
  await tab.goto(server.url(path));
  await tab.bringToFront();
  await tab.click('#editor');
  await startShelf(tab);
  return tab;
}

/** @param {Page} tab @returns {Promise<string[]>} The names of the buttons of the card. */
async function buttonNames(tab) {
  return (await axNodes(tab)).filter((n) => n.role === 'button').map((n) => n.name);
}

test('shelf: with no capture it says how to make one; Esc is the page\'s, and the close button closes it', async ({
  page,
  server,
}) => {
  await page.goto(server.url('/shelf-editor.html'));
  await page.click('#editor');
  await startShelf(page);
  await waitForText(page, /^Nothing to paste yet\. (Press .+ to spool a page\.|Click the Spool button to spool a page\.)$/);
  await waitForText(page, 'Captures stay ready for 60 minutes.');
  expect(await overlayHostCount(page), 'the card is on the page').toBe(1);

  // The pointer is over the editor, not over the card: Esc belongs to the page.
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  expect(await overlayHostCount(page), 'the card stays').toBe(1);
  expect(await page.evaluate(() => /** @type {any} */ (window).__keys), 'the page got the key').toContain('Escape');

  await closeCard(page);
});

test('shelf: Esc closes the card while the pointer is over it, and the page does not get that key', async ({
  page,
  context,
  server,
}) => {
  await makeLongCapture(page, server);
  const tab = await openCardInEditor(context, server, '/shelf-editor.html');
  await shownScreenshots(tab);
  await waitForText(tab, FIRST_STATUS);

  // Move the pointer onto the card (its title), without a click.
  const title = await waitForText(tab, 'Paste the last capture');
  expect(title).toBe('Paste the last capture');
  const size = await tab.evaluate(() => ({ w: innerWidth, h: innerHeight }));
  await tab.mouse.move(size.w - 200, size.h - 200);
  await tab.evaluate(() => {
    /** @type {any} */ (window).__keys.length = 0;
  });
  await tab.keyboard.press('Escape');
  await pollUntil(async () => (await overlayHostCount(tab)) === 0, {
    timeoutMs: 10_000,
    message: 'Esc did not close the card with the pointer over it',
  });
  expect(await tab.evaluate(() => /** @type {any} */ (window).__keys), 'the page did not get that key').not.toContain(
    'Escape',
  );
});

test('shelf: a number copies that screenshot, and the numbers keep their state', async ({ page, context, server }) => {
  await makeLongCapture(page, server);
  const result = await waitForResult(context);

  const tab = await openCardInEditor(context, server, '/shelf-editor.html');
  const tiles = await shownScreenshots(tab);
  expect(tiles, 'a long capture has several screenshots').toBeGreaterThan(2);
  await waitForText(tab, FIRST_STATUS);

  // A number is a trusted click: it copies screenshot 2.
  await tab.bringToFront();
  await pressCardButton(tab, 'Copy screenshot 2');
  await waitForAx(tab, 'button', 'Screenshot 2 is on the clipboard');
  await waitForText(tab, /^Screenshot 2 is on the clipboard\. Press .+\.$/);
  const second = await readClipboardImage(context, server);
  expect(describeImageDifference(second, await result.decodeTile(1)), 'clipboard against screenshot 2').toBe('');

  // The state stays: no reset after two seconds. (Where reading the clipboard hid this tab, the
  // card let go of the clipboard and 2 shows as copied; in the test browser each page has its own
  // window, which stays shown.)
  await tab.bringToFront();
  await tab.waitForTimeout(2600);
  expect((await buttonNames(tab)).some((n) => /^Screenshot 2 (is on the clipboard|copied)$/.test(n))).toBe(true);

  // The next number: 2 is done, 3 is on the clipboard, and the clipboard holds screenshot 3.
  await pressCardButton(tab, 'Copy screenshot 3');
  await waitForAx(tab, 'button', 'Screenshot 3 is on the clipboard');
  expect(await buttonNames(tab)).toContain('Screenshot 2 copied');
  const third = await readClipboardImage(context, server);
  expect(describeImageDifference(third, await result.decodeTile(2)), 'clipboard against screenshot 3').toBe('');
  expect(describeImageDifference(second, third), 'screenshots 2 and 3 are different pictures').not.toBe('');

  // The card is still there: it never closes by itself.
  await tab.bringToFront();
  expect(await overlayHostCount(tab)).toBe(1);
});

test('shelf: two quick clicks on different numbers leave the second one on the clipboard', async ({
  page,
  context,
  server,
}) => {
  await makeLongCapture(page, server);
  const result = await waitForResult(context);
  const tab = await openCardInEditor(context, server, '/shelf-editor.html');
  const tiles = await shownScreenshots(tab);
  expect(tiles).toBeGreaterThan(2);
  await waitForText(tab, FIRST_STATUS);

  // The boxes of the two numbers, then two real clicks with nothing between them.
  await tab.bringToFront();
  const boxOf = async (/** @type {string} */ name) => {
    const node = await waitForAx(tab, 'button', name);
    const cdp = await tab.context().newCDPSession(tab);
    try {
      const { model } = await cdp.send('DOM.getBoxModel', {
        backendNodeId: /** @type {number} */ (node.backendNodeId),
      });
      const [x1, y1, , , x3, y3] = model.content;
      return { x: (Number(x1) + Number(x3)) / 2, y: (Number(y1) + Number(y3)) / 2 };
    } finally {
      await cdp.detach().catch(() => undefined);
    }
  };
  const two = await boxOf('Copy screenshot 2');
  const three = await boxOf('Copy screenshot 3');
  await Promise.all([tab.mouse.click(two.x, two.y), tab.mouse.click(three.x, three.y)]);

  await waitForAx(tab, 'button', 'Screenshot 3 is on the clipboard');
  await tab.waitForTimeout(800); // a late write of screenshot 2 would land in this time
  const names = await buttonNames(tab);
  expect(names.filter((n) => n.endsWith('is on the clipboard')), 'exactly one number is on the clipboard').toEqual([
    'Screenshot 3 is on the clipboard',
  ]);
  const clipboard = await readClipboardImage(context, server);
  expect(describeImageDifference(clipboard, await result.decodeTile(2)), 'the clipboard holds screenshot 3').toBe('');
});

test('shelf: it says where the pixels come from, how old they are, and into which page they go', async ({
  page,
  context,
  server,
}) => {
  await makeLongCapture(page, server);

  const tab = await openCardInEditor(context, server, '/shelf-editor.html');
  const host = new URL(server.url('/')).hostname;
  const line = await waitForText(tab, /^\d+ AI screenshots from /);
  expect(line).toMatch(new RegExp(`^\\d+ AI screenshots from ${host.replace(/\./g, '\\.')} · (just now|\\d+ min ago)$`));
  await waitForText(tab, `Into ${host}`);
  await waitForText(tab, 'Paste the last capture');
  const names = await buttonNames(tab);
  for (const name of ['Open', 'Desktop app', 'Copy full image']) expect(names).toContain(name);
  expect(names.some((n) => /insert/i.test(n)), 'no Insert button').toBe(false);
});

test('shelf: Open and Desktop app open the capture page of the last capture, in a tab and in a small window', async ({
  page,
  context,
  server,
}) => {
  await makeLongCapture(page, server);
  const result = await waitForResult(context);
  const sessionId = result.manifest.sessionId;

  const tab = await openCardInEditor(context, server, '/shelf-editor.html');
  await shownScreenshots(tab);
  // The card knows its token only: the worker finds the capture and opens the page.
  const opened = context.waitForEvent('page');
  await tab.bringToFront();
  await pressCardButton(tab, 'Open');
  const capturePage = await opened;
  await capturePage.waitForURL(/\/src\/result\/result\.html#/);
  expect(capturePage.url()).toMatch(new RegExp(`/src/result/result\\.html#${sessionId}$`));
  await capturePage.waitForFunction(() => document.body.dataset['state'] === 'ready', null, { timeout: 60_000 });

  const windowOpened = context.waitForEvent('page');
  await tab.bringToFront();
  await pressCardButton(tab, 'Desktop app');
  const win = await windowOpened;
  await win.waitForURL(/\/src\/result\/result\.html#/);
  expect(win.url()).toMatch(new RegExp(`/src/result/result\\.html#${sessionId}&window$`));
  await win.waitForFunction(() => document.body.dataset['state'] === 'ready', null, { timeout: 60_000 });
  await expect(win.locator('#tile-grid')).toBeHidden();
  // The card stays, and the page of the tab learned no session id.
  expect(await overlayHostCount(tab)).toBe(1);
  expect(await tab.evaluate((id) => document.documentElement.outerHTML.includes(id), sessionId)).toBe(false);
});

test('shelf: Copy full image puts the full image on the clipboard, and then no number is', async ({
  page,
  context,
  server,
}) => {
  await makeLongCapture(page, server);
  const result = await waitForResult(context);

  const tab = await openCardInEditor(context, server, '/shelf-editor.html');
  await shownScreenshots(tab);
  await waitForText(tab, FIRST_STATUS);
  await tab.bringToFront();
  await pressCardButton(tab, 'Copy full image');
  await waitForAx(tab, 'button', 'Full image copied');
  await waitForText(tab, /^The full image is on the clipboard\. Press .+\.$/);
  expect((await buttonNames(tab)).some((n) => /^Screenshot \d+ is on the clipboard$/.test(n))).toBe(false);
  const clipboard = await readClipboardImage(context, server);
  expect(describeImageDifference(clipboard, await result.decodeFull()), 'clipboard against the full image').toBe('');
});

test('shelf: a page that forbids the clipboard asks the worker, and says what to do when that fails too', async ({
  page,
  context,
  server,
}) => {
  await makeLongCapture(page, server);
  const result = await waitForResult(context);

  // `?noclip`: the page sends Permissions-Policy: clipboard-write=(), so no script of it can write.
  const tab = await openCardInEditor(context, server, '/shelf-editor.html?noclip');
  await shownScreenshots(tab);
  await waitForText(tab, FIRST_STATUS);
  await tab.bringToFront();
  await pressCardButton(tab, /^(Copy screenshot 1|Screenshot 1 is on the clipboard)$/);
  const said = await waitForText(
    tab,
    /^(This page blocks copying\. Open the capture page and copy there\.|Screenshot 1 is on the clipboard\. Press .+\.)$/,
  );
  const counts = await workerCounts(context);
  expect(counts['in page/shelf-clipboard-fallback'] ?? 0, 'the worker was asked to write').toBeGreaterThan(0);
  if (said.startsWith('This page blocks copying')) {
    // The worker could not write either: the number says why, and the card points to Open.
    await waitForAx(
      tab,
      'button',
      'Screenshot 1 was not copied: This page blocks copying. Open the capture page and copy there.',
    );
  } else {
    // The worker wrote it: the clipboard holds screenshot 1.
    const clipboard = await readClipboardImage(context, server);
    expect(describeImageDifference(clipboard, await result.decodeTile(0)), 'clipboard against screenshot 1').toBe('');
  }
});
