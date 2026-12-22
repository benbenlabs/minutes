# Contribute to Minutes

Start with a small task from the [roadmap](docs/ROADMAP.md) or describe a problem in [GitHub Issues](https://github.com/benbenlabs/minutes/issues). The 3.0.1 source preview is in feature freeze. Reproducible bug reports, fixes, compatibility notes and guide improvements are welcome. Discuss changes to permissions, data formats, providers and capture behavior before implementation. Read the [Code of conduct](CODE_OF_CONDUCT.md).

## Set up

Follow [Install and recover Minutes](docs/INSTALL.md), including the two frozen dependency installations. Work on a short-lived branch. A local build requires no deployment account or provider credential.

| Area | Entry points |
| --- | --- |
| Extension and UI | `manifest.json`, `background.js`, `panel.html`, `vault.html` |
| Capture | `capture-channel.js`, `content.js`, [adapter contract](docs/PLATFORMS.md) |
| Shared records and recovery | `session.js`, `vault-core.js`, `vault-storage.js`, `project-file.js` |
| Companion | `Data/src/` and `Data/server/` |
| Guide | `site/guide/catalog.json` and `site/guide/topics/` |

## Make the change

- Keep one user outcome per change. Follow the existing module and formatting conventions. Add every new extension runtime file to `scripts/extension-runtime-files.mjs` and its loader. Keep order explicit.
- Use the root record and vault modules as the canonical source. Regenerate derived files using the repository’s generators. Never patch generated copies to hide a mismatch.
- Preserve compatibility with existing files and saved records. Format changes need a migration, retained readers, a recovery plan and tests that reopen the original data.
- Keep controls usable in narrow panels, with the keyboard, in both themes and with reduced motion. Write errors that explain the next safe action without exposing input.
- Keep URLs and logs free of meeting details. Ask only for the permissions a feature needs. Use fictional transcripts, simulated services, synthetic slides and disposable browser profiles. Never request actual credentials from contributors.
- Include a regression test for the failure being fixed. Add guide updates beside behavior changes. Explain any dependency, its license and why existing tools are insufficient.
- Keep each test, fixture, benchmark and recovery workload within 2,000 turns, including retries. Report failures and skipped checks. A shorter run cannot resolve a failure seen only at a larger size.

## Credit and permission

Before submitting code, confirm that you can offer your contribution under the [Mozilla Public License 2.0](LICENSE). Check employer, client and co-author permissions first. If in doubt, describe the problem without including the material. For an illustration or other non-code contribution, agree on permission for its intended use and the credit to display before submitting it.

Identify copied, adapted and generated portions in the pull request. Include the upstream source, version, applicable terms, required notices and any edits. For generated work, describe the tool and inputs in general terms and how you reviewed the result. Keep private prompts, contracts and personal details out of the discussion. Follow the [brand guidance](TRADEMARKS.md).

## Verify and submit

```sh
pnpm test
pnpm run build
node .github/scripts/check-artifacts.mjs
pnpm --dir Data run build
```

Run relevant focused checks and record the scope and any omissions. Inspect the staged diff for generated output, credentials and personal information. Leave build directories and browser profiles out of the commit.

Use the pull request template. Describe the observable outcome, include repeatable steps and explain changes to stored data, permissions and network access. Use only fictional data in examples and images. Preserve required notices and confirm the public name or handle you want credited. For sensitive findings follow [Security](SECURITY.md) before opening a public issue or pull request.

A maintainer records acceptance, requests changes or explains why a contribution is deferred or declined. Sensitive changes need a second review. See [Governance](GOVERNANCE.md) for the review process and how to request reconsideration.
