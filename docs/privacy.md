# Spool privacy policy

Last updated: 2026-12-05. Applies to Spool 2.0.0 and later.

Spool is a browser extension that captures a scrolling area of a web page that you choose, joins
the steps into one image, and copies it to your clipboard. It saves files only when you ask. This
page says what Spool handles, where it goes, and what it never does.

## In short

- Spool sends nothing anywhere. It has no server, no account, no analytics and no advertising. It
  makes no network request, and its Content Security Policy blocks network access from its pages.
- Spool works only when you start it, with its toolbar button or a shortcut. A capture runs only
  in the tab where you start it. The numbered row that Alt+Shift+V opens runs in the tab where you
  press that shortcut, which can be a chat tab other than the one you captured.
- Your captures stay on your computer: in memory while you work, then on your clipboard. Spool
  writes no files unless you press **Save** or turn on "Save every capture".
- Spool does not collect, share, sell or transfer your data.

## What Spool handles

**Website content that you capture.** At each step of a capture, Spool takes a picture of the
visible tab and keeps only the part that you selected. It drops the rest in the hidden extension
page. When you finish the capture, Spool joins the parts. Pictures of a page can show personal
information, because the page shows it to you. Spool handles this content only on your computer,
only after you start a capture, and only for the single purpose of making your screenshot.

- While you capture, the pictures are held in memory by an extension page that the browser hides.
  They are not written to the extension's storage.
- When you finish, Spool builds the full image and the AI screenshots and puts AI screenshot 1 on
  your clipboard. It writes no files, unless you turned on "Save every capture". Spool keeps the
  finished capture in memory for up to 60 minutes, or until your next capture, so that you can paste
  the rest, save it, or open it again. Closing the browser ends it. A capture page that you opened
  keeps its own copy until you close that tab.
- The browser can move data that an extension holds in memory to a temporary file on your disk when
  memory is short. Spool cannot prevent or see this. The browser deletes the file when it frees the
  data.
- An unfinished capture that you leave is dropped after 30 minutes without a new step.

**The address and title of the page.** Spool reads the address of the active tab to refuse pages
where it cannot run, such as browser pages. It keeps the page title (cut to 200 characters), and
uses up to 48 of its characters in the names of the files it saves. The card that Alt+Shift+V opens
shows the host name of the page you captured and the host name of the page you paste into. Spool
does not store addresses or titles in extension storage.

**Files that you ask for.** By default Spool writes no files. When you press **Save**, or turn on
"Save every capture", Spool writes the full image and the AI screenshots to the folder you chose in
Settings, for example `Pictures/Screenshots`, or to `Downloads/Spool` when you have chosen no
folder. If a folder you chose is not allowed right now, Spool writes nothing and asks you for one
click. It does not write to Downloads in its place. These are ordinary files. They stay until you
delete them. If your folder syncs to cloud storage, the files sync with it. The browser's download
history also records the names of files saved to Downloads.

**The clipboard.** When you finish a capture, Spool writes AI screenshot 1 to the clipboard. When
you click a number on the toast, the card or the capture page, or click **Copy full image**, it
writes that image. When a tray is open in a tab and you paste an image there, Spool writes the next
screenshot to the clipboard. Other programs that run on your computer can read the clipboard, and
your system may keep a clipboard history. Spool never reads the clipboard. It does read the list of
types of a paste event in the tab where a numbered row is open, so that it can tell an image paste
from a text paste. It reads nothing else of the paste. You can turn the copy on finish off in
Settings with "Copy screenshot 1 when you finish", and the copy after each paste off with "Copy
the next screenshot after each paste".

## What Spool stores

| Data | Where | Why |
|---|---|---|
| Your settings: numbers, on and off switches, a folder name | `chrome.storage.sync` | To remember your choices. If you turn on browser sync, your browser can sync these settings through your account. That is a browser feature. |
| A reference to the folder you picked, and the names of the folders below it | The extension's IndexedDB | To save to the same folder next time. It holds no image data. |
| One number: the browser's ID for the first file of your last save to Downloads | `chrome.storage.session`, which the browser clears when it closes | So that **Show in folder** reveals that file. It holds no name, path or image data. |

Spool never stores image data in the extension's storage. Version 1.x kept three small counters in
`chrome.storage.local` (how often it asked where to save, how many long toasts it showed, how often
you reconnected the folder). Version 2 does not read or write them. If you updated from 1.x, they
stay in your profile until you remove the extension.

## What Spool sends

Nothing. Spool has no server to send data to. It does not contact the developer, any third party or
any AI service. When you paste a screenshot into a chat, you paste it yourself, with your own
Ctrl+V, and the chat site receives it as it would any image that you paste. What the chat site does
with it is governed by that site, not by Spool.

## Permissions

Spool asks for six permissions. Each is used only for the capture workflow above.

| Permission | Use |
|---|---|
| `activeTab` | Temporary access to the tab where you press the toolbar button or a Spool shortcut. |
| `scripting` | Show Spool's own controls in that tab. |
| `offscreen` | Hold and join the pictures in a hidden extension page. |
| `storage` | Keep your settings. |
| `downloads` | Save files to Downloads when you press **Save** or turn on "Save every capture" and have chosen no folder, and show a saved file in its folder. |
| `clipboardWrite` | Put a screenshot on the clipboard from the background worker when the page blocks it, and from Spool's own pages. |

Spool has no host permissions, so it cannot read any page unless you start it there. It does not
run in private windows. [docs/threat-model.md](threat-model.md) explains each permission in more
detail.

## Limited use

Spool's use of information received from the browser follows the Chrome Web Store User Data
Policy, including its Limited Use requirements. Spool uses website content only to provide the
screenshot feature that you asked for. It does not sell or transfer the data, does not use it for
advertising, credit decisions or anything unrelated to that feature, and no person reads it.

## A web page can see that a capture runs

A page can see scroll events and changes to its own elements, so it can tell that a capture runs.
It could show different content only while you capture. Look at your screenshots before you give
them to an AI when the page is not yours.

## Children

Spool collects no data from anyone, including children.

## Changes

If this policy changes, the date at the top changes, and the change is listed in the
[changelog](../CHANGELOG.md).

## Contact

Ask a question or report a problem by [opening an issue](https://github.com/swarnavspujari/spool/issues/new/choose).
To report a security problem privately, use the
[security advisory form](https://github.com/swarnavspujari/spool/security/advisories/new).
