# Browser behavior that shapes Spool

Spool's design follows what Chromium allows an extension to do. This page records those facts, how
we know them, and the decision each one led to. [contracts.md](contracts.md) section 7 has the
resulting flow.

Evidence labels:

- **OBS**: observed in a run. The runs used Chromium 158.0.8127.18 with Playwright 1.65 in the
  new headless mode, on 2026-11-06, unless a row says another version. The checks of 2026-12-05
  (marked "CfT 158") used Chrome for Testing 158.0.8127.18 on Windows 11 with a real window, and
  one of them also Google Chrome 158.0.8127.108. Each is an observation of one browser build on one
  system, not a guarantee.
- **SRC**: read in the Chromium source.
- **UNVERIFIED**: needs a real native dialog, a real operating system drag, or hardware that we
  did not have. A person has to check it by hand.

## Clipboard

| Question | Result | Evidence |
|---|---|---|
| A page script writes an image in a trusted key press with `clipboard.write([ClipboardItem({'image/png': promise})])`, and the bytes arrive 1 to 8 seconds later | Works. No prompt. It works after the activation ends. | OBS |
| Focus is lost after the call | Works. The browser checks focus at call time only. | OBS |
| The page sends `Permissions-Policy: clipboard-write=()` | Fails with `NotAllowedError`. The `clipboardWrite` permission does not help a page script. | OBS |
| An `http:` page | `navigator.clipboard` is undefined in the page script. | OBS |
| A page with a strict Content Security Policy | Works, including the toast that uses `adoptedStyleSheets`. | OBS |
| An extension page, with or without `clipboardWrite` | Works only when its tab has focus. | OBS |
| The offscreen document | Fails with "Document is not focused". `execCommand('copy')` copies text only. | OBS |
| The service worker | `navigator.clipboard` exists for extension workers. With `clipboardWrite` an image write works with no focus, no gesture and no tab. Without it: "Write permission denied". Feature-detect it. | OBS, SRC |
| `navigator.clipboard.write` in the extension service worker, a PNG, on Windows 11, with every browser window minimized and another application in front | Works. The image reached the system clipboard. Not checked: Chrome 120, Edge, Brave, macOS, Linux. | OBS (CfT 158, 2026-12-05, and Google Chrome 158.0.8127.108) |
| A page script writes the clipboard about 250 ms after the user's own Ctrl+V, from a test page | The write succeeds (the key press is the gesture, also in a build without `clipboardWrite`). The paste that is in progress still gets the image that was on the clipboard when the key was pressed, also when the page reads the pasted file 1.5 s later. | OBS (CfT 158, a local test page, not a real chat site) |
| An extension page writes the clipboard in a `focus` event of its window, with no key press (`navigator.userActivation.isActive` is false), after the user switched to another Chrome window or to another application and came back | The write succeeds. | OBS (CfT 158, Windows 11) |
| A page script writes the clipboard when the card opens, with no click in that tab | Accepted with the permission `clipboardWrite`. Without it the browser refuses the write, as it refuses the same write from the page's own script. Spool no longer does this: a page that was granted `clipboard-read` read screenshot 1 of another site that way, with no action of the user (review finding S2). The card now writes nothing before a click on a number. | OBS (headless Chromium 158; `e2e/shelf-guard.spec.js`) |
| A prompt for writing | None. Only reading prompts. Spool never reads the clipboard. | OBS |
| A tall image written by a page | A 1,500 px wide PNG wrote and read back at every height from 8,000 to 60,000 px (up to 360 MB decoded). From 70,000 px (420 MB) the tab's renderer crashed. The same image decodes fine with `createImageBitmap`. Measured in headless Chromium 151. | OBS |

Decisions:

- Write from the page script in the finish gesture, with a promise for the bytes, so the gesture
  covers the wait. The item is AI screenshot 1, not the full image. Fall back to the service worker
  with `clipboardWrite`. The last fallbacks are the numbered buttons (a trusted click) and the
  capture page.
- Keep `clipboardWrite`. The worker fallback works in Chrome 158 (see the table), and the capture
  page uses the permission for writes that have no click of their own. The card of another tab
  writes nothing before the user clicks a number there, and the worker writes for it only after
  that click. A browser that refuses these writes leaves a tray that still works with clicks.
- The tray writes the next screenshot 250 ms after the user's paste, never inside the paste. The
  page reads its own paste first, and the observation above shows that the paste in progress is not
  disturbed. The delay is a safety margin, not a measured limit.
- The capture page copies the next screenshot when its window gets the focus again. It turns the
  feature off for itself when the browser refuses a write while the page has the focus, and tells the
  user to press Space.
- Do not write an image whose decoded size exceeds 256 MiB (`MAX_CLIPBOARD_BITMAP_BYTES`). That is
  a margin below the first measured crash, not a measured limit. A 1,500 px wide image reaches it at
  about 44,800 px. The write runs in the page that the person is reading, so a crash would kill
  that tab. The files and the AI screenshots are unaffected.
- A runtime message holds 64 MiB, and base64 adds a third. Spool does not send an image over 40 MiB
  in a message (`MAX_TRANSFER_BYTES`).

## Paste keys

| Question | Result | Evidence |
|---|---|---|
| What does Ctrl+Shift+V do in a text field? | It runs the browser's "paste and match style" command, which builds a text-only paste. With an image on the clipboard, the page gets a `paste` event with empty `clipboardData`, and nothing is inserted. | OBS, SRC |
| An image and text on the clipboard | Ctrl+Shift+V pastes only the text. | OBS |
| Ctrl+V with an image on the clipboard | Delivers one `image/png` file. | OBS |
| Do desktop apps built on Chromium behave the same? | Their windows use the same engine and the same paste command, so expect the same. Their own menu bindings were not inspected. | SRC |
| Can an extension bind Ctrl+Shift+V? | Yes. `chrome.commands.getAll()` reports it as assigned. | OBS |

Decision: **Spool binds neither Ctrl+V nor Ctrl+Shift+V.** By the Chromium source, the browser
handles an extension command before the renderer sees the key, so a command on Ctrl+Shift+V would
replace plain-text paste on every site (we read this in the source and did not press a real key).
A command could not paste anyway, because Spool never reads the clipboard. It would also break a
person's everyday plain-text paste. Instead Spool tells the user to paste with Ctrl+V (Cmd+V on a
Mac), and says on the Welcome page that Ctrl+Shift+V pastes text only.

The Alt+Shift+V shortcut works only in browser tabs, because Spool injects its card into a page. In
a desktop app or a terminal, the route is the small window that **Desktop app** opens: a page of the
extension that holds the same numbered buttons. The user presses a digit key or Space there, switches
to the app and pastes with Ctrl+V. The toast and the card offer **Desktop app**. Dragging the saved
files out of the `Spool for AI` folder also works, after **Save**.

### Keys on each system

- **Windows and Linux:** Alt+Shift+S and Alt+Shift+V.
- **Mac:** Control+Shift+S and Control+Shift+V (`MacCtrl` in the manifest). Option with a letter
  types a symbol in a text field. Chrome handles a chord with Command or Control before the page.
  Command+Shift+S is Save As, and Command+Shift+V is paste-as-plain-text.
- `chrome.commands.getAll()` returns words joined by "+" on Windows and Linux ("Alt+Shift+V") and
  glyphs with no "+" on a Mac ("⌃⇧V"). `shortcutParts` in `src/lib/keys.js` reads both on every
  system and turns the words into glyphs on a Mac.
- With two or more keyboard layouts, Alt+Shift alone switches the layout on key release. A chord
  with a letter does not. Some Linux desktops bind Alt+Shift+Tab, and not letters.

UNVERIFIED: the real Mac keys on hardware, and the Linux desktops.

## The numbered row against real pages

Version 1 dispatched a synthetic `paste` event with the files into the page, and read
`defaultPrevented` to see whether the page took it. A synthetic event has `isTrusted` set to false,
so a site can refuse it, and in practice it did not work on the chat sites that the owner uses.
Version 2 has no synthetic paste. The user pastes with their own Ctrl+V, and Spool puts the next
screenshot on the clipboard after each image paste.

What the tests show, against test pages that record every paste (`e2e/shelf-composer.spec.js`,
Chromium 158, real key events, a local test page and not a real chat site):

| Case | Result |
|---|---|
| Three trusted pastes in a row | The composer receives screenshots 1, 2 and 3 in order. |
| A composer that reads the pasted file late | It still gets the screenshot of its own paste, not the next one. |
| A paste of text | The tray pauses. It does not copy the next screenshot. |
| A page that blocks the clipboard | The numbers say "This page blocks copying. Open the capture page and copy there." |
| A card that something covers | Nothing is fetched and nothing is written. |
| A frame in the page | The numbers copy. The host page receives no paste event of Spool's making, because there is none. The card says "Into a frame on <host>", and paste-to-advance starts off. |
| A card that the user only opened, in a page that was granted `clipboard-read` and polls the clipboard | The page reads nothing, and no screenshot comes into it. After the click on 1 it can read screenshot 1 (`e2e/shelf-guard.spec.js`). |
| Another tab was in front, and the user comes back and pastes | The tray loads nothing by itself: it let go of the clipboard when its tab was hidden. The user clicks the next number. UNVERIFIED in a real browser: only the unit tests cover it, because the test browser cannot hide a page (each page has its own window, and Playwright emulates the focus). |

The tray learns that a paste happened from the `paste` event of the tab, in the capture phase. It
reads `clipboardData.types` to tell an image paste from a text paste, and nothing else of the event.
A page listener on `window` in the capture phase that runs before Spool's and stops the event would
hide the paste from the tray. This was not tried. The tray would then not advance by itself, and the
user would click the next number.

UNVERIFIED: the numbered row on claude.ai, chatgpt.com and gemini while logged in. Nobody has
pasted a sequence of screenshots into those composers with Spool. A person has to check it.

`activeTab` is granted to the tab where the shortcut is pressed, so the card works in a chat tab
even after the person switched tabs. It lasts until that tab navigates. UNVERIFIED on a real
keyboard shortcut with `activeTab` only.

## Save folder (File System Access)

| Question | Result | Evidence |
|---|---|---|
| Where can `showDirectoryPicker` run? | In an extension page, with a user gesture. Not in the service worker. Not usable in the offscreen document, which has no gesture. | OBS |
| Arguments | `startIn: 'pictures'` is accepted. An `id` may hold letters, digits, `_` and `-`. An `id` makes the picker reopen at the last pick for that `id`, which overrides `startIn`. | OBS, SRC |
| Can the handle be stored? | In the extension's IndexedDB. It is usable after a reload, in the offscreen document and in the service worker. | OBS |
| `queryPermission` | Origin-wide state: granted while a grant is active or an extended grant exists, else prompt. | SRC |
| `requestPermission` | Needs a user activation, except when an extended persistent grant exists. | SRC |
| Which folders may be picked? | Pictures and Pictures/Screenshots, yes. Home, Desktop, Documents and Downloads themselves are blocked as targets. System folders are blocked with their children. | SRC |
| A folder made below a granted handle | Writable at once, and it gets a persisted grant. | SRC |
| "Allow on every visit" for a `chrome-extension://` origin | Probably offered, because the feature is on by default on desktop and has no scheme check. Not yet seen on screen. | SRC |
| Grant lifetime | Ends when the last tab of the extension origin closes (the offscreen document and the worker do not count), and after about 16 hours with every page of the origin in the background, unless "Allow on every visit". | SRC |

How the grant behaves for the person:

- Picking the folder in a Settings tab and closing that tab ends the grant. The next save finds
  `queryPermission` at `prompt`. Spool writes nothing and asks for one click on the capture page. It
  does not save to Downloads in its place.
- After a browser restart, the stored grant is dormant until a click on an extension page calls
  `requestPermission`. That prompt offers "Allow on every visit", "Allow this time" and "Don't
  allow". "Allow on every visit" sets an extended permission for the origin. From then on the
  state is granted with no prompt, including for `queryPermission` in the offscreen document.
- The first pick in a session shows a plain new-permission prompt with no "every visit" choice. The
  choice appears only in the restore prompt. Spool cannot set it ahead of time, so Settings says
  "If Chrome offers 'Allow on every visit', choose it." beside **Allow now**, and the design does not
  depend on the choice being there.
- After three denials or dismissals, Chromium holds back the restore prompt and shows the plain one.
- A forked browser can lack the feature. Then the grant needs a click each session, and keeping one
  Spool tab open is the workaround.

Decisions:

- Copy first. Spool writes no file until the user asks, so the folder is optional. The first pick is
  in Settings, not on the Welcome page: **Choose a folder** calls the picker in Pictures, makes
  `Screenshots` in the picked folder, and stores the picked handle with the sub path
  `['Screenshots']`. One grant then covers the whole picked tree, the label is honest, and a deleted
  `Screenshots` is made again at the next save. Spool writes only inside the sub path.
- Write to the chosen folder only when `queryPermission` is `granted`. Otherwise write nothing and
  keep the capture in memory. **Save** on the toast then opens the capture page, where a click calls
  `requestPermission` and the page sends the save. A chosen folder never falls back to Downloads,
  because a silent fallback put files where the user did not look (in 1.1.0 a capture landed in
  Downloads whenever the browser had forgotten the folder permission). Downloads is the destination only when no folder is chosen.
- Say only what the browser has said. A folder that the browser refuses is "blocked", never "not
  found". A folder is "missing" only when it is granted and gone. When `requestPermission` throws
  because the click was not fresh, Settings says that the browser did not show the prompt.
- A native messaging host would write to Pictures with no click, and it was rejected. It needs a
  signed binary per system, per-browser registration, the extension ID in `allowed_origins`, and
  the `nativeMessaging` permission, and it runs outside the sandbox. It breaks the no-build rule.
- A person can also set the browser's own download folder to `Pictures/Screenshots`. Then
  `Downloads/Spool` lands under it. That moves all of the browser's downloads, so it is an advanced
  tip and not the default.

### The Pictures folder on each system

- **Windows:** `startIn: 'pictures'` follows the known folder, including OneDrive redirection, so
  the files can sync to the cloud. `Pictures\Screenshots` exists once the Windows screenshot
  shortcut or Snipping Tool has run. Spool's files all start with "Spool ".
- **macOS:** `~/Pictures` exists, and `Screenshots` does not. Spool creates it. The system may
  show its own privacy prompt the first time the browser reads Pictures.
- **Linux:** `startIn: 'pictures'` uses the XDG Pictures folder, which can have a translated name.
  Spool creates `Screenshots` when it is missing. A Flatpak or Snap browser goes through a portal
  and may behave differently.

UNVERIFIED: the full grant lifecycle (pick, tab close, restart, restore prompt, "Allow on every
visit") on a real extension origin in Chrome, Brave and Comet. The native dialog could not be
driven by an automated run. In particular, nobody has seen the "Allow on every visit" prompt on
screen for an extension. Spool is built so that its absence costs one click on the capture page.

## Drag and drop

| Question | Result | Evidence |
|---|---|---|
| A drag from a page carries one or three `File` objects. Does another tab get them? | No. It gets 0 files. Chromium sends only the names as `text/plain`. | OBS, SRC |
| Why | JavaScript `File` objects leave the renderer only with the `DragAndDropJSFileObjects` feature, which is in test mode in Chromium 158. Even then a drag carries at most one file's contents. | SRC |
| `DownloadURL` for one file | It works for a drop on the desktop or in a file manager only. A page in another tab sees nothing. | OBS, SRC |
| A synthetic `paste` or `drop` with files, dispatched by a page script in the destination tab | Works at DOM level. `isTrusted` is false, so a site that checks it can refuse. | OBS |

Decision: Spool has no "drag all". It has the numbered row (the toast, and the card in the
destination tab), and the small window for apps. Check this again when a Chromium version enables
the feature.

## Hostile page listeners

| Case | Result |
|---|---|
| A bubble-phase page listener, with Spool's handler in a closed shadow root that stops propagation | The page listener never runs. |
| The same without stopping propagation (the control) | The page sees the files and can replace them. |
| A window capture-phase page listener | It runs first and sees empty data. Clearing the items removes its data. It can only cancel the event. |
| A main-world patch of `DataTransferItemList.add` | It does not see calls from the isolated world. |
| A closed shadow root | `composedPath()` has no shadow nodes. The page sees only the host element. |

## Hostile page styles

What a page can pass into the host of a card through an ancestor, against `:host { all: initial
!important }` in a closed shadow root in the top layer. Observed with the Chromium of Playwright 1.65
(build 1255), headed, Windows 11, 2026-12-05, with IntersectionObserver v2 (`trackVisibility`) on
the card. Test pages only.

| Page style | Result | What Spool does |
|---|---|---|
| `html { zoom: 0.1 } body { zoom: 10 }` | The card renders 36 × 36 px, the page looks normal, and IntersectionObserver v2 says `isVisible: true`. `currentCSSZoom` of the card is 0.1. | The guard checks the size of the card: not ready, nothing fetched or written (`e2e/shelf-guard.spec.js`). |
| `html { zoom: 2 }` | The card renders 720 × 720 px, still inside a 1000 × 800 window; `isVisible: true`. | The same. |
| A zoom on the host element itself | `all: initial` and the inner `!important` win: zoom 1. | `zoom: 1 !important` on `:host` as well. |
| `@property` / `CSS.registerProperty` for the names of the card's colours, with the syntax `<length>` | The card's values become invalid: transparent background, black text; `isVisible: true`. | The stylesheets use no custom property at run time. |
| `html { direction: rtl }` | Reaches the host (`all` does not reset `direction`). | `direction: ltr; unicode-bidi: isolate` on the host. |
| Plain custom properties on `html` | Inherited, but the card's own values replace them. | None needed; the card has none now. |
| `-webkit-text-fill-color`, `-webkit-text-stroke`, `-webkit-text-security`, `writing-mode`, `color-scheme`, `forced-color-adjust`, `text-size-adjust`, `@font-face` for `system-ui` | Reset by `all: initial`, or no effect. | None. |
| `html { content-visibility: hidden }` | The card is not rendered; IntersectionObserver says not intersecting, and its box is empty. | The guard counts it as covered. |
| `inert` on `<html>` | The card takes no click. | Nothing reaches Spool: a page can always break its own copy of the card. |
| The browser's page zoom (Ctrl and +), 125 % and 80 % | `currentCSSZoom` stays 1, the card keeps 360 × 360 CSS px. | The card works (`e2e/shelf-guard.spec.js`). |

## Other limits

- `captureVisibleTab` runs at most 2 times a second. Spool waits at least 0.55 seconds between
  captures and retries the quota error.
- `captureVisibleTab` answers "image readback failed" when the tab has not presented a frame yet.
  In the test browser this happened on the first capture after `page.goto`, at every device scale,
  and a second call 100 to 200 ms later worked. The overlay waits two animation frames before each
  capture, and no capture of the end-to-end runs through the product path hit it. Spool retries it
  twice (100 ms apart, each retry after a rate slot) as a precaution.
- The browser can capture only the visible tab. A tab switch during a capture fails the step.
- A runtime message is limited to 64 MiB.
- Spool injects into the top frame only. It cannot scroll an area inside a cross-origin frame.
- The built-in PDF viewer, browser pages and the web stores are closed to extensions.
- The Comet assistant side panel is part of the browser. Spool cannot capture it.
- Chromium can page `Blob` data to a temporary file under memory pressure. The extension cannot
  prevent or see it.
- Chrome does not verify the files of an unpacked extension, and it does not ask the person to
  approve a permission change for one.
- Comet with an unpacked extension is UNVERIFIED.

## Checks that a person still has to do

Run these by hand on real hardware and record the results in the release notes. Until someone has,
the docs say so where a reader would otherwise assume it works.

1. **The numbered row on real chat sites, logged in.** On claude.ai, chatgpt.com and gemini: finish
   a capture of 3 or more screenshots, paste screenshot 1 with Ctrl+V into the composer, and check
   that screenshot 2 is on the clipboard 250 ms later and pastes as the second image, without
   replacing the first. Do it in the captured tab (the toast), in another tab (Alt+Shift+V), with
   the composer focused and unfocused, and after starting a new chat. Nobody has done this.
2. **The small window with a desktop app and a terminal.** Click **Desktop app**, press `1`, switch
   to the app and paste. Switch back to the small window, and check that the next screenshot was
   copied. Do it in a terminal that pastes images (or says it cannot).
3. **Grant lifecycle.** Choose a folder in Settings, close the Settings tab, finish a capture and
   press **Save** (expect the capture page to open and one click to save), restart the browser and do
   it again. Write down whether the prompt offers "Allow on every visit" for an extension. Nobody has
   seen it. If it does not appear in that browser, it lacks persistent permissions.
4. **A desktop app and plain paste.** With an image on the clipboard, press Ctrl+Shift+V and then
   Ctrl+V in the composer. Expect nothing, then the image.
5. **A Mac.** Check the keys on `chrome://extensions/shortcuts`, press the chord in a text field,
   and check that the shortcuts show as glyphs. Check that the tray and the small window work.
6. **A very tall capture.** Capture a 1,500 px wide area at 60,000 px and at 80,000 px high. The tab
   must not crash on **Copy full image**, and the link must be missing above 44,800 px.
7. **Linux.** Choose a folder in Pictures, check that `Screenshots` exists afterwards, and try the
   shortcuts under GNOME, KDE and XFCE.
8. **The worker clipboard in other browsers.** The worker write works in Chrome 158 (see the clipboard
   table). Check Chrome 120, Edge and Brave: open the service worker console (`chrome://extensions`,
   **Inspect views**, service worker) and run `'clipboard' in navigator`. If it is `false` there, the
   fallback has no effect in that browser, and the tray relies on clicks.
