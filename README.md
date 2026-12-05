# Spool

Spool screenshots a whole scrolling chat or page and gets it ready for your AI. Select. Scroll. Paste.

<!-- Demo: add a short screen recording or GIF of a capture here. -->

Chat threads, long documents and mail lists scroll inside a panel, so a normal screenshot cuts
them off. With Spool you click the panel and Spool scrolls it. Spool joins the steps into one tall
image. It also cuts that image into AI screenshots, each sized so an AI can read every line
without shrinking it. A short capture is one screenshot.

Spool copies first. When you finish a capture, Spool:

1. Puts screenshot 1 on your clipboard. Paste it with Ctrl+V (Cmd+V on a Mac).
2. Leaves a numbered row on the screen. Click a number to copy that screenshot. Each number keeps
   its state, so you can see which ones you have pasted.
3. Writes no files. Press **Save** when you want files.

For a long capture, paste screenshot 1, and Spool puts screenshot 2 on the clipboard after the
paste. Press Ctrl+V once for each screenshot. This works in the tab you captured. In any other
browser tab, press Alt+Shift+V, click 1, then paste once for each screenshot. For a desktop app or
a terminal, click **Desktop app** on the numbered row. It opens a small window with the same
numbers.

Spool needs Chrome 120 or later, or another Chromium browser such as Brave, Edge or Perplexity
Comet. It has no account, no server and no network access.

What nobody has checked yet:

- The numbered row has not been tried on claude.ai, chatgpt.com or gemini while logged in. It is
  tested against test pages in Chromium on Windows. If a chat refuses a paste, tell us.
- Mac and Linux have not been tried by a person. Automated tests run in Chromium on Linux, and the
  unit tests also run on macOS and Windows.
- The browser's "Allow on every visit" prompt for a save folder has not been seen on screen for
  an extension.

## Install

If someone sent you a Chrome Web Store link, open it, click **Add to Chrome** and go to "Set it
up" below. Otherwise install from GitHub. On Windows, it takes three steps:

1. **Download.** Click
   [spool.zip](https://github.com/swarnavspujari/spool/releases/latest/download/spool.zip). The
   link is the same for every version and gives the newest release.
2. **Unpack.** Open your Downloads folder, right-click `spool.zip`, click **Extract All...**, and
   set the folder to `Documents\Spool` (click **Browse...**, click **Documents**, click **Select
   Folder**, type `\Spool` at the end of the box). Click **Extract**. Keep this folder: do not
   move or rename it.
3. **Load.** Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**,
   pick the `Spool` folder in Documents and click **Select Folder**.

On a Mac or Linux, download the same file, unzip it into a folder you will keep, for example
`Documents/Spool`, and do step 3. `spool.zip` is a copy of the `spool-<version>.zip` on the
[release page](https://github.com/swarnavspujari/spool/releases/latest), byte for byte, so it has
the same SHA-256 hash.

**Set it up.** Pin Spool from the puzzle-piece menu. A Welcome tab opens and shows the three steps
of a capture. There is nothing to set up. Spool saves no files until you press **Save**.

The [install guide](docs/guides/install.md) has every click for Windows, Mac and Linux.

## Use

1. Open a long page and press the start shortcut, or click the Spool button in the toolbar.
2. Click a panel, or drag a box around the area. Spool starts scrolling by itself, down to the end
   and then up to the top. Click **Stop** (or press A) to take over, and use **Scroll** (or Space)
   to step by hand.
3. Click **Copy** (or press Enter). Screenshot 1 is on your clipboard.
4. Paste it into your chat with Ctrl+V. For a long capture, press Ctrl+V once more for each
   screenshot. Spool loads the next one after each paste.
5. In another browser tab, press Alt+Shift+V first. It opens the same numbered row there and copies
   nothing until you click 1, so a page cannot receive a screenshot you did not choose. Then paste
   once for each screenshot. In a desktop app or a terminal, click **Desktop app** on the row, and
   use the small window.
6. To keep files, press **Save**.

The [usage guide](docs/guides/using-spool.md) covers scrolling up, floating bars, long captures and
Settings.

## Shortcuts

| Action | Windows and Linux | Mac |
|---|---|---|
| Start a capture | Alt+Shift+S | Control+Shift+S |
| Paste the last capture, one screenshot at a time (in any browser tab) | Alt+Shift+V | Control+Shift+V |
| Paste a screenshot | Ctrl+V | Cmd+V |

Paste with Ctrl+V, not Ctrl+Shift+V. Ctrl+Shift+V is the browser's paste-as-plain-text command, so
an image on the clipboard pastes nothing. Spool does not bind it. On a Mac the same holds for
Cmd+Shift+V.

Change the first two on `chrome://extensions/shortcuts`. If another extension owns a key, the
browser leaves it empty until you choose another.

## Where your files go

Spool writes no files until you press **Save** on the toast or on the capture page. The setting
**Save every capture** (off by default) saves at once.

Where **Save** writes:

- **A folder you chose in Settings** (**Choose a folder**, for example Pictures). Spool makes a
  `Screenshots` folder in it and writes only there. The browser grants a whole folder at a time,
  so it grants Pictures, and Spool writes only inside `Screenshots`.
- **`Downloads/Spool`**, when you have chosen no folder.

```text
Pictures/Screenshots/
  Spool 2026-11-07 14.30.05 Inbox - Mail.png            the full image
  Spool for AI/
    Spool 2026-11-07 14.30.05 Inbox - Mail/
      screenshot-01-of-05.png                           the AI screenshots
      screenshot-02-of-05.png
      ...
```

A short capture that already fits one image saves one file. Spool never overwrites a file: a name
that exists gets ` (2)`.

Your browser may forget its permission for a folder when you close the Spool tabs, and after a
restart. Then **Save** needs one click on the capture page, and Spool opens that page for you. Spool
never writes to Downloads in place of a folder you chose. If the browser offers **Allow on every
visit**, choose it.

## Privacy

Spool makes no network request. It has no host permission, and its Content Security Policy blocks
network access from its pages. Captured images stay in memory until you press **Save** (or turn on
auto-save). The full policy is in [docs/privacy.md](docs/privacy.md). The reason for each
permission is in [docs/threat-model.md](docs/threat-model.md).

Two things to know. Screenshot 1 goes on your clipboard when you finish, and clipboard history on
your system can keep it. Turn that off in Settings with "Copy screenshot 1 when you finish". Also,
a web page can tell that a capture runs, so look at your screenshots before you give them to an AI
when the page is not yours.

## Updating

A Chrome Web Store install updates itself within a few hours. A zip install updates when you
replace the contents of the same folder with the newest `spool.zip` and click **Reload** on the
Spool card at `chrome://extensions`. Keep the folder path. The browser derives the extension ID
from it, and a new path loses your settings. Read the release notes first: an unpacked extension
does not ask you to approve a new permission.

On Windows, open PowerShell (press the Windows key, type `PowerShell`, press Enter), paste this
block and press Enter. It downloads the newest `spool.zip` and replaces the files in
`Documents\Spool`:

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

Then open `chrome://extensions` and click **Reload** on the Spool card. The
[update guide](docs/guides/update.md) explains the block, and has the steps for doing it by hand
and for Mac and Linux.

## Troubleshooting

- **Ctrl+Shift+V pastes nothing.** Use Ctrl+V (Cmd+V on a Mac).
- **Nothing was saved.** That is the default. Press **Save** on the toast. If Settings shows a
  folder that Chrome has not allowed, **Save** opens the capture page, where one click asks the
  browser.
- **A chat does not take the paste, or I need the next screenshot.** Click the next number on the
  row, or press Space in the small window.
- **Spool does nothing on this page.** Spool cannot run on browser pages, the Chrome Web Store, the
  built-in PDF viewer or in private windows. Try a normal web page.

The [troubleshooting guide](docs/guides/troubleshooting.md) has more.

## Development

There is no build step and no runtime dependency. Start with
[docs/development.md](docs/development.md), then read [CONTRIBUTING.md](CONTRIBUTING.md) for the
rules. [docs/architecture.md](docs/architecture.md) explains how the parts work and
[docs/contracts.md](docs/contracts.md) defines the interfaces between them. Maintainers: see
[docs/guides/releasing.md](docs/guides/releasing.md) and
[docs/guides/publishing-to-chrome-web-store.md](docs/guides/publishing-to-chrome-web-store.md).
Report a vulnerability as described in [SECURITY.md](SECURITY.md).

## License

MIT. See [LICENSE](LICENSE).
