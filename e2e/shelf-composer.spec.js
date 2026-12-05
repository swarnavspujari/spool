// @ts-check
/**
 * The card of the last capture against a composer that behaves like the one of a chat app
 * (docs/contracts.md section 5, shelf.js): the user pastes with their own Ctrl+V, once for each
 * screenshot, and the card puts the next one on the clipboard after each paste that it sees.
 *
 *  - Three trusted pastes put screenshots 1, 2 and 3 into the composer, in this order, each one
 *    once. This is the proof for the two browser facts that paste-to-advance rests on: a page
 *    script may write the clipboard a moment after the user's Ctrl+V, and that write does not
 *    change the paste that is in progress (the composer still gets screenshot k, not k+1).
 *  - A composer that keeps the pasted file and reads it 1.5 s later still gets screenshot k.
 *  - The same tray in the captured tab: the long toast stays (longer than the old 6 seconds, and
 *    Esc is the page's), a number copies, and a paste loads the next one.
 *  - A paste of text pauses it: the clipboard is the user's again, and the card does not write.
 *  - With the switch off, a paste changes nothing: the user clicks the numbers.
 *  - A page that covers the card with its own element that ignores the pointer (clickjacking): a
 *    click on a number does nothing while it is covered (no bytes come into the page, nothing is
 *    written), and works when the page lets go.
 *
 * The command is started through the test hook of the service worker (a real shortcut is a browser
 * feature that a test cannot press). `keyboard.press('Control+V')` is a real, trusted paste.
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
import { base64ToBytes, pollUntil } from './util.js';
import { decodePng } from '../test/helpers/png-decode.js';

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('@playwright/test').BrowserContext} BrowserContext */

/** The key that pastes, as the card writes it for this system. */
const PASTE_KEY = process.platform === 'darwin' ? '⌘V' : 'Ctrl+V';
const PASTE_PRESS = process.platform === 'darwin' ? 'Meta+V' : 'Control+V';

/** @param {number} n */
const onClipboard = (n) => `Screenshot ${n} is on the clipboard. Press ${PASTE_KEY}.`;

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
 * Opens a second tab with the composer, puts the cursor into it and opens the card.
 * @param {BrowserContext} context
 * @param {{ url: (path: string) => string }} server
 * @param {string} path
 */
async function openCardInComposer(context, server, path) {
  const tab = await context.newPage();
  await tab.goto(server.url(path));
  await tab.bringToFront();
  await tab.click('#editor');
  await startShelf(tab);
  return tab;
}

/**
 * The pastes that the composer got so far.
 * @param {Page} tab
 * @returns {Promise<{ at: number, trusted: boolean, types: string[], names: string[],
 *   fileTypes: string[], sizes: number[], base64: string[] | null }[]>}
 */
function pastes(tab) {
  return tab.evaluate(() => /** @type {any} */ (window).__pastes);
}

/**
 * Presses the paste key in the composer and waits until the composer has read the paste.
 * @param {Page} tab
 * @param {number} count  How many pastes the composer has after this one.
 */
async function pasteIntoComposer(tab, count) {
  await tab.bringToFront();
  await tab.keyboard.press(PASTE_PRESS);
  return pollUntil(
    async () => {
      const all = await pastes(tab);
      const last = all[count - 1];
      return all.length === count && last && last.base64 !== null ? last : null;
    },
    { timeoutMs: 10_000, message: `paste ${count} did not reach the composer` },
  );
}

test('shelf composer: three trusted pastes put screenshots 1, 2 and 3 into the composer', async ({
  page,
  context,
  server,
}, testInfo) => {
  await makeLongCapture(page, server);
  const result = await waitForResult(context);
  const tab = await openCardInComposer(context, server, '/shelf-editor.html');
  const tiles = await shownScreenshots(tab);
  expect(tiles, 'the capture has three screenshots or more').toBeGreaterThanOrEqual(3);

  // The card opened by the command, and nobody clicked it: screenshot 1 is on the clipboard when
  // the browser lets a card write without a click, else the card asks for a click on 1.
  const first = await waitForText(tab, new RegExp(`^(${escapeRegExp(onClipboard(1))}|Click 1 to start\\.)$`));
  testInfo.annotations.push({
    type: 'first screenshot',
    description: first === onClipboard(1) ? 'written without a click' : 'needed a click on 1',
  });
  if (first !== onClipboard(1)) {
    await pressCardButton(tab, 'Copy screenshot 1');
    await waitForText(tab, onClipboard(1));
    await tab.click('#editor');
  }
  await waitForAx(tab, 'button', 'Screenshot 1 is on the clipboard');

  for (const n of [1, 2, 3]) {
    const got = await pasteIntoComposer(tab, n);
    expect(got.trusted, `paste ${n} is the user's own`).toBe(true);
    expect(got.types, `paste ${n} holds an image and no text`).toEqual(['Files']);
    expect(got.fileTypes, `paste ${n} holds one PNG`).toEqual(['image/png']);
    const image = decodePng(base64ToBytes(/** @type {string[]} */ (got.base64)[0] ?? ''));
    expect(
      describeImageDifference(image, await result.decodeTile(n - 1)),
      `paste ${n} against screenshot ${n} of the capture`,
    ).toBe('');
    await waitForAx(tab, 'button', `Screenshot ${n} pasted`);
    if (n < tiles) {
      // The card saw the paste and loaded the next one: no click was needed.
      await waitForText(tab, onClipboard(n + 1));
      await waitForAx(tab, 'button', `Screenshot ${n + 1} is on the clipboard`);
    }
  }
  const all = await pastes(tab);
  expect(all, 'three pastes, no more').toHaveLength(3);
  // Neighbour screenshots are different pictures: a paste that repeated one would not pass.
  const one = decodePng(base64ToBytes(/** @type {string[]} */ (all[0]?.base64)[0] ?? ''));
  const two = decodePng(base64ToBytes(/** @type {string[]} */ (all[1]?.base64)[0] ?? ''));
  expect(describeImageDifference(one, two), 'screenshots 1 and 2 differ').not.toBe('');
  // Nothing was written into the page by a script: every paste was the user's own key.
  expect(all.every((p) => p.trusted)).toBe(true);
  // The page wrote the clipboard itself: the service worker was not asked.
  const counts = await workerCounts(context);
  expect(counts['in page/shelf-clipboard-fallback'] ?? 0, 'no fallback to the worker').toBe(0);
});

test('shelf composer: a paste of text pauses auto-advance, and a click on a number goes on', async ({
  page,
  context,
  server,
}) => {
  await makeLongCapture(page, server);
  const result = await waitForResult(context);
  const tab = await openCardInComposer(context, server, '/shelf-editor.html');
  await shownScreenshots(tab);
  // A click on 1: the same start on every browser, with or without the write at the open.
  await waitForText(tab, new RegExp(`^(${escapeRegExp(onClipboard(1))}|Click 1 to start\\.)$`));
  await pressCardButton(tab, /^(Copy screenshot 1|Screenshot 1 is on the clipboard)$/);
  await waitForText(tab, onClipboard(1));

  // The user copies text somewhere else and pastes it here: the clipboard is not Spool's.
  const origin = new URL(server.url('/')).origin;
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  await tab.evaluate(() => navigator.clipboard.writeText('my own text'));
  await tab.click('#editor');
  await tab.keyboard.press(PASTE_PRESS);
  await waitForText(tab, 'Paused. Click a number to go on.');
  await waitForAx(tab, 'button', 'Copy screenshot 1');
  const afterText = await pastes(tab);
  expect(afterText.at(-1)?.types, 'the text paste reached the composer').toContain('text/plain');

  // A click on a number arms it again from that number.
  await pressCardButton(tab, 'Copy screenshot 2');
  await waitForText(tab, onClipboard(2));
  await tab.click('#editor');
  const got = await pasteIntoComposer(tab, afterText.length + 1);
  const image = decodePng(base64ToBytes(/** @type {string[]} */ (got.base64)[0] ?? ''));
  expect(describeImageDifference(image, await result.decodeTile(1)), 'the paste is screenshot 2').toBe('');
  await waitForText(tab, onClipboard(3));
});

test('shelf composer: with the switch off, a paste changes nothing and the numbers copy', async ({
  page,
  context,
  server,
}) => {
  await makeLongCapture(page, server);
  const result = await waitForResult(context);
  const tab = await openCardInComposer(context, server, '/shelf-editor.html');
  await shownScreenshots(tab);
  await waitForText(tab, new RegExp(`^(${escapeRegExp(onClipboard(1))}|Click 1 to start\\.)$`));
  await pressCardButton(tab, /^(Copy screenshot 1|Screenshot 1 is on the clipboard)$/);
  await waitForText(tab, onClipboard(1));

  const toggle = await waitForAx(tab, 'switch', 'Load the next one after each paste');
  expect(toggle.role).toBe('switch');
  await pressCardSwitch(tab);
  await tab.click('#editor');
  await pasteIntoComposer(tab, 1);
  // The card does not write after the paste: screenshot 1 stays on the clipboard.
  await tab.waitForTimeout(1200);
  await waitForAx(tab, 'button', 'Screenshot 1 is on the clipboard');
  const clipboard = await readClipboardImage(context, server);
  expect(describeImageDifference(clipboard, await result.decodeTile(0)), 'clipboard against screenshot 1').toBe('');

  // The numbers still work: a click copies that screenshot, and the one before is done.
  await pressCardButton(tab, 'Copy screenshot 2');
  await waitForAx(tab, 'button', 'Screenshot 2 is on the clipboard');
  await waitForAx(tab, 'button', 'Screenshot 1 copied');
});

test('shelf composer: a page that covers the card gets no click through to a number', async ({
  page,
  context,
  server,
}) => {
  await makeLongCapture(page, server);
  const result = await waitForResult(context);
  const tab = await context.newPage();
  await tab.goto(server.url('/shelf-hostile.html'));
  await tab.bringToFront();
  await tab.click('#editor');
  // The page covers the corner before the card opens, and keeps its element on top.
  await tab.evaluate(() => /** @type {any} */ (window).cover(true));
  await startShelf(tab);
  await shownScreenshots(tab);
  await tab.waitForTimeout(1500);
  const before = await workerCounts(context);
  expect(before['in page/shelf-get'] ?? 0, 'a covered card asks for no image by itself').toBe(0);

  // The real button is under the fake one. The click goes through (the element ignores the
  // pointer), and the card ignores it: no bytes come into the page, nothing is written.
  await pressCardButton(tab, 'Copy screenshot 1');
  await waitForText(tab, 'Something on this page covers Spool. Click again in a moment.');
  await tab.waitForTimeout(800);
  const covered = await workerCounts(context);
  expect(covered['in page/shelf-get'] ?? 0, 'a covered card fetches nothing').toBe(0);
  expect(covered['in page/shelf-clipboard-fallback'] ?? 0).toBe(0);
  await waitForAx(tab, 'button', 'Copy screenshot 1');
  expect(await overlayHostCount(tab), 'the card is still there').toBe(1);

  // The page lets go: the card is visible again, and after a short wait screenshot 1 can be
  // copied (by the card itself where the browser lets it, else by the click).
  await tab.evaluate(() => /** @type {any} */ (window).cover(false));
  await pollUntil(
    async () => {
      const buttons = (await axNodes(tab)).filter((n) => n.role === 'button').map((n) => n.name);
      if (buttons.includes('Screenshot 1 is on the clipboard')) return true;
      if (buttons.includes('Copy screenshot 1')) await pressCardButton(tab, 'Copy screenshot 1');
      return false;
    },
    { timeoutMs: 15_000, intervalMs: 400, message: 'screenshot 1 was not copied after the cover went away' },
  );
  expect((await workerCounts(context))['in page/shelf-get'] ?? 0, 'now the image was read').toBeGreaterThan(0);
  const clipboard = await readClipboardImage(context, server);
  expect(describeImageDifference(clipboard, await result.decodeTile(0)), 'clipboard against screenshot 1').toBe('');
});

test('shelf composer: a composer that reads the pasted file late still gets that screenshot, not the next one', async ({
  page,
  context,
  server,
}) => {
  await makeLongCapture(page, server);
  const result = await waitForResult(context);
  // `?slow=1500`: the composer keeps the pasted File and reads its bytes 1.5 s after the paste.
  // By then the card has put the next screenshot on the clipboard.
  const tab = await openCardInComposer(context, server, '/shelf-editor.html?slow=1500');
  const tiles = await shownScreenshots(tab);
  expect(tiles).toBeGreaterThanOrEqual(3);
  await waitForText(tab, new RegExp(`^(${escapeRegExp(onClipboard(1))}|Click 1 to start\\.)$`));
  await pressCardButton(tab, /^(Copy screenshot 1|Screenshot 1 is on the clipboard)$/);
  await waitForText(tab, onClipboard(1));
  await tab.click('#editor');

  for (const n of [1, 2]) {
    await tab.bringToFront();
    await tab.keyboard.press(PASTE_PRESS);
    // The next screenshot is on the clipboard before the composer has read the file of this one.
    await waitForText(tab, onClipboard(n + 1));
    const got = await pollUntil(
      async () => {
        const all = await pastes(tab);
        return all.length === n && all[n - 1]?.base64 ? all[n - 1] : null;
      },
      { timeoutMs: 15_000, message: `the composer did not read paste ${n}` },
    );
    const image = decodePng(base64ToBytes(/** @type {string[]} */ (got?.base64)[0] ?? ''));
    expect(describeImageDifference(image, await result.decodeTile(n - 1)), `paste ${n} is screenshot ${n}`).toBe('');
    expect(
      describeImageDifference(image, await result.decodeTile(n)),
      `paste ${n} is not screenshot ${n + 1}`,
    ).not.toBe('');
  }
});

test('tray in the captured tab: the long toast stays, a number copies, and a paste loads the next one', async ({
  page,
  context,
  server,
}) => {
  await captureChatAndFinish(page, server, { bands: 900, auto: true });
  const title = await waitForText(page, /^Screenshot 1 of \d+ is on your clipboard$/, 60_000);
  const tiles = Number(/of (\d+)/.exec(title)?.[1]);
  expect(tiles).toBeGreaterThanOrEqual(3);
  const result = await waitForResult(context);

  // The user goes to another tab for longer than the old 6 seconds, and comes back.
  await page.bringToFront();
  await page.waitForTimeout(7500);
  expect(await overlayHostCount(page), 'the toast is still there').toBe(1);
  // Esc belongs to the page while the pointer is not over the toast.
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  expect(await overlayHostCount(page), 'Esc did not close it').toBe(1);

  // A number copies that screenshot, and the title follows.
  await pressCardButton(page, 'Copy screenshot 2');
  await waitForText(page, new RegExp(`^Screenshot 2 of ${tiles} is on your clipboard$`));
  const second = await readClipboardImage(context, server);
  expect(describeImageDifference(second, await result.decodeTile(1)), 'clipboard against screenshot 2').toBe('');

  // The user pastes in this tab: the toast sees the paste and loads screenshot 3.
  await page.bringToFront();
  await page.keyboard.press(PASTE_PRESS);
  await waitForAx(page, 'button', 'Screenshot 2 pasted');
  await waitForText(page, new RegExp(`^Screenshot 3 of ${tiles} is on your clipboard$`));
  const third = await readClipboardImage(context, server);
  expect(describeImageDifference(third, await result.decodeTile(2)), 'clipboard against screenshot 3').toBe('');
  await page.bringToFront();
  await closeCard(page);
});

/**
 * Presses the switch of the card (it is a button with the role `switch`).
 * @param {Page} tab
 */
async function pressCardSwitch(tab) {
  const before = await switchState(tab);
  const node = await waitForAx(tab, 'switch', 'Load the next one after each paste');
  const cdp = await tab.context().newCDPSession(tab);
  try {
    const { model } = await cdp.send('DOM.getBoxModel', {
      backendNodeId: /** @type {number} */ (node.backendNodeId),
    });
    const [x1, y1, , , x3, y3] = model.content;
    await tab.mouse.click((Number(x1) + Number(x3)) / 2, (Number(y1) + Number(y3)) / 2);
  } finally {
    await cdp.detach().catch(() => undefined);
  }
  await pollUntil(async () => (await switchState(tab)) !== before, {
    timeoutMs: 5000,
    message: 'the switch did not change',
  });
}

/**
 * @param {Page} tab
 * @returns {Promise<string>} 'true' or 'false': the state of the switch.
 */
async function switchState(tab) {
  const cdp = await tab.context().newCDPSession(tab);
  try {
    await cdp.send('Accessibility.enable');
    const { nodes } = await cdp.send('Accessibility.getFullAXTree');
    const node = nodes.find((n) => n.role?.value === 'switch');
    const checked = (node?.properties ?? []).find((p) => p.name === 'checked');
    return String(checked?.value?.value ?? '');
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

/** @param {string} text */
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
