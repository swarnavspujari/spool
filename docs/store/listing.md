# Chrome Web Store listing

The text to paste into the Chrome Web Store dashboard for the Spool item, and the checklist of
assets. The steps for submitting it are in
[publishing-to-chrome-web-store.md](../guides/publishing-to-chrome-web-store.md).

Rules for every field:

- Do not name an AI company or product anywhere. Say "your AI" or "AI chat tools".
- State only what the code does. Check a claim against [docs/threat-model.md](../threat-model.md)
  and [docs/privacy.md](../privacy.md) before you change it.
- Use screenshots of a neutral long page, not of a branded chat window.

## Basics

| Field | Value |
|---|---|
| Name | Spool |
| Category | Productivity |
| Language | English |
| Visibility | Unlisted |
| Regions | All regions |
| Homepage URL | `https://github.com/swarnavspujari/spool` |
| Support URL | `https://github.com/swarnavspujari/spool/issues` |
| Privacy policy URL | `https://github.com/swarnavspujari/spool/blob/main/docs/privacy.md` |

## Summary

The store shows the manifest `description` (121 characters, limit 132):

> Screenshot a whole scrolling chat or page. Get one tall image, plus screenshots sized for your AI to read at full detail.

## Description

> Spool screenshots a whole scrolling chat or page and gets it ready for your AI. Select. Scroll.
> Paste.
>
> Long chats, documents and mail lists scroll inside a panel, so a normal screenshot cuts them off.
> With Spool you pick the panel and Spool scrolls it. Spool joins the steps into one tall image. It
> also cuts that image into AI screenshots, each sized so an AI can read every line without
> shrinking it.
>
> How it works
> 1. Press Alt+Shift+S (Control+Shift+S on a Mac), or click the Spool button.
> 2. Click a panel, or drag a box around the area. Spool scrolls it by itself.
> 3. Click Copy. Spool puts screenshot 1 on your clipboard and shows a row of numbers. It saves no
>    files.
> 4. Paste with Ctrl+V (Cmd+V on a Mac). After each paste, Spool puts the next screenshot on the
>    clipboard, so you press Ctrl+V once for each screenshot. To paste in another browser tab,
>    press Alt+Shift+V (Control+Shift+V on a Mac) there, click 1, then paste once for each
>    screenshot. For a desktop app, click Desktop app and use the small window.
> 5. Press Save when you want files.
>
> Private by design
> Spool has no server, no account and no analytics, and it makes no network requests. It works only
> when you start it, with its button or a shortcut. A capture runs only in the tab where you start
> it, and the numbered row that Alt+Shift+V opens runs in the tab where you press it. It does not
> run on browser pages or in private windows. Your captures stay on your computer, and Spool writes
> no files unless you press Save.
>
> Good to know
> - Spool checks every seam between steps and tells you about any it could not verify.
> - Bars and buttons that float over the page are hidden, so they do not repeat down the image.
> - Settings control the overlap, the wait after each scroll, the AI screenshot size and detail, and
>   what is saved.
> - The Alt+Shift+V row works in browser tabs. In a desktop app or a terminal, use the small window
>   that Desktop app opens.
>
> Spool is an independent open source tool. Its source is at
> https://github.com/swarnavspujari/spool. It is not made by, and not affiliated with, any AI
> company.

## Single purpose

> Spool captures a scrolling area of the current web page as one tall image, plus smaller images
> sized for an AI to read, and delivers them to the user's clipboard, one screenshot at a time, or
> to a folder on their computer. Everything in the extension serves that one workflow: the area
> selection, the scrolling capture, the image assembly, copying and saving, the settings page, and
> the shortcut that opens the numbered row of the last capture in a tab.

The shortcut opens a card that copies one screenshot at a time to the clipboard. The user pastes
with their own Ctrl+V. Spool makes no paste event and writes nothing into the page. A reviewer may
read the card as a second feature. It is the delivery step of the same workflow. The reviewer notes
explain it.

## Permission justifications

Paste each text into the matching field of the Privacy tab. Remote code: **No, I am not using remote
code.**

| Permission | Justification |
|---|---|
| `activeTab` | Spool starts only when the user clicks the toolbar button or presses the shortcut. `activeTab` gives temporary access to that one tab, so the extension can take screenshots of its visible area and show its controls there. Spool has no host permissions and cannot access any other tab or site. |
| `scripting` | After the user starts a capture, Spool injects its own packaged scripts (the selection overlay, the scroll and measure logic, the toast and the card of the last capture) into the top frame of the active tab with `chrome.scripting.executeScript`. It loads no remote code. |
| `offscreen` | Reason BLOBS. The service worker cannot hold large image data or create blob URLs. A hidden offscreen document keeps the captured steps in memory, joins them into one image, builds the AI screenshots, and creates blob URLs for saving. It is created when needed and closed when idle. No image data is written to extension storage. |
| `storage` | Saves the user's settings (overlap, wait time, maximum length, AI screenshot size and detail, copy and save options, downloads folder name) in `chrome.storage.sync`, and one number in `chrome.storage.session` (the browser's ID of the last file saved to Downloads, so that Show in folder works). No image data or page data is stored. |
| `downloads` | Saves the finished full image and AI screenshots to a "Spool" subfolder of the user's Downloads folder when the user presses Save (or turns on "Save every capture") and has chosen no save folder. It downloads only blob URLs that the extension itself created, to a fixed relative path, and never a URL from a web page. A save folder that the user chose never falls back to Downloads. |
| `clipboardWrite` | After the user finishes a capture, or clicks a number, Spool writes one screenshot to the clipboard. The extension's background worker needs this permission as a fallback when the page blocks clipboard writes, and the capture page uses it to copy the next screenshot when the window gets the focus again. Spool never reads the clipboard. |

## Data use answers

- **Data collected:** Website content only. Do not tick personal communications, because a chat
  screenshot is still website content.
- **Certifications:** tick all three: the data is not sold, not used for unrelated purposes, and
  not used for creditworthiness or lending.
- **Why privacy policy is needed:** Google counts local handling of website content, so link
  [docs/privacy.md](../privacy.md). It carries the Limited Use statement.

## Reviewer test notes

> Open any long web page. Click the Spool toolbar button, or press Alt+Shift+S (Control+Shift+S on
> a Mac). The Welcome tab that opened on install shows the three steps. Click a scrolling panel
> or drag a box. Spool scrolls it by itself. Click Copy. A card at the bottom right confirms that
> screenshot 1 is on the clipboard and shows a row of numbers. No file is written. Paste with
> Ctrl+V in any text field, and paste again for screenshot 2. Press Save on the card to write the
> files to Downloads/Spool, or choose a folder first in the settings page (right-click the icon,
> then Options). For a long capture, press Alt+Shift+V in another tab with a text field to open
> the same numbers there, click 1, then paste. The extension has no host permissions, no content scripts and no network
> access (Content Security Policy `connect-src 'none'`).

## Asset checklist

| Asset | Requirement | Status |
|---|---|---|
| Package | Zip with `manifest.json` at the root and a `version` higher than the last upload. `npm run package` builds it. | Per release |
| Store icon | 128 × 128 PNG. Chrome's guidance is 96 × 96 art with 16 px of transparent padding. `icons/icon-128.png` is full-bleed, so make a padded copy for this field if the dashboard rejects it. | `icons/icon-128.png` exists |
| Screenshots | At least 1 and up to 5. 1280 × 800 preferred (640 × 400 allowed). Square corners, no padding. | To make |
| Suggested screenshots | 1. The overlay selecting a panel. 2. The control bar mid-capture. 3. The toast after Copy, with its numbered row. 4. The capture page, For AI. 5. The Welcome tab. All on a neutral page. | To make |
| Small promo tile | 440 × 280. Optional. | Skip |
| Marquee promo | 1400 × 560. Optional. | Skip |
| Video | Optional YouTube link. | Skip |
| Description | Required. Lead with the purpose, no keyword lists. | Above |
| Single purpose, permissions, remote code, data use | Privacy tab. | Above |
| Privacy policy URL | Publicly reachable. The repository must be public. | Above |
| Distribution | Unlisted, all regions. | Set in the dashboard |
| Contact email | Verified on the Account page. | Owner |
