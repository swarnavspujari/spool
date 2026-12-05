// @ts-check
/**
 * Scrollbars in the capture, in both kinds.
 *
 * - Overlay scrollbar (macOS, Windows 11 when "Always show scrollbars" is off): it is drawn over
 *   the content and takes no room. `clientWidth` then holds the width of the scrollbar, the capture
 *   rect covers it, and the thumb would be in every frame at a new height. The agent sets
 *   `scrollbar-width: none` on the scroll target for the session (through the style jar, so the
 *   page is put back).
 * - Classic scrollbar (Windows with "Always show scrollbars", Linux): it takes room beside the
 *   content. The capture rect is the scroller's client box, which ends where the scrollbar begins,
 *   so neither the track nor the thumb is in a frame. The agent leaves `scrollbar-width` alone:
 *   hiding the scrollbar would make the content wider after the area was measured and move it.
 *
 * The test browser hides scrollbars. These tests turn them on (`showScrollbars`). The overlay group
 * also asks for overlay scrollbars with the switch `--enable-features=OverlayScrollbar`. Chromium
 * honours the switch on Windows and macOS and ignores it on Linux, where both groups get the
 * classic 15 px scrollbar. The session test therefore reads the kind of scrollbar from the page
 * (`offsetWidth` against `clientWidth` of the scroller), not from the platform, and checks the
 * contract of that kind. On Windows the two groups cover both kinds.
 *
 * What the session test checks in both kinds: no scrollbar pixel in the capture (the right edge of
 * the full image, where a track or a thumb would be, shows the same colour as the centre column in
 * every row), `scrollbar-width` during the session as described above, and the page put back
 * exactly afterwards. About the overlay thumb: it fades about 500 ms after a scroll and the frames
 * are taken later, so the pixel check alone would see it only in a frame taken early. A screenshot
 * 150 ms after a scroll shows the thumb (104 pixels in the right edge of a 300 px scroller), and
 * `scrollbar-width: none` removes it (0 pixels), which is why the fix is a style and not a wait.
 */
import { expect, test, waitForResult } from './fixtures.js';
import {
  beginCapture,
  clickSelect,
  diffSnapshots,
  dismissToast,
  scrollState,
  snapshotPage,
  stepUntil,
} from './driver.js';
import {
  CHAT_HEADER_CSS,
  PANEL,
  chatForeignProblems,
  panelBox,
  panelClickPoint,
} from './scenarios.js';
import { checkCapture, expectNoProblems } from './verify.js';

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('../test/helpers/png-decode.js').DecodedPng} DecodedPng */

/**
 * A scrollbar narrower than this (CSS px) takes no room. A classic scrollbar is at least 8 px wide
 * (15 px in Chromium); the panel of chat-inner.html has no border.
 */
const SCROLLBAR_SLACK_CSS = 2;
/** Width (CSS px) of the right edge of the capture that is searched for scrollbar pixels. */
const EDGE_CSS = 16;

/**
 * The panel's computed `scrollbar-width` and its widths.
 * @param {Page} page
 * @returns {Promise<{ scrollbarWidth: string, offsetWidth: number, clientWidth: number }>}
 */
function panelScrollbar(page) {
  return page.evaluate((selector) => {
    const el = /** @type {HTMLElement} */ (document.querySelector(selector));
    return {
      scrollbarWidth: getComputedStyle(el).scrollbarWidth,
      offsetWidth: el.offsetWidth,
      clientWidth: el.clientWidth,
    };
  }, PANEL);
}

/**
 * Columns of the right edge of `img` whose colour differs from the centre column in some row. Every
 * row of the chat capture is one flat colour across the whole width (a band, the sticky header or
 * the panel background), so a pixel of a scrollbar track or thumb shows up as a difference.
 * @param {DecodedPng} img
 * @param {number} scale
 * @returns {string[]} Problems, one per column.
 */
function rightEdgeProblems(img, scale) {
  const { width, height, channels, data } = img;
  const centre = Math.floor(width / 2);
  const edge = Math.min(width - centre - 1, Math.ceil(EDGE_CSS * scale));
  /** @type {string[]} */
  const problems = [];
  for (let x = width - edge; x < width; x++) {
    let rows = 0;
    let first = -1;
    for (let y = 0; y < height; y++) {
      const a = (y * width + x) * channels;
      const b = (y * width + centre) * channels;
      if (data[a] !== data[b] || data[a + 1] !== data[b + 1] || data[a + 2] !== data[b + 2]) {
        rows += 1;
        if (first < 0) first = y;
      }
    }
    if (rows > 0) {
      const at = (first * width + x) * channels;
      problems.push(
        `column ${x} (of ${width}) differs from the centre in ${rows} rows, first at row ${first}: ` +
          `rgb(${data[at]}, ${data[at + 1]}, ${data[at + 2]})`,
      );
    }
  }
  return problems;
}

// This spec steps by hand: Auto must not start by itself (the setting autoStart is on by default).
test.beforeEach(async ({ serviceWorker }) => {
  await serviceWorker.evaluate(() => chrome.storage.sync.set({ settings: { autoStart: false } }));
});

/**
 * The capture session with the scrollbars that the group's browser draws.
 * @param {{ page: Page, context: import('@playwright/test').BrowserContext,
 *   server: import('./server.mjs').FixtureServer, scale: number }} fixtures
 */
async function scrollbarSession({ page, context, server, scale }) {
  await page.goto(server.url('/chat-inner.html'));
  const bands = await page.evaluate(() => Number(document.documentElement.dataset['bands']));
  const box = await panelBox(page);
  const before = await snapshotPage(page, PANEL);
  const was = await panelScrollbar(page);
  expect(was.scrollbarWidth).toBe('auto');
  const takesRoom = was.offsetWidth - was.clientWidth > SCROLLBAR_SLACK_CSS;
  test.info().annotations.push({
    type: 'scrollbar',
    description: takesRoom
      ? `classic: takes ${was.offsetWidth - was.clientWidth} CSS px beside the content`
      : 'overlay: takes no room',
  });

  const point = panelClickPoint(box);
  await beginCapture(page, () => clickSelect(page, point.x, point.y));

  const during = await panelScrollbar(page);
  if (takesRoom) {
    // Left alone: hiding it would widen the content after the area was measured.
    expect(during.scrollbarWidth, 'scrollbar-width during the session (classic scrollbar)').toBe('auto');
    expect(during.clientWidth, 'the content width during the session (classic scrollbar)').toBe(was.clientWidth);
  } else {
    // Hidden for the whole session: it is drawn over the captured content.
    expect(during.scrollbarWidth, 'scrollbar-width during the session (overlay scrollbar)').toBe('none');
  }

  const steps = await stepUntil(page, {
    key: ['Space', 'ArrowDown'],
    atEnd: async () => {
      const s = await scrollState(page, PANEL);
      return s.top >= s.max - 1;
    },
  });
  expect(steps, 'the panel needs several steps').toBeGreaterThan(3);
  await page.keyboard.press('Enter'); // Done

  const result = await waitForResult(context);
  // The width is the client box: without the room of a classic scrollbar.
  const checks = await checkCapture(result, {
    scale,
    firstIndex: 0,
    lastIndex: bands - 1,
    widthCss: box.width,
    extraCss: CHAT_HEADER_CSS,
  });
  test.info().annotations.push({ type: 'capture', description: `${steps} steps; ${checks.summary}` });
  // Every band in order (the centre columns), and no scrollbar pixel at the right edge.
  await expectNoProblems(checks, scale, [
    ...chatForeignProblems(checks.bands),
    ...rightEdgeProblems(await result.decodeFull(), scale),
  ]);

  await dismissToast(page);
  const after = await panelScrollbar(page);
  expect(after.scrollbarWidth, 'scrollbar-width after the session').toBe('auto');
  expect(after.clientWidth, 'the content width after the session').toBe(was.clientWidth);
  expect(diffSnapshots(before, await snapshotPage(page, PANEL)), 'page state after the capture').toEqual([]);
}

test.describe('overlay scrollbars', () => {
  test.use({ showScrollbars: true, extraBrowserArgs: ['--enable-features=OverlayScrollbar'] });

  test('scrollbar: the browser draws an overlay scrollbar (the setup of this spec works)', async ({
    page,
    server,
  }) => {
    // Chromium on Linux keeps a classic 15 px scrollbar with this switch. The session test below
    // reads the kind from the page and checks the classic contract there.
    test.skip(process.platform === 'linux', 'Chromium on Linux ignores the overlay scrollbar switch');
    await page.goto(server.url('/chat-inner.html'));
    const sizes = await panelScrollbar(page);
    expect(sizes.clientWidth, 'an overlay scrollbar takes no room: client width equals the width').toBe(
      sizes.offsetWidth,
    );
  });

  test('scrollbar: no thumb in the frames, and the page is put back', scrollbarSession);
});

test.describe('classic scrollbars', () => {
  test.use({ showScrollbars: true });

  test('scrollbar: no track or thumb in the frames, and the page is put back', scrollbarSession);
});
