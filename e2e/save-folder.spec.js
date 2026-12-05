// @ts-check
/**
 * Where the files go, in a real browser (docs/contracts.md 6.3, 7.3, 7.5, 7.10, section 8), in
 * version 2 "copy-first": nothing is written unless the user presses Save or turns auto-save on;
 * Save writes to the chosen folder when there is one and to Downloads › Spool only when there is
 * none; a chosen folder that cannot be written is "Not saved" plus one click on the capture page,
 * never a silent copy in Downloads; and a capture belongs to the document of the page that made it.
 *
 * Also here: the welcome page that opens on install, and the folder block of Settings (the folder
 * window, the Screenshots folder, a folder that is gone), with the effect on the file system.
 * options.spec.js covers the words of every state of the folder block.
 *
 * `page/*` messages are sent from the isolated world of the page (`chrome.scripting` in the test
 * build), so the worker sees the real sender: tab, URL and `documentId`. Where a test is about
 * what the user sees, it presses the buttons of the toast and of the capture page instead.
 *
 * What is a stand-in, and why. The folder window of the operating system and the browser prompt
 * for write access cannot be driven from a test. The spec replaces `showDirectoryPicker` on the
 * extension page with a function that returns a folder of the origin private file system (the one
 * real `FileSystemDirectoryHandle` that a test can make), called "Pictures". Everything after the
 * pick is the real code: IndexedDB keeps the handle, the offscreen document reads it, makes
 * `Screenshots` and writes the files. A folder of the origin private file system is always
 * writable, so the test of a folder that needs permission makes `queryPermission` answer "prompt"
 * in the offscreen document (through the DevTools protocol) and `requestPermission` answer
 * "granted" on the capture page, as Chrome does after the user's one click. A real folder on disk,
 * the real prompt, "Allow on every visit" and a permission that lapses are manual checks.
 *
 * The test build holds back `runtime.onInstalled` (see e2e/build-extension.mjs), so a test does not
 * get a welcome tab that it did not ask for. One spec builds the extension without that hold and
 * sees the real install.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { buildExtension } from './build-extension.mjs';
import { CdpClient, findOffscreenTarget } from './cdp.js';
import { beginCapture, clickSelect, pressCardButton, scrollState, waitForAx, waitForText } from './driver.js';
import {
  expect,
  findServiceWorker,
  launchExtensionContext,
  recordDownloads,
  savedDownloads,
  test,
  waitForResult,
} from './fixtures.js';
import { captureChatAndFinish, changeSettings, savedFileProblems, waitForCopiedToast } from './post-capture.js';
import { savePathProblems } from './save-check.js';
import { PANEL, panelBox, panelClickPoint } from './scenarios.js';
import { pollUntil } from './util.js';
import { MSG, makeMessage } from '../src/shared/protocol.js';

/** The title of the fixture page chat-inner.html: it is in the names of the saved files. */
const PAGE_TITLE = 'Chat with an inner scroller';

/** What `summary.save` is when nothing was written. */
const NOT_SAVED = { location: 'none', label: 'Not saved', files: 0, needsPermission: false };

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('@playwright/test').BrowserContext} BrowserContext */
/** @typedef {import('@playwright/test').Worker} Worker */

/**
 * Opens the options page of the test build at an address.
 * @param {BrowserContext} context
 * @param {Worker} serviceWorker
 * @param {string} [hash]
 * @returns {Promise<Page>}
 */
async function openOptions(context, serviceWorker, hash = '') {
  const page = await context.newPage();
  const extensionId = new URL(serviceWorker.url()).host;
  await page.goto(`chrome-extension://${extensionId}/src/options/options.html${hash}`);
  await expect(page.locator('#settings-form')).toHaveAttribute('aria-busy', 'false');
  await expect(page.locator('body')).toHaveAttribute('data-view', hash === '#welcome' ? 'welcome' : 'settings');
  if (hash === '#welcome') await expect(page.locator('#welcome-heading')).not.toHaveText('');
  else await expect(page.locator('#folder-name')).not.toHaveText('');
  return page;
}

/**
 * Replaces `showDirectoryPicker` on an extension page. The stand-in records its options in
 * `__pickerCalls`, and gives a folder of the origin private file system, or throws.
 * @param {Page} page
 * @param {{ name?: string, throws?: string }} behavior
 *   `name`: the folder that the "user" picks. `throws`: a DOMException name (the user closes the
 *   window: AbortError; a blocked folder: SecurityError).
 */
async function stubPicker(page, behavior) {
  await page.evaluate(({ name, throws }) => {
    const g = /** @type {any} */ (globalThis);
    g.__pickerCalls = [];
    Object.defineProperty(g, 'showDirectoryPicker', {
      configurable: true,
      value: async (/** @type {unknown} */ options) => {
        g.__pickerCalls.push(options);
        if (throws) throw new DOMException('A test closed the window.', throws);
        const root = await navigator.storage.getDirectory();
        return root.getDirectoryHandle(name ?? 'Pictures', { create: true });
      },
    });
  }, behavior);
}

/**
 * The options that the page gave to the stand-in picker.
 * @param {Page} page
 * @returns {Promise<any[]>}
 */
function pickerCalls(page) {
  return page.evaluate(() => /** @type {any} */ (globalThis).__pickerCalls ?? []);
}

/**
 * Every file and folder in the origin private file system of the extension, as paths. A folder
 * ends with "/". Sorted.
 * @param {Page} page
 * @returns {Promise<string[]>}
 */
function opfsEntries(page) {
  return page.evaluate(async () => {
    /** @type {string[]} */
    const out = [];
    /** @param {any} dir @param {string} prefix */
    async function walk(dir, prefix) {
      for await (const [name, handle] of dir.entries()) {
        if (handle.kind === 'directory') {
          out.push(`${prefix}${name}/`);
          await walk(handle, `${prefix}${name}/`);
        } else {
          out.push(`${prefix}${name}`);
        }
      }
    }
    await walk(await navigator.storage.getDirectory(), '');
    return out.sort();
  });
}

/**
 * The files of the origin private file system, without the folders.
 * @param {Page} page  An extension page.
 * @returns {Promise<string[]>}
 */
async function opfsFiles(page) {
  return (await opfsEntries(page)).filter((entry) => !entry.endsWith('/'));
}

/**
 * A file of the origin private file system, as bytes.
 * @param {Page} page
 * @param {string} file
 * @returns {Promise<Buffer>}
 */
async function readOpfsFile(page, file) {
  const base64 = await page.evaluate(async (wanted) => {
    const parts = wanted.split('/');
    const name = /** @type {string} */ (parts.pop());
    let dir = await navigator.storage.getDirectory();
    for (const part of parts) dir = await dir.getDirectoryHandle(part);
    const blob = await (await dir.getFileHandle(name)).getFile();
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
      reader.readAsDataURL(blob);
    });
  }, file);
  return Buffer.from(String(base64), 'base64');
}

/**
 * Removes a folder of the origin private file system: the user deleted it.
 * @param {Page} page
 * @param {string} name
 */
function removeOpfsFolder(page, name) {
  return page.evaluate(async (wanted) => {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(wanted, { recursive: true });
  }, name);
}

/**
 * Chooses "Pictures › Screenshots" in Settings ("Choose a folder"), with the stand-in picker.
 * @param {BrowserContext} context
 * @param {Worker} serviceWorker
 * @returns {Promise<Page>}  The options page. It stays open: the file system is read through it.
 */
async function setUpPictures(context, serviceWorker) {
  const page = await openOptions(context, serviceWorker, '#save');
  await stubPicker(page, { name: 'Pictures' });
  await page.getByRole('button', { name: 'Choose a folder' }).click();
  await expect(page.locator('#folder-name')).toHaveText('Pictures › Screenshots · ready');
  return page;
}

/**
 * Sends a message from the isolated world of `page`'s top frame, as a content script of Spool
 * does: the worker sees the real `sender.tab`, `sender.url` and `sender.documentId`. Returns the
 * reply.
 * @param {Worker} serviceWorker
 * @param {Page} page
 * @param {string} type
 * @param {Record<string, unknown>} fields
 * @returns {Promise<any>}
 */
async function sendFromPage(serviceWorker, page, type, fields) {
  return serviceWorker.evaluate(
    async ({ url, message }) => {
      const tabs = await chrome.tabs.query({});
      const tab = tabs.find((t) => t.url === url);
      if (tab?.id === undefined) throw new Error(`no tab with ${url}`);
      const [done] = await chrome.scripting.executeScript({
        target: { tabId: tab.id, frameIds: [0] },
        world: 'ISOLATED',
        func: (m) => chrome.runtime.sendMessage(m),
        args: [message],
      });
      return done?.result;
    },
    { url: page.url(), message: makeMessage(type, fields) },
  );
}

// ---------------------------------------------------------------------------------------------
// The welcome page opens on install
// ---------------------------------------------------------------------------------------------

test('welcome: a new install opens the welcome page by itself, and it asks for no folder', async () => {
  // A build that does not hold back the install event: the real thing, in a new profile.
  const extensionDir = await buildExtension({ holdInstall: false });
  const { context, profileDir } = await launchExtensionContext({
    extensionDir,
    width: 1000,
    height: 800,
    scale: 1,
  });
  try {
    const welcome = await pollUntil(
      () => context.pages().find((p) => p.url().endsWith('/src/options/options.html#welcome')),
      { timeoutMs: 20_000, intervalMs: 100, message: 'no welcome tab opened after the install' },
    );
    await expect(welcome.locator('#welcome-heading')).toHaveText('Welcome to Spool');
    await expect(welcome).toHaveTitle('Welcome to Spool');
    // Copy-first: the page teaches the keys. Its one button is the quiet link to Settings.
    await expect(welcome.locator('#welcome').getByRole('button')).toHaveCount(1);
    await expect(welcome.locator('#welcome')).not.toContainText(/Pictures|Downloads/);
    // One welcome tab, and not a second one a moment later.
    await welcome.waitForTimeout(1500);
    expect(context.pages().filter((p) => p.url().includes('#welcome'))).toHaveLength(1);
  } finally {
    await context.close().catch(() => undefined);
    await fs
      .rm(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
      .catch(() => undefined);
  }
});

test('welcome: an update or a browser update opens nothing, and an install opens the page', async ({
  context,
  serviceWorker,
}) => {
  const before = context.pages().length;
  for (const reason of ['update', 'chrome_update', 'shared_module_update']) {
    await serviceWorker.evaluate((r) => globalThis.__spoolTest.fireInstalled({ reason: r }), reason);
  }
  await new Promise((resolve) => setTimeout(resolve, 600));
  expect(context.pages(), 'no new tab').toHaveLength(before);

  const opened = context.waitForEvent('page');
  await serviceWorker.evaluate(() => globalThis.__spoolTest.fireInstalled({ reason: 'install' }));
  const welcome = await opened;
  await welcome.waitForLoadState();
  expect(welcome.url()).toMatch(/\/src\/options\/options\.html#welcome$/);
  await expect(welcome.locator('#welcome-heading')).toHaveText('Welcome to Spool');
});

// ---------------------------------------------------------------------------------------------
// The folder block of Settings, and what it does to the file system
// ---------------------------------------------------------------------------------------------

test('folder: "Choose a folder" opens the picker in Pictures and makes Screenshots below the picked folder', async ({
  context,
  serviceWorker,
}) => {
  const page = await openOptions(context, serviceWorker);
  await expect(page.locator('#folder-name')).toHaveText('Save writes to Downloads › Spool.');
  await stubPicker(page, { name: 'Pictures' });
  await page.getByRole('button', { name: 'Choose a folder' }).click();

  await expect(page.locator('#status')).toHaveText(
    'Saves go to Pictures › Screenshots. Chrome may ask once more when you save.',
  );
  await expect(page.locator('#folder-name')).toHaveText('Pictures › Screenshots · ready');
  expect(await pickerCalls(page), 'the picker opens in Pictures with its own id').toEqual([
    { id: 'spool-pictures', mode: 'readwrite', startIn: 'pictures' },
  ]);
  expect(await opfsEntries(page)).toEqual(['Pictures/', 'Pictures/Screenshots/']);
  await expect(page.locator('#folder-primary')).toBeHidden();
  await expect(page.locator('#change-folder')).toBeVisible();
  await expect(page.locator('#clear-folder')).toBeVisible();

  // The choice is still there after a reload.
  await page.reload();
  await expect(page.locator('#settings-form')).toHaveAttribute('aria-busy', 'false');
  await expect(page.locator('#folder-name')).toHaveText('Pictures › Screenshots · ready');
});

test('folder: a pick that is already named Screenshots is used as it is', async ({ context, serviceWorker }) => {
  const page = await openOptions(context, serviceWorker);
  await stubPicker(page, { name: 'Screenshots' });
  await page.getByRole('button', { name: 'Choose a folder' }).click();
  await expect(page.locator('#folder-name')).toHaveText('Screenshots · ready');
  expect(await opfsEntries(page), 'no Screenshots inside Screenshots').toEqual(['Screenshots/']);
});

test('folder: "Change folder" takes the picked folder as it is, with the id of the other picker', async ({
  context,
  serviceWorker,
}) => {
  const page = await setUpPictures(context, serviceWorker);
  await stubPicker(page, { name: 'Work' });
  await page.locator('#change-folder').click();
  await expect(page.locator('#folder-name')).toHaveText('Work · ready');
  expect(await pickerCalls(page)).toEqual([{ id: 'spool-shots', mode: 'readwrite', startIn: 'pictures' }]);
  const entries = await opfsEntries(page);
  expect(entries, 'nothing is made in the folder').toContain('Work/');
  expect(entries).not.toContain('Work/Screenshots/');
});

test('folder: closing the folder window changes nothing', async ({ context, serviceWorker }) => {
  const page = await openOptions(context, serviceWorker);
  await stubPicker(page, { throws: 'AbortError' });
  await page.getByRole('button', { name: 'Choose a folder' }).click();
  await expect.poll(() => pickerCalls(page).then((calls) => calls.length)).toBe(1);
  await expect(page.locator('#folder-name')).toHaveText('Save writes to Downloads › Spool.');
  await expect(page.getByRole('button', { name: 'Choose a folder' })).toBeEnabled();
  expect(await opfsEntries(page)).toEqual([]);
});

test('folder: a folder that the browser blocks is a plain sentence, and nothing changes', async ({
  context,
  serviceWorker,
}) => {
  const page = await openOptions(context, serviceWorker);
  await stubPicker(page, { throws: 'SecurityError' });
  await page.getByRole('button', { name: 'Choose a folder' }).click();
  await expect(page.locator('#status')).toHaveText('Chrome blocks that folder. Choose Pictures or a folder inside it.');
  await expect(page.locator('#folder-name')).toHaveText('Save writes to Downloads › Spool.');
  await expect(page.getByRole('button', { name: 'Choose a folder' })).toBeEnabled();
});

test('folder: a browser without a folder picker saves to Downloads and offers no picker', async ({
  context,
  serviceWorker,
}) => {
  const page = await context.newPage();
  await page.addInitScript(() => {
    Object.defineProperty(globalThis, 'showDirectoryPicker', { value: undefined, configurable: true });
  });
  const extensionId = new URL(serviceWorker.url()).host;
  await page.goto(`chrome-extension://${extensionId}/src/options/options.html#save`);
  await expect(page.locator('#settings-form')).toHaveAttribute('aria-busy', 'false');
  await expect(page.locator('#folder-name')).toHaveText('Save writes to Downloads › Spool.');
  await expect(page.locator('#folder-primary')).toBeHidden();
  await expect(page.locator('#change-folder')).toBeHidden();
});

test('folder: a folder that was deleted says it is missing, and "Choose a folder" picks it again', async ({
  context,
  serviceWorker,
}) => {
  const first = await setUpPictures(context, serviceWorker);
  await removeOpfsFolder(first, 'Pictures');
  const page = await openOptions(context, serviceWorker, '#save');
  await expect(page.locator('#folder-name')).toHaveText('Pictures › Screenshots · This folder is missing. Choose another.');
  await expect(page.locator('#folder-primary')).toHaveText('Choose a folder');
  await stubPicker(page, { name: 'Pictures' });
  await page.locator('#folder-primary').click();
  await expect(page.locator('#folder-name')).toHaveText('Pictures › Screenshots · ready');
  expect(await opfsEntries(page)).toEqual(['Pictures/', 'Pictures/Screenshots/']);
});

// ---------------------------------------------------------------------------------------------
// Finish and Save (version 2: copy-first)
// ---------------------------------------------------------------------------------------------

test('done: auto-save off (the default) writes nothing: no file in the folder, no download', async ({
  page,
  context,
  server,
  serviceWorker,
}) => {
  const options = await setUpPictures(context, serviceWorker);
  await recordDownloads(context);
  await page.bringToFront();
  await captureChatAndFinish(page, server, { bands: 100, auto: true });
  const result = await waitForResult(context);
  const summary = await result.offscreenSummary();
  expect(summary.save).toEqual(NOT_SAVED);
  expect(await opfsFiles(options), 'nothing in Pictures › Screenshots').toEqual([]);
  expect(await savedDownloads(context), 'no download').toEqual([]);
  // The capture stays in memory: the page can still read it.
  const tile = await sendFromPage(serviceWorker, page, MSG.PAGE_GET_TILE, { sessionId: summary.sessionId, index: 0 });
  expect(tile?.ok, JSON.stringify(tile)).toBe(true);
});

test('done: with auto-save on, the files go to Pictures › Screenshots, the full image flat and the AI screenshots below', async ({
  page,
  context,
  server,
  serviceWorker,
}) => {
  const options = await setUpPictures(context, serviceWorker);
  await changeSettings(context, { autoSave: true });
  await recordDownloads(context);
  const startedAt = Date.now();
  await page.bringToFront();
  await captureChatAndFinish(page, server, { bands: 900, auto: true });

  const result = await waitForResult(context);
  const summary = await result.offscreenSummary();
  const tileCount = result.tilePlan.length;
  expect(tileCount, 'a long capture has several AI screenshots').toBeGreaterThan(1);
  expect(summary.save).toEqual({
    location: 'folder',
    label: 'Pictures/Screenshots',
    files: 1 + tileCount,
    needsPermission: false,
  });
  // The toast says where.
  await waitForText(page, new RegExp(`^${tileCount} AI screenshots · [\\d,]+ × [\\d,]+ px · Saved to Pictures › Screenshots$`));

  const files = await opfsFiles(options);
  expect(
    savePathProblems(files, {
      folder: 'Pictures/Screenshots',
      title: PAGE_TITLE,
      tileCount,
      notBefore: startedAt,
      notAfter: Date.now() + 2000,
    }),
    'files in the folder',
  ).toEqual([]);
  expect(files.every((f) => f.includes('/Spool for AI/') || /^Pictures\/Screenshots\/[^/]+\.png$/.test(f))).toBe(
    true,
  );
  // The full image in the folder is the full image of the capture, byte for byte.
  const flat = files.find((f) => !f.includes('/Spool for AI/')) ?? '';
  expect(Buffer.compare(await readOpfsFile(options, flat), Buffer.from(await result.fullPng()))).toBe(0);
  // Nothing went to Downloads.
  expect(await savedDownloads(context), 'no download').toEqual([]);
});

test('done: with auto-save on and no folder chosen, the files go to Downloads › Spool', async ({
  page,
  context,
  server,
}) => {
  await changeSettings(context, { autoSave: true });
  await recordDownloads(context);
  const startedAt = Date.now();
  await captureChatAndFinish(page, server, { bands: 100, auto: true });
  const result = await waitForResult(context);
  const summary = await result.offscreenSummary();
  expect(summary.save).toMatchObject({ location: 'downloads', label: 'Downloads/Spool', needsPermission: false });
  expect(await savedFileProblems(context, result, { title: PAGE_TITLE, notBefore: startedAt }), 'saved files').toEqual(
    [],
  );
});

test('done: with auto-save on and a folder that is gone, nothing goes to Downloads, and the toast says so', async ({
  page,
  context,
  server,
  serviceWorker,
}) => {
  const options = await setUpPictures(context, serviceWorker);
  await removeOpfsFolder(options, 'Pictures'); // The user deleted Pictures, or the drive left.
  await changeSettings(context, { autoSave: true });
  await recordDownloads(context);
  await page.bringToFront();
  await captureChatAndFinish(page, server, { bands: 100, auto: true });
  await waitForText(page, 'Not saved: Pictures › Screenshots is missing.');
  await waitForAx(page, 'button', 'Save');
  const result = await waitForResult(context);
  const summary = await result.offscreenSummary();
  expect(summary.save).toEqual({ ...NOT_SAVED, folderMissing: true, folderLabel: 'Pictures/Screenshots' });
  expect(await savedDownloads(context), 'never a silent copy in Downloads').toEqual([]);
  expect(await opfsEntries(options), 'nothing is made again').toEqual([]);
});

/**
 * The port of the DevTools protocol of a browser that was started with
 * `--remote-debugging-port=0` (Chrome writes it into the profile folder).
 * @param {string} profileDir
 * @returns {Promise<number>}
 */
async function debugPort(profileDir) {
  const text = await pollUntil(
    () => fs.readFile(path.join(profileDir, 'DevToolsActivePort'), 'utf8').catch(() => ''),
    { timeoutMs: 15_000, intervalMs: 100, message: 'the browser wrote no DevToolsActivePort' },
  );
  return Number(text.split(/\r?\n/)[0]);
}

/** In the offscreen document: Chrome no longer allows the folder (closed tabs, a restart). */
const FOLDER_NEEDS_PERMISSION = `(() => {
  const proto = FileSystemHandle.prototype;
  globalThis.__realQueryPermission ??= proto.queryPermission;
  Object.defineProperty(proto, 'queryPermission', { configurable: true, writable: true, value: async () => 'prompt' });
  return true;
})()`;

/** In the offscreen document: the user allowed the folder in the prompt. */
const FOLDER_ALLOWED = `(() => {
  Object.defineProperty(FileSystemHandle.prototype, 'queryPermission', {
    configurable: true,
    writable: true,
    value: globalThis.__realQueryPermission,
  });
  return true;
})()`;

test('done: with auto-save on and a folder that needs permission, nothing is written; one click on the capture page saves to the folder', async ({
  extensionDir,
  server,
}) => {
  const { context, profileDir } = await launchExtensionContext({
    extensionDir,
    width: 1000,
    height: 800,
    scale: 1,
    extraArgs: ['--remote-debugging-port=0'],
  });
  /** @type {CdpClient | null} */
  let offscreen = null;
  try {
    const port = await debugPort(profileDir);
    const serviceWorker = await findServiceWorker(context);
    const page = context.pages()[0] ?? (await context.newPage());
    const options = await setUpPictures(context, serviceWorker);
    await changeSettings(context, { autoSave: true });
    await recordDownloads(context);
    const startedAt = Date.now();

    await page.bringToFront();
    await page.goto(server.url('/chat-inner.html?bands=900'));
    const point = panelClickPoint(await panelBox(page));
    await beginCapture(page, () => clickSelect(page, point.x, point.y));
    // The offscreen document exists now. Chrome stops allowing the folder before Finish.
    const target = await pollUntil(() => findOffscreenTarget(port), {
      timeoutMs: 15_000,
      message: 'no offscreen document in the target list',
    });
    offscreen = await CdpClient.connect(target.webSocketDebuggerUrl);
    expect(await offscreen.evaluate(FOLDER_NEEDS_PERMISSION)).toBe(true);
    await pollUntil(
      async () => {
        const s = await scrollState(page, PANEL);
        return s.top >= s.max - 1;
      },
      { timeoutMs: 90_000, intervalMs: 100, message: 'Auto did not scroll the panel to its end' },
    );
    await page.keyboard.press('Enter');
    const title = await waitForCopiedToast(page);
    const tiles = Number(/of (\d+)/.exec(title)?.[1]);

    // Not saved, and why; Save is the way out. Nothing anywhere, Downloads included.
    await waitForText(page, 'Not saved: Pictures › Screenshots needs your permission.');
    const result = await waitForResult(context);
    const { sessionId, save } = await result.offscreenSummary();
    expect(save).toEqual({ ...NOT_SAVED, needsPermission: true, folderLabel: 'Pictures/Screenshots' });
    expect(await savedDownloads(context), 'never a silent copy in Downloads').toEqual([]);
    expect(await opfsFiles(options), 'nothing in the folder').toEqual([]);

    // Save on the toast: a web page cannot ask for the permission, so the capture page opens.
    const opened = context.waitForEvent('page');
    await page.bringToFront();
    await pressCardButton(page, 'Save');
    const capturePage = await opened;
    await waitForText(page, /^Chrome needs one click to save to Pictures › Screenshots\. Finish it in the tab that opened\./);
    expect(capturePage.url()).toMatch(new RegExp(`/src/result/result\\.html#${sessionId}&save$`));
    await capturePage.waitForFunction(() => document.body.dataset['state'] === 'ready', null, { timeout: 60_000 });
    await expect(capturePage.locator('#save-note')).toHaveText('One click: Chrome needs it to save to Pictures › Screenshots.');
    await expect(capturePage.locator('#save-label')).toHaveText('Save to Pictures › Screenshots');
    expect(await savedDownloads(context), 'still nothing in Downloads').toEqual([]);

    // The one click: Chrome shows its prompt and the user allows the folder.
    await capturePage.evaluate(() => {
      Object.defineProperty(FileSystemHandle.prototype, 'requestPermission', {
        configurable: true,
        writable: true,
        value: async () => 'granted',
      });
    });
    expect(await offscreen.evaluate(FOLDER_ALLOWED)).toBe(true);
    await capturePage.locator('#save').click();
    await expect(capturePage.locator('#save-note')).toHaveText(`Saved ${1 + tiles} files in Pictures › Screenshots.`, {
      timeout: 60_000,
    });
    await expect(capturePage.locator('#save-label')).toHaveText('Saved');
    expect(
      savePathProblems(await opfsFiles(options), {
        folder: 'Pictures/Screenshots',
        title: PAGE_TITLE,
        tileCount: tiles,
        notBefore: startedAt,
        notAfter: Date.now() + 2000,
      }),
      'files in the folder',
    ).toEqual([]);
    expect(await savedDownloads(context), 'and none in Downloads').toEqual([]);
  } finally {
    offscreen?.close();
    await context.close().catch(() => undefined);
    await fs
      .rm(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
      .catch(() => undefined);
  }
});

test('save: "Save" from the page saves every file; a second press downloads them all again', async ({
  page,
  context,
  server,
  serviceWorker,
}) => {
  await recordDownloads(context);
  const startedAt = Date.now();
  await captureChatAndFinish(page, server, { bands: 100, auto: true });
  const result = await waitForResult(context);
  const { sessionId } = await result.offscreenSummary();
  expect(await savedDownloads(context), 'Finish wrote nothing').toEqual([]);

  const first = await sendFromPage(serviceWorker, page, MSG.PAGE_SAVE, { sessionId });
  expect(first, JSON.stringify(first)).toMatchObject({
    ok: true,
    opened: false,
    save: { location: 'downloads', label: 'Downloads/Spool', needsPermission: false },
  });
  expect(await savedFileProblems(context, result, { title: PAGE_TITLE, notBefore: startedAt }), 'saved files').toEqual(
    [],
  );
  const count = (await savedDownloads(context)).length;

  const second = await sendFromPage(serviceWorker, page, MSG.PAGE_SAVE, { sessionId });
  expect(second).toEqual(first);
  // Spool cannot see whether a file in Downloads is still there, so an explicit save never trusts
  // an earlier one: the second press downloads every file again (Chrome names the copies " (1)").
  expect((await savedDownloads(context)).length, 'the second save downloads every file again').toBe(count * 2);
  expect((await result.offscreenSummary()).save, 'the summary keeps the save').toEqual(first.save);
});

test('save: with a folder chosen, Save on the toast writes to the folder and never to Downloads', async ({
  page,
  context,
  server,
  serviceWorker,
}) => {
  const options = await setUpPictures(context, serviceWorker);
  await recordDownloads(context);
  const startedAt = Date.now();
  await page.bringToFront();
  await captureChatAndFinish(page, server, { bands: 900, auto: true });
  const title = await waitForCopiedToast(page);
  const tiles = Number(/of (\d+)/.exec(title)?.[1]);
  expect(await opfsFiles(options), 'Finish wrote nothing').toEqual([]);

  await pressCardButton(page, 'Save');
  await waitForAx(page, 'button', 'Saved');
  await waitForText(page, new RegExp(`^${tiles} AI screenshots · [\\d,]+ × [\\d,]+ px · Saved to Pictures › Screenshots$`));
  expect(
    savePathProblems(await opfsFiles(options), {
      folder: 'Pictures/Screenshots',
      title: PAGE_TITLE,
      tileCount: tiles,
      notBefore: startedAt,
      notAfter: Date.now() + 2000,
    }),
    'files in the folder',
  ).toEqual([]);
  expect(await savedDownloads(context), 'no download').toEqual([]);
});

test('save: a folder that is gone is never replaced by Downloads: the capture page opens to save', async ({
  page,
  context,
  server,
  serviceWorker,
}) => {
  const options = await setUpPictures(context, serviceWorker);
  await removeOpfsFolder(options, 'Pictures');
  await recordDownloads(context);
  await page.bringToFront();
  await captureChatAndFinish(page, server, { bands: 100, auto: true });
  const result = await waitForResult(context);
  const { sessionId } = await result.offscreenSummary();

  const opened = context.waitForEvent('page');
  const reply = await sendFromPage(serviceWorker, page, MSG.PAGE_SAVE, { sessionId });
  expect(reply).toEqual({
    ok: true,
    opened: true,
    save: { ...NOT_SAVED, folderMissing: true, folderLabel: 'Pictures/Screenshots' },
  });
  const capturePage = await opened;
  await capturePage.waitForLoadState();
  expect(capturePage.url()).toMatch(new RegExp(`/src/result/result\\.html#${sessionId}&save$`));
  await capturePage.waitForFunction(() => document.body.dataset['state'] === 'ready', null, { timeout: 60_000 });
  await expect(capturePage.locator('#save-note')).toHaveText(
    'Not saved: Pictures › Screenshots is missing. Choose a folder in Settings.',
  );
  // The way out is Settings: a permission request for a folder that is gone cannot succeed.
  const openSettings = capturePage.locator('#save-settings');
  await expect(openSettings).toBeVisible();
  await expect(openSettings).toBeFocused();
  await expect(capturePage.locator('#save')).toBeHidden();
  expect(await savedDownloads(context), 'no download').toEqual([]);

  // The user chooses another folder in Settings and comes back: the page reads the folder again,
  // and Save writes there.
  const settingsOpened = context.waitForEvent('page');
  await openSettings.click();
  const settings = await settingsOpened;
  await expect(settings).toHaveURL(/options\.html#save$/);
  await expect(settings.locator('#folder-primary')).toHaveText('Choose a folder');
  await stubPicker(settings, { name: 'Work' });
  await settings.locator('#folder-primary').click();
  await expect(settings.locator('#folder-name')).toHaveText('Work › Screenshots · ready');
  await capturePage.bringToFront();
  await capturePage.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(capturePage.locator('#save-label')).toHaveText('Save to Work › Screenshots');
  await expect(capturePage.locator('#save')).toBeVisible();
  await expect(openSettings).toBeHidden();
  await capturePage.locator('#save').click();
  await expect(capturePage.locator('#save-note')).toHaveText(/^Saved \d+ files? in Work › Screenshots\.$/, {
    timeout: 60_000,
  });
  const files = await opfsFiles(options);
  expect(files.length, files.join(', ')).toBeGreaterThan(0);
  expect(files.every((file) => file.startsWith('Work/Screenshots/')), files.join(', ')).toBe(true);
  expect(await savedDownloads(context), 'still no download').toEqual([]);
});

test('binding: a page that the tab loads later cannot read the capture of the page before', async ({
  page,
  context,
  server,
  serviceWorker,
}) => {
  await captureChatAndFinish(page, server, { bands: 100, auto: true });
  const result = await waitForResult(context);
  const { sessionId } = await result.offscreenSummary();
  // The document that finished the capture reads it (Chrome sets sender.documentId).
  const own = await sendFromPage(serviceWorker, page, MSG.PAGE_GET_TILE, { sessionId, index: 0 });
  expect(own?.ok, JSON.stringify(own?.error)).toBe(true);
  // The same tab, a new document: the same answer as another tab.
  await page.reload();
  const later = await sendFromPage(serviceWorker, page, MSG.PAGE_GET_TILE, { sessionId, index: 0 });
  expect(later).toEqual({
    ok: false,
    error: { code: 'E_SESSION_NOT_FOUND', message: 'This capture has ended. Start a new capture.' },
  });
  for (const type of [MSG.PAGE_SAVE, MSG.PAGE_OPEN_WINDOW]) {
    const refused = await sendFromPage(serviceWorker, page, type, { sessionId });
    expect(refused?.error?.code, type).toBe('E_SESSION_NOT_FOUND');
  }
  // The capture page is not bound to a document.
  expect((await result.offscreenSummary()).sessionId).toBe(sessionId);
});

test('gone: a newer capture makes the old session say E_CAPTURE_REPLACED', async ({
  page,
  context,
  server,
  serviceWorker,
}) => {
  await captureChatAndFinish(page, server, { bands: 100, auto: true });
  const first = await waitForResult(context);
  const { sessionId } = await first.offscreenSummary();
  await page.bringToFront();
  await captureChatAndFinish(page, server, { bands: 100, auto: true }); // The same tab loads the page again.
  await waitForResult(context);
  const reply = await sendFromPage(serviceWorker, page, MSG.PAGE_GET_TILE, { sessionId, index: 0 });
  // The page of the old capture is gone (a new document), so it hears "not found"; the capture page
  // hears why.
  expect(reply?.error?.code).toBe('E_SESSION_NOT_FOUND');
  const fromCapturePage = await first.page.evaluate(
    (m) => chrome.runtime.sendMessage(m),
    makeMessage(MSG.OFF_LAST_INFO, { sessionId }),
  );
  expect(fromCapturePage).toEqual({
    ok: false,
    error: { code: 'E_CAPTURE_REPLACED', message: 'A newer capture replaced this one.' },
  });
});
