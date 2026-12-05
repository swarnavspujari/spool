// @ts-check
/**
 * The capture page as the tray for desktop apps and terminals (docs/contracts.md section 6.2):
 * numbered chips with lasting state, digit keys and Space for "copy next", the full image with F,
 * the small window (`#<id>&window`), and the Save button.
 *
 * What these tests cannot show: "copy the next one when I come back". Playwright turns on focus
 * emulation for every page it drives, so a page never sees a real blur or focus. That behaviour is
 * checked by hand (or with a script that drives Chrome without attaching to the page) and by the
 * unit tests of src/result/tray-model.js.
 *
 * Save: until the offscreen document handles `offscreen/last-save`, it answers E_BAD_MESSAGE. The
 * page must then say that nothing was saved and keep the button. The Save test accepts both
 * builds and checks the matching behaviour for each.
 */
import { expect, findServiceWorker, test, waitForResult } from './fixtures.js';
import { readClipboardImage } from './driver.js';
import { captureChatAndFinish, describeImageDifference, waitForCopiedToast } from './post-capture.js';

/** @typedef {import('@playwright/test').Page} Page */

/**
 * The accessible names of the chips, in order.
 * @param {Page} page
 * @returns {Promise<string[]>}
 */
function chipNames(page) {
  return page.$$eval('#chips .chip', (chips) => chips.map((chip) => chip.getAttribute('aria-label') ?? ''));
}

/**
 * Waits until chip `n` (1-based) has this accessible name.
 * @param {Page} page
 * @param {number} n
 * @param {string} name
 */
async function waitForChip(page, n, name) {
  await expect(page.locator(`#chips .chip >> nth=${n - 1}`)).toHaveAttribute('aria-label', name, { timeout: 15_000 });
}

/**
 * Captures a long chat (several screenshots) and opens its capture page.
 * @param {Page} page
 * @param {import('@playwright/test').BrowserContext} context
 * @param {{ url: (path: string) => string }} server
 */
async function captureLong(page, context, server) {
  await captureChatAndFinish(page, server, { bands: 900 });
  await waitForCopiedToast(page);
  return waitForResult(context);
}

test('result-tray: digit keys copy that screenshot, Space the next one, F the full image', async ({
  page,
  context,
  server,
}) => {
  const result = await captureLong(page, context, server);
  const count = result.tilePlan.length;
  expect(count, 'a long capture has several screenshots').toBeGreaterThanOrEqual(3);
  const tab = result.page;

  expect(await chipNames(tab)).toEqual(Array.from({ length: count }, (_, i) => `Copy screenshot ${i + 1}`));
  await expect(tab.locator('#tray-line')).toHaveText('Press Space to copy screenshot 1.');

  // 2: screenshot 2 goes on the clipboard, and its chip says so.
  await tab.bringToFront();
  await tab.keyboard.press('2');
  await waitForChip(tab, 2, 'Screenshot 2 is on the clipboard');
  // "Copy the next one when I come back" is on by default, so the line promises that.
  await expect(tab.locator('#tray-line')).toHaveText(
    'Screenshot 2 is on the clipboard. Paste it; screenshot 3 is copied when you come back.',
  );
  // Turned off, the line says what Space does.
  await tab.locator('#return-switch').click();
  await expect(tab.locator('#tray-line')).toHaveText('Screenshot 2 is on the clipboard. Paste it, then press Space for 3.');
  await tab.locator('#return-switch').click();
  await tab.locator('#tray-line').click(); // the focus leaves the switch: Space is "next" again
  const second = await readClipboardImage(context, server);
  expect(describeImageDifference(second, await result.decodeTile(1)), 'the clipboard holds screenshot 2').toBe('');

  // Space: the next one. The chip before it keeps "copied"; one chip is on the clipboard.
  await tab.bringToFront();
  await tab.keyboard.press('Space');
  await waitForChip(tab, 3, 'Screenshot 3 is on the clipboard');
  const names = await chipNames(tab);
  expect(names[1]).toBe('Screenshot 2 copied');
  expect(names.filter((n) => n.endsWith('is on the clipboard'))).toHaveLength(1);
  const third = await readClipboardImage(context, server);
  expect(describeImageDifference(third, await result.decodeTile(2)), 'the clipboard holds screenshot 3').toBe('');
  await expect(tab).toHaveTitle(/^3 of \d+ · /);

  // A digit for a screenshot that does not exist does nothing.
  if (count < 9) {
    await tab.keyboard.press('9');
    await tab.waitForTimeout(300);
    expect((await chipNames(tab)).filter((n) => n.endsWith('is on the clipboard'))).toEqual(['Screenshot 3 is on the clipboard']);
  }

  // F: the full image; no chip is on the clipboard then.
  await tab.keyboard.press('f');
  await expect(tab.locator('#tray-line')).toHaveText(/^The full image is on the clipboard\./, { timeout: 30_000 });
  expect((await chipNames(tab)).filter((n) => n.endsWith('is on the clipboard'))).toHaveLength(0);
  const full = await readClipboardImage(context, server);
  expect(describeImageDifference(full, await result.decodeFull()), 'the clipboard holds the full image').toBe('');
});

test('result-tray: the small window has the chips, Save and no previews; Esc closes it', async ({
  page,
  context,
  server,
}) => {
  const result = await captureLong(page, context, server);
  const count = result.tilePlan.length;
  const sessionId = result.manifest.sessionId;
  const sw = await findServiceWorker(context);
  const opened = context.waitForEvent('page');
  await sw.evaluate(
    (hash) =>
      chrome.windows.create({
        url: chrome.runtime.getURL(`src/result/result.html#${hash}`),
        type: 'popup',
        width: 420,
        height: 560,
      }),
    `${sessionId}&window`,
  );
  const win = await opened;
  await win.waitForFunction(() => document.body.dataset['state'] === 'ready', null, { timeout: 60_000 });

  await expect(win).toHaveTitle(`Spool · ${count} screenshots`);
  await expect(win.locator('#summary')).toHaveText(new RegExp(`^${count} AI screenshots from `));
  await expect(win.locator('#tile-grid')).toBeHidden();
  await expect(win.locator('#tab-ai')).toBeHidden();
  await expect(win.locator('#save')).toBeVisible();
  // "Saved" when Done saved the capture (a build where Done still saves by default).
  await expect(win.locator('#save-label')).toHaveText(/^(Save to Downloads|Saved)$/);
  await expect(win.locator('#open-full')).toBeVisible();
  await expect(win.locator('#copy-on-return')).toBeAttached();
  // The first chip has the focus: Space copies screenshot 1.
  expect(await win.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Copy screenshot 1');

  await win.keyboard.press('Space');
  await waitForChip(win, 1, 'Screenshot 1 is on the clipboard');
  await expect(win).toHaveTitle(`Spool · 1 of ${count}`);
  // The focus moved to the next chip, so the focus ring shows what Space does next.
  expect(await win.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Copy screenshot 2');
  await win.keyboard.press('Space');
  await waitForChip(win, 2, 'Screenshot 2 is on the clipboard');
  await expect(win).toHaveTitle(`Spool · 2 of ${count}`);

  const closed = win.waitForEvent('close');
  await win.keyboard.press('Escape');
  await closed;
});

/**
 * The Save button of one screenshot: the same route as Save with its index. Its outcome goes to
 * the status line, and the main button keeps its state. Without a handler for
 * `offscreen/last-save` (E_BAD_MESSAGE) the page says it did not save.
 * @param {Page} tab
 */
async function saveOneScreenshot(tab) {
  const mainLabel = await tab.locator('#save-label').textContent();
  await tab.getByRole('button', { name: 'Save screenshot 2' }).click();
  await expect(tab.locator('#status')).toHaveText(
    /^(Saved screenshot 2 in Downloads › .+\.|Could not save screenshot 2\. Try again\.)$/,
    { timeout: 60_000 },
  );
  await expect(tab.locator('#save-label')).toHaveText(mainLabel ?? '');
}

test('result-tray: the save flag focuses Save, and Save without a folder goes to Downloads', async ({
  page,
  context,
  server,
}) => {
  const result = await captureLong(page, context, server);
  const base = result.page.url().split('#')[0];
  // A new tab: a hash change alone would not load the page again.
  const tab = await context.newPage();
  await tab.goto(`${base}#${result.manifest.sessionId}&save`);
  await tab.waitForFunction(() => document.body.dataset['state'] === 'ready', null, { timeout: 60_000 });
  const note = tab.locator('#save-note');

  if ((await tab.locator('#save-label').textContent()) === 'Saved') {
    // A build where Done still saves by default: the capture opens as saved. Save is disabled
    // (it cannot take the focus), and S sends nothing.
    await expect(note).toHaveText(/^Saved \d+ files in Downloads › .+\.$/);
    await expect(tab.locator('#save')).toBeDisabled();
    expect(await tab.evaluate(() => document.activeElement?.id)).not.toBe('save');
    const before = await note.textContent();
    await tab.keyboard.press('s');
    await tab.waitForTimeout(500);
    await expect(note).toHaveText(before ?? '');
    await saveOneScreenshot(tab);
    return;
  }

  expect(await tab.evaluate(() => document.activeElement?.id)).toBe('save');
  await expect(note).toHaveText('One click saves this capture to Downloads.');
  await expect(tab.locator('#save-label')).toHaveText('Save to Downloads');

  await tab.keyboard.press('Enter');
  await expect(note).toHaveText(/^(Saved \d+ files in Downloads › .+\.|Could not save the files\. Try again\.)$/, {
    timeout: 60_000,
  });
  const text = (await note.textContent()) ?? '';
  if (text.startsWith('Saved')) {
    // The offscreen document saved: the button reads Saved, and S sends nothing more.
    await expect(tab.locator('#save-label')).toHaveText('Saved');
    await expect(tab.locator('#save')).toBeDisabled();
    await expect(tab.locator('#show-folder')).toBeVisible();
    await tab.keyboard.press('s');
    await tab.waitForTimeout(500);
    await expect(note).toHaveText(text);
  } else {
    // This build has no handler for offscreen/last-save yet (E_BAD_MESSAGE): not saved, try again.
    await expect(tab.locator('#save')).toBeEnabled();
    await expect(tab.locator('#save-label')).toHaveText('Save to Downloads');
  }
  await saveOneScreenshot(tab);
});
