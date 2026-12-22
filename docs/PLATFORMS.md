# Meeting platforms and transcript imports

**Minutes by Benben Labs · 3.0.1 source preview.** Start with **New note**, **Try a sample** or **Import transcript**. No provider account is needed. See the [illustrated guide](https://minutes.benbenlabs.com/guide/) for [Teams](https://minutes.benbenlabs.com/guide/#t07), [Google Meet](https://minutes.benbenlabs.com/guide/#t08) and [Zoom](https://minutes.benbenlabs.com/guide/#t09).

Get permission from the organizer and participants before retaining or sharing any content. Follow organizational rules and platform controls. If someone declines or withdraws permission, leave capture off or stop it. Visible captions alone do not establish permission to save them. Check separately before using images, tab audio or external services.

## Compatibility

| Source | Live integration in Minutes | Local file or paste | Limits |
| --- | --- | --- | --- |
| Microsoft Teams on the web | Implemented for captions in supported Teams tabs. Slides and cloud speech require separate approval. Live validation pending. | General TXT, VTT or SRT | Teams controls caption availability. Check the health indicator and ending receipt. |
| Google Meet | None | Authorized transcript excerpts from Google Docs as TXT or pasted speech. Named and timed lines supported. | No direct access to Meet, Drive, microphones, tab audio or presentations through this importer. |
| Zoom | None | Authorized meeting transcript TXT or cloud recording VTT. Compatible numbered SRT from an authorized conversion also works. | No Zoom caption scraping, media, screenshot or RTMS integration. |
| Other sources | None | General TXT, VTT or SRT | Confirm the preview, speaker labels and start time before import. |
| Minutes archives | None | Use the existing Library or project restore workflow | Keep the original file and its own unlock method. |

The candidate was exercised with synthetic captions, import examples, slides and simulated providers. Actual exports can vary by client, language, account and administrator settings. Live Teams behavior, native permission prompts, real provider access, accuracy, costs and performance remain unverified. The independent synthetic capture adapter is a development tool. Proposed integrations below are outside this build.

## Microsoft Teams on the web

1. **Check the scope.** The extension runs in matching Teams web pages and frames in Chrome. It may save the meeting title locally before you start. It can include earlier captions still visible when capture starts. A desktop meeting app is outside this integration.
2. **Choose Standard.** Teams generates captions. Minutes reads displayed words and speaker labels locally without tab audio. In **Settings → Capture preferences**, select **Ask me before each capture**, clear automatic caption activation if desired and choose **Save preferences**. Automatic start can apply to every eligible meeting. Verify the current call separately.
3. **Check what was saved.** Inspect the first line, speaker and latest save. **Pause all** interrupts capture. **Stop AI audio** and **Stop sharing** handle speech and visual capture separately. Check the status after each action. At the end, review the receipt and gaps. If a save is unconfirmed, follow [recovery guidance](../SUPPORT.md#if-a-save-looks-incomplete) before closing the tab.

## Google Meet

On a supported account, use Meet’s own transcript controls. With host management on, the host or co-host starts it. Otherwise someone in the host’s domain can start it. Ask the organizer for authorized access to the resulting document in Drive. Restarting transcription can produce separate documents. Keep them separate and verify gaps. See [Google’s transcript instructions](https://support.google.com/meet/answer/12849897?co=GENIE.Platform%3DDesktop).

In **Import transcript**, choose **Google Meet**. Select only the spoken lines and elapsed markers from the document, omitting headers and attendance lists. Paste as plain text or use a UTF-8 TXT copy. If a standalone time introduces several speakers, Minutes keeps that shared block time. Individual times within that block remain unknown.

```text
00:00:05
Kai: Bring paper.
Noa: I can bring the brushes.
00:03:00
Kai: Let’s meet outside.
```

The [Meet Media API was deprecated](https://developers.google.com/workspace/meet/release-notes) on October 28, 2026. [Google closed new enrollment and announced endpoint shutdown for January 15, 2027](https://developers.google.com/workspace/meet). The [supported REST artifact interface](https://developers.google.com/workspace/meet/api/guides/artifacts) retrieves generated records. It requires [authorized scopes](https://developers.google.com/workspace/meet/api/reference/rest/v2/conferenceRecords.transcripts.entries/get) and entries can differ from an edited Docs file. No supported live retention path has been established here. Minutes does not join Meet calls or read the Meet caption interface. There is no Meet detection, pause, recovery or slide workflow to enable.

## Zoom

Zoom’s [web client](https://support.zoom.com/hc/en/article?id=zm_kb&sysparm_article=KB0064261) exposes controls according to role and client. [Temporary captions stopped supporting saved copies on May 18, 2026](https://support.zoom.com/hc/en/article?id=zm_kb&sysparm_article=KB0063899). Use **Meeting transcripts** when the host and administrator allow retention. [Zoom’s save instructions](https://support.zoom.com/hc/en/article?id=zm_kb&sysparm_article=KB0085682) describe a TXT download on supported clients. If unavailable, ask the organizer for an authorized export. [Cloud recording audio transcripts](https://support.zoom.com/hc/en/article?id=zm_kb&sysparm_article=KB0064927) use a separate VTT file.

Choose **Zoom** in **Import transcript**. For VTT and SRT, retain the original timing lines. Select **Use speaker labels** in preview only if each cue without an explicit WebVTT voice begins with a name. Review labels before combining identities. An unknown speaker is still unknown. For TXT, try these conventions with fictional data.

```text
[Lee] 00:00:02
I will bring the easels.
[00:05.120] Mo: Please bring two.
00:00:09 Lee: Agreed.
Mo (00:12): Doors open at six.
Lee 00:00:15: I’ll be early.
```

### Possible future Zoom integration

Zoom [Realtime Media Streams](https://developers.zoom.us/docs/rtms/) requires Developer Pack credits. A distinct opt-in service would need a [user-managed Marketplace General app](https://developers.zoom.us/docs/rtms/meetings/add-features/), approved distribution, minimal transcript scopes, start and stop event subscriptions, a secure webhook receiver and a session-bound stream. Respect [administrator policy and host approval](https://developers.zoom.us/docs/rtms/meetings/ux-host-admin-tools-ctrls/), participant disclosures, and permission withdrawal. Start manually. Close the stream on revocation, call change, pause, lock or disconnection. Keep server credentials out of the extension. A relay would change the local privacy boundary and requires its own review before adoption.

An illustrative transcript-only prototype could take one engineer 4–7 weeks. No schedule or purchase is approved. The estimate allows 1–2 weeks for app setup and consent, 2–3 for authenticated delivery and lifecycle handling, and 1–2 for reconciliation, recovery and privacy testing. Marketplace review, legal review and production operations are additional. A small experimental relay could budget US$10–50/month before traffic and support. At 100 one-hour meetings, add 6,000 streaming minutes multiplied by the contracted transcript-inclusive per-minute equivalent. An illustrative US$0.02/minute would add US$120. Confirm current credits, minimums, concurrency and pricing with [Zoom developer pricing](https://zoom.us/pricing/developer) before budgeting. Local imports require no RTMS service or Minutes fee.

## File handling and next steps

- **General** preserves each nonblank TXT line, including embedded timestamps. The named presets accept `Name: words` with or without elapsed offsets. Keep one consistent timed or untimed layout. Only Meet accepts standalone time markers. Use elapsed time from the entered start throughout. Plain text does not supply cue end times. For wall-clock stamps, irregular rows, mixed speakers or uncertain text, switch to General and check the literal lines.
- Choose UTF-8 files up to 2 MiB. The parser has upper bounds of 10,000 turns, 512 unique names and 60,000 lines, with 16,000 UTF-16 units per line or cue. These limits do not establish reliable performance at that size. Candidate testing is capped at 2,000 turns per workload. Encoded archive size can impose a tighter limit. Check subtitle numbering and ordered timestamps. Separate subtitle cues with blank lines. Convert other formats only with permission.
- Inspect the preview for overlapping cues, missing speakers and repeated remarks. Distinct source lines remain distinct even when speech repeats. Correct display names without changing the original labels. Enter the title and start, using UTC for ambiguous local times. Import creates a new ended meeting. File provenance does not certify coverage or speaker identity.
- Keep the original, especially if a save is unconfirmed. Retry in the same preview to check the original operation. Starting again creates a different copy. Find the result in Library, review its turns, confirm decisions and actions against their evidence, then generate minutes or a follow-up draft. Link the meeting to a project to retain related work. Use a project backup for reviews, slides and task history. An encrypted library copy covers a different set of records.

## Optional providers

Standard Teams captions, notes, imports, search and local review can run with all AI providers disconnected. The optional integrations use your provider account. Check billing, retention and provider-side spending limits before use. Estimates can differ from invoices.

- **OpenAI or Google Gemini.** In **Settings → Transcription**, Enhanced adds speech to Teams captions. AI Primary can use tab audio when captions are unavailable. Key checks contact the selected provider without meeting content. After separate session approval, vocabulary may leave at setup or renewal, even before audio flows. Tab playback can include alerts or shared media. No independent microphone is captured. Your own voice may be missing. Minutes buffers sound in memory and keeps no audio recording.
- **OpenRouter.** Under **Settings → AI connection**, connecting and loading the model list contact OpenRouter without meeting text. A connected account can refresh this list automatically. Check the exact prompt, provider, model and cost before each send. The router and selected model provider receive approved content. Sending prepared slide images needs a separate review.
- **To turn off external processing**, use **Stop AI audio** and choose **Standard**. Closing the panel can leave streaming active. Stop slide sharing separately. Decline further sends. Use **Disconnect** for each connected speech provider and for OpenRouter to remove local keys, review optional permissions in Chrome, then revoke each key in its provider account. Previously sent material and charges remain subject to provider policies. See [privacy and permissions](../SUPPORT.md#privacy-and-permissions).

### Possible future on-device model

Minutes already offers local text assistance. A future model-based summarizer could use the [browser’s built-in Summarizer API](https://developer.chrome.com/docs/modern-web-guidance/guides/built-in-ai/summarizer) on compatible hardware. Model availability, language, disk space, memory and downloads vary. Check availability first, require explicit user action before any download, expose progress and cancellation, and offer the existing local workflow if unavailable. No model download, background inference or automatic cloud fallback is included here.

## Contributor contract

`MinutesCaptureChannel.createAdapter(source)` in `capture-channel.js` constructs a frozen interface in the isolated frame loader. `content.js` wires the Teams implementation. The worker still validates the browser-owned sender, tab, frame, document, session generation, revision, vault state and consent. Never treat a platform name, visible caption, caller-supplied origin or a slide capability flag as authorization.

| Boundary | Contract |
| --- | --- |
| Platform | Supply a stable `platform`, `detect(facts)` for presence and caption state, `readRows(rows, visible)` for source identity, speaker label, text and optional finality, `replaced(before, after, privateRow)` for suspected reuse, and `slides(surface)` for capability only. |
| Lifecycle | `transition(identity, next)` distinguishes new calls from changed generations. `authorized` requires worker consent, the elected source, an active context and a non-paused, non-ended state. Resume only after excluding retained private rows. End flushes bounded pending edits and records uncertainty. |
| Revision | `classify(record, item)` distinguishes new rows, exact repeats, partials, finals and private or pending rows. Keep a stable source ID for corrections. Never deduplicate unrelated turns by words alone. Teams reports revisable rows without claiming finality. |
| Health | `health` computes queue depth, age, heartbeat lag, acknowledgement time, retries and pressure. `issue` returns only fixed connection states. `recovery` projects delayed and retained items into a metadata-only report. A live connection does not prove a durable save. |
| Slide handling | The existing separate, approved surface workflow remains authoritative. Revalidate identity, geometry and consent on each operation. Do not let a future adapter grant itself pixel access. |
| New integrations | Keep optional permissions scoped to approved origins. Require explicit activation and prove consent, session isolation, cancellation and recovery with synthetic sources before enabling a real host. File-only integrations use `transcript-import.js` and the existing validated v2 archive request, without live permissions. |

The focused tests in `capture-adapters.test.mjs` and `platform-import.test.mjs` exercise a synthetic independent reader, repeated speech, locks and transitions, malformed inputs, Meet blocks, Zoom timing, search, aliases, local review, cited decisions and actions, draft composition and encrypted text round trips. They do not certify real provider behavior or full project restoration.

Platform references were reviewed on December 21, 2026. Check the linked provider guidance again before relying on availability, pricing or API plans.
