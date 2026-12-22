import { createFileRoute, Link } from "@tanstack/react-router";
import { informationHead, LegalPage } from "@/components/minutes/legal-page";

export const Route = createFileRoute("/changelog")({
  head: () =>
    informationHead(
      "Changelog",
      "Review changes to Minutes hosting, backups and transcript imports before trying the 3.0.1 candidate.",
    ),
  component: Changelog,
});

function Changelog() {
  return (
    <LegalPage title="Changelog">
      <h2>3.0.1 · Stabilization preview</h2>
      <p>
        This build is a source preview. Start with fictional material in a fresh profile.
        Live Teams capture and external providers still need verification.
      </p>
      <ul>
        <li>
          The companion now supports static hosting alongside the portable Node server. Keep
          the same scheme, hostname and port so the browser can find your vault.
        </li>
        <li>
          The website and Chrome extension now build as separate packages. Follow the{" "}
          <a href="/download/">installation instructions</a> to build the extension locally.
        </li>
        <li>
          Encrypted backups now handle temporary data differently in memory. The storage and
          backup formats stay the same.
        </li>
      </ul>
      <p>
        The release owner waived two checks for 3.0.1. Timer delays under load and high memory
        use during large library recovery remain open. See the{" "}
        <Link to="/known-issues">measurements and recovery precautions</Link>.
      </p>

      <h2>3.0.0 · Earlier review</h2>
      <ul>
        <li>
          Google Meet and Zoom gained import options for authorized transcripts, including
          speaker names and elapsed times. Meet text can use a shared time for several lines.
          Only Microsoft Teams on the web has a live capture integration.
        </li>
        <li>
          The <a href="/guide/">searchable guide</a> became available offline with links from
          setup, import, settings, review and recovery.
        </li>
        <li>
          Contributors gained a simulated caption source, a shared interface for capture
          sources and tools to verify a locally built extension.
        </li>
      </ul>
      <h2>Earlier versions</h2>
      <ul>
        <li>
          <strong>2.10.0</strong> let people start with a sample, write notes, choose recap
          preferences for a project and back up one project in an encrypted file.
        </li>
        <li>
          <strong>2.6.0</strong> added optional slide capture and links from saved images
          to the discussion. Detecting slide changes required a separate choice.
        </li>
        <li>
          <strong>2.0.0</strong> added a library restore preview, preserved saved versions
          and helped resolve conflicting edits across browser tabs.
        </li>
        <li>
          <strong>1.0.2</strong> worked with one transcript. The way it merged text could
          drop repeated remarks. Check older records against the original source.
        </li>
      </ul>

      <h2>Before updating</h2>
      <p>
        Before changing builds, keep the original installation. Back up your library and
        projects, then <a href="/guide/#t39">test recovery</a> in a separate profile. Review{" "}
        <Link to="/privacy">what optional providers receive</Link> before connecting an account.
      </p>
    </LegalPage>
  );
}
