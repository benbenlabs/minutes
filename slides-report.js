/* A script-free illustrated Brief. Only the flattened copies reviewed for
 * export and the exact visible supporting text are serialized. */
(function (root) {
  "use strict";
  const S = root.MinutesSession;
  const formats = [
    ["illustrated", "Illustrated minutes · offline HTML"],
    ["illustrated-brief", "Illustrated Brief · no revision"],
    ["copy", "Approved copy · PNG"],
    ["minutes", "Meeting minutes · plain text"],
    ["original", "Original transcript · plain text"],
    ["reviewed", "Reviewed transcript · plain text"],
  ];
  const escape = (t) =>
    String(t)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  // The offline file has no script, web fonts or remote assets. Keep the
  // approved image, its caption and its discussion together on paper too.
  const css = `
    *{box-sizing:border-box}
    html{scroll-padding-block:1.5rem}
    body{margin:0 auto;max-width:58rem;padding:clamp(1rem,4vw,3rem);font:16px/1.6 "Segoe UI",system-ui,sans-serif;background:white;color:#20243a;overflow-wrap:anywhere}
    header{border-top:4px solid #534bc4;padding-top:1.25rem}
    h1,h2,h3,figcaption{margin:0;line-height:1.25;text-wrap:pretty}
    h1{font-size:clamp(1.65rem,4.5vw,2.65rem);letter-spacing:-.035em;margin:.8rem 0}
    h2{font-size:1.45rem;letter-spacing:-.02em;margin:2rem 0 1rem}
    h3{font-size:1rem;margin:1.3rem 0 .25rem}
    .brand,article h3{font-size:.8rem;font-weight:700;letter-spacing:.07em;color:#4942af;text-transform:uppercase}
    .brand{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem 1.25rem}
    .brand strong{font-size:1.25rem;line-height:1.2;text-transform:none;letter-spacing:-.025em}
    header p,footer{font-size:.9rem;color:#515a70}
    a{color:#433caa;text-underline-offset:.2em;font-weight:550;font-size:.9rem}
    nav{display:grid;gap:.5rem;padding:1rem 1.2rem;margin-top:1.5rem;background:#f4f5fb;border-radius:.7rem}
    nav a{display:block;width:fit-content}
    .text,blockquote{margin:.4rem 0;white-space:pre-wrap;unicode-bidi:plaintext}
    .minutes{max-width:76ch}
    .plate{border-top:1px solid #d4d7e5;padding-top:1.3rem;margin:1rem 0 2.25rem}
    figure{margin:0}
    figure img{display:block;width:100%;height:auto;max-height:78vh;object-fit:contain;background:#f8f9fc;border:1px solid #e0e4ed;border-radius:.4rem}
    figcaption{font-size:1.12rem;font-weight:650;margin-top:1rem;font-variant-numeric:tabular-nums}
    article{padding:.7rem 1rem;border-inline-start:3px solid #706add;background:#f8f9fc;margin-top:1rem}
    article h3{margin:0}
    blockquote{font-size:.97rem}
    footer{padding-top:1.2rem;border-top:1px solid #d4d7e5}
    :target{outline:2px solid #746ec8;outline-offset:.4rem}
    :focus-visible{outline:3px solid #27226c;outline-offset:3px}
    @page{margin:16mm}
    @media print{
      body{padding:0;max-width:none;font-size:11pt}
      h1{font-size:21pt}
      h2{margin:1.5rem 0 .5rem;font-size:15pt}
      h1,h2,h3,figcaption{break-after:avoid}
      nav,figure a,article a,footer a{display:none}
      figure,article,.plate{break-inside:avoid}
      .plate{padding-top:.8rem;margin:.8rem 0}
      figure img{max-height:50vh}
      :target{outline:none}
    }`;
  // Recognize standalone headings from the local templates. All meeting text
  // stays literal, including URLs, markup and any provider-generated content.
  function prose(text) {
    const headings = new Set([
      "Overview",
      "Proposals",
      "Decisions",
      "Actions and owners",
      "Actions, owners and dates",
      "Open questions",
      "Unresolved issues",
      "Moments",
      "Exhibits",
    ]);
    return String(text)
      .split("\n\n")
      .map((block) => {
        const split = block.indexOf("\n");
        if (split > 0 && headings.has(block.slice(0, split)))
          return `<h3>${escape(block.slice(0, split))}</h3><div class="text">${escape(block.slice(split + 1))}</div>`;
        return `<div class="text">${escape(block)}</div>`;
      })
      .join("\n");
  }
  function html(data) {
    const { title, text, figures } = data;
    const parts = figures.map((f, k) => {
      if (!/^data:image\/png;base64,[a-z0-9+/]+=*$/i.test(f.image))
        throw Error("Invalid approved copy.");
      const n = k + 1;
      const heading = escape(f.heading);
      return `<div class="plate">
        <figure id="figure-${n}">
          <img src="${f.image}" alt="${heading}">
          <figcaption>${heading}</figcaption>
          <p class="text">${escape(f.caption)}</p>
          <a href="#remark-${n}">Supporting discussion</a>
        </figure>
        <article id="remark-${n}">
          <h3>Discussion · Figure ${n}</h3>
          <blockquote>${escape(f.remark)}</blockquote>
          <a href="#figure-${n}">Back to figure ${n}</a>
        </article>
      </div>`;
    });
    const links = figures
      .map((f, k) => `<a href="#figure-${k + 1}">${escape(f.heading)}</a>`)
      .join("");
    return `<!doctype html><html lang="en"><head><meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; img-src data:; style-src &apos;unsafe-inline&apos;; base-uri &apos;none&apos;; form-action &apos;none&apos;">
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <title>${escape(title)}</title><style>${css}</style></head>
      <body><header id="top">
        <div class="brand"><strong>Minutes</strong>Private meeting report</div>
        <h1>${escape(title)}</h1>
        <p>Selected material only. Check names, dates and figures against the original discussion.</p>
      </header>
      <nav aria-label="Report contents"><a href="#minutes">Meeting minutes</a>${links}</nav>
      <main><section class="minutes" id="minutes"><h2>Meeting minutes</h2>${prose(text)}</section>
      <section><h2>Selected exhibits</h2>${parts.join("")}</section></main>
      <footer>Private · ${figures.length} ${figures.length === 1 ? "figure" : "figures"} · Minutes &nbsp; <a href="#top">Back to top</a></footer>
      </body></html>`;
  }
  function minutes(doc, draft) {
    if (draft.trim()) return draft;
    const lines = ["Overview", doc.meetingBrief?.overview || "Unknown"];
    for (const [kind, name] of [
      ["decision", "Decisions"],
      ["action", "Actions and owners"],
      ["question", "Open questions"],
      ["bookmark", "Moments"],
    ]) {
      const entries = doc.annotations.filter((a) => a.kind === kind);
      lines.push(
        "",
        name,
        ...(entries.length
          ? entries.map(
              (a) =>
                (kind === "action" ? (a.done ? "Done · " : "Open · ") : "") +
                a.text,
            )
          : ["None recorded"]),
      );
    }
    return lines.join("\n");
  }
  async function prepare(o, k, preview, valid) {
    const { doc, el, vision, selected, draw, download, clock } = o;
    const briefOnly = k === "illustrated-brief";
    if (briefOnly) k = "illustrated";
    const draft = briefOnly ? "" : vision.revision();
    const refs =
      k === "illustrated" && draft.trim() ? vision.revisionExhibits() : [];
    const verifyRefs = (approved) => {
      if (
        refs.length &&
        (refs.length !== approved.length ||
          refs.some((id, index) => approved[index].id !== id))
      )
        throw Error(
          "The revision cites different slides or a different order. Reselect those exhibits, or choose Illustrated Brief to exclude the revision.",
        );
    };
    const d = doc(),
      revision = d.revision;
    const check = () => {
      if (!valid() || doc()?.revision !== revision)
        throw Error("Meeting changed. Preview again.");
    };
    const original = k === "original",
      transcript = original || k === "reviewed";
    const heading =
      d.title + " · " + new Date(d.startedAt).toLocaleDateString();
    const resolve = S.createTextResolver(d),
      speaker = S.createSpeakerResolver(d);
    const text = transcript
      ? d.captions
          .map(
            (t) =>
              clock(t.at) +
              " · " +
              (original ? t.rawSpeakerLabel : speaker(t)) +
              "\n" +
              (original ? t.text : resolve(t)),
          )
          .join("\n\n")
      : minutes(d, draft);
    const data = { title: heading, text, figures: [] };
    // Even identical images may belong to different slides or have different
    // notes. Keep this approval separate from the script-free output.
    const evidence = [];
    el(preview, "h3", heading);
    if (k !== "copy") {
      el(
        preview,
        "p",
        transcript
          ? (original
              ? "Original wording and speaker labels"
              : "Current wording, glossary and speaker edits") +
              " · " +
              d.captions.length +
              " saved turns. Gaps and alternative evidence are available in Review."
          : (draft.trim() ? "Editable revision" : "Current Brief") +
              " · Check all owners, deadlines, units and figures.",
      );
      el(preview, "pre", text);
    }
    if (k === "illustrated" || k === "copy") {
      if (!selected().length)
        throw Error(
          "Select " +
            (k === "copy" ? "one slide" : "slides") +
            " and review export copies in Slides first.",
        );
      const copies = await vision.exhibits();
      verifyRefs(copies);
      check();
      if (
        !copies.length ||
        new Set(copies.map((c) => c.id)).size !== copies.length
      )
        throw Error("Recheck selected copies.");
      if (k === "copy" && copies.length !== 1)
        throw Error("Keep one approved copy to export a PNG.");
      for (const [idx, c] of copies.entries()) {
        const i = selected().find((i) => i.id === c.id);
        if (!i) throw Error("Selection changed. Preview again.");
        const t = d.captions.find((t) => t.id === i.turnId);
        const f = {
          image: c.image,
          heading:
            "Figure " +
            (idx + 1) +
            " · " +
            (c.title || o.title(i)) +
            " · " +
            clock(i.at),
          caption: c.caption || "Presentation still · " + i.source,
          remark: t
            ? clock(t.at) + " · " + speaker(t) + "\n" + resolve(t)
            : "Time only. No supporting remark linked.",
        };
        data.figures.push(f);
        evidence.push({ id: c.id, title: c.title, caption: c.caption });
        const container =
          k === "copy" ? preview : el(preview, "div", "", "slide-proof");
        const canvas = el(container, "canvas");
        canvas.setAttribute("aria-label", f.heading);
        canvas.setAttribute("role", "img");
        await draw(canvas, c.image, valid);
        check();
        if (k !== "copy") {
          el(container, "h3", f.heading);
          el(container, "p", f.caption);
          el(container, "pre", f.remark);
        }
      }
    }
    return async () => {
      check();
      if (k === "copy" || k === "illustrated") {
        const approved = await vision.exhibits();
        verifyRefs(approved);
        check();
        if (
          approved.length !== data.figures.length ||
          approved.some(
            (c, i) =>
              c.id !== evidence[i].id ||
              c.title !== evidence[i].title ||
              c.caption !== evidence[i].caption ||
              c.image !== data.figures[i].image,
          )
        )
          throw Error("Approved copies changed. Preview again.");
      }
      if (k === "illustrated" && o.checkReview) {
        await o.checkReview();
        check();
      }
      if (k === "illustrated")
        download(
          html(data),
          "minutes-illustrated.html",
          "text/html;charset=utf-8",
        );
      else if (k === "copy")
        download(
          Uint8Array.from(atob(data.figures[0].image.split(",")[1]), (c) =>
            c.charCodeAt(0),
          ),
          "minutes-exhibit.png",
          "image/png",
        );
      else
        download(
          heading + "\n\n" + text,
          "minutes-" + k + ".txt",
          "text/plain;charset=utf-8",
        );
    };
  }
  root.MinutesSlideReport = Object.freeze({ formats, prepare, html, minutes });
})(/** @type {any} */ (globalThis));
