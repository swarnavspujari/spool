# Using Spool

This guide covers a capture from start to paste, the numbered row, how to get the pictures into
your AI, saving, and every setting. For installation, see the [install guide](install.md).

## Make a capture

1. Open the page and press the start shortcut (**Alt+Shift+S** on Windows and Linux,
   **Control+Shift+S** on a Mac), or click the Spool button in the toolbar. The toolbar button's
   tooltip says "Spool it".
2. Choose the area. Click a panel to select all of it, or drag a box. As you move the pointer, Spool
   outlines the scrolling panel under it and labels it "Click to spool this panel". A chat thread
   or a mail list is usually one panel.
3. Spool starts scrolling by itself. It goes down to the end and then up to the top, and adds each
   step. Click **Stop** (or press A) to take over. Then click **Scroll** (or press Space) to step
   down by hand, and the up arrow button to step up.
4. Click **Copy**. Screenshot 1 is on your clipboard.

To select with the keyboard, press Tab or Shift+Tab to move between panels and Enter to select the
highlighted one. With no panel highlighted, Enter selects the main panel. Esc cancels.

Before you select an area only Esc works. Spool reacts only to real key presses and clicks, so a
script on the page cannot press its buttons.

If you turn off "Start scrolling by itself" in Settings, Spool waits after you choose the area, and
you click **Auto** or **Scroll** yourself.

### The control bar

| Button | Keys | What it does |
|---|---|---|
| **Scroll** | Space or Down arrow | Scroll down one step and add it. |
| Up arrow button | Up arrow or Shift+Space | Scroll up one step and add it, to include content above where you started. |
| **Auto** (**Stop** while it runs) | A | Scroll by itself, down to the end and then up to the top. Press again, or press Space, to stop. |
| **Copy** | Enter | Finish. Put screenshot 1 on the clipboard. |
| Cancel (cross) | Esc | Discard the capture and restore the page. It is off while the capture is finishing. |

The finish button names what it does, from two settings. It is **Copy** with the defaults. It is
**Copy & save** when "Save every capture" is on, and **Save** when "Save every capture" is on and
"Copy screenshot 1 when you finish" is off. It is **Finish** when both are off.

The readout shows the number of steps, the height in pixels and the number of AI screenshots, for
example "4 steps · 6,240 px · 3 AI screenshots".

Auto stops when:

- it has been down to the end and up to the top. The bar shows "End of panel" at the bottom end.
- the image reaches the maximum length.
- three steps in a row add nothing new ("No new content found.").
- you press **Stop**, **Copy** or Cancel.
- a step fails.
- you switch tabs. Auto pauses until you return.
- the window or the panel changes size. The bar tells you to finish now or to start again.

If you start in the middle of a page, Auto goes down first and then goes up to the top.

Keep the tab and window visible during a capture, because the browser can capture only the visible
tab. If you click **Copy** before Spool has stored a step, nothing happens. The bar says "Nothing
was captured yet. Scroll once, or Cancel." and stays open.

Once the finish starts, you cannot cancel. The Cancel button is off and Esc does nothing until the
toast shows the result. A finish that takes more than three minutes stops waiting: the bar says so,
and Cancel works again.

### Bars and buttons that float over the page

"Hide bars and buttons that float over the page" is on by default. From the first step on, Spool
changes what is painted over your area, so it does not repeat in every step:

- Anything painted over the panel is hidden. This covers a chat box at the bottom, the fade above
  it, a round "scroll down" button, a header, and a fixed bar. It does not matter how the page
  places it.
- A sticky element, such as a date divider, shows once at its natural place.

Spool never hides an element that contains the panel you scroll. It restores every element, and the
scroll position, when the capture ends or is cancelled.

### Pages that change while you capture

Chat pages often load older messages above the view as you scroll up. Spool places each step by an
element of the content, not only by the scroll position, so content that grows above no longer
repeats bands. When the page moves while Spool takes a step, Spool takes that step again. If it
still cannot be sure, the capture page lists a warning.

### When a step fails

The control bar shows the reason, and **Copy** and Cancel stay available. Spool does not store the
failed step. It captures that step again before it scrolls on, so a failed step never leaves a gap.

## After you finish

Spool does four things:

1. It puts **screenshot 1** on your clipboard. For a short capture that is the whole image.
2. It shows the toast at the bottom right of the page. The toast never takes the keyboard focus.
3. It keeps all the AI screenshots ready for 60 minutes, or until your next capture.
4. It writes **no files**, unless "Save every capture" is on.

Nothing is saved until you press **Save**. See [Saving](#saving).

### The toast

A short capture fits one image. The toast shows a thumbnail, "Copied", the size, **Save**,
**Open**, and a reminder to paste with Ctrl+V. It closes by itself after 6 seconds, stays while you
hover or focus it, and closes with Esc.

A long capture needs several AI screenshots. The toast is the numbered row, and it stays until you
close it, because you come back to it for the next number. It shows:

- a title that says what is on the clipboard, such as "Screenshot 1 of 12 is on your clipboard",
- the count and the size, such as "12 AI screenshots · 1,152 × 60,000 px",
- a block that says what to do next: "Paste it, then click 2 for the next one. In another tab: press
  Alt+Shift+V, click 1, then paste once per screenshot.",
- one numbered button for each screenshot,
- **Save**, **Open** and **Desktop app**, the link **Copy full image**, and **Show in folder** when
  a save went to Downloads.

| Control | What it does |
|---|---|
| Numbered button | Copies that AI screenshot. It keeps its state, as the next table says. |
| **Save** | Writes the files. See [Saving](#saving). |
| **Open** | Opens the capture page in a new tab next to the page. |
| **Desktop app** | Opens the capture page as a small window, for desktop apps and terminals. |
| **Copy full image** | Copies the whole tall image. It is for people. It is not offered when the image is too tall for the browser to copy. |
| **Show in folder** | Shows the saved file. It appears for a save in Downloads only, because the browser cannot reveal a folder you picked. |
| Close (cross) | Closes the toast. Esc closes it too while the pointer is over it. |

Each number has a state, and a screen reader hears it:

| State | Name |
|---|---|
| Not copied yet | "Copy screenshot 3" |
| On its way | "Copying screenshot 3" |
| On the clipboard now | "Screenshot 3 is on the clipboard" |
| You pasted it | "Screenshot 3 pasted" |
| Copied where Spool cannot see a paste (the capture page) | "Screenshot 3 copied" |
| Failed | "Screenshot 3 was not copied: <reason>" |

Only one number is on the clipboard at a time. When the numbers do not fit, they scroll.

When something failed, the toast says what. "Not copied" means the clipboard write failed, and
**Open** lets you copy from the capture page. See the [troubleshooting guide](troubleshooting.md).

### Get the pictures into your AI

Spool gives you two kinds of picture, because they serve different readers.

- The **AI screenshots** are the tall image cut into pieces, each sized so an AI reads every line
  without shrinking it. A short capture is one screenshot. A clipboard holds one image at a time,
  so you paste a long capture one screenshot at a time.
- The **full image** is one tall picture for people and for your records. **Copy full image** puts
  it on the clipboard. Spool never copies it unless you click.

**In the tab you captured.** Paste screenshot 1 with **Ctrl+V** (**Cmd+V** on a Mac). After the
paste, Spool puts screenshot 2 on the clipboard. Press Ctrl+V again. Repeat for each screenshot.
Most chats take 20 images in a message, so Spool stops after 20 and waits for you to send the
message. Then click 21, and go on.

**In another browser tab.** Press **Alt+Shift+V** (**Control+Shift+V** on a Mac) in that tab. A
card opens with the same numbers. It names where the pictures come from ("5 AI screenshots from
github.com") and which page it is in ("Into chat.example.com"). It opens with "Click 1 to start."
and puts nothing on the clipboard until you click a number (or press Enter or Space on a focused
one). That click is on purpose: without it, a page could receive a screenshot from another site
without a deliberate action of yours. Click **1**, then press Ctrl+V in the message box. After each
image paste, the next screenshot is on the clipboard.
The card also has **Copy full image**, **Open** and **Desktop app**, and a switch "Load the next one
after each paste". Esc closes it while the pointer is over it.

**In a desktop app or a terminal.** Click **Desktop app** on the toast or on the card. A small
window opens. Press a digit key (1 to 9, and 0 for 10) to copy that screenshot, or Space for the
next one. Switch to your app and paste. When you come back to the small window, Spool copies the next
screenshot by itself. If the browser does not allow that, the window says "Press Space to copy the
next one." The small window has **Save** too, and `F` copies the full image.

Notes on all three:

- The card in another tab is opened only by your key press, so no web page can open it. It
  ignores a click while something covers it, and shows "Something on this page covers Spool. Click
  again in a moment."
- A text paste, a copy or a cut pauses the next-screenshot step. Click the next number to go on.
- The card works in browser tabs only. For a desktop app, use the small window.
- Nobody has tried the card on claude.ai, chatgpt.com or gemini while logged in. A site that does
  not accept an image paste cannot be helped by Spool. Tell us which one.

Use Ctrl+V, not Ctrl+Shift+V. Ctrl+Shift+V is plain-text paste, so images vanish.

### The capture page

**Open** on the toast opens the capture page, and **Desktop app** opens it as a small window. It
has two views of the last capture:

- **For AI** has the numbered row, the keys, the switch "Copy the next one when I come back", **Save**,
  and a grid of the AI screenshots, each labelled "Screenshot 2 of 5", with **Copy** and **Save**.
  **Desktop app** opens the small window, as on the toast and the card.
- **For people** shows the full image in a scroll area, with **Copy image** and **Save full image**.

The keys on the capture page work when no text box has the focus: digits copy that screenshot,
Space, Enter and the right arrow copy the next one, the left arrow the previous one, `F` the full
image, `S` saves, and Esc closes the small window.

If a capture has warnings, such as a seam Spool could not verify, the page lists them.

## Saving

Finishing writes no files. You save when you want files:

- Press **Save** on the toast, on the capture page, or in the small window. It saves the full
  image and the AI screenshots, as your settings say.
- Or turn on "Save every capture" in Settings. Then finishing saves too.

**Save** writes to the first of these that applies:

1. The folder you chose in Settings, if the browser allows it now.
2. `Downloads/Spool`, only when you have chosen no folder. You can rename that subfolder in
   Settings.

A folder that you chose never falls back to Downloads. If the browser has not allowed the folder
right now, nothing is written. When you press **Save** on the toast, Spool opens the capture page,
and the toast says Chrome needs one click. Click **Save to Pictures › Screenshots** there, and the
browser asks. With "Save every capture" on, the toast says "Not saved: Pictures › Screenshots needs
your permission." If the folder is gone, it says "Not saved: Pictures › Screenshots is missing."
and the capture page leads to Settings. The capture stays in memory for 60 minutes, so you can try
again.

```text
Pictures/Screenshots/
  Spool 2026-11-07 14.30.05 Inbox - Mail.png
  Spool for AI/
    Spool 2026-11-07 14.30.05 Inbox - Mail/
      screenshot-01-of-05.png
      ...
      screenshot-05-of-05.png
```

- The full image is a flat file named with the start time and the page title, cut to 48
  characters.
- The AI screenshots sit in `Spool for AI`, in one folder per capture, numbered from top to bottom.
- A short capture that fits one image saves one flat file. It is the full image, or the screenshot
  when "A save includes the full image" is off. Never both.
- A name that exists gets ` (2)`. Spool never replaces a file. Saving every file of a capture twice
  writes it once.
- Spool saves at least one kind of file. If you turn off both "A save includes" boxes, the last one
  you turned off turns on again.

To choose or change the folder, open Settings and use the Saving group. The Welcome tab does not
ask about folders.

## Why AI screenshots

An AI that reads images shrinks any image beyond its limits. A tall image shrinks a lot. A 1,200 ×
12,000 px image becomes about 258 × 2,576 px, and you cannot read the text.

An AI screenshot stays within the limits of its size setting, so the AI reads every pixel.

| Setting | Long edge | Patches |
|---|---|---|
| High resolution (current models) | 2,576 px | 4,784 |
| Standard (older models) | 1,568 px | 1,568 |

A patch is a 28 × 28 px square. Spool makes each screenshot as tall as both limits allow.

The setting "AI screenshot detail" decides how many pixels each screenshot spends on your screen:

- **Compact** (the default). A capture that needs more than one screenshot is cut at one image
  pixel for each page pixel. This is what a 100% display sends, so normal chat text stays readable.
  On a 150% display it makes about half as many screenshots, which means about half as many
  pastes. A capture that fits one image keeps every pixel, so a short capture loses nothing.
- **Full detail**. Every pixel of your screen. Use it for very small text, such as code. It makes more
  screenshots.

The screenshots of one capture have nearly the same height, and each cut falls in a blank row where
Spool can find one, so it rarely cuts through a line. Neighbouring screenshots share 56 px of rows,
so a line of text is whole in at least one of them. [docs/architecture.md](../architecture.md) has
the formulas. **Copy full image** and the saved full image always keep every pixel.

## Settings

Open Settings in any of these ways:

- Right-click the Spool icon and choose **Options**. That is your browser's name for Spool's
  Settings page.
- Open `chrome://extensions`, click **Details** on the Spool card, then **Extension options**.
- Click the Settings button (the sliders icon, top right) on the capture page, or click **Open
  Settings** there.

Settings has three groups and a Shortcut section.

**Capture**

| Setting | Default | Choices | What it does |
|---|---|---|---|
| Overlap between steps | 160 px | 32, 64, 80, 96, 128, 160 | Repeats a thin strip of the last view, so no line is cut in half and Spool can check the seam. |
| Wait after each scroll | 350 ms | 150, 350, 600, 1 s, 2 s | Spool waits this long before it captures. Use more for pages that load as you scroll. |
| Maximum length | 100,000 px | 20,000, 40,000, 100,000 | A safety stop for endless feeds, counted in page pixels. |
| Hide bars and buttons that float over the page | On | On or off | Keeps headers, composers and floating buttons from repeating down the image. |
| Start scrolling by itself | On | On or off | Auto starts when you choose the area. You can stop it at any time. |

**Screenshots**

| Setting | Default | Choices | What it does |
|---|---|---|---|
| AI screenshot size | High resolution | High resolution or Standard | How Spool cuts the tall image for your AI. |
| AI screenshot detail | Compact | Compact or Full detail | Compact makes about half as many screenshots on a scaled display. |
| Copy screenshot 1 when you finish | On | On or off | It is ready to paste at once. Turn this off to copy only when you click a number. |
| Load the next one after each paste | On | On or off | In a chat tab, you paste once for each screenshot. The card has the same switch. |
| Copy the next one when I come back | On | On or off | On the capture page and its Desktop app window, for desktop apps and terminals. |

Some systems keep a history of what you copy (Windows, and a Mac with Universal Clipboard). Turn off
"Copy screenshot 1 when you finish" to copy only when you click a number.

**Saving**

| Setting | Default | Choices | What it does |
|---|---|---|---|
| Folder | Downloads › Spool | A folder you pick | Shows the place and its state. See below. |
| Save every capture | Off | On or off | Off: nothing is written to disk until you press **Save**. |
| A save includes the AI screenshots | On | On or off | One PNG for each screenshot. |
| A save includes the full image | On | On or off | One tall PNG for people and for your records. |
| Downloads folder name | Spool | Up to 40 characters | The folder Spool makes in Downloads when no folder is chosen. |

The folder row says what Spool knows, and never more:

| It says | What it means | What to click |
|---|---|---|
| "Save writes to Downloads › Spool." | No folder is chosen. | **Choose a folder** (optional). |
| "Pictures › Screenshots · ready" | The browser allows it now. | Nothing. **Change folder** and **Use Downloads instead** are there. |
| "… · Chrome asks again after you close Spool's tabs or restart the browser." | The browser has not allowed the folder now. | **Allow now**. If the browser offers "Allow on every visit", choose it. |
| "… · Chrome is blocking this folder. Choose it again." | The browser refused the folder. | **Choose a folder**. |
| "… · This folder is missing. Choose another." | The folder is gone. | **Choose a folder**. |

Nobody has yet seen the "Allow on every visit" prompt appear for an extension, so Spool does not
rely on it. A save that needs permission always works with one click on the capture page.

Values outside a limit move to the nearest limit, and the status line tells you what changed.
**Discard** returns to the saved values. **Reset to defaults** restores everything.

The Shortcut section shows the keys for "Start Spool" and "Paste last capture". **Change** opens
your browser's shortcuts page, because the browser owns those keys.

## Limits

| Limit | What happens | What to do |
|---|---|---|
| Restricted pages | Spool cannot run on browser pages, extension pages, `view-source:` pages and the store pages. The button shows `!` for 4 seconds. | Open a normal web page. |
| Private windows | Spool does not run in them, on purpose. | Use a normal window. |
| Built-in PDF viewer | It is not a normal web page. | Use another tool. |
| Local files | You may need "Allow access to file URLs" on the Spool card. This is not tested. | Turn on the switch. |
| Capture speed | The browser allows 2 captures a second, so Spool waits at least 0.55 s between them. | A capture of 20 screens takes 11 s or more. |
| Frames | Spool runs in the top frame only. It cannot scroll an area inside a frame from another site. | Open the frame's address in its own tab. |
| Comet side panel | It is part of the browser, not a web page. | Open the thread in a normal tab. |
| Scroll-hijacking pages | Parallax and canvas-only pages can give bad seams. | Check the warnings. Raise the overlap. |
| Zoom and window size | Changing the zoom, the window or the panel size during a capture stops the next step. | Finish with what you have, or cancel and restart. |
| Memory | One capture holds up to 512 MiB of stored data, and all captures together up to 1 GiB. The image is at most 300,000 px high. | Finish the capture. |
| Clipboard size | A full image over 40 MiB, or too tall to decode (about 44,800 px at 1,500 px wide), has no **Copy full image**. | Use the AI screenshots or the saved file. |
| Clipboard on some pages | A page can block the clipboard. An `http://` page has no clipboard API. Spool then writes from its background worker. | If that fails too, use **Open** or **Desktop app**. |
| Images in one message | Most chats accept 20 images. After screenshot 20, Spool waits for you to send. | Send, then click 21. |
| Drag and drop | Chromium cannot drag several files to another tab, so Spool has no "drag all". | Use the numbered row. |
| Desktop apps and terminals | A page script cannot run there. | Use **Desktop app**, or save the files and drag them in. |
| Chat sites | Not tried while logged in on claude.ai, chatgpt.com or gemini. | Tell us what a site does. |
