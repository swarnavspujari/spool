# Troubleshooting

Find your problem in the list, read the cause, and follow the fix. If nothing here helps,
[open an issue](https://github.com/swarnavspujari/spool/issues/new/choose) and say what you pressed
and what you saw. Do not attach a screenshot that shows private data.

- [Pasting](#pasting)
- [Saving and files](#saving-and-files)
- [Spool does not start](#spool-does-not-start)
- [Shortcuts](#shortcuts)
- [The numbered row in another tab](#the-numbered-row-in-another-tab)
- [The toast says something went wrong](#the-toast-says-something-went-wrong)
- [The image has a bad seam or a gap](#the-image-has-a-bad-seam-or-a-gap)
- [A capture stops early](#a-capture-stops-early)
- [Settings or folder disappeared](#settings-or-folder-disappeared)
- [Mac and Linux](#mac-and-linux)

## Pasting

### Ctrl+Shift+V pastes nothing

Ctrl+Shift+V is your browser's "paste as plain text" command. It drops images by design, so an
image on the clipboard pastes nothing. Use **Ctrl+V** on Windows and Linux, or **Cmd+V** on a Mac.
Spool does not use Ctrl+Shift+V. The same holds for Cmd+Shift+V on a Mac.

### I pasted once and the AI got only the top of the page

Screenshot 1 is on the clipboard when you finish, and it is only the first piece of a long capture.
Click the next number on the toast (or paste again, because Spool loads the next screenshot after
each paste), and paste the next one. A long capture is a row of screenshots, one Ctrl+V for each.

### The next screenshot is not on the clipboard after I pasted

Spool loads the next screenshot about a quarter of a second after an image paste that it sees in the
tab where the row is open. It does not do that when:

- the setting "Load the next one after each paste" is off in Settings, or the switch of the same
  name on the card is off,
- you pasted text, or you copied or cut something, which pauses it. Click the next number.
- you pasted into a desktop app. Spool cannot see that. Click the next number, or use the small
  window (**Desktop app**), where Space copies the next one.
- you have pasted 20. Send your message, then click 21.

The row says what to do: "Click 3, paste it, then click the next number."

### Ctrl+V pastes one very tall image, and my AI cannot read it

That is the full image. It is made for people. An AI shrinks a tall image until the text is
unreadable. For your AI, paste the AI screenshots instead. Click a number on the toast, and do not
use **Copy full image**.

### The clipboard has nothing after I finish

Look at the toast. "Not copied" means the page blocked the clipboard, or the browser refused the
write. Click **1** on the numbered row to try again. If the toast says "This page blocks copying.
Open the capture page and copy there.", click **Open** and copy from the capture page. If the
toast says "Ready" and nothing more, the setting "Copy screenshot 1 when you finish" is off. Click
a number.

### A chat will not take the pasted image

Some sites refuse an image paste in some boxes. Spool uses your own Ctrl+V, so it cannot do less
than you can by hand. Try another box on the same page, or drag a saved file in. Nobody has tried
the row on claude.ai, chatgpt.com or gemini while logged in, so please
[open an issue](https://github.com/swarnavspujari/spool/issues/new/choose) and name the site.

### Pasting into a desktop app or a terminal

A page script cannot run there. Click **Desktop app** on the toast or on the card. A small window
opens. Press a digit key or Space to copy a screenshot, switch to your app, and paste. When you come
back to the small window, Spool copies the next one. If the window says "Press Space to copy the
next one.", the browser did not allow the copy on return. Press Space.

## Saving and files

### Nothing was saved

That is the default. Finishing writes no files. Press **Save** on the toast, on the capture page or
in the small window. Or turn on "Save every capture" in Settings.

### The toast says Chrome needs one click

You chose a folder, and the browser has not allowed it right now. It forgets when the last Spool
tab closes, and after a restart. Spool opens the capture page for you. Click **Save to Pictures ›
Screenshots** (or the folder you chose) there. The browser asks. If it offers **Allow on every
visit**, choose it. Spool never writes to Downloads in place of a folder you chose.

### "Not saved: Pictures › Screenshots needs your permission."

The same thing, with "Save every capture" on. Press **Save** on the toast. The capture stays in
memory for 60 minutes, so you can save it after the click.

### "Not saved: Pictures › Screenshots is missing."

The folder you chose was moved or deleted. Open Settings and click **Choose a folder**. Deleting
only the `Screenshots` folder is fine: Spool makes it again on the next save.

### Settings says "Chrome is blocking this folder"

The browser refused the folder, or a policy does. Click **Choose a folder** and pick it again, or
click **Use Downloads instead**.

### Where is my Pictures folder?

Your system decides. On Windows it can sit inside OneDrive, and then Spool's files sync to the
cloud. On Mac it is `~/Pictures`, and Spool creates `Screenshots` there. On Linux it is the
Pictures folder from your desktop settings, possibly in your language. Spool shows the real place
in Settings, in the Saving group.

### Only some files saved

The toast says "2 of 6 files didn't save." Press **Save** again, or open the capture page and use
**Save** there. Spool never overwrites a file. A name that exists gets ` (2)`.

### The file name has no page title

When the browser refuses a character in a name, Spool saves the whole set again without the title.

### I want the old behaviour: save every capture

Turn on "Save every capture" in Settings. That is what 1.1.0 did.

## Spool does not start

- **A red `!` on the toolbar button.** Spool cannot run on this page. The badge clears after four
  seconds, and hovering the button shows the reason. Spool cannot run on browser pages
  (`chrome://`, `brave://`, `edge://`, `about:`), extension pages, `view-source:` pages, the Chrome
  Web Store and the Edge add-ons site. Open a normal web page.
- **The built-in PDF viewer.** It is not a normal web page, and Spool does not support it.
- **A private window.** Spool does not run in Incognito or private windows, on purpose, so that
  captures stay out of them. Use a normal window.
- **A page on your disk (`file://`).** The browser may require the switch "Allow access to file
  URLs" on the Spool card at `chrome://extensions`. This is not tested.
- **"Spool cannot capture this page. Reload it or try another page."** Spool could not start on
  the page. Reload the page and try again, or try another page.
- **An area inside an embedded frame.** Spool injects into the top frame only, so it cannot scroll
  an area inside a frame from another site. Open the frame's own address in a tab.
- **The Comet assistant side panel.** It is part of the browser, not a web page. Spool cannot
  capture it. A chat thread on a web page works.
- **Nothing happens when you click the toolbar button.** Check that Spool is turned on at
  `chrome://extensions`, then reload the page and try again.

## Shortcuts

- **Another extension or your system owns the key.** Open `chrome://extensions/shortcuts` and
  choose a different key. The browser can leave a key empty when two extensions ask for it. The
  Settings page shows "Not set" in that case.
- **Alt+Shift switches my keyboard language.** With two keyboard layouts, Alt+Shift can switch the
  language. A chord with a letter, such as Alt+Shift+S, does not, but your system may differ.
  Choose another key if it does.
- **Mac.** Spool uses Control+Shift+S and Control+Shift+V. It avoids Option+Shift because Option
  with a letter types a symbol in a text field, and it avoids Command+Shift+S and Command+Shift+V
  because those are Save As and paste-as-plain-text.
- **Linux.** Some desktops claim Alt+Shift+letter. Change the key at
  `chrome://extensions/shortcuts`.
- **A desktop app.** The shortcuts work in browser tabs only. They cannot reach a separate
  application.

## The numbered row in another tab

Press the "Paste the last capture" shortcut (**Alt+Shift+V**, or **Control+Shift+V** on a Mac) in any
browser tab. A card shows the last capture and its numbers. Each number copies one AI screenshot.
Nothing is on the clipboard until you click a number, so click **1**, then paste once for each
screenshot.

- **"Nothing to paste yet. Press Alt+Shift+S to spool a page."** You have no capture, or it is more
  than 60 minutes old. Make a new capture. A new capture also replaces the old one.
- **"Click 1 to start."** This is how the card opens. It copies nothing until you click a number, so
  that a page cannot receive a screenshot without a deliberate action of yours. Click **1**, then
  paste.
- **"A newer capture exists. Press Alt+Shift+V again."** You captured again after you opened the
  card. Press the shortcut again.
- **"This capture has expired here. Press Alt+Shift+V again."** The capture is older than 60 minutes,
  or the browser needed the memory. Capture again.
- **"Something on this page covers Spool. Click again in a moment."** A page element sits over the
  card, or the card has only just appeared. Spool ignores the click on purpose, because a page could
  use that to trick you. Wait a moment and click again.
- **"This page changes the size of Spool, so it cannot copy here. Use Open or Desktop app."** The page
  zooms or scales its own content, and the card with it. Spool takes a click only on a card at its real
  size, so that a page cannot trick you with a shrunk or stretched card, and waiting does not change
  that. Click **Open** and copy on the capture page, or **Desktop app** and copy from the small window.
- **"The window is too small for Spool to copy. Make it larger, or use Open or Desktop app."** The
  window, at its zoom, has no room for a usable card. Make the window larger or zoom out, or click
  **Open** or **Desktop app**.
- **"This page blocks copying. Open the capture page and copy there."** The page forbids the
  clipboard. Click **Open** on the card, or **Desktop app**, and copy there.
- **"Screenshot 3 was not copied: ..."** The reason follows. Click the number again.
- **A page load in the tab.** A page that loads in the tab is a new page, and the card of the page
  before is gone. Press the shortcut again.
- **A red `!` when I press the shortcut.** A capture is running in this tab. Finish or cancel it
  first.
- **More than 20 AI screenshots.** Most chats accept 20 images in a message. Spool stops after 20
  and waits for you to send. Then click 21.
- **Nothing happens in a desktop app.** The card works in browser tabs only. Click **Desktop app**
  on a toast or on a card, and use the small window.

## The toast says something went wrong

| Message | What it means | What to do |
|---|---|---|
| "Not copied" | The browser or the page blocked the clipboard. | Click **1** to try again, or click **Open** and copy from the capture page. |
| "Screenshot 3 was not copied: This page blocks copying. Open the capture page and copy there." | The page forbids the clipboard. | Click **Open** or **Desktop app**, and copy there. |
| "This image is too large to copy. Use the AI screenshots." | The full image is over 40 MiB. | Paste the AI screenshots, or save the files. |
| "This capture is gone" | A newer capture replaced this one, or 60 minutes passed. | Make a new capture. |
| "Not saved: Pictures › Screenshots needs your permission." | "Save every capture" is on, and the browser has not allowed the folder now. | Press **Save**. It opens the capture page, where one click asks the browser. |
| "Not saved" | "Save every capture" is on and no files were written. | Press **Save**. |
| "This capture is no longer in memory. Start a new capture." | The capture page opened after the capture ended or the browser closed. | Make a new capture. |

The capture page, which **Open** shows, has two views. **For AI** has the numbered row and a grid of
the screenshots with **Copy** and **Save**. **For people** shows the full image with **Copy image**
and **Save full image**. **Save** writes to the folder you chose, or to `Downloads/Spool` when you
chose none.

## The image has a bad seam or a gap

Spool checks every seam, where two scroll steps meet. When it cannot verify one, the capture page
shows "Spool could not verify 1 seam, near step 3. Check that area." Look at that spot.

Try these, in order:

1. Raise "Wait after each scroll" in Settings, for pages that load as you scroll.
2. Raise "Overlap between steps".
3. Leave "Hide bars and buttons that float over the page" on, so headers, composers and floating
   buttons do not repeat down the image.

Pages that take over scrolling, use parallax effects or draw only on a canvas can still give bad
seams. A blank area matches any other blank area, so a mostly blank overlap is reported as
unverified too.

## A capture stops early

| Message on the control bar | Cause | What to do |
|---|---|---|
| "End of panel" | You reached the bottom. Auto then goes up to the top. | Click **Copy** when you have what you need. |
| "Reached the top." | You reached the top. | Click **Copy**. |
| "No new content found." | Three steps in a row added nothing. | Click **Copy**, or scroll by hand. |
| "Reached the length limit (100,000 px). Finish, or raise it in Settings." | The image hit "Maximum length" in Settings. The number is your setting. | Click **Copy**, or raise the setting (the most is 100,000 px), or capture in two parts. |
| "The capture reached its maximum length. Finish now to keep what you have." | The image is 300,000 px high, which is the most Spool builds. | Click **Copy**. |
| "Go back to this tab to continue." | You switched tabs. The browser can capture only the visible tab. | Switch back. |
| "The window or the panel changed size. Finish now to keep what you have, or cancel and start again." | You resized the window, or the panel changed size. | Click **Copy**, or cancel and select again. |
| "Page zoom changed. Finish now to keep what you have." | You zoomed the page. | Click **Copy**, or cancel and start again at one zoom level. |
| "The page moved too far. Finish now to keep what you have." | The page jumped its own scroll position. | Click **Copy** to keep what you have. |
| "The page keeps moving. Spool could not verify this step." | The page moved while Spool took a step, and Spool took it again twice. | Look at that area on the capture page. |
| "The browser is limiting screenshots. Wait a moment and try again." | The browser allows two captures a second. | Wait, then scroll again. A capture of 20 screens takes about 11 seconds. |
| "This capture is too large. Finish now to keep what you have." | One capture holds at most 512 MiB. | Click **Copy**. |

Keep the tab and the window visible during a capture.

## Settings or folder disappeared

If you installed from a zip, the browser derives Spool's ID from the folder path. When the path
changes, the ID changes, and Spool forgets its settings, shortcuts and folder. Put the files back
in the original folder and click **Reload**, or set Spool up again. A store install keeps its ID.
See the [update guide](update.md).

To start over, open Settings and click **Reset to defaults**. It does not touch your saved files.

## Mac and Linux

Spool has not been tested on a real Mac or Linux desktop. Automated tests run in Chromium on Linux,
and the unit tests run on macOS too. If you hit a problem that this guide does not cover, please
[open an issue](https://github.com/swarnavspujari/spool/issues/new/choose) with your browser, its
version and your system.

On a Mac, your system may ask whether the browser can access your Pictures folder the first time
Spool saves there. Allow it.
