# Minutes 3.0.1 · Source preview

This stabilization candidate preserves the existing storage and backup formats. It prepares portable static and Node builds. Both exclude extension packages. Existing approved downloads and checksums must remain available independently. The release owner waived two checks for 3.0.1. [Timer delays and high memory use during large library recovery](../KNOWN_ISSUES.md) remain open. The separate single-project recovery test passed. Keep the current installation and verify recovery with a separate synthetic profile. This preview has no 3.0.1 binary or store release.

## Template for a future authorized release

Use this outline for a specific build of Minutes by Benben Labs. The source preview is summarized in the [changelog](../CHANGELOG.md). Omit empty sections.

## Version and status

Give the version, release date, distribution channels and exact source revision. Clearly label previews. Include a release date and download link only for an approved distribution.

## Changes people will notice

Describe new workflows, fixes and changed defaults. Link the relevant guide articles.

## Before updating

Explain changes to [permissions and provider disclosures](../SUPPORT.md#privacy-and-permissions), compatibility, backup scope and any migration. Link [rollback and recovery limits](INSTALL.md#back-up-update-and-roll-back).

## Verification and limitations

Describe the tested environments, data sizes and coverage. Separate simulations from verified live behavior. Distinguish Teams web capture from authorized Meet and Zoom imports. Name unresolved limitations, failed measurements, deferred checks and safe alternatives.

## Downloads and attribution

Identify the source archive, extension filename and SHA-256 digest. Link [installation](INSTALL.md), the [illustrated guide](https://minutes.benbenlabs.com/guide/), [support](../SUPPORT.md), [confidential reporting](../SECURITY.md) and [third-party notices](../THIRD_PARTY_NOTICES.md). Credit contributors using their chosen public identities.
