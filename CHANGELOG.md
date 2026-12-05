# Changelog

All notable changes to Spool are listed here. The format follows
[Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/). The project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.0.1] - 2026-12-05

Two fixes to 2.0.0, and a new README.

### Fixed

- **Your settings stay right when another computer still runs 1.x.** 2.0.0 moved two old defaults
  to new values (overlap 80 → 160 px, maximum length 40,000 → 100,000 px) once, then set a mark.
  If Chrome sync carried settings from a computer still on 1.x, the old values came back and
  stayed. Now settings that 1.x wrote read as the new defaults every time. A value you choose in
  2.x stays as you set it, also 80.
- **Save always leaves the files where it says.** In 2.0.0, a second **Save** of the same capture
  could report the files as saved after you deleted them. Now, with a folder chosen, Spool checks
  each file and writes again the ones that are gone, under the same name. Downloads cannot be
  checked, so **Save** with no folder chosen downloads every file again. A retry right after a
  save that stopped part-way still writes only the files that failed.

### Changed

- The README and the install and update guides are rewritten, with screenshots of Spool and
  click-by-click steps for Windows.

### Technical detail

- `normalizeSettings` tells settings that version 1 wrote by the keys that version 2 added
  (`autoStart`, `tileDetail`, `pasteAdvance`, `copyOnFocus`, `autoSave`). It maps the old
  defaults on read and writes nothing. The one-time migration and its `settingsVersion` mark are
  removed; a mark that 2.0.0 left in storage is ignored.
- The offscreen saver no longer trusts a "saved" summary for a save of every file. In the chosen
  folder it tests each remembered file and writes the missing ones again; for Downloads it starts
  them all again. A file counts as saved only when its write completes.

## [2.0.0] - 2026-12-05

Spool 2.0 copies first. Finishing a capture no longer writes files. It puts screenshot 1 on your
clipboard and leaves a numbered row on the screen. You paste, and the next number is ready. Saving
is a button you press.

### What changes for you

- **Finishing a capture writes no files.** Screenshot 1 goes on your clipboard. A numbered row (the
  toast) stays on the screen. Each number copies that screenshot again and keeps its state, so you
  can see which ones you have used. The toast of a long capture no longer closes by itself.
- **Saving is your choice.** Press **Save** on the toast, or on the capture page, to write the
  files. The setting **Save every capture** saves at once, as 1.1.0 did. It is off, also if you
  updated from 1.1.0. With it on and a folder chosen, Spool never falls back to Downloads: if the
  folder is not allowed right now, the toast says so, nothing is written, and **Save** finishes
  the job with one click.
- **One Ctrl+V for each screenshot.** In another browser tab, press Alt+Shift+V (Control+Shift+V
  on a Mac) to open the numbered row in that tab, click **1**, then paste. After you paste an
  image there, Spool puts the next screenshot on the clipboard, so you press Ctrl+V once for each
  screenshot. The toast in the tab you captured works the same way, and screenshot 1 is already on
  the clipboard there. Most chats take 20 images in a message, and Spool stops after 20 until you
  send.
- **The card in another tab waits for your click.** It opens with "Click 1 to start." and copies
  nothing until you click a number (or press Enter or Space on a focused number). The card shows
  a capture of another site, so this click is your consent to share it with the page you are in.
  Without it, a page that may read the clipboard could receive a screenshot from another site
  without a deliberate action of yours.
- **The card ignores a click when it is covered, zoomed or off the screen.** If a page element
  covers the card, the page zooms or shrinks it, or part of it is outside the window, Spool
  copies nothing and says "Something on this page covers Spool. Click again in a moment." This
  stops a page from drawing its own button over the card to collect your click.
- **Desktop apps and terminals.** The toast and the Alt+Shift+V card have a **Desktop app**
  button. It opens the capture page as a small window. Press a digit key to copy that screenshot,
  or Space for the next one. When you come back to the window after pasting, it copies the next one
  by itself (you can turn that off).
- **Fewer, clearer screenshots.** A capture that needs more than one screenshot is now cut at one
  image pixel for each page pixel ("Compact", the new default). On a 150% display that is about
  half as many screenshots. "Full detail" in Settings brings back the old size for very small
  text. The screenshots have even heights, and the cuts fall between lines where Spool finds a
  blank row.
- **A better capture of chat pages.** Spool hides everything that is painted over the panel (a
  composer, a fade, a round "scroll down" button), not only fixed and sticky bars. It places each
  step by an element of the content, so a chat that loads older messages above no longer repeats
  bands. **Auto** starts by itself when you choose the area, and it goes down and then up. Pressed
  again after you stopped it or switched tabs, it goes on where content is still missing. The
  default overlap is 160 px (it was 80) and the default maximum length is 100,000 px (it was
  40,000). If 1.1.0 stored exactly the old defaults (an overlap of 80 px, a maximum length of
  40,000 px), Spool moves each one to the new default once. A value that you chose yourself stays.
- **A quieter first run.** The Welcome tab no longer asks you to choose a folder. It shows three
  steps. A folder is a choice in Settings, and Settings says what it knows: ready, allowed only
  after you click, blocked or missing.
- **Easier install and update.** `spool.zip` at
  `https://github.com/swarnavspujari/spool/releases/latest/download/spool.zip` always gives the
  newest version. The guides have three steps for Windows and a PowerShell block that updates in
  place.

### What to do after you update

1. Open `chrome://extensions` and click **Reload** on the Spool card.
2. Your settings stay, except an overlap of 80 px and a maximum length of 40,000 px, the old
   defaults, which move to 160 px and 100,000 px once. Auto-save is off. If you want the 1.1.0
   behaviour, turn on **Save every capture** in Settings.
3. A folder that you chose in 1.1.0 stays. Spool uses it when you press **Save**, or when you turn
   on **Save every capture**.
4. Try one capture: press Alt+Shift+S, choose the panel, press **Copy**, and paste.

### What was removed

- **Insert N screenshots**, the synthetic paste of all screenshots at once. Many chat sites refuse
  a paste that a script makes. Alt+Shift+V now opens the numbered row, and you paste with your own
  Ctrl+V.
- The save question on the toast ("Save to Pictures › Screenshots?"), the **Reconnect** and
  **Change** links, and the teaching toast for the first three long captures.
- The folder buttons on the Welcome tab, and the line "You're set".
- The Downloads fallback for a chosen folder that cannot be written.
- The finish button name **Copy & save**. It is **Copy** now, and says **Copy & save** only when
  **Save every capture** is on.

### What has not been tried

- The numbered row has not been tried on claude.ai, chatgpt.com or gemini while logged in. It is
  tested against test pages that record every paste, in Chromium 158 on Windows.
- The browser prompt with "Allow on every visit" for a folder has not been seen on screen for an
  extension.
- Mac and Linux have not been tried by a person.

### Added

- The numbered tray in three places: the toast of the captured tab, the card that Alt+Shift+V
  opens in any tab, and the capture page. Each number has a state: ready, copying, on the
  clipboard, pasted or copied, or failed with a reason.
- Paste-to-advance (setting "Load the next one after each paste", on).
- The small capture window (**Desktop app** on the toast, the card and the capture page) with digit
  keys, Space, arrows, `F` for the full image and `S` to save, and "Copy the next one when I come
  back" (on).
- **Save** on the toast and on the capture page. It saves to the chosen folder, or to Downloads
  when no folder is chosen. One click on the capture page asks the browser for the folder
  permission.
- **Copy full image** as a link on the toast and the card. The full image is never copied without
  your click.
- Settings: **Save every capture**, **Start scrolling by itself**, **AI screenshot detail**,
  **Copy screenshot 1 when you finish**, **Load the next one after each paste** and **Copy the next
  one when I come back** (the same names as the switches on the card and on the capture page), in
  the groups **Capture**, **Screenshots** and **Saving**.
- A `spool.zip` copy of every release.

### Changed

- Defaults: overlap 160 px, maximum length 100,000 px, AI screenshot detail Compact, Auto starts
  by itself, copy screenshot 1 on finish, auto-save off. A stored overlap of 80 px or maximum length
  of 40,000 px (the defaults of 1.1.0, which 1.1.0 stored at every save) moves to the new default
  once. Any other value that you chose in 1.1.0 stays.
- The Alt+Shift+V command is "Paste the last capture, one screenshot at a time". Its id is still
  `insert-capture`, so a key that you set for it stays.
- A capture that is gone says why: "A newer capture replaced this one." or "This capture has
  expired. Capture again with Alt+Shift+S."
- The setting "Hide sticky and fixed bars" is "Hide bars and buttons that float over the page".
- The privacy policy, the threat model and the guides describe copy-first.

### Fixed

- With a folder chosen, nothing goes to Downloads behind your back any more.
- A save from the capture page uses the chosen folder. Saving every file twice writes once, so no
  more `(1)` copies in the same folder.
- A write to the folder that stops half way no longer copies everything to Downloads, and no
  longer leaves an empty file.
- Settings says "blocked" when the browser refuses a folder and "missing" only when the folder is
  gone. It says so when the browser did not show its prompt.
- Overlays that are not fixed or sticky are hidden and no longer repeat down the image.
- A sticky bar keeps its place in the layout, so its absolutely positioned children stay inside it.
- Content that grows above the view during a capture no longer gives duplicate bands. A step is
  dropped and taken again when the page moved while it was captured.
- Hiding the scrollbar no longer shifts the page when the scrollbar takes room on Windows.
- A window or panel that changes size stops the capture with a message.
- Alt+Shift+V while a capture runs in the tab shows the `!` badge and the reason.
- **Auto** pressed again after a stop or a tab switch on the way up goes on up from the highest
  screenshot. It no longer walks down over what it has, finds three repeats and stops with "No new
  content found." before the top of the thread. Manual steps in between do not change that.
- Saving in Settings no longer undoes a switch that you changed meanwhile on the capture page (or
  in another Settings tab). Settings saves only what you changed there, and the form follows
  changes made elsewhere.
- A second **Save** after a save that stopped part-way writes only the files that failed, in the
  same folder, not a second set with "(2)". Screenshots that you save one at a time go into one
  folder.
- When Spool cannot read which folder you chose, it saves nothing and says so, instead of saving
  to Downloads.
- On the capture page, a folder that is gone leads to **Open Settings** instead of a permission
  request that cannot work, and a folder that you choose in Settings meanwhile is used when you
  come back to the page.
- The Welcome page names the **Copy** button that you see.

### Security

- A session, the last capture and a card token are bound to the document of the page, not only to
  the tab. A page that loads next in the same tab cannot use them.
- The policy check refuses `onMessageExternal`, `onConnectExternal` and `world: 'MAIN'` in `src/`.
  Without `externally_connectable` web pages cannot send messages to Spool. Other extensions can
  send, and nothing happens, because Spool has no external listener.
- The card in another tab has no synthetic paste, no search for a message box and no cross-site
  paste surface. One guard watches the whole card: nothing is fetched or copied while the card is
  new, covered, zoomed or partly off the screen. The card has one size in every state.
- The card copies nothing and fetches no screenshot before your click on a number.
- The colours of the card and of the control bar are written into their style sheets, and both
  hosts reset `direction` and `zoom`, so a page cannot change how they look by registering a CSS
  property or by setting `direction` on an ancestor.
- The card says where the pixels come from and where they go, also for pages with no host name.
- "Copy screenshot 1 when you finish" is enforced by the page script. The service worker cannot
  see a click, so it does not enforce it. The threat model says so.
- While a tray is open, Spool reads the types of a paste event in that tab, to tell an image
  paste from a text paste. It reads nothing else of the paste and never reads the clipboard.
- The release has a stable-name asset, `spool.zip`, byte for byte the same as the versioned zip and
  covered by the same attestation.
- No new permission: `activeTab`, `clipboardWrite`, `downloads`, `offscreen`, `scripting` and
  `storage`. The service worker can write the clipboard in Chrome 158, so `clipboardWrite` stays.

### Technical detail

- Messages added: `page/save`, `page/open-window`, `page/shelf-open`,
  `page/shelf-clipboard-fallback`, `page/drop-frame`, `offscreen/save-output`,
  `offscreen/last-save` and `offscreen/drop-frame`. `page/clipboard-fallback` names its item.
  Every worker-to-offscreen message carries `documentId`. New error codes: `E_CAPTURE_REPLACED` and
  `E_CAPTURE_EXPIRED`.
- Settings added: `autoSave`, `autoStart`, `tileDetail`, `pasteAdvance` and `copyOnFocus`. A stored
  1.1.0 value gets the defaults for the new keys. `saveTiles` and `saveFull` are never both off.
- Tiles: `planCaptureTiles` is the only planner. A compact capture that needs more than one tile is
  cut at 1 image pixel for each CSS pixel. The tiles share the rows evenly, and with row data each
  cut can move up to 12% of a tile into a blank row. Finalize builds the full image first and
  measures the blank rows in the same pass.
- The capture page URL is `result.html#<sessionId>[&window][&save]`.
- Page scripts: the overlay scanner returns every element painted over the area outside the scroll
  target. The agent places steps by anchors and takes a step again when the content moved. The
  script files and their order are unchanged.
- The offscreen saver writes nothing with auto-save off, uses Downloads only with no folder chosen,
  and removes the empty file that a failed folder write leaves.
- The tray (`ui.createTray`) has one clipboard queue and loads the next screenshot 250 ms after an
  image paste. `shelf.js` has no synthetic paste, and `findPasteTarget`, `findComposer`,
  `planBatches` and the related helpers are deleted.
- The release workflow uploads `spool.zip` in the same call as the versioned zip and checks that
  the two are equal. The artifact `spool-release` lists four files.
- Observed in Chrome for Testing 158 on Windows: a page-script clipboard write about 250 ms after
  the user's Ctrl+V succeeds and does not disturb the paste in progress, and an extension page can
  write the clipboard on a window focus event with no key press. `navigator.clipboard.write` works
  in the extension service worker (also in Google Chrome 158). These are observations, not
  guarantees.

## [1.1.0] - 2026-11-07

First public release. It builds on 1.0.0, which was never published.

### What is new for you

- **Spool asks where to save, once, and remembers.** A Welcome tab opens when you install Spool.
  One click on **Save to Pictures › Screenshots** sets the default folder. In 1.0.0 everything
  went to Downloads unless you found the folder setting.
- **Mac and Linux keys.** On a Mac the shortcuts are Control+Shift+S (start) and Control+Shift+V
  (Insert last capture), and Spool shows them as Mac key symbols. Windows and Linux keep
  Alt+Shift+S and Alt+Shift+V. Mac and Linux have not been tested on real hardware yet.
- **Paste works the way the toast says.** After a long capture the toast tells you to press Ctrl+V
  (Cmd+V on a Mac) for the full image, and the first three long toasts stay until you close them.
  Ctrl+Shift+V pastes text only, so an image pastes nothing. The Welcome tab says so, and Spool does
  not bind that key.
- **Insert last capture is safer and clearer.** The card names where the pixels came from and where
  they will go. It ignores a click until it has been visible and still for 400 ms, and while
  something covers it. It inserts at most 20 AI screenshots at a time and offers the rest next.
  When a chat refuses the paste, it walks you through copying one screenshot at a time.
- **Plainer words.** The finish button says **Copy & save** (or **Save** when copying is off). The
  cut-up images are **AI screenshots**. The settings page is **Settings**, and the page behind the
  toast's **Open** button is the capture page.
- **New file layout.** The full image is `Spool <date time> <title>.png`. The AI screenshots are in
  `Spool for AI/<same name>/screenshot-NN-of-MM.png`. In 1.0.0 the folder was `Spool tiles`, with
  `tile-NN-of-MM.png` files.
- **Reconnect in one click.** When the browser forgets the folder permission, files go to
  Downloads, the toast says so, and **Reconnect** restores the folder. After the third time, Spool
  suggests **Allow on every visit** or the Downloads folder.
- **No more crashed tabs on very tall captures.** Spool does not put a full image on the clipboard
  when the browser would need more than 256 MiB to decode it (about 44,800 px high at 1,500 px
  wide). The files still save, and the toast says so.

### Added

- Welcome tab on install (`options.html#welcome`), with the choices **Save to Pictures ›
  Screenshots**, **Choose another folder** and **Keep using Downloads**, and the notice "What Spool
  keeps".
- Default save folder `Pictures/Screenshots`. The browser grants the picked Pictures folder and
  Spool writes only inside `Screenshots`. Spool makes `Screenshots` again if you delete it.
- A save question on the toast, "Save to Pictures › Screenshots?", for the first three captures
  that go to Downloads because no folder is chosen. A **Change** link stays on every toast that
  saved to Downloads.
- Mac keys (`MacCtrl+Shift+S` and `MacCtrl+Shift+V`) and key labels that follow the system.
- Batches of 20 in Insert last capture, with the source host and the destination host on the card.
- A Chrome Web Store upload job in the release workflow. It is off until the repository variable
  `CWS_ENABLED` is `true`, and it has not run against the live store yet.
- Build attestations for the release zip, and immutable releases.
- Guides for install, update, troubleshooting, using Spool, releasing and publishing to the store,
  plus a privacy policy, a threat model and a store listing draft.

### Changed

- A release has two files: the zip and its `.sha256` file. The Windows install script is gone,
  because the store and the zip cover every system.
- The permissions, the Content Security Policy and the manifest keys are the same as in 1.0.0.
- The overlay readout reads "N steps · N px · N AI screenshots", and warnings say "seam" and
  "step".
- Error messages no longer name a button. They say "Finish now to keep what you have."
- CI runs the end-to-end tests in one job for each device scale plus a performance job, and a smoke
  job on macOS and Windows.
- The Welcome tab, Settings and the guides say that the browser may forget the folder permission when
  you close the tab where you picked the folder, and after a restart. The first capture after that can
  land in Downloads, and one click on **Reconnect** with **Allow on every visit** fixes it.
- Spool retries the browser's "image readback failed" capture error twice, after a short wait,
  before it shows a failure. Each retry keeps the rate limit and checks again that you are still on the
  tab.

### Fixed

- A page title with several dots or shell-folder extensions no longer makes a save fail. The file
  name cleaner now gives the same result when you apply it twice.
- Insert last capture fetches at most three screenshots at a time and never more than one batch.
- A click on the Insert card while a page element covers it does nothing, instead of inserting.
- Cancel and Esc no longer close the bar while **Copy & save** is saving and the files still save.
  They do nothing then, and the toast reports the result. A save that takes more than three minutes
  stops waiting and gives you the bar back with a message.
- **Show in folder** reveals the file that Spool saved, and no longer a file in another folder with the
  same name.

### Security

- The Welcome tab states that every capture is saved as files and copied to the clipboard, and
  links to the Settings that turn each off.
- The click-through guard on the Insert card, the batch cap and the file name fix above close the
  security findings found before this release.
- No new permission: `activeTab`, `clipboardWrite`, `downloads`, `offscreen`, `scripting` and
  `storage`.

## [1.0.0] - 2026-11-06

First version. It was never published.

### Added

Capture:

- Capture of a scrolling area in Chrome, Brave and Perplexity Comet (tested on Windows).
- Area selection. Drag a box, or click a panel to select all of it. The panel under the pointer
  gets an outline.
- Detection of the element that scrolls under the selected area. This includes inner panels of
  chat apps, mail apps and web apps.
- Step-by-step capture with the buttons **↓ Scroll**, **↑ Up**, **Auto**, **Done** and **Cancel**.
- Keyboard keys for the capture: `Space` or `↓`, `↑` or `Shift+Space`, `A`, `Enter` and `Esc`.
- Keyboard shortcut `Alt+Shift+S` and a toolbar icon to start a capture.
- Capture at the real pixel density of the screen.
- Option to hide sticky and fixed elements during the capture. A sticky element shows once, at its
  natural place. A fixed element is hidden. Spool restores both when the capture ends.
- Seam check between steps. It corrects small shifts and warns about joins that it cannot check.
- Scroll up, to add content above the first step. Auto scrolls down only.
- Stop rules for Auto: end of the content, maximum length, no new content (three duplicate frames
  in a row), a failed step, and a hidden tab.
- A frame that failed is captured again at the next step, so a failed step leaves no gap.
- Refusal of restricted pages. The toolbar icon shows `!` for 4 seconds.
- Restore of the page after a capture. This covers the scroll position, the inline styles and the
  overlay.
- Rate limit for captures, to keep inside the browser limit of 2 captures each second.
- A scroll that the user makes during a capture (a wheel notch that reaches the page) does not
  break the next steps: before each step the page goes back to the place of the last frame.
- The toolbar button shows an amber dot on the tab while a capture is open.
- The toast and the shelf name the real shortcut keys (read with `chrome.commands.getAll`).
- The first capture that goes to Downloads with no folder chosen asks once "Save to a folder?".
- The setting "Copy the full image when you press Done".

Output:

- Full-height image, saved as one PNG file.
- Tiles for AI vision models, in two tiers. The high resolution tier has a long edge of at most
  2,576 px and at most 4,784 patches. The standard tier has 1,568 px and 1,568 patches.
- Overlap of 56 px between neighbouring tiles.
- **Done** builds the tiles, a thumbnail and the full image in one step. No result tab opens by
  default.
- Smart clipboard. **Done** copies the full image to the clipboard in the gesture of the key press
  or click. When the page blocks the write, the service worker writes it (permission
  `clipboardWrite`). An image over 40 MiB is not copied, and the toast says so.
- Toast after **Done**. It shows the thumbnail, the size and the save location. A long capture
  shows "Full image copied", the hint for the shelf, and one chip for each tile. A chip copies one
  tile. The button **Open** opens the result page.
- Shelf. The command `Alt+Shift+V` opens the shelf in any tab. **Insert N tiles** pastes all tiles
  of the last capture into the field that had the focus. Chips copy one tile. **Copy full image**
  copies the full image.
- Save folder. In the settings, the user chooses a folder, for example `Pictures\Screenshots`.
  **Done** writes the files there. The browser asks for access. When the access is missing, Spool
  saves to `Downloads\Spool`, and the toast offers a way to allow the folder again. The settings
  page explains the browser choice "Allow on every visit".
- File layout: the full image is one flat file, `Spool <date time> <title>.png`. The tiles are in
  `Spool tiles\<same name>\tile-NN-of-MM.png`. A capture with one tile gives one flat file. A name
  that exists gets a number, and Spool never replaces a file.
- Warnings on the result page. A warning shows when a capture has more than 20 tiles, or when the
  full image is too large for most chat apps.
- The last capture stays in memory for at most 60 minutes, until the next capture finishes, or
  until a new frame needs the memory.

Pages:

- Result page with the views **For AI** and **For people**, copy buttons, save buttons, warnings
  and **Show in folder**. It opens next to the page when the user clicks **Open**.
- Options page with these settings:
  - Overlap between steps
  - Wait after each scroll
  - Maximum length (1,000 to 100,000 px)
  - Hide sticky and fixed bars
  - AI tile size
  - Save AI tiles
  - Save full image
  - Downloads folder name
  - Save folder (choose a folder, allow access, use Downloads instead)
- Display of the keyboard shortcut on the options page, with a button that opens the shortcuts
  page.
- A shared look for the extension pages and the page cards: quiet and native, light and dark,
  reduced motion and high contrast.

Quality and release:

- Policy check (`npm run policy`) for the manifest permissions, the CSP and the code rules.
- Unit tests, end-to-end tests, and a type check with JSDoc types. The end-to-end tests load a test
  copy of the extension in Chromium. They run at the device scales 1, 1.25, 1.5 and 2, and check
  the images against bands of known colors.
- Mutation testing of the libraries. The score of the library tests rose from 80.4% to 95.6%.
- Release package (`npm run package`) with a SHA-256 checksum file.
- GitHub workflows. CI has a plan job, a check job, a supply-chain job, an end-to-end matrix with
  one job for each device scale, a package job and one gate job, **CI result**. A tag with the name
  `v<version>` starts the release workflow, which publishes the zip and the checksum file.
- Documents: README, security notes, architecture, interface contracts, contributing rules and a
  maintenance guide.

### Security

- No host permission. The permission `clipboardWrite` is for the clipboard fallback only. Spool
  never reads the clipboard, and the policy check forbids it.
- Spool does not run in private windows (`"incognito": "not_allowed"`).
- The CSP of the extension pages requires Trusted Types and allows no policy.
- The overlay, the toast and the shelf act only on trusted events (real keys and clicks). A script
  on the page cannot press **Done** or **Cancel**, select an area or scroll the capture with a fake
  event.
- The page scripts read names that page markup can shadow (DOM clobbering) through the prototypes.
  The namespace is an own property.
- The overlay host has no attribute that shows its state. The page cannot see the moment of a
  capture in the host element.
- The service worker closes the tab-switch race. A temporary `tabs.onActivated` listener fails a
  capture when the user switches tabs during it. A frame of another tab never reaches the store.
- The page agent gets only the numbers that it uses from the service worker. The pixel-derived
  values stay in the worker.
- The page gets image bytes only after **Done**: the full image for the clipboard, the thumbnail,
  and the tiles. The service worker checks each request against the tab of the capture.
- Shelf tokens. The service worker makes a random token for each `Alt+Shift+V`. It works for one
  tab, for the last capture only, and ends after 10 minutes.
- Limits on size: 512 MiB for one capture, 1 GiB for all captures with the last one, 300,000 px
  for the image height, and 40 MiB for a message. A frame that would pass a limit is refused.
- An unfinished capture is dropped after 30 minutes without a frame (`SESSION_IDLE_MS`). A closed
  tab or a new page load drops the unfinished captures of that tab.
- The service worker creates the offscreen document and sends the first message of a session in
  one locked step. The idle check cannot close the document in between.
- The service worker accepts a download only for a `blob:` URL of its own extension and a clean
  relative path.
- The release workflow has two jobs. The job that runs the development tools has no write access.
  The job that publishes has no checkout and runs no npm command. The tag must match the manifest
  version and must be on `main`.
- All actions in the workflows are pinned by commit hash. Each job has the least permission.
- The end-to-end test copy has another name, another icon and a temporary folder, so that nobody
  loads it by mistake.

### Fixed

These changes improve the correctness of the capture.

- Keyboard selection. `Tab` and `Shift+Tab` move between scroll panels and `Enter` selects one. A
  screen reader announces each panel.
- The Stop button works during Auto. An invisible layer takes clicks while a frame is captured.
- A stray scroll during a capture no longer stops it. Spool returns to the last captured position
  before the next step.
- Stricter seam check. A join is valid only when the mean difference is at most 3 and no single row
  of the overlap has a mean difference above 24 (`maxRowDiff`). A mostly blank overlap with a few
  different rows no longer passes. Spool now reports more joins that it cannot confirm.
- Crop rounding that keeps only inner pixels. The crop holds only the device pixels that the area
  covers. It no longer adds a row or a column when the size has a fraction of .5 or more.
- Sticky and fixed elements. From the first frame on, a sticky element becomes static and shows
  once, at its natural place. A fixed element is hidden. A fixed element that contains the scrolled
  panel is never hidden. A full scan also finds pinned elements that take no pointer events, for
  example a fade above a chat box.
- The agent counts only the frames that got an `ok` reply. It sends a failed frame again with the
  same number, before it scrolls.
- A refused **Done** keeps the session open. **Done** before the first frame cancels the capture.
- After a rejected area or a refused session, the agent shows the error and starts the selection
  again.
- A duplicate frame does not count toward the covered height. Auto stops after three duplicate
  frames in a row.
- The agent sends no frame when the area no longer fits the window. It shows an error.
- A page that jumps its scroll position cannot make a gap or a very tall image. Spool refuses a
  frame that touches none of the parts that it has.
- The overlay stays above a modal dialog, a popover or a fullscreen element of the page.
- File names. Spool removes the characters that Windows and the browser refuse, and tries the save
  again without the page title when the browser refuses a name.
- The full image is built in chunks of at most 512 rows. Spool paints rows that no part covers
  white, and keeps at most 2 decoded images in memory.
