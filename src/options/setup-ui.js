// @ts-check
/**
 * The welcome page of the options page. The words are in setup-model.js. This file builds the DOM
 * from them with `createElement` and `textContent` (never markup) and reads the keys of the two
 * commands from the browser. The page teaches the flow and says nothing about folders, except
 * one quiet line that opens the folder block of the settings.
 */

import { defaultShortcut, keyLabel } from '../lib/keys.js';
import { COMMANDS } from '../shared/constants.js';
import { describeWelcome, platformKind, richParts } from './setup-model.js';

/**
 * What the page gives to the welcome UI.
 * @typedef {Object} SetupHost
 * @property {(hash: string) => void} open  Opens an address of the options page ("save").
 */

/**
 * @template {HTMLElement} T
 * @param {string} id
 * @param {new () => T} type
 * @returns {T}
 */
function byId(id, type) {
  const node = document.getElementById(id);
  if (!(node instanceof type)) throw new Error(`Missing element: ${id}`);
  return node;
}

/**
 * Sets the text of an element. A part between `**` becomes `<strong>`.
 * @param {HTMLElement} node
 * @param {string} text
 */
function setRich(node, text) {
  node.replaceChildren(
    ...richParts(text).map((part) => {
      if (!part.strong) return document.createTextNode(part.text);
      const strong = document.createElement('strong');
      strong.textContent = part.text;
      return strong;
    }),
  );
}

/**
 * @param {SetupHost} host
 */
export function createSetupUi(host) {
  const platform = platformKind(
    /** @type {any} */ (globalThis.navigator)?.userAgentData?.platform ??
      globalThis.navigator?.platform ??
      '',
  );

  const welcome = byId('welcome', HTMLElement);
  const heading = byId('welcome-heading', HTMLElement);
  const steps = byId('welcome-steps', HTMLElement);
  const rest = byId('welcome-rest', HTMLElement);
  const note = byId('welcome-note', HTMLElement);
  const filesText = byId('welcome-files-text', HTMLElement);
  const filesLink = byId('welcome-files-link', HTMLButtonElement);

  /**
   * The keys of the two commands, written for the system. Until the browser has answered the page
   * shows the keys of the manifest.
   * @type {{ start?: string, insert?: string }}
   */
  const keys = {};
  /** The folder link opens this address. */
  let filesHash = 'save';

  function render() {
    const view = describeWelcome({ platform, startKey: keys.start, insertKey: keys.insert });
    heading.textContent = view.heading;
    steps.replaceChildren(
      ...view.steps.map((text) => {
        const li = document.createElement('li');
        setRich(li, text);
        return li;
      }),
    );
    setRich(rest, view.rest);
    note.textContent = view.note;
    filesText.textContent = view.files.text;
    filesLink.textContent = view.files.link;
    filesHash = view.files.hash;
  }

  /** Reads the keys of the two commands: the welcome page names the keys that the browser has. */
  async function readKeys() {
    try {
      const commands = await chrome.commands.getAll();
      const keyOf = (/** @type {string} */ name) =>
        commands.find((c) => c.name === name)?.shortcut ?? '';
      // Written for the system: a Mac gets "⌃⇧S", a PC "Alt+Shift+S".
      keys.start = keyLabel(keyOf(COMMANDS.START), platform).text;
      keys.insert = keyLabel(keyOf(COMMANDS.INSERT), platform).text;
    } catch {
      keys.start = keyLabel(defaultShortcut(platform, 'start'), platform).text;
      keys.insert = keyLabel(defaultShortcut(platform, 'insert'), platform).text;
    }
  }

  filesLink.addEventListener('click', () => host.open(filesHash));

  return {
    /** Shows the welcome page (options.html#welcome). */
    async showWelcome() {
      welcome.hidden = false;
      render();
      await readKeys();
      render();
    },

    hideWelcome() {
      welcome.hidden = true;
    },
  };
}
