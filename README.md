<p align="center">
  <img src="icons/icon-128.png" width="96" height="96" alt="The Spool mark: an amber spool of thread on a dark square">
</p>

<h1 align="center">Spool</h1>

<p align="center">
  Screenshot a whole scrolling chat or page, cut into images an AI can read.<br>
  <strong>Select. Scroll. Paste.</strong>
</p>

<p align="center">
  <a href="https://github.com/swarnavspujari/spool/releases/latest"><img src="https://img.shields.io/github/v/release/swarnavspujari/spool?label=release&color=ffb224" alt="Latest release"></a>
  <a href="https://github.com/swarnavspujari/spool/actions/workflows/ci.yml"><img src="https://github.com/swarnavspujari/spool/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/swarnavspujari/spool?color=ffb224" alt="MIT license"></a>
</p>

Spool is a Chrome extension that takes a scrolling screenshot of one panel of a page: a long AI
chat, a document, a mail list. You click the panel. Spool scrolls it, stitches the steps into one
tall image, and cuts that image into numbered screenshots, each small enough for a vision model to
read without shrinking it. Screenshot 1 goes on your clipboard, and you paste the rest one at a
time into the chat where you want them.

![A chat page after a capture. Spool's card at the bottom right says "Screenshot 1 of 4 is on your clipboard" and has the buttons 1 to 4, Save, Open and Desktop app.](docs/images/numbered-row.png)

It is made for the long conversations on sites such as ChatGPT, Claude and Gemini, and it is not
affiliated with any of them. Nobody has yet checked the paste step on those sites while logged in.
[Limits](#limits) says what has been tested and what has not.

- Chrome 120 or later. Brave, Edge and Comet are Chromium browsers and should work, but only
  Chrome has been tested.
- No account, no server, no network access and no host permissions.
- Nothing is written to disk until you press **Save**.
- Installed from a zip on the GitHub release page. [Install Spool on Windows](#install-spool-on-windows)
  has every click.

## How a capture goes

### Select

Press Alt+Shift+S (Control+Shift+S on a Mac), or click the Spool button in the toolbar. Spool
outlines the scrolling panel under the pointer. Click it to take all of it, or drag a box.

![The same chat page with the thread panel outlined in amber and the label "Click to spool this panel".](docs/images/select.png)

### Scroll

Spool scrolls the panel by itself, down to the end and then up to the top, and adds each step. The
bar shows the number of steps, the height so far and how many AI screenshots it will make.
**Stop** (or A) lets you step by hand. **Copy** (or Enter) finishes.

![The thread during a capture. The control bar reads "6 steps, 4,818 px, 2 AI screenshots" and has the buttons Scroll, Stop and Copy.](docs/images/scroll.png)

### Paste

Screenshot 1 is on the clipboard, so press Ctrl+V (Cmd+V on a Mac) in the chat. For a long capture,
keep pressing Ctrl+V: after each paste, Spool puts the next screenshot on the clipboard.

To paste into a chat in another tab, press Alt+Shift+V there. The same numbered row opens. Click
**1**, then paste once for each screenshot.

![A second chat page with two screenshots attached to the message box. Spool's card shows numbers 1 and 2 ticked and says "Screenshot 3 is on the clipboard. Press Ctrl+V."](docs/images/paste-card.png)

For a desktop app or a terminal, click **Desktop app**. A small window opens with the same numbers.
Press a digit key or Space to copy a screenshot, switch to your app and paste. When you come back,
the next one is copied.

<img src="docs/images/desktop-window.png" width="315" alt="The small Desktop app window: the buttons 1 to 4, the line &quot;Screenshot 1 is on the clipboard&quot;, and a Save to Downloads button.">

The [usage guide](docs/guides/using-spool.md) covers every button, the capture page and Settings.

## Why an AI cannot read a tall screenshot

Three things get in the way when you want to show a long conversation to an AI.

A chat scrolls inside a panel, so a normal screenshot holds one screen of it.

A stitched full-page screenshot holds all of it, but a vision model does not read an image at any
size. It shrinks an image that is over its limits. The limits Spool is built around are a long
edge of 2,576 px and 4,784 patches of 28 × 28 px. A stitched chat of 1,200 × 12,000 px is shrunk
to about 258 × 2,576 px. That is 21% of the size, so a 16 px letter becomes about 3 px tall, and
the model guesses at the text or says it cannot read it.

A clipboard holds one image. Ten screenshots are ten copies and ten pastes, in the right order.

![Left: a 1,344 × 13,364 px capture as a model reads it, 259 × 2,576 px, with text too small to read. Right: Spool screenshot 1 of 4 of the same capture, 896 × 2,221 px, read at that size with clear text.](docs/images/tall-image-or-screenshots.png)

The picture is made from one real capture. Spool keeps the tall image for people (**Copy full
image**, or a saved file) and gives the model the screenshots.

## Install Spool on Windows

This procedure takes about five minutes. You do it one time.

> **Note:** Chrome identifies an unpacked extension by the path of its folder. Do not move the
> `Spool` folder after you install it. Do not change its name. If the path changes, Spool starts
> again with default settings.

**Download the zip file**

1. Click [spool.zip](https://github.com/swarnavspujari/spool/releases/latest/download/spool.zip).
   Chrome puts `spool.zip` in your **Downloads** folder. This link always gives the newest release.

**Extract the zip file into `Documents\Spool`**

2. Press the Windows key and the E key at the same time. File Explorer opens.
3. Click **Downloads** in the list on the left.
4. Right-click `spool.zip`. A menu opens.
5. Click **Extract All...** in the menu. A window opens.
6. Click **Browse...** in the window.
7. Click **Documents** in the list on the left.
8. Click **Select Folder**.
9. Click at the end of the text in the box below "Files will be extracted to this folder:".
10. Type `\Spool`. The text in the box now ends with `Documents\Spool`.
11. Click **Extract**. A folder window opens. It shows the file `manifest.json` and the folder
    `src`.

**Load the folder into Chrome**

12. Open Chrome.
13. Type `chrome://extensions` in the address bar.
14. Press Enter. The Extensions page opens.
15. Set the **Developer mode** switch to on. The switch is at the top right of the page. Three
    buttons show at the top left.
16. Click **Load unpacked**. A window opens.
17. Click **Documents** in the list on the left.
18. Click the `Spool` folder one time.
19. Click **Select Folder**. A card with the name "Spool" shows on the page. A tab with the title
    "Welcome to Spool" opens.

**Put Spool in the toolbar**

20. Click the puzzle-piece icon at the top right of Chrome. A list of extensions opens.
21. Click the pin icon on the right of **Spool**. The Spool button shows in the toolbar.

Keep the **Developer mode** switch on.

On a Mac or on Linux, use the [install guide](docs/guides/install.md). It also has the steps for
a Chrome Web Store link and for the optional hash check. `spool.zip` is a byte-for-byte copy of
`spool-<version>.zip` on the
[release page](https://github.com/swarnavspujari/spool/releases/latest), so it has the same
SHA-256 hash.

## Update Spool on Windows

An extension that you load from a folder does not update itself. You replace the files in the
same folder, then you click **Reload** on the Spool card in Chrome.

> **Note:** Read the [release notes](https://github.com/swarnavspujari/spool/releases/latest)
> before you update. Chrome does not ask you to approve a new permission of an unpacked
> extension.

> **Note:** Keep the `Documents\Spool` folder. Replace only the files in it.

**Download the new zip file**

1. Press the Windows key and the E key at the same time. File Explorer opens.
2. Click **Downloads** in the list on the left.
3. If the folder has an old `spool.zip`, click it one time. If it has none, go to step 5.
4. Press the Delete key. If an old file stays, Chrome gives the new file a different name.
5. Click [spool.zip](https://github.com/swarnavspujari/spool/releases/latest/download/spool.zip)
   on this page. Chrome puts the new `spool.zip` in your **Downloads** folder.

**Remove the old files**

6. In File Explorer, click **Documents** in the list on the left.
7. Double-click the `Spool` folder. The folder opens and shows `manifest.json`.
8. Click `manifest.json` one time.
9. Press the Ctrl key and the A key at the same time. All the files and folders are selected.
10. Press the Delete key. The `Spool` folder is empty.

**Extract the new files into the same folder**

11. Click **Downloads** in the list on the left.
12. Right-click `spool.zip`. A menu opens.
13. Click **Extract All...** in the menu. A window opens.
14. Click **Browse...** in the window.
15. Click **Documents** in the list on the left.
16. Click the `Spool` folder one time.
17. Click **Select Folder**. The text in the box now ends with `Documents\Spool`.
18. Click **Extract**. A folder window opens. It shows the file `manifest.json` and the folder
    `src`.

**Load the new files into Chrome**

19. Open Chrome.
20. Type `chrome://extensions` in the address bar.
21. Press Enter. The Extensions page opens.
22. Click **Reload** on the Spool card. **Reload** is the circular arrow on the card.
23. Click **Details** on the Spool card. The page shows the new version number.

If you are in the middle of a capture, finish it before step 22. **Reload** stops a capture.

<details>
<summary>A shorter route: one PowerShell block does steps 1 to 18</summary>

The block downloads the newest `spool.zip`, checks that it is Spool, and replaces the files in
`Documents\Spool`. It does not change your folder if the download fails. The
[update guide](docs/guides/update.md) describes each line.

1. Press the Windows key.
2. Type `PowerShell`.
3. Press Enter. A PowerShell window opens.
4. Copy the block below.
5. Click in the PowerShell window.
6. Press Ctrl+V. If a box warns you about multiple lines, click **Paste anyway**.
7. Press Enter. A green line says "Done. Now click Reload on the Spool card."
8. Do steps 19 to 23 above.

```powershell
& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  $dir = Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'Spool'
  $work = Join-Path $env:TEMP 'spool-update'
  $isSpool = { param($file) (Test-Path $file) -and ((Get-Content $file -Raw | ConvertFrom-Json).name -eq 'Spool') }
  $changed = $false
  try {
    if (-not (& $isSpool "$dir\manifest.json")) { throw "There is no Spool at $dir" }
    if (Test-Path $work) { Remove-Item $work -Recurse -Force }
    New-Item $work -ItemType Directory | Out-Null
    Invoke-WebRequest 'https://github.com/swarnavspujari/spool/releases/latest/download/spool.zip' -OutFile "$work\spool.zip" -UseBasicParsing
    if ([Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes("$work\spool.zip")[0..1]) -ne 'PK') { throw 'The download is not a zip file' }
    try { Expand-Archive "$work\spool.zip" "$work\new" | Out-Null } catch { throw 'The zip is damaged' }
    if (-not (& $isSpool "$work\new\manifest.json")) { throw 'The download is not Spool' }
    $changed = $true
    Get-ChildItem $dir -Force | Remove-Item -Recurse -Force
    Copy-Item "$work\new\*" $dir -Recurse
    Remove-Item $work -Recurse -Force
    Write-Host 'Done. Now click Reload on the Spool card.' -ForegroundColor Green
  } catch {
    Write-Host "Stopped: $($_.Exception.Message)" -ForegroundColor Red
    if ($changed) { Write-Host 'Spool was only partly updated. Run the block again.' -ForegroundColor Red }
    else { Write-Host 'Your Spool folder was not changed.' -ForegroundColor Red }
  }
}
```

</details>

A Chrome Web Store install updates itself. The [update guide](docs/guides/update.md) also has the
steps for a Mac and for Linux.

## Shortcuts

| Action | Windows and Linux | Mac |
|---|---|---|
| Start a capture | Alt+Shift+S | Control+Shift+S |
| Open the numbered row of the last capture in this tab | Alt+Shift+V | Control+Shift+V |
| Paste a screenshot | Ctrl+V | Cmd+V |

Paste with Ctrl+V, not Ctrl+Shift+V. Ctrl+Shift+V is the browser's paste-as-plain-text command,
so an image on the clipboard pastes nothing. You can change the first two shortcuts on
`chrome://extensions/shortcuts`. If another extension already has a key, Chrome leaves it empty
until you choose one.

## Design decisions

Each of these has a cost, and the cost is stated with it.

**Screenshots are sized to what the model reads.** A screenshot of width *w* uses
`ceil(w / 28)` patch columns and is as tall as both limits allow: the smaller of 2,576 px and
`floor(4784 / columns) × 28` px. Up to 1,456 px wide, that is the full 2,576 px. An image inside
both limits is not resized, so every pixel you captured reaches the model. A Standard setting
(1,568 px, 1,568 patches) is there for older models. The cost: limits differ between models, and
Spool has two settings, not a list of models.

**Cuts go between lines, and the heights are even.** Spool first divides the image into the
fewest screenshots that fit, with equal heights, so the last one is never a thin strip. Then each
cut may move up or down by at most 12% of a screenshot's height to reach a run of blank rows at
least 8 page pixels high. Neighbours share 56 px (two patches). The cost: where there is no blank
run in reach, such as inside a long code block, the cut stays where it is and can split a line.
The 56 px overlap means that line is whole in the next screenshot.

**Compact detail is the default.** On a display scaled to 150%, a capture has 1.5 device pixels
for each page pixel. A capture that needs more than one screenshot is cut at one image pixel per
page pixel, which is what a 100% display would have sent. The capture in the pictures above makes
4 screenshots this way and 6 at full detail. A panel 1,920 device pixels wide makes half as many.
The cost: those extra pixels are discarded, and very small text can suffer. **Full detail** in
Settings keeps them. A capture that fits one screenshot is never scaled down, and the full image
always keeps every pixel.

**There is no "insert all" button.** Version 1 had one. It dispatched a synthetic paste event
with all the files. A synthetic event has `isTrusted` set to false, a site can refuse it, and in
practice the chat sites did. A button that fails without a message is worse than no button, so
version 2 removed it. You paste with your own Ctrl+V, and Spool's part is to have the next
screenshot on the clipboard when you do. The cost: one key press per screenshot. Spool pauses
after 20, because most chats take 20 images in a message.

**The card in another tab copies nothing until you click a number.** That card shows a capture of
one site inside a page of another site. If it wrote to the clipboard when it opened, a page that
may read the clipboard could get a screenshot you did not choose to give it. The card also
ignores a click while a page element covers it. The cost: one extra click per capture.

**Nothing is saved by default.** A capture can show private things, and most captures are pasted
once and never needed again. The images stay in memory for 60 minutes, or until the next capture.
**Save** writes the full image and the screenshots to a folder you chose, or to `Downloads/Spool`
if you chose none. A folder you chose never falls back to Downloads. The cost: if you close the
browser before you press **Save**, the capture is gone. **Save every capture** in Settings changes
this.

**No network access and no host permission.** Spool reaches a tab only through `activeTab`: the
one tab where you press its shortcut or its button, and only then. Its Content Security Policy
sets `connect-src 'none'`. The cost: you start Spool again in each tab, it cannot scroll a frame from
another site, and it cannot fetch its own updates.

### The six permissions

| Permission | What Spool uses it for |
|---|---|
| `activeTab` | To inject its page scripts into the tab where you start it, read that tab's address and capture the visible tab. |
| `scripting` | To inject those scripts on demand. The other way, content scripts on every site, needs host access. |
| `offscreen` | A hidden extension page that decodes, crops and stitches the images and holds them in memory. |
| `clipboardWrite` | To put a screenshot on the clipboard. Spool never reads the clipboard. |
| `storage` | Your settings, and one number that lets **Show in folder** find the last save. No image data. |
| `downloads` | To write to `Downloads/Spool` when you press **Save** and have chosen no folder. |

The [threat model](docs/threat-model.md) gives the reasoning for each one and lists the
permissions Spool does not ask for. The [privacy policy](docs/privacy.md) says what is held and
for how long. Two things from it belong here. Screenshot 1 goes on your clipboard when you
finish, and a clipboard history on your system can keep it; a setting turns that copy off. A web
page can tell that a capture is running on it.

## Limits

What Spool cannot do:

- Run on browser pages (`chrome://`), extension pages, the Chrome Web Store or the built-in PDF
  viewer.
- Run in private (Incognito) windows. This is on purpose.
- Scroll an area inside a frame from another site. Open the frame's address in its own tab.
- Capture faster than Chrome allows. Chrome permits two captures a second, so 20 screens take 11
  seconds or more, and the tab must stay visible.
- Hold a capture of any size. One image is at most 300,000 px high, and the default stop is
  100,000 page pixels.
- Paste for you. Spool puts an image on the clipboard, and a site that refuses an image paste
  refuses Spool's too.

What no person has checked yet:

- The numbered row on claude.ai, chatgpt.com and gemini while logged in. It is tested on test
  pages in Chromium. If a chat refuses a paste, please open an issue and name the site.
- Mac and Linux desktops. The automated tests run in Chromium on Linux, and the unit tests also
  run on macOS and Windows.
- The browser's "Allow on every visit" prompt for a save folder. Spool does not rely on it.

The [usage guide](docs/guides/using-spool.md#limits) has the full table, and the
[troubleshooting guide](docs/guides/troubleshooting.md) starts from what you see on screen.

## Documentation

For people who use Spool:
[install](docs/guides/install.md) ·
[update](docs/guides/update.md) ·
[use](docs/guides/using-spool.md) ·
[troubleshoot](docs/guides/troubleshooting.md) ·
[privacy](docs/privacy.md) ·
[changelog](CHANGELOG.md)

For people who work on it: Spool has no build step and no runtime dependency, so the zip you
install is the source you read. Start with [docs/development.md](docs/development.md) and
[CONTRIBUTING.md](CONTRIBUTING.md). [docs/architecture.md](docs/architecture.md) explains how the
parts work, [docs/contracts.md](docs/contracts.md) defines the interfaces between them,
[docs/browser-behavior.md](docs/browser-behavior.md) records what the browser was seen to do, and
[docs/threat-model.md](docs/threat-model.md) covers security. Maintainers release with
[docs/guides/releasing.md](docs/guides/releasing.md). The pictures on this page are made by
[docs/images/make](docs/images/make), which drives the extension on two made-up chat pages.

Report a vulnerability as [SECURITY.md](SECURITY.md) describes.

## License

MIT. See [LICENSE](LICENSE).
