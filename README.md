# Spool

Spool screenshots a whole scrolling chat or page and gets it ready for your AI. Select. Scroll. Paste.

<!-- Demo: add a short screen recording or GIF of a capture here. -->

Chat threads, long documents and mail lists scroll inside a panel, so a normal screenshot cuts
them off. With Spool you drag a box around the panel and scroll it. Spool joins the steps into one
tall image. It also cuts that image into AI screenshots, each sized so an AI can read every line
without shrinking it.

When you click **Copy & save**, Spool:

1. Copies the full image to your clipboard. Paste it with Ctrl+V (Cmd+V on a Mac).
2. Saves the full image and the AI screenshots to a folder on your computer.
3. Keeps the AI screenshots ready. In your chat tab, press the Insert last capture shortcut to add
   all of them to your message at once.

Spool needs Chrome 120 or later, or another Chromium browser such as Brave, Edge or Perplexity
Comet. It has no account, no server and no network access.

Spool is tested in Chromium with automated tests on Linux, and its unit tests also run on macOS and
Windows. Nobody has used it yet on a real Mac or a real Linux desktop. Treat those two as
unverified, and please report what you find.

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

**Set it up.** Pin Spool from the puzzle-piece menu. A Welcome tab opens. Click **Save to
Pictures › Screenshots** and approve the browser's prompt.

The [install guide](docs/guides/install.md) has every click for Windows, Mac and Linux.

## Use

1. Open a long page and press the start shortcut, or click the Spool button in the toolbar.
2. Click a panel, or drag a box around the area.
3. Click **Scroll** (or press Space) until you reach the end, or click **Auto**.
4. Click **Copy & save** (or press Enter).
5. Paste into your chat with Ctrl+V, or use the Insert last capture shortcut in a browser chat tab.

The [usage guide](docs/guides/using-spool.md) covers scrolling up, sticky bars, long captures and
Settings.

## Shortcuts

| Action | Windows and Linux | Mac |
|---|---|---|
| Start a capture | Alt+Shift+S | Control+Shift+S |
| Insert last capture (in your chat tab) | Alt+Shift+V | Control+Shift+V |
| Paste the full image | Ctrl+V | Cmd+V |

Paste with Ctrl+V, not Ctrl+Shift+V. Ctrl+Shift+V is the browser's paste-as-plain-text command, so
an image on the clipboard pastes nothing. Spool does not bind it. On a Mac the same holds for
Cmd+Shift+V.

Change the first two on `chrome://extensions/shortcuts`. If another extension owns a key, the
browser leaves it empty until you choose another.

## Where your files go

The default folder is `Pictures/Screenshots`. The Welcome tab sets it with one click. The browser
grants Spool access to your Pictures folder, because a browser grants a whole folder at a time.
Spool writes only inside `Screenshots`.

```text
Pictures/Screenshots/
  Spool 2026-11-07 14.30.05 Inbox - Mail.png            the full image
  Spool for AI/
    Spool 2026-11-07 14.30.05 Inbox - Mail/
      screenshot-01-of-05.png                           the AI screenshots
      screenshot-02-of-05.png
      ...
```

A short capture that already fits one image saves only the full image. Spool never overwrites a
file: a name that exists gets ` (2)`.

Your browser may forget its permission for the folder when you close the tab where you picked it,
and after a restart. The first capture after that can land in `Downloads/Spool`. The toast says so
and offers a one-click **Reconnect**. Click it and choose **Allow on every visit**, and the browser
stops forgetting.

## Privacy

Spool makes no network request. It has no host permission, and its Content Security Policy blocks
network access from its pages. Captured images stay in memory until you finish, then go to your
clipboard and your folder. The full policy is in [docs/privacy.md](docs/privacy.md). The reason for
each permission is in [docs/threat-model.md](docs/threat-model.md).

Two things to know. Spool copies the full image to your clipboard on every **Copy & save**, and
clipboard history on your system can keep it. Turn that off in Settings with "Copy the full image
when you finish". Also, a web page can tell that a capture runs, so look at your screenshots before
you give them to an AI when the page is not yours.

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
- **Files land in Downloads, not Pictures.** The browser forgot the folder permission, which can
  happen on the first capture after you close the Welcome tab. Click **Reconnect** on the toast,
  and choose **Allow on every visit**.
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
