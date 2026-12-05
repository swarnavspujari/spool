# Install Spool

This guide tells you how to install Spool in your browser. The procedure takes about five minutes.

You must have Chrome 120 or later. Brave, Edge and Perplexity Comet are Chromium browsers, and the
steps are almost the same. Only Chrome has been tested. No person has tested Spool on a Mac or on
Linux. If a step is different on your computer, please tell us.

There are two procedures. Use one of them.

- **The Chrome Web Store.** Use this procedure if a person sent you a store link. Your browser
  installs Spool and updates it.
- **The zip file.** Use this procedure if you have no store link. You extract a file into a
  folder, and you update Spool yourself.

After the procedure, read [The first run](#the-first-run) and [Do a first capture](#do-a-first-capture).

## Install from the Chrome Web Store

1. Open the link that you received.
2. Click **Add to Chrome**. In Brave, the button is **Add to Brave**. In Edge, the button is
   **Get**.
3. Read the box that opens. It says that Spool can "Modify data you copy and paste" and "Manage
   your downloads".
4. Click **Add extension**. A tab with the title "Welcome to Spool" opens.
5. Click the puzzle-piece icon at the top right of the browser. A list of extensions opens.
6. Click the pin icon on the right of **Spool**. The Spool button shows in the toolbar.

Spool uses the first permission to put a screenshot on the clipboard. It uses the second
permission to put files in your Downloads folder when you press **Save**.

## Install from the zip file

> **Note:** The browser identifies an unpacked extension by the path of its folder. Do not move
> the `Spool` folder after you install it. Do not change its name. If the path changes, Spool
> starts again with default settings.

The download link is the same for each version: `https://github.com/swarnavspujari/spool/releases/latest/download/spool.zip`. It always gives the newest release. The
[release page](https://github.com/swarnavspujari/spool/releases/latest) has the release notes.

### Windows

**Download the zip file**

1. Click [spool.zip](https://github.com/swarnavspujari/spool/releases/latest/download/spool.zip).
   Chrome puts `spool.zip` in your **Downloads** folder.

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

If the folder window shows only one folder, the files are one level too deep. Move them up into
`Documents\Spool`.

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

### Mac

No person has tested these steps on a Mac. The names of some buttons can be different.

1. Click [spool.zip](https://github.com/swarnavspujari/spool/releases/latest/download/spool.zip).
   Chrome puts `spool.zip` in your Downloads folder.
2. Open Finder.
3. Click **Documents** in the sidebar.
4. Make a new folder with the name `Spool`.
5. Click **Downloads** in the sidebar.
6. Double-click `spool.zip`. Finder makes a folder that contains `manifest.json` and a folder
   `src`.
7. Open the folder that Finder made.
8. Press the Command key and the A key at the same time. All the items are selected.
9. Move the selected items into the `Spool` folder in Documents. The file
   `Documents/Spool/manifest.json` now exists.
10. Open Chrome.
11. Type `chrome://extensions` in the address bar.
12. Press Return. The Extensions page opens.
13. Set the **Developer mode** switch to on. The switch is at the top right of the page.
14. Click **Load unpacked**. A window opens.
15. Select the `Spool` folder in Documents.
16. Click the button that confirms the folder (**Select** or **Open**). A card with the name
    "Spool" shows on the page.
17. Click the puzzle-piece icon at the top right of Chrome.
18. Click the pin icon on the right of **Spool**.

### Linux

No person has tested these steps on a Linux desktop.

> **Note:** If your browser is a Snap or a Flatpak package, keep the folder in your home folder.
> Do not use a hidden folder. The sandbox of the package can block a hidden folder.

1. Click [spool.zip](https://github.com/swarnavspujari/spool/releases/latest/download/spool.zip).
   Chrome puts `spool.zip` in your Downloads folder.
2. Open a terminal.
3. Run this command:

   ```text
   mkdir -p ~/Spool && unzip ~/Downloads/spool.zip -d ~/Spool
   ```

4. Make sure that the file `~/Spool/manifest.json` exists. If it is one folder deeper, move the
   files up.
5. Open Chrome.
6. Type `chrome://extensions` in the address bar.
7. Press Enter. The Extensions page opens.
8. Set the **Developer mode** switch to on. The switch is at the top right of the page.
9. Click **Load unpacked**. A window opens.
10. Select the `Spool` folder in your home folder.
11. Click the button that confirms the folder (**Select** or **Open**). A card with the name
    "Spool" shows on the page.
12. Click the puzzle-piece icon at the top right of Chrome.
13. Click the pin icon on the right of **Spool**.

### Brave, Edge and Comet

The steps are the same. The address is `brave://extensions`, `edge://extensions` or
`comet://extensions`. If Comet does not open its address, use `chrome://extensions`. Only Chrome
has been tested. If a browser refuses the folder, use Chrome.

### Examine the download (optional)

`spool.zip` is the same file as `spool-<version>.zip` on the release page. The bytes are equal,
so the SHA-256 hash is equal. The release notes show the hash. Each release also has a
`spool-<version>.zip.sha256` file, which names the versioned zip.

Windows:

1. Open PowerShell in your Downloads folder.
2. Run `Get-FileHash .\spool.zip -Algorithm SHA256`.
3. Compare the result with the hash in the release notes.

Mac and Linux:

1. Open a terminal in your Downloads folder.
2. Run `shasum -a 256 spool.zip`.
3. Compare the result with the hash in the release notes.

## The first run

When the installation is complete, a tab with the title "Welcome to Spool" opens. It shows the
three steps of a capture and the two shortcuts. You do not have to set anything. If you close the
tab, you lose nothing.

Spool puts screenshot 1 on your clipboard when you finish a capture. It writes no files until you
press **Save**.

If you want a different folder for your files, do these steps:

1. Right-click the Spool button in the toolbar. A menu opens.
2. Click **Options**. The Settings page of Spool opens.
3. Find the group "Saving".
4. Click **Choose a folder**.

The usage guide has more information about [the save folder](using-spool.md#saving).

## Do a first capture

The shortcuts in these steps are for Windows and Linux. On a Mac, use Control+Shift+S,
Control+Shift+V and Cmd+V.

1. Open a page that has a long chat or a long list.
2. Press Alt+Shift+S. A bar at the top of the page says "Click a panel or drag an area".
3. Click the panel that you want. Spool scrolls it down to the end and then up to the top.
4. Click **Copy** when the scroll stops. A card shows at the bottom right of the page.
5. Read the card. For a short capture, it says "Copied". For a long capture, it shows a row of
   numbers. Its title is, for example, "Screenshot 1 of 4 is on your clipboard".
6. Click in the message box of your chat.
7. Press Ctrl+V. The chat receives screenshot 1.
8. For a long capture, press Ctrl+V again for each screenshot. Spool puts the next screenshot on
   the clipboard after each paste.
9. If you want files, click **Save** on the card.

To paste into a chat in a different tab, do these steps:

1. Open the tab of the chat.
2. Press Alt+Shift+V. A card with the same row of numbers opens.
3. Click **1**.
4. Click in the message box of the chat.
5. Press Ctrl+V one time for each screenshot.

> **Note:** Use Ctrl+V. Do not use Ctrl+Shift+V. Ctrl+Shift+V pastes text only, so an image does
> not appear.

You can change the two Spool shortcuts on the page `chrome://extensions/shortcuts`. The
[usage guide](using-spool.md) describes each button. If a step does not work, read the
[troubleshooting guide](troubleshooting.md).

## Update and remove

To update Spool, use the [update guide](update.md).

To remove Spool, do these steps:

1. Open `chrome://extensions`.
2. Click **Remove** on the Spool card. A box opens.
3. Click **Remove** in the box.

The files that you saved stay in their folder. Delete them yourself if you do not want them.
