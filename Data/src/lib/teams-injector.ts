import { CANONICAL_SESSION_SOURCE } from "./console-capture.generated.ts";
import { copyText } from "./utils.ts";

// Literal source keeps the copied code readable even after the site is bundled.
// Do not install the session API on the Teams page's global object.
const start = String.raw`(() => {
  "use strict";
  const { hostname, protocol } = location;
  const approved = ["teams.cloud.microsoft", "teams.microsoft.com"].some(
    site => hostname === site || hostname.endsWith("." + site)
  );
  if (window !== window.top || protocol !== "https:" ||
      !(approved || hostname === "teams.live.com")) return;
  if (!window.confirm("Start Minutes? Only continue with permission to capture the meeting title, captions already on screen and new remarks. Save a copy before leaving this tab.")) return;

  const panelId = "byline-console-host";
  if (document.getElementById(panelId)) {
    console.warn("Minutes is already open in this tab.");
    return;
  }
  const session = ((self) => {`;

const panel = String.raw`
    return self.MinutesSession;
  })(Object.create(null));

  const meeting = session.createDocument({ title: document.title, seed: "console", now: Date.now() });
  function make(tag, text) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  }

  const mount = make("div");
  mount.id = panelId;
  mount.style.cssText = "position:fixed;inset:auto 12px 12px auto;z-index:2147483646";
  const root = mount.attachShadow({ mode: "open" });
  const styles = make("style", [
    ":host{all:initial;color-scheme:dark}",
    "*{box-sizing:border-box}",
    "section{width:min(25rem,calc(100vw - 24px));max-height:calc(100vh - 24px);overflow:auto;",
    "background:#19191c;color:#faf7f0;border:1px solid #505055;border-radius:14px;",
    "padding:16px;font:14px/1.5 'Segoe UI',sans-serif;box-shadow:0 10px 32px #0005}",
    "header,footer{display:flex;flex-wrap:wrap;align-items:center;gap:6px}",
    "header{justify-content:space-between;font:18px Georgia,serif}",
    "output,small{color:#ffb29e;font:600 12px/1.4 'Segoe UI',sans-serif}",
    "p{color:#cecbcb;font-size:12px;margin:8px 0}",
    "ol{list-style:none;padding:0 6px 0 0;border-block:1px solid #424247;margin:12px 0;",
    "max-height:min(36vh,250px);overflow:auto;overflow-wrap:anywhere}",
    "li{margin:10px 0}li div{white-space:pre-wrap}small{color:#dad2c4}",
    "button{padding:0 10px;min-height:38px;background:#29292d;color:inherit;cursor:pointer;",
    "border:1px solid #68686c;border-radius:8px;font:600 12px 'Segoe UI',sans-serif}",
    "button:nth-child(2){background:#f8f1e3;color:#151516}",
    "button:focus-visible{outline:3px solid #ffb29e;outline-offset:2px}",
    "button:disabled{opacity:.6;cursor:default}"
  ].join(""));
  const card = make("section");
  card.setAttribute("aria-label", "Minutes caption capture");
  const head = make("header", "Minutes fallback");
  const status = make("output");
  head.append(status);
  const note = make("p", "This tab holds the only copy. Save before refreshing or leaving Teams.");
  const list = make("ol");
  const actions = make("footer");
  const [pause, copy, save, end] = ["Pause", "Copy Markdown", "Save JSON", "End"].map(label => {
    const button = make("button", label);
    button.type = "button";
    actions.append(button);
    return button;
  });
  card.append(head, note, list, actions);
  root.append(styles, card);
  (document.body || document.documentElement).append(mount);

  let shownRevision = -1;
  function paint() {
    if (shownRevision === meeting.revision) return;
    shownRevision = meeting.revision;
    const phase = meeting.captureStatus;
    const labels = { waiting: "Waiting", capturing: "Capturing", paused: "Paused", ended: "Ended" };
    status.textContent = labels[phase] + " · " + meeting.captions.length;
    pause.textContent = phase === "paused" ? "Resume" : "Pause";
    pause.disabled = end.disabled = phase === "ended";
    const follow = list.scrollHeight - list.clientHeight - list.scrollTop < 28;
    const lines = meeting.captions.slice(-30).map(turn => {
      const row = make("li");
      const elapsed = session.formatClock(turn.at - meeting.startedAt);
      row.append(make("small", session.displayName(meeting, turn) + " · " + elapsed));
      const body = make("div", turn.text);
      body.dir = "auto";
      row.append(body);
      return row;
    });
    list.replaceChildren(...(lines.length ? lines : [make("li", "No live captions yet.")]));
    if (follow) list.scrollTop = list.scrollHeight;
  }

  async function copyTranscript() {
    const text = session.toMarkdown(meeting);
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const field = make("textarea");
      field.value = text;
      field.readOnly = true;
      field.style.cssText = "position:fixed;top:0;opacity:0;pointer-events:none";
      root.append(field);
      try {
        field.select();
        return document.execCommand("copy");
      } catch {
        return false;
      } finally {
        field.remove();
        copy.focus();
      }
    }
  }

  copy.addEventListener("click", async () => {
    flushVisible();
    copy.textContent = (await copyTranscript()) ? "Copied" : "Copy failed";
    window.setTimeout(() => { copy.textContent = "Copy Markdown"; }, 1400);
  });
  save.addEventListener("click", () => {
    flushVisible();
    const file = new Blob([session.toLosslessJson(meeting)], { type: "application/json" });
    const url = URL.createObjectURL(file);
    try {
      const download = make("a");
      download.download = "minutes-console-transcript.json";
      download.href = url;
      download.click();
    } finally {
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  });
`;

const capture = String.raw`
  // Each document has an independent namespace. A platform ID can follow a
  // rerendered row, but simultaneous rows with the same ID remain separate.
  const perFrame = new WeakMap();
  const attributes = ["data-message-id", "data-item-id", "data-cid", "data-caption-id"];
  let counter = 0;
  let generation = 0;
  function identity(row) {
    for (const attr of attributes) {
      const value = row.getAttribute?.(attr);
      if (value) return attr + "=" + value;
    }
    return null;
  }

  function collect(doc) {
    let frame = perFrame.get(doc);
    if (!frame) {
      frame = { byNode: new WeakMap(), visible: new Map() };
      perFrame.set(doc, frame);
    }
    const candidates = session.scrapeCaptions(doc);
    const present = new Set(candidates.map(item => item.row));
    const visible = new Map();
    const observed = Date.now();
    for (const { row, text, rawSpeakerLabel } of candidates) {
      const key = identity(row);
      let prior = frame.byNode.get(row);
      if (!prior && key && !visible.has(key)) {
        const previous = frame.visible.get(key);
        if (previous && !present.has(previous.row) &&
            (previous.missingSince === undefined || observed - previous.missingSince <= 1200)) {
          frame.byNode.delete(previous.row);
          prior = previous;
        }
      }
      if (prior) {
        // Teams may reuse even a short caption row for a different remark.
        // Only an actual prefix can shrink and still represent the same wording.
        const replaced = text.length < prior.text.length && !prior.text.startsWith(text);
        const changedOwner = prior.key !== key || prior.rawSpeakerLabel !== rawSpeakerLabel;
        if (changedOwner || replaced || session.isLikelyRowReset(prior.text, text, prior.generation !== generation)) {
          prior = undefined;
        }
      }
      const sourceTurnId = prior ? prior.sourceTurnId : "console-" + (++counter);
      // A row still showing its old text after Resume hasn't crossed the
      // pause boundary yet. Keep that distinction until its next change.
      const entry = { row, key, sourceTurnId, rawSpeakerLabel, text,
        generation: prior && prior.text === text ? prior.generation : generation };
      frame.byNode.set(row, entry);
      if (key) visible.set(key, entry);
      if (prior && prior.text === text) continue;
      const now = Date.now();
      session.applyObservation(meeting, { sourceTurnId, rawSpeakerLabel, text, at: now, updatedAt: now });
    }
    // Keep one brief DOM redraw gap per platform key. A still attached
    // node always owns its own turn, even when it shares another row's key.
    for (const [id, entry] of frame.visible) {
      if (visible.has(id) || present.has(entry.row)) continue;
      const missingSince = entry.missingSince ?? observed;
      if (observed - missingSince <= 1200) visible.set(id, { ...entry, missingSince });
      else frame.byNode.delete(entry.row);
    }
    frame.visible = visible;
  }

  function pages() {
    const found = new Set([document]);
    for (const doc of found) {
      for (const frame of doc.querySelectorAll("iframe")) {
        try {
          if (!session.isVisibleSourceNode(frame)) continue;
          const child = frame.contentDocument;
          // Browser access to contentDocument is itself same-origin restricted.
          if (child && child.documentElement) found.add(child);
        } catch {
          // A navigating or cross-origin frame is out of scope.
        }
      }
    }
    return found;
  }

  let poll;
  // The browser already batches mutation records. A second timer could
  // miss short remarks that disappear before a later poll.
  const observer = new MutationObserver(scan);
  function detach() {
    observer.disconnect();
    window.clearInterval(poll);
    poll = undefined;
  }
  function scan() {
    if (meeting.captureStatus === "paused" || meeting.captureStatus === "ended") return;
    if (mount.isConnected === false) {
      finish();
      return;
    }
    observer.disconnect();
    for (const doc of pages()) {
      try {
        collect(doc);
        observer.observe(doc.documentElement, { childList: true, subtree: true, characterData: true });
      } catch {
        // A frame can disappear while the page changes. Polling will rediscover it.
      }
    }
    paint();
  }
  function listen() {
    poll = window.setInterval(scan, 1000);
    scan();
  }
  function finish() {
    detach();
    session.commandSession(meeting, "end", Date.now());
    paint();
  }

  function flushVisible() {
    if (mount.isConnected !== false && ["waiting", "capturing"].includes(meeting.captureStatus)) scan();
  }
  end.addEventListener("click", () => {
    flushVisible();
    finish();
  });
  pause.addEventListener("click", () => {
    if (meeting.captureStatus === "ended") return;
    if (meeting.captureStatus === "paused") {
      if (!window.confirm("Resume capture? Captions still visible from the pause can be included. Confirm permission for all visible lines.")) return;
      generation++;
      session.commandSession(meeting, "resume", Date.now());
      listen();
    } else {
      flushVisible();
      detach();
      session.commandSession(meeting, "pause", Date.now());
      paint();
    }
  });
  listen();
})();`;

export function buildTeamsConsoleScript() {
  return [start, CANONICAL_SESSION_SOURCE, panel, capture].join("\n");
}

export function buildBookmarklet() {
  const source = encodeURIComponent(buildTeamsConsoleScript());
  return "javascript:" + source;
}

export function copyTeamsScript() {
  return copyText(buildTeamsConsoleScript());
}
