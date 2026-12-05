// @ts-check
/**
 * The host name of the page that a capture comes from. The shelf shows it ("5 AI screenshots from
 * github.com, 4 min ago"), so that the user sees where the pixels come from before they put them
 * into another page.
 *
 * Only the host name is kept: no scheme, no port, no path, no query, no fragment. The caller
 * passes the URL of the sender of a message (the browser's own value), never a URL that the page
 * wrote in a field.
 *
 * Pure: no `chrome.*`, no DOM.
 */

import { isSourceHost } from '../shared/protocol.js';

/**
 * A `blob:` URL has no host of its own: its origin is the page that made it, so the host is the
 * one of the inner URL (`blob:` + `<web scheme>//chat.example/<uuid>` gives `chat.example`). Only one level: a
 * blob URL inside a blob URL does not exist.
 * @param {unknown} url  For example `sender.url` of a message from a content script.
 * @returns {string}  `URL.hostname` ("github.com", "[::1]", punycode for a non-ASCII name), or ''
 *   when there is none (a local file, a page without a host, a value that is not a URL).
 */
export function sourceHostOf(url) {
  if (typeof url !== 'string' || url === '') return '';
  let host;
  try {
    const parsed = new URL(url);
    host = parsed.protocol === 'blob:' ? innerHost(parsed.pathname) : parsed.hostname;
  } catch {
    return '';
  }
  return isSourceHost(host) ? host : '';
}

/**
 * The host of the URL inside a `blob:` URL, or '' when the inner URL is not a web URL.
 * @param {string} inner  The path of the blob URL: the URL of the page that made it.
 * @returns {string}
 */
function innerHost(inner) {
  const parsed = new URL(inner);
  return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.hostname : '';
}
