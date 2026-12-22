# Serving Minutes 3.0.1

The companion uses local browser storage. Keep the public scheme, hostname, default HTTPS port and application root unchanged. The product starts at /overview/. Keep the two sites on separate origins. Moving the companion to a different origin can leave an existing vault unreachable.

## Build from reviewed source

Start from [the installation instructions](INSTALL.md). Run `pnpm --dir Data run build` with the frozen dependencies. The build renders the companion via a short-lived Node process on loopback. No deployment login, cloud runtime or provider keys are required. A neutral checkout uses the studio name in text. Keep the official studio artwork separate from the source license.

## Static directory

Use a new empty web root containing only the contents of `Data/.output/static/`. Retain case and directory structure. Never upload the repository, `.output/server`, `dist`, development files, source maps, secrets, review ZIPs or checksums to the web root. Keep matching source and notices available. For the official site, set `MINUTES_SOURCE_REVISION` to the full 40-character lowercase Git commit ID of the clean checkout before building. Verify the resulting link under `/licenses/` against the public tree before routing traffic. Unset the variable for an unversioned local build.

| Request | Required behavior |
| --- | --- |
| / | index.html, with the full query preserved |
| /support, /privacy, /known-issues, /changelog | Serve the corresponding HTML file internally, keeping the browser URL and query |
| /overview/, /features/, /guide/, /demo/, /download/, /licenses/, /security/, /whats-new/ | Serve the directory index. Add the trailing slash on directory requests |
| /app/manifest.webmanifest and /app/manifest.json | Serve identical application/manifest+json bytes. Preserve start URL, scope and icon paths |
| /app/install.css | Serve as text/css for home-screen instructions |
| /assets/, /media/, /licenses/ | Serve only named files, with the correct type. Allow the licenses index |
| Missing files and unknown routes | Return a real 404. Never substitute the application shell or a review download |

When migrating existing installations, keep any previous manifest and tutorial URLs working through exact, same-origin host aliases. Keep those deployment-specific rules outside the portable source. Never redirect a vault to a new origin.

Host approved downloads separately from the site build. Preserve the original 2.6.0 files at `/minutes-chrome.zip` and `/minutes-chrome.zip.sha256` in either configuration. Verify their bytes and checksums before any switch.

By default, `/download/` links only to those two files. Set `MINUTES_DOWNLOAD_301=1` when building only if separately approved downloads are ready at all four paths below.

- `/downloads/minutes-chrome-v3.0.1.zip`
- `/downloads/minutes-chrome-v3.0.1.zip.sha256`
- `/downloads/minutes-chrome-v2.6.0.zip`
- `/downloads/minutes-chrome-v2.6.0.zip.sha256`

This setting changes only the links and copy on the installation page. It never copies a ZIP or checksum into the site. Check the ZIP manifest version and SHA-256 against the matching record at every published URL. Keep the original files available when reverting the site.

The legacy install query can display iOS instructions on the client. Require JavaScript for the interactive app. Preserve Fragments and searches in the guide. The offline guide can also be opened from `site/guide/index.html`. Do not promise a complete offline browser application.

## Host requirements

Use HTTPS. Apply `Content-Security-Policy: frame-ancestors 'none'`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer` as HTTP response headers including on error pages. Disable listings. Revalidate documents, manifests, icons and unversioned files with `Cache-Control: no-cache`. Only content-hashed assets may use a one-year immutable cache. Check actual responses at the edge. Keep previous hashed assets available during any switch so a loaded page can complete its work.

The portable fallback uses Node.js 24.19.0 with the matching `.output/server` and `.output/public`. Run `pnpm --dir Data start` on loopback behind an HTTPS proxy that enforces the same protections. Do not expose a development server. Verify the app and install query on the intended runtime before directing traffic.

## Reversal

Keep the previous compatible deployment and routing snapshot available. Stop a switch for broken deep links, incorrect frame or cache headers, unexpected requests, missing saves or any vault mismatch. Restore the previous server, assets and routing together. Never clear local storage, credentials or profiles. Confirm reopen from an independent compatible synthetic copy before resuming changes.
