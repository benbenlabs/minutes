# GitHub publication checklist

**Source and binaries have separate approvals.** [benbenlabs/minutes](https://github.com/benbenlabs/minutes) is the project repository. Benben Labs is the project steward. Founder Nader Khalil has final authority over direction, releases, licensing, branding and distribution. No checklist, merge or successful workflow authorizes a release.

## Before the first public commit

- [ ] Confirm the destination, default branch, visibility and existing public history. Preserve existing work and repository settings. Exclude private history, internal repositories and operational records.
- [ ] Verify the proposed Git author **Benben Labs** and `55004288+benbenlabs@users.noreply.github.com` against the intended GitHub account **before the first public commit**. Confirm both author and committer metadata. Preserve contributors’ chosen attribution and verify their permission.
- [ ] Check the private release record for the historical audit and remediation status. Keep sensitive findings and audit evidence out of the public repository.
- [ ] Review the entire proposed public history, files and generated output for secrets, identifiers, meeting or employer data, private paths, internal notes, unapproved artwork and unrelated projects. Use fictional examples only.
- [ ] Apply the approved MPL 2.0 license to authorized first-party code. Verify the scope of retained third-party code, each required notice and the separate terms for logos, icons and distribution artwork. Confirm rights to each included asset and font. Keep editable brand masters private.
- [ ] Review [governance](../GOVERNANCE.md), [contribution procedures](../CONTRIBUTING.md), issue forms and the [code of conduct](../CODE_OF_CONDUCT.md). Verify the [illustrated guide](https://minutes.benbenlabs.com/guide/), support delivery and monitoring at [minutes@benbenlabs.com](mailto:minutes@benbenlabs.com), Issues routing and confidential reporting instructions. Recheck the private GitHub reporting form and the security maintainer’s notification settings before publication.
- [ ] Review repository permissions, branch protections, reviewer requirements and automation with the owner. Keep contribution jobs on hosted runners without secrets or deployment bindings. Confirm no automatic publication path is attached. A settings change or remote run needs separate authorization.

## For every release

- [ ] Freeze one revision. Match the manifest, package, guide and release notes to the version. Complete the [clean build comparison](MAINTAINERS.md) and inspect the actual ZIP inventory. Record SHA-256, platform, Node and pnpm versions and revision.
- [ ] Verify installation, upgrades, compatible recovery, companion routes, help links, fictional screenshots and downloads. Review changes to permissions, provider disclosures, privacy and [security](../SECURITY.md).
- [ ] Preserve failed results and report open issues, deferred checks and unverified live behavior. Resolve release blockers before proceeding. Success at a smaller size cannot close a larger failure.
- [x] Record the [two owner waivers for 3.0.1](../KNOWN_ISSUES.md). Skip further static 4× timer and large-library recovery trials for this candidate. Keep the measured results and all resource safeguards. These waivers grant no publication permission.
- [ ] Prepare the tag proposal, corresponding source archive, versioned extension ZIP, checksums and [release notes](RELEASE_NOTES.md). Keep source for each binary available. Keep local archives and their checksums outside all web roots.
- [ ] Record the exact scope, destination, revision, artifact hashes, rollback plan and Nader Khalil’s explicit decision for each applicable channel below. Stop for fresh review if any approved content or destination changes.

## Separate publication decisions

This standing checklist covers distribution channels independently. The current source and website proposal excludes extension distribution and Store submission. Private source and brand repositories require separate review.

| Channel | What the owner reviews |
| --- | --- |
| Public GitHub source | Public tree, commit metadata, notices and source archive for `benbenlabs/minutes` |
| Downloadable extension | Versioned ZIP, checksum and every proposed download location |
| Chrome Web Store | [Listing, privacy answers, publisher identity and exact package](CHROME_WEB_STORE.md) |
| Studio website | Approved site content and studio assets for `benbenlabs.com` |
| Minutes website | Companion, guide, disclosures and source setup instructions for `minutes.benbenlabs.com`, preserving the existing origin and user data |
| GitHub profile | Exact profile content and links for `benbenlabs/benbenlabs` |

## After a separately authorized publication

- [ ] Compare the delivered files with recorded checksums from a clean environment. Confirm installation from the distributed archive.
- [ ] If an integrity or recovery issue appears, halt further distribution, warn affected users through approved channels and preserve evidence confidentially. Use the [rollback instructions](INSTALL.md#back-up-update-and-roll-back) and prepare a reviewed corrective version. Never silently replace an existing tag or rewrite released history.
