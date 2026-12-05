# Module contracts

This file is the source of truth for the interfaces between modules. Change it only together
with all affected modules. Types are in `src/shared/types.js`. Message rules are in
`src/shared/protocol.js`. Constants are in `src/shared/constants.js`.

Words: in the code and in this file a cut of the full image is a **tile**. In the user interface the
same thing is an **AI screenshot** (in code: `tile*`). A scroll step of the user is a `slice` in the code
and a **step** in the interface. The overlay and the toast are the HUD and the toast; the shelf (a card
that inserts the last capture) is never named in the interface.

Units: plain names are CSS px. Names that end in `Px` are device px (pixels of a
`captureVisibleTab` image). Names that end in `Ms` are milliseconds.

## 1. Contexts and ownership

| Context | Files | Owns |
|---|---|---|
| Service worker (ES module) | `src/sw/*` | Entry points, injection, capture, offscreen lifecycle. **Holds no session state** (it can restart at any time). |
| Page agent (classic scripts, isolated world) | `src/page/page-lib.js`, `overlay.js`, `agent.js` | Selection UI, scrolling, page style changes and their restore. |
| Offscreen document (ES module) | `src/offscreen/*`, `src/render/*` | Session store: cropped slices (PNG blobs) and seam data, in memory only. Finalize: tiles, full PNG, thumbnail, the last capture, the save step (section 7). |
| Result page (ES module) | `src/result/*` | Shows the last capture, copy and save (section 6, section 7.4). |
| Options page (ES module) | `src/options/*` | Settings form. |
| Pure libraries (ES module) | `src/lib/*`, `src/shared/*` | No `chrome.*` and no DOM unless stated. Unit-tested in Node. |

The service worker registers all its listeners at the top level of `src/sw/service-worker.js`,
when the script first runs. Chrome wakes the worker only for listeners that exist at that time.
The listeners are: `action.onClicked`, `commands.onCommand`, `runtime.onMessage`,
and `tabs.onRemoved`.

The service worker is known by its script URL, `PATHS.serviceWorker`
(`src/sw/service-worker.js`). Do not rename this file, and do not change
`background.service_worker` in `manifest.json`. The sender check (section 3) recognizes a
message from the worker by this URL. The end-to-end tests load a copy of the extension. The
copy keeps this URL.

## 2. Capture flow

1. Toolbar click or command `start-capture` → SW `startCapture(tab)`. A second start for the
   same tab is ignored while the first start runs.
2. SW refuses restricted URLs (`RESTRICTED_SCHEMES`, `RESTRICTED_HOSTS`): badge `!` for 4 s.
   The badge title gives the reason. A failed injection shows the same badge.
3. SW reads the settings (the defaults when the storage fails) and the keys of the two commands
   (`chrome.commands.getAll()`: an empty string for a command with no key, the manifest keys when
   the API fails), makes a session ID (a random UUID), and builds the `PageConfig` (with
   `shortcuts: { start, insert }`). It injects into the top frame, isolated world:
   a. `func` that returns `true` when `globalThis.__spool.agent?.isActive()` is true. It then
      leaves `config` unchanged, and SW stops here: the running session keeps its own config.
      Otherwise it sets `globalThis.__spool.config = PageConfig` and returns `false`.
   b. `files: PATHS.pageScripts` (each file is an IIFE and is safe to inject twice),
   c. `func` that calls `globalThis.__spool.agent.start()`. It returns `false` when no agent
      is registered (SW shows the `!` badge). `start()` does nothing for a malformed config.
4. Agent shows the selection overlay. The user drags a box, or clicks a panel.
5. Agent finds the scroll target and clips the box to the target's visible box and to the
   viewport. It sends `page/session-open`. SW reads the tile tier from the settings, then calls
   `ensureAndSend` of the offscreen client: it creates the offscreen document when needed and
   sends `offscreen/session-open` under one lock, so `closeIfIdle` cannot close the document in
   between. When nothing is left of the box, or SW refuses the session, the agent shows the
   error and calls `beginSelect()` again.
6. Agent captures the initial frame (see section 5), then waits for commands. When this capture
   fails, the next step captures the initial frame first.
7. Each step: agent first puts the target back at the scroll position of the last frame, when
   something else moved it (a wheel notch that reached the page, a key): the next frame is then
   measured from the last one, and the offscreen document does not refuse it as "The page moved
   too far". Then it scrolls the target, waits, then sends `page/capture-frame`. The agent sends
   no frame when the box no longer fits the viewport (the window was resized). It shows an error.
   SW needs the offscreen document (else `E_SESSION_NOT_FOUND`). It then registers a temporary
   `tabs.onActivated` listener for the window of the sender, checks that the tab is the active
   tab of its window, calls `captureVisibleTab` (rate-limited), checks again, and removes the
   listener. The queue retries two transient Chrome errors, each a bounded number of times: the
   per-second quota (3 retries, 600 ms apart) and `image readback failed` (2 retries, 100 ms apart:
   the tab has not presented a frame yet). Every retry waits for a rate slot, and runs the active-tab
   check and the switch count again right before the call. A tab switch in that window at any time
   in between, even one that the two checks do not see, gives `E_TAB_NOT_VISIBLE`, and the image is
   not sent on (see "Tab switch during a capture" in section 3). Then SW sends `offscreen/add-frame`.
   Offscreen crops, checks the seam and the limits (section 4), stores the slice, and replies with
   `IntakeResult`. SW gives the agent only the part that it uses, `PageIntake`.
8. Done → agent sends `page/finish`. SW needs the offscreen document and sends
   `offscreen/finalize` with the save settings (section 7.9). The offscreen document finishes the
   session, builds the tiles, the thumbnail and the full PNG, frees the slices, keeps the outputs as
   the last capture and saves the files. SW replies `{ summary }` (a `FinishSummary`). **No result
   tab opens.**
   - When SW replies with an error, the agent keeps the session open: it shows the message, and
     Done and Cancel stay available. The session is finished in the store, so Done can be tried
     again (`offscreen/finalize` builds again).
   - When SW replies `ok`, the agent restores the page, removes the overlay and shows the toast.
   - When the agent has stored no frame, Done sends nothing. The agent stays open and shows
     "Nothing was captured yet. Scroll once, or Cancel." (error level, so the finish button goes
     back to its label). Cancel closes it and sends `page/cancel`.
9. The user can open the result page from the toast (`page/open-result`: SW checks that the last
   capture is the capture of this session and this tab, then opens `result.html#<sessionId>`). The
   result page reads the outputs of the last capture (`offscreen/last-info`, `offscreen/last-get`).
   Reading does not drop them. When the offscreen store is empty **and** no last capture is kept,
   the offscreen document sends `sw/offscreen-idle`; SW then pings the document and closes it if it
   has 0 sessions and no last capture (`closeIfIdle`: ping and close run under the same lock that
   creates the document).
10. Cancel → agent sends `page/cancel`, restores the page. SW sends `offscreen/session-drop` with
    the tab of the sender. The offscreen document drops the session only when it is unfinished
    and belongs to that tab. When no session is left, SW calls `closeIfIdle`.
11. The page unloads (`pagehide`) → the agent restores the page and sends `page/cancel` on a
    best-effort basis. It does not send it while it finishes (the result page needs the session).
12. A tab closes (`tabs.onRemoved`) → SW sends `offscreen/drop-tab`: the offscreen document drops
    the unfinished sessions of the tab and ends its shelf tokens. The handler does nothing when no
    offscreen document exists. It never creates one. There is no listener for a page load:
    Chrome has no filter for `tabs.onUpdated`, so it would wake the worker on every status change
    of every tab. A page that unloads makes the agent send `page/cancel` (step 11), and the idle
    timer of the session store drops a session whose page died without it.
13. Command `insert-capture` → SW opens the shelf in the active tab (section 7.1, step 5): the same
    injection as step 3, with `config.mode = 'shelf'` and a new `config.shelfToken`.

## 3. Messages

Envelope: `{ v: 1, target: 'sw' | 'offscreen', type, ...fields }`. Build with
`makeMessage(type, fields)` (page scripts build the same shape from `PageConfig`).
Reply: `{ ok: true, ...data }` or `{ ok: false, error: { code, message } }`.
Every receiver calls `routeCheck(msg, sender, target, env)` first:
`null` → ignore (return `false` from the listener), error → reply with it.
Senders use `chrome.runtime.sendMessage`. Listeners use `sendResponse` and return `true`.

| Type | From → To | Fields | Reply data |
|---|---|---|---|
| `page/session-open` | content → SW | `sessionId, title` | `{}` |
| `page/capture-frame` | content → SW | `sessionId, meta: FrameMeta` | `{ intake: PageIntake }` |
| `page/finish` | content → SW | `sessionId` | `{ summary: FinishSummary }` |
| `page/cancel` | content → SW | `sessionId` | `{}` |
| `page/get-clipboard`, `page/clipboard-fallback`, `page/get-tile`, `page/open-result`, `page/open-options`, `page/show-in-folder`, `page/shelf-info`, `page/shelf-get` | content → SW | section 7.4 | section 7.4 |
| `sw/offscreen-idle` | offscreen → SW | none | `{}` |
| `sw/download` | offscreen → SW | `files: [{ path, url }]` | `{ saved, rejected, interrupted }` |
| `offscreen/session-open` | worker → offscreen | `sessionId, tabId, title, host, tileTier, tileDetail` | `{}` |
| `offscreen/add-frame` | worker → offscreen | `sessionId, tabId, dataUrl, meta` | `{ intake: IntakeResult }` |
| `offscreen/session-drop` | worker → offscreen | `sessionId, tabId` | `{ remaining: number }` |
| `offscreen/drop-tab` | worker → offscreen | `tabId` | `{ remaining: number }` |
| `offscreen/ping` | worker → offscreen | none | `{ sessions: number, lastCapture: boolean }` |
| `offscreen/finalize`, `offscreen/output-info`, `offscreen/get-output`, `offscreen/shelf-grant`, `offscreen/shelf-info`, `offscreen/shelf-get` | worker → offscreen | section 7.4 | section 7.4 |
| `offscreen/last-info`, `offscreen/last-get` | result → offscreen | section 7.4 | section 7.4 |
| `page/save`, `page/open-window`, `page/shelf-open`, `page/shelf-clipboard-fallback`, `page/drop-frame` | content → SW | section 8 | section 8 |
| `offscreen/save-output`, `offscreen/drop-frame` | worker → offscreen | section 8 | section 8 |
| `offscreen/last-save` | result → offscreen | section 8 | section 8 |

Rules:
- The SW derives `tabId` and `windowId` from `sender.tab`, never from message fields. A message
  from a content script is valid only from the top frame of a tab (`frameId === 0`).
- A message must have exactly the fields of its type. An extra field, a missing field or a bad
  value gives `E_BAD_MESSAGE`. `sessionId` is a lowercase UUID v4. `title` has at most 512
  characters. `dataUrl` is a PNG data URL. `meta` has exactly the keys `direction`,
  `viewport`, `rect` and `contentY`, and its `rect` lies inside its `viewport` (1 px
  tolerance). `contentY` is at least -1 and at most 10,000,000 (CSS px).
- `host` (`offscreen/session-open`) is the host name of the captured page: what `URL.hostname` gives (lower case
  letters, digits, `.`, `-`, `_`; an IPv6 address in brackets; punycode for other letters), at most 253
  characters, or an empty string for a page with no host (a local file). The worker reads it from
  `sender.url` (`sourceHostOf` in `src/lib/source-host.js`): no scheme, port, path, query or fragment, and
  `page/session-open` has no such field, so the page cannot say where it is. `isSourceHost` in
  `src/shared/protocol.js` checks it.
- `meta` has no frame number and no pixel ratio: the offscreen document needs neither (it takes
  the scale from the bitmap and the viewport). The agent counts the frames that got an `ok` reply
  for itself, to know whether there is anything to finish. A frame that fails is not counted. This
  includes `E_TAB_NOT_VISIBLE`. A frame that the offscreen document reports as a duplicate
  (`index` −1) counts.
- Offscreen checks `session.tabId === tabId` for every worker message that carries `tabId`.
  Mismatch → `E_SESSION_NOT_FOUND`.
- `offscreen/drop-tab` drops only **unfinished** sessions of that tab (finished sessions wait
  for their result page or for `SESSION_TTL_MS`).
- `offscreen/session-drop` (cancel) drops only an **unfinished** session that belongs to the
  given `tabId`. The SW takes the tab from `sender.tab`, so a page can cancel only its own
  capture. In every other case (unknown id, other tab, other state) the offscreen document
  changes nothing and replies `{ remaining }` without an error. So a cancel can be repeated, and it
  tells the caller nothing about the state of a session. A finished session is freed by
  `offscreen/finalize` itself (7.9), by `SESSION_TTL_MS`, or by the next capture: no message
  releases it.
- The offscreen document knows the worker only by the URL of its script (`PATHS.serviceWorker`),
  without a tab. A sender with no URL is `unknown`, also when it has no tab.
- Errors shown to the user use the `message` text. Keep it short and plain.
- The router replies exactly once to every message that it accepts. A handler that throws
  `SpoolError` gives `{ ok: false, error }`. Any other error gives `E_INTERNAL` with the
  text "Something went wrong. Try again." The details go only to the console of the worker.

SW handlers:

| Message | What the SW does |
|---|---|
| `page/session-open` | Reads the tile tier from the settings (the default when the storage fails) and the host name from `sender.url`. Calls `ensureAndSend('offscreen/session-open', ...)`. Then shows the "capturing" state on the toolbar button of the tab: the badge `●` (amber) and a title (`src/sw/capturing.js`; best effort, never an error). |
| `page/capture-frame` | Needs the offscreen document, else `E_SESSION_NOT_FOUND` with the text "This capture has ended. Start a new capture." Registers the temporary `tabs.onActivated` listener, checks the active tab, captures, checks the active tab again, removes the listener, sends `offscreen/add-frame`. Replies with `PageIntake` only. |
| `page/finish` | Needs the offscreen document (same error). Sends `offscreen/finalize` with `sessionId`, the `tabId` of the sender and `saveTiles`, `saveFull`, `folderName` of the settings (the defaults when the storage fails). Replies `{ summary }`: `parseSummary` in `src/sw/summary.js` checks it and copies only the known fields (`E_INTERNAL` when it does not fit). Clears the badge of the tab. For a capture that goes to Downloads with no folder chosen, one of the first three, it sets `summary.save.askFolder`, and for one of the first three captures of more than one tile it sets `summary.teach` (7.10). Opens no tab. |
| `page/get-clipboard`, `page/get-tile` | Need the offscreen document. Send `offscreen/get-output` with the `tabId` of the sender (`item` `'full'` or the tile index). Reply `{ pngBase64 }`. |
| `page/clipboard-fallback` | Reads the output that `item` names (a tile index or `'full'`, like `page/get-tile` and `page/get-clipboard`), then writes the clipboard in the worker (`src/sw/clipboard.js`, feature-detected). Replies `{ copied }`. An image over the message limit or no full image: `{ copied: false }`. |
| `page/open-result` | Sends `offscreen/output-info` (same tab rule), then opens the result tab next to the sender tab. |
| `page/open-options` | Opens `options.html#<section>` next to the sender tab. `section` is `save`, `setup` or `reconnect` (7.4). Needs no offscreen document. |
| `page/show-in-folder` | "Show in folder" of the toast. Sends `offscreen/output-info` (same tab rule), and needs a save in Downloads (`save.location` `downloads`): the browser can reveal a file that it downloaded and has no call for a folder that the user picked, so the toast shows the button for Downloads only. Reads the download ID that `sw/download` kept for the last save (the first complete file: the full image when there is one), asks `chrome.downloads.search({ id, state: 'complete', exists: true, limit: 1 })` whether that file is still there, and calls `chrome.downloads.show(id)`. It never looks for a file by the name of a folder. Needs no permission that the extension does not have. `E_INTERNAL` "Spool cannot show these files. Open your Downloads folder." for a save elsewhere, `E_SESSION_NOT_FOUND` "Spool cannot find the saved files. Open your Downloads folder." when no ID was kept (the browser restarted) or the file is gone. |
| `page/shelf-info`, `page/shelf-get` | Send `offscreen/shelf-info` or `offscreen/shelf-get` with the token and the `tabId` of the sender. Without an offscreen document: `{ summary: null }` and `E_SESSION_NOT_FOUND`. `page/shelf-info` checks the whole summary and replies only the `ShelfSummary` (7.4): the shelf runs in any tab. |
| `sw/download` | Refuses a `blob:` URL of another extension ID. Starts the files with `src/sw/downloads.js` (section 7.9). |
| `page/cancel` | Clears the badge of the tab. Sends `offscreen/session-drop` with `sessionId` and the `tabId` of the sender. Does nothing, and replies `{}`, when no offscreen document exists, when no such session exists, or when the session is finished or belongs to another tab. It never creates the offscreen document. When no session remains, it calls `closeIfIdle`. |
| `sw/offscreen-idle` | Calls `closeIfIdle`. |

Tab switch during a capture (`captureOwnTab` in `src/sw/handlers.js`):
- `captureVisibleTab(windowId)` captures the tab that is visible at that moment, not the tab of
  the sender. The capture queue can wait for a rate slot (550 ms) and for retries (quota: 600 ms
  each, `image readback failed`: 100 ms each) between the first check and the capture. A tab that
  the user used before keeps its `activeTab` grant. Two "is this tab active" checks are not enough: the user can leave the tab after the
  first check and come back before the second one, and both pass.
- So `page/capture-frame` registers a `chrome.tabs.onActivated` listener for the call, before the
  first check, and removes it in a `finally` after the second check. Any activation with the
  `windowId` of the sender in that time fails the call with `E_TAB_NOT_VISIBLE` ("Go back to this
  tab to continue."). The activation of the sender tab itself counts too. A switch that is seen
  before the capture also skips the capture. In every failure the image is not sent to the
  offscreen document.
- The queue also calls a check before every attempt of one capture (`beforeAttempt`, awaited after the
  wait for the slot): the active-tab check and the switch count. A user who left the tab while a retry
  waited gets `E_TAB_NOT_VISIBLE` and no more call to `captureVisibleTab` is made, also when the
  user came back before the retry started.
- The listener is temporary on purpose. The worker is awake while it handles the message. A
  listener at the top level would wake the worker at every tab switch of every window.
- The events and the replies of `tabs.query` use different channels, so an event can arrive a
  little after a later reply. This cannot hide a wrong image: a tab that the capture shows was
  activated before the capture started, so its event is older than the capture and than the second
  check.
- The agent treats `E_TAB_NOT_VISIBLE` as before: it pauses Auto, and the next step captures the
  same frame again.

Data for the page (`toPageIntake` in `src/sw/handlers.js`):
- The page agent is the least trusted context. `page/capture-frame` replies with
  `{ intake: PageIntake }`: `index`, `sliceCount`, `totalHeightPx`, `tileCount` and
  `seam: { status }`. These are the fields that `agent.js` reads. `widthPx`, `storedBytes`,
  `seam.shiftPx` and `seam.meanDiff` stay in the worker: they are derived from the pixels of the
  capture, and `meanDiff` would let a compromised renderer measure the content of a cross-origin
  frame. When the offscreen reply lacks one of the fields, or `seam.status` is not a `SeamStatus`,
  SW replies `E_INTERNAL` instead of a partial answer.
- A new field for the page needs a change of `PageIntake` and of this section, and a reason why
  the page needs it.

Offscreen client (`src/sw/offscreen-client.js`):
- Create, close and the idle check run one at a time, under one lock in the memory of the worker.
  After a restart of the worker the lock is gone. `chrome.runtime.getContexts()` then tells
  whether the document exists.
- `ensureAndSend(type, fields)` creates the document when needed and sends the message, as one
  step under the lock. Use it for the message that starts a session.
- `closeIfIdle()` pings the document and closes it only when the reply says `sessions: 0` and
  `lastCapture: false`. Any failure means "do not close". It runs under the same lock.
- `sendToOffscreen(type, fields)` takes no lock and never creates the document.
  `offscreenExists()` never creates it.

Error codes (`ERR` in `src/shared/protocol.js`):

| Code | Meaning |
|---|---|
| `E_BAD_MESSAGE` | Unknown type or version, or a bad or extra field. |
| `E_FORBIDDEN_SENDER` | The sender is not allowed to send this type. |
| `E_TAB_NOT_VISIBLE` | The tab is not the active tab of its window. The agent pauses Auto. |
| `E_CAPTURE_FAILED` | `captureVisibleTab` failed (after the retries of the two transient errors), the image could not be read, the page zoom changed, or the page moved too far (the frame does not touch the captured rows). |
| `E_SESSION_NOT_FOUND` | No such session, no offscreen document, a session of another tab, or a session in the wrong state. |
| `E_SESSION_TOO_LARGE` | A limit of the store would be passed: the PNG data of the session (`SESSION_MAX_BYTES`), the PNG data of all sessions (`TOTAL_MAX_BYTES`), or the height of the image (`MAX_TOTAL_HEIGHT_PX`). |
| `E_CAPTURE_REPLACED` | Version 2 (section 8): the outputs that were asked for are gone because a newer capture took their place. |
| `E_CAPTURE_EXPIRED` | Version 2 (section 8): the outputs that were asked for are gone because their time (`LAST_CAPTURE_TTL_MS`) passed. |
| `E_INTERNAL` | Any other failure, for example the result tab cannot open. |

## 4. Pure library APIs (`src/lib`)

The libraries have no `chrome.*` and no DOM. Wrong types throw `TypeError`. Wrong values throw
`RangeError`.

### `geometry.js`
- `cropRectPx(rect: Rect, viewport: Size, bitmapWidth: number, bitmapHeight: number)`
  → `{ sx, sy, sw, sh, scale }`. `scale = bitmapWidth / viewport.width`. It does not use
  `devicePixelRatio`: browser zoom and fractional display scaling make the two differ.
  - Rounding works on **edges** and rounds **inwards**. The crop holds only device pixels that
    the rect covers, so it never has a row or a column outside the element.
    `sx = ceil(x*scale − EPS)`, `sy = ceil(y*scale − EPS)`,
    `ex = floor((x+width)*scale + EPS)`, `ey = floor((y+height)*scale + EPS)`,
    `sw = ex − sx`, `sh = ey − sy`.
  - `EPS = 0.01` device px. A pixel counts when at least 99% of it is inside the rect. The margin
    absorbs floating-point error: `311 * (342 / 311)` is `341.99999999999994`, and an edge on a
    pixel boundary must stay on it.
  - Why not `round(height*scale)`: at scale 1.25 an element of 882.5 device rows gave 883 rows,
    one white row too many. The edge rule gives 882.
  - Then the crop is clamped into the bitmap: `sx, sy` into `[0, bitmap − 1]`, `ex, ey` into
    `[sx + 1, bitmap]`. So `sw, sh >= 1` (also for a sub-pixel rect) and the crop never leaves
    the bitmap. A rect that reaches the viewport edge ends exactly on the bitmap edge.
  - The result depends only on the arguments. Every frame of a session (same rect, viewport and
    bitmap size) gets the same crop.
- `contentYToPx(contentY: number, scale: number)` → `Math.round(contentY * scale)`.

### `seam.js`
- `rowSignature(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number, cols: number)`
  → `Uint8Array` of `height * cols`, row by row. Each value is the mean luminance of one row
  inside one column bin. Per pixel the luminance is `(77R + 150G + 29B) >> 8` (alpha is
  ignored). The bin mean is rounded to the nearest integer.
  - Bin `k` covers the pixel columns `[floor(k*width/cols), floor((k+1)*width/cols))`. When
    `width` is not a multiple of `cols`, bins differ by one pixel.
  - `cols` may be larger than `width`. Every bin still covers at least one pixel, and
    neighbouring bins repeat the same pixel.
  - Callers use `cols = Math.min(SIGNATURE_MAX_COLS, width)`.
- `matchSeam({ upper, lower, cols, upperHeight, lowerHeight, expectedOffset, maxShift, minOverlap, threshold, maxRowDiff, flatStdDev })`
  → `SeamMatch { status, shift, meanDiff }`. `upper` and `lower` are signatures. All parameters
  are required. The store passes the values of `SEAM` (`threshold` 3, `maxRowDiff` 24,
  `flatStdDev` 2, `minOverlapRows` 16, `maxShiftRows` 256).
  - `expectedOffset` = rows from the top of `upper` to the top of `lower`. For a shift `d`
    (`|d| <= maxShift`, `expectedOffset + d >= 0`), `upper` rows `[expectedOffset + d, upperHeight)`
    are compared with `lower` rows from 0. The overlap has
    `min(upperHeight − expectedOffset − d, lowerHeight)` rows. A shift with fewer than
    `minOverlap` rows is skipped. `shift` in the result is the `d` to ADD to the expected offset.
  - `meanDiff(d)` is the mean absolute difference over all values of the overlap (0–255).
    `rowDiff(d)` is the largest mean absolute difference of one row of the overlap.
  - A shift is **acceptable** when `meanDiff(d) <= threshold` **and** `rowDiff(d) <= maxRowDiff`.
    The row rule is for mostly blank overlaps: a few rows that differ completely (for example
    2 rows of 300) hardly move the mean, but they show that the slices do not match there. It
    applies to `exact` and to `corrected`.
  - A shift is **flat** when the standard deviation of all values of its overlap (upper and
    lower together) is below `flatStdDev`.
  - Decision order:
    1. The overlap at `d = 0` is flat → `ambiguous`, shift 0.
    2. `d = 0` is acceptable → `exact`, shift 0.
    3. Else the acceptable `d` with the lowest `meanDiff` → `corrected`, shift `d`. Ties go to the
       smallest `|d|`, then to the positive shift. A shift whose own overlap is flat never wins:
       a blank region matches any other blank region, so it proves nothing.
    4. Else → `unmatched`, shift 0.
  - `meanDiff` of the result is the value at the reported shift. For `unmatched` it is the value
    at `d = 0`, or 255 when the overlap at `d = 0` has fewer than `minOverlap` rows (nothing was
    compared there).
  - The work for a shift stops as soon as it cannot be acceptable or cannot beat the best
    candidate. The result is the same as for a full comparison of every shift.

### `tiles.js`
- `tileGeometry(widthPx: number, tier: TileTier)` → `{ outWidth, scale, tileHeightOut, tileHeightSrc }`.
  `scale = min(1, maxLongEdgePx / widthPx)`, `outWidth = round(widthPx * scale)`,
  `tileHeightOut = min(maxLongEdgePx, floor(maxPatches / ceil(outWidth / PATCH_PX)) * PATCH_PX)`,
  `tileHeightSrc = floor(tileHeightOut / scale)`. An unknown tier throws `RangeError`.
- `planTiles(widthPx, heightPx, tier, overlapPx = TILE_OVERLAP_PX)` → `TilePlan[]`.
  - `overlapPx` is in **output** px (after scaling), a finite number >= 0.
    `overlapSrc = round(overlapPx / scale)`. Tiles start at
    `srcY = k * (tileHeightSrc − overlapSrc)`.
  - If `tileHeightSrc − overlapSrc < 1` (the overlap leaves no step), it throws `RangeError`.
  - `srcHeight = min(tileHeightSrc, heightPx − srcY)`. The last tile ends exactly at `heightPx`
    (shorter tile, no empty rows). One tile if the image fits. Every source row is in at least
    one tile.
  - `outHeight = max(1, round(srcHeight * scale))`. The floor of 1 is for a very short last tile
    of a strongly scaled image. `outHeight` never exceeds `tileHeightOut`.
- `isScaledTile(plan, widthPx)` → true when the tile is not the source rows 1:1.
  `fitsOneImage(plans, widthPx)` → true for exactly one tile that is the image 1:1. Then the tile
  and the full image are one picture and one file holds both. A single tile that is scaled (an image
  wider than the long edge of its tier) is a different picture: it is built, saved and offered on
  its own.

### `assemble.js`
- `planAssembly(slices: SliceInfo[])` → `{ totalHeight, pieces: Piece[] }`. It reads `index`,
  `yPx` and `heightPx` of each slice (whole numbers; `index >= 0`, `heightPx >= 1`) and ignores
  `seamStatus`. `yPx` may be relative to any origin: the result starts at the smallest one.
  - The input need not be sorted. Slices are ordered by `yPx` (the longer slice first when
    `yPx` is equal).
  - A slice that the others cover gives no piece: a slice inside another one, and a slice that
    its two neighbours cover together. Each remaining slice keeps at least one row.
  - Between neighbours A (upper) and B (lower) that overlap or touch, cut in the middle of the
    overlap: `cut = B.yPx + floor((A.yPx + A.heightPx − B.yPx) / 2)`. A gives the rows above
    `cut`, B gives the rows from `cut`.
  - Gaps (no overlap) are allowed. Each slice keeps its own edge, and `planAssembly` gives no
    piece for the gap rows. The renderer fills rows that no piece covers with white (the PNG is
    RGB and has no alpha, so unfilled rows would turn black).
  - `pieces` are sorted by `dstY` and never overlap. `dstY` counts from the smallest `yPx`.
    `totalHeight = max(yPx + heightPx) − min(yPx)`.
  - Empty input → `{ totalHeight: 0, pieces: [] }`.
- `piecesForRange(pieces: Piece[], y: number, height: number)` → `Piece[]` cut at the edges of
  the range, with `dstY` relative to `y`. `y` is a whole number >= 0 and `height` >= 1. A range
  that no piece touches gives `[]`.

### `png-stream.js`
- `crc32(bytes: Uint8Array, seed = 0)` → `number` (unsigned). `crc32(b, crc32(a))` equals the
  CRC of `a` followed by `b`.
- `createPngEncoder({ width, height })` → `{ writeRows(rgba, rowCount): Promise<void>, finish(): Promise<Blob> }`.
  Writes an 8-bit RGB PNG (alpha dropped). Uses `CompressionStream('deflate')` (zlib).
  Per-row adaptive filter (None/Sub/Up/Paeth, minimum sum of absolute values).
  Memory: no full-image buffer.
  - `writeRows` takes `rowCount * width * 4` bytes and at most the rows that are left.
    `finish` rejects with `RangeError` if fewer than `height` rows were written. It resolves to
    an `image/png` Blob.
  - **Calls must not overlap.** Await each `writeRows` and `finish` before the next call. A call
    that starts while another one runs rejects and changes nothing, and so does a call after
    `finish`.
  - A call with bad arguments rejects (`TypeError` or `RangeError`) without changing the encoder.

### `names.js` (done)
`sanitizePathSegment` (idempotent: sanitizing a result gives the same result, also for a name with
several dots such as `a.{b}.{c}`, which becomes `a_{b}_{c}`; `isDownloadPath` and `isFolderName`
rely on this), `tileFileName(index, count)` →
`screenshot-NN-of-MM.png` (the numbers have at least two digits and grow with the count).
Names of a finished capture (section 7.3): `captureStamp(date)` → `YYYY-MM-DD HH.mm.ss` (local
time, no colon); `captureBaseName(date, title)` → `Spool <stamp> <title>` (the title is sanitized
and cut at 48 code points; it is left out when nothing usable remains);
`captureFiles({ base, tileCount, saveTiles, saveFull, fitsOneImage })` → `{ kind, index?, path:
string[] }[]` in write order (full image first). One tile that is the full image 1:1
(`fitsOneImage`, default `tileCount === 1`) gives one flat file (the full image, or else the tile).
Any other capture, also one scaled tile, gives `<base>.png` and
`Spool for AI/<base>/screenshot-NN-of-MM.png`. Constants:
`CAPTURE_PREFIX`, `TILES_FOLDER_NAME` (`Spool for AI`), `CAPTURE_TITLE_MAX_LENGTH`.

### Image pipeline (`src/render`)
- `util.js` (pure): `planRowChunks`, `base64ToBytes` (the one decoder: the result page imports it too), `bytesToBase64`,
  `blobToBase64Text`,
  `createAsyncLru`, `thumbnailPlan(widthPx, heightPx)` (a `TilePlan` for the top of the image, at
  most 320 × 480, never scaled up) and `outputWarnings(...)`.
- `render.js` (browser): `createSliceStore`, `createRenderer`, `base64ToBlob`,
  `MAX_DECODED_SLICES`, `FULL_CHUNK_ROWS`. Moved from `src/result/render.js`. The memory rules are
  those of section 6 (at most 2 decoded bitmaps, the full PNG in chunks of at most 512 rows).

### Offscreen store (`src/offscreen/session-store.js`)
`createSessionStore({ imageOps, now, setTimer, clearTimer, onEmpty, maxBytes, totalMaxBytes, maxHeightPx, ttlMs, idleMs })`
→ `{ open, addFrame, finish, drop, release, dropTab, ping, manifest, getSlice, takeForAssembly,
stateOf }`. `offscreen.js` and `handlers.js` connect the messages of section 3 to these methods.
Two more options, `heldBytes()` and `releaseHeld()`, let the bytes of the last capture count in
`totalMaxBytes`: before the store refuses a frame for the total limit it calls `releaseHeld()` once. The store has no browser dependency: image
work goes through `imageOps`, time through `now`, `setTimer` and `clearTimer`. Defaults:
`maxBytes = SESSION_MAX_BYTES`, `totalMaxBytes = TOTAL_MAX_BYTES`, `maxHeightPx =
MAX_TOTAL_HEIGHT_PX`, `ttlMs = SESSION_TTL_MS`, `idleMs = SESSION_IDLE_MS`. Every failure is a
`SpoolError`.

Memory: the slices are `Blob` data, and the browser owns Blob storage. The store writes nothing to
any storage. But under memory pressure, Chromium may page Blob data to a temporary file in the
profile folder (`blob_storage`) and delete it when the Blob is freed. The extension cannot prevent
or observe this. "In memory" therefore means "the extension writes nothing", not "the data never
reaches the disk". The limits (`SESSION_MAX_BYTES` for one session, `TOTAL_MAX_BYTES` for all
sessions, `MAX_TOTAL_HEIGHT_PX` for one image) keep the amount small and bounded, and the timers
free a session that nobody claims.

- **`imageOps`** (browser version in `image-ops.js`, a fake in the unit tests):
  `{ decode(dataUrl): Promise<{ widthPx, heightPx, crop(box), close() }> }`.
  `widthPx` and `heightPx` are the size of the whole bitmap. `crop({ sx, sy, sw, sh })` copies
  that box (device px, inside the bitmap, no scaling) and returns
  `{ blob: Blob, signature: Uint8Array, cols, width, height }`: the PNG of the box and its
  `rowSignature` (`height * cols` values). `close()` frees the pixels. The store calls it for
  every decoded frame, also when the frame fails. A failure inside `imageOps` becomes
  `E_CAPTURE_FAILED` "Could not read the captured image. Try again." (the original error stays
  in `cause`).
- **`addFrame(sessionId, tabId, dataUrl, meta)`** → `IntakeResult`.
  - Frames of one session run one at a time, in call order. A frame is checked against every
    earlier frame, also when the caller does not wait for replies.
  - The crop is `cropRectPx(meta.rect, meta.viewport, bitmap size)`. The first frame fixes the
    session `widthPx` and `scale`. Every later frame needs a scale within 0.01 and a crop width
    within 2 px of `widthPx`, or it fails with `E_CAPTURE_FAILED` "Page zoom changed. Finish
    now to keep what you have." It is then cropped to `widthPx`.
  - Position: `yPx = contentYToPx(meta.contentY, scale)`. A stored slice with the same height
    and a `yPx` within 1 px makes the frame a duplicate: nothing is stored, `index` is -1 and
    `seam.status` is `duplicate`.
  - Jump limit: a frame whose slice neither overlaps nor touches the rows that the session
    covers (from the top of the highest slice to the bottom of the lowest one) fails with
    `E_CAPTURE_FAILED` "The page moved too far. Finish now to keep what you have." It is checked
    before the crop, after the duplicate check, and it does not apply to the first slice. A slice
    that touches the covered rows (no overlap) is accepted, with `seam.status` `unmatched`. Why:
    a page can jump its own scroll position (a script, a virtual list, a hostile page), and a
    slice far from the others would leave a gap and make the image very tall. The agent keeps the
    session open, so the user can finish.
  - Size limits (all give `E_SESSION_TOO_LARGE`; the stored slices stay):
    - `storedBytes + blob.size > maxBytes`: "This capture is too large. Finish now to keep what
      you have."
    - The stored bytes of all sessions (finished ones included, until they are released or expire)
      plus `blob.size` pass `totalMaxBytes`: "This capture is using too much memory. Finish now to
      keep what you have." The check and the store run without an `await` in between, so two
      sessions cannot pass the limit together.
    - The height of the image with the new slice, at its **final** position (after the seam
      correction), passes `maxHeightPx`: "The capture reached its maximum length. Finish now to
      keep what you have." This is a hard limit that does not depend on the page or on the
      settings; the agent's own limit (`settings.maxHeightCss`) normally stops first.
  - Seam: for `initial` and `down` the new slice is compared with the slice above that overlaps
    it, for `up` with the slice below (the nearest one; the other side if only that side
    overlaps). `matchSeam` gets the `SEAM` constants.
  - `IntakeResult = { index, sliceCount, widthPx, totalHeightPx, tileCount, seam, storedBytes }`.
    `index` is the stable insertion number of the slice (never changes). `totalHeightPx` is the
    height of the assembled image so far. `tileCount` is `planTiles` for the tile tier of the
    session. `seam.shiftPx` is the **change applied to the new slice's `yPx`** (positive =
    down): `+shift` when the new slice is the lower one, `−shift` when it is the upper one
    (direction `up`). `seam.status` is `first` for the first slice, `duplicate` (see above),
    `unmatched` with `meanDiff` 255 when no stored slice overlaps the new one, and else the
    result of `matchSeam`.
- **Warnings** (`manifest.warnings`). Steps are numbered from 1 in manifest order. A seam that
  could not be verified is a slice with `seamStatus` `unmatched` or `ambiguous` ("Spool could not
  verify 1 seam, near step 3. Check that area."). A list shows 8 steps at most, then "and N more".
  There is **no gap warning**: the jump limit makes a gap impossible. Every stored slice overlaps
  or touches the rows that were covered before it. A seam correction moves a slice only to a place
  where it overlaps the slice that it was compared with (`matchSeam` skips a shift with less than
  `minOverlapRows`). So the union of the slices is one stretch. (Before the jump limit, a frame
  that overlapped nothing was stored and the manifest warned "Parts 1 and 2 may have a gap.")
  `planAssembly` still supports gaps: it is a library, and it fills them with white.
- **`takeForAssembly(sessionId, tabId)`** (finalize, section 7.9) needs a finished session of this
  tab and returns `{ manifest, tileTier, blobs: Map<index, Blob> }`; the session stays until
  `release`. **`stateOf(sessionId, tabId)`** is `'open'`, `'finished'` or `null`.
- **`takeForAssembly(sessionId, tabId)` needs a finished session** (there is no other way to read
  a manifest: no message asks for it). An unknown or unfinished session gives
  `E_SESSION_NOT_FOUND`. A finished session with no slice gives `E_CAPTURE_FAILED` "Nothing was
  captured." The manifest lists the slices sorted by `yPx`, with `yPx` normalized so that the first
  slice is 0. `SliceInfo.index` is the insertion number.
- **Other methods.** `open(sessionId, tabId, title, tileTier)`: the same id and tab again keeps
  the session; the same id on another tab fails with `E_SESSION_NOT_FOUND`. `finish` waits for
  the frames in progress; frames after it fail with `E_SESSION_NOT_FOUND`; a second call does
  nothing. `drop(sessionId, tabId)` (cancel) removes an **unfinished** session of that tab.
  `release(sessionId)` (the result page has read the session) removes a **finished** session of
  any tab. `dropTab(tabId)` removes the unfinished sessions of a tab. All three return
  `{ remaining }`. `drop` and `release` do nothing, and give no error, in every other case (unknown
  id, other tab, other state): see the rules in section 3.
  `ping()` returns `{ sessions }`. `onEmpty` is called when a removal leaves no session (a
  failing callback is ignored).
- **Timeouts.** One timer per session, and it ends the session with the same effect as `drop`.
  - Unfinished session: `SESSION_IDLE_MS` (30 min) after the last `open` or `addFrame`. Every
    frame of the session restarts it, also a frame that fails. A frame for another tab or for an
    unknown session does not. `finish`, `drop` and `drop-tab` stop it.
  - Finished session: `SESSION_TTL_MS` (15 min) after `finish`, unless `release` took it earlier.
    `offscreen/finalize` releases the session as soon as the outputs exist, so this timer only
    covers a finalize that failed (Done can be tried again).
  - A frame that is in progress when its session expires fails with `E_SESSION_NOT_FOUND`, and
    its bitmap is closed.

## 5. Page scripts (`src/page`, namespace `globalThis.__spool`)

Each file: `(() => { 'use strict'; ... })();` and registers its module on every injection on
the shared namespace `ns` (next subsection): `ns.lib = Object.freeze({...})`.
There is **no** "already loaded" guard: the isolated world survives an extension reload, so a
guard would keep stale code. The SW does not inject while an agent is active (step 3a).
No module syntax. No globals except `__spool`. Types for the namespace are in
`types/page-globals.d.ts` (the namespace and the capture side) and `types/page-cards.d.ts` (the cards). `ns.overlayHosts` is a `Set` of the overlay hosts that this world made
and did not remove (see `overlay.js`). `ns.cardHosts` is the same for the toast and the shelf (see
`ui-kit.js`). The files are injected in this order (`PATHS.pageScripts`): `page-lib.js`,
`ui-kit.js`, `overlay.js`, `toast.js`, `shelf.js`, `agent.js`.

### Names that the page can shadow (DOM clobbering)
Page markup can replace names that a script reads: `<img name="title">` replaces `document.title`,
`<form><input name="style">` replaces `form.style`, and an element with `id="__spool"`
replaces `globalThis.__spool`. The page cannot change the prototypes or the built-ins of the
isolated world. So every page script follows these rules:
- Namespace: `__spool` is an **own, non-enumerable** property of the global that holds a plain
  object (`Object.prototype.toString.call(v) === '[object Object]'`; this test also works across
  realms). A file uses the existing one when `Object.hasOwn(globalThis, '__spool')` and the
  value is a plain object. Else it defines a new one with `Object.defineProperty(globalThis,
  '__spool', { value: {}, writable: true, configurable: true, enumerable: false })`. Never
  `globalThis.__spool ??= {}`, and never a read that can reach a named element. The functions
  that the SW injects (`installConfig`, `startAgent` in `src/sw/start.js`) follow the same rule.
- DOM reads: each read of an entry point of `document` and each read of an element property uses
  the accessor that was taken from the prototype when the script loaded, called with
  `.call`/`.apply`. These are: `Document.prototype` (`documentElement`, `body`,
  `scrollingElement`, `title`, `elementsFromPoint`, `createTreeWalker`, `createElement`,
  `createTextNode`, `querySelectorAll`), `ShadowRoot.prototype` (`host`, `elementsFromPoint`),
  `Node.prototype` (`parentElement`, `nodeType`, `getRootNode`), `Element.prototype`
  (`shadowRoot`, `assignedSlot`, `clientLeft`, `clientTop`, `clientWidth`, `clientHeight`,
  `scrollHeight`, `scrollTop`, `scrollTo`, `getBoundingClientRect`, `append`) and the `style`
  getter of `HTMLElement.prototype` and `SVGElement.prototype`. Without a prototype (a unit test
  with a fake DOM) the plain property is used.
- Built-ins of the global (`innerWidth`, `getComputedStyle`, `chrome`) are own properties:
  markup cannot shadow them.

### `page-lib.js` → `__spool.lib`
- `findScrollTarget(rect: Rect)` → `{ kind: 'document' | 'element', el: Element, box: Rect }`.
  Sample points in `rect` with `document.elementsFromPoint`; walk up from the hit (cross
  shadow roots through `host`); the first element with `scrollHeight > clientHeight + 1` and
  computed `overflow-y` in `auto | scroll | overlay` wins. Ignore the overlay host. Fallback:
  `document.scrollingElement` (kind `document`, box = viewport minus scrollbars).
  `box` = the element's visible client box in viewport coords (border and scrollbars excluded,
  intersected with the viewport and with clipping ancestors).
- `listScrollTargets()` → `ScrollTarget[]`: the scroll panels that are on screen, in reading order
  (top to bottom, then left to right; the larger one first when two start at the same place). The
  overlay uses it for the keyboard selection (Tab, Shift+Tab). The panels are the same ones that
  `findScrollTarget` can return for a point (the same sampling of `document.elementsFromPoint`
  over the whole viewport, the same `box`), so a panel that a click can select can be reached
  with the keyboard. The page itself is in the list when it scrolls. A panel that is smaller than
  24 px in either direction is left out, and the list stops at 24 panels. The list is never empty:
  when nothing scrolls, it holds the page itself (kind `document`), as a click on the page does.
- `clipRect(a: Rect, b: Rect)` → `Rect | null` (null if the area is < 1 px high or wide).
- `getScrollTop(t)`, `maxScrollTop(t)`, `setScrollTop(t, top)` (instant; ignores
  `scroll-behavior`), `contentYOf(t, rect)` (= scrollTop + rect.y − box.y for elements,
  scrollY + rect.y for the document).
- `createOverlayScanner(ignore: Element | null, target: ScrollTarget)` →
  `{ collect(rect: Rect): Array<{ el: Element, kind: 'fixed' | 'sticky' }> }`. `collect` returns
  each pinned element (computed `position` `fixed` or `sticky`, given as `kind`) whose border box
  meets `rect` (viewport coordinates, clipped to the viewport). It never returns `ignore` or its
  descendants, `html`, `body`, `target.el` or any ancestor of `target.el` (a fixed app wrapper
  that holds the scroller: hiding it would hide the capture). Two sources are merged:
  1. Hit test, on every call: a grid of points in `rect` (step 32 px, at most 24 × 24) with
     `elementsFromPoint` (open shadow roots included). Each hit and each of its ancestors is a
     candidate. This also finds a fixed wrapper that has no box of its own (its child is hit).
  2. Full scan, once per scanner (at the first `collect`): a `TreeWalker` over the document and
     over every open shadow root, `getComputedStyle(el).position` of each element, at most
     50 000 elements. It finds pinned elements that a hit test cannot see (`pointer-events: none`,
     for example a fade above a chat composer). Later calls only check these candidates again
     (still pinned? box meets `rect`?). A pinned element that is created after the scan and takes
     no pointer events is not found. A scan that throws is ignored (the hit test result stays).
- `createStyleJar()` → `{ set(el, prop, value), restoreAll(), get size() }`. `set` applies an
  inline `!important` value and records the old value and priority once per (el, prop).
  `restoreAll` restores in reverse order and never throws.
- `nextFrames(n = 2)` → `Promise<void>` (n × requestAnimationFrame). `sleep(ms)`.

### `overlay.js` → `__spool.overlay`
- `createOverlay({ onRegion(rect: Rect), onCommand(cmd), copyOnDone?: boolean })` → handle.
  `copyOnDone` is the setting of the same name (default `true`): the agent passes it, and the finish
  button says "Copy & save", or "Save" when it is `false`.
  `cmd` is `'down' | 'up' | 'auto' | 'done' | 'cancel'`.
- Host element: one `div` with a **closed** shadow root, `position: fixed; inset: 0;
  z-index: 2147483647`. Styles only through a constructable `CSSStyleSheet` in
  `adoptedStyleSheets` (page CSP can block `<style>`). No `innerHTML`.
- The page sees as little of the host as possible. The host has **no attribute that shows its
  state or its identity**: no `data-*` marker and no "hidden" flag (the page could watch it and
  learn the moment of a capture). The only attribute is `popover="manual"` (see below). All state
  lives inside the closed shadow root. An orphan host of an earlier injection is found in
  `ns.overlayHosts` (and by the old marker attribute `data-spool-host`, which only older
  versions set) and removed when the next overlay starts.
- Top layer: a large `z-index` does not put the host above a modal `<dialog>`, a popover or a
  fullscreen element. The host is a manual popover: `host.popover = 'manual'`, then
  `host.showPopover()`. A modal dialog makes everything outside it inert, so while one is open
  (`dialog:modal`, the last one) the host is a child of that dialog (a top-layer element is
  placed against the viewport, so its box does not change). Else it is a child of `<html>`. Without
  popover support, or when `showPopover()` throws (the `popover` attribute is then removed), the
  host stays an ordinary fixed element.
- Handle API:
  - `host: Element` (the `ignore` argument of `createOverlayScanner`). It can be under
    `<html>` or under an open modal dialog, so do not look for it by its place.
  - `beginSelect()`: page dim and a crosshair cursor over the viewport; drag a box (min 24×24)
    with a live size label ("200 × 240"); release → `onRegion(rect)`. A click without a drag
    (movement < 4 px) selects the whole visible scroll area under the pointer:
    `onRegion(lib.findScrollTarget(pointRect).box)`. Esc → `onCommand('cancel')`.
    Hover: the scroll panel under the pointer gets an amber outline and the label "Click to spool
    this panel". The hit test is `lib.findScrollTarget` of a 1 × 1 rect at the pointer, at most once
    per animation frame (a `pointermove` or a `scroll` only schedules it). No hover test during a
    drag, after a pick or in a session. The hint pill, centred at the top: "Click a panel or drag
    an area · Esc to cancel". A message (an error of the agent, "That box is too small. Drag a
    larger box.") shows in a pill under it. The label of a panel never lies under the hint pill: when
    the place above the panel would touch the pill (a panel that starts beside a sidebar, or just
    below the pill), the label moves inside the panel, to its top edge (below the pill when the pill
    is there too).
    - Keyboard selection. The overlay is a dialog (`role="dialog"`, `aria-modal="true"`,
      `aria-label` "Spool: choose what to capture") and **takes the keyboard focus** when the selection
      starts (`tabindex="-1"` on the layer, a script focuses it). `Tab` and `Shift+Tab` move the
      highlight over `lib.listScrollTargets()`: the first `Tab` goes to the first panel, the first
      `Shift+Tab` to the last one, and the list is a ring. The highlight looks like a hover (outline
      and label); the label says "Press Enter to spool this panel". The list is read again at each key.
      When the pointer put the highlight on a panel, the next `Tab` goes on from that panel. A
      pointer move takes the highlight back, and a hover test that is on its way is dropped when a
      key moves the highlight. `Enter` selects the highlighted panel (`onRegion(box)`, with the box
      as it is at that moment). With no highlight, `Enter` selects the main panel: the one that
      `lib.findScrollTarget` finds at the middle of the window. A held `Enter` selects once. After
      the pick the keys do nothing until the session starts (or the agent rejects the area and
      `beginSelect()` runs again). `Escape` cancels, as before. Only these three keys are claimed
      in this mode, and only without Ctrl, Alt or Meta (`Ctrl+Tab` stays with the browser).
    - Announcement. A live region (`role="status"`, `aria-live="polite"`, hidden from the eye, and
      the `aria-describedby` of the dialog) holds the hint: "Choose what to capture. Press Tab or
      Shift and Tab to move between the scroll panels, Enter to select the highlighted panel, or
      Escape to cancel. You can also click a panel or drag an area." Each highlight by the keyboard
      replaces it with the panel: "Scroll panel 2 of 3, 520 by 704 pixels. Press Enter to select it,
      or Tab for the next one." ("Whole page" for the page itself, no "2 of 3" and no "next" for a
      list of one). `showSession()` empties it. The hint pill and the live region both stay in the
      accessibility tree.
  - `showSession(rect)`: amber outline around `rect` and the dim outside it (a hole in the dim,
    no second layer), the **HUD** and the **thread**. The layer blocks page pointer events
    during the session.
    - HUD (`role="toolbar"`, always dark graphite): `Scroll ↓ [Space]`, `↑`, `Auto [A]`, the
      readout, `Copy & save [Enter]` (the only filled amber button; `Save [Enter]` when the setting
      `copyOnDone` is off) and `Cancel [Esc]` (icon button).
      Every button has an `aria-label` of the form "Name (key)": "Scroll down (Space)", "Scroll up
      (Shift+Space)", "Auto scroll (A)" (while Auto runs: "Stop auto (A)"), "Copy and save (Enter)" ("Save (Enter)" when the setting
      `copyOnDone` is off; the tooltip has the same text) and "Cancel (Esc)". Centred under the selection with a 12 px gap; above it, else
      inside at the bottom, when there is no room. A message of the agent shows in a pill on the
      side of the HUD that has room. A narrow window (up to 820 px) puts the readout on its own row.
    - Done pressed: the button says "Finishing…" with a turning spool (no check, no keycap), its
      `aria-label` is "Finishing" and it has `aria-disabled="true"`. It does so while the agent is
      busy after the press, until the toast takes over (the overlay is removed). The Cancel button is
      disabled while the agent reports `finishing`. A message of the error level (the finish failed,
      or there was nothing to finish) or a new `beginSelect()` / `showSession()` puts the label back.
      The agent's own message pill is separate (see `agent.js`).
    - Input while hidden. The layer keeps its place in the viewport for the whole capture (see
      `hideForCapture`): a click, a press or a wheel turn is never a click on the page.
      `pointerdown`, `click` and `wheel` on the layer do what they do while the overlay shows:
      a press on the panel (not on the HUD) stops Auto, the wheel stops Auto and is kept from the
      page, and a click on the place of a HUD button presses that button (the HUD keeps its layout
      while it is hidden, so the overlay compares the point with the box of each button; a disabled
      button does nothing). So Stop, Scroll, Up, Done and Cancel all work during a capture; Done and
      Cancel reach the agent at once, which honours them after the step (section 5, `agent.js`). A
      press that began while the overlay was hidden counts where it began, also when the click ends
      after the overlay shows again.
    - Readout (`role="status"`, polite): "4 steps · 6,240 px · 3 AI screenshots" (singular: "1 step",
      "1 AI screenshot"). At the end of the panel: "End of panel · 3 AI screenshots".
    - Auto running: the Auto button is pressed, its label is "Stop [A]" and its icon is a turning
      spool (1.2 s per turn; still under `prefers-reduced-motion`). While Auto runs, any other
      input stops it with the same `'auto'` command: `Space`, `ArrowDown`, `ArrowUp`, the wheel, a
      click on the panel, the Scroll and Up buttons. One request is sent per run (a flag clears when
      the status says `auto: false`).
    - Thread: a 3 px line 6 px right of the selection (inside it when the window edge is too
      near). The amber fill, three ticks and a dot follow `progress`; the dot grows from 11 to
      15 px at the end.
    - End of panel (`atEnd`): the Scroll button looks off and says "Nothing more below" on hover
      or focus (it still works: the page can have grown). Only then does the button have
      `aria-describedby` for that tip (the tip itself is `aria-hidden`: a screen reader reads it as
      the description at the end, and never before). The thread is full and **Done gets the
      focus** with a visible ring, so Enter finishes. The overlay holds the focus on Done (also
      after a capture, when a hidden button loses it) until the user presses Tab. While it holds
      it, `Enter` and `Space` keep their overlay meaning (Done, Scroll) instead of pressing the
      focused button. The focus goes away when `atEnd` turns false again (it goes back to the
      layer). The same holds while the layer itself has the focus (the normal case: a mouse press
      does not move the focus).
  - `setStatus({ slices, heightPx, tiles, auto, level, message, progress, atEnd, finishing })` (`level`:
    info | warn | error). `progress` is 0..1 (scroll position of the target / its maximum), `atEnd`
    is a boolean. Both are supplied by the agent. `finishing` (optional, default false) is true while
    the save of Done is under way: the Cancel button is disabled (`disabled`), and Cancel and Esc do
    nothing (Esc is still kept from the page). `beginSelect()` and `showSession()` reset it.
  - `setBusy(busy)`: disables step buttons (Done and Cancel stay active, except while `finishing`).
  - `hideForCapture()` → `Promise<void>`: adds the class `hidden` (`visibility: hidden`) to the
    root element **inside** the closed shadow root, then `nextFrames(2)`. Nothing on the host
    changes. Everything that the user sees is hidden: the capture holds no pixel of the overlay.
    One element is excepted: the **input layer** (`.shield`, the last child of the root, `aria-hidden`).
    It has no fill, no border, no shadow and no outline (`background: transparent`), so it paints
    nothing. While the class is set it is `visibility: visible`, so it takes the pointer and the
    wheel over the whole viewport; without the class it is `visibility: hidden`. The host stays the
    element that `elementFromPoint` finds at every point and at every moment. It remembers which part of the
    overlay had the focus, because a hidden element loses it.
  - `showAfterCapture()`: removes the class. The focus goes back to Done at the end of the panel,
    else to the part of the overlay that had it.
  - `keepOnTop()`: makes sure the overlay is above what the page opened later. If an open modal
    dialog exists and the host is not its child (or none exists and the host is not under
    `<html>`), it moves the host there and shows the popover again. Else, if the host is not the
    topmost element at the middle of the viewport (`elementsFromPoint`), it hides and shows the
    popover again. It does nothing before `beginSelect()`, while the overlay is hidden for a
    capture, and after `destroy()`. The agent calls it from its watchdog.
  - `destroy()`: removes the host and all listeners. Idempotent. The focus goes back to the element
    of the page that had it before the overlay opened (open shadow roots included), when it is still
    in the page and the user did not move the focus since. A capture that starts in a chat editor
    so ends with the focus in that editor (the user pastes the result there).
- Look: brand "Spool", quiet and native. HUD graphite `#1C1D20`, text `#EDEEF0`, muted `#A1A4AA`,
  line `#2A2C30`, accent `#FFB224` (text on it `#1B1C1E`). An amber outline on the page carries a
  1 px dark halo. system font stack (`system-ui, -apple-system`, then Segoe UI Variable for Windows, Roboto; no web fonts; the same order in `ui-kit.js` and `overlay.js`), radii 8 and 12, keycaps are small
  outlined chips, icons are inline SVG with a 1.5 px stroke (made with `createElementNS`; the
  namespace name is written in two parts so that the policy scan for URLs does not flag it).
  Motion: 83, 167 and 250 ms; enter `cubic-bezier(0, 0, 0, 1)`, exit `cubic-bezier(1, 0, 1, 1)`.
  `prefers-reduced-motion: reduce` leaves only opacity changes. `forced-colors: active` uses system
  colours and an outline instead of the dim.
- Keyboard (window, capture phase, only while the overlay exists): `Space` / `ArrowDown` →
  down, `ArrowUp` / `Shift+Space` → up, `a` → auto (toggle; also the key in the place of A on a layout with no Latin letters: `e.code === 'KeyA'` with a letter of another script, so a Latin layout that has another letter there, like AZERTY, keeps it), `Enter` → done, `Escape` → cancel.
  While selecting, `Escape` is the only command. `Tab`, `Shift+Tab` and `Enter` choose a panel then
  (see `beginSelect()`). Call `preventDefault()` and `stopImmediatePropagation()` only for these keys.
  A key with Ctrl, Alt or Meta is not claimed. Keys and pointer events work the same while the host is
  inside a modal dialog.
- Trusted input only: every listener of the overlay (keyboard, pointer, wheel, button clicks,
  resize) ignores an event whose `isTrusted` is not `true`. A page script can dispatch fake events
  into the window; those do not select, scroll, step, finish or cancel. A fake event is not
  stopped, so the page still receives it.

### `ui-kit.js` → `__spool.ui`
Shared pieces of the toast and the card of the last capture (the overlay keeps its own, older copy). Types: `types/page-cards.d.ts`.
- `createCardHost(css, { onOrphan, onDismiss })` → `{ host, shadow, root, listen, closeOnEscape, keepOnTop, raise, destroy,
  isDestroyed }`. The host has a **closed** shadow root, styles only through a constructable
  `CSSStyleSheet` (`BASE_CSS` + `css`), no attribute but `popover="manual"`, and the same top layer
  rules as the overlay (a child of `<html>`, or of the open modal dialog). A watchdog (1000 ms)
  calls `keepOnTop()`, and when the extension context is invalid it destroys the card and calls
  `onOrphan`. A new card closes the earlier cards. The registry `ns.cardClosers` holds one closer for each card
  on screen (`onDismiss`, then `destroy()`), also for a card of an earlier injection: each
  injection loads new instances of the scripts, and only the registry in the namespace survives.
  `dismissCards()` calls every closer, so an old card does not stay on the page and keeps no listener
  (Esc, paste, copy, cut, visibility) of a new capture. `listen(target,
  type, handler, options)` acts only on trusted events, never throws, and is removed by `destroy()`.
  `raise()`: hide the popover and show it again, which puts the card last in the top layer, above a
  page element that a hit test does not see (`pointer-events: none`).
- `closeOnEscape(surface, close, persistent)`: one `keydown` listener on the window, in the capture phase. A card that hides by
  itself (`persistent` false: the short toast) takes every plain Esc, closes, and the page does not get the key. A card that
  **stays** (`persistent` true: the long toast, the card of the last capture) takes Esc **only while the pointer is over
  `surface` or the focus is inside the card** (`ShadowRoot.activeElement`). In every other case it does not touch the event: a chat
  stops its answer with Esc, and the close button is the way to close the card. Esc with Ctrl, Meta or Alt, and Esc while the user
  composes text (`isComposing`), are never taken.
- `send(config, key, fields)` → `Promise<{ ok: true, data } | { ok: false, code, message }>`: one
  message to the service worker; `key` is a name in `config.msg` (for example `PAGE_GET_TILE`).
  Never throws.
- `writeImage(promiseOfBlob)` → `Promise<{ ok: true } | { ok: false, reason, name }>`: `navigator.clipboard.write([new
  ClipboardItem({ 'image/png': promise })])`. The call is made at once, so a caller that needs the user's gesture calls it with no
  `await` before. `reason`: `'unavailable'` (the page has no clipboard API, for example an `http:` page; nothing is called),
  `'data'` (the image promise failed), `'blocked'` (the browser refused: `NotAllowedError` for a document without the focus or a
  page with `Permissions-Policy: clipboard-write=()`, `SecurityError`, or any other refusal that is not the image's own failure).
  `name` is the name of the browser's error. Never rejects. `canWriteImage()` tells if the API is there.
  `copyImage(promiseOfBlob)` → `Promise<boolean>` is `(await writeImage(p)).ok` (the agent calls it).
- `pngBlob(base64)`, `drawPng(canvas, base64)` (uses `createImageBitmap`, never an
  `<img>` or a blob URL, so the CSP of the page cannot block it), `pageHidden()` (`document.visibilityState` is `'hidden'`),
  `pageFocused()` (`document.hasFocus()`),
  `shortcutOf(config, 'start' | 'insert')` (the key of `config.shortcuts`, `''` when the command has none,
  the manifest key when the config has no keys), `withKeys(config, text)` (puts the real keys into
  "Press Alt+Shift+V again." and "Press Alt+Shift+S to spool a page.", which the worker and the offscreen document write, as in
  "Nothing to paste yet. Press Alt+Shift+S to spool a page."; a command without a key gets "Open the last capture here again."
  and "Click the Spool button to spool a page."), `dismissCards()`, `icon(name)`, `glyph()`, `num`, `sizeText`, `tileFileName`.
- `keysOf(config, 'start' | 'insert' | 'paste')` → `{ parts, text }`: a key as it shows on screen. The worker writes the keys for
  the system of the user into `config.keys` (`src/lib/keys.js`: "Alt+Shift+V" on Windows and Linux, "⌃⇧V" on a Mac;
  the Paste key is "Ctrl+V" or "⌘V"). A config without `keys` gets `config.shortcuts` split at "+" and the Paste key of
  `navigator.platform`. No parts: the command has no key. `withKeys` puts these texts into the messages.
- `limitsOf(config)` → `{ maxImages, maxClipboardBytes }`: `config.limits`, or the built-in copies of `MAX_IMAGES_PER_MESSAGE` (20)
  and `MAX_CLIPBOARD_BITMAP_BYTES` (256 MiB), which `test/unit/clipboard-limit.test.js` checks against `constants.js`.
  `exceedsClipboard(widthPx, heightPx, maxBytes)` is `width × height × 4`
  against the limit (a copy of `exceedsClipboardLimit` in `src/lib/clipboard-limit.js`).
- `goneReason(config, code, message, place)` → the words of a card for an error reply that says the capture is gone for good, or
  `''` for any other code. `E_CAPTURE_EXPIRED`: "This capture has expired. Capture again with Alt+Shift+S." (the real key; "…with
  the Spool button." without one). `E_CAPTURE_REPLACED`: "A newer capture replaced this one."; `place` `'shelf'` adds "Press
  Alt+Shift+V again." `E_SESSION_NOT_FOUND` (the worker does not know the capture): the message of the reply through `withKeys`,
  or the words for "expired" when it has none.
- **`createTray(options)`** → `{ element, copy(item, how?), adopt(index), setExternal(state, reason?), prompt(), setAdvance(on),
  state(), stop() }`: the row of numbered buttons ("chips"), one for each AI screenshot, that the toast and the card of the last
  capture share. `options`: `card` (its `listen`), `config`, `count`, `place` (`'toast' | 'shelf'`), `load(item)` and
  `fallback(item)` (two requests to the worker, each a `Promise<Reply>`; `item` is a 0-based screenshot or `'full'`), `ready?()`
  (the guard of the card), `advance?` (paste-to-advance at the start), `onStatus(status)` (a line for the card: `{ kind, level,
  text, hint?, item? }`) and `onChange?()`.
  - **Chips.** The label is the number. States for the life of the card, with these accessible names (also the tooltip): idle
    "Copy screenshot 3"; loading "Copying screenshot 3"; on the clipboard "Screenshot 3 is on the clipboard"; done "Screenshot 3
    pasted" (the tray saw the paste) or "Screenshot 3 copied" (another item took its place and no paste was seen); failed
    "Screenshot 3 was not copied: <reason>". Nothing resets a chip after a time. The **next** chip (the lowest that is not done,
    after the one on the clipboard) has an outline (`data-next`). The chips have one width, so a number never moves when a state
    changes. More than `limits.maxImagesPerMessage` (20) screenshots: a line after chip 20 (and 40, …) and the note "Most AI chats
    take 20 images in one message. Send after 20, then go on."
  - **One clipboard queue.** Every write of the card goes through `copy()`. A click starts `clipboard.write` in the same task. A
    new request takes the place of one that has not ended: the image promise of the older write is rejected, so that write
    fails, and its chip goes back to the state that it had. When the browser already has the image of the older write (that
    write cannot be stopped), the new write starts when the older one ended (at most 1 s later). So the newest request is always
    the last write. A chip shows as on the clipboard only after its own write was accepted and no newer request exists, and one
    chip at most is on the clipboard. `copy('full')` uses the same queue; after it no chip is on the clipboard. The requests to
    the worker (`fallback`) keep the same order: one at a time, the next one only after the answer, and a request that was
    replaced before it was sent is not sent.
  - **Bytes.** The image of an item is asked for with `load(item)` when it is needed. When screenshot `k` is on the clipboard,
    `k + 1` is fetched ahead, so the next write has its bytes at once. The tray keeps these two and no more. A page without
    the clipboard API gets no bytes at all, and after a write that the worker made nothing is fetched ahead.
  - **Failures**, in this order. (1) The reply says that the capture is gone (`goneReason`): the status says why, every chip is
    off (`disabled`) and `state().gone` is true, for good. (2) The page has no clipboard API, or the browser refused the write:
    the tray sends `fallback(item)`; `{ copied: true }` → on the clipboard; anything else (also an error reply) → the chip fails
    with "This page blocks copying. Open the capture page and copy there." and the status has `kind: 'blocked'` (the card
    makes **Open** stand out). (3) Any other failure: the chip fails with the message of the reply (for `E_SESSION_TOO_LARGE`
    and for any reply that has one), or "Could not copy screenshot 3. Try again." The reason is in the status line and in the
    name and tooltip of the chip, and it stays until the next action.
  - **Paste-to-advance.** The tray listens for trusted `paste`, `copy` and `cut` events on the window (capture phase). Of a paste
    it reads **`event.clipboardData.types` and nothing else** (never the items, the files or the data), and it never calls
    `preventDefault` or `stopPropagation`. An *image paste* has `'Files'` and no `'text/plain'`. Armed: paste-to-advance is on, a
    chip `k` is on the clipboard, and nothing paused it. Armed and image paste: `k` is done ("pasted"). The last one: "All N
    pasted." After screenshot 20 (the limit of one message): "20 pasted. Send your message, then click 21.", paused. Else, **250
    ms later and never inside the paste** (the page reads its paste first), the tray writes `k + 1` through the queue: "Screenshot
    4 is on the clipboard. Press Ctrl+V." A second image paste before that write ended is `k` again: "Screenshot 3 may be in
    twice. Remove one." (the next status keeps that warning). **Paused** ("Paused. Click a number to go on."; the chip on the
    clipboard goes back to done or idle) by: a trusted paste that is not an image paste, a trusted `copy` or `cut` in the document
    (the clipboard is not Spool's any more), `ready()` false at the time of the write. A refused write whose fallback also
    failed pauses with "Click 4 to copy the next one." A click on any chip arms it again from that chip. A paste inside a
    cross-origin frame is not seen: the user clicks the numbers.
  - **The guard.** `ready()` is asked in the same task before anything brings bytes into the page or writes the clipboard: a
    click, the fetch ahead, a write after a paste, `copy(0, 'first')`. Not ready: no `load`, no write; a click gets the status
    "Something on this page covers Spool. Click again in a moment.", a write after a paste pauses, and the first screenshot
    turns into "Click 1 to start."
  - `copy(0, 'first')`: the first screenshot without a click. Refused by the browser and by the worker: no failure is shown,
    the status is "Click 1 to start." (`prompt()`). `adopt(index)`: another writer (the agent, at finish) put that screenshot on
    the clipboard. `setExternal('pending' | 'failed' | 'idle', reason?)`: the state of that other copy; while it is pending the
    chips are off, so the two writes cannot race. `stop()`: the card closes; no timer and no request stays.
- Version 2 removed what only the synthetic paste used: `findPasteTarget`, `findComposer`, `pickComposer`, `takesPaste`,
  `isFrameOwner`, `planBatches`, `mapLimit`, `focusedElement`. No page script makes a `ClipboardEvent` or a `DataTransfer`.
- Names that markup can shadow are read through the prototypes (see "Names that the page can
  shadow"), like in the other files.

### `toast.js` → `__spool.toast`
- `show({ config, summary, copy })` → `{ setCopy(state, detail?), close() } | null`. `summary` is the
  `FinishSummary` (section 7.4). `copy` is the state of the copy of AI screenshot 1 that finish makes: `'pending' | 'copied' |
  'failed' | 'skipped'` (`'skipped'`: the setting `copyOnDone` is off, nothing is copied, the state is final at once).
  `'toolarge'` (version 1) is still accepted and shows like `'skipped'` on a long toast. It closes the toast
  that is on screen. `null` for a summary without a session ID. `dismiss()` closes the current toast.
- **Short capture** (`tileCount` is 1): thumbnail on a `<canvas>` (the top of the image), the title ("Copying…", "Copied", "Not
  copied" with `detail` or "Use Open to copy it.", "Ready" for `'skipped'`), the caption "1,500 × 2,210 px" with the save state
  (below), **Save**, **Open** (`page/open-result`; the toast closes when the reply is `ok`) and "Paste [Ctrl] [V]"
  (`config.keys.paste`: "⌘ V" on a Mac) when the copy worked. No chips.
- **Long capture** (`tileCount` > 1; `fitsOneImage` is not looked at) is the **tray**. It **never hides by itself**: no
  countdown, no bar, and `summary.teach` is ignored. It closes with the close button, with Esc under the rule of
  `closeOnEscape` (the pointer over it or the focus inside it), or when a new capture or a new card starts in the tab.
  - Title: `'pending'` "Copying screenshot 1…"; `'copied'` "Screenshot 1 of N is on your clipboard"; `'failed'` "Not copied"
    with `detail` (or "Click 1 to try again.") in the note; `'skipped'` "N screenshots ready". After that the title follows the
    tray: "Copying screenshot 3…", "Screenshot 3 of N is on your clipboard", "The full image is on your clipboard", "All N
    screenshots are done", "This capture is gone".
  - Caption: "N AI screenshots · 1,152 × 60,000 px" with the save state.
  - A tinted block with the route: "Paste it, then click 2 for the next one. In another tab: press [Alt]+[Shift]+[V], then paste
    once per screenshot." (the key is `config.keys.insert`, one keycap for each key, with a "+" between them except for the
    glyphs of a Mac; with no key: "… In another tab: set a shortcut for Spool in your browser, then use it to paste the rest.").
    The first sentence follows the tray: the next number, "Paste it." for the last one, "Click 1, paste it, then click the next
    number." when nothing is on the clipboard.
  - The chips: `ui.createTray` with `load` = `page/get-tile { sessionId, index }` (`page/get-clipboard` for `'full'`), `fallback`
    = `page/clipboard-fallback { sessionId, item }`, `advance` = `config.settings.pasteAdvance` (on unless it is `false`), and
    **no `ready`**: the toast has no guard against a cover, because it only offers the capture that this same page just made.
    `setCopy('copied')` → `tray.adopt(0)`: chip 1 is on the clipboard and screenshot 2 is fetched ahead. `'pending'` and
    `'failed'` go to `tray.setExternal`. Paste-to-advance runs here too, when the user pastes in the captured tab.
  - The line of the tray (a failure, a pause, "Screenshot 3 may be in twice.") shows in the note; what is on the clipboard is in
    the title. A status of kind `'blocked'` makes **Open** the main button.
  - Actions: **Save**, **Open** (`page/open-result`; the long toast stays), **Desktop app** (`page/open-window`; tooltip "A small
    window with the numbers, for apps outside the browser"), the link **Copy full image** (`tray.copy('full')`; left out when
    `fullBytes` is 0 or `ui.exceedsClipboard(...)`), and **Show in folder**. A request that the worker refuses shows its message
    in the note; a second press while one runs does nothing.
- **Saving.** The save state comes from `summary.save`, and after a press on Save from the reply. "Saved" is said only for a
  save that wrote files (`location` not `'none'`, `files` > 0, no `error`): **never for zero files**.
  - Nothing saved and no problem: no save text (the caption ends with "· Not saved" only when `config.settings.autoSave` is on).
  - Saved: the caption ends with "· Saved to <place>", and there is no Save button.
  - A save that finish made and that did not work (auto-save on): a warning block, with **Save** as the main button:
    "Not saved: <folder> needs your permission." (`needsPermission`), "Not saved: <folder> is missing." (`folderMissing`), "Not
    saved: <error>", or "2 of 6 files didn't save. <error>" when some files were written (`failed`; "Some files" without the
    count). `<folder>` is `save.folderLabel` in the format of the place ("Your folder" when the reply has none).
  - **Save** sends `page/save { sessionId }`. The button says "Saving…" and ignores a second press. A save that wrote the files:
    the caption gets "· Saved to <place>" and the button says "Saved" and is off. `opened: true`: the note says "Chrome needs one
    click to save to <folder>. Finish it in the tab that opened." (`folderMissing`: "<folder> is missing. Choose a folder in the
    tab that opened."), and the button stays. Any other result: the note has the reason (the texts above, or "Not saved. Try
    again."), and the button stays. An error reply: its message.
  - The first-save question (`save.askFolder`), the **Reconnect** block, the link **Change** and the line "Desktop app: drag
    them from …" are gone. The toast never sends `page/open-options`.
- **Show in folder** (a button on a short toast, a link on a long one) shows for a save in Downloads that wrote files, also after
  a press on Save. A trusted click sends `page/show-in-folder { sessionId }`. The toast stays; when the
  worker refuses, its message shows in the note. It does not show for a folder that the user picked: the browser has no call to reveal it.
- The note shows, in this order: the line of the tray (or the failure of the first copy), the result of Save, the message of a
  refused button, the first line of `summary.warnings`.
- The place of the save (`<place>`) shows in one format in the toast, the capture page and Settings:
  "Downloads › Spool" for a save in Downloads, the names of the folder and of the folders below it for a
  chosen folder ("Pictures › Screenshots"; "Screenshots" when the user picked a folder of that name).
  `SaveInfo.label` on the wire is `Downloads/<folderName>` or the names joined with "/";
  `formatSaveLabel()` in `src/lib/labels.js` makes the text (the capture page, Settings). The toast has
  its own copy, `placeLabel`, because a page script cannot import a module;
  `test/unit/toast-labels.test.js` checks that both give the same text.
- **Countdown, short toast only**: 6 s, which starts when the copy is not `pending` any more. Hover, focus inside the toast, a
  request that runs (Open, Save) and **a tab that is not shown** (`document.visibilityState` `'hidden'`, with a
  `visibilitychange` listener) hold it; it goes on with the time that was left. After the answer of Save it has 6 s again. **Esc
  closes a short toast and the page does not get that key** (a modal dialog of the page stays open). The close button has
  `aria-label` "Close (Esc)".
- The toast never takes the focus (a press on it does not move the focus), never uses `innerHTML` (all text of the capture goes
  through `textContent`), has `role="status"` and `aria-live="polite"`. A long toast is at most as high as the window; many
  numbers scroll inside it. Motion: in 250 ms (y +8 px), out
  167 ms; `prefers-reduced-motion`: opacity only and no countdown bar.

### `shelf.js` → `__spool.shelf`
The card of the last capture, in any tab ("shelf" is the name in the code only; no text on screen uses it).
- `start()` opens the card; `dismiss()` closes it. Needs `config.mode === 'shelf'` and a
  `config.shelfToken` (1 to 64 characters), else it does nothing. `agent.start()` calls it in that
  mode (the service worker always calls `agent.start()`).
- It asks `page/shelf-info` and shows the capture that its token is bound to. The reply is the `ShelfSummary`: count, size, age,
  host, thumbnail; no title, no session ID, no warnings. **Header**: the thumbnail, "Paste the last capture", and two lines that
  are part of the card in **every** state (also covered, paused, after a failure, after the capture is gone):
  - the source: "5 AI screenshots from github.com · 4 min ago" (`ShelfSummary.sourceHost`; "from a local file" when it is empty;
    the age is "just now", "N min ago", "N h ago", left out when the time is not known);
  - the destination: "Into chat.example.com": `location.hostname`, for a `blob:` page the host of `new URL(location.href).origin`,
    and "Into this page (no web address)" when there is none (`file:`, an opaque origin, an address that cannot be read).
    `location` cannot be replaced by markup.
  A host name of more than 48 characters is cut at its **start** ("…attacker.example"): the end of a host name says whose it
  is, so the end stays in sight; the whole name is the tooltip.
- **Body**: the chips (`ui.createTray` with `load` = `page/shelf-get { token, item }`, `fallback` =
  `page/shelf-clipboard-fallback { token, item }`, `ready` = the guard, `advance` = the switch), a status line (`role="status"`,
  polite) with a second, quiet line, **Copy full image** (`tray.copy('full')`), **Open** (`page/shelf-open { token, view: 'page'
  }`), **Desktop app** (`view: 'window'`), and for more than one screenshot the switch "Load the next one after each paste"
  (`role="switch"`; it starts at `config.settings.pasteAdvance` and changes this card only: no setting is written).
  A refusal of Open or Desktop app shows in the status line; a second press while one runs does nothing.
- **The card writes nothing into the page.** There is no synthetic paste, no search for a message box, no frame check, no
  batches and no steps view: the user pastes with their own Ctrl+V, once for each screenshot, which works in every chat and in a
  frame. After each image paste that the card sees in this tab, it loads the next screenshot (paste-to-advance, see
  `createTray`). A paste inside a cross-origin frame is not seen: the user clicks the numbers.
- **It stays** until the close button, Esc under the rule of `closeOnEscape` (the pointer over it or the focus inside it; in
  every other case the page gets Esc), a new capture or a new card in this tab, or the end of the page. Nothing closes it after a
  copy or after the last paste. A capture that expired or was replaced keeps the card open with the reason and with every chip
  and **Copy full image** off.
- **One guard for the whole card** (clickjacking). A page can open its own element over the card, also one with
  `pointer-events: none`, and draw a fake button there. `watchVisibility(card)` runs from the open to the close:
  `IntersectionObserver` v2 (`trackVisibility: true`, `delay: 100`) on the card (not on a button: a disabled button is drawn at
  45% opacity, which counts as not visible), ready only 400 ms after the card became visible, and `raise()` at most once a second
  while something covers it. A browser without v2 has the wait of 400 ms alone. **Every** action that brings bytes into the
  page or writes the clipboard asks `guard.ready()` in the same task first: a click on a chip, Copy full image, the first
  screenshot, each write after a paste, the fetch ahead. Not ready: no `page/shelf-get`, no write, and the status says
  "Something on this page covers Spool. Click again in a moment." (the line goes when the card is ready again); a write after a
  paste pauses instead. **Open** and **Desktop app** bring nothing into the page and need no guard. The card names both ends
  instead of asking twice: a second prompt would show every time and turn into a reflex.
- **The first screenshot.** When the guard becomes ready for the first time and the user has not used the card yet: if
  `IntersectionObserver` v2 has **confirmed** that the card is visible (`guard.sure()`: an entry with `isVisible === true`, for
  400 ms) and the document has the focus (`ui.pageFocused()`), the card puts screenshot 1 on the clipboard without a click
  (`tray.copy(0, 'first')`): "Screenshot 1 is on the clipboard. Press Ctrl+V." and, for more than one screenshot, "Already pasted
  1? Click 2." In every other case, and when the browser and the worker both refuse the write, chip 1 has the outline and the
  status says "Click 1 to start." It is tried once. `COPY_FIRST_WITHOUT_CLICK` in `shelf.js` turns it off.
- **One size.** The card is 360 px high (at most the window less 32 px) and 360 px wide in **every** state: loading, nothing to
  paste, a refusal, a capture of 1 or of 60 screenshots, an expired capture. The chips scroll inside it (three rows show). A
  page can find the outline of the card with `document.elementsFromPoint()`, so an outline that followed the content would tell
  it whether a capture exists and how long it is. No state gives the card a class, an inline size or a rule of its own
  (`test/unit/shelf-edge-cases.test.js`).
- `{ summary: null }` → "Nothing to paste yet. Press Alt+Shift+S to spool a page." and "Captures stay ready for 60 minutes."
  An error reply shows its reason alone: `ui.goneReason` for a capture that is gone, else the message of the worker. The
  texts show the real keys (`ui.withKeys`).
- **Copy full image** is left out for a capture that is too tall to copy as one image (`width × height × 4` over
  `limits.maxClipboardBitmapBytes`, 256 MiB). The browser would decode it in
  this tab, and a tab crashes far above the limit. Chips (a screenshot is small) still work.
- A press on the card does not move the focus (the editor keeps it). Same host rules as the toast.

### `agent.js` → `__spool.agent`
- `start()`, `isActive()`. In `config.mode === 'shelf'`, `start()` calls `__spool.shelf.start()` and
  nothing else (no overlay, no session). A capture start closes the toast and the shelf of an
  earlier capture: it calls `toast.dismiss()`, `shelf.dismiss()` and `ui.dismissCards()` (the registry
  also closes the cards of an earlier injection). `isActive()` returns false, and closes the session, when the
  extension context is invalidated (`chrome.runtime?.id` is undefined). A `sendMessage`
  failure because the context is invalidated also closes the session (restore the page).
- Status line: `slices`, `heightPx` (= `totalHeightPx`) and `tiles` (= `tileCount`) come from
  the last `IntakeResult`. `progress` = `getScrollTop(target) / maxScrollTop(target)` (0..1; 1 when
  the range is not more than 1 px; 0 before the area is picked or when the range cannot be read).
  `atEnd` is true when the target is at most 1 px from the bottom of its range, and after a
  downward step that did not move (the end of the content, also when the range says more). The
  next step that moves clears it. Both are computed from the live scroll position on every status.
- State machine: `idle → selecting → ready ⇄ stepping / auto → finishing → closed`.
  `cancel` from any other state than `finishing` → `closed`. Once `finishing` starts, Cancel can no
  longer cancel: the overlay disables the Cancel button and ignores Esc (the status carries
  `finishing: true`), and the agent ignores a `cancel` command in that state. The save completes, the
  overlay closes, and the toast reports the result. One step at a time (busy flag). While Done saves, the
  status line says "Saving and copying…" ("Saving…" when `copyOnDone` is off), and "Still saving. A long
  capture takes a few seconds." after 2 s (the watchdog tick).
  The wait for `page/finish` is bounded (`FINISH_TIMEOUT_MS`, 180 s, checked by the watchdog). When it
  ends, the clipboard write fails, the state goes back to `ready`, the status is an error "Saving is
  taking too long. Try Done again, or Cancel.", and Cancel works again. A second Done joins the finalize
  that is still running (one finalize for each session), and a Cancel closes the overlay and sends
  `page/cancel`, which the offscreen document ignores for a finished session. A `pagehide` while
  finishing closes the overlay and sends no `page/cancel`, as before.
- Resync: before a step (and before the capture of a frame that failed), when `getScrollTop` is not
  the position of the last frame that was taken or tried (a stray scroll of the user), the agent scrolls
  back to that position, waits like for a step (`nextFrames(2)`, `sleep(settleMs)`), and goes on from
  there. A difference below 0.5 px is no scroll.
- Step: `before = getScrollTop`; scroll by `±(rect.height − overlapCss)` (min 8 px);
  `nextFrames(2)`; `sleep(settleMs)`; if `|after − before| < 0.5` → end in that direction
  (auto stops). Downward: `atEnd` is set and the message stays empty (the HUD says "End of
  panel"); upward: the message "Reached the top.". Stop when covered height ≥ `maxHeightCss`.
- A frame that failed is captured again first. If the last frame was not stored (its capture
  failed with any error or exception; at the start this is the initial frame), the next step
  does not scroll. It captures that frame again at the current scroll position, with the direction
  it had. It scrolls only after that capture is stored. If the capture fails
  again, the step ends there and the page stays where it is. This holds for a manual step and for
  Auto (for example after `E_TAB_NOT_VISIBLE`), so a failed capture never leaves a gap in the
  image. A duplicate that the service worker accepted counts as stored.
- Capture: if `hideOverlays`, before every frame (the first one too) call `scanner.collect(rect)`.
  The agent makes one scanner per session at the first capture:
  `createOverlayScanner(host, target)`. Each `sticky` element gets `position: static` and each
  `fixed` element gets `visibility: hidden`, both through the style jar. At the start of the session (before the first frame) the
  scroll target and `<html>` also get `scrollbar-width: none` through the jar, so that an overlay scrollbar (macOS, Windows 11 with
  auto-hide) is not in the crop; the jar puts it back. A sticky element keeps
  its space in the flow, so nothing moves. It stops following the scroll and shows once, at its
  place in the content (a header at the top, a date divider between its messages). Hiding it
  would leave a gap. A fixed element is not content and would repeat in every frame, so it is
  hidden. Then `overlay.hideForCapture()`; send `page/capture-frame`; `overlay.showAfterCapture()`.
- `E_TAB_NOT_VISIBLE` → pause auto, warn "Go back to this tab to continue." Other errors →
  show the message; Done and Cancel stay available. After either, the next step captures the
  failed frame again (see above).
- Done while auto runs: stop after the current step, then finish. The clipboard write starts at
  once, in the gesture (see below), and `page/finish` waits behind a gate until the step is over.
  Cancel after that drops the Done: nothing is finished and the write fails. Done with no frame
  stored (`seq` 0 in the agent) does not close the session: the message "Nothing was captured yet.
  Scroll once, or Cancel." shows at the error level and the state goes back to `ready`.
- Done (section 7.1): `finishSession` runs in the task of the trusted key press or click and starts
  the write **before its first `await`**: `beginFinish` sends `page/finish` and calls
  `ui.copyImage(promise)` where the promise waits for the `page/finish` reply, sends
  `page/get-clipboard` and decodes `pngBase64` to a PNG `Blob`. With `settings.copyOnDone === false` there
  is no write, no `page/get-clipboard` and no `page/clipboard-fallback`: the toast shows with copy state
  `'skipped'` ("Saved"). A second Done while it runs does nothing. When `page/finish` fails the session stays open (the message shows, Done and Cancel stay)
  and the next Done starts a new write. When it works: restore the page, remove the overlay, then
  `toast.show({ config, summary, copy: 'pending' })` in the same task, then wait for the write. A
  write that the browser refused (or no clipboard API, or no `ui`) sends `page/clipboard-fallback`
  and the answer `{ copied }` is the final state: `toast.setCopy('copied' | 'failed', reason)`, where
  `reason` is the message of a failed `page/get-clipboard` (for example the 40 MiB limit). A capture that is too large to copy as one
  image (width of the area in device px × height so far × 4 bytes over `limits.maxClipboardBitmapBytes`, 256 MiB) gets **no write at
  all**: `copy` is false, the toast shows with copy state `'toolarge'`, and the files still save. When Done came in during a step, the
  estimate can be one frame short, so the write starts, and when the summary shows the real size the write is given up before
  `page/get-clipboard` (also no `page/clipboard-fallback`: the worker would decode it as well) and the toast gets `setCopy('toolarge')`.
  The browser decodes the whole image in the page that writes it: in Chromium 151 a 1,500 px wide image wrote up to 60,000 px high and
  crashed the tab from 70,000. A reply of
  `page/finish` without a summary still closes the session. Nothing in this path throws into the
  page.
- `pagehide`: the listener acts only on a trusted event (`event.isTrusted === true`). A fake
  `pagehide` that a page script dispatches is ignored (the page must not be able to cancel the
  capture). The agent has no other listener.
- Watchdog: while a session is open (from `start()` until close), an interval of 1000 ms checks
  `chrome.runtime?.id`. When the extension context is invalid (reload, update, removal: the
  page script gets no event then) it closes the session and restores the page, like any other
  close, without a message to the SW. Otherwise it calls `overlay.keepOnTop()` (errors are
  ignored). The timer is cleared on every close. A tick after the close does nothing.
- The agent reads `document.title` and `document.documentElement` through the prototype
  accessors, and the namespace through the own-property rule (see "Names that the page can
  shadow").
- Close (done, cancel, error, `pagehide`, invalid context): clear the watchdog timer,
  `jar.restoreAll()`, restore the original scroll position, `overlay.destroy()`, set state
  `closed`. The restore runs in `finally`.

## 6. Extension pages: result, options, shared look

Owner: `src/result/*`, `src/options/*`, `src/ui/*`. Both pages link `../ui/tokens.css`, then
`../ui/base.css`, then their own stylesheet (no `@import`: the CSP allows own files only).

### 6.1 Shared look (`src/ui/`)
- `tokens.css`: the colors of the Spool look as custom properties for light and,
  with `prefers-color-scheme: dark`, dark (background, surface, text, muted, line, outline, amber
  accent, accent text, and the tints made from them), the type stack (system fonts only: `system-ui, -apple-system`
  first, so macOS and Linux use their own UI font, then the Segoe UI family, Roboto and Cantarell) and the type ramp (caption 12/16, body 14/20, subtitle 20/28, title 28/36),
  radii 4, 8, 10 and 12, and the motion tokens (83, 167 and 250 ms, enter `cubic-bezier(0, 0, 0, 1)`,
  exit `cubic-bezier(1, 0, 1, 1)`). `prefers-reduced-motion: reduce` sets every duration to 0.
- `base.css`: reset, type classes, the app bar (`sp-appbar`), buttons (`sp-btn`, `sp-btn-primary`,
  `sp-btn-lg`, `sp-btn-icon`, `sp-btn-link`; `data-flash` shows "Copied"), the segmented control
  (`sp-seg`), keycaps (`sp-kbd`), cards, the notice box, the progress bar, and the focus ring (a
  2 px amber ring with a 1 px dark halo outside it). `forced-colors: active` uses system colors.
- Icons are SVG files in `src/ui/icons/`, drawn as CSS masks (`sp-icon-copy` and so on), so they
  take the text color. The glyph is `src/ui/glyph.svg`. Page code makes icons with a class name,
  never with markup (the policy forbids `http://` in `src/`, and an SVG namespace is such a URL).
- `folder-store.js`: the chosen save folder (section 7.5).
- The toolbar icons (`icons/icon-16|32|48|128.png`) are made by `npm run icons`
  (`scripts/make-icons.mjs`): the spool glyph, drawn in three versions (16, 32, and
  128 also used for 48), so the edges stay sharp.

### 6.2 Result page
- It opens only when the user asks (the toast "Open" button, `page/open-result`). Done does not
  open it. It reads `sessionId` from `location.hash`. A value that is not a session ID, a missing
  receiver, or `E_SESSION_NOT_FOUND` shows "This capture is no longer in memory. Start a new
  capture."
- Data. The offscreen document built the images when Done was pressed, so the page assembles
  nothing and holds no decoded bitmaps of its own. `offscreen/last-info { sessionId }` gives the
  `FinishSummary`. The tile plan is `planTiles(widthPx, heightPx, tileTier)` and must have
  `tileCount` tiles, else "Something is wrong with this capture. Start a new capture." Each tile is one
  `offscreen/last-get { sessionId, item: index }` message (`pngBase64` → `Blob`), in order, and each
  tile shows when it is loaded. The full image is one `offscreen/last-get` with `item: 'full'`. It
  loads on the first Copy image or Save, not at the start (`fullBytes` of the summary gives its
  size). Opening the page does not drop the capture (section 7.6).
- The full image is blocked when `fullBytes` is 0 ("The full image could not be built. You can
  still use the AI screenshots.") or over `MAX_TRANSFER_BYTES` ("The full image is too large to copy or save
  here. Use the AI screenshots."). Copy image and Save are then disabled, and the AI screenshots stay usable. A
  failure of one `last-get` shows its message in the status bar.
- Layout: app bar (glyph, "Spool", Settings button); the page
  title; the line "Nov 6, 2026, 10:42 AM · 1,500 × 11,980 px"; the segmented control
  **For AI** (N screenshots) | **For people** (1 image), For AI first.
  - For AI: **Save all** with the note "AI reads each screenshot at full size." and what Save all
    saves; for more than one tile also "In your chat, press Alt+Shift+V to insert all N screenshots."
    (the keys are the shortcut that the browser has for the `insert-capture` command, read with
    `chrome.commands.getAll()` and written for the system: glyph keycaps on a Mac; the key of the manifest for the system when it does
    not say). **Copy image** does nothing for a capture that is too tall to copy as one image and says "Too tall to copy as one image.
    Save it, or copy the AI screenshots." Then the grid: each card has
    the preview, "Screenshot 2 of 5 · 1,500 × 2,576 px", **Copy** and **Save**. There is no "drag all":
    Chromium cannot drag more than one file to another tab ([browser-behavior.md](browser-behavior.md)).
  - For people: **Copy image**, **Save**, the size and bytes of the full image, and one tall column
    in a scroll area. The column stacks the tiles and cuts off the rows that the tile above
    already shows (`stackLayout`), so it needs no second decode of the full image.
  - Warnings: `summary.warnings`, in a notice box. A progress line shows "Loading tile 2 of 5".
  - Status bar (sticky at the bottom, a polite live region): first what Done saved
    (`saveInfoLine(summary.save)`), then the result of each copy or save. **Show in folder** after a
    save of this page. **Allow folder access** when `save.needsPermission` is true: it opens
    `options.html#save`.
- Save: `savePlan` gives the file paths of section 7.3 (`captureFiles()` in `src/lib/names.js`),
  all below `Downloads/<Settings.folderName>/`. Save all follows `saveTiles` and `saveFull`; the
  Save button of a tile and the Save button of For people save that one file. The page saves one
  file after the other with `chrome.downloads.download({ conflictAction: 'uniquify', saveAs: false
  })` and waits until each download is complete. This page writes to Downloads only; Done writes
  to the chosen folder (section 7.3).
- Save, fallback name: Chrome can refuse a path that its file name rules do not accept (the call
  rejects, for example "Invalid filename"). `names.js` removes the known cases, but a title can
  still contain something new. When the call rejects, `startDownload()` (`save-plan.js`) tries the
  same file once more with `captureBaseName(date, '')` (no page title). The page then saves all
  later files of this capture with that name, and the status line says that the title is not in
  the names. The error shows only when the second call is refused as well. An interrupted or
  canceled download is not retried. There is no retry when the fallback is the path that failed.
- Copy: `navigator.clipboard.write` with an `image/png` `ClipboardItem`. The call starts directly
  in the click handler (no `await` before it), so the user click is the permission. For the full
  image the item holds a promise of the `Blob`. The extension needs no `clipboardWrite` permission
  for this page. Each button shows "Copied" with a check for 1.5 s.
- Test hook (extension page only): `document.body.dataset.state` = `loading | ready | error`.
  `ready` is set when the summary and all tiles are loaded (the full image loads on demand).
  `error` is set for a fatal failure. `result.js` exports
  `debugApi = { summary, manifest, tilePlan, getTileBase64(i), getFullBase64() }`. `summary` is the
  `FinishSummary`. `manifest` has its fields in the shape of a `SessionManifest`, but `slices` is
  empty and `scale` is 0: the slices are gone and the scale is not known here. `getTileBase64(i)`
  and `getFullBase64()` are **async**: they return a promise of the PNG as a base64 string (no
  `data:` prefix). `getTileBase64` waits until all tiles are loaded; `getFullBase64` loads the full
  image. Both reject when the data is not there.
  The production page does **not** publish `debugApi`: there is no `globalThis.spoolDebug`, so no
  other script can ask the page for image data. The test build (`e2e/build-extension.mjs`) adds
  `<script type="module" src="debug-hook.js">` to its own copy of `result.html` (after the
  `result.js` line) and writes `debug-hook.js`. That file imports `{ debugApi }` from
  `./result.js` (the same module instance as the page) and sets `globalThis.spoolDebug =
  debugApi`. The e2e helpers read `spoolDebug` only. `npm run policy` forbids the names
  `spoolDebug` and `__spoolTest` in `src/`.
- Messages: the result page only sends (`runtime.sendMessage`). It has no `runtime.onMessage`
  listener, because the service worker broadcasts full frames with `runtime.sendMessage` and a
  listener in this page would receive them, also the area outside the selection. Only the
  service worker and the offscreen document may listen. `npm run policy` enforces this for
  `src/result/` and `src/options/`.
- Trusted Types: the CSP of the extension pages has
  `require-trusted-types-for 'script'; trusted-types 'none'`. These pages use no DOM sink that
  takes markup or code (`textContent`, `createElement`, `append`, `img.src` with a blob URL), and
  they create no policy. A change that needs `innerHTML` or the like does not work. That is
  intended.
- Test build: the e2e copy has another name ("Spool TEST BUILD — do not install"), another
  icon tint, the badge "TEST", and a folder below `os.tmpdir()` that is deleted when the run
  ends. It is never made in the repository folder (see `e2e/build-extension.mjs`).

### 6.3 Options page
- Layout: app bar; "Settings"; groups **Capture**, **Output**,
  **Save location** (the form), then **Shortcut**: one row for each command, "Start Spool"
  (`start-capture`) and "Insert last capture" (`insert-capture`). The key belongs to the browser:
  each row shows the keycaps that `chrome.commands.getAll()` gives, or "Not set" when the command
  has no key, and a **Change** button (`aria-label` "Change shortcut", described by the row label)
  that opens the shortcuts page of the browser. Each setting is a row: label, one help line, the
  control on the right.
  - Capture: overlap between steps, wait after each scroll, maximum length (each a list of
    presets, `NumberField.presets`: a saved value that is not a preset stays in the list as its own
    entry, so the form never changes it by accident), hide sticky and fixed bars (a switch).
  - Output: AI tile size (two cards, one for each tier, with the long edge of the tier), save AI
    tiles, save full image, "Copy the full image when you press Done" (`copyOnDone`, on by default)
    (switches).
  - Save location: the chosen folder (below), and the name of the folder in Downloads.
- A bar at the bottom (sticky) holds the status line, **Discard** (back to the saved values, active
  when the form changed) and **Save**. Values still go through `normalizeSettings`, and the status
  line tells what the browser changed: "Spool changed N value(s) to fit the limits. <name>: <typed>
  became <saved>." for a value that the browser moved, and a plain sentence for an empty value ("The
  folder name was empty, so Spool used "Spool"."). **Reset to defaults** is a text button in the
  footer.
- Save folder (section 7.5): the chosen folder is not a setting in `chrome.storage`. Its handle and the
  names of the folders below it are in IndexedDB (`folder-store.js`). The row has a title, one help line,
  and the buttons that fit its state (`describeSaveFolder` in `form-model.js`; the actions are in
  `save-actions.js`):
  - No folder: title "Downloads › Spool", "Default until you pick.", **Save to Pictures › Screenshots**
    (main button) and **Choose another folder**.
  - Connected (permission `granted` and the folder exists): the place ("Pictures › Screenshots"),
    "Connected.", **Change folder** and **Use Downloads instead**, and the line "Your browser may forget this
    folder when you close this tab or restart. When you reconnect, choose “Allow on every visit” to stop that."
  - Needs permission (`prompt`): the place, "Needs one click. Saving to Downloads › Spool until then.",
    **Reconnect** (main button), **Change folder**, **Use Downloads instead**, and the same line.
  - Folder not found (`denied`, or `granted` while the folder is gone: `folderExists`): "Folder not found",
    "Saving to Downloads › Spool until you pick again.", **Pick again** (main button) and **Use Downloads
    instead**.
  **Save to Pictures › Screenshots** calls `showDirectoryPicker({ id: 'spool-pictures', mode: 'readwrite',
  startIn: 'pictures' })` directly in the click, makes `Screenshots` in the picked folder, and stores the
  picked handle with the sub path `['Screenshots']` (a pick that is already named Screenshots gets `[]`).
  **Choose another folder**, **Change folder** and **Pick again** (after a folder that was picked as it is)
  call `showDirectoryPicker({ id: 'spool-shots', mode: 'readwrite', startIn: 'pictures' })` and store the
  handle with `[]`. **Reconnect** calls `requestFolderPermission` directly in the click, and then makes the
  sub folder again (which shows that the picked folder still exists). **Use Downloads instead** clears the
  folder and ends the question of the toast (`saveFolderAsks` is set to its limit). A browser that has no
  `showDirectoryPicker` shows none of the picker buttons. The page reads the folder again when it gets the
  focus.
- Addresses (the hash of `options.html`):
  - `#welcome`: the welcome page replaces the settings. The service worker opens it once, when the
    extension is installed (7.10).
  - `#setup`: the same page with the heading "Where should screenshots go?". The toast opens it (**Set up**
    and **Change**).
  - `#reconnect`: the settings, with the reconnect card above them. The toast opens it (**Reconnect**).
  - `#save`: scrolls to the Save location group and shows it with a ring for 1.6 s.
- Welcome page (`setup-ui.js`, the words in `setup-model.js`). Two columns (one when the window is narrow). Main column:
  the heading and the lead for the phase, the three choices (**Save to Pictures › Screenshots**, **Choose
  another folder**, **Keep using Downloads**; each button is 44 px high), "What happens next" (the folder
  window, with the button of the system: "Select Folder" on Windows, "Open" on Mac and Linux, then "Edit
  files"; Spool only writes inside Screenshots), and the notice "What Spool keeps" (each capture is
  saved as files and copied to the clipboard; the files stay until deleted, clipboard history may keep the
  image; the link **Change this in Settings** opens the settings). Side column: "Every capture gives you"
  (the layout of 7.3 with real names) and "Your three moves" (the keys of `chrome.commands.getAll()`, the
  paste key of the system, and "Use Ctrl+V, not Ctrl+Shift+V: that one pastes text only, so images vanish.").
  Phases: `pick`; `waiting` (the buttons are disabled; "Choose Pictures in the window."); `connected`
  ("You're set." with the callout "One more click, once": the browser may forget the folder when the tab
  closes or on a restart, and if a capture lands in Downloads, **Reconnect** and "Allow on every visit"
  fix it); `downloads` ("Downloads it is."); `no-picker`
  ("This browser can't pick folders."). A try that gives nothing shows a line above the buttons: the picker
  was closed ("No folder was chosen. Nothing changed."), the browser blocks the folder (`SecurityError`:
  "Your browser blocks that folder."), or another error. The text lives in a polite live region, and the focus
  moves to the first enabled button (or the heading) after each change. **Keep using Downloads** clears the
  folder and sets `saveFolderAsks` to its limit.
- Reconnect card (`describeReconnect`): "Your browser forgot this folder." ("It can do this after the last
  Spool tab closes, or after a restart. One click brings it back.") with **Reconnect <place>** and the
  tip "Choose Allow on every visit when asked."; after the third use it says "Your browser keeps forgetting."
  and adds **Use Downloads** (the count is `saveReconnects` in `chrome.storage.local`; a new folder resets
  it); "Reconnected." when access is back; "Not reconnected yet." when the user closes the prompt; "That
  folder is gone." with **Save to Pictures › Screenshots** when the folder does not exist.
- The permission prompt and the picker need the click: `requestFolderPermission` and the picker call start
  in the first statement of the click handler, before any `await`.

## 7. Post-capture flow (Done, clipboard, save, toast, shelf)

The browser facts behind these decisions are in [browser-behavior.md](browser-behavior.md).
No result tab opens by default. Owners: pipeline (`src/shared`, `src/sw`, `src/offscreen`,
`src/render`), page (`src/page`), extension pages (`src/result`, `src/options`, `src/ui`).
The names of the messages, their fields and their replies are in 7.4. They are frozen: a change
needs this section and every user of the message.

### 7.1 Flow
1. **Done** (trusted Enter or click). In the same task, with no `await` before it, the agent calls
   `navigator.clipboard.write([new ClipboardItem({ 'image/png': promise })])` when the API exists
   and the setting `copyOnDone` is on (the default). `promise` = `page/finish`, then
   `page/get-clipboard`, then base64 → `Blob`. With `copyOnDone` off the agent only sends `page/finish`.
2. SW `page/finish` → `offscreen/finalize` (7.9): mark finished, assemble the tiles and the full
   PNG (`src/render`), save the files (7.3), keep the outputs as the **last capture** (7.6), reply
   with a `FinishSummary`. The SW opens no tab. A failure gives an error reply and the agent keeps
   the session open (Done and Cancel stay), as in section 2.
3. The agent restores the page and shows the **toast** (`src/page/toast.js`). If the clipboard
   write rejected or the API is missing, the agent sends `page/clipboard-fallback`; the SW writes
   with `navigator.clipboard` in the worker (`clipboardWrite`, feature-detected) and replies
   `{ copied }`. The toast shows the final state (`'skipped'`, "Saved", when `copyOnDone` is off).
4. Toast (`toast.js`, section 5). A capture of one AI screenshot: thumbnail, "Copied" (or what failed), the size, **Save**,
   **Open** (`page/open-result`) and the paste hint; it hides after 6 s (hover, focus, a running request and a hidden tab hold
   it; Esc closes it). A capture of more AI screenshots: the **tray**, which never hides by itself. "Screenshot 1 of N is on
   your clipboard", one numbered button for each AI screenshot (a click calls `clipboard.write` with a promise of
   `page/get-tile`; the buttons keep their state; one clipboard queue), the hint "Paste it, then click 2 for the next one. In
   another tab: press Alt+Shift+V, then paste once per screenshot." (a Mac: ⌃⇧V), **Save** (`page/save`), **Open**,
   **Desktop app** (`page/open-window`) and the link **Copy full image** (`page/get-clipboard`). When the user pastes in the
   captured tab, the toast loads the next screenshot after each image paste (step 5). Nothing is saved unless the setting
   `autoSave` is on; a save that finish made and that did not work shows as a warning with **Save** as the main button.
   **Show in folder** for a save in Downloads. The long toast closes with its close button, with Esc while the pointer is over
   it or the focus is inside it, or when a new capture starts.
5. **The card of the last capture** (`shelf.js`): command `insert-capture` (Alt+Shift+V) in any tab. The SW injects the page
   scripts with `config.mode = 'shelf'` and a `config.shelfToken` bound to that tab and to the capture
   that is the last one now (7.8). In mode
   `shelf` the agent's `start()` opens the card, not the selection overlay. The card asks
   `page/shelf-info` and shows the last capture as a tray: where the pixels come from and into which page they go, one numbered
   button for each AI screenshot (`page/shelf-get { token, item }`), **Copy full image**, **Open** and **Desktop app**
   (`page/shelf-open`). It writes nothing into the page: the user pastes with their own Ctrl+V, once for each screenshot.
   - The first screenshot goes on the clipboard without a click when the browser has confirmed that the card is visible and the
     document has the focus; else the card says "Click 1 to start."
   - **Paste-to-advance** (the setting `pasteAdvance`, and the switch on the card): after each trusted image paste in this tab
     (the card reads the types of the paste event and nothing else), the next screenshot goes on the clipboard 250 ms later.
     A paste of something else, a copy or a cut pauses it; after screenshot 20 it waits for the user to send the message.
   - Every action that brings bytes into the page or writes the clipboard is acted on only while the card is visible and not
     covered (5, one guard for the whole card).
   - A newer capture than the one of the token, or a capture older than 60 minutes: the worker refuses, the card says why and
     turns its buttons off. `{ summary: null }` → "Nothing to paste yet. Press Alt+Shift+S to spool a page."
   - The card stays until the user closes it. Esc closes it only while the pointer is over it or the focus is inside it.

### 7.2 Clipboard rule
- **What goes on the clipboard.** Finish puts **AI screenshot 1** there (tile 0; for a capture that fits one image that is the
  image), unless the setting `copyOnDone` is off. After that the user decides: a numbered button puts that AI screenshot there,
  **Copy full image** the full image (`page/get-clipboard`, `page/shelf-get` with `item: 'full'`), and paste-to-advance the
  next AI screenshot after each image paste. The full image is never written without that click.
- **Who writes.** The page script that has the user's gesture: `navigator.clipboard.write([new ClipboardItem({ 'image/png':
  promise })])`, with a promise of the bytes (`ui.writeImage`). When the page has no clipboard API (an `http:` page) or the
  browser refuses (`Permissions-Policy: clipboard-write=()`, no focus), the card asks the worker to write the same item:
  `page/clipboard-fallback { sessionId, item }` in the toast, `page/shelf-clipboard-fallback { token, item }` in the card of
  another tab; `item` is a tile index or `'full'`. `{ copied: false }`, or an error reply, ends in "This page blocks copying. Open
  the capture page and copy there." A card works when the answer is always `false`.
- **One queue for each card** (`ui.createTray`, section 5). A newer request takes the place of an older one, so the clipboard
  always holds what the card shows as "on the clipboard", and that is one item at most.
- **Without a click.** Two writes have no click of their own: the first screenshot of a card that the command opened (only
  with a card that the browser confirmed as visible, and a focused document), and the next screenshot 250 ms after the user's
  own Ctrl+V. Observed in headless Chromium 158.0.8127.18 (Playwright 1.65, Windows 11, on a local test page, not on a real
  chat site): the write after Ctrl+V is accepted (the key press is the gesture; also in a build without `clipboardWrite`), and
  the page still receives screenshot `k` for the paste that is in progress, also when it reads the pasted `File` 1.5 s later
  (`e2e/shelf-composer.spec.js`). The first screenshot is accepted in a tab that never had a gesture **because of the
  permission `clipboardWrite`**: without it the browser refuses that write, and it refuses the same write from a page's own
  script. The design does not depend on either: a refused write goes to the worker, and then to "Click 1 to start." or "Click
  4 to copy the next one."
- **Spool never reads the clipboard.** Of a paste event the tray reads `clipboardData.types` only, to tell an image paste from
  a text paste. It never calls `preventDefault` on the user's paste and never makes a paste event.
- **Limits.** An image over `MAX_TRANSFER_BYTES` (40 MiB) cannot travel in a runtime message (Chrome stops a
  message at 64 MiB, and base64 adds a third): `page/get-clipboard` fails with
  `E_SESSION_TOO_LARGE` ("This image is too large to copy. Use the AI screenshots."), the fallback
  replies `{ copied: false }`, and the card shows the message of the reply. The same limit applies to every `pngBase64`. A
  separate limit guards the page: `navigator.clipboard.write` decodes `width × height ×
  4` bytes in the renderer of the page that calls it, so for a full image over `MAX_CLIPBOARD_BITMAP_BYTES` (256 MiB, about
  44,800 px high at 1,500 px wide) the toast and the card have **no Copy full image**, and the capture page does not copy it. An
  AI screenshot is always far below both limits.

### 7.3 Saving
- A folder is chosen (handle and `subPath` in IndexedDB, 7.5) and `folderPermission(handle)` is `granted`
  → write in `<handle>/<subPath...>`. `ensureSubPath` makes each folder of the sub path that is missing, so
  a deleted `Screenshots` is made again at the next save. `SaveInfo.label` is `<handle.name>/<subPath...>`,
  for example `Pictures/Screenshots` (the toast and Options show "Pictures › Screenshots"). A handle that
  was stored without a sub path (version 1.0.0) has `[]`: the files go into the picked folder itself.
  Never call `requestPermission` outside an extension-page click.
- Else `chrome.downloads` with the same layout under `Downloads/<Settings.folderName>/` (default
  `Downloads/Spool/`). The files go through `sw/download` (7.9).
- Layout (`captureFiles()` in `src/lib/names.js`), with `base = captureBaseName(date, title)` =
  `Spool <YYYY-MM-DD HH.mm.ss> <title>` (local time, the title is sanitized and cut at 48
  characters, left out when empty). The time is the **start** of the capture
  (`FinishSummary.createdAt`) for Done and for **Save all** on the result page: both write the
  same names, so a second save does not make a second set under other names:
  - Full image (`saveFull`): flat as `<base>.png`.
  - Tiles (`saveTiles`) of a capture that is not `fitsOneImage`: `Spool for AI/<base>/screenshot-NN-of-MM.png`.
  - One tile that is the image 1:1 (`fitsOneImage`): one flat file `<base>.png`, the full image
    when `saveFull`, else the tile when only `saveTiles` is on. Never both. Both off: no file
    (`save.location` `none`). One tile that is **scaled** (an image wider than the long edge of the
    tier) is not the image: it is a tile in the folder, next to the flat full image.
- A name that exists is not replaced: the folder writer adds ` (2)`, ` (3)` … to `<base>`;
  `chrome.downloads` uses `conflictAction: 'uniquify'`.
- If Chrome refuses the first download (`chrome.downloads.download` rejects, for example "Invalid
  filename"), the pipeline tries the whole set once more with `base` without the title.
- If the folder is chosen but not granted, the files go to Downloads and `save.needsPermission` is
  `true`. The same when the picked folder is gone (`NotFoundError` while the sub path is made or a file is
  written). `save.folderLabel` then holds the label of the folder, for the toast ("Reconnect Pictures ›
  Screenshots?"). If a write in the granted folder fails for another reason, the files go to Downloads
  too, and `warnings` gets "Could not write to the chosen folder. Saved to Downloads instead." When
  some files were written before the failure (a write stops at the first failure and keeps what it
  wrote), the warning says so: "Writing to Pictures › Screenshots stopped after 2 of 4 files. They stay
  there. All files went to Downloads instead." It leaves out the last sentence when Downloads failed too.
- If only some of the downloads complete, `save.location` is `downloads`, `save.files` is the number that
  completed, `save.failed` the number that did not, and `save.error` is "Some files could not be saved.".
- Blob URL vs. data URL (checked in Chromium 158, headless, with the production manifest and CSP):
  `chrome.downloads.download` works with a `blob:chrome-extension://<id>/<uuid>` URL that the
  offscreen document made and the service worker uses (50 KB, 5 MB and 60 MB files: complete in
  under a second, `fileSize` equals the Blob size). A revoked URL fails (`NETWORK_FAILED`), so the
  offscreen document revokes after the SW replied. The worker has no `URL.createObjectURL`, so the
  offscreen document must make the URL. A data URL also works (up to the 20 MB tried), but it needs
  the bytes in a message (64 MiB limit, 4/3 base64 growth) and a copy in the worker. Chrome made
  `Spool/Spool for AI/<base>/screenshot-01-of-02.png` with the folders, `uniquify` gave ` (1)`, and a name
  with `:` or `~` was refused with "Invalid filename" (the fallback without the title covers it).
  Decision: blob URLs. No file bytes travel in a message.

### 7.4 Types and messages
`FinishSummary` and `SaveInfo` are in `src/shared/types.js`. In short:
`FinishSummary = { sessionId, title, sourceHost, createdAt, widthPx, heightPx, tileCount, tileTier,
fitsOneImage (`fitsOneImage(planTiles(...), widthPx)`: one tile that is the image 1:1), fullBytes, thumbnailPngBase64, thumbnailWidthPx, thumbnailHeightPx, save, warnings }`
(`sourceHost`: the host name of the captured page, `''` for a local file; `parseSummary` shows `''` for a value that fails `isSourceHost`
instead of failing the capture; the worker may also set `teach: true`, 7.10);
`SaveInfo = { location: 'folder' | 'downloads' | 'none', label, files, needsPermission, error?, failed?,
folderLabel? }`: `failed` is the number of files that did not save (with `error`, when some did);
`folderLabel` is the label of the chosen folder that could not be used (with `needsPermission`).
`SaveInfo` may also have `askFolder` (the worker sets it in the reply of `page/finish` for a capture that
asks "Save to Pictures › Screenshots?", 7.10). `ShelfSummary = { tileCount, widthPx, heightPx, createdAt, sourceHost,
saveLabel, thumbnailPngBase64, thumbnailWidthPx, thumbnailHeightPx }`: the part of a summary that the shelf gets
(`toShelfSummary` in `src/sw/summary.js`). The shelf runs in any tab, so it gets no title, no session ID, no
warnings and none of the other details of the save. It gets the host name of the captured page (so the user sees where the
pixels come from before they put them into another page) and `saveLabel` (the label of a save that wrote files, `''` otherwise: for
the hint about a desktop app). The host is stored in the session in the offscreen document and goes only into the summary; it is
not written to storage, to a file name, to a log or to an error message, and no page gets it except the shelf in its closed shadow
root. `PageConfig` (`src/shared/types.js`) has `keys` (`{ start, insert, paste }`, each `{ parts, text }`, written by the worker
for the system with `src/lib/keys.js`) and `limits` (`{ maxImagesPerMessage, maxClipboardBitmapBytes }`) next to `shortcuts`; a
config without them gets the built-in values.
The thumbnail is the top of the image, at most 320 × 480 px (`THUMBNAIL_MAX_*`). `label` is the name
of the chosen folder, `Downloads/<folderName>`, or `Not saved`.
Tile `i` of the capture is `planTiles(widthPx, heightPx, tileTier)[i]` (`src/lib/tiles.js`): the
summary has no tile list. `item` is a tile index (whole number ≥ 0) or the string `'full'`.

Page → SW (content script, top frame only). The keys of `MSG` (also in `config.msg`) are
`PAGE_FINISH`, `PAGE_GET_CLIPBOARD`, `PAGE_CLIPBOARD_FALLBACK`, `PAGE_GET_TILE`, `PAGE_OPEN_RESULT`,
`PAGE_OPEN_OPTIONS`, `PAGE_SHOW_IN_FOLDER`, `PAGE_SHELF_INFO`, `PAGE_SHELF_GET`.

| Type | Fields | Reply data | Who may ask |
|---|---|---|---|
| `page/finish` | `sessionId` | `{ summary: FinishSummary }` | the tab of the session |
| `page/get-clipboard` | `sessionId` | `{ pngBase64 }` (the full image) | the tab of the session |
| `page/clipboard-fallback` | `sessionId, item` | `{ copied: boolean }` | the tab of the session |
| `page/get-tile` | `sessionId, index` | `{ pngBase64 }` | the tab of the session |
| `page/open-result` | `sessionId` | `{}` (opens `result.html#<sessionId>` next to the tab) | the tab of the session |
| `page/open-options` | `section` (`'save' \| 'setup' \| 'reconnect'`, `OPTIONS_SECTIONS`) | `{}` (opens `options.html#<section>` next to the tab) | any tab |
| `page/show-in-folder` | `sessionId` | `{}` (reveals the first file of the last save in the file manager; a save in Downloads only) | the tab of the session |
| `page/shelf-info` | `token` | `{ summary: ShelfSummary \| null }` | the tab of the token |
| `page/shelf-get` | `token, item` | `{ pngBase64 }` | the tab of the token |

The page `options.html#welcome` is not a section: only the worker opens it, on install (7.10).

Error codes of these messages: `E_SESSION_NOT_FOUND` (no last capture of this session and tab; no
offscreen document; an unknown or expired token; a shelf token whose capture was replaced: "A newer
capture exists. Press Alt+Shift+V again."; a shelf token whose capture ended: "This capture has ended.
Press Alt+Shift+V again."), `E_FORBIDDEN_SENDER` (a token of another tab),
`E_BAD_MESSAGE` (a tile index that does not exist: "Unknown part."), `E_SESSION_TOO_LARGE` (the
image is over `MAX_TRANSFER_BYTES`), `E_INTERNAL` (the images could not be built: "Could not build
the images. Try again.").

Result page → offscreen. The result page reads the last capture by its session ID (the URL
hash). Opening the page does not drop the capture.

| Type | Fields | Reply data |
|---|---|---|
| `offscreen/last-info` | `sessionId` | `{ summary: FinishSummary }`, or `E_SESSION_NOT_FOUND` |
| `offscreen/last-get` | `sessionId, item` | `{ pngBase64 }` |

Other messages (the pages never send them): worker → offscreen: `offscreen/session-open`
`{ sessionId, tabId, title, host, tileTier, tileDetail }` → `{}`; `offscreen/finalize`
`{ sessionId, tabId, autoSave, saveTiles, saveFull, folderName }` → `{ summary }`; `offscreen/output-info`
`{ sessionId, tabId }` → `{ summary }`; `offscreen/get-output` `{ sessionId, tabId, item }` →
`{ pngBase64 }`; `offscreen/shelf-grant` `{ token, tabId }` → `{ hasCapture }`;
`offscreen/shelf-info` `{ token, tabId }` → `{ summary | null }`; `offscreen/shelf-get`
`{ token, tabId, item }` → `{ pngBase64 }`. Offscreen → worker: `sw/download`
`{ files: [{ path, url }] }` → `{ saved, rejected, interrupted }`. `offscreen/ping` now replies
`{ sessions, lastCapture }`; the worker closes the document only when `sessions` is 0 and
`lastCapture` is `false`. A finished session lives only for the time of `offscreen/finalize`
(7.9). The messages `offscreen/get-manifest`, `offscreen/get-slice`, `offscreen/session-finish`,
`offscreen/session-release` and `sw/release` do not exist any more: nothing sent them.

### 7.5 Folder store (`src/ui/folder-store.js`)
ES module used by the options page and the offscreen document. The save target is a handle plus a
`subPath`: the user picks Pictures, and Spool writes into `Pictures/Screenshots`. **The stored handle can be
a parent of the folder that Spool writes in.** The browser grants write access to the picked folder and
everything below it, so the grant covers all of Pictures, and Spool itself writes only below the sub path.
- `getSaveTarget()` → `Promise<{ handle, subPath: string[] } | null>`. `subPath` has at most two names, each
  unchanged by `sanitizePathSegment` (`cleanSubPath`); anything else reads as `[]`. A handle stored without
  a sub path (version 1.0.0) reads as `[]`, so a 1.0.0 user keeps the folder, and nothing is migrated.
  Never throws.
- `getSaveFolder()` → the handle only (`Promise<FileSystemDirectoryHandle | null>`). Never throws.
- `setSaveFolder(handle, subPath = [])` stores both in one transaction (an invalid `subPath` is a
  `TypeError`). `clearSaveFolder()` deletes both. Keys in the store `handles` of the database
  `spool-folder` (version 1): `saveFolder` (the handle, as in 1.0.0) and `saveSubPath` (a list of names).
- `ensureSubPath(root, subPath)` makes each folder that is missing (`getDirectoryHandle(name, { create:
  true })`) and gives the last one. It throws what the browser throws: `NotAllowedError` without write
  access, `NotFoundError` when `root` is gone.
- `folderPermission(handle)` → `'granted' | 'prompt' | 'denied'` (never throws; a handle that cannot be
  queried is `'denied'`). `folderExists(handle)` reads the first entry of the folder: false only for
  `NotFoundError` (the browser keeps a permission by path, so a deleted folder can still read as
  `granted`). `requestFolderPermission(handle)`: extension-page click only.
- Pickers (extension page, in a click, before any `await`): `PICKER_OPTIONS` = `{ id: 'spool-shots', mode:
  'readwrite', startIn: 'pictures' }` for "Choose another folder"; `SETUP_PICKER_OPTIONS` = `{ id:
  'spool-pictures', mode: 'readwrite', startIn: 'pictures' }` for "Save to Pictures › Screenshots" (its own
  id: the remembered folder of an id replaces `startIn`). `chooseScreenshotsFolder(picker)` picks, makes
  `Screenshots` (not for a pick named Screenshots) to show that the browser lets Spool write, and gives
  `{ handle, subPath }`; `null` when the user closes the picker; `SecurityError` for a blocked folder.
IndexedDB holds the directory handle and the folder names only, never image data. The offscreen document
calls `getSaveTarget` and `folderPermission` only (and `ensureSubPath`, which asks for nothing); the first
two never throw into the pipeline: it treats a failure as "no folder". `npm run policy` allows `indexedDB`
in this file only, and `showDirectoryPicker` and `requestPermission` in `src/ui/`, `src/options/` and
`src/result/`.

### 7.6 Lifetime
The offscreen document keeps one **last capture** (outputs, not slices: the tiles, the full image,
the thumbnail, the summary) until the next capture finishes (`offscreen/finalize` drops it first),
`LAST_CAPTURE_TTL_MS` (60 min) passes, or a new frame needs its memory: the bytes of the last
capture count in `TOTAL_MAX_BYTES`, and the store drops the capture before it refuses a frame for
the total limit. The slices of a session are freed as soon as the outputs are built. The result page
reads these outputs; opening it no longer drops them. While the last capture exists, the worker
does not close the offscreen document. The outputs are `Blob`s that the browser owns, like the
slices (see "Memory" in section 4).

### 7.7 Permissions
Add `clipboardWrite` (worker fallback) and the command `insert-capture` (Alt+Shift+V; `MacCtrl+Shift+V` on a Mac). Nothing
else. The keys of a Mac are Control+Shift+S and Control+Shift+V (`suggested_key.mac`): Option+Shift+letter types a character in a text
field on a Mac, and Chrome handles a chord with Command or Control before the page, so a Mac key with Control is the safe choice;
Command+Shift+S is "Save As" and Command+Shift+V pastes text only (the bug that this key set is not allowed to repeat). Spool binds no Ctrl+V
and no Ctrl+Shift+V (plain paste drops an image). A key written in the manifest cannot follow a remap, so the title of the toolbar
button names no key. `test/unit/keys.test.js` checks the manifest keys. The File System Access API needs no manifest permission.

### 7.8 Shelf tokens
- The SW makes a token with `crypto.randomUUID()` for each `insert-capture`, after it has seen that
  no agent is active in the tab, and registers it with `offscreen/shelf-grant` (only when an
  offscreen document exists: without one there is no last capture, and the SW does not create it).
- A token belongs to one tab, and to one capture: `offscreen/shelf-grant` stores the session ID of the
  last capture at that moment (null when there is none). `offscreen/shelf-info` and
  `offscreen/shelf-get` serve only that capture. When the last capture is another one now (a newer
  capture), the reply is `E_SESSION_NOT_FOUND` with "A newer capture exists. Press Alt+Shift+V again."
  When there is no capture any more, "This capture has ended. Press Alt+Shift+V again." A token that
  was granted with no capture gets `{ summary: null }` and "Nothing to insert yet. ..." while there is
  still none, and "A newer capture exists. ..." after one appears. A new token for the same tab ends
  the old one. It ends after
  `SHELF_TOKEN_TTL_MS` (60 min, the lifetime of the capture), when the tab closes (`tabs.onRemoved` sends `offscreen/drop-tab`),
  and when the offscreen document closes. At most `MAX_SHELF_TOKENS` (8) tokens live at once, and
  the oldest goes first. A page load in the tab does not end a token: the worker has no
  `tabs.onUpdated` listener (section 2, step 12). The shelf card and the page script that holds the token are gone
  with the page, and the token cannot be used from another tab or for another capture, so a token
  that is left over stays unused until one of the endings above.
- The SW reads the tab from `sender.tab`, never from a field. The offscreen document checks the
  tab: a token of another tab → `E_FORBIDDEN_SENDER`; an unknown or expired token →
  `E_SESSION_NOT_FOUND` ("This capture has expired here. Press Alt+Shift+V again."). When no offscreen
  document exists, `page/shelf-info` replies `{ summary: null }` and `page/shelf-get` fails with
  `E_SESSION_NOT_FOUND`.
- A shelf never gets data of another capture than the one that was the last capture when its token was
  granted. To use a newer capture, the user opens the shelf again.

### 7.9 Finalize and save (offscreen document)
`offscreen/finalize { sessionId, tabId, autoSave, saveTiles, saveFull, folderName }` (`autoSave`: section 8):
1. The session must exist and belong to `tabId` (`E_SESSION_NOT_FOUND` otherwise; a session of
   another tab looks like an unknown one). The same session and tab, finalized before, returns its
   summary again (a second Done, or a retry after a lost reply, does not build twice). Two calls
   at the same time share one build.
2. One finalize runs at a time. The old last capture is dropped. The session is finished (frames in
   progress end first) and read with `takeForAssembly`.
3. `planAssembly`, `planTiles`; `src/render` builds each tile with at most 2 decoded bitmaps, then
   the thumbnail, then the full PNG in chunks of at most 512 rows (`png-stream.js`). One tile that
   is not scaled (`fitsOneImage`) is the same `Blob` as the full image. One tile that is scaled is
   built on its own, and `fitsOneImage` is false.
4. The session is released (its slices are freed) and the outputs become the last capture.
5. The files are saved (7.3) and `summary.save` is set. A save failure never fails the finalize:
   it sets `save.error` (and `location` `none`).
6. Failure in step 3: `E_INTERNAL`. The session stays finished until `SESSION_TTL_MS`, so Done can
   be tried again.

`sw/download { files }` (offscreen → SW): each file is `{ path, url }`. `path` is relative to
Downloads: 1 to 4 clean segments (`isDownloadPath`), the first one is `folderName`. `url` is
`blob:chrome-extension://<own id>/<uuid>`. The SW starts the files one after the other with
`chrome.downloads.download({ url, filename: path, conflictAction: 'uniquify', saveAs: false })`
and waits until each one is complete or interrupted (at most 120 s each). `saved` counts the
complete ones, `rejected` the calls that Chrome refused, `interrupted` the others. The offscreen
document revokes the URLs after the reply. The SW keeps the browser's download ID of the first
complete file in `chrome.storage.session` (`lastSaveDownloadId`, one number, replaced by the next
save, cleared when the browser closes) for **Show in folder**. The reply to the offscreen document has
the counts only.

### 7.10 Toolbar state and the first-save question
- **Capturing state** (`src/sw/capturing.js`). While a capture session is open in a tab, the toolbar
  button shows a badge `●` (amber, `#FFB224`, dark text) on that tab, with the title "Spool is capturing
  this tab. Press Esc to cancel." The worker sets it after `page/session-open` worked, and clears it (empty
  badge, the title of the manifest) when `page/finish` worked and on `page/cancel`. Chrome clears a
  tab-specific badge when the tab navigates or closes. The state is only UI: a failing call is
  ignored, and it never fails a message. It is separate from the `!` badge of a failed start.
- **Welcome page on install** (`src/sw/welcome.js`). The worker registers `chrome.runtime.onInstalled` at the top
  level. For the reason `install` (and no other: not `update`, `chrome_update` or `shared_module_update`; a
  reload of the extension is an `update`) it opens `options.html#welcome` in a new tab. It needs no
  permission and never throws (a tab that cannot open gives `false`). This is the one tab that Spool opens by
  itself; the result tab still never opens by default.
- **Save question** (`src/sw/first-save.js`). A capture that Spool saves to Downloads because no folder is
  chosen (`save.location === 'downloads'`, files saved, `needsPermission` false, no `save.error`, no warning in
  the summary) gets `summary.save.askFolder = true` in the reply of `page/finish`, on the first
  `MAX_SAVE_ASKS` (3) such captures. The worker keeps the number of asks in `chrome.storage.local`
  (`saveFolderAsks`) and adds one before it answers; a flag `firstSavePrompted === true` of version 1.0.0
  counts as one. Two captures that finish together take the asks one after the other. A storage that fails
  counts as "do not ask". Why three: the toast can be missed (the user closes the tab at once), and a question
  that is spent when it is handed out is gone for good. The toast shows "Save to Pictures › Screenshots?"
  with **Set up** and **Not now** (section 5); **Not now** stores nothing. The user ends the question with
  **Keep using Downloads** (welcome page) or **Use Downloads instead** (settings), which set the count to its
  limit. After the third ask only the link **Change** of the caption remains. The question is not asked for a
  capture that has `needsPermission` (that has its own block), for a folder that failed, or when nothing was
  saved. No image data goes into `chrome.storage`.
- **Teaching toast** (`src/sw/teach.js`). The toast of a long capture teaches the key that pastes the full image and the shelf key,
  and a toast that hides after 6 s teaches nothing to a person who looks at the page. For the first `MAX_STICKY_LONG_TOASTS` (3)
  captures of more than one tile the worker sets `summary.teach = true` in the reply of `page/finish`, and the toast stays until the
  user closes it. The count is one number in `chrome.storage.local` (`longToastsShown`), taken one capture after the other; a storage
  that fails gives a toast that hides by itself. After the third, a long toast has its normal 6 s.
- **Shortcut keys.** The worker reads `chrome.commands.getAll()` for each start and puts
  `shortcuts: { start, insert }` into the `PageConfig` as the browser spells them, and `keys` written for the system. Windows and
  Linux give words joined by "+", a Mac gives glyphs with no "+" ("⌃⇧V"); `shortcutParts` in `src/lib/keys.js` reads both on every system and
  on a Mac turns the words into glyphs. The result page, the options page and the welcome page use the same functions. The toast hint
  and the shelf texts show these keys. The texts that come from the worker or the offscreen document name the default keys; the page
  replaces them (`ui.withKeys`).

## 8. Version 2 shared interfaces (copy-first)

Version 2 changes the default from "copy and save" to "copy": nothing is written to disk until the
user asks, the numbered AI screenshots are the main way out, and the synthetic "insert all" paste is
removed. This section lists every interface that more than one owner uses. **It is frozen**: the
code for it is in the tree (`src/shared/*`, `src/lib/result-url.js`, `src/lib/tiles.js`
`planCaptureTiles`, `types/page-cards.d.ts`), and a change needs every owner. Where a line here
disagrees with sections 1 to 7, this section is right; the owner of the older section brings it in
line when it rewrites that section.

### 8.1 Settings (`src/shared/settings.js`)

| Key | Type | Default | Meaning |
|---|---|---|---|
| `overlapCss` | number, 16 to 400 | **160** (was 80) | Overlap between capture steps, CSS px. |
| `maxHeightCss` | number, 1,000 to 100,000 | **100,000** (was 40,000) | Auto stops at this covered height, CSS px. |
| `autoStart` | boolean | `true` | Auto starts by itself when the area is selected. |
| `tileDetail` | `'compact' \| 'full'` (`TILE_DETAILS`) | `'compact'` | Detail of the AI screenshots (8.5). |
| `copyOnDone` | boolean | `true` | Finish copies AI screenshot 1 (tile 0). For a capture that fits one image, tile 0 is the image. |
| `pasteAdvance` | boolean | `true` | Tray in a chat tab: after a trusted image paste, the next AI screenshot goes on the clipboard. |
| `copyOnFocus` | boolean | `true` | Small capture window: the next AI screenshot is copied when the window gets the focus again, where the browser allows it. |
| `autoSave` | boolean | **`false`** | Finish also saves the files. Off: no file is written until the user presses Save. |
| `saveTiles`, `saveFull` | boolean | `true`, `true` | What a save includes. Never both `false`: `normalizeSettings` turns `saveTiles` on. |

`settleMs`, `hideOverlays`, `tileTier` and `folderName` are unchanged. A value that version 1 stored
has none of the new keys, so each gets its default: an existing install stops saving by itself. A
number that the user chose in version 1 (an overlap of 80) stays.

### 8.2 Messages (`src/shared/protocol.js`)

| Type | From → To | Fields | Reply data |
|---|---|---|---|
| `page/save` | content → SW | `sessionId` | `{ save: SaveInfo, opened: boolean }` |
| `page/open-window` | content → SW | `sessionId` | `{}` |
| `page/shelf-open` | content → SW | `token, view` (`'page' \| 'window'`, `RESULT_VIEWS`) | `{}` |
| `page/shelf-clipboard-fallback` | content → SW | `token, item` | `{ copied: boolean }` |
| `page/clipboard-fallback` (changed) | content → SW | `sessionId, item` | `{ copied: boolean }` |
| `page/drop-frame` | content → SW | `sessionId, index` | `{ dropped: boolean }` |
| `offscreen/drop-frame` | worker → offscreen | `sessionId, tabId, index` | `{ dropped: boolean }` |
| `offscreen/save-output` | worker → offscreen | `sessionId, tabId, saveTiles, saveFull, folderName` | `{ save: SaveInfo }` |
| `offscreen/last-save` | result → offscreen | `sessionId, item` (`'all' \| 'full' \|` tile index), `saveTiles, saveFull, folderName` | `{ save: SaveInfo }` |
| `offscreen/session-open` (changed) | worker → offscreen | `…, tileTier, tileDetail` | `{}` |
| `offscreen/finalize` (changed) | worker → offscreen | `sessionId, tabId, autoSave, saveTiles, saveFull, folderName` | `{ summary }` |

- `page/save`: the user pressed **Save** on the toast. The worker saves every file of the last capture
  of this session and tab (`offscreen/save-output`, with the save settings). `opened` is `true` when
  the worker also opened the capture page (`result.html#<sessionId>&save`, next to the tab) because
  the chosen folder needs a click on an extension page; `save.needsPermission` or
  `save.folderMissing` is then set and nothing was written.
- `page/open-window`: opens `result.html#<sessionId>&window` in a small window
  (`chrome.windows.create`, type `popup`), for the capture of this session and tab.
  `page/shelf-open` does the same for the capture that a shelf token is bound to (`view` `'page'`:
  a tab next to the sender; `'window'`: the small window). The page never learns the session ID.
- `page/clipboard-fallback` and `page/shelf-clipboard-fallback`: the page could not write the
  clipboard itself; the worker writes the output that `item` names, when the browser gives a worker
  the clipboard. `{ copied: false }` in every other case. A page must work when the answer is always
  `false`.
- `page/drop-frame`: the agent measured the page again after `page/capture-frame` replied and saw
  that the content or the panel moved while the frame was taken. `index` is `PageIntake.index` of
  that frame. The store takes the slice out only when it belongs to an unfinished session of this tab
  and is the slice that was stored last (`dropped: true`); in every other case it changes nothing
  (`dropped: false`). The agent then captures the frame again. An agent must work when the answer is
  an error or `false` (it keeps the frame and says that it could not verify it).
- No message has a field for a folder, a path or a URL of the save: the destination is always the
  folder that the user chose in Settings, or Downloads.

Error codes added to `ERR`: `E_CAPTURE_REPLACED` ("A newer capture replaced this one.") and
`E_CAPTURE_EXPIRED` ("This capture has expired. Capture again."). Every message that reads the last
capture by session ID or by shelf token uses them instead of `E_SESSION_NOT_FOUND` when the outputs
existed and are gone for that reason. `E_SESSION_NOT_FOUND` stays for an unknown session or token.
The page shows its own text for a code; the message text is the fallback.

### 8.3 Saving (`SaveInfo`, `src/shared/types.js`)

- Finish saves only when `autoSave` is on. With it off the summary has
  `save: { location: 'none', label: 'Not saved', files: 0, needsPermission: false }` and no error.
- A save writes to the chosen folder when the browser grants write access now. With **no** folder
  chosen it uses `chrome.downloads` (`Downloads/<folderName>/`), for an automatic save and for a save
  that the user asked for.
- A chosen folder that cannot be written **never falls back to Downloads**. The save writes nothing
  and returns `location: 'none'`, `files: 0`, `folderLabel`, and either `needsPermission: true` (the
  browser has not granted access now) or `folderMissing: true` (the folder is gone). The capture
  stays in memory as the last capture (7.6), and one click on the capture page asks for the access
  (`requestFolderPermission`, in the click) and then sends `offscreen/last-save`.
- `FinishSummary.save` of the last capture is the state of the latest save of every file (`'all'`):
  the automatic one, `page/save`, or `offscreen/last-save` with `item: 'all'`. A second save of every
  file after one that wrote all of them writes nothing and returns the same `SaveInfo`. A save of one
  item (`'full'` or a tile index) returns its own `SaveInfo` and does not change the summary.
- `SaveInfo.askFolder` and `FinishSummary.teach` are deprecated: nothing sets them in version 2.

### 8.4 The capture page URL (`src/lib/result-url.js`)

`result.html#<sessionId>`, then the flags of `RESULT_FLAGS` in any order: `&window` (the compact
tray layout, for the small window) and `&save` (opened to save: the Save button comes first).
`resultHash(sessionId, { window, save })` writes it and `parseResultHash(hash)` reads it
(`{ sessionId, window, save }`, never throws). A hash with only a session ID is a version 1 link.

### 8.5 Tiles (`src/lib/tiles.js`, `FinishSummary.tiles`)

- `planCaptureTiles({ widthPx, heightPx, tier, detail?, scale?, rowInk? })` → `TilePlan[]` is the only
  function that plans the tiles of a capture, and only the offscreen document calls it: the session
  store for the count in the status line (no `rowInk`), finalize for the real plan.
- The cuts depend on the pixels, so no other context can compute the plan. Finalize puts it into the
  summary: `FinishSummary.tiles` (the `TilePlan` list) and `FinishSummary.tileDetail`. The capture page
  reads `summary.tiles` from `offscreen/last-info`. The worker does not pass `tiles` or `tileDetail`
  to a page: the toast and the tray need `tileCount` only.
- For every version of the function: the tiles cover every row top to bottom, each fits its tier, and
  with `detail: 'full'` and no `rowInk` there are as many tiles as `planTiles` makes.
- `tileDetail` `'compact'`: a capture that needs more than one tile at device px is cut at 1 image px
  for each CSS px (`SessionManifest.scale` gives the ratio). A capture that fits one tile at device
  px keeps device px. `'full'`: always device px.
- A session gets its detail at `offscreen/session-open`; `store.open(…, sourceHost, tileDetail)`
  defaults to `'full'` and `takeForAssembly` returns it.

### 8.6 Page scripts

- `types/page-cards.d.ts` holds the types of `ui-kit.js`, `toast.js` and `shelf.js`;
  `types/page-globals.d.ts` holds the namespace and the capture side and exports the card types again.
- The agent calls these members of the cards, so their shape is frozen: `toast.show({ config,
  summary, copy })`, `toast.dismiss()`, `ToastHandle.setCopy(state, detail?)`, `shelf.start()`,
  `shelf.dismiss()`, and of `ui`: `send`, `pngBlob`, `copyImage` (resolves to a boolean),
  `exceedsClipboard`, `dismissCards`. New members may be added.
- `copy` of `toast.show` is the state of the copy of AI screenshot 1: `'copied'` means "screenshot 1
  is on the clipboard".
- `PATHS.pageScripts` is unchanged: no page script file is added or renamed.

### 8.7 Other constants

`SHELF_TOKEN_TTL_MS` is `LAST_CAPTURE_TTL_MS` (60 min): a tray stays usable for as long as its
capture. `RESULT_VIEWS`, `RESULT_FLAGS`, `SAVE_ITEM_ALL` and `TILE_DETAILS` are in
`src/shared/constants.js`. `MAX_STICKY_LONG_TOASTS` is deprecated (the toast of a long capture always
stays). The command `insert-capture` keeps its name and its key (a user's own key binding is kept).
