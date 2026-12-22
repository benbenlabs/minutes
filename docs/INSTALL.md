# Install and recover Minutes

Check the [Chrome installation page](https://minutes.benbenlabs.com/download/) for available versions and their checksums. Before extracting a downloaded ZIP, compare its SHA-256 digest with all 64 characters in the matching checksum. Stop if they differ. Continue with [Open the extension](#open-the-extension). These instructions and the [illustrated guide](https://minutes.benbenlabs.com/guide/#t02) describe Minutes 3.0.1. Earlier versions may differ. Use fictional material in a new profile. Leave providers disconnected.

To build 3.0.1 yourself, use a clean checkout with the extension files at the root and the companion in `Data/`. Keep both directories together.

## Build from source

Use Node.js 24.19.0 and pnpm 11.19.0 for a matching build. The manifest requires Chrome 116 or newer. Use an up-to-date Chrome installation and a new profile. Leave other installations and browser profiles intact.

```sh
node --version
pnpm --version
pnpm install --frozen-lockfile --ignore-scripts
pnpm --dir Data install --frozen-lockfile --ignore-scripts
pnpm test
pnpm run build
node .github/scripts/check-artifacts.mjs
```

The test command runs a selected set of automated checks. Its success alone does not establish live meeting compatibility. The artifact check compares the local archive, each packaged source file and their SHA-256 inventory, then checks that the website contains no extension package.

## Open the extension

1. Extract your downloaded ZIP or the versioned ZIP from `dist/` to a new, stable folder. Keep this folder while the extension is installed.
2. In a new Chrome profile, visit `chrome://extensions`. Enable Developer mode and choose **Load unpacked**. Select the extracted folder containing `manifest.json`.
3. Open Minutes from the toolbar. Select **Try a sample** to explore a fictional meeting.
4. Create a vault. Store the passphrase and recovery key separately. Create a short sample note, close the panel, reopen it and confirm the note is present.
5. To try an import, save these fictional lines in a UTF-8 TXT file or paste them using **Import transcript → Zoom**. Enter the meeting title and start time. Inspect both lines before saving.

```text
[00:02] Lee: We agreed to open the workshop on Friday.
[00:09] Ari: I will bring the paper.
```

No meeting tab or AI account is needed. Google Meet and Zoom are import-only. Before using any live feature, review [platform limits](PLATFORMS.md) and [privacy and permissions](../SUPPORT.md#privacy-and-permissions). The local exercise does not establish live compatibility.

## Run the companion

Build from the repository root. For the portable Node option keep the generated server together with its public files. For static hosting serve only `Data/.output/static/` and follow [the routing contract](HOSTING.md). Never serve the repository, the build tree or `dist/` as a site.

```sh
pnpm --dir Data run build
```

In PowerShell, run the following in the same directory.

```powershell
$env:HOST = "127.0.0.1"
$env:PORT = "4173"
node Data/.output/server/index.mjs
```

On macOS or Linux, use this command.

```sh
HOST=127.0.0.1 PORT=4173 node Data/.output/server/index.mjs
```

Alternatively, after building, `pnpm --dir Data start` uses loopback and port 4173. Open [the local companion](http://127.0.0.1:4173/) in a fresh profile. The scheme, host and port determine the storage origin. Use the same profile and address to return to this vault. Keep existing companion bookmarks and data intact. Stop the local server with Ctrl+C. The extension and companion do not automatically exchange or synchronize meetings.

For matching offline help, open the generated `site/guide/index.html` directly. Contextual links in the extension use the bundled text guide. The hosted guide may be a different version.

## Back up, update and roll back

Keep the original files and a verified copy outside the browser profile. Store recovery material separately. Confirm the file arrived before relying on it. A local vault does not replace an independent backup.

| Extension backup | Scope and recovery |
| --- | --- |
| Encrypted library (`.mnlibrary`) | Saved notes, transcripts and Briefs. Keep the vault passphrase from export or the matching recovery key. Private settings and provider keys are excluded. |
| Project (`.mnproject`) | Assigned records, reviews, task history and original slides. Restore with the extension and the file’s own passphrase. A mask on an exported report does not change the original image. |
| Selected originals (`.mnevidence`) | Keep the matching meeting and the file passphrase. This file covers only selected slide originals. |

The companion’s own library backup can retain additional saved versions and drafts. A retained original may still be too large to restore as an editable copy. Protect unencrypted JSON, Markdown, image downloads and clipboard copies separately.

### Before changing builds

- Before changing installations, restore a copy in an isolated profile. Verify counts, final remarks, linked evidence and project membership. A key alone cannot recreate missing data.
- To update an unpacked installation, preserve the old directory and a verified backup. Try the new folder in a separate profile first. A different unpacked folder can change the extension ID. A different ID, browser profile or website origin can have a different vault.
- To roll back, stop the new server or disable the new extension in the separate profile. Return to the previous build, original profile and original origin. Use a verified compatible backup if restoration is necessary. Do not point an older build at a newly migrated vault without confirming compatibility.
- Clearing browser storage or removing the extension can discard local data. Confirm that independent recovery works before uninstalling.
