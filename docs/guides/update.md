# Update Spool

The update procedure depends on the source of your installation. To find the source, do these
steps:

1. Open `chrome://extensions`.
2. Click **Details** on the Spool card.
3. Find the line **Source**. If it says "Chrome Web Store", Spool came from the store. If it shows
   "Loaded from" and a folder path, Spool came from the zip file.

## If you installed from the Chrome Web Store

You do not have to do anything. Your browser installs a new version automatically, usually in a
few hours.

To get the new version now, do these steps:

1. Open `chrome://extensions`.
2. Set the **Developer mode** switch to on. The switch is at the top right of the page.
3. Click **Update**.
4. Set the **Developer mode** switch to off.
5. Click **Details** on the Spool card. The page shows the version number.

If an update adds a permission, your browser disables Spool and asks you to accept the
permission. Read the message. Accept it if you want the update. The release notes list each
change of permission.

## If you installed from the zip file

You update Spool yourself, and you must keep the same folder. The browser calculates the ID of
Spool from the path of the folder. If the path changes, the ID changes. Then Spool starts again
with default settings, default shortcuts and no save folder.

The download link is the same for each version: `https://github.com/swarnavspujari/spool/releases/latest/download/spool.zip`. It always gives the newest release.

> **Note:** Read the [release notes](https://github.com/swarnavspujari/spool/releases/latest) before you update. The browser does not ask you to
> approve a new permission of an unpacked extension.

> **Note:** If you are in the middle of a capture, finish it before you update. **Reload** stops
> a capture.

There are two procedures for Windows. The first procedure uses only clicks. The second procedure
uses one block of PowerShell and is shorter. Use one of them.

### Windows: clicks only

These steps are for an installation in `Documents\Spool`, as the [install guide](install.md)
tells you. If your folder is different, use your folder in steps 6, 7, 15 and 16.

**Download the new zip file**

1. Press the Windows key and the E key at the same time. File Explorer opens.
2. Click **Downloads** in the list on the left.
3. If the folder has an old `spool.zip`, click it one time. If it has none, go to step 5.
4. Press the Delete key. If an old file stays, Chrome gives the new file a different name.
5. Click [spool.zip](https://github.com/swarnavspujari/spool/releases/latest/download/spool.zip).
   Chrome puts the new `spool.zip` in your **Downloads** folder.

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

You do not have to load your open web pages again. Spool injects its scripts each time you start
a capture.

### Windows: one PowerShell block

The block does steps 1 to 18 of the procedure above. This is what it does:

- It makes sure that `Documents\Spool` contains Spool. If not, it stops.
- It downloads the newest `spool.zip` into a temporary folder and extracts it there.
- It makes sure that the download is a zip file and that it contains Spool. If not, it stops.
- It deletes the files in `Documents\Spool` and copies the new files into it. The folder itself
  stays, so Spool keeps its ID and your settings.
- It deletes the temporary folder.

If your folder is not `Documents\Spool`, change the line that starts with `$dir =`. For example,
`$dir = 'D:\Tools\Spool'`.

1. Press the Windows key.
2. Type `PowerShell`.
3. Press Enter. A PowerShell window opens.
4. Select all the lines of the block below.
5. Press Ctrl+C.
6. Click in the PowerShell window.
7. Press Ctrl+V. If a box warns you about multiple lines, click **Paste anyway**.
8. Press Enter. If the window shows only `>>`, press Enter again.
9. Read the last line. A green line says "Done. Now click Reload on the Spool card." A red line
   gives the cause of the stop. It also says if your folder changed.
10. Do steps 19 to 23 of the procedure above. In step 22, you click **Reload** on the Spool card.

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

### Mac and Linux

No person has tested these steps on a Mac or on a Linux desktop.

1. Click [spool.zip](https://github.com/swarnavspujari/spool/releases/latest/download/spool.zip).
   Chrome puts `spool.zip` in your Downloads folder.
2. Open the folder where Spool is installed, for example `Documents/Spool` or `~/Spool`.
3. Delete all the items in the folder. Do not delete the folder itself. Do not make a new folder.
4. Extract the zip file into the same folder:
   - Mac: double-click `spool.zip` in Downloads. Open the folder that Finder makes. Move all its
     items into the `Spool` folder.
   - Linux: run `unzip -o ~/Downloads/spool.zip -d ~/Spool`.
5. Make sure that `manifest.json` is directly in the `Spool` folder.
6. Open `chrome://extensions`.
7. Click **Reload** on the Spool card. **Reload** is the circular arrow on the card.
8. Click **Details** on the Spool card. The page shows the new version number.

### Examine the download (optional)

`spool.zip` is the same file as `spool-<version>.zip` on the release page. The bytes are equal,
so the SHA-256 hash is equal. The `.sha256` file on the release page names the versioned zip.
Thus, compare your result with the hash that the release notes show.

- Windows: in PowerShell, run `Get-FileHash .\spool.zip -Algorithm SHA256`.
- Mac and Linux: in a terminal, run `shasum -a 256 spool.zip`.

## Update from version 1 to version 2

Version 2 copies first and saves only when you tell it to. After you click **Reload**:

- Your settings stay. A folder that you selected in version 1 stays.
- Spool writes no files when you finish a capture. Press **Save** on the card when you want
  files. To save each capture automatically, as version 1 did, set "Save every capture" to on in
  Settings.
- "Insert N screenshots" is removed. Press Alt+Shift+V in a tab to open the numbered row. Click
  **1**. Then press Ctrl+V one time for each screenshot.
- The default overlap is now 160 px, and the default maximum length is now 100,000 px. A value
  that you set yourself stays.

The [changelog](../../CHANGELOG.md) lists all the changes.

## Move from the zip file to the Chrome Web Store

The store version has a different ID, so it does not get the settings of the zip version. It
starts with default settings. If you had a save folder, select it again in Settings.

1. Install Spool from the store link. The [install guide](install.md) has the steps.
2. Open `chrome://extensions`.
3. Click **Remove** on the card of the zip version. If you keep two versions, the two use the
   same shortcuts.
4. Delete the old `Spool` folder if you do not want it. The files that you saved are in a
   different folder and stay.

## If an update did not work

- **The version number did not change.** For the store, start the browser again and do the steps
  to get the new version now. For the zip file, make sure that `manifest.json` is directly in the
  `Spool` folder. Then click **Reload** again.
- **Spool lost its settings.** The path of the folder changed, so the ID changed. Put the files
  back in the initial folder if you can. If you cannot, set Spool again. The
  [troubleshooting guide](troubleshooting.md) has more information.
- **The card shows an error.** Click **Errors** on the card and read the message. If it names a
  file that is not there, the files were not all extracted. Do the update procedure again.
