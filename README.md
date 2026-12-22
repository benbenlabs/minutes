# Minutes by Benben Labs

**Write a note, organize a transcript, and follow a decision back to the words that prompted it.** Minutes is a free, local-first Chrome extension with an optional browser companion. Use it for personal notes, classes, interviews or team meetings. The core tools need no Minutes account, subscription or AI provider. There are no ads or default telemetry.

**This repository contains Minutes 3.0.1.** Check the [Chrome installation page](https://minutes.benbenlabs.com/download/) for available versions and checksums. You can also [build this version locally](docs/INSTALL.md). Start in a fresh browser profile with fictional content. Keep the original copy of anything you import.

> **[Known issues in 3.0.1](KNOWN_ISSUES.md)** — Updates can lag under heavy browser load. Restoring a large library can use substantial memory. Check saved words during capture and verify a backup in a separate profile before replacing the original.

[Build the illustrated guide](site/guide/README.md) · [Install locally](docs/INSTALL.md) · [Supported platforms](docs/PLATFORMS.md) · [Get help](SUPPORT.md) · [Release notes](CHANGELOG.md)

## What can I do?

| Start with | What to try |
| --- | --- |
| A blank page | Write a note or pick an outline. Try the built-in sample to see a recap before setting up a vault. |
| An authorized Microsoft Teams web meeting | Try the caption capture workflow, check the save indicator and bookmark a remark. Live operation remains unverified for 3.0.1. Slides need separate approval. |
| A Google Meet or Zoom transcript | Choose **Import transcript**, select the source, then preview named text or a supported subtitle file. These platforms are import-only. |
| A follow-up | Review evidence, correct speakers, confirm decisions and tasks, then draft an email. You choose what to send. |
| A recurring project | Connect related meetings, review open work and prepare the next agenda. Keep an encrypted project backup. |

## Run it locally

Use Node.js 24 and pnpm 11.19.0. Run these commands in the repository root. The first installation needs access to the package registry or a populated local cache.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm --dir Data install --frozen-lockfile --ignore-scripts
pnpm test
pnpm run build
```

Extract `dist/minutes-chrome-v3.0.1.zip` to a new folder. In a fresh Chrome profile, open `chrome://extensions`, turn on Developer mode and select **Load unpacked**. Choose the folder containing the extracted `manifest.json`. Open Minutes from the extensions menu.

Open `site/guide/index.html` after building to search and read the guide offline. The [installation instructions](docs/INSTALL.md) cover the companion server, verification and rollback. The companion uses a separate browser vault. Transfer files deliberately between the two applications.

## Before you record or share

Obtain permission to capture, store and share the meeting. Respect administrator controls. Check the last saved words and any reported gaps. Neither a connected status nor a generated summary proves that every word was recorded correctly.

- **Local by default.** Standard caption capture uses Teams captions. Teams runs its own service. Minutes stores local records and does not require a meeting server.
- **Optional providers.** Approved speech can send tab audio and vocabulary to OpenAI or Gemini. Approved text or slide analysis can send selected material to OpenRouter and its model provider. Use your own credentials and check charges and retention before agreeing.
- **Portable files.** Copied text, ordinary downloads and original transcript files may be readable outside the vault. A project file and a library backup preserve different records. Keep your recovery key and backup passphrases somewhere separate.

Read [Privacy and permissions](SUPPORT.md#privacy-and-permissions) for storage and recovery limits, provider controls and credential removal. For installation, documentation or feedback, contact [minutes@benbenlabs.com](mailto:minutes@benbenlabs.com). Use fictional examples only.

## Contribute

Read [Contributing](CONTRIBUTING.md), [Governance](GOVERNANCE.md) and the [Code of conduct](CODE_OF_CONDUCT.md). The [roadmap](docs/ROADMAP.md) has starter tasks. Report sensitive concerns through [Security](SECURITY.md).

## License and attribution

The [Mozilla Public License 2.0](LICENSE) covers first-party source code for the extension, companion, site, guide software, tests and build scripts, except where separately identified. See [NOTICE](NOTICE) for the scope and exceptions. The [Licenses page](https://minutes.benbenlabs.com/licenses/) links to the source for the hosted version.

Keep the [runtime credits](NOTICE) and [third-party notices](THIRD_PARTY_NOTICES.md) with the material they cover. The studio logo, product icon, brand artwork and official distribution identity are separate from the code license. See [brand guidance](TRADEMARKS.md) for attribution and forks and [maintainer instructions](docs/MAINTAINERS.md) for release review.
