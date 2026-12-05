// @ts-check
/**
 * The Options page in a real browser (docs/contracts.md section 6.3): the groups, a control for
 * every setting, the two "A save includes" boxes, the Shortcut group with the keys that the
 * browser has now, the welcome page (the flow and the two keys, no folder button), the addresses
 * #save, #setup and #reconnect, and each state of the folder block.
 *
 * What is a stand-in. The folder window and the permission prompt of the browser cannot be driven
 * from a test. The spec replaces `showDirectoryPicker` with a function that returns a folder of the
 * origin private file system, and `queryPermission` / `requestPermission` of the handles with
 * functions that answer what the case needs. Everything else is the real page: IndexedDB keeps the
 * handle, and the page reads it again. What Chrome really shows (the three-button prompt, a grant
 * that lapses) is a manual check.
 */
import { DEFAULT_SETTINGS } from '../src/shared/settings.js';
import { expect, test } from './fixtures.js';

/** @typedef {import('@playwright/test').Page} Page */

/**
 * Opens the Options page of the test build and waits until the shortcuts are read.
 * @param {import('@playwright/test').BrowserContext} context
 * @param {import('@playwright/test').Worker} serviceWorker
 * @param {string} [hash]
 */
async function openOptions(context, serviceWorker, hash = '') {
  const page = await context.newPage();
  const extensionId = new URL(serviceWorker.url()).host;
  await page.goto(`chrome-extension://${extensionId}/src/options/options.html${hash}`);
  await expect(page.locator('#settings-form')).toHaveAttribute('aria-busy', 'false');
  const welcome = hash === '#welcome';
  await expect(page.locator('body')).toHaveAttribute('data-view', welcome ? 'welcome' : 'settings');
  if (!welcome) {
    await expect(page.locator('#shortcut-start')).not.toHaveText('Loading…');
    await expect(page.locator('#shortcut-insert')).not.toHaveText('Loading…');
  }
  return page;
}

/**
 * Replaces `showDirectoryPicker`: it gives a folder of the origin private file system.
 * @param {Page} page
 * @param {string} [name]
 */
async function stubPicker(page, name = 'Pictures') {
  await page.evaluate((folder) => {
    const g = /** @type {any} */ (globalThis);
    g.showDirectoryPicker = async () => {
      const root = await navigator.storage.getDirectory();
      return root.getDirectoryHandle(folder, { create: true });
    };
  }, name);
}

/**
 * Makes every directory handle of the page answer `queryPermission` with `state`, and
 * `requestPermission` with `request`: a state, or the name of a DOMException to throw.
 * @param {Page} page
 * @param {string} state
 * @param {string} request
 */
async function stubPermission(page, state, request) {
  await page.evaluate(
    ({ query, ask }) => {
      const proto = /** @type {any} */ (globalThis).FileSystemHandle.prototype;
      Object.defineProperty(proto, 'queryPermission', {
        configurable: true,
        value: async () => query,
      });
      Object.defineProperty(proto, 'requestPermission', {
        configurable: true,
        value: async () => {
          if (/Error$/.test(ask)) throw new DOMException('A test refused it.', ask);
          return ask;
        },
      });
    },
    { query: state, ask: request },
  );
}

/** Tells the page that it has the focus again: it reads the folder and the shortcuts again. @param {Page} page */
async function refocus(page) {
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
}

const folderText = (/** @type {Page} */ page) => page.locator('#folder-name');

test('options: the Shortcut group shows both commands with the keys of the browser', async ({
  context,
  serviceWorker,
}) => {
  const commands = await serviceWorker.evaluate(async () =>
    (await chrome.commands.getAll()).map((c) => ({ name: c.name, shortcut: c.shortcut ?? '' })),
  );
  const keyOf = (/** @type {string} */ name) => commands.find((c) => c.name === name)?.shortcut ?? '';
  const page = await openOptions(context, serviceWorker);

  // One row for each command. A key shows as keycaps with "+", no key shows "Not set".
  for (const [id, command] of [
    ['shortcut-start', 'start-capture'],
    ['shortcut-insert', 'insert-capture'],
  ]) {
    const key = keyOf(String(command));
    const row = page.locator(`#${id}`);
    if (key === '') {
      await expect(row).toHaveText('Not set');
    } else {
      const caps = key.split('+').map((part) => part.trim());
      await expect(row.locator('kbd')).toHaveText(caps);
      await expect(row).toHaveText(caps.join('+'));
    }
  }
  await expect(page.getByText('Start Spool', { exact: true })).toBeVisible();
  await expect(page.getByText('Paste last capture', { exact: true })).toBeVisible();
  await expect(page.getByText('Insert last capture')).toHaveCount(0);
  await page.close();
});

test('options: the groups are Capture, Screenshots and Saving, and every setting has a control', async ({
  context,
  serviceWorker,
}) => {
  const page = await openOptions(context, serviceWorker);
  await expect(page.locator('h2.group-title')).toHaveText([
    'Capture',
    'Screenshots',
    'Saving',
    'Shortcut',
  ]);
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    // A list, a switch or a text field has the id; the two cards have radios of this name.
    const control = page.locator(`#field-${key}, input[name="field-${key}"]`);
    await expect(control.first(), key).toBeAttached();
  }
  // The new switches say what they do in the words of the owner.
  await expect(page.getByLabel('Copy screenshot 1 when you finish')).toBeChecked();
  await expect(page.getByLabel('Save every capture')).not.toBeChecked();
  await expect(page.getByLabel('A save includes the AI screenshots')).toBeChecked();
  await expect(page.getByLabel('A save includes the full image')).toBeChecked();
  await page.close();
});

test('options: a save always includes something, and a save keeps every setting', async ({
  context,
  serviceWorker,
}) => {
  const page = await openOptions(context, serviceWorker);
  const tiles = page.getByLabel('A save includes the AI screenshots');
  const full = page.getByLabel('A save includes the full image');
  // Unticking the last box that is on ticks the other one.
  await tiles.uncheck();
  await expect(full).toBeChecked();
  await full.uncheck();
  await expect(tiles).toBeChecked();
  await expect(full).not.toBeChecked();
  await tiles.check();
  await full.check();

  // The user edits Settings, and the capture page turns a setting off while this tab stays open.
  // The form follows the change and keeps the edit; the save must not undo the change.
  await page.getByLabel('Save every capture').check();
  await serviceWorker.evaluate(async () => {
    const got = await chrome.storage.sync.get('settings');
    await chrome.storage.sync.set({
      settings: { ...(got['settings'] ?? {}), copyOnFocus: false, pasteAdvance: false },
    });
  });
  await expect(page.getByLabel('Copy the next one when I come back')).not.toBeChecked();
  await expect(page.getByLabel('Load the next one after each paste')).not.toBeChecked();
  await expect(page.getByLabel('Save every capture')).toBeChecked();
  await expect(page.locator('#discard')).toBeEnabled();
  await page.locator('#save-settings').click();
  await expect(page.locator('#status')).toContainText('Settings saved.');
  const stored = /** @type {Record<string, unknown>} */ (
    await serviceWorker.evaluate(async () => (await chrome.storage.sync.get('settings'))['settings'])
  );
  expect(stored['copyOnFocus']).toBe(false);
  expect(stored['pasteAdvance']).toBe(false);
  expect(stored['autoSave']).toBe(true);
  expect(Boolean(stored['saveTiles'] || stored['saveFull'])).toBe(true);
  await page.close();
});

test('options: the welcome page teaches the two keys and does not ask for a folder', async ({
  context,
  serviceWorker,
}) => {
  const commands = await serviceWorker.evaluate(async () =>
    (await chrome.commands.getAll()).map((c) => ({ name: c.name, shortcut: c.shortcut ?? '' })),
  );
  const keyOf = (/** @type {string} */ name) => commands.find((c) => c.name === name)?.shortcut ?? '';
  const page = await openOptions(context, serviceWorker, '#welcome');
  await expect(page.locator('#welcome-heading')).toHaveText('Welcome to Spool');
  const steps = page.locator('#welcome-steps li');
  await expect(steps).toHaveCount(3);
  await expect(steps.nth(1)).toHaveText('Press Copy. Screenshot 1 is on your clipboard.');
  await expect(steps.nth(2)).toHaveText('Paste it in your chat.');
  // The keys are the ones that the browser has, not a guess.
  const start = keyOf('start-capture');
  const insert = keyOf('insert-capture');
  if (start !== '') await expect(steps.nth(0)).toContainText(`Press ${start} and choose the area.`);
  if (insert !== '') {
    await expect(page.locator('#welcome-rest')).toHaveText(
      `For the rest, press ${insert} there, click 1, then paste once per screenshot.`,
    );
  }
  // Nothing about folders, and no "You're set", except one quiet line that leads to Settings.
  const welcome = page.locator('#welcome');
  await expect(welcome).not.toContainText(/You're set|saved as files|Keep using Downloads/);
  await expect(welcome.getByRole('button')).toHaveCount(1);
  await expect(welcome.locator('p', { hasText: 'Want files as well?' })).toHaveText(
    'Want files as well? Choose a folder in Settings.',
  );
  // The link opens the folder block of the settings.
  await welcome.getByRole('button', { name: 'Choose a folder in Settings.' }).click();
  await expect(page.locator('body')).toHaveAttribute('data-view', 'settings');
  await expect(page).toHaveURL(/#save$/);
  await expect(folderText(page)).toBeVisible();
  await page.close();
});

test('options: #save, #setup and #reconnect land on the folder block of the settings', async ({
  context,
  serviceWorker,
}) => {
  for (const hash of ['#save', '#setup', '#reconnect']) {
    const page = await openOptions(context, serviceWorker, hash);
    await expect(page.locator('#welcome')).toBeHidden();
    await expect(folderText(page)).toHaveText('Save writes to Downloads › Spool.');
    await expect(folderText(page)).toBeInViewport();
    // The keyboard lands on the button that fixes the state.
    await expect(page.locator('#folder-primary')).toBeFocused();
    await page.close();
  }
});

test('options: the buttons say what they change', async ({ context, serviceWorker }) => {
  const page = await openOptions(context, serviceWorker);
  // Two shortcut rows: two buttons with the same name. The row says which one it is.
  const changeShortcut = page.getByRole('button', { name: 'Change shortcut' });
  await expect(changeShortcut).toHaveCount(2);
  await expect(changeShortcut.nth(0)).toHaveAccessibleDescription('Start Spool');
  await expect(changeShortcut.nth(1)).toHaveAccessibleDescription('Paste last capture');
  // No folder is chosen in a new profile: one button picks it, and nothing else is offered.
  await expect(folderText(page)).toHaveText('Save writes to Downloads › Spool.');
  await expect(page.getByRole('button', { name: 'Choose a folder' })).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Change folder' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Use Downloads instead' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Change', exact: true })).toHaveCount(0);
  await page.close();
});

test('options: each state of the folder says what Chrome will do', async ({
  context,
  serviceWorker,
}) => {
  const page = await openOptions(context, serviceWorker);
  await stubPicker(page, 'Pictures');

  // Chosen, and Chrome allows it now.
  await page.getByRole('button', { name: 'Choose a folder' }).click();
  await expect(page.locator('#status')).toHaveText(
    'Saves go to Pictures › Screenshots. Chrome may ask once more when you save.',
  );
  await expect(folderText(page)).toHaveText('Pictures › Screenshots · ready');
  await expect(page.locator('#folder-primary')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Change folder' })).toBeVisible();

  // Chrome asks again: the text says when, and Allow now is the one button that fixes it.
  await stubPermission(page, 'prompt', 'SecurityError');
  await refocus(page);
  await expect(folderText(page)).toHaveText(
    "Pictures › Screenshots · Chrome asks again after you close Spool's tabs or restart the browser.",
  );
  await expect(page.locator('#folder-note')).toHaveText(
    "If Chrome offers 'Allow on every visit', choose it. Then saving never asks again.",
  );
  const allow = page.getByRole('button', { name: 'Allow now' });
  await expect(allow).toBeVisible();

  // A prompt that was not shown: the page says so, and the state stays.
  await allow.click();
  await expect(page.locator('#status')).toHaveText("Chrome didn't show the prompt. Click again.");
  await expect(folderText(page)).toContainText('Chrome asks again');

  // The user closes the prompt: nothing is allowed, and the page does not say that it is.
  await stubPermission(page, 'prompt', 'prompt');
  await allow.click();
  await expect(page.locator('#status')).toHaveText(
    'Not allowed. Spool will not save to Pictures › Screenshots until you allow it.',
  );

  // The user allows it.
  await stubPermission(page, 'prompt', 'granted');
  await allow.click();
  await expect(page.locator('#status')).toHaveText(
    'Chrome allows saving to Pictures › Screenshots for now.',
  );

  // Chrome refuses the folder: not "Folder not found".
  await stubPermission(page, 'denied', 'denied');
  await refocus(page);
  await expect(folderText(page)).toHaveText(
    'Pictures › Screenshots · Chrome is blocking this folder. Choose it again.',
  );
  await expect(page.locator('body')).not.toContainText('Folder not found');
  await expect(page.getByRole('button', { name: 'Choose a folder' })).toBeVisible();

  // The folder is gone while Chrome still allows its path.
  await stubPermission(page, 'granted', 'granted');
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry('Pictures', { recursive: true });
  });
  await refocus(page);
  await expect(folderText(page)).toHaveText(
    'Pictures › Screenshots · This folder is missing. Choose another.',
  );

  // Use Downloads instead clears the folder.
  await page.getByRole('button', { name: 'Use Downloads instead' }).click();
  await expect(folderText(page)).toHaveText('Save writes to Downloads › Spool.');
  await expect(page.locator('#status')).toHaveText('Save writes to Downloads.');
  await page.close();
});

test('options: an empty folder name says what Spool used, as a plain sentence', async ({
  context,
  serviceWorker,
}) => {
  const page = await openOptions(context, serviceWorker);
  await page.locator('#field-folderName').fill('');
  await page.locator('#save-settings').click();
  await expect(page.locator('#status')).toHaveText(
    'Settings saved. The folder name was empty, so Spool used "Spool".',
  );
  await expect(page.locator('#field-folderName')).toHaveValue('Spool');
  await page.close();
});
