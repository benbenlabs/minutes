import { createFileRoute, Link } from "@tanstack/react-router";
import { informationHead, LegalPage } from "@/components/minutes/legal-page";

export const Route = createFileRoute("/known-issues")({
  head: () =>
    informationHead(
      "Known issues",
      "How to protect unsaved captions and test a large library restore in Minutes 3.0.1.",
    ),
  component: KnownIssues,
});

function KnownIssues() {
  return (
    <LegalPage title="Known issues in Minutes 3.0.1">
      <p>
        Two issues remain open. Updates can lag under load, and a large library recovery can
        run out of memory. We waived both checks for 3.0.1. The figures below come from earlier
        Windows tests with fictional records. We have no newer measurements for these checks.
      </p>

      <h2>Updates can fall behind during capture</h2>
      <p>
        Check the last words Minutes saved and look for gaps. If saving stalls, choose{" "}
        <strong>Pause all</strong> and keep the tab open. Use <strong>Save pending JSON</strong>{" "}
        if offered. Protect the readable file and follow the{" "}
        <Link to="/support" hash="incomplete-save">steps for an incomplete save</Link>.
      </p>
      <p>
        With a static page and a simulated fourfold CPU slowdown, Minutes received an average
        of 70.72% of expected timer callbacks. All six runs fell short of the 90% target. The
        browser alone averaged 74.95%. These numbers measure how often timers ran. They cannot
        tell us what caused the delay or how many words reached storage.
      </p>

      <h2>Large library restores can exhaust memory</h2>
      <p>
        Save the original profile and encrypted backup. Try a copy in a separate profile.
        If Minutes declines the full selection, choose fewer meetings. Reopen the restored copy
        and check the meeting count, final lines, project links and attachments. Follow the{" "}
        <a href="/guide/#t39">recovery guide</a> before replacing anything.
      </p>
      <p>
        A companion test used 32 meetings with 31 turns each across two saved views. That made
        1,984 turn positions. The Windows processes together peaked at 3,815.86 MiB of committed
        memory. This exceeded the 3,072 MiB target and the 3,468 MiB threshold for another trial.
        Two earlier trials exceeded the 4,096 MiB hard limit. A browser renderer crashed on a
        retry.
      </p>
      <p>
        All 64 original entries survived the measured test. Minutes declined to open all 32
        meetings for editing. A selection of 24 meetings with 744 turns restored and reopened.
        That sample does not establish a safe size for other libraries.
      </p>
      <p>
        One encrypted project passed a separate recovery test. Project files and library
        backups preserve different records. Keep both if you need both sets of records.
      </p>

      <h2>What you can open or restore</h2>
      <ul>
        <li>
          The <a href="/guide/#t40">companion’s editable library</a> has a 32 MiB limit.
          A downloaded archive can be larger. Keeping a native original in the vault does
          not guarantee that every meeting will open for editing. Back up conflicting
          versions from open tabs before choosing one.
        </li>
        <li>
          Restore <code>.mnproject</code> files in the extension with the project passphrase.
          For <code>.mnlibrary</code> and older <code>.smlibrary</code> files, use the vault
          credentials from export. A <code>.mnevidence</code> file covers selected slide
          originals for the matching meeting. During migration, preserve the old profile and
          any recovery copies until you verify the new vault.
        </li>
        <li>
          <a href="/guide/#t11">Transcript imports</a> accept UTF-8 TXT, VTT or SRT up to
          2 MiB. Google Meet and Zoom are import only. Live Teams capture, permission prompts
          and provider connections remain unverified. If cloud speech fails, switch back to
          Standard after stopping AI audio.
        </li>
      </ul>

      <h2>Slides and video</h2>
      <p>
        Automatic slide capture can skip checks while captions save. Verify the crop when a
        presenter changes. The local viewer needs a browser-compatible MP4 or WebM up to
        2 GiB, 4K and six hours. See <Link to="/support" hash="extension">extension help</Link>{" "}
        or search the <a href="/guide/">illustrated guide</a>.
      </p>
    </LegalPage>
  );
}
