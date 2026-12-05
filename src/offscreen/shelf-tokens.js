// @ts-check
/**
 * Shelf tokens (docs/contracts.md 7.8). The service worker holds no state, so the offscreen
 * document keeps the tokens. A token is made by the worker for one `insert-capture` command, and
 * it lets the shelf of ONE document of ONE tab read ONE capture (the last one at that time):
 *
 * - it belongs to one tab, and a request from another tab fails with E_FORBIDDEN_SENDER;
 * - it belongs to the document that got the config with the token (`documentId`, when the grant
 *   names one): a request from another document of the same tab (the tab went to another page)
 *   fails the same way;
 * - it is bound to the capture that was the last one when it was granted (`sessionId`, or null
 *   when there was none). `check` returns that ID and the caller serves only that capture, so a
 *   shelf that stays open never reads a newer capture than the one it shows;
 * - it ends after `ttlMs`, when the tab closes (`revokeTab`), and when a new
 *   token is granted for the same tab;
 * - at most `max` tokens live at once. The oldest one goes first.
 *
 * A token that ran out of time is remembered for a while (at most `max`), so its shelf hears
 * E_CAPTURE_EXPIRED rather than "unknown". Time goes through `now`, so tests run in Node. A token
 * is never written anywhere.
 */

import { MAX_SHELF_TOKENS, SHELF_TOKEN_TTL_MS } from '../shared/constants.js';
import { ERR, SpoolError } from '../shared/protocol.js';

const MSG_EXPIRED = 'This capture has expired here. Press Alt+Shift+V again.';
const MSG_FORBIDDEN = 'Sender not allowed.';

/**
 * @typedef {Object} TokenInfo
 * @property {number} tabId
 * @property {string | undefined} documentId
 * @property {string | null} sessionId
 * @property {number} expiresAt
 */

/**
 * @param {{ now?: () => number, ttlMs?: number, max?: number }} [options]
 */
export function createShelfTokens(options = {}) {
  const { now = () => Date.now(), ttlMs = SHELF_TOKEN_TTL_MS, max = MAX_SHELF_TOKENS } = options;

  /**
   * Insertion order is age: oldest first.
   * @type {Map<string, TokenInfo>}
   */
  const tokens = new Map();
  /**
   * Tokens that ran out of time, oldest first, at most `max`: their tab and document only.
   * @type {Map<string, { tabId: number, documentId: string | undefined }>}
   */
  const expired = new Map();

  function purgeExpired() {
    const t = now();
    for (const [token, info] of tokens) {
      if (info.expiresAt > t) continue;
      tokens.delete(token);
      expired.delete(token);
      expired.set(token, { tabId: info.tabId, documentId: info.documentId });
      while (expired.size > max) {
        const oldest = expired.keys().next();
        if (oldest.done) break;
        expired.delete(oldest.value);
      }
    }
  }

  /**
   * True when a request of `tabId` and `documentId` may use a token of `owner`.
   * @param {{ tabId: number, documentId: string | undefined }} owner
   * @param {number} tabId
   * @param {string | undefined} documentId
   */
  function ownedBy(owner, tabId, documentId) {
    if (owner.tabId !== tabId) return false;
    return owner.documentId === undefined || documentId === undefined || owner.documentId === documentId;
  }

  return Object.freeze({
    /**
     * Registers a token for a tab and binds it to a capture. Ends the older tokens of that tab.
     * @param {string} token
     * @param {number} tabId
     * @param {string | null} [sessionId]  The session of the last capture now, or null for none.
     * @param {string} [documentId]  The document that gets the token. Missing: not checked.
     */
    grant(token, tabId, sessionId = null, documentId) {
      purgeExpired();
      for (const [other, info] of tokens) if (info.tabId === tabId) tokens.delete(other);
      tokens.delete(token);
      expired.delete(token);
      tokens.set(token, { tabId, documentId, sessionId, expiresAt: now() + ttlMs });
      while (tokens.size > max) {
        const oldest = tokens.keys().next();
        if (oldest.done) break;
        tokens.delete(oldest.value);
      }
    },

    /**
     * Throws unless the token is alive and belongs to this tab (and document, when both are
     * known). A token of another tab or document: E_FORBIDDEN_SENDER. A token that ran out of
     * time: E_CAPTURE_EXPIRED. An unknown token: E_SESSION_NOT_FOUND.
     * @param {string} token
     * @param {number} tabId
     * @param {string} [documentId]
     * @returns {string | null}  The session that the token is bound to (null: no capture then).
     */
    check(token, tabId, documentId) {
      purgeExpired();
      const info = tokens.get(token);
      if (info === undefined) {
        const gone = expired.get(token);
        if (gone === undefined) throw new SpoolError(ERR.SESSION_NOT_FOUND, MSG_EXPIRED);
        if (!ownedBy(gone, tabId, documentId)) throw new SpoolError(ERR.FORBIDDEN_SENDER, MSG_FORBIDDEN);
        throw new SpoolError(ERR.CAPTURE_EXPIRED, MSG_EXPIRED);
      }
      if (!ownedBy(info, tabId, documentId)) throw new SpoolError(ERR.FORBIDDEN_SENDER, MSG_FORBIDDEN);
      return info.sessionId;
    },

    /**
     * Ends every token of a tab (the tab closed).
     * @param {number} tabId
     */
    revokeTab(tabId) {
      for (const [token, info] of tokens) if (info.tabId === tabId) tokens.delete(token);
      for (const [token, info] of expired) if (info.tabId === tabId) expired.delete(token);
    },

    /** @returns {number} Tokens that are alive now. */
    get size() {
      purgeExpired();
      return tokens.size;
    },
  });
}
