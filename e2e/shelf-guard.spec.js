// @ts-check
/**
 * The guard of the card of the last capture against a hostile page, in the real browser
 * (docs/threat-model.md, "The card guard"; the review findings S1 and S2):
 *
 *  - S1: a page that shrinks the card with a CSS `zoom` on <html> (and undoes it for its own
 *    body) keeps IntersectionObserver v2 saying "visible". The card checks its own size: a click on
 *    the shrunk card, or on one blown up by a zoom of 2, brings no screenshot into the page and
 *    writes nothing. When the page lets go, the card works again after its wait.
 *  - S1: a page that registers the custom properties of the card (`CSS.registerProperty` with a
 *    syntax that our values do not match) cannot turn the card transparent: the card has none.
 *  - The browser's own page zoom (Ctrl and +) is not a CSS zoom: the card works at 125 % and 80 %.
 *  - S2: a page that may read the clipboard (the user granted it `clipboard-read`) and polls it
 *    gets nothing from a card that the user only opened. Only the click on a number shares a
 *    screenshot with it, which is the residual risk that docs/threat-model.md describes.
 *  - Keyboard: Tab reaches number 1, Enter copies it, and the focus goes back to the composer, so
 *    the next key (the paste) goes there.
 *
 * The command is started through the test hook of the service worker (a real shortcut is a browser
 * feature that a test cannot press).
 */
import { expect, findServiceWorker, startShelf, test, waitForResult, workerCounts } from './fixtures.js';
import { overlayHostCount, pressCardButton, shownScreenshots, waitForAx, waitForText } from './driver.js';
import { captureChatAndFinish, describeImageDifference, rgbaOf } from './post-capture.js';
import { base64ToBytes, pollUntil } from './util.js';
import { decodePng } from '../test/helpers/png-decode.js';

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('@playwright/test').BrowserContext} BrowserContext */

const COVERED = 'Something on this page covers Spool. Click again in a moment.';
const PASTE_KEY = process.platform === 'darwin' ? '⌘V' : 'Ctrl+V';
const PASTE_PRESS = process.platform === 'darwin' ? 'Meta+V' : 'Control+V';
/** @param {number} n */
const onClipboard = (n) => `Screenshot ${n} is on the clipboard. Press ${PASTE_KEY}.`;

/**
 * Closes the card of a page with its close button.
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
 * Makes a capture of several AI screenshots in `page` and closes the toast.
 * @param {Page} page
 * @param {{ url: (path: string) => string }} server
 */
async function makeLongCapture(page, server) {
  await captureChatAndFinish(page, server, { bands: 900, auto: true });
  await waitForText(page, /^Screenshot 1 of \d+ is on your clipboard$/, 60_000);
  await closeCard(page);
}

/**
 * A second tab with the composer and the cursor in it. `prepare` runs in the page before the card
 * opens (the hostile part).
 * @param {BrowserContext} context
 * @param {{ url: (path: string) => string }} server
 * @param {(tab: Page) => Promise<void>} [prepare]
 */
async function openCard(context, server, prepare) {
  const tab = await context.newPage();
  await tab.goto(server.url('/shelf-editor.html'));
  await tab.bringToFront();
  if (prepare) await prepare(tab);
  await tab.click('#editor');
  await startShelf(tab);
  await shownScreenshots(tab);
  return tab;
}

/**
 * @param {BrowserContext} context
 * @returns {Promise<{ get: number, fallback: number }>} How often the worker served a screenshot to
 *   a card, and wrote one for it.
 */
async function servedToCards(context) {
  const counts = await workerCounts(context);
  return {
    get: counts['in page/shelf-get'] ?? 0,
    fallback: counts['in page/shelf-clipboard-fallback'] ?? 0,
  };
}

/** @param {Page} tab @returns {Promise<string[]>} */
async function statusTexts(tab) {
  const cdp = await tab.context().newCDPSession(tab);
  try {
    await cdp.send('Accessibility.enable');
    const { nodes } = await cdp.send('Accessibility.getFullAXTree');
    return nodes.filter((n) => n.role?.value === 'StaticText').map((n) => String(n.name?.value ?? ''));
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

/**
 * The name of the node that has the keyboard focus, from the accessibility tree (the page itself
 * sees only the host of the card).
 * @param {Page} tab
 */
async function focusedName(tab) {
  const cdp = await tab.context().newCDPSession(tab);
  try {
    await cdp.send('Accessibility.enable');
    const { nodes } = await cdp.send('Accessibility.getFullAXTree');
    // The page itself (the root node) reports the focus too: the button is the one asked about.
    const node = nodes.find(
      (n) =>
        n.role?.value === 'button' &&
        (n.properties ?? []).some((p) => p.name === 'focused' && p.value?.value === true),
    );
    return String(node?.name?.value ?? '');
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

for (const [name, css] of [
  ['shrinks the card to a tenth', 'html { zoom: 0.1 } body { zoom: 10 }'],
  ['blows the card up to twice its size', 'html { zoom: 2 } body { zoom: 0.5 }'],
]) {
  test(`shelf guard: a page that ${name} with a CSS zoom gets no click through, and the card works when it lets go`, async ({
    page,
    context,
    server,
  }) => {
    await makeLongCapture(page, server);
    const result = await waitForResult(context);
    const tab = await openCard(context, server, async (t) => {
      await t.addStyleTag({ content: css });
      await t.evaluate(() => {
        /** @type {any} */ (window).__zoomStyle = document.querySelector('style:last-of-type');
      });
    });

    // The browser says the card is visible, but it is not at its size: no "Click 1 to start."
    await tab.waitForTimeout(1500);
    expect(await statusTexts(tab), 'the card does not ask for a click').not.toContain('Click 1 to start.');

    // The page asks the user to click where number 1 is.
    await pressCardButton(tab, 'Copy screenshot 1');
    await waitForText(tab, COVERED);
    await tab.waitForTimeout(800);
    expect(await servedToCards(context), 'no screenshot came into the page, nothing was written').toEqual({
      get: 0,
      fallback: 0,
    });
    await waitForAx(tab, 'button', 'Copy screenshot 1');

    // The page lets go: the card is at its size again, waits, asks, and a click copies.
    await tab.evaluate(() => /** @type {any} */ (window).__zoomStyle.remove());
    await waitForText(tab, 'Click 1 to start.');
    await pressCardButton(tab, 'Copy screenshot 1');
    await waitForText(tab, onClipboard(1));
    expect((await servedToCards(context)).get).toBeGreaterThan(0);
    await tab.click('#editor');
    await tab.keyboard.press(PASTE_PRESS);
    const pasted = await pollUntil(
      async () => {
        const all = await tab.evaluate(() => /** @type {any} */ (window).__pastes);
        return all.length === 1 && all[0].base64 ? all[0] : null;
      },
      { timeoutMs: 10_000, message: 'the paste did not reach the editor' },
    );
    const image = decodePng(base64ToBytes(pasted.base64[0]));
    expect(describeImageDifference(image, await result.decodeTile(0)), 'the paste is screenshot 1').toBe('');
  });
}

test('shelf guard: a page that registers the custom properties of the card cannot make it transparent', async ({
  page,
  context,
  server,
}) => {
  await makeLongCapture(page, server);
  const tab = await openCard(context, server, async (t) => {
    // With a syntax that the card's colours do not match, each value would fall back to its
    // initial value: a transparent background and black words, while IntersectionObserver v2
    // still reports the card as visible.
    await t.evaluate(() => {
      for (const name of ['--graphite', '--text', '--muted', '--raised', '--line', '--raised-line', '--accent']) {
        CSS.registerProperty({ name, syntax: '<length>', inherits: false, initialValue: '0px' });
      }
    });
  });
  await waitForText(tab, 'Load the next one after each paste');
  await tab.waitForTimeout(600); // the card has moved in (250 ms)
  // A pixel inside the card, in its padding at the lower left: the colour of the card.
  const box = await tab.evaluate(() => ({
    w: document.documentElement.clientWidth,
    h: document.documentElement.clientHeight,
  }));
  const png = await tab.screenshot({ clip: { x: box.w - 16 - 360 + 5, y: box.h - 16 - 6, width: 2, height: 2 } });
  const [r, g, b] = [...rgbaOf(decodePng(new Uint8Array(png))).subarray(0, 3)];
  const off = Math.max(Math.abs(Number(r) - 28), Math.abs(Number(g) - 29), Math.abs(Number(b) - 32));
  expect(off, `the background of the card is still #1C1D20, not the page (got ${r}, ${g}, ${b})`).toBeLessThanOrEqual(2);
});

test('shelf guard: the page zoom of the browser (Ctrl and +) is not a CSS zoom: the card works at 125 % and 80 %', async ({
  page,
  context,
  server,
}) => {
  await makeLongCapture(page, server);
  const sw = await findServiceWorker(context);
  for (const zoom of [1.25, 0.8]) {
    const tab = await context.newPage();
    await tab.goto(server.url('/shelf-editor.html'));
    await tab.bringToFront();
    await sw.evaluate(async (factor) => {
      const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      await chrome.tabs.setZoom(/** @type {number} */ (active?.id), factor);
    }, zoom);
    await pollUntil(async () => Math.abs((await tab.evaluate(() => devicePixelRatio)) - zoom) < 0.01, {
      timeoutMs: 5000,
      message: `the page zoom did not become ${zoom}`,
    });
    await tab.click('#editor');
    await startShelf(tab);
    await shownScreenshots(tab);
    await waitForText(tab, 'Click 1 to start.');
    await pressCardButton(tab, 'Copy screenshot 1');
    await waitForText(tab, onClipboard(1));
    await tab.close();
  }
});

test('shelf guard: a page that may read the clipboard gets nothing from a card that the user only opened', async ({
  page,
  context,
  server,
}) => {
  await makeLongCapture(page, server);
  const result = await waitForResult(context);
  const origin = new URL(server.url('/')).origin;
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });

  const tab = await context.newPage();
  await tab.goto(server.url('/shelf-editor.html'));
  await tab.bringToFront();
  // The clipboard holds text of the user's, not screenshot 1 of the toast's copy at the finish.
  await tab.evaluate(() => navigator.clipboard.writeText('my own text'));
  // The hostile page polls the clipboard for an image.
  await tab.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.__stolen = null;
    setInterval(async () => {
      if (w.__stolen || !document.hasFocus()) return;
      try {
        for (const item of await navigator.clipboard.read()) {
          if (!item.types.includes('image/png')) continue;
          const bytes = new Uint8Array(await (await item.getType('image/png')).arrayBuffer());
          let text = '';
          for (const b of bytes) text += String.fromCharCode(b);
          w.__stolen = btoa(text);
        }
      } catch {
        // No focus at this moment: try again.
      }
    }, 150);
  });
  await tab.click('#editor');
  await startShelf(tab);
  await shownScreenshots(tab);
  await waitForText(tab, 'Click 1 to start.');
  await tab.waitForTimeout(3000);
  expect(await tab.evaluate(() => /** @type {any} */ (window).__stolen), 'the page read no image').toBeNull();
  expect(await servedToCards(context), 'no screenshot came into the page, and the worker wrote none').toEqual({
    get: 0,
    fallback: 0,
  });

  // The click on 1 is the user's consent to share this capture with this page: from now on the
  // page can read what the card puts on the clipboard (docs/threat-model.md, residual risk).
  await pressCardButton(tab, 'Copy screenshot 1');
  await waitForText(tab, onClipboard(1));
  const stolen = await pollUntil(async () => tab.evaluate(() => /** @type {any} */ (window).__stolen), {
    timeoutMs: 10_000,
    message: 'the page read nothing after the click',
  });
  const image = decodePng(base64ToBytes(stolen));
  expect(describeImageDifference(image, await result.decodeTile(0)), 'after the click: screenshot 1').toBe('');
});

test('shelf guard: Tab reaches number 1, Enter copies it, and the focus goes back to the composer for the paste', async ({
  page,
  context,
  server,
}) => {
  await makeLongCapture(page, server);
  const result = await waitForResult(context);
  const tab = await openCard(context, server);
  await waitForText(tab, 'Click 1 to start.');
  expect(await tab.evaluate(() => document.activeElement?.id), 'the card took no focus').toBe('editor');

  await pollUntil(
    async () => {
      if ((await focusedName(tab)) === 'Copy screenshot 1') return true;
      await tab.keyboard.press('Tab');
      return false;
    },
    { timeoutMs: 10_000, intervalMs: 100, message: 'Tab did not reach number 1' },
  );
  await tab.keyboard.press('Enter');
  await waitForText(tab, onClipboard(1));
  await pollUntil(async () => (await tab.evaluate(() => document.activeElement?.id)) === 'editor', {
    timeoutMs: 5000,
    message: 'the focus did not go back to the composer',
  });
  await tab.keyboard.press(PASTE_PRESS);
  const pasted = await pollUntil(
    async () => {
      const all = await tab.evaluate(() => /** @type {any} */ (window).__pastes);
      return all.length === 1 && all[0].base64 ? all[0] : null;
    },
    { timeoutMs: 10_000, message: 'the paste did not reach the composer' },
  );
  const image = decodePng(base64ToBytes(pasted.base64[0]));
  expect(describeImageDifference(image, await result.decodeTile(0)), 'the paste is screenshot 1').toBe('');
  await waitForText(tab, onClipboard(2));
});
