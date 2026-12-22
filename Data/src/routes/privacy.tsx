import { createFileRoute, Link } from "@tanstack/react-router";
import { informationHead, LegalPage } from "@/components/minutes/legal-page";

export const Route = createFileRoute("/privacy")({
  head: () =>
    informationHead(
      "Privacy and permissions",
      "Learn where Minutes saves your work, what providers receive and how to stop capture or disconnect an account.",
    ),
  component: Privacy,
});

function Privacy() {
  return (
    <LegalPage title="Privacy and permissions">
      <p>
        You can write notes, import transcripts, search, review and back up your work without a
        Minutes account, subscription or AI provider. Minutes has no ads or default telemetry.
        The host serving the companion or online guide can receive your IP address and ordinary
        request details.
      </p>

      <h2>How we use meeting data</h2>
      <p>
        Benben Labs limits its use of meeting data to providing and improving the transcription
        and review features you choose. We do not sell meeting data or use it for advertising
        or credit decisions. We will disclose material changes before introducing them.
        Support staff can read emails you send. Keep sensitive material out of email.
      </p>

      <h2>Before you capture a meeting</h2>
      <p>
        Follow your organization’s rules and get permission from the organizer and participants
        to save, import or share material. Ask separately about audio, images and outside
        services. If anyone withdraws permission, choose <strong>Pause all</strong>, stop audio
        and sharing, and check every capture indicator.
      </p>
      <p>
        On Microsoft Teams web pages, Chrome lets the extension identify meetings and read
        captions in matching tabs and frames. Minutes may save a meeting title before capture
        starts. Standard mode uses words and speaker labels supplied by Teams, including earlier
        lines still visible. Teams runs its own caption service. Chrome’s side panel puts the
        capture and review controls beside your meeting. Saved captions stay in your local
        library after the call ends. Google Meet and Zoom support
        transcript imports only.
      </p>
      <p>
        Automatic capture can carry over to later calls. In <strong>Settings → Capture preferences</strong>,
        choose <strong>Ask me before each capture</strong>, turn off automatic caption activation
        if desired and select <strong>Save preferences</strong>. Check the current meeting separately.
      </p>
      <p>
        Temporary active-tab access lets you preview and capture slides. Chrome can also ask you to
        select a window or screen. A preview may show the entire frame, including notifications.
        The full frame can enter memory before cropping. Check the area you approve.
        Local change detection is a separate choice. Use{" "}
        <strong>Stop sharing</strong> to end visual capture.
      </p>

      <p>
        The <a href="/guide/#t17">local video viewer</a> keeps the video on your device.
        The meeting retains no copy. Choose the file again to check it later. Silent clips
        and exported subtitles are unencrypted. Check for faces, messages and captions
        embedded in the picture before sharing.
      </p>

      <h2>When you connect a provider</h2>
      <p>
        Optional Chrome permissions let Minutes contact your chosen services. OpenRouter sign-in
        can use Chrome identity access to exchange an authorization code. A saved connection can
        refresh the model list automatically. Key checks and model listings share connection
        details without meeting text or audio.
      </p>
      <ul>
        <li>
          <strong>Speech.</strong> If you approve Enhanced or AI Primary, OpenAI or Google Gemini
          receives session settings and approved vocabulary at setup and renewal. Terms can
          leave before audio starts. With optional tab capture permission, the extension
          processes tab audio in an offscreen document
          and sends the selected Teams tab’s playback, which can include alerts and shared
          media. Minutes takes no separate microphone input. Your voice may be missing.
          Minutes buffers audio temporarily and keeps no raw
          recording.
        </li>
        <li>
          <strong>Text and slides.</strong> OpenRouter and the selected model provider receive
          your reviewed prompt, settings and any slide images you approve separately. Check
          names, quotations, project terms and images before sending.
        </li>
      </ul>
      <p>
        Providers can receive your IP address. Check retention terms, rates and spending limits
        in your own account. Estimates may differ from invoices, and charges can apply even if
        you cancel. Live services remain unverified for 3.0.1.
      </p>

      <h2>Stop transfers and remove keys</h2>
      <ol>
        <li>
          Choose <strong>Stop AI audio</strong> and return to <strong>Standard</strong>. Muting
          your microphone or closing the panel can leave tab audio streaming. Stop sharing
          slides separately and decline further requests.
        </li>
        <li>
          Open <strong>Settings → Transcription settings &amp; accounts</strong>. For each speech
          provider, choose <strong>Disconnect</strong> under <strong>Cloud account &amp; spending</strong>.
          For OpenRouter, choose <strong>Disconnect</strong> in <strong>Settings → AI connection</strong>.
        </li>
        <li>
          Review optional permissions in Chrome and revoke each key at its provider. Removing
          a connection cannot recall material already sent.
        </li>
      </ol>

      <h2>Where your work stays</h2>
      <p>
        The extension and companion keep separate vaults in your browser profile. You choose
        which files to transfer. The extension uses Chrome storage for local records and
        preferences. Even with unlimited storage permission, writes can fail if disk space runs
        out. The extension encrypts saved meeting records and provider keys with AES-GCM and
        requires another unlock after a browser restart or extension reload. The companion
        encrypts saved notes and reviews in its own IndexedDB database.
      </p>
      <p>
        An unlocked view, some preferences, older unencrypted copies, clipboard text and
        ordinary downloads may be readable. A project file can include original images even
        when a report hides part of a slide. Deleting a local record leaves independent copies
        intact. Following links, pasting into other services or emailing support can share data
        outside Minutes.
      </p>
      <p>
        Keep a verified backup outside the profile. Store your passphrase and recovery key
        separately. Losing both can lock you out, and neither can replace deleted records.
        Library backups need the credentials from export. Project files have their own
        passphrases. Read the <Link to="/known-issues">recovery limits</Link> and use{" "}
        <Link to="/support">private reporting instructions</Link> for sensitive concerns.
      </p>
    </LegalPage>
  );
}
