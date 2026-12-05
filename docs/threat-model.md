# Threat model

This document says what Spool can access, why it needs each permission, what protects each asset,
and which risks remain. It is written for reviewers, for store reviewers, and for people who want
to know what they are installing. To report a vulnerability, read [SECURITY.md](../SECURITY.md).
For the exact interfaces, read [contracts.md](contracts.md).

## Summary

- Spool runs only after the user starts it, with the toolbar button or a shortcut. The start
  shortcut is Alt+Shift+S (Control+Shift+S on a Mac). The Paste last capture shortcut is
  Alt+Shift+V (Control+Shift+V on a Mac). It opens the numbered row of the last capture in the
  current tab.
- Spool has no host permission. It reaches the active tab only through `activeTab`.
- No content script loads at page load. The service worker injects the page scripts on demand, into
  the top frame, in the isolated world. The overlay, the toast and the card of the last capture live
  in closed shadow roots.
- The page scripts act only on trusted events: real keys and clicks. A script on the page cannot
  press Spool's buttons or send it commands.
- Spool has no network access. No code makes a network request, and the Content Security Policy
  blocks it on the extension pages.
- Spool checks the sender and the exact shape of every message.
- Spool does not run in private windows (`"incognito": "not_allowed"`).
- Spool writes no file by default. Image data stays in memory until the user presses **Save**, or
  turns on "Save every capture" (`autoSave`, off by default, also for an existing install). Then Spool
  saves the files, to the folder the user chose, or to Downloads when no folder is chosen. A chosen
  folder never falls back to Downloads. The browser can page `Blob` memory to disk. See
  [Image data and the disk](#image-data-and-the-disk).
- During a capture, page scripts receive no image data. After the finish, the captured page
  receives the user's own capture bytes: the thumbnail, AI screenshot 1 for the clipboard, and one AI
  screenshot for each click on a number. The card of the last capture in another tab receives the
  thumbnail when it opens, and no screenshot until the user clicks a number on it. The full image
  reaches a page only when the user clicks **Copy full image**.
- The setting "Copy screenshot 1 when you finish" (`copyOnDone`, on by default) turns the clipboard
  write at the finish off. The page script enforces it. The service worker cannot, because it cannot
  see a click (see [Messages](#messages)).
- Spool makes no synthetic paste, no drop and no clipboard event. The card of the last capture writes
  nothing into a page. The user pastes with their own Ctrl+V. The card writes nothing to the clipboard
  until the user clicks a number on it (or presses Enter or Space on a focused number). After that it
  copies one screenshot at a time: after each trusted click, and 250 ms after each image paste that
  the user made. It acts only while it is visible, uncovered and at its real size, and only for the
  capture that was the last one when it opened. See [The card guard](#the-card-guard).
- While a numbered row is open in a tab, Spool reads the list of types of each trusted `paste`
  event in that tab, and nothing else of the event.
- Web pages cannot message Spool, because the manifest has no `externally_connectable`. Other
  extensions can send a message to it. Nothing happens, because Spool has no external message
  listener, and `npm run policy` forbids one.
- A Chrome Web Store install is signed by the store and updated by the browser. A zip install is
  not verified by the browser. See [Distribution and update trust](#distribution-and-update-trust).

## Assets and actors

| Asset | Why it matters |
|---|---|
| The content of the page the user selects | It can hold personal or confidential data. |
| The captured images and the saved files | They show the same data. |
| The user's browser session | An extension with wide access can act as the user. |

| Actor | What it can do |
|---|---|
| A web page the user captures | Run its own scripts. Change its own content. Watch events in its own DOM. |
| A web page that the user pastes into | Receives the pastes that the user makes, and can read its own `paste` events. |
| Another extension | Run in the same browser, with its own permissions. |
| Another program on the computer | Run as the same system user. Read and write the user's files and clipboard. |
| A browser assistant that clicks for the user | Produce trusted-looking input, depending on the browser. |
| The supplier of the release zip or of a development tool | Change the code before the user installs it. |

## What the extension can access, and when

| Context | Access | When |
|---|---|---|
| Service worker | Messages, `chrome.tabs`, `chrome.scripting`, `chrome.storage`, `chrome.offscreen`, `chrome.downloads`, and the clipboard (write only). | It wakes for an event and stops when idle. It holds no session state. |
| Page scripts | The DOM and the scroll position of the top frame of the active tab. After the finish: the thumbnail, AI screenshots on request (screenshot 1 at the finish), and the full image on **Copy full image**. The card in another tab: the thumbnail, and AI screenshots only after the user clicked a number on it. In a tab with a numbered row: the types of its trusted `paste` events. | After the user starts a capture or opens the card. They stop when the capture ends or the card closes. |
| Offscreen document | The image steps of open captures. The outputs of the last finished capture (AI screenshots, full image, thumbnail). The handle of the chosen save folder, and write access to that folder. | Steps: from the first frame until the finish has built the outputs. Outputs: until the next capture finishes, 60 minutes, or the need for memory. |
| Capture page | The outputs of the last capture. The clipboard, on a click or when its window gets the focus again. The chosen folder, with a click for the permission. | While its tab or window is open. |
| Settings page | The settings in `chrome.storage.sync`. The folder picker and the handle of the save folder. | While its tab is open. |

### Events that wake the service worker

| Event | Why Spool listens |
|---|---|
| `action.onClicked`, `commands.onCommand` | The user starts a capture (`start-capture`) or opens the card of the last capture (`insert-capture`). The id kept its old name, so a key that the user set stays. |
| `runtime.onMessage` | Messages from page scripts, the offscreen document and extension pages. `routeCheck()` checks each one first. |
| `runtime.onInstalled` | Opens the Welcome page, for the reason `install` only. |
| `tabs.onRemoved` | A closed tab ends that tab's unfinished captures and its card tokens. |

There is no listener for `runtime.onMessageExternal` or `runtime.onConnectExternal`. A message from
another extension never reaches a handler.

A capture registers `tabs.onActivated` for the time of one frame and removes it. Spool has no
listener for page loads, because Chrome has no filter for `tabs.onUpdated`, and the event would
wake the worker on every load in every tab. A page that unloads makes the page agent send
`page/cancel`, and an idle timer drops a capture whose page died without it. The manifest has no
`tabs` permission.

### Access to a tab

- `activeTab` gives temporary access to one tab, only after a user gesture on the extension: a click
  on the toolbar button or a shortcut. The access ends when the tab navigates or closes.
- The service worker checks the URL before it injects. It refuses browser pages and the web stores.
- The service worker takes the tab ID and window ID from `sender.tab`, never from a message field.
- The service worker checks that the tab is the active tab of its window before and after each
  capture. A capture that shows another tab never reaches the store.
- The offscreen document checks that a session belongs to the tab that sends the message, and to
  the document (`sender.documentId`) that opened it (see [Messages](#messages)).

### Isolation from the page

- The page scripts run in the isolated world. The page cannot read their variables or call their
  functions.
- The overlay, toast and card are in closed shadow roots. The page cannot reach them with
  `element.shadowRoot`, and it sees only the host element. The host has no attribute that shows the
  state of a capture.
- Their styles use a constructable stylesheet, which works when the page's Content Security Policy
  blocks `<style>` elements.
- A page can still style what the host inherits. `:host { all: initial !important }` resets every
  property except `direction`, `unicode-bidi` and custom properties, and it cannot undo a CSS `zoom`
  of an ancestor. The host of the overlay, the toast and the card also sets `zoom: 1`,
  `direction: ltr` and `unicode-bidi: isolate`. Their stylesheets use no custom property at run
  time, because a page can register a custom property for the whole document (`@property`) with a
  syntax that makes the card's value invalid: in a test that turned the card transparent with black
  text while the browser still reported it as visible. For the overlay the risk is a page that
  hides or distorts the capture controls, not a leak of data. An inherited zoom is checked by the
  card guard. The probe of each of these is in
  [browser-behavior.md](browser-behavior.md#hostile-page-styles).
- During a capture, page scripts receive no image data. The service worker sends each frame to the
  offscreen document. The agent gets only numbers: counts, heights and a seam status.
- After the finish, the page renderer of the captured tab receives the user's own capture bytes:
  AI screenshot 1 for the clipboard write (unless `copyOnDone` is off), the thumbnail for the toast,
  and one AI screenshot for each click on a number. The full image only when the user clicks **Copy
  full image**. The page agent is the least trusted context, so the service worker checks each
  request and gives the page a copy of the summary with only the known fields (`tiles` and
  `tileDetail` stay out). A page script cannot ask for these bytes, because the messages are sent
  from the isolated world only.
- The card of the last capture runs in any tab, also a tab of another site than the captured one.
  When it opens it receives only what it shows: the screenshot count, the size, the age, the host
  name of the captured page, the place of the saved files and the thumbnail (`toShelfSummary` in
  `src/sw/summary.js`). It gets no page title, no session ID and no warnings. It reads image bytes
  only after the user clicked a number on it: the screenshot of each number that the user clicks, the
  full image on **Copy full image**, and the screenshot after the one on the clipboard (fetched
  ahead, so that the write after the next paste has its bytes at once).
- The page scripts change the inline style of what is painted over the capture area (overlays,
  fixed elements) and of sticky elements: they hide the first two and set the insets of the third to
  `auto`. A style jar records each old value and restores it when the capture ends. This never
  changes the scrolled panel or an element that contains it. They also set `scroll-behavior: auto`
  on the scrolled element and on `<html>`, and hide a scrollbar that takes no room, with the same
  restore.
- The page scripts read page-controlled names (such as `document.title`) through the prototype
  accessors, so markup that shadows a name cannot change what Spool reads. The namespace
  `__spool` is an own property that markup cannot replace.
- Every listener acts only on trusted events (`event.isTrusted`). A page can send fake keyboard and
  pointer events to the window, and Spool ignores them. A page cannot press the finish button or
  Cancel, select an area, or scroll the capture with a fake event. A fake `pagehide` does not cancel
  a capture either. A fake `paste` event does not make the tray advance.

A trusted event is real input from the browser. A browser assistant that clicks for the user can
produce trusted input, depending on the browser. Do not let such an assistant act in a tab while
a numbered row is open.

### The card guard

The card of the last capture offers pixels of one site to a page of another site, so the page it
sits in is treated as hostile. The page cannot read the card (closed shadow root) and cannot press
its buttons (trusted events only). What it can try is to make the user press them without knowing,
or to get the clipboard without any press. The card guards against this:

- **Nothing before the user's action (review finding S2).** The card writes nothing to the clipboard,
  asks the worker for no screenshot and asks the worker to write nothing, until one trusted action on
  the card itself: a click on a number, or Enter or Space while a number has the focus. That action is
  the user's consent to share this capture with this page, made on a card that names both ends and
  has passed the guard below. The card opens with "Click 1 to start." and number 1 standing out.
  Release candidates of version 2.0 put screenshot 1 on the clipboard when the card opened; a page
  that the user had granted `clipboard-read` read it by polling, with no paste and no click.
  `e2e/shelf-guard.spec.js` checks that such a page now reads nothing until the click.
- **One guard for the whole card.** It watches the card from the moment it opens until it closes.
  The card is ready while all of this holds, and only after it has held for 400 ms:
  - `IntersectionObserver` v2 (`trackVisibility`, `delay: 100`) says that nothing covers the card,
    also an element that ignores the pointer. A browser without v2 keeps the rest.
  - **The card is at its real size and wholly inside the window (review finding S1).** v2 does not
    see a CSS `zoom`: the host inherits the zoom of `<html>`, and `all: initial` cannot undo it. A
    page that set `html { zoom: 0.1 }` and undid it for its own body shrank the card to 36 px, and v2
    still said "visible". The card checks its effective zoom (`currentCSSZoom` is 1; the browser's
    own page zoom is not part of it), that the box of its host is the window less its scroll bars,
    and that the card is 360 × 360 CSS px (or as large as a small window lets it be) inside what the
    user can see, each within 1 px. The window and what is in sight are read from
    `visualViewport`, which a page cannot make larger than the screen: a scroll bar that it styles
    only takes room, and `documentElement.clientWidth`, which a quirks-mode page sets through the
    width of `<html>`, is not used. Anything else counts as covered. A `ResizeObserver` on the device pixels of the card (which the
    browser reports before it paints) and a resize of the window start the 400 ms again when the size
    comes back, so a page cannot shrink the card while the user aims and restore it for the click.
- **Every action that brings bytes into the page or writes the clipboard asks the guard first, in the
  same task:** a click on a number, **Copy full image**, each write after a paste, and the fetch of
  the next screenshot. When the guard is not ready, nothing is fetched and nothing is written, and the
  card says "Something on this page covers Spool. Click again in a moment." When waiting cannot help
  (a CSS zoom or a card that is not at its size: "This page changes the size of Spool, so it cannot
  copy here. Use Open or Desktop app."; a window too small for the card: "The window is too small for
  Spool to copy. Make it larger, or use Open or Desktop app."), it says that instead. **Open** and
  **Desktop app** bring nothing into the page and need no guard.
- The card puts itself back above what covers it, at most once a second.
- **The card names both ends in every state:** "5 AI screenshots from github.com" and "Into
  chat.example.com". It reads the destination from `location.hostname`, which markup cannot replace.
  For a `blob:` page it uses the host of the origin. A page with no host name says "Into this page
  (no web address)". The line is never left out. The source is the host of the captured page, which
  the worker reads from `sender.url` (`src/lib/source-host.js`): a `blob:` page has the host of the
  URL inside it, and only a local file has none ("from a local page"). A page cannot say where it is
  from, because `page/session-open` has no such field.
- **A frame (review finding S3).** When the focus of the page is in an `<iframe>` (or another frame
  owner, also inside an open shadow root of the page), the user's Ctrl+V goes into that frame, often
  a third-party site, not into the page that the line names. The card then says "Into a frame on
  chat.example.com", follows the focus as it moves, and starts with paste-to-advance off (the card
  cannot see a paste inside a frame).
- **The card has one size in every state** (loading, empty, a capture of 2 or of 60 screenshots,
  expired). A page can find the outline of a card with hit tests (`elementsFromPoint` reports the
  host element and honors `pointer-events`). An outline that followed the content would tell the page
  whether a capture exists and how long it is. The shadow tree itself stays unreadable.
- **Another tab or window.** When its tab is hidden or the window loses the focus to another window,
  the tray lets go of the clipboard and waits for the next click. A paste after the user comes back is
  not taken for a paste of Spool's screenshot, so the tray does not write the next one over what
  another tab put on the clipboard.

The toast has no such guard and does not check its own size. It only offers the capture that its own
page just made, and the page already shows that content (see the note on cross-origin frames in
[The clipboard and the card](#the-clipboard-and-the-card)). It shares the hardened stylesheet. In the
captured tab the finish is the user's action, so the toast keeps the copy of screenshot 1 at the
finish (unless `copyOnDone` is off).

Version 1 had a synthetic paste, a search for a message box and a check that kept it out of frames.
They are gone, together with the findings that went with them: there is nothing to paste into a
frame, and there is no cross-site paste surface. A numbered row can copy to the clipboard, and
nothing more.

Every use of the card is cross-origin, so a separate confirmation dialog would show every time and
turn into a reflex. The click on a number is the confirmation: it is the action the user came for,
on a card that names both ends.

**What a hostile page can still do once the user has clicked a number there.** The click shares this
capture with this page, and the rest follows from it:

- The page receives every screenshot that the user pastes into it. This is the purpose of the card.
- A page with a granted `clipboard-read` permission can read the clipboard whenever it has the
  focus. It gets each screenshot that the user clicks, the full image after **Copy full image**, and
  the next screenshot that paste-to-advance loads 250 ms after each image paste, before the user has
  pasted it: one screenshot ahead of the user. It cannot make the tray advance by itself, because it
  cannot make a trusted paste, but the user's paste of any image (also one of their own) advances it.
  Turn "Load the next one after each paste" off on the card for such a page.
- The page can show its own text that asks the user to click more numbers or **Copy full image**. The
  card still names both ends, and each such click is a real one on the real card.
- The renderer of the page holds the bytes of the screenshots that the card fetched: the clicked
  ones and the one fetched ahead. Only a compromised renderer (a browser bug) could read them.
- The page can stop a paste event before the tray sees it, or style the card so that the guard never
  passes (a zoom, `inert`, `content-visibility`). The card then does nothing by itself: a loss of
  convenience, not of data.

### Messages

- Every receiver calls `routeCheck()` first. It checks the target, the protocol version, the type,
  the sender and every field.
- The sender check uses the extension ID and the sender URL. A message from a page script is valid
  only from the top frame of a tab. Extension pages are known by their path.
- Each message type has a list of allowed senders. The capture page cannot send a message that only
  the service worker may send.
- A message with an extra field is not valid. Session IDs are random UUIDs.
- `page/cancel` does nothing when the session does not exist or no offscreen
  document exists. They never create the offscreen document, so a repeat or a late message has no
  effect.
- **A session, a token and the last capture are bound to the document as well as the tab.** The
  service worker takes `sender.documentId` and passes it to the offscreen document, which records it
  when a session opens and when a token is granted. A later request from another document of the
  same tab (the next page, after a navigation) gets the same error as for a capture that does not
  exist. A session ID or a token that was handed to one page is useless to the page that loads next
  in that tab. This makes "a token dies with its page" true without a listener for page loads, which
  version 1 could not say. A sender without a `documentId` is refused.
- A request for the outputs of a capture works only from the tab and the document of that capture.
  The service worker takes the tab from `sender.tab`, and the offscreen document checks that the
  last capture belongs to that session, tab and document. Another tab gets the same error as for a
  capture that does not exist.
- The card uses a token. The service worker makes a random token (a UUID) for each press of the
  shortcut, only when no agent is active in the tab, and registers it with the offscreen document for
  that tab and document **before** it installs the config that holds it. The token ends after 60
  minutes (the lifetime of the capture), when its tab closes, when a new token is made for the same
  tab, when more than 8 tokens exist (the oldest goes first), and when the offscreen document closes.
  It is useless to any other document, also the next page of the same tab.
- A token is bound to a capture, not only to a tab. The offscreen document stores the session ID of
  the last capture at the time of the grant, and serves only that capture. When a newer capture
  exists, the card says "A newer capture exists. Press Alt+Shift+V again." (it shows the real key).
  So an open card cannot hand out the capture that the user made later in another tab. A capture
  that is gone says why, with the key that leads on: "A newer capture replaced this one. Press
  Alt+Shift+V again.", "This capture has expired. Capture again with Alt+Shift+S." or (the worker
  no longer knows it) "This capture has ended. Capture again with Alt+Shift+S."
- **`copyOnDone` is enforced by the page script, not by the worker.** The worker serves
  `page/get-tile` for the finish and for a click on a number alike, and it cannot see a click, so a
  setting that says "do not copy at the finish" cannot be checked there. The same holds for "a
  trusted click comes first" in the card: the worker serves `page/shelf-get` and
  `page/shelf-clipboard-fallback` to any valid token of the tab and document. The rules live in the
  page script, where the trusted event is visible. Only a compromised renderer of a tab that Spool
  was injected into could ask for more, and then it could ask only for the capture that the token
  names: the user's own, captured on another site, which the user opened the card to share.
- Only the offscreen document may send `sw/download`. The service worker accepts only `blob:` URLs
  of its own extension and only clean relative paths (no `..`, no drive letter, no forbidden
  character, at most 4 folder levels). It starts them with `saveAs: false` and
  `conflictAction: 'uniquify'`.
- An image over 40 MiB (`MAX_TRANSFER_BYTES`) does not travel in a message. The request fails and
  the user uses the saved files or the AI screenshots.
- The service worker creates, closes and checks the offscreen document one action at a time, and
  sends the first message of a session in the same locked step that creates the document.
- The manifest has no `externally_connectable` entry, so **web pages** cannot send messages to
  Spool. **Other extensions can** send messages to any extension. Spool answers none of them,
  because it registers no `runtime.onMessageExternal` and no `runtime.onConnectExternal` listener.
  Its `runtime.onMessage` listeners also refuse a sender whose `id` is not Spool's own. `npm run
  policy` fails when either external name appears anywhere in `src/`, so the guard does not depend
  on a reviewer remembering it. It also fails on `world: 'MAIN'`: page scripts run in the isolated
  world and never in the page's own. The manifest has no `web_accessible_resources` entry, so a page
  cannot load Spool's files.

### Data in memory

- The service worker passes each frame to the offscreen document at once and does not keep it.
- The offscreen document stores each step as a PNG blob, plus a small luminance signature for the
  seam check.
- After the finish, it builds the full image, the AI screenshots and the thumbnail. It keeps at
  most 2 decoded images in memory, closes the others at once, and encodes the full PNG in strips of
  512 rows. Then it frees the steps.
- It keeps the outputs of one capture, the **last capture**. A new finished capture replaces it. It
  also ends after 60 minutes (`LAST_CAPTURE_TTL_MS`), or when a new frame needs the memory. While it
  exists, the offscreen document stays open.
- Spool never writes image data to `chrome.storage`, IndexedDB, Cache Storage or the origin private
  file system. The saves that the user asked for (or that `autoSave` makes) are the one exception:
  files go into the chosen folder (File System Access API) or, with no folder chosen, through
  `chrome.downloads` into Downloads. The clipboard is the other place, and the user asked for each
  write.
- IndexedDB holds one thing: the handle of the chosen folder and the names of the folders below it
  (`src/ui/folder-store.js`). A handle is a reference, not data. `npm run policy` allows IndexedDB
  in this file only.

## Permissions

Each permission, why it exists, and what it does not allow:

| Permission | Why Spool needs it | What it does not allow |
|---|---|---|
| `activeTab` | Temporary access to the tab where the user starts a capture. Spool needs it to inject the page scripts, read the tab URL and call `captureVisibleTab`. | Access to any other tab. Access without a user gesture. |
| `scripting` | `chrome.scripting.executeScript` injects the page scripts into the top frame of the active tab. | Injection into a tab without `activeTab` access. The alternative, `content_scripts` on all sites, would need host access. |
| `offscreen` | The service worker has no DOM and can stop at any time. The offscreen document decodes and crops images, holds the session store, and makes the `blob:` URLs that downloads need (a worker has no `URL.createObjectURL`). It uses the reason `BLOBS`. | Access to web pages. It is an extension page. |
| `storage` | Settings in `chrome.storage.sync` under the key `settings`, and one number in `chrome.storage.session`: `lastSaveDownloadId`, the browser's ID of the first file of the last save to Downloads, for **Show in folder**. (Version 1 also kept three counters in `chrome.storage.local`. Version 2 does not use them.) | Storage of image data. |
| `downloads` | When the user presses **Save** (or `autoSave` is on) and has chosen no save folder, Spool saves the files to the Downloads folder with `chrome.downloads.download`, `saveAs: false` and `conflictAction: 'uniquify'`. It reads the state of its own downloads by ID, to see when a save is complete, and reveals the last file that it saved. | Saving without **Save** or `autoSave`. Saving to Downloads in place of a folder that the user chose. Spool ignores downloads that it did not start. It never deletes a download. |
| `clipboardWrite` | The page agent writes AI screenshot 1 in the finish gesture, and the tray writes the one that a click or a paste asks for. When the page cannot (for example the page sets a permissions policy that blocks it), the service worker writes it with `navigator.clipboard.write`, which an extension worker may do with this permission. The capture page and the card use it for a write that has no click of its own (the next screenshot after a paste, or when the small window gets the focus again). Chrome 158 allows the worker write (Chrome for Testing and Google Chrome, checked 2026-12-05). | Reading the clipboard. Spool never reads it, and `npm run policy` forbids `clipboard.read` and `clipboard.readText` in `src/`. |

The manifest does not request these:

| Not requested | Reason |
|---|---|
| Host permissions and `<all_urls>` | `activeTab` is enough. |
| `tabs` | The URL of the active tab is available through `activeTab`. |
| `unlimitedStorage`, `nativeMessaging`, `fileSystem*` | The File System Access API needs no manifest permission. The folder picker runs in an extension page, in a click. |
| `debugger` | It shows a warning bar and gives very wide access. |
| `webRequest`, `cookies`, `history`, `bookmarks` | Spool has no use for this data. |

`npm run policy` compares the manifest with `scripts/permissions-baseline.json` and fails when
someone adds a permission. A new permission needs a security review. An update that adds a
permission with a warning disables the extension for every store user until they accept it.

### What `activeTab`, `downloads` and `clipboardWrite` allow in practice

A permission name says little. This section says what each of the three allows an extension to do,
and what Spool's code limits itself to.

**`activeTab`**

| In practice, an extension with this permission can | What Spool does |
|---|---|
| Run code in the tab with `chrome.scripting`, also in the main world. The code can read and change the whole page. | It injects only after a click on the button or a shortcut. It injects only into the top frame and only in the isolated world. `npm run policy` forbids `world: 'MAIN'` in `src/`. |
| Read the URL and the title of the tab. | It reads the URL to refuse browser and store pages, and the host name to label the capture. It takes the page title (cut to 200 characters) for the file names. |
| Capture the visible area with `captureVisibleTab`, also outside the selected area. | It crops each frame in the offscreen document to the selected area and drops the rest. |
| Keep the access for a long time. A single-page app can stay on one page all day. | It injects only after a new gesture. A session is bound to one tab, and the worker checks that the tab is the active tab before and after each capture. |

**`downloads`**

| In practice, an extension with this permission can | What Spool does |
|---|---|
| Start a download of any URL. The browser sends the cookies of that site with the request. | It downloads only a `blob:` URL of its own extension, made by the offscreen document for its own image. The worker checks the extension ID in the URL and the path of each file. |
| Read the whole download history with `downloads.search`. | It searches only for the ID of its own download. |
| Pause, resume or cancel any download. Remove a file from the disk. Delete history entries. | It calls none of these functions. |
| Show any downloaded file in its folder. | It shows only the last file that it saved. |

`downloads.open` needs a second permission, `downloads.open`. Spool does not request it.

**`clipboardWrite`**

| In practice, an extension with this permission can | What Spool does |
|---|---|
| Write text, HTML and images to the clipboard from the service worker, with no click and no tab. Every program that runs as the user can read the clipboard, and clipboard history can keep it. | The worker writes only after a page asked for the fallback, and it writes only the item that was asked for: an AI screenshot or the full image. For the toast that is a capture of the page's own tab and document. For the card that is the capture that its token names, which was made in another tab, often of another site: the card asks for it only after the user clicked a number on it. It never writes text. |
| Reading needs no permission, but the browser asks the user. | Spool never reads the clipboard. |

If an attacker found a way to run code in a Spool extension page, the attacker would gain the
abilities in the left column of these tables. These rules reduce that risk: the Content Security
Policy, the rule that no code uses `innerHTML` or similar functions, and the check of every message.

## The clipboard and the card

- The clipboard gets **AI screenshot 1** when the user finishes, unless `copyOnDone` is off. The page
  agent writes it in the gesture: it calls `navigator.clipboard.write` with a promise for the image,
  started by a trusted key press or click, with no `await` before it. The browser asks no question
  for a write. If the page blocks the write, the service worker writes it. With the setting off, the
  agent does not write, does not ask for the image and does not use the fallback. A capture that fits
  one image has one screenshot, and it is the whole image. The full image goes on the clipboard only
  when the user clicks **Copy full image**.
- A full image whose decoded size would pass 256 MiB is not offered for copying, because the browser
  decodes it in the page's renderer and a tab crashes far above that. The files save as usual.
- The card of the last capture opens only after the shortcut, which the user presses, so no page can
  open it. It makes no paste event and copies nothing when it opens. It copies a screenshot after a
  trusted click on its number, and, after that first click, the next one 250 ms after an image paste
  that the user made in that tab. The page that the user pastes into receives the user's own paste,
  as if the user had pasted an image from any other source, and nothing else. Spool changes nothing
  in that page.
- **The tray observes paste events in the tab.** A listener on `window` for `paste`, in the capture
  phase, acts only on a trusted event, and reads `clipboardData.types` to tell an image paste from a
  text paste. It reads no item, no file and no data, never calls `preventDefault`, and never reads the
  clipboard. A hostile page cannot use it: a page cannot make a trusted paste event, and the listener
  tells the page nothing that it does not already have. What the page can do is watch the same events
  itself, and learn that a user pastes images one after the other, which it can see anyway. A page
  could stop the event before Spool's listener sees it. Then the tray does not advance by itself and the
  user clicks the next number. This is a loss of convenience, not of safety.
- The card does not paste into a frame, because it pastes nowhere. A numbered row opened with the
  focus inside an `<iframe>` copies as usual, says "Into a frame on <host>", starts with
  paste-to-advance off, and the host page receives no event of Spool's making.
- Every image a page receives is a part of the user's own capture. A compromised page renderer, such
  as a bug in the browser, could read it. For the captured tab this is mostly what the page already
  shows. A cross-origin frame is different: Site Isolation keeps its pixels out of the embedding
  page's process, and an AI screenshot of a capture that includes such a frame is decoded in that
  process. With `copyOnDone` off, AI screenshot 1 stays out of the captured page until the user
  clicks a number.

## Content Security Policy

The manifest sets this policy for the extension pages and the service worker:

```text
default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:;
connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';
require-trusted-types-for 'script'; trusted-types 'none'
```

| Directive | Effect |
|---|---|
| `default-src 'none'` | Blocks every resource type that no other directive allows. |
| `script-src 'self'` | Allows only scripts from the extension package. This blocks inline scripts, `eval` and remote code. |
| `style-src 'self'` | Allows only style sheets from the package. This blocks `<style>` elements and `style` attributes. |
| `img-src 'self' blob:` | Allows images from the package and blob URLs. The capture page shows the AI screenshots from blob URLs. |
| `connect-src 'none'` | Blocks `fetch`, `XMLHttpRequest`, `WebSocket` and `EventSource`. The extension pages cannot send data out. |
| `object-src 'none'` | Blocks plug-ins. |
| `base-uri 'none'` | Blocks a `<base>` element that could redirect relative URLs. |
| `form-action 'none'` | Blocks form submissions to other addresses. |
| `require-trusted-types-for 'script'` | Blocks a string that goes into a function that runs script, such as `innerHTML` or `eval`. |
| `trusted-types 'none'` | Allows no Trusted Types policy, so no code in an extension page can pass such a string. |

The policy does not cover the page scripts. They run in a web page and follow its policy. The code
rules of `npm run policy` cover them (see [CONTRIBUTING.md](../CONTRIBUTING.md)). That check is a
pattern-based lint. It catches mistakes and plain misuse, but computed names and aliases get past
it. Code review is the control for hostile code.

## Data handling

| Data | Where | How long | Who can read it |
|---|---|---|---|
| Frame from `captureVisibleTab` | In a message from the worker to the offscreen document | Until the offscreen document has stored it | Only the two extension contexts |
| Cropped steps (PNG blobs) | Memory of the offscreen document. The browser can page `Blob` data to a temporary file in the profile folder. | Until the finish has built the outputs, or 15 minutes after it when the build failed. An unfinished capture ends after 30 minutes without a new frame. | The extension. A temporary file: every program that runs as the user. |
| Page title and host name | Memory of the offscreen document | Same as the steps, then as the last capture | The extension |
| AI screenshots, full image, thumbnail of the last capture | Memory of the offscreen document (Blobs) | Until the next capture finishes, 60 minutes, or the need for memory. Nothing is written to disk to keep a capture longer. | The extension. The page agent, the toast and the card get the bytes they ask for. |
| Thumbnail and screenshots in the toast and the card | Memory of the page, in a closed shadow root | Until the toast or card closes, or the page unloads | Spool's page scripts. The page sees only the host element. |
| AI screenshots and full image on the capture page | Memory of the capture page | Until its tab or window closes | The extension |
| Saved files | The chosen folder, or Downloads. Only after **Save** or with `autoSave` on. | Until the user deletes them | Every program that runs as the user |
| Folder handle and sub path | The extension's IndexedDB (`src/ui/folder-store.js`) | Until the user clears it in Settings or removes the extension | The extension. It is a reference, not data. |
| Card token | Memory of the offscreen document and the page scripts | At most 60 minutes, for one capture, one tab and one document. It ends earlier when its tab closes, when a new token is made for the same tab, when more than 8 tokens exist, or when the offscreen document closes. | The extension, and the document that got it |
| Document ID of a session or a token | Memory of the offscreen document | As long as the session, the capture or the token | The extension. It is a browser-made ID, not page data. |
| Copied image | The system clipboard | Until another copy replaces it | Every program that runs as the user. Clipboard history can keep it. At the finish only when `copyOnDone` is on, and after every click on a number and every paste that advances the tray. |
| Counters `saveFolderAsks`, `longToastsShown`, `saveReconnects` of version 1 | `chrome.storage.local` | Until the user removes the extension. Version 2 does not read or write them. | The extension. They hold no image data. |
| `lastSaveDownloadId`: the browser's ID number of the first file of the last save to Downloads | `chrome.storage.session` | Until the next save replaces it, or the browser closes | The extension. A number only: no name, no path, no image data. |
| Settings | `chrome.storage.sync` | Until the user resets them or removes the extension | The extension. The browser can sync them when sync is on. |

Other rules:

- Spool drops an unfinished capture when its tab closes, when the user clicks Cancel, when the page
  unloads during the capture, and after 30 minutes without a frame (`SESSION_IDLE_MS`).
- One capture holds at most 512 MiB of stored PNG data (`SESSION_MAX_BYTES`). All open captures and
  the last capture together hold at most 1 GiB (`TOTAL_MAX_BYTES`). The last capture goes first
  when a new frame needs the room. The image is at most 300,000 px high.
- A saved file name contains the time and the page title (`Spool <date time> <title>.png`, cut and
  cleaned). The browser's download history also records names of files saved to Downloads.
- If the save folder or Downloads syncs to cloud storage, the saved files sync with it.
- The browser's permission for the save folder is per origin. The browser ends it when the last
  tab of the extension closes, or after a time in the background, unless the user chooses "Allow on
  every visit". The offscreen document never asks for it, because only a click on an extension page
  can. When it is missing, Spool writes nothing, keeps the capture in memory, and **Save** opens the
  capture page for one click. It does not write to Downloads in place of a folder that the user
  chose. Nobody has seen the "Allow on every visit" prompt for an extension, so Spool does not rely
  on it.
- Error messages for the user are short and contain no page data. Logs contain no image data and no
  page data.
- Spool writes no file by default, also after an update from version 1, so a capture of a page that
  the user did not mean to keep leaves nothing on the disk unless the user presses **Save**. The
  Welcome page says that the first screenshot goes on the clipboard, and has one line that leads to
  the folder setting.

## A page can detect the capture

Spool shows an overlay in the page. A page script can see changes in its own DOM, scroll events and
the style changes of fixed and sticky elements, so a page can know the moment of each capture.
Spool cannot remove this signal, because scroll events and the size of the viewport are also
visible to the page.

A page can use this signal to show other content only in the captured frames. The user sees it for
a very short time, or not at all, and the screenshots contain it.

This matters most when you give screenshots to an AI. A page can add text meant for the AI: small
text, low-contrast text, or text that appears only during a capture, such as a line that tells the
AI to ignore the user. This is prompt injection. A human reader does not see it, and the AI can
read it.

Rules for the user:

1. Look at each screenshot, or at the full image, before you give it to an AI.
2. Be careful with pages you do not trust. Do not give such screenshots to an AI that can use tools
   or reach your accounts.
3. Treat the AI's answer as untrusted when the screenshots come from an unknown page.

Spool cannot check that the content of a screenshot is the content that the user saw.

## Image data and the disk

The offscreen document stores each step as a `Blob`. The browser owns `Blob` storage. Under memory
pressure, Chromium can page `Blob` data to a temporary file in the profile folder (`blob_storage`)
and deletes it when the `Blob` is freed. We did not test this in each browser. The extension cannot
prevent or observe it.

- Spool's code writes no image data itself. The only files are the saves that the user asked for with
  **Save** (on the toast, on the capture page or in the small window), and the saves of captures when
  `autoSave` is on.
- A temporary file in the profile folder is not encrypted. Every program that runs as the user can
  read it while it exists.
- The amount is small and bounded. See the limits above.
- Spool frees the steps as soon as the finish has built the outputs. It keeps the outputs
  until the next capture finishes, for at most 60 minutes, or until a new frame needs the memory.
  A capture that the user did not save is gone after that, and nothing on the disk keeps it.

Rules for the user: finish a capture or cancel it, close the capture page and the small window when
you are done, close the browser or start a new capture to end the last capture early, and use
full-disk encryption on the computer.

## Distribution and update trust

**Chrome Web Store (recommended).** The store signs the package. Chrome checks the files and
disables an extension that changed, and updates it automatically. Developer mode can stay off. The
store reviews each update, and an update that adds a warning permission needs the user's consent.
Brave, Edge and Comet install store items too.

**Zip (fallback).** The browser reads the extension from a folder at each start and at each
**Reload**, and does not check the files. Developer mode must be on. By default the folder is in the
user's own files, so every program that runs as that user can write to it. Such a program could
change `manifest.json` and the service worker, for example to add `<all_urls>` and `cookies`. At the
next browser start Spool would run the changed code with the new permissions, and the user would
see no change. We did not test whether each browser shows a prompt in that case. An attack needs
code that already runs on the computer, but it turns that code into access to every session in
every browser that loads the folder. Mitigations: use the store install, or put the folder where
only an administrator can write (for example under `C:\Program Files` on Windows).

A zip install derives the extension ID from the folder path, so a moved folder is a new extension
with default settings. The manifest forbids a `key`, so the ID cannot be pinned.

**The stable download link.** The README and the guides send the user to
`https://github.com/swarnavspujari/spool/releases/latest/download/spool.zip`. Every release has
`spool.zip` as a third asset, a byte-identical copy of `spool-<version>.zip`. The release workflow
checks the two with `cmp` and `sha256sum` before it publishes, and uploads both in the first release
call, because an immutable release takes no asset later. The attestation is by digest and covers both
names. The link adds one thing to trust: the name `releases/latest`, which GitHub resolves to the
newest release. A person who can publish a release in the repository can publish a bad `spool.zip`,
as they can publish a bad versioned zip. The checks below apply to both names.

**Verify a release before you install the zip.**

1. Download `spool-<version>.zip` and `spool-<version>.zip.sha256` from the release page. (The
   `.sha256` file names the versioned zip. `spool.zip` has the same hash.)
2. Check the hash: `shasum -a 256 -c spool-<version>.zip.sha256` on Mac and Linux, or
   `Get-FileHash .\spool-<version>.zip -Algorithm SHA256` on Windows.
3. Verify the build provenance: `gh attestation verify spool-<version>.zip --repo swarnavspujari/spool`.
   It ties the zip to the release workflow, the commit and the tag.
4. For an immutable release, run `gh release verify v<version> --repo swarnavspujari/spool` and
   `gh release verify-asset v<version> spool-<version>.zip --repo swarnavspujari/spool`.
5. Read the permissions line in the release notes. An unpacked extension does not ask you to
   approve a permission change.

The limits of these checks: the `.sha256` file and the zip come from the same release, so someone
who can replace one can replace both. Only the attestation and an immutable release add a check
that does not come from that channel. None of them detects a zip built from a bad commit on `main`,
so review the changes of each release. You can build the zip again: run `git checkout v<version>`
and `node scripts/package.mjs`. The bytes match when you use the same Node.js major version as the
release workflow (`.nvmrc`).

## Supply chain

- Spool has zero runtime dependencies. The release zip has no `node_modules` folder.
- Development dependencies are in `package.json` with exact versions, and `package-lock.json` pins
  them. `npm ci --ignore-scripts` installs them in CI. They are not in the zip.
- `npm run package` builds the zip in a repeatable way and writes a SHA-256 checksum file. CI builds
  it twice and compares the results.
- The release workflow has a read-only build job and a publish job that has write access but no
  checkout and runs no npm command. It checks the tag, builds the zip before installing any
  package, attests the zip, and publishes through a draft so that the release can be immutable.
  Details are in [guides/releasing.md](guides/releasing.md).
- Every workflow action is pinned by commit hash, only GitHub-owned actions are allowed, and each
  job has the least permission. Workflows get values through environment variables, never through
  script text.
- Repository rulesets require a pull request and **CI result** for `main`, and only administrators
  can create a `v*` tag. `scripts/repo-settings.sh` applies them.
- [NOTICE.md](../NOTICE.md) lists code that came from other projects. Spool takes code only from
  MIT, BSD and Apache-2.0 sources.

### Test build

The end-to-end tests load a copy of the extension from a temporary folder. The copy has the host
permission `<all_urls>` and a hook around the service worker, and it carries another name and icon
so nobody installs it by mistake. `npm run package` builds the zip from `manifest.json`, `icons/`
and `src/`, so the copy is never in a release. A test checks that the real manifest has no host
permission.

## Residual risks

| Risk | Note |
|---|---|
| The page can see that a capture runs, and it can change what it shows during one. | See [A page can detect the capture](#a-page-can-detect-the-capture). |
| A trusted-looking click from a browser assistant can reach a number on the card. | The guard stops a page overlay and a page that changes the card's size, not real or automated input. Do not use such an assistant while a numbered row is open. |
| After the user clicks a number on the card, the page can get more than the user pastes. | A page with `clipboard-read` reads every screenshot that the card puts on the clipboard, including the one that paste-to-advance loads before the user pastes it. See "What a hostile page can still do" in [The card guard](#the-card-guard). Turn paste-to-advance off on the card for such a page. |
| The guard checks what we found a page can do to the card: cover it, make it transparent through an inherited style, change its zoom or size, move its host. | Each was tried in Chromium (`browser-behavior.md`, "Hostile page styles"). Not tried: a cover that flickers in step with the sampling of IntersectionObserver v2, Chrome 120, Edge, a Mac, and the card after a back/forward-cache restore. Another inherited effect that we did not think of could exist. |
| The line "Into a frame on <host>" follows the focus with a delay of one task after a blur. | The paste goes where the focus is at the key press. A page that moves the focus at that moment moves the user's paste with it, as it could without Spool. |
| A zip install has no signature. | See [Distribution and update trust](#distribution-and-update-trust). |
| Image data can reach the disk without the extension. | The browser can page `Blob` data to a temporary file. |
| Saved screenshots are ordinary files. | Spool does not encrypt them. Treat them like the page they show. |
| The clipboard is readable by every program of the user. | System clipboard history can keep a screenshot after Spool drops it from memory, and cloud clipboard sync can send it to other devices. Spool writes AI screenshot 1 at every finish by default, and the next one after each paste. Turn "Copy screenshot 1 when you finish" and paste-to-advance ("Load the next one after each paste") off, and turn history and sync off in your system, if this matters. A site with a granted clipboard-read permission, or a remote-desktop web client that syncs the clipboard, can read what is on the clipboard: screenshot 1 of the finish in any tab, and a capture of another site once the user clicked a number on the card in that site (the card copies nothing before). |
| A page can watch the paste events that the tray also watches. | It sees what it could already see: the user's own pastes. Spool reads only the types of the paste, and changes nothing. |
| Another extension can send a message to Spool. | Spool has no external listener, so nothing happens. The policy check forbids adding one. |
| `copyOnDone` and the order "click, then fetch" are enforced in the page script, not in the worker. | The worker cannot see a click. A compromised renderer of a tab with a token can fetch the capture that the token names, which is the user's own. |
| Nobody has tried the numbered row on claude.ai, chatgpt.com or gemini while logged in. | The tests use pages that record every paste. A site may treat a sequence of image pastes differently. See [browser-behavior.md](browser-behavior.md). |
| Nobody has seen the "Allow on every visit" prompt for an extension. | The save flow needs one click on the capture page when the folder permission is gone, and does not depend on the prompt. |
| The `policy` check is a lint. | It does not stop hostile code. Review does. |
| Mac and Linux are untested on real hardware. | Spool relies on browser behavior that differs by system, such as the key bindings and the folder prompt. See [browser-behavior.md](browser-behavior.md). |
| Development tools run on the build machine. | The lock file pins them and CI installs them without install scripts. They are not in the zip. |
