// @ts-check
/**
 * Where Spool says no with the "!" badge on its button: pages where extensions cannot run, and the
 * insert key (Alt+Shift+V) in a tab where a capture runs.
 */
import { expect, findServiceWorker, startCapture, startShelf, test } from './fixtures.js';
import { overlayHostCount, waitForOverlay } from './driver.js';
import { pollUntil } from './util.js';

/** Pages where extensions cannot run: the extension must refuse them with a "!" badge. */
const RESTRICTED_URLS = ['about:blank', 'chrome://version/'];

for (const url of RESTRICTED_URLS) {
  test(`restricted-page: ${url} gets the "!" badge, no overlay, no crash`, async ({ page, context }) => {
    await page.goto(url);
    await startCapture(page); // Must not throw: the starter reports failures with the badge.

    const sw = await findServiceWorker(context);
    const tabId = await sw.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      return tab?.id ?? -1;
    });
    expect(tabId, 'active tab id').toBeGreaterThanOrEqual(0);

    // The badge shows for 4 s; startCapture returned after it was set.
    await pollUntil(
      async () =>
        (await sw.evaluate((id) => chrome.action.getBadgeText({ tabId: id }), tabId)) === '!',
      { timeoutMs: 3000, message: 'the "!" badge was not set on the tab' },
    );

    // Nothing was injected and nothing crashed.
    expect(await overlayHostCount(page), 'overlay host count').toBe(0);
    expect(await page.evaluate(() => 1 + 1), 'the page still runs scripts').toBe(2);
    expect(await sw.evaluate(() => 1 + 1), 'the service worker still answers').toBe(2);
    expect(context.pages(), 'no extra tab was opened').toHaveLength(1);
  });
}

test('the insert key during a capture shows the badge, and the capture goes on', async ({ page, context, server }) => {
  await page.goto(server.url('/chat-inner.html?bands=100'));
  await startCapture(page);
  await waitForOverlay(page);
  const sw = await findServiceWorker(context);
  const tabId = await sw.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    return tab?.id ?? -1;
  });

  await startShelf(page); // Alt+Shift+V in the same tab.
  const flag = await sw.evaluate(async (id) => ({
    text: await chrome.action.getBadgeText({ tabId: id }),
    title: await chrome.action.getTitle({ tabId: id }),
  }), tabId);
  expect(flag).toEqual({ text: '!', title: 'Finish or cancel the capture in this tab first.' });
  // The capture is untouched: its overlay is still there, and no token was registered.
  expect(await overlayHostCount(page)).toBeGreaterThan(0);
  const grants = await sw.evaluate(
    () => globalThis.__spoolTest.events.filter((e) => e.type === 'offscreen/shelf-grant').length,
  );
  expect(grants).toBe(0);
});
