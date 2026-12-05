// @ts-check
/**
 * The card of the last capture is bound to the capture that was the last one when it opened, and
 * it writes nothing into a page or a frame:
 *  - A card that stays open while the user captures another page does not hand out the
 *    screenshots of the new capture. It says that a newer capture exists and turns its numbers
 *    off. Opening the card again serves the newer capture.
 *  - When the cursor is in an iframe, the numbers copy as everywhere and the user's own Ctrl+V
 *    pastes into the frame. The card cannot see a paste inside a frame, so it does not load the
 *    next one by itself (the user clicks the numbers), and the host page gets no paste event.
 *
 * The command itself is started through the test hook of the service worker (a real shortcut is a
 * browser feature that a test cannot press), like in shelf.spec.js.
 */
import { expect, startShelf, test, waitForResult } from './fixtures.js';
import {
  axNodes,
  overlayHostCount,
  pressCardButton,
  shownScreenshots,
  waitForAx,
  waitForText,
} from './driver.js';
import { captureChatAndFinish, describeImageDifference } from './post-capture.js';
import { base64ToBytes, pollUntil } from './util.js';
import { decodePng } from '../test/helpers/png-decode.js';

/** @typedef {import('@playwright/test').Page} Page */

/** What the status line says first: nothing is copied before the user clicks a number. */
const FIRST_STATUS = /^Click 1 to start\.$/;
/**
 * What the card says when its capture is not the last one any more: the worker answers
 * E_CAPTURE_REPLACED, and the card has its own words for it, with the key that opens it again.
 */
const NEWER = /^A newer capture replaced this one\. Press .+ again\.$/;

/**
 * Closes the card of a page with its close button (a card that stays leaves Esc to the page).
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
 * Makes a capture in `page` and closes the toast.
 * @param {Page} page
 * @param {{ url: (path: string) => string }} server
 * @param {number} bands
 */
async function capture(page, server, bands) {
  await captureChatAndFinish(page, server, { bands, auto: true });
  await waitForText(page, /^(Screenshot 1 of \d+ is on your clipboard|Copied)$/, 60_000);
  await closeCard(page);
}

/**
 * @param {Page} tab
 * @returns {Promise<string>} 'true' or 'false': the state of the switch of the card.
 */
async function switchChecked(tab) {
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

/** @param {Page} tab */
async function buttons(tab) {
  return (await axNodes(tab)).filter((n) => n.role === 'button');
}

test('shelf binding: a newer capture is refused by the open card, and a new card serves it', async ({
  page,
  context,
  server,
}) => {
  await capture(page, server, 900);

  // The card of capture A is open in a second tab.
  const tab = await context.newPage();
  await tab.goto(server.url('/shelf-editor.html'));
  await tab.bringToFront();
  await tab.click('#editor');
  await startShelf(tab);
  const tilesA = await shownScreenshots(tab);
  expect(tilesA, 'capture A has three screenshots or more').toBeGreaterThan(2);
  await waitForText(tab, FIRST_STATUS);

  // In the first tab the user captures another page: capture B, a different one.
  await capture(page, server, 500);
  const resultB = await waitForResult(context);

  // Back in the second tab: the card still shows A. The last number was never read into this
  // page, so the click asks the worker, and the worker refuses: nothing of B comes out.
  await tab.bringToFront();
  await pressCardButton(tab, `Copy screenshot ${tilesA}`);
  const message = await waitForText(tab, NEWER);
  expect(message).toMatch(/newer capture/);
  expect(await overlayHostCount(tab), 'the card stays open and shows why').toBe(1);
  // The capture is gone for this card: every number and Copy full image are off.
  await pollUntil(
    async () => {
      const all = await buttons(tab);
      const numbers = all.filter((n) => /screenshot \d+/i.test(n.name));
      const full = all.find((n) => n.name === 'Copy full image');
      return numbers.length === tilesA && numbers.every((n) => n.disabled) && full?.disabled === true;
    },
    { timeoutMs: 10_000, message: 'the numbers of the old card were not turned off' },
  );
  await waitForText(tab, new RegExp(`^${tilesA} AI screenshots from `));

  // The user presses the shortcut again: a new card, bound to capture B.
  await startShelf(tab);
  const tilesB = await shownScreenshots(tab);
  expect(tilesB).toBe(resultB.tilePlan.length);
  await waitForText(tab, FIRST_STATUS);
  await pressCardButton(tab, /^(Copy screenshot 1|Screenshot 1 is on the clipboard)$/);
  await waitForText(tab, /^Screenshot 1 is on the clipboard\. Press .+\.$/);
  await tab.click('#editor');
  await tab.keyboard.press(process.platform === 'darwin' ? 'Meta+V' : 'Control+V');
  const pasted = await pollUntil(
    async () => {
      const all = await tab.evaluate(() => /** @type {any} */ (window).__pastes);
      return all.length === 1 && all[0].base64 ? all[0] : null;
    },
    { timeoutMs: 10_000, message: 'the paste did not reach the editor' },
  );
  const image = decodePng(base64ToBytes(pasted.base64[0]));
  expect(describeImageDifference(image, await resultB.decodeTile(0)), 'the paste is screenshot 1 of capture B').toBe('');
});

test('shelf in a frame: the numbers copy, the user pastes into the frame, and the host page gets no paste', async ({
  page,
  context,
  server,
}) => {
  await capture(page, server, 900);
  const result = await waitForResult(context);

  const tab = await context.newPage();
  await tab.goto(server.url('/shelf-frame.html'));
  await tab.bringToFront();
  // The cursor goes into the editor inside the frame: for the host page, the active element is the
  // <iframe> element.
  const editor = tab.frameLocator('#frame').locator('#editor');
  await editor.click();
  expect(await tab.evaluate(() => document.activeElement?.tagName)).toBe('IFRAME');
  await startShelf(tab);
  const tiles = await shownScreenshots(tab);
  expect(tiles).toBeGreaterThan(1);
  await waitForText(tab, FIRST_STATUS);
  // The card names where a paste goes: into the frame, not into the page whose host it names.
  const host = new URL(server.url('/')).hostname;
  await waitForText(tab, `Into a frame on ${host}`);
  // Paste-to-advance starts off: the card cannot see a paste in the frame.
  expect(await switchChecked(tab), 'the switch "Load the next one after each paste"').toBe('false');

  /** The pastes that the editor in the frame got. */
  const framePastes = () => editor.evaluate(() => /** @type {any} */ (window).__pastes);
  const paste = process.platform === 'darwin' ? 'Meta+V' : 'Control+V';

  for (const n of [1, 2]) {
    await tab.bringToFront();
    await pressCardButton(tab, new RegExp(`^(Copy screenshot ${n}|Screenshot ${n} is on the clipboard)$`));
    await waitForAx(tab, 'button', `Screenshot ${n} is on the clipboard`);
    await editor.click();
    await waitForText(tab, `Into a frame on ${host}`);
    await tab.keyboard.press(paste);
    const got = await pollUntil(
      async () => {
        const all = await framePastes();
        return all.length === n && all[n - 1].base64 ? all[n - 1] : null;
      },
      { timeoutMs: 10_000, message: `paste ${n} did not reach the editor in the frame` },
    );
    expect(got.trusted, 'the user\'s own paste').toBe(true);
    const image = decodePng(base64ToBytes(got.base64[0]));
    expect(describeImageDifference(image, await result.decodeTile(n - 1)), `the paste is screenshot ${n}`).toBe('');
    // The card did not see that paste (it is inside the frame): the number stays "on the
    // clipboard", and the next one is not loaded by itself.
    await tab.waitForTimeout(700);
    await waitForAx(tab, 'button', `Screenshot ${n} is on the clipboard`);
  }
  expect(await tab.evaluate(() => /** @type {any} */ (window).__topPaste), 'the host page got no paste').toBe(0);
});
