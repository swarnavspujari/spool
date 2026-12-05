# Architecture

This document explains how Spool works and why. [contracts.md](contracts.md) defines the exact
interfaces. This document explains the reasons and the algorithms.

Units: plain names are CSS px. Names that end in `Px` are device px, the pixels of a
`captureVisibleTab` image. Names that end in `Ms` are milliseconds.

Words: the code and this document say **tile** for one cut of the full image. The interface says
**AI screenshot**. The code says **slice** for the image of one scroll step. The interface says
**step**. The **tray** is the row of numbered buttons that copy one AI screenshot each. It lives in
three places: the toast (`toast.js`, in the captured tab), the card that Alt+Shift+V opens in any
tab (`shelf.js`, the "shelf" in the code) and the capture page (`result`, also as a small window).
The interface never says "tray" or "shelf". The finish button is `finish` in the code. Its label
is **Copy** with the default settings.

## 1. Design rules

- The service worker holds no session state. The browser can stop it at any time.
- The offscreen document owns the image data. It keeps the data in memory only. It holds the
  slices of open captures and the outputs of the last finished capture.
- The page scripts do the work that needs the page. They select, scroll, restore, and show the
  toast and the card of the last capture.
- During a capture, the page scripts get no image data. After the finish, they get the bytes of
  the user's own capture: the thumbnail, and one tile for each click on a number (tile 0 when the
  capture finishes). The full image only on **Copy full image**.
- Pure functions in `src/lib/` do the math. They have no DOM and no `chrome.*` calls. Node tests
  run them.
- The extension has zero runtime dependencies and no build step.
- Copy first. Finishing a capture writes no file. It puts tile 0 on the clipboard and shows the
  toast. Saving is an explicit **Save**, or the setting `autoSave`, which is off. No capture page
  opens by default. The one tab that Spool opens by itself is the Welcome page, once, when the
  extension is installed.
- A chosen save folder never falls back to Downloads. Downloads is the destination only when no
  folder is chosen.
- A session, the last capture and a card token belong to a tab **and a document**
  (`sender.documentId`), so the next page of the same tab cannot use them.
- Anything that needs a user click, such as the folder picker or the folder permission prompt,
  runs in an extension page and starts in the first statement of the click handler.

## 2. Contexts

| Context | Files | Lifetime | Holds |
|---|---|---|---|
| Service worker (ES module) | `src/sw/*` | Wakes for an event and stops when idle. | Nothing that must survive a restart. |
| Page scripts (classic scripts, isolated world) | `src/page/*` | From the start of a capture to the close of its toast. For the card of the last capture: from the shortcut to the close of the card. | The agent state, the overlay, the style jar, the toast, the card, the tray state. |
| Offscreen document (ES module) | `src/offscreen/*`, `src/render/*` | From the first capture until no session and no last capture remain. | The sessions (PNG slices and seam data), the last capture (tiles, full image, thumbnail), the shelf tokens. |
| Capture page (ES module) | `src/result/*` | While its tab or window is open. The user opens it with **Open** or **Desktop app** on the toast or the card, or with **Save** when a folder needs a click. | The tiles and the full image of the last capture, and the tray state. |
| Settings page (ES module) | `src/options/*`, `src/ui/*` | While its tab is open. It also shows the Welcome page. | The form values. The folder handle is in IndexedDB. |

The page agent is the script `agent.js`. It drives a capture inside the page. The word "agent" in
this document always means this script.

The page scripts are injected in this order: `page-lib.js`, `ui-kit.js`, `overlay.js`, `toast.js`,
`shelf.js`, `agent.js`.

## 3. Data flow

```text
            Toolbar click, start shortcut or Paste last capture shortcut
            (user gesture: the browser grants activeTab)
                            |
                            v
 +------------------------+  1 inject   +----------------------------+
 |  Service worker        |------------>|  Page (isolated world)     |
 |  src/sw/*              |             |  page-lib, ui-kit,         |
 |  no session state      |<------------|  overlay, toast, shelf,    |
 +------------------------+  2 page/*   |  agent                     |
      |      ^                messages   +----------------------------+
      |      |
      | 3 captureVisibleTab,    5 sw/download (blob URLs)
      |   offscreen/add-frame,        |
      |   offscreen/finalize          |
      v                               |
 +----------------------------------------+      +-------------------------+
 |  Offscreen document                    |----->|  Folder that the user   |
 |  src/offscreen/*, src/render/*         |  4   |  chose (File System     |
 |  slices, last capture, shelf tokens    |      |  Access), or Downloads  |
 +----------------------------------------+      +-------------------------+
```

Steps of one capture:

1. The user starts the capture. The service worker injects the page scripts into the top frame.
2. The agent in the page selects the area and sends `page/*` messages.
3. For each frame, the service worker captures the tab. It sends the image to the offscreen
   document. The offscreen document crops it, checks the seam and stores the slice.
4. When the user finishes, the offscreen document builds the full image, the tiles and the
   thumbnail. It frees the slices and keeps the outputs as the last capture. It saves files only
   when `autoSave` is on.
5. The page gets a summary and shows the toast. Tile 0 goes to the clipboard.
6. The user clicks a number on the toast to copy another tile, or pastes, and the toast copies the
   next tile. The user can press **Save**, which saves the last capture.
7. The user can open the card in any browser tab (Alt+Shift+V) and copy the tiles of the last
   capture one at a time, or open the capture page or its small window from the toast or the card.

One frame in detail:

```text
 agent                  service worker                 offscreen
   |                          |                            |
   | scroll, wait             |                            |
   | free pinned elements     |                            |
   | hide overlay             |                            |
   |-- page/capture-frame --->|                            |
   |                          | tab is active?             |
   |                          | captureVisibleTab          |
   |                          | tab is still active?       |
   |                          |-- offscreen/add-frame ---->|
   |                          |                            | decode, crop
   |                          |                            | seam check, store
   |                          |<-- IntakeResult -----------|
   |<-- PageIntake -----------|                            |
   | show overlay             |                            |
```

The agent never receives image data during a capture. The `PageIntake` has numbers and a seam
status only.

## 4. Capture algorithm

### 4.1 Start

1. The service worker refuses a restricted URL. It shows a `!` badge for 4 seconds.
2. The service worker reads the settings. It makes a session ID (a random UUID).
3. It injects three things in the isolated world: the config, the page scripts, and the call
   `agent.start()`. If an agent is already active, the first step leaves the config of the
   running session unchanged. The service worker then stops. `agent.start()` does nothing for a
   malformed config.
4. The agent shows the selection overlay. The user drags a box, or clicks a panel. The panel under
   the pointer gets an outline.
5. The agent finds the scroll target. It clips the box to the visible box of the target and to
   the viewport. If nothing is left, it shows "Select an area inside the page." and starts the
   selection again. It records the window size and the visible box of the target, the layout of the
   session.
6. The agent sends `page/session-open`. The service worker creates the offscreen document when
   it does not exist, and opens the session in it. These two actions are one step under a lock,
   so the idle check cannot close the document in between. The service worker adds the tile size
   tier and the tile detail from the settings, and the document of the page. If the service worker
   refuses the session, the agent shows the error and starts the selection again.
7. The agent captures the first frame. With the setting `autoStart` (on by default), Auto starts
   as soon as that frame is stored. If this capture fails, Auto does not start, and the next step
   captures the first frame again before it scrolls.

The command `insert-capture` (`Alt+Shift+V`) uses the same injection with `config.mode = 'shelf'`.
In this mode, `agent.start()` opens the card of the last capture and nothing else. See section
7.6. The command keeps its id, because a key that the user set for it must stay. Its description is
"Paste the last capture, one screenshot at a time".

### 4.2 Scroll target

1. The agent samples a grid of points inside the box. The step is 80 CSS px. There are at most 12
   points on each axis. At each point it reads the whole stack of elements with
   `document.elementsFromPoint`, also in open shadow roots. It walks up from each hit. It crosses
   shadow roots through `host`.
2. An element is a candidate when it has these two properties:
   - `scrollHeight > clientHeight + 1`
   - computed `overflow-y` is `auto`, `scroll` or `overlay`

   The page itself is a candidate when it scrolls: its content is taller than the viewport, and
   the viewport does not have `overflow: hidden` or `clip`. `<html>` is not a candidate of its
   own. `<body>` is not one when it hands its overflow to the viewport.
3. Each candidate has a visible box. This is its client box (no border, no scrollbars), cut by
   the viewport and by every ancestor that clips it.
4. The share of a candidate is the part of the selected box that its visible box covers.
5. The agent picks the target:
   - Some candidates cover at least half of the selected box. The agent picks the innermost of
     them: the one that does not hold another of these candidates. On a tie, the one that is
     higher on the page wins.
   - No candidate covers half. The agent picks the candidate with the largest share.
   - There is no candidate. The agent uses `document.scrollingElement`.

This is how Spool scrolls the inner panel of a chat app instead of the page.

### 4.3 Coordinates

Each frame has a rectangle `rect` in the viewport. `contentY` is the position of the top edge of
`rect` inside the scroll content.

| Target | Position of a frame in the content |
|---|---|
| Element | `scrollTop + rect.y − box.y` |
| Document | `scrollY + rect.y` |

The formulas give the position of the first frame. Every later frame is placed from the one
before it, by an **anchor** (section 4.4), because the scroll position can lie: a chat that loads
older messages above the view changes the content under a fixed `scrollTop`.

The offscreen document converts the CSS values to device px:

```text
scale = bitmapWidth / viewport.width
sx    = ceil(rect.x × scale − 0.01)                    first device column of the crop
ex    = floor((rect.x + rect.width) × scale + 0.01)    end of the crop
sw    = ex − sx                                        the same for sy, ey, sh
yPx   = round(contentY × scale)
```

The crop rounds inwards. It holds only the device pixels that the rect covers. A device pixel
belongs to the crop when at least 99% of it lies inside the rect. The margin of 0.01 px absorbs
the floating-point error of `scale`. The crop is clamped inside the bitmap, and `sw` and `sh` are
at least 1. The crop depends only on the rect, the viewport and the bitmap size, so every frame of
a session gets the same crop. Rounding the size instead would add a row or a column to the crop
when the size has a fraction of .5 or more.

Example: the area is 600 × 700 CSS px. The display scaling is 150%, so `scale` is 1.5.

- Each slice is 900 × 1,050 px.
- A step scrolls `700 − 80 = 620` CSS px. The overlap setting is 80 px in this example (the default is 160 px).
- The second slice starts at `yPx = round(620 × 1.5) = 930`.
- The two slices share `1,050 − 930 = 120` rows. This equals 80 CSS px.

Spool uses how far the content moved after the scroll. It does not use the requested distance. A
page that stops early or scrolls less gives the right `contentY`.

### 4.4 Anchors

An **anchor** is an element of the content (not the target, not `body`, not a fixed or sticky
element, not part of Spool). Before each frame, `pickAnchors` takes up to three of them, from 15
sample points in the band of the area that stays on screen after the next step. It prefers an
element that is shorter than the area, because the top of a tall wrapper moves when content above
it changes. It stores the top of each anchor's box with the frame.

`anchorShift` says how far the content moved since the anchors were picked. It is the median of
`top then − top now` over the anchors that are still in the document and still have a box. It is
`null` when none is left, for example in a list that renders its items again. Then Spool uses the
`scrollTop` difference.

This is why scroll anchoring does no harm. When the browser changes `scrollTop` to keep the content
where it was, the anchors did not move, so the shift is 0.

Each stored frame is the reference of the next one: its position in the content, its `scrollTop` and
its anchors. The first frame has `contentY` from the formulas of section 4.3, minus the lowest value
of the scroll range: its place in the range. Every later frame has the `contentY` of the reference
plus the shift since the reference. Only the differences between the frames count, so content that
loads above while Auto goes up simply gets a negative `contentY`.

The range of a target is not always `0 .. scrollHeight − clientHeight`. A chat that opens at the
newest message often uses `flex-direction: column-reverse`, where `scrollTop` is 0 at the bottom and
negative above it. `scrollRange` reads the real range.

### 4.5 One step

1. If the last frame is not stored (its capture failed), capture it first (section 4.6). At the
   start, this is the first frame. If this capture fails again, the step ends and the page stays
   where it is.
2. **Resync.** If the content is not where the last frame was taken (the user turned the wheel, a
   key moved it), scroll back by the difference, wait like for a step, and go on from there. The
   difference is measured with the anchors.
3. Read `before = scrollTop`.
4. Scroll by `±(rect.height − overlapCss)`. The distance is at least 8 px. Up stops at the lowest
   `scrollTop` of the range. The scroll is instant. It ignores `scroll-behavior`.
5. Wait for two animation frames. Then wait `settleMs`.
6. Measure how far the content moved. If it moved less than 0.5 px, the area reached the end. A
   step down shows "End of panel". A step up shows "Reached the top." Auto stops that direction.
7. Capture the frame (section 4.6).
8. Update the status with the numbers from the `PageIntake`.

Each frame has a number, `seq`. The first frame has `seq` 0. The agent counts only the frames that
got an `ok` reply. A frame that fails gets no number. The agent sends the next frame with the same
`seq`. This includes a frame that fails with `E_TAB_NOT_VISIBLE`.

A failed frame is captured again before the next scroll. This holds for a manual step and for
Auto. A failed capture therefore never leaves a gap in the image.

### 4.6 One capture

1. Compare the window size and the visible box of the target with the layout of the session. When
   the window or the box changed size by more than 1 CSS px, or the area no longer fits the window,
   send nothing, stop Auto and show "The window or the panel changed size. Finish now to keep what
   you have, or cancel and start again." A box that only moved (a header collapsed on the first
   scroll) is followed while at most one frame is stored: the agent drops that frame, moves the
   area with the box and takes the first frame again.
2. If "Hide bars and buttons that float over the page" is on, hide what is painted over the area,
   from the first frame on. A style jar records the old values.
   - An **overlay** is an element that is painted over the area and is neither inside the target
     nor an ancestor of it. It does not matter how the page places it: an absolutely positioned chat
     composer, its fade, a round "scroll down" button and a fixed header are all overlays. It gets
     `transition-property: none`, `visibility: hidden` and `opacity: 0`. It would repeat in every
     frame, or cover the content.
   - A **fixed** element inside the target is hidden the same way.
   - A **sticky** element that sticks (a `top` or `bottom` that is not `auto`) gets those insets set
     to `auto`. It stops sticking, keeps its space and stays a positioned element, so its absolutely
     positioned children stay inside it. It appears once, at its natural place, for example a header
     at the top or a date divider between its messages. Spool never hides a sticky element, because
     that would leave a gap.
   - Spool never changes the scroll target, an ancestor of the scroll target (for example a fixed
     wrapper around the scrolled panel), the overlay of Spool, `html` or `body`.
   - At the start of the session, the target and `<html>` get `scroll-behavior: auto`, and
     `scrollbar-width: none` unless their scrollbar takes room beside the content (a classic
     scrollbar on Windows). Hiding that one would widen the content after the area was measured.
3. Take the anchors and read the `contentY`. Hide the overlay of Spool. Wait for two animation
   frames.
4. Send `page/capture-frame` with the frame metadata.
5. The service worker registers a temporary `tabs.onActivated` listener. It checks that the tab is
   the active tab of its window. It calls `captureVisibleTab` through a queue. The queue spaces
   the calls 550 ms apart and retries two transient errors a bounded number of times: the quota
   error, and `image readback failed` (Chrome has no frame of the tab yet, as on a page that has
   just loaded). Before every attempt the queue runs the active-tab check and the switch count again.
   After the call it checks the active tab again and removes the listener. Then it sends the image to the offscreen document.
   A tab switch at any time in this span fails the call with `E_TAB_NOT_VISIBLE`, and the image
   goes no further.
6. Show the overlay of Spool again. **Check the frame.** The capture comes up to 0.6 s after the
   position was read. When the window or the box changed, or the anchors of the frame moved by more
   than 1 CSS px meanwhile, the content may not be where the `contentY` says. The agent sends
   `page/drop-frame` for that frame and captures the position again, at most twice. After the second
   retake, or when the drop is refused, the frame stays and the warning "The page keeps moving.
   Spool could not verify this step." shows.
7. The page keeps the changed elements changed until the capture ends.

The overlay of Spool hides inside its closed shadow root. The host element has no attribute that
shows the state. A page script cannot see the moment of a capture in the host element.

The agent finds what is painted over the area in two ways:

1. A hit test, before every frame. It samples a grid of points in the area (32 CSS px apart, at most
   24 × 24) with `elementsFromPoint`, in open shadow roots too. At each point, the elements above
   the target in the stack that are outside it are overlays, and so are their ancestors up to the
   first ancestor of the target. Spool takes the outermost one, so it hides the whole branch, also a
   wrapper that takes no pointer events or has no box of its own.
2. A full scan, once for each capture. The agent walks the whole document and its open shadow
   roots (at most 50,000 elements). It keeps every fixed and sticky element, and every absolutely
   positioned element outside the target that takes no pointer events, such as a fade above a chat
   composer. Before each frame, it checks only these candidates again: does the box meet the area,
   and what kind is it now. An absolute candidate is an overlay unless it comes before the target
   in the tree or has a negative `z-index` (then it is painted under the target, like a
   background). The scan does not find an element that is created later and takes no pointer
   events. Only the hit test can find it.

The capture queue runs one capture at a time. It starts each call at least 550 ms after the
start of the previous call. Chrome allows 2 calls each second. If Chrome reports the quota error,
the queue waits 600 ms and tries again. It tries at most 3 more times.

### 4.7 Stop rules

| Rule | Result |
|---|---|
| The scroll does not move | End of the content in that direction. Auto goes the other way, or stops. |
| Covered height is at least `maxHeightCss` | "Reached the length limit (N px). Finish, or raise it in Settings." The agent takes no more steps. |
| Three frames in a row are duplicates | Auto stops. "No new content found." |
| The tab is not visible | Auto pauses. "Go back to this tab to continue." |
| A step fails | Auto stops. The control bar shows the message. |
| The window or the panel changed size | No frame. Auto stops. The control bar shows the message. |
| The user presses Finish or Cancel while Auto runs | Auto finishes the current step. Then it ends. |
| The user presses Auto again | Auto finishes the current step. Then it stops. |

Auto goes both ways. It goes back to the frame that is lowest in the content and steps down to the
end of the content, then, when the frame that is highest in the content was not at the top of the
range when it was taken, it goes back to that frame and steps up to the top. A start at the bottom
(a chat that opens at the newest message) makes the way down end at once. A start at the top has no
way up. Each way starts from the stored frame at its own end, so manual steps in between do not make
Auto walk over stored rows (three duplicates would stop it). Once a step down reached the end, Auto
pressed again (after Stop, a tab switch, or manual steps) goes only up, from the highest frame, while
there is content above it. A frame stored below all the others means the end moved, and the next
Auto goes down first again. The covered height is the
height between the top of the highest stored frame and the bottom of the lowest stored frame. A
duplicate frame (a stored slice has the same place and height) is not stored, so it does not count
toward the covered height.

The agent runs one step at a time. It ignores a step command while another step runs. A manual
step, the first capture and the finish set the busy flag: the overlay turns the step buttons off. Auto
does not set it, so the user can press Auto again to turn it off. The finish button and Cancel stay
active. Once the finish starts, Cancel is off.

### 4.8 Limits that protect the capture

A page can jump its own scroll position, for example with a script or a virtual list. The
offscreen store has these limits. They do not depend on the page or on the settings.

| Limit | Value | Result |
|---|---|---|
| Jump limit | A new slice must overlap or touch the rows that the session covers. | Else `E_CAPTURE_FAILED`: "The page moved too far. Finish now to keep what you have." |
| Bytes of one capture | 512 MiB of PNG data (`SESSION_MAX_BYTES`) | `E_SESSION_TOO_LARGE`. |
| Bytes of all captures | 1 GiB, with the last capture (`TOTAL_MAX_BYTES`) | The store drops the last capture first. Then `E_SESSION_TOO_LARGE`. |
| Height of the image | 300,000 px (`MAX_TOTAL_HEIGHT_PX`) | `E_SESSION_TOO_LARGE`. |
| Page zoom | The scale and the crop width of each frame must match the first frame. | `E_CAPTURE_FAILED`: "Page zoom changed. Finish now to keep what you have." |

The jump limit makes a gap impossible. Every stored slice overlaps or touches the rows that were
covered before it. So Spool has no gap warning.

## 5. Seam check

The scroll positions give the expected place of each slice. The real place can differ by a few
rows. A page can load content late, animate, or round a scroll. The seam check finds the real
place.

### 5.1 Signature

`rowSignature` turns a slice into a small luminance image. It has one value for each row and each
column bin. A slice has at most 128 bins.

```text
luminance = (77 R + 150 G + 29 B) >> 8
value     = mean luminance of the pixels of one row inside one bin
```

The offscreen document builds the signature when it crops the frame. It keeps the signature with
the slice. It does not need the pixels again.

### 5.2 Match

Spool compares these slices:

- For a frame that moves down, Spool compares the new slice with the overlapping slice above it.
- For a frame that moves up, it compares the new slice with the overlapping slice below it.
- If only the other side overlaps, it uses that side and swaps the roles.

`matchSeam` gets the signatures of an upper and a lower slice. `expectedOffset` is the number of
rows from the top of the upper slice to the top of the lower slice.

Spool tries each shift `d` from `−maxShift` to `+maxShift`. For each shift, it compares two
groups of rows. The first group is the rows of the upper slice from `expectedOffset + d`. The second
group is the rows of the lower slice from row 0. Spool skips a shift that has fewer than
`minOverlap` rows.

`meanDiff` is the mean absolute difference between the two groups of values. It is a number from 0
to 255. The row difference of one row is the mean absolute difference of the values of that row
alone.

| Constant | Value | Meaning |
|---|---|---|
| `threshold` | 3 | Largest `meanDiff` that still counts as a match. |
| `maxRowDiff` | 24 | Largest row difference that any single row of the overlap may have. |
| `minOverlapRows` | 16 | Fewest rows that one comparison may use. |
| `maxShiftRows` | 256 | Largest absolute value of `d`, in device px. |
| `flatStdDev` | 2 | An overlap with a smaller standard deviation is flat. |

A shift is acceptable when its `meanDiff` is at most `threshold` and no row of its overlap has a
row difference above `maxRowDiff`. The row rule makes the check stricter. A mostly blank overlap
can pass the mean rule when a few rows are completely different. For example, 2 rows that differ
by 200 in 300 rows give a mean of about 1.3. Such rows show that the two slices do not show the
same content.
Two captures of the same content differ by a few levels in a row, because of anti-aliasing or a
blinking caret. A text row against other content differs by far more (about 120 in the unit
tests). The limit 24 is about 10% of the range. It lies above the noise and well below a real
mismatch.

The decision order is:

1. The overlap at `d = 0` is flat. The status is `ambiguous`.
2. The shift `d = 0` is acceptable. The status is `exact`.
3. Another shift `d` is acceptable, and its overlap is not flat. The one with the smallest
   `meanDiff` wins. Ties go to the smallest `|d|`, then to the positive shift. The status is
   `corrected`.
4. No shift is acceptable. The status is `unmatched`.

### 5.3 Result

| Status | Meaning | What Spool does |
|---|---|---|
| `first` | First slice of the session. | Stores it. |
| `exact` | The slices match at the expected place. | Stores the slice at `yPx`. |
| `corrected` | The slices match at a shift `d`. | Stores the slice at `yPx + d`. |
| `ambiguous` | The overlap is blank. A blank area matches any other blank area. | Stores the slice at `yPx`. Adds a warning. |
| `unmatched` | No shift is acceptable, or no stored slice overlaps the new slice. | Stores the slice at `yPx`. Adds a warning. |
| `duplicate` | A stored slice has the same place (within 1 px) and the same height. | Does not store it. Reports index −1. |

Each capture lists the steps whose seam Spool could not verify, in plain text: "Spool could not
verify 1 seam, near step 3. Check that area." The summary of the capture carries the warnings, and
the capture page shows them.

## 6. Assembly and tiling

### 6.1 Assembly

`planAssembly` gets the slices sorted by `yPx`. It returns a list of pieces. A piece copies rows of
one slice to a place in the image.

For two neighbours A (upper) and B (lower) that overlap, the cut is in the middle of the overlap:

```text
cut = B.yPx + floor((A.yPx + A.heightPx − B.yPx) / 2)
```

A gives the rows above `cut`. B gives the rows from `cut`. A slice that other slices fully cover
gives no piece.

Example: A starts at 0 and has 900 rows. B starts at 780 and has 900 rows. The overlap has 120
rows.

| Value | Result |
|---|---|
| `cut` | `780 + floor((900 − 780) / 2) = 840` |
| Piece of A | `srcY` 0, `dstY` 0, 840 rows |
| Piece of B | `srcY` 60, `dstY` 840, 840 rows |
| `totalHeight` | `max(0 + 900, 780 + 900) − 0 = 1,680` |

`totalHeight` is `max(yPx + heightPx) − min(yPx)`. The jump limit (section 4.8) keeps the slices
in one stretch, so a capture has no gap. The library still allows a gap. The renderer paints the
rows that no piece covers white, in the tiles and in the full image.

### 6.2 Tile geometry

A tile fits a tier when its long edge and its patch count are inside the limits. A patch is a
square of `PATCH_PX = 28` px.

```text
scale          = min(1, maxLongEdgePx / widthPx)
outWidth       = round(widthPx × scale)
patchColumns   = ceil(outWidth / 28)
tileHeightOut  = min(maxLongEdgePx, floor(maxPatches / patchColumns) × 28)
tileHeightSrc  = floor(tileHeightOut / scale)
```

| Tier | `maxLongEdgePx` | `maxPatches` |
|---|---|---|
| High resolution | 2,576 | 4,784 |
| Standard | 1,568 | 1,568 |

Examples for the high resolution tier:

| `widthPx` | `outWidth` | `tileHeightOut` | Patches |
|---|---|---|---|
| 1,200 | 1,200 | 2,576 | 43 × 92 = 3,956 |
| 1,500 | 1,500 | 2,464 | 54 × 88 = 4,752 |
| 1,920 | 1,920 | 1,932 | 69 × 69 = 4,761 |
| 2,400 | 2,400 | 1,540 | 86 × 55 = 4,730 |
| 3,000 | 2,576 (`scale` 0.8587) | 1,456 | 92 × 52 = 4,784 |

For a width of 3,000 px, `tileHeightSrc = floor(1,456 / 0.8587) = 1,695` rows.

**Detail.** The setting `tileDetail` changes the width that a capture is cut at.

- `'full'`: the geometry above, at device px.
- `'compact'` (the default): a capture that needs **more than one tile** at device px is cut at one
  image pixel for each CSS pixel. The output width is `round(widthPx / cssScale)` (at most the long
  edge), where `cssScale` is the display scaling of the capture (`SessionManifest.scale`, the ratio
  of device px to CSS px). The tile height follows from that width by the same formulas, so each
  tile covers `cssScale` times more source rows. A capture that fits one tile at device px keeps
  device px and is never scaled, so a short capture loses nothing.

Example: an area of 1,500 × 12,000 CSS px on a 150% display is 2,250 × 18,000 px. At full detail the
tiles are 1,652 rows high, and the capture needs 12 tiles. At compact detail the output width is
1,500, the tiles are 2,464 output rows (3,696 source rows) high, and the capture needs 5 tiles.

### 6.3 Tile plan

`planCaptureTiles` cuts the full image from top to bottom. It is the only planner of a capture, and
only the offscreen document calls it. Two tiles share `TILE_OVERLAP_PX = 56` rows in output px. This
is two patches. `planTiles` is the old fixed-step plan. Only tests and one invariant use it.

```text
overlapSrc = round(56 / scale)
```

1. **Count.** One tile when the image fits in `tileHeightSrc`. Otherwise
   `n = ceil((heightPx − overlapSrc) / (tileHeightSrc − overlapSrc))`. This is the count of the old
   plan, and row data never changes it, so the count shown during the capture is the final one.
2. **Balanced heights.** The `n` tiles share `heightPx + (n − 1) × overlapSrc` rows as evenly as
   whole rows allow. There is no sliver at the end. Each tile starts exactly `overlapSrc` rows above
   the end of the one before. The first starts at 0, and the last ends at `heightPx`.
3. **Cuts in blank rows.** When the build measured which rows of the full image are blank, each cut
   (the row where a tile ends) may move up to 12% of a tile height, to a blank run of at least 8 CSS
   px. The cuts are chosen over the whole plan, so that the most cuts are clean. A cut with no
   blank place nearby stays where it was. This keeps a cut out of a line of text where the capture
   allows it.

Every source row is in at least one tile. Each tile fits its tier, so it is never resized.

Example: the image is 1,200 × 12,000 px, high resolution tier, device px. `scale` is 1, `tileHeightSrc`
is 2,576, and `overlapSrc` is 56. The count is `ceil(11,944 / 2,520) = 5`. The five tiles are
2,445 rows high (the last one 2,444), starting at 0, 2,389, 4,778, 7,167 and 9,556. The old plan gave four
tiles of 2,576 rows and one of 1,920.

Example: the image is 3,000 × 6,000 px, high resolution tier. `scale` is 0.8587 and `overlapSrc` is
65. Spool draws the source rows of a tile 1:1 on an `OffscreenCanvas`. It then scales the finished
rows one time to `outWidth` × `outHeight` with high quality smoothing. This gives no seam at the
border of two pieces.

### 6.4 Full image and thumbnail

The offscreen document builds all outputs when the user finishes. The capture page and the card do
not build anything. The order matters, because the plan needs data from the full image:

1. **The full image first.** The renderer builds it as a PNG, and the same pass over the slices
   measures which rows are blank (`createRowInkMeter`: a row is blank when it is one flat colour
   within two luminance levels, or when no pixel differs from the pixel above it by more than six
   levels). The slices are decoded once for both. A failed pass gives no row data, and the cuts stay
   balanced. A capture of one tile needs no row pass.
2. **The tile plan** from the row data.
3. **The tiles,** one by one. The renderer decodes at most 2 slices at the same time.
4. **The thumbnail:** the top of the image, at most 320 × 480 px, never scaled up.
5. A capture with one tile that Spool does not scale gives one image. The tile and the full image
   are then the same `Blob`.

If the full image fails, the tiles stay usable, and the summary has a warning. A capture of one tile
that is the full image cannot fail this way: its finalize fails.

The full image does not use one canvas of the full height. Steps:

1. Split the image into groups of at most 512 rows.
2. For each group, paint the pieces on a white canvas. Read the pixels.
3. Give the rows to the PNG encoder (and to the blank-row meter).

The encoder writes an 8-bit RGB PNG. It drops the alpha channel. For each row, it picks the
filter (None, Sub, Up or Paeth) with the smallest sum of absolute values. It compresses the rows
with `CompressionStream('deflate')`. The encoder does not keep a buffer of the full image.

## 7. Post-capture flow

This section describes what happens after the user finishes. [contracts.md](contracts.md) section 7
has the exact messages. [browser-behavior.md](browser-behavior.md) has the browser facts behind
each decision.

Spool copies first. Finishing writes no file. It puts AI screenshot 1 on the clipboard and leaves
the **tray** on screen: a row of numbered buttons, one for each AI screenshot. The user pastes,
clicks a number, or lets the tray load the next one. Saving is a separate, explicit step.

### 7.1 Finish and the clipboard

1. The user presses `Enter` or clicks the finish button. Both are trusted events. The button is
   **Copy** with the defaults. It is **Copy & save** with `autoSave` on, **Save** with `autoSave` on
   and `copyOnDone` off, and **Finish** with both off.
2. In the same task, with no `await` before it, the agent calls `navigator.clipboard.write` with a
   `ClipboardItem` that holds a promise of the PNG. The promise waits for `page/finish`, then sends
   `page/get-tile` for tile 0 (AI screenshot 1) and decodes it. The browser accepts the write at
   once, because the user gesture is still active, and the bytes can arrive a few seconds later.
   With `copyOnDone` off the agent does not write and does not ask for the image.
3. The service worker sends `offscreen/finalize`. The offscreen document builds the outputs
   (section 7.2) and saves the files only when `autoSave` is on (section 7.3). The worker replies
   with a `FinishSummary`.
4. The agent restores the page, removes the overlay and shows the toast (section 7.5). The toast
   says "Copying…" while the write runs.
5. When the page write fails or the API is missing, the agent sends `page/clipboard-fallback` with
   `item: 0`. The service worker writes tile 0 with `navigator.clipboard` in the worker. This needs
   the permission `clipboardWrite`, and it works with no focus and no gesture. The reply
   `{ copied }` is the final state.

The clipboard rule: finish puts tile 0 on the clipboard. For a capture that fits one image, tile 0
is the image, and the full image and the one AI screenshot are the same picture. After that, the user
decides. A number copies that tile. **Copy full image** copies the full image. Paste-to-advance copies
the next tile after an image paste. The full image never goes on the clipboard without the user's
click. The clipboard holds one image at a time, so a long capture is pasted one screenshot at a time.

Two limits stop a copy:

- An image over 40 MiB (`MAX_TRANSFER_BYTES`) cannot travel in a runtime message. Chrome stops a
  message at 64 MiB, and base64 adds a third. The copy fails with "This image is too large to copy.
  Use the AI screenshots." The same limit applies to every `pngBase64`. A tile is always far below it.
- A full image whose decoded size (`width × height × 4`) passes 256 MiB
  (`MAX_CLIPBOARD_BITMAP_BYTES`) is not offered for copying at all (no **Copy full image**). The
  browser decodes it in the renderer of the page that writes it, and a tab crashed from 70,000 px
  high at 1,500 px wide in a test. The tiles and the saved files are unchanged.

When the browser refuses the page write (a page with `Permissions-Policy: clipboard-write=()`, or no
clipboard API on an `http:` page), the worker writes the item. If the worker cannot either, the tray
says "This page blocks copying. Open the capture page and copy there." Every part of the tray works
when the answer of the worker is always "not copied".

### 7.2 Finalize

`offscreen/finalize` runs in the offscreen document. One finalize runs at a time.

1. Check that the session exists and belongs to the tab and to the document. A second finish for
   the same session returns the summary again and builds nothing.
2. Finish the session. Frames in progress end first. Drop the old last capture.
3. Plan the assembly. Build the full image, with the blank-row pass, then plan the tiles, then
   build the tiles and the thumbnail (section 6.4).
4. Free the slices. Keep the outputs as the last capture, bound to the document of the session.
5. Save the files when `autoSave` is on (section 7.3). Otherwise `save` is "Not saved".
6. Reply with the `FinishSummary`: the title, the host name of the page, the size, the tile count
   and the tile plan, the thumbnail, the save result and the warnings.

If step 3 fails, the reply is `E_INTERNAL`: "Could not build the images. Try again." The session
stays finished for 15 minutes, so the user can try again. A save failure never fails the finalize.
It sets `save.error`.

### 7.3 Saving

Nothing is written unless one of three things happens: `autoSave` is on and a capture finishes, the
user presses **Save** on the toast (`page/save`), or the user saves on the capture page
(`offscreen/last-save`). The rules are the same for all three:

1. **A folder is chosen.** The offscreen document reads the folder handle and the sub path from
   IndexedDB, and checks the permission with `queryPermission`. When the state is `granted`, it
   makes each folder of the sub path that is missing and writes the files there. It never asks for
   the permission: only a click on an extension page can ask.
   - Not granted: it writes nothing and returns `needsPermission: true`.
   - The folder is gone: it writes nothing and returns `folderMissing: true`.
   - A write stops half way: the files already written stay, and the result says how many are
     missing. A failed write removes the empty file that `getFileHandle` made first.
   - **It never falls back to Downloads.** The capture stays in memory (section 7.8), and one click
     on the capture page asks for the permission and then saves.
   - The folder store cannot be read (IndexedDB failed): it writes nothing and returns an error. A
     folder may be chosen, so "could not read" is never taken for "no folder".
2. **No folder is chosen.** `chrome.downloads`, through the service worker. The offscreen document
   makes `blob:` URLs and sends them with `sw/download`. The worker starts each file with
   `conflictAction: 'uniquify'` and `saveAs: false`. The path is relative to Downloads and starts
   with the folder name from the settings (`Spool` by default). No file bytes travel in a message.

`page/save` is the **Save** of the toast. The worker saves when it can. When the folder needs a click,
it opens the capture page with `#<sessionId>&save` next to the tab, and the toast says so. The
summary keeps the latest result of a save of every file. A second request does not answer from it:
the saver runs again and checks the files (below), because the user may have deleted them. A request
while a save runs joins it. A save of one item (a tile, or the full image) does not change it.

**Why a click on the capture page.** The browser never lets an extension write outside Downloads
without one user pick, and a lasting permission to a picked folder is not certain: it ends when the
last Spool page closes, unless the user chooses "Allow on every visit", and nobody has seen that
prompt appear for an extension. So Spool does not rely on it. The grant is asked for in a click, at
the moment it is needed, and the capture waits in memory.

**Why the default folder is a sub folder of the picked one.** **Choose a folder** in Settings opens the
picker in Pictures, makes `Screenshots` inside the picked folder, and stores the picked handle with
the sub path `['Screenshots']`. One grant then covers the whole picked tree, the label is honest,
and a deleted `Screenshots` is made again at the next save. Spool writes only inside the sub path.
A pick that is already named `Screenshots` is used as it is.

Layout, with `base = Spool <YYYY-MM-DD HH.mm.ss> <title>`. The time is the start of the capture, and
the title is cleaned and cut to 48 characters:

| Capture | Files |
|---|---|
| More than one tile, or one scaled tile | `<base>.png` (the full image) and `Spool for AI/<base>/screenshot-NN-of-MM.png` |
| One tile that is the image 1:1 | `<base>.png`: the full image, or the tile when only tiles are on. Never both. |

The settings `saveTiles` and `saveFull` are never both off. A name that exists is not replaced. The
folder writer adds ` (2)`, ` (3)` to `<base>`, and the downloads API does the same with `uniquify`.
The saves of one capture are one set: the saver remembers, for the last few captures, the place, the
base name and the files that are written, and screenshots saved one at a time go into one capture
folder. Memory never stands in for the files. In the chosen folder each remembered file is checked
before a later save, and one that the user deleted is written again under its name; so a retry after
a save that stopped part-way writes only the files that failed, and a save when every file is still
there writes nothing. Downloads cannot be checked (the `exists` flag of the downloads API may be out
of date), so a save of every file downloads them all again, and Chrome names a copy of a file that is
still there " (1)"; only a retry right after a save that stopped part-way downloads just the files
that failed. A file that this capture did not write is never replaced: the save then starts a new
set under a free name.
If Chrome refuses the first download (for example "Invalid filename"), Spool tries the whole set once
more with a `base` without the title. The file name cleaner is idempotent, because the download check
compares a name with its own cleaned form.

Why blob URLs: the offscreen document can make them and the service worker can use them. A data
URL needs the bytes in a message and a copy in the worker.

### 7.4 First run

`runtime.onInstalled` with the reason `install` opens `options.html#welcome`. An update, a reload or
a browser update opens nothing. In settings that version 1 wrote (they have none of the keys that
version 2 added), the old defaults (overlap 80, maximum length 40,000) read as the new defaults; any
other stored value stays. This happens at every read and writes nothing, so a device still on
version 1 that saves through sync later is read right again, and an 80 chosen in version 2 (stored
with the new keys) stays.
The Settings page saves only the values that changed in its form and follows the storage while it
is open, so a switch turned on the capture page meanwhile is not undone. The Welcome page shows three steps (start with the key and choose
the area, press the finish button, paste), then "For the rest, press Alt+Shift+V there, click 1, then
paste once per screenshot", a note that Ctrl+Shift+V pastes text only, and one quiet line that leads to
the folder setting in Settings. It asks for no folder, and says nothing that the browser has not
confirmed. Spool has no save question, no counters and no teaching toast: the toast of a long
capture always stays until the user closes it.

### 7.5 The tray and the toast

The tray (`ui.createTray` in `ui-kit.js`) is the part that the toast and the card share. The capture
page has its own model of the same behaviour (`src/result/tray-model.js`), because it is an
extension page and not a page script.

- **A button for each AI screenshot,** with a state that stays for the life of the card: not
  copied, copying, on the clipboard, pasted (after a paste that the tray saw) or copied (where it
  can see none), or failed with a reason. Only one is on the clipboard.
- **One clipboard queue.** A click calls `clipboard.write` at once, with a promise of
  `page/get-tile`. A newer request takes the place of an older one that has not written yet, so the
  clipboard holds what the card shows. The requests to the worker's fallback go one at a time,
  because a write that the worker makes cannot be stopped.
- **Reasons.** The tray says why a copy failed, in one sentence: the capture expired, a newer
  capture replaced it, the page blocks copying, the image is too large, or "Could not copy
  screenshot 3. Try again."
- **Paste-to-advance** (the setting `pasteAdvance`). A listener on `window` for `paste`, in the
  capture phase, acts only on a trusted event. When the event holds an image and no text, and a
  button of this tray is on the clipboard, the tray marks that button as pasted. 250 ms later, never
  inside the paste, it puts the next screenshot on the clipboard. It reads `clipboardData.types`
  and nothing else of the event. It never reads the clipboard, never stops the paste and never makes
  a paste event. A paste of text, a copy or a cut pauses it. After screenshot 20 it waits for the
  user to send the message, because most chats accept 20 images in one.

The **toast** (`toast.js`) is the tray in the captured tab. A short capture shows the thumbnail,
"Copied", the size, **Save**, **Open** and a reminder to paste. It hides after 6 seconds, and hover,
focus and a running request hold it. A long capture never hides by itself: the user pastes, comes
back and clicks the next number. It shows what is on the clipboard, the route ("Paste it, then
click 2 for the next one. In another tab: press Alt+Shift+V, click 1, then paste once per screenshot."), one
numbered button for each screenshot, **Save**, **Open**, **Desktop app** and the link **Copy full
image**. **Show in folder** shows for a save in Downloads, because the browser cannot reveal a folder
that the user picked. It reveals the file whose download ID the service worker kept in
`chrome.storage.session`. It does not search by folder name, because an unrelated folder can have
the same name. It closes with its close button, with `Esc` while the pointer is over it or the focus
is inside it (in every other case the page gets `Esc`), or when a new capture starts.

The toast has no guard against a cover, because it only offers the capture that its own page just made.

### 7.6 The card in another tab

The card (`shelf.js`) is the tray in any tab. The user presses Alt+Shift+V in a tab, and the worker
injects the page scripts with `config.mode = 'shelf'`.

1. The worker checks that no agent is active in the tab. If one is, it shows the `!` badge and the
   title "Finish or cancel the capture in this tab first."
2. The worker makes a token with `crypto.randomUUID()`. It registers the token with the offscreen
   document for this tab, this document and the last capture, and then installs the config that
   holds it.
3. The card asks `page/shelf-info`. It shows what it needs and no more: the count, the size, the age,
   the host name of the captured page, the thumbnail. It names both ends in every state: "5 AI
   screenshots from github.com · 4 min ago" and "Into chat.example.com". A page with no host name
   (a `blob:` or a local page) says "Into this page (no web address)".
4. The card puts nothing on the clipboard when it opens. It says "Click 1 to start." and number 1
   stands out. The first screenshot comes only after the user's own action on the card (a click on
   a number, or Enter or Space on a focused number), which is the consent to share this capture
   with this page. A page could otherwise receive a screenshot from another site without a
   deliberate action of the user.
5. The numbers, **Copy full image**, **Open** and **Desktop app** work as on the toast, with
   `page/shelf-get`, `page/shelf-clipboard-fallback` and `page/shelf-open`. The card writes nothing
   into the page. There is no synthetic paste and no search for a message box. The user pastes with
   their own Ctrl+V, once for each screenshot.

One guard watches the card from the moment it opens (`IntersectionObserver` v2, 400 ms after it
became visible and still). Every action that brings bytes into the page or writes the clipboard asks
the guard first, in the same task: a click on a number, **Copy full image**, each write after a
paste, and the fetch ahead. When the card is new or something covers it, nothing
is fetched and nothing is written, and the card says "Something on this page covers Spool. Click
again in a moment." **Open** and **Desktop app** bring nothing into the page and need no guard. The
card has one size in every state (loading, empty, a capture of 2 or of 60 screenshots, expired),
because a page can find the outline of a card with hit tests, and an outline that followed the
content would tell it whether a capture exists and how long it is.

Token rules: a token belongs to one tab, to one document and to one capture, and ends after 60 minutes
(the lifetime of the capture), when its tab closes, when the offscreen document closes, or when a new
token for the same tab replaces it. At most 8 tokens live at once. A page load in the tab makes a new
document, so the old token cannot be used any more. A token of another tab or document gets
`E_FORBIDDEN_SENDER`. When a newer capture exists, the card says "A newer capture exists. Press
Alt+Shift+V again." and turns its buttons off.

The card works in browser tabs only. Spool cannot inject into a desktop app. For one, the card and
the toast have **Desktop app**.

### 7.7 The capture page and the small window

The capture page opens only when the user asks: **Open** on the toast or the card, **Desktop app**
(on the toast, the card or the capture page: the small window), or **Save** when a folder needs a
click (`#<sessionId>&save`). The hash is
`#<sessionId>[&window][&save]`. The page reads the outputs of the last capture from the offscreen
document and assembles nothing.

- **For AI** has the tray (the numbered buttons, the keys, the switch "Copy the next one when I come
  back"), **Save**, and a grid of the tiles with **Copy** and **Save**.
- **For people** shows the full image with **Copy image** and **Save full image**.
- The **small window** (`&window`, 420 × 560, opened with `chrome.windows.create` as a popup) is the
  tray for apps in which no page script can run: a desktop app, a terminal. The keys `1` to `9` and
  `0` copy that screenshot, Space copies the next one, and `F`, `S` and Esc do the rest. With the
  setting `copyOnFocus`, the next screenshot is copied when the window gets the focus again, which is
  when the user comes back from pasting.
- **Save** is one button with the place in its label ("Save to Pictures › Screenshots" or "Save to
  Downloads"). With a chosen folder, the first step of the click is `requestFolderPermission`, so the
  browser's prompt has its click. Then the page sends `offscreen/last-save`. When the chosen folder
  is gone, the button is **Open Settings**: asking for access to a folder that is gone cannot help.
  The page reads the save target again when it gets the focus back, so a folder chosen in Settings
  meanwhile is the one that Save names and uses.

Opening the page does not drop the last capture.

### 7.8 Lifetime of the last capture

The offscreen document keeps one last capture. It ends when:

- the next capture finishes (`offscreen/finalize` drops it first, with the reason "replaced"),
- 60 minutes pass (`LAST_CAPTURE_TTL_MS`, with the reason "expired"), or
- a new frame needs the memory. The bytes of the last capture count in the 1 GiB limit, and the
  store drops the capture before it refuses a frame.

Reading does not extend the time. The offscreen document remembers why the last four captures ended,
so a tray can say "A newer capture replaced this one." or "This capture has expired. Capture again
with Alt+Shift+S." A capture that the user did not save lives for that long and no longer: nothing
is written to disk to keep it.

While the last capture exists, the service worker does not close the offscreen document. The
outputs are `Blob` objects that the browser owns, like the slices.

## 8. Memory model

| Where | What is in memory | Bound |
|---|---|---|
| Service worker | One frame as a data URL, while it passes it on. | One frame. |
| Offscreen document | The PNG slices and their signatures. One decoded frame while it crops. At most 2 decoded slices and one canvas while it builds the outputs. The last capture (tiles, full image, thumbnail). | 512 MiB of stored PNG data for each session (`SESSION_MAX_BYTES`). 1 GiB for all sessions and the last capture (`TOTAL_MAX_BYTES`). |
| Page scripts | The base64 text of one image while it decodes it. The thumbnail in the toast and the card. The tile that a number copies, while the clipboard write runs. | The thumbnail, and one image at a time. |
| Capture page | The tiles of the last capture, as `Blob` objects, and the full image after the user copied or saved it. | The size of the last capture. |

Rules:

- Slices stay PNG-compressed. This keeps the memory low for a long capture.
- The offscreen document closes each decoded frame and canvas as soon as it does not need them.
- The offscreen document keeps at most 2 decoded slices (`MAX_DECODED_SLICES`). A cache closes the
  least recently used one before it decodes the next.
- The renderer builds one tile, encodes it, and then lets it go.
- Nothing goes to `chrome.storage`, IndexedDB or Cache Storage. IndexedDB holds the folder handle
  only. The saved files are the one place where image data leaves memory, and only when the
  user presses **Save** or has turned on `autoSave`. The clipboard is the other place, and the user
  asked for each write.
- The browser owns `Blob` storage. It can move `Blob` data to a temporary file under memory
  pressure. The extension cannot prevent this. See [threat-model.md](threat-model.md).

Lifetime of a session:

| Event | What happens |
|---|---|
| The user clicks **Cancel** | The agent sends `page/cancel`. The store drops the session. |
| The user finishes before the first frame is stored | Nothing is finished. The agent says "Nothing was captured yet. Scroll once, or Cancel." and the session stays open. |
| The user presses Cancel or Esc while the finish runs | Nothing happens: the button is off. The finish ends, and the toast shows the result. The wait ends by itself after 3 minutes (`FINISH_TIMEOUT_MS`) and the session is ready again. |
| The page unloads (`pagehide`) | The agent sends `page/cancel` on a best-effort basis. It does not send it while it finishes. |
| The tab closes | The service worker sends `offscreen/drop-tab`. It drops the unfinished sessions of the tab and ends the shelf tokens of the tab. |
| An unfinished session gets no open and no frame for 30 minutes (`SESSION_IDLE_MS`) | The store drops the session. This frees the memory of a capture that the user left without finishing or cancelling. |
| The user finishes | The offscreen document finalizes. It frees the slices when the outputs exist. |
| The finalize failed | A timer of 15 minutes (`SESSION_TTL_MS`) keeps the session. The finish button can try again. Then the store drops it. |
| The store has no session left, and no last capture exists | The offscreen document sends `sw/offscreen-idle`. The service worker pings it. It closes the document if it has 0 sessions and no last capture. |

The message `page/cancel` does nothing when the offscreen document or the session does not exist.
It never creates the offscreen document. A repeat is safe.

## 9. Failure handling and state restore

### 9.1 Failures

| Failure | Found by | What the user sees |
|---|---|---|
| Restricted page or injection error | Service worker | A `!` badge for 4 seconds. The button title tells the reason. |
| Capture quota error | Capture queue | A retry after 600 ms, at most 3 times. Then "The browser is limiting screenshots. Wait a moment and try again." |
| The tab is not the active tab, or the user switched tabs during the capture | Service worker (`E_TAB_NOT_VISIBLE`) | Auto pauses. "Go back to this tab to continue." |
| The tab access ended | Service worker | "Spool lost access to this tab. Start a new capture." |
| The page zoom changed | Offscreen document | "Page zoom changed. Finish now to keep what you have." |
| The page moved too far | Offscreen document | "The page moved too far. Finish now to keep what you have." |
| The window or the panel changed size | Agent | The agent sends no frame and stops Auto. "The window or the panel changed size. Finish now to keep what you have, or cancel and start again." |
| The selected area is not inside the page | Agent | "Select an area inside the page." The selection starts again. |
| The service worker refuses the session | Service worker | The message of the error. The selection starts again. |
| Too much image data | Offscreen document (`E_SESSION_TOO_LARGE`) | "This capture is too large. Finish now to keep what you have." |
| A seam that Spool cannot verify | Offscreen document | A warning on the capture page. |
| The session does not exist | Service worker or offscreen document (`E_SESSION_NOT_FOUND`) | "This capture has ended. Start a new capture." |
| The images cannot be built | Offscreen document (`E_INTERNAL`) | "Could not build the images. Try again." The finish button and **Cancel** stay available. |
| The clipboard write fails | Page agent and service worker | The toast says "Not copied", with the reason ("This page blocks copying. Open the capture page and copy there."). The numbers try again, and **Open** and **Desktop app** give another way. |
| The image is over 40 MiB | Service worker (`E_SESSION_TOO_LARGE`) | "This image is too large to copy. Use the AI screenshots." |
| The chosen save folder is not allowed now | Offscreen document | Nothing is written. `save.needsPermission` is set. The toast says "Not saved: <place> needs your permission." (with `autoSave`), or **Save** opens the capture page for one click. Never Downloads. |
| The chosen save folder is gone | Offscreen document | Nothing is written. `save.folderMissing` is set. "Not saved: <place> is missing." The capture page offers **Open Settings**. |
| The folder store cannot be read | Offscreen document | Nothing is written, never Downloads. "Spool could not read where to save. Try again." |
| The save fails | Offscreen document | The summary has `save.error`. The toast says "Could not save the files." |
| The capture was replaced, or expired | Offscreen document (`E_CAPTURE_REPLACED`, `E_CAPTURE_EXPIRED`) | "A newer capture replaced this one." or "This capture has expired. Capture again with Alt+Shift+S." |
| The card token ended | Offscreen document | "This capture has expired here. Press Alt+Shift+V again." or "A newer capture exists. Press Alt+Shift+V again." |
| The card has no capture | Offscreen document | "Nothing to paste yet. Press Alt+Shift+S to spool a page." |
| The capture page link is old, or the capture is gone | Capture page | "This capture is no longer in memory. Start a new capture." |
| The full image cannot be built | Offscreen document | "The full image could not be built. You can still use the AI screenshots." |

A failed step does not end the session. The finish button and **Cancel** stay available. The user can keep
the frames that exist. If the service worker refuses the finish, the session stays open and the
control bar shows the message.

### 9.2 State restore

The page agent changes the page. It scrolls the target, changes the style of sticky and fixed
elements, and shows an overlay. It restores all of this when the session closes. A session closes
in these cases:

- The user finishes and the service worker accepts it.
- The user clicks **Cancel** (not while the finish runs). The agent then sends `page/cancel`.
- The page fires a trusted `pagehide`. The agent sends `page/cancel` on a best-effort basis. It
  does not send it while it finishes. The agent ignores a fake `pagehide` from a page script.
- The extension reloads or updates. A watchdog (every second) finds that the extension context
  is not valid. It closes the session and removes the toast and the card.

The restore steps run in this order:

1. Set the scroll position of the target to the original value.
2. Restore all inline styles with the style jar, in reverse order. The jar stores the old value
   and the old priority of each change once.
3. Remove the overlay and its listeners.

Each step runs on its own. If one step fails, the next step still runs. The close function can run
more than once without a second effect.

### 9.3 Service worker restart

The service worker holds no session state. Every message has the session ID. The service worker
derives the tab from the sender. The offscreen document holds the data. After a restart, the next
message continues the session.

The service worker registers all its listeners at the top level of its script. Chrome wakes the
worker only for listeners that exist when the script first runs. The listeners are
`action.onClicked`, `commands.onCommand`, `runtime.onMessage`, `runtime.onInstalled` and
`tabs.onRemoved`. The handler of `tabs.onRemoved` does nothing when no offscreen document exists,
and it never creates one. There is no listener for a page load: Chrome has no filter for
`tabs.onUpdated`, so it would wake the worker on every load in every tab. A page that unloads makes
the agent send `page/cancel`, and the idle timer of the session store drops a session whose page
died without it.

The listener `tabs.onActivated` is not at the top level. A capture registers it for the time of
one frame. A listener at the top level would wake the worker at each tab switch.

The worker creates, closes and checks the offscreen document one action at a time. It uses a lock
in its memory. `ensureAndSend` creates the document and sends the first message of a session under
one lock. The idle check (`closeIfIdle`) pings the document and closes it only when it holds 0
sessions and no last capture. The idle check cannot run between the creation of the document and
the first message. After a restart, the lock is gone. The call `chrome.runtime.getContexts()` then
tells whether the document exists.

If the offscreen document does not exist, the session is gone. The agent shows the message "This capture has ended. Start a new capture." The page stays as it is
until the user clicks **Cancel**. Spool then restores the page.

## 10. Build, CI and release

There is no build step for the extension. These parts support it:

- `npm run check` runs the policy check, the type check and the unit tests.
- `npm run package` builds `dist/spool-<version>.zip` and its `.sha256` file. The zip is
  reproducible: the entries are sorted, the time stamp is fixed, and the same input gives the same
  bytes. The zip holds `manifest.json`, `LICENSE`, `NOTICE.md`, `icons/*.png` and `src/` (without
  `.d.ts` files). It fails when `src/` has a file type that the policy check does not scan.
- CI (`.github/workflows/ci.yml`) has three kinds of job:
  - `verify` checks the lock file, builds the zip twice and compares the two, installs the tools
    with `npm ci --ignore-scripts`, checks the npm signatures, and runs `npm run check`.
  - `e2e` is a matrix with one job for each Playwright project: `scale-1`, `scale-1.25`,
    `scale-1.5`, `scale-2` and `perf`. `scale-1` runs every spec and is split into five jobs with
    Playwright's `--shard`, so that each job ends well inside the global timeout.
  - `gate`, named **CI result**, passes only when every job passed. It is the one check that a
    ruleset requires.
- The platform workflow (`.github/workflows/platforms.yml`) runs the unit tests and the package
  build on macOS and Windows. It is not a required check. It does not run the end-to-end tests,
  because those compare pixels against Chromium on the Linux runner and would add flaky failures.
- The release workflow (`.github/workflows/release.yml`) runs for a tag `v<version>`. See
  [guides/releasing.md](guides/releasing.md).

[development.md](development.md) has the steps for each task.

## 11. Tests

### 11.1 Unit tests

The unit tests use `node:test`. They are in `test/unit/` and run in Node. A fake of the `chrome.*`
APIs (`test/helpers/fake-chrome.js`) replaces the browser for the service worker code. A loader
(`test/helpers/load-classic.js`) runs the classic page scripts in a `node:vm` context with fake DOM
globals. Fake image operations replace the browser in the tests of the offscreen store and of the
finalize step.

### 11.2 End-to-end tests

The end-to-end tests use Playwright. They run a real Chromium with the extension. The tests are in
`e2e/` and the configuration is in `playwright.config.js`.

The test copy of the extension:

- The global setup (`e2e/global-setup.mjs`) builds the copy once for each run, in a temporary
  folder. The files of the real extension do not change. The copy has another name ("Spool TEST
  BUILD — do not install"), another icon tint and the badge "TEST".
- The copy adds `"host_permissions": ["<all_urls>"]` to its manifest. A test starts a capture from
  the service worker without a user gesture, so there is no `activeTab` grant. The host permission
  gives the test the same access. The real manifest has no host permission, and a test checks it.
- The copy moves `src/sw/service-worker.js` to `src/sw/service-worker.original.js`. A generated
  file with the old name loads a hook, then the original worker. The hook records the messages
  that the worker receives and sends: the type, the result, the error code and a few numbers. It
  records no image data. It publishes `globalThis.__spoolTest` with `startCapture`, `startShelf`,
  `events`, `counts` and `fireInstalled`. Playwright cannot press Chrome's extension shortcuts
  (its keys go to the page), so the specs start both commands through these two functions. The hook holds back the `runtime.onInstalled` listeners, because
  every test profile is a new install and the Welcome page would change what the tests count.
- The copy adds a debug hook to its own capture page. The production page has no such hook.
- The worker URL stays the same, because the manifest still points to `src/sw/service-worker.js`.
  The sender check recognizes the worker by this URL. Another entry file would make the offscreen
  document reject every message of the worker with `E_FORBIDDEN_SENDER`.

The browser:

- Each test starts its own Chromium profile in a temporary folder, with the extension loaded. The
  mode is the new headless mode, which supports extensions.
- Locally, one worker runs the tests. In CI, `SPOOL_E2E_WORKERS` sets the number of browsers in a
  job (the repository variable `E2E_WORKERS`, default 3).
- The device scale is real. Playwright's `deviceScaleFactor` option only emulates the value of
  `devicePixelRatio`, and `captureVisibleTab` then still returns an image at scale 1. The tests
  start the browser with `--force-device-scale-factor` and with `viewport: null`. They resize the
  window through the DevTools protocol until the viewport is about 1000 × 800 CSS px. At a
  fractional scale, the window size is rounded to device pixels, so the viewport can differ by up
  to 3 px.
- The project `scale-1` runs all specs except the performance test. The projects `scale-1.25`,
  `scale-1.5` and `scale-2` run the specs that have the tag `@core`. The project `perf` runs the
  performance test.

What the tests check:

- The test pages (`e2e/fixtures/`) draw horizontal bands of 8 CSS px. The color of a band encodes
  its number. The tests read the full image and the tiles. The band numbers must rise by exactly 1
  from band to band, with no gap, no duplicate and no other content between bands.
- The specs cover: a long document, a page with `scroll-behavior: smooth`, an inner panel, an inner
  panel with sticky dividers and a fixed composer and fade, a list that grows at the bottom, a
  capture that moves up, a cancel that restores the page, a restricted page, fake keyboard and
  pointer events, a page whose markup shadows Spool's names, an overlay above a modal dialog or a
  popover, a stray scroll, a scrollbar, a chat with an absolute composer, a content that grows above
  the view, Auto from the bottom, the finish with the clipboard and the toast, copy-first saving
  (nothing by default, the chosen folder, Downloads only with no folder, a folder that is gone,
  `page/save`), the document binding, the capture page tray, the small window and Save, the Welcome
  page and the Settings page, the card of the last capture against a test page that records every
  paste (three pastes load screenshots 1, 2 and 3), and a performance budget for a long capture.

[development.md](development.md) shows how to run them.

### 11.3 Test quality

The library tests were checked with mutation testing, which raised their score from 80.4% to 95.6%.
The service worker, the offscreen document and the page scripts have no mutation score yet.
