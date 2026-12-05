// @ts-check
/**
 * The URL hash of the capture page (docs/contracts.md section 8): the session ID, then flags.
 *
 *   result.html#<sessionId>                 the page, in a tab
 *   result.html#<sessionId>&window          the compact tray, in a small window
 *   result.html#<sessionId>&save            opened to save: the Save button comes first
 *   result.html#<sessionId>&window&save
 *
 * The service worker builds the hash (`resultHash`) and the capture page reads it
 * (`parseResultHash`). Pure functions: no `chrome.*`, no DOM.
 */

import { RESULT_FLAGS } from '../shared/constants.js';

const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * @typedef {Object} ResultTarget
 * @property {string} sessionId  A lower case UUID v4, or '' when the hash has none.
 * @property {boolean} window    The compact tray layout (a small window next to a desktop app).
 * @property {boolean} save      The page was opened to save the capture.
 */

/**
 * The hash for a capture, without the "#".
 * @param {string} sessionId
 * @param {{ window?: boolean, save?: boolean }} [flags]
 * @returns {string}
 */
export function resultHash(sessionId, flags = {}) {
  if (typeof sessionId !== 'string' || !SESSION_ID_RE.test(sessionId)) {
    throw new RangeError('sessionId must be a lower case UUID v4');
  }
  let hash = sessionId;
  if (flags.window === true) hash += `&${RESULT_FLAGS.WINDOW}`;
  if (flags.save === true) hash += `&${RESULT_FLAGS.SAVE}`;
  return hash;
}

/**
 * Reads `location.hash` of the capture page. Never throws: a hash that does not start with a
 * session ID gives `sessionId: ''`, and an unknown flag is ignored. A hash with only a session ID
 * (version 1) is a page with no flags.
 * @param {unknown} hash  With or without the leading "#".
 * @returns {ResultTarget}
 */
export function parseResultHash(hash) {
  const text = typeof hash === 'string' ? hash.replace(/^#/, '') : '';
  const [id = '', ...flags] = text.split('&');
  if (!SESSION_ID_RE.test(id)) return { sessionId: '', window: false, save: false };
  return {
    sessionId: id,
    window: flags.includes(RESULT_FLAGS.WINDOW),
    save: flags.includes(RESULT_FLAGS.SAVE),
  };
}
