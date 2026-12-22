# Maintaining the Minutes guide

One set of articles produces the illustrated web guide and a text edition bundled with the extension. Both can be read offline. Generate both from the repository root with the project’s Node version. The guide uses Node built-ins and needs no dependency install.

```sh
node site/guide/generate.mjs
node site/guide/verify.mjs
```

The generator writes `site/guide/index.html` and `guide.html` at the repository root. Keep the latter in the extension runtime allowlist. The site needs only the generated `index.html` in its `guide/` directory. Serve directory routes with a trailing slash so relative links resolve correctly. A lone copy of the illustrated page works when opened as a file. In that mode, product navigation stays inside the guide and Copy link returns only the anchor. On a hosted page it omits the query string. The packaged edition contains no script, image, network dependency or link outside itself.

The verifier prints a coverage table with topic IDs, features, sections, illustration counts and extension link sources. Preserve that output with release evidence. It checks the product route names in source. After installing the project dependencies as described in [Install and recover Minutes](../../docs/INSTALL.md), build the companion from the repository root. Verify its static output to check the home, overview, demo and guide routes.

```sh
pnpm --dir Data run build
node site/guide/verify.mjs --site Data/.output/static
```

The companion pre-renders the home page for static hosting. The root extension build runs `node site/guide/verify.mjs --site Data/public --server-entry` to check the route source and static pages. Check the actual home page and guide links again on the running local server.

## Edit a task

1. Find the topic in `topics/g01.json` through `topics/g08.json`. Group order comes from `catalog.json`. This catalog also supplies the release version, shared requirements and featured tasks.
2. Keep each published topic ID and section ID permanent. The same ID opens in the web guide and extension, for example `/guide/#t05` and `guide.html#t05`. A section link can look like `#t16-share`. Append new topic numbers without renumbering earlier articles.
3. Write the task, search terms and related IDs, then add the section introduction, labeled steps and one practical tip. Enclose control labels in single asterisks. Source strings are treated as text. Do not add raw HTML, arbitrary URLs, credentials or customer material.
4. Choose a shared context for prerequisites, privacy and cost. Explain any additional approvals at the exact action. Include a way to stop or correct a mistake. For a practice question supply labeled answer and feedback pairs and the zero-based correct choice. Keep the activity independent of any account, vault, audio source or real data.
5. Update the expected help targets in `verify.mjs` when adding controls in the panel, vault or importer. Keep a literal relative path and the exact topic ID. Add a regression rule for a claim the product cannot support. An automated wording rule covers only familiar phrases.
6. Regenerate both editions, run the verifier and inspect the topic, its neighboring links and search results in the local preview. Never edit generated output to correct a source problem.

## Replace an illustration

Use an approved synthetic walkthrough in a new disposable profile. Recreate the exact state described in the article. Use fictional controls and records. Never capture a real meeting, real participant, desktop, personal profile, key, connection token or recovery key screen. Capture only the application component. Inspect the complete image including content above and below the proposed crop. A reader can open the full illustration. Discard unsafe material at the source.

Save a clean PNG containing only image data under `figures/<topic>-<section>.png`. The verifier accepts IHDR, IDAT and IEND chunks only. Record the full pixel width and height, then the vertical crop as `[top, height]` and the pointer as an absolute Y coordinate in the original PNG. Keep the pointer inside that crop. Describe the relevant control or state in the caption. The renderer derives layout rules and a margin pointer. Check the crop, full view and print preview after rebuilding. Use system fonts. The guide brings no font files or third-party art.

## Review together with a release

- [ ] Compare affected steps with the actual UI, including names, defaults, unsupported cases and reset controls. Review the whole feature table for missing settings.
- [ ] Match the guide version to the extension manifest. Check browser requirements, import presets, backup scope and provider recipients. Distinguish simulated behavior from live verification.
- [ ] Update synthetic walkthrough steps and examples together. Inspect every changed image and confirm its provenance. Confirm captions match the indicated controls.
- [ ] Rebuild both editions and retain the verifier output. Review its contextual destination inventory against every new help entry. Scan for unsupported claims that a wording rule may miss.
- [ ] Open direct topic and section links, inspect the result of a common and an empty search, follow related articles, and check history navigation. Rehearse local file use, light and dark layouts, narrow and wide screens, article print layout and the installed extension’s offline recovery instructions.
- [ ] Confirm the packaged extension and website contain only their intended generated edition. Check local product routes in the assembled site. Rebuild from a clean checkout and compare generated files before release.

## Reuse

The renderer accepts ordered categories, article sections, shared contexts, figures and examples from local JSON. To reuse it in a separate project, give that project its own catalog and articles. Adapt its navigation destinations, home copy, offline host integration, product claims and release checks in the renderer and verifier. Keep the original IDs stable in the existing product. Do not ship a second product’s data with Minutes.
