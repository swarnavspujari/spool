// @ts-check
/**
 * Clipboard fallback of the service worker (docs/contracts.md 7.1, step 3, and 7.4). A page script
 * (the toast, the card of Alt+Shift+V) writes the clipboard itself, in the user's gesture. When
 * that fails, the worker writes the output (an AI screenshot or the full image) with
 * `navigator.clipboard`, which extension service workers have: with the `clipboardWrite`
 * permission an image write needs no focus, no gesture and no tab.
 *
 * Checked on Windows 11, headed, with the unpacked extension (2026-12-05): `navigator.clipboard`,
 * `navigator.clipboard.write` and `ClipboardItem` exist in the worker, and a PNG write from the
 * worker lands on the system clipboard, also with every browser window minimized and another
 * application in front. Chrome for Testing 158.0.8127.18 (Playwright) and Google Chrome stable
 * 158.0.8127.108 (extension loaded through DevTools `Extensions.loadUnpacked`). Not checked: the
 * minimum version (120), Edge, Brave, macOS, Linux.
 *
 * It is feature-detected: a browser without the API gives `false`, never an exception. The worker
 * only writes. Spool never reads the clipboard (`npm run policy` forbids it).
 */

import { base64ToBytes } from '../render/util.js';

/**
 * @typedef {Object} ClipboardEnv
 * @property {{ clipboard?: { write?: (items: any[]) => Promise<void> } }} [navigator]
 * @property {any} [ClipboardItem]
 */

/**
 * Writes a PNG to the clipboard.
 * @param {string} pngBase64  Standard base64, without a data-URL prefix.
 * @param {ClipboardEnv} [env]  Default: the worker global scope.
 * @returns {Promise<boolean>}  True when the write worked.
 */
export async function writeImageToClipboard(pngBase64, env = /** @type {any} */ (globalThis)) {
  const write = env.navigator?.clipboard?.write;
  const Item = env.ClipboardItem;
  if (typeof write !== 'function' || typeof Item !== 'function') return false;
  try {
    const blob = new Blob([base64ToBytes(pngBase64)], { type: 'image/png' });
    await write.call(env.navigator?.clipboard, [new Item({ 'image/png': blob })]);
    return true;
  } catch {
    return false;
  }
}
