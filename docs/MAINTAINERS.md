# Maintainer guide

Benben Labs stewards Minutes. Nader Khalil oversees maintenance, support and security reporting and makes the final decisions on direction, official releases, branding, licensing and distribution. Apply the [contribution procedures](../CONTRIBUTING.md) and [governance rules](../GOVERNANCE.md). Keep the 3.0.1 candidate feature freeze in place.

## Review a contribution

1. Confirm the issue, user outcome, changed files and proposed test scope. Read workflow, dependency, generator and package-script changes before running anything.
2. Use a disposable checkout without deployment credentials or personal browser data. Inspect differences in manifest permissions, connected origins, sender checks, data migration, imported text, backup compatibility and help destinations.
3. Reproduce the change using synthetic material. Check both the expected path and failure behavior. Require independent review for sensitive changes under [Governance](../GOVERNANCE.md).
4. Check attribution and the author’s right to contribute. Ensure evidence and examples contain no real meeting details. Keep sensitive discussions confidential.
5. Record the reviewed revision, checks performed, omissions and remaining risks. Refresh the review if material changes land.

## Handle user reports

- Start with the [searchable illustrated guide](https://minutes.benbenlabs.com/guide/). Direct installation help and product or documentation inquiries to [minutes@benbenlabs.com](mailto:minutes@benbenlabs.com).
- Triage public bugs, compatibility reports, feature requests and suggestions using fictional examples. Never ask for actual meeting content or credentials. Move potential disclosures to the [confidential process](../SECURITY.md) without copying details into public discussions.
- Nader Khalil is the initial security maintainer. Keep GitHub private vulnerability reporting enabled and review its notification settings before each release. Make no support or response-time guarantees.

## Keep release lines in sync

Use one reviewed public source history for product changes. Keep deployment credentials, hosting bindings, customer data and local operational notes outside it.

- Record the accepted revision and changed paths. Import an approved change into an isolated integration branch as a reviewed patch. Preserve author credit and the link to the original contribution. Inspect additions, removals, binaries and file modes before applying.
- Resolve conflicts against the canonical modules. Regenerate derived files and compare the result with the accepted change. Repeat focused checks, build from a clean checkout and compare extension inventories.
- Record both revisions, patch identity and build checksum. Propose transferable fixes back through the same review process. Never synchronize entire working directories, deployment configuration, generated packages or credentials.
- If the port fails, leave the previous candidate intact. Revert the isolated change or discard its disposable checkout. Document the reason before another attempt.

## Verify reproducibility

For candidate review, keep each workload at or below 2,000 turns, including fixtures, retries and recovery. Run one resource-intensive suite at a time with the established CPU, memory, process, responsiveness and cleanup protections. Retain failed measurements and original acceptance thresholds. Smaller successes cannot close a larger failure. Preserve existing accessibility behavior while accessibility testing is paused. Use disposable profiles, synthetic inputs and simulated providers.

Use the [installation procedure](INSTALL.md) in two independent clean checkouts of the same revision. Match Node, pnpm, platform, lockfiles and source line endings. Compare the two `dist/minutes-extension-sources.sha256.json` files and versioned ZIP digests. If they differ, compare source entries before checking toolchain and packaging differences.

```sh
pnpm test
pnpm run build
node .github/scripts/check-artifacts.mjs
pnpm --dir Data test
pnpm --dir Data run build
node .github/scripts/check-artifacts.mjs --server
```

The artifact check compares the allowlist with the inventory and actual ZIP entries. It verifies the local archive digest. The server option checks that no extension package or sidecar appears in public companion output. A digest detects differing bytes. Verify who approved the release and the expected digest independently.

## Proposed workflows

These definitions are prepared locally. Remote execution and repository changes require separate authorization.

**Verify contributions** runs selected Node checks, guide generation and local ZIP verification on a hosted runner. It needs no package installation, provider credentials or deployment configuration.

**Review release candidate** is a manual build rehearsal for the official repository owner on the default release branch. Supply the exact commit SHA and version. It installs frozen dependencies with lifecycle scripts disabled and checks the companion build. It has read-only repository access and produces no published artifacts. Review third-party action updates against their upstream source and pin the complete revision.

These workflows do not replace browser, recovery, performance or live compatibility checks. List unverified behavior accurately. Keep approval and distribution separate.

## Prepare the release

Use the [GitHub checklist](GITHUB_RELEASE.md), [Chrome Web Store checklist](CHROME_WEB_STORE.md) and [release notes outline](RELEASE_NOTES.md). Obtain a separate decision from Nader Khalil for each distribution channel. Publish only the approved bytes after all prerequisites have been met. Preserve the last known-good package, compatible recovery instructions and a record of any migration.
