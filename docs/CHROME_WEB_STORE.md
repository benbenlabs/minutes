# Chrome Web Store proposal

**Minutes by Benben Labs** · 3.0.1 local review candidate · English, United States. This draft has no submission or distribution approval. Recheck the current Store requirements, final interface and exact package before completing any dashboard answers.

## Proposed listing

**Name**

Minutes by Benben Labs

**Short description**

Write notes, import transcripts or save Teams captions. Review decisions and tasks in a local vault. AI is optional.

**Description**

Keep the words behind a decision. Write a class note, bring in an authorized transcript or review a project conversation. Check speaker labels, mark decisions and turn the next steps into an editable follow-up.

Minutes works without a Minutes account, subscription or AI provider. Local notes, transcript imports, review and backups are free. There are no ads or default telemetry. Use the sample to try a fictional workshop.

Standard is designed to save captions displayed by Microsoft Teams on the web. Live Teams capture and provider connections remain unverified in this preview. Get participant consent and follow host and organization rules first. Starting can include lines already visible. Slide capture requires separate permission. Google Meet and Zoom work through authorized transcript imports only. Check the original and review gaps before relying on any transcript.

Optional speech sends approved vocabulary and Teams tab audio to OpenAI or Google Gemini. With separate approval, OpenRouter and the chosen model provider can process reviewed text and prepared slide images. You supply your own connection. Provider charges and retention policies apply. Disconnect each service in Minutes and revoke its keys with the provider.

Back up before updating or uninstalling. Saved meetings are encrypted in your local vault. Ordinary exports can be readable. The companion uses a separate browser vault and files move by explicit export and import.

**Proposed support contact**

[minutes@benbenlabs.com](mailto:minutes@benbenlabs.com) · [Illustrated guide](https://minutes.benbenlabs.com/guide/) · [Support](https://minutes.benbenlabs.com/support) · [Privacy](https://minutes.benbenlabs.com/privacy)

## Permission and data disclosures to verify

| Manifest access | Purpose and review points |
| --- | --- |
| `https://*.teams.microsoft.com/*`, `https://*.teams.cloud.microsoft/*`, `https://teams.live.com/*` | Scripts in matching Teams frames identify meeting state, titles, captions and speaker labels. A title may be stored locally before capture. Check manual and automatic start, on-screen lines, pause, end, interruption and stale sessions. |
| `storage`, `unlimitedStorage` | Settings, capture state and encrypted local meeting archives. Extra storage capacity cannot prevent disk or write failures. Check retained legacy copies and deletion. |
| `sidePanel` | Keep capture, note, review and recovery controls beside the meeting. |
| `activeTab` | Temporary tab access for an approved slide preview or still. A full frame can enter memory before cropping. Window or screen selection uses a separate Chrome picker. Check the selected area and **Stop sharing**. |
| `offscreen`, optional `tabCapture` | Process approved Teams tab audio and connect to the chosen speech service. Closing the panel may leave audio streaming. Check **Stop AI audio** and **Pause all**. |
| Optional `identity` | Launch the user-initiated OpenRouter sign-in flow. API key entry does not require this permission. |
| Optional `https://api.openai.com/*`, `https://generativelanguage.googleapis.com/*` | The selected service receives authentication and session settings. Authorized vocabulary can be sent before sound or at renewal. Streaming uses a secure WebSocket. The tab can include shared media and alerts. No separate microphone input or saved raw audio recording. |
| Optional `https://openrouter.ai/*` | Authorization, credential checks and model listings, including automatic refresh after connection. Check exactly which approved text, terms and prepared images reach the router and selected model provider. |

- [ ] Compare dashboard disclosures with the [data flows and controls](../SUPPORT.md#privacy-and-permissions) and deployed policy when available. Include credentials, connection metadata, content, image originals, billing, retention, deletion, clipboard, external links, support email and ordinary exports. Explain that disconnecting removes the saved credential locally and provider revocation is separate.
- [ ] Verify provider permission refusal and removal, callback identity, preview accuracy, cancellation and cost warnings. Any live check requires separate authorization. Mock results cannot establish real provider access, pricing or accuracy.
- [ ] Confirm the guide, support and policy links serve the reviewed content. Recheck the support links, issue forms and [private reporting route](../SECURITY.md) for this listing. No response time or service commitment is promised.

## Package, reviewer steps and recovery

- [ ] Confirm publisher account, listing identity, next valid version, matching manifest and root-level `manifest.json`. Compare the exact ZIP with the approved source and SHA-256. Inspect for remote code, unnecessary permissions, credentials and excluded files.
- [ ] Review icon rights, attribution, Store art and required notices. Use the Minutes product icon. Show only fictional records from the final candidate. Inspect full screenshots for identifying details and label simulated examples.
- [ ] In a disposable profile, follow [local installation](INSTALL.md). Choose **Try a sample**, create a new vault, import the two fictional Zoom lines, verify them in Library and rehearse backup and restore. Leave providers disconnected. Supply no real accounts, keys, meeting content or screen captures.
- [ ] Check update, disable, restart, restore and removal in isolated profiles. Retain the prior package and migration instructions. Report unresolved defects, live verification gaps and deferred checks.
- [ ] Satisfy the [publication prerequisites](GITHUB_RELEASE.md), including the security review, technical acceptance, third-party and asset permissions, and support readiness. Obtain Nader Khalil’s separate explicit Store decision for the exact package, listing, disclosures and rollout plan before submission.
- [ ] After an approved distribution, verify the delivered version, storage compatibility and support routes. If a regression appears, pause further rollout where possible, preserve data and prepare a reviewed corrective update. Avoid downgrading a migrated vault.
