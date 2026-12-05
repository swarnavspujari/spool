# Update Spool

How you update depends on how you installed. If you are not sure, open `chrome://extensions` and
click **Details** on the Spool card. Under **Source**, "Chrome Web Store" means the store. A folder
path next to "Loaded from" means the zip.

## Installed from the Chrome Web Store

Do nothing. Your browser checks for updates every few hours and installs a new version by itself.
To get it sooner, restart your browser.

To force a check:

1. Open `chrome://extensions`.
2. Turn on **Developer mode** at the top right.
3. Click **Update**.
4. Turn **Developer mode** off again.

To see which version you have, click **Details** on the Spool card. The version is also at the
bottom of Spool's Settings page.

If an update asks for a new permission, your browser turns Spool off and asks you to accept the
new permission. Read it, and accept it if you want the update. The release notes list every
permission change.

## Installed from the zip

You update by hand, and you must keep the same folder. The browser derives Spool's ID from the
folder's location. If the location changes, the ID changes, and Spool starts again with default
settings, default shortcuts and no chosen folder.

Every release has the same download link, which always gives the newest version:
`https://github.com/swarnavspujari/spool/releases/latest/download/spool.zip`. The
[release page](https://github.com/swarnavspujari/spool/releases/latest) has the release notes.
Read them first. They list any permission change, because an unpacked extension does not ask you
to approve one.

### Windows: paste one block

This block downloads the newest `spool.zip` and replaces the files in `Documents\Spool`. The
folder itself stays, so Spool keeps its ID and your settings. A file that the new version no
longer has is removed too. The block unpacks the download into a temporary folder first, and it
changes your Spool folder only when that worked and the download is Spool. It assumes that you
installed Spool in `Documents\Spool`, as the [install guide](install.md) says. If you used
another folder, change the `$dir =` line to that folder, for example `$dir = 'D:\Tools\Spool'`.

1. Press the Windows key, type `PowerShell` and press Enter. A window opens.
2. Select the whole block below and copy it with Ctrl+C.
3. Click inside the PowerShell window and paste with Ctrl+V. If a box warns about pasting
   several lines, click **Paste anyway**.
4. Press Enter. If the window only shows `>>` and nothing runs, press Enter once more.
5. Wait for the green line "Done. Now click Reload on the Spool card." A red line means that
   the update stopped. It also says whether your Spool folder was changed.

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

Then click **Reload** on the Spool card:

1. Open Chrome. Type `chrome://extensions` in the address bar and press Enter.
2. On the Spool card, click the circular arrow, **Reload**.
3. Click **Details** and check the version.

### By hand (Windows, Mac and Linux)

1. Download `spool.zip` with the link above.
2. Open the folder where Spool is installed, for example `Documents/Spool`. Delete everything
   **inside** it. Do not delete the folder itself, and do not make a new one.
3. Unzip the new zip so that its files land in that same folder. `manifest.json` must be directly
   inside it.
   - Windows: right-click the zip, choose **Extract All...**, click **Browse**, pick the `Spool`
     folder, and click **Extract**. If a new folder appears inside, move its contents up one level
     and delete the empty folder.
   - Mac: double-click the zip. Select everything in the new folder and drag it into the `Spool`
     folder.
   - Linux: run `unzip -o ~/Downloads/spool.zip -d ~/Spool`.
4. Open `chrome://extensions`. On the Spool card, click the circular arrow, **Reload**.
5. Click **Details** and check the version.

You do not need to reload the web pages you have open. Spool injects its scripts again each time
you start a capture. If you are in the middle of a capture, finish it before you reload, because
a reload ends it.

### Check the download (optional)

`spool.zip` is the same file as `spool-<version>.zip` on the release page: the bytes are equal, so
the SHA-256 hash is equal. The `.sha256` file on the release page names the versioned zip, so
compare the hash that the release notes print. In PowerShell, run
`Get-FileHash .\spool.zip -Algorithm SHA256`. On a Mac or Linux, run `shasum -a 256 spool.zip`.

## Updating from 1.x to 2.0

Spool 2.0 copies first. After you reload:

- Your settings stay, and so does a folder that you chose.
- Finishing a capture writes no files any more. Press **Save** on the toast when you want files, or
  turn on "Save every capture" in Settings to get the 1.x behaviour back. It is off, also for an
  existing install.
- "Insert N screenshots" is gone. Press Alt+Shift+V in a tab to open the numbered row, click 1,
  and press Ctrl+V once for each screenshot.
- The defaults for the overlap (160 px) and the maximum length (100,000 px) are new. A value that
  you chose yourself stays.

The [release notes](https://github.com/swarnavspujari/spool/releases/latest) list the rest.

## Move from the zip to the store

The store version has its own ID, so it does not share settings with the zip version. It starts
with defaults. If you want files, choose a folder in Settings again.

1. Install Spool from the store link. See the [install guide](install.md).
2. On `chrome://extensions`, remove the zip copy of Spool. Two copies would both claim the same
   shortcuts.
3. Delete the old Spool folder if you like. Your saved screenshots are in your own folder and stay.

## When an update did not work

- **The version did not change.** For the store: restart the browser, then force a check as above.
  For the zip: check that `manifest.json` is directly in the folder and not one level deeper, then
  click **Reload** again.
- **Spool lost its settings.** The folder moved, so the ID changed. Put the files back in the
  original folder if you can, or set Spool up again. See the
  [troubleshooting guide](troubleshooting.md).
- **The card shows an error.** Click **Errors** or **Details** and read the message. If it names a
  missing file, the unzip was incomplete. Delete the contents of the folder and unzip again.
