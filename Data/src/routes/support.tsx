import { createFileRoute, Link } from "@tanstack/react-router";
import { informationHead, LegalPage } from "@/components/minutes/legal-page";

export const Route = createFileRoute("/support")({
  head: () =>
    informationHead(
      "Support",
      "Get help installing Minutes, preserving unsaved captions and reporting problems privately.",
    ),
  component: Support,
});

function Support() {
  return (
    <LegalPage title="Support">
      <p>
        Search the <a href="/guide/">illustrated guide</a> or go straight to{" "}
        <a href="/guide/#t02">installation</a>, <a href="/guide/#t13">capture troubleshooting</a>{" "}
        or <a href="/guide/#t39">recovery</a>. Save the guide as an HTML file to read it offline.
        Minutes 3.0.1 also includes text help in the extension.
      </p>

      <h2 id="extension">Set up the Chrome extension</h2>
      <p>
        Follow the <a href="/download/">Chrome installation steps</a> in a fresh Chrome profile.
        Start with fictional content. This guide covers 3.0.1. Check the version listed on the
        download page before following it. For live captions, join Microsoft Teams on the
        web, unlock the extension and check the spoken language. With permission, turn on Teams
        captions and check that Minutes is capturing. Live operation is unverified in 3.0.1.
        For Google Meet and Zoom, use <a href="/guide/#t11">Import transcript</a> with authorized
        text or a supported subtitle file.
      </p>

      <h2 id="incomplete-save">If the latest words are missing</h2>
      <ol>
        <li>
          Choose <strong>Pause all</strong> and check the capture indicators. Keep the Teams tab
          open in the same profile. Refreshing can discard pending captions.
        </li>
        <li>
          Read the last saved lines. If you see <strong>Save pending JSON</strong>, use it before
          closing the tab. Confirm the file downloaded and check for overlap with the transcript.
          Anyone with the file can read it.
        </li>
        <li>
          If an import has no confirmation, keep the original and retry in the same preview.
          Check Library before starting a second import.
        </li>
      </ol>
      <p>
        If the whole vault looks empty, check the browser profile and the extension identity or
        website address. Keep the extension installed and leave browser storage intact. Review{" "}
        <Link to="/known-issues">known issues in 3.0.1</Link> before restoring a large backup.
      </p>

      <h2>If a slide, video or cloud service fails</h2>
      <ul>
        <li>
          <a href="/guide/#t16">Missing slide</a>. In an active Teams capture, open Slides and
          choose <strong>Preview source</strong>. Check the crop after a layout change. Approve
          the area, choose <strong>Save slide</strong> and wait for confirmation. Automatic
          capture can miss brief changes.
        </li>
        <li>
          <a href="/guide/#t17">Video or subtitles</a>. Choose a matching local MP4 or WebM
          that Chrome can play. Check the recording length if cues run past the end. If a clip
          fails to save, shorten it and check free space.
        </li>
        <li>
          <a href="/guide/#t22">Provider error</a>. Choose <strong>Stop AI audio</strong> and
          return to Standard for Teams captions. Check the provider, key, model access, quota
          and spending limits privately before retrying. A connection check cannot confirm
          available credit. You can continue with local notes and review.
        </li>
      </ul>

      <h2>If a vault locks or edits conflict</h2>
      <p>
        Leave unsaved work open. In the extension, unlock in another tab and choose{" "}
        <strong>Return to unsaved work</strong> if offered. On the{" "}
        <a href="/guide/#t40">companion website</a>, unlock each tab separately. A second tab
        can have different edits. Keep both versions, choose <strong>Backup all</strong> in
        Meetings and confirm the download before replacing a draft.
      </p>
      <p>
        For <a href="/guide/#t39">migration</a>, keep the previous build and its profile.
        Allow room for both copies. If a format change stops, use <strong>Resume verified copy</strong>{" "}
        when offered. Reopen the new copy and check edits, meeting counts and project links
        before removing any originals.
      </p>

      <h2>Ask for help or suggest a change</h2>
      <p>
        Email <a href="mailto:minutes@benbenlabs.com">minutes@benbenlabs.com</a> for setup help,
        product questions or feedback. For general bugs and feature requests, use{" "}
        <a href="https://github.com/benbenlabs/minutes/issues/new/choose">GitHub Issues</a>.
        Issues are public. Recipients can read your email, so leave out sensitive information.
        Nader Khalil oversees support for Benben Labs. Response times vary.
      </p>
      <p>
        Include your Minutes version, browser, operating system and steps using fictional data.
        Explain what you expected and what happened. Leave out meeting details, names, links,
        personal screenshots, credentials, recovery keys, backups and browser profiles.
      </p>

      <h2>Report a security or privacy concern</h2>
      <p>
        Use the{" "}
        <a href="https://github.com/benbenlabs/minutes/security/advisories/new">
          private GitHub report form
        </a>
        . Confirm that the report is private and addressed to benbenlabs/minutes. If you cannot
        confirm this, email the support inbox only to request a confidential channel. Wait for
        confirmation before sharing details. Keep the report out of public discussions.
      </p>
    </LegalPage>
  );
}
