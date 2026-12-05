// @ts-check
/**
 * Pure model of the welcome page and of the address of the options page (docs/contracts.md
 * section 6.3). It holds the words and the choices, and no DOM and no `chrome.*`, so Node can
 * test it.
 *
 * The welcome page teaches the flow and the two keys. It says nothing about folders except one
 * quiet line that leads to Settings: Spool copies first and saves only when asked.
 *
 * Text may mark a part in bold with `**`. The page turns each pair into a `<strong>` element with
 * `createElement` (never markup).
 */

import { defaultShortcut, platformKind, plainPasteLabel, pasteLabel } from '../lib/keys.js';
import { joinPlace } from '../lib/labels.js';
import { DEFAULT_SUBFOLDER, WELCOME_HASH } from '../shared/constants.js';

export { platformKind };

/** @typedef {import('../lib/keys.js').Platform} Platform */

/** The place that "Choose a folder" makes: a Screenshots folder in the folder that the user picks. */
export const PICTURES_PLACE = joinPlace('Pictures', DEFAULT_SUBFOLDER);

/**
 * Words that depend on the system.
 * @param {Platform} platform
 * @returns {{ paste: string, plainPaste: string }}
 *   `plainPaste`: the chord that pastes text only.
 */
export function systemWords(platform) {
  return {
    paste: pasteLabel(platform).text,
    plainPaste: plainPasteLabel(platform).text,
  };
}

/**
 * @param {string} text
 * @returns {string}
 */
function bold(text) {
  return `**${text}**`;
}

/**
 * The welcome page: three steps, the rest of the flow, a note about the paste key, and one quiet
 * line that points to the folder setting.
 * @param {{ platform: Platform, startKey?: string, insertKey?: string }} input
 *   `startKey`, `insertKey`: the keys of the two commands, written for the system. A missing value
 *   means the manifest default for the system, and '' means that the browser has no key for it.
 * @returns {{
 *   heading: string,
 *   steps: string[],
 *   rest: string,
 *   note: string,
 *   files: { text: string, link: string, hash: string },
 * }}
 */
export function describeWelcome({ platform, startKey, insertKey }) {
  const system = systemWords(platform);
  const start = startKey ?? defaultShortcut(platform, 'start');
  const insert = insertKey ?? defaultShortcut(platform, 'insert');
  const first =
    start === ''
      ? 'Click the Spool button in the toolbar and choose the area.'
      : `Press ${bold(start)} and choose the area.`;
  const rest =
    insert === ''
      ? 'For the rest, set a key for Paste last capture in Settings. ' +
        'Press it in your chat, click 1, then paste once per screenshot.'
      : `For the rest, press ${bold(insert)} there, click 1, then paste once per screenshot.`;
  return {
    heading: 'Welcome to Spool',
    steps: [
      `${first} Spool scrolls it for you.`,
      // The finish button of the control bar reads "Copy" with the default settings (overlay.js).
      `Press ${bold('Copy')}. Screenshot 1 is on your clipboard.`,
      'Paste it in your chat.',
    ],
    rest,
    note: `Paste with ${system.paste}. ${system.plainPaste} pastes text only, so the image would vanish.`,
    files: {
      text: 'Want files as well?',
      link: 'Choose a folder in Settings.',
      hash: 'save',
    },
  };
}

/**
 * What an address of the options page shows. `#welcome` is the welcome page. Every other address
 * is the settings; `#save`, `#setup` and `#reconnect` land on the folder block of the Saving
 * group (older toasts and the capture page open them).
 * @param {string} hash  `location.hash`, with the `#`.
 * @returns {{ view: 'welcome' | 'settings', target: 'folder' | null }}
 */
export function describeRoute(hash) {
  if (hash === `#${WELCOME_HASH}`) return { view: 'welcome', target: null };
  const toFolder = hash === '#save' || hash === '#setup' || hash === '#reconnect';
  return { view: 'settings', target: toFolder ? 'folder' : null };
}

/**
 * Splits text at `**` into plain and bold parts.
 * @param {string} text
 * @returns {Array<{ text: string, strong: boolean }>}
 */
export function richParts(text) {
  return text
    .split('**')
    .map((part, i) => ({ text: part, strong: i % 2 === 1 }))
    .filter((part) => part.text !== '');
}
