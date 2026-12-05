// @ts-check
/**
 * Makes the pictures of the README: it loads the extension in Chromium, captures a made-up chat
 * thread, and takes a picture of what Spool shows at each stage.
 *
 *   node docs/images/make/make-images.mjs [output folder]
 *
 * The default output folder is docs/images. Run it from the repository root, after `npm ci` and
 * `npx playwright install chromium`. It takes about a minute on a quiet machine. The text of the
 * pictures depends on the fonts of the system, so the sizes change a little from one machine to
 * the next. When they do, correct the numbers in the README (the script prints them).
 *
 * How it works:
 *  - It uses the test copy of the extension (e2e/build-extension.mjs), because a script cannot
 *    press the real shortcuts. The commands start through the worker, as in the end-to-end tests.
 *    What Spool draws in the page is the same code as in the release.
 *  - The two demo pages next to this file are served for the reserved names chat.example.com and
 *    assistant.example.org by request interception. No request leaves the machine.
 *  - The browser runs at a device scale of 1.5, a common setting of a Windows laptop.
 *  - Every paste is a real key press (Ctrl+V), and every click is a real mouse click.
 */

import { Buffer } from 'node:buffer';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildExtension, removeBuild } from '../../../e2e/build-extension.mjs';
import {
  clickSelect,
  frameCount,
  pressCardButton,
  scrollState,
  waitForAx,
  waitForOverlay,
  waitForText,
} from '../../../e2e/driver.js';
import { findServiceWorker, launchExtensionContext, startCapture, startShelf } from '../../../e2e/fixtures.js';
import { pollUntil } from '../../../e2e/util.js';
import { TILE_TIERS } from '../../../src/shared/constants.js';
import { decodePng } from '../../../test/helpers/png-decode.js';
import { encodeIndexedPng } from './png-palette.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(process.argv[2] ?? path.join(HERE, '..'));

const THREAD_URL = 'https://chat.example.com/c/csv-import-drops-rows';
const COMPOSER_URL = 'https://assistant.example.org/new';
/** The page area of the browser tab, CSS px. */
const VIEW = { width: 1120, height: 720 };
/** The size that the service worker asks for the small window (RESULT_WINDOW in src/sw/handlers.js). */
const SMALL_WINDOW = { width: 420, height: 560 };
const SCALE = 1.5;
const PASTE = process.platform === 'darwin' ? 'Meta+V' : 'Control+V';

/** The line around a picture of a page: a white page has no edge on a white README. */
const BORDER = [0xc4, 0xc9, 0xd2];
const BORDER_PX = 2;

/** @typedef {import('@playwright/test').Page} Page */

/**
 * Sizes the window until the page area is `size` (the window frame differs by system).
 * @param {Page} page
 * @param {{ width: number, height: number }} size
 */
async function fitViewport(page, size) {
  const cdp = await page.context().newCDPSession(page);
  const { windowId } = await cdp.send('Browser.getWindowForTarget');
  for (let i = 0; i < 6; i++) {
    const m = await page.evaluate(() => ({ iw: innerWidth, ih: innerHeight, ow: outerWidth, oh: outerHeight }));
    if (m.iw === size.width && m.ih === size.height) break;
    await cdp.send('Browser.setWindowBounds', {
      windowId,
      bounds: { windowState: 'normal', width: m.ow + size.width - m.iw, height: m.oh + size.height - m.ih },
    });
    await page.waitForTimeout(300);
  }
  await cdp.detach();
}

/**
 * Writes a picture as a PNG with a palette (see png-palette.mjs), and prints its size.
 * @param {string} name
 * @param {Uint8Array} png  A PNG from the browser.
 * @param {{ border?: boolean }} [options]
 */
async function save(name, png, { border = false } = {}) {
  const { width, height, channels, data } = decodePng(png);
  const pixels = Uint8Array.from(data);
  if (border) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const edge = x < BORDER_PX || y < BORDER_PX || x >= width - BORDER_PX || y >= height - BORDER_PX;
        if (edge) pixels.set(BORDER, (y * width + x) * channels);
      }
    }
  }
  const out = encodeIndexedPng(width, height, channels, pixels);
  await writeFile(path.join(OUT, name), out);
  console.log(`${name}: ${width} x ${height} px, ${(out.length / 1024).toFixed(0)} KB`);
}

/**
 * A picture of the page area, with a thin line around it.
 * @param {Page} page
 * @param {string} name
 * @param {{ width: number, height: number }} [size]
 */
async function shoot(page, name, size = VIEW) {
  await page.bringToFront();
  const clip = { x: 0, y: 0, width: size.width, height: size.height };
  await save(name, await page.screenshot({ clip }), { border: true });
}

/**
 * The picture for "why a tall image fails": what a model reads when the whole capture is one
 * image (scaled until its long edge is the limit of the high resolution tier), next to AI
 * screenshot 1 of the same capture. Both are drawn 1 image pixel to 1 pixel of the picture, on a
 * canvas, from the two real images of the capture. The scaling is the browser's. It is close to
 * what a model does, and it is not the same.
 * @param {Page} page  Any web page.
 * @param {{ full: string, tile: string, count: number }} capture  PNG files as base64.
 * @returns {Promise<{ png: Buffer, text: string }>}
 */
async function comparePicture(page, capture) {
  const made = await page.evaluate(
    async ({ full, tile, count, limit }) => {
      /** @param {string} base64 */
      const blobOf = (base64) =>
        new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type: 'image/png' });
      const whole = await createImageBitmap(blobOf(full));
      const first = await createImageBitmap(blobOf(tile));
      const k = limit / Math.max(whole.width, whole.height);
      const readW = Math.round(whole.width * k);
      const readH = Math.round(whole.height * k);
      const read = await createImageBitmap(blobOf(full), {
        resizeWidth: readW,
        resizeHeight: readH,
        resizeQuality: 'high',
      });

      const W = 800;
      const PAD = 24;
      const TOP = 104;
      const SHOWN = 400;
      const GAP = 34;
      const rightX = PAD + readW + GAP;
      const rightW = W - PAD - rightX;
      const H = TOP + SHOWN + 46;
      const canvas = document.createElement('canvas');
      canvas.width = W;
      canvas.height = H;
      const g = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
      g.fillStyle = '#1c1d20';
      g.fillRect(0, 0, W, H);
      /** @param {number} v */
      const n = (v) => v.toLocaleString('en-US');
      const font = "'Segoe UI', system-ui, -apple-system, Roboto, sans-serif";
      /** @param {number} x @param {string} title @param {string} sent @param {string} got */
      const head = (x, title, sent, got) => {
        g.fillStyle = '#edeef0';
        g.font = `600 16px ${font}`;
        g.fillText(title, x, 38);
        g.fillStyle = '#a1a4aa';
        g.font = `13px ${font}`;
        g.fillText(sent, x, 62);
        g.fillStyle = '#ffb224';
        g.fillText(got, x, 84);
      };
      head(
        PAD,
        'One tall image',
        `You paste ${n(whole.width)} × ${n(whole.height)} px`,
        `The model reads ${n(readW)} × ${n(readH)} px`,
      );
      head(
        rightX,
        `Spool screenshot 1 of ${count}`,
        `You paste ${n(first.width)} × ${n(first.height)} px`,
        `The model reads ${n(first.width)} × ${n(first.height)} px`,
      );

      // Left: the top of the scaled capture. Right: the top of screenshot 1, from where the text
      // of the thread starts.
      const cropX = Math.round(first.width * 0.105);
      g.drawImage(read, 0, 0, readW, SHOWN, PAD, TOP, readW, SHOWN);
      g.drawImage(first, cropX, 0, rightW, SHOWN, rightX, TOP, rightW, SHOWN);
      g.strokeStyle = '#3a3c41';
      g.lineWidth = 1;
      g.strokeRect(PAD - 0.5, TOP - 0.5, readW + 1, SHOWN + 1);
      g.strokeRect(rightX - 0.5, TOP - 0.5, rightW + 1, SHOWN + 1);
      // The part of the left picture that the right picture shows.
      const m = readW / first.width;
      g.strokeStyle = '#ffb224';
      g.lineWidth = 2;
      g.strokeRect(PAD + cropX * m, TOP + 1, rightW * m, SHOWN * m);
      g.fillStyle = '#a1a4aa';
      g.font = `13px ${font}`;
      g.fillText(
        'Both are shown at 1 image pixel for each pixel of this picture. The amber box is the part on the right.',
        PAD,
        TOP + SHOWN + 28,
      );
      const text =
        `${n(whole.width)} x ${n(whole.height)} px is read as ${n(readW)} x ${n(readH)} px; ` +
        `screenshot 1 of ${count} is ${n(first.width)} x ${n(first.height)} px`;
      return { url: canvas.toDataURL('image/png'), text };
    },
    { ...capture, limit: TILE_TIERS.high.maxLongEdgePx },
  );
  return { png: Buffer.from(made.url.split(',')[1] ?? '', 'base64'), text: made.text };
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const extensionDir = await buildExtension();
  const { context, profileDir } = await launchExtensionContext({
    extensionDir,
    width: VIEW.width,
    height: VIEW.height,
    scale: SCALE,
  });
  try {
    const pages = {
      'chat.example.com': await readFile(path.join(HERE, 'chat-thread.html')),
      'assistant.example.org': await readFile(path.join(HERE, 'chat-composer.html')),
    };
    for (const [host, body] of Object.entries(pages)) {
      await context.route(`https://${host}/**`, (route) =>
        route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body }),
      );
    }

    const page = context.pages()[0] ?? (await context.newPage());
    await fitViewport(page, VIEW);
    await page.goto(THREAD_URL);
    await findServiceWorker(context);

    // 1. Select: Spool outlines the panel under the pointer.
    const framesBefore = await frameCount(context);
    await startCapture(page);
    await waitForOverlay(page);
    const panel = await page.evaluate(() => {
      const r = /** @type {Element} */ (document.querySelector('#thread')).getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    });
    const point = { x: panel.x + panel.width / 2, y: panel.y + panel.height / 2 };
    await page.mouse.move(point.x - 40, point.y - 30);
    await page.mouse.move(point.x, point.y, { steps: 4 });
    await page.waitForTimeout(500);
    await shoot(page, 'select.png');

    // 2. Scroll: Auto starts by itself, goes down to the end and then up to the top.
    await clickSelect(page, point.x, point.y);
    await pollUntil(async () => (await frameCount(context)) >= framesBefore + 6, {
      timeoutMs: 60_000,
      message: 'the capture did not start',
    });
    await shoot(page, 'scroll.png');
    let frames = -1;
    let quietSince = Date.now();
    await pollUntil(
      async () => {
        const now = await frameCount(context);
        if (now !== frames) {
          frames = now;
          quietSince = Date.now();
        }
        const { top } = await scrollState(page, '#thread');
        return top <= 1 && Date.now() - quietSince > 3000;
      },
      { timeoutMs: 180_000, intervalMs: 250, message: 'Auto did not reach the top of the thread' },
    );
    console.log(`the capture has ${frames - framesBefore} steps`);

    // 3. Paste: finish. Screenshot 1 is on the clipboard, and the numbered row stays.
    await page.keyboard.press('Enter');
    const title = await waitForText(page, /^Screenshot 1 of \d+ is on your clipboard$/, 120_000);
    const count = Number(/of (\d+)/.exec(title)?.[1]);
    console.log(title);
    await page.mouse.move(40, 300);
    await page.waitForTimeout(800);
    await shoot(page, 'numbered-row.png');

    // 4. Another tab: the command of Alt+Shift+V opens the same row. Click 1, then paste twice.
    const chat = await context.newPage();
    await chat.goto(COMPOSER_URL);
    await chat.bringToFront();
    await chat.click('#editor');
    await startShelf(chat);
    await waitForText(chat, 'Click 1 to start.');
    await pressCardButton(chat, 'Copy screenshot 1');
    await waitForAx(chat, 'button', 'Screenshot 1 is on the clipboard');
    await chat.click('#editor');
    for (const n of [1, 2]) {
      await chat.keyboard.press(PASTE);
      await chat.waitForFunction((k) => document.querySelectorAll('#files .file').length === k, n);
      await waitForAx(chat, 'button', `Screenshot ${n + 1} is on the clipboard`);
    }
    await chat.mouse.move(60, 300);
    await chat.waitForTimeout(800);
    await shoot(chat, 'paste-card.png');

    // 5. Desktop app: the small window, for an application that is not a browser tab.
    const opened = context.waitForEvent('page');
    await pressCardButton(page, 'Desktop app');
    const win = await opened;
    await win.waitForFunction(() => document.body.dataset['state'] === 'ready', null, { timeout: 60_000 });
    await fitViewport(win, SMALL_WINDOW);
    await win.keyboard.press('Space');
    await win.waitForTimeout(1200);
    // On a desktop the frame of the window takes some of the 560 px, so the picture stops above
    // the empty strip that the test browser (it has no frame) shows at the bottom.
    await shoot(win, 'desktop-window.png', { width: SMALL_WINDOW.width, height: 520 });

    // 6. Why: the whole capture as one image against AI screenshot 1, from the capture itself.
    const capture = await win.evaluate(async () => {
      const debug = /** @type {any} */ (globalThis).spoolDebug;
      return { full: await debug.getFullBase64(), tile: await debug.getTileBase64(0) };
    });
    const compared = await comparePicture(chat, { ...capture, count });
    await save('tall-image-or-screenshots.png', compared.png);
    console.log(compared.text);
  } finally {
    await context.close().catch(() => undefined);
    await rm(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => undefined);
    await removeBuild(extensionDir);
  }
}

await main();
