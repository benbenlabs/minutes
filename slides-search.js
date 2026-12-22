/* Explicit local project lookup. Matching previously saved slide titles,
 * notes and anchored speech does not require sending the project anywhere. */
(function (root) {
  "use strict";
  function mount(o) {
    const { host, el, button, ask, doc, task, query } = o;
    const combined = el(host, "div");
    const details = el(host, "details");
    el(details, "summary", "Search a project");
    const hint = el(details, "p", "", "legal-note");
    const list = el(details, "div"),
      out = el(details, "div");
    let token = 0,
      scope = null;
    const choices = button(
      details,
      "Choose meetings",
      task(choose),
      "slides-project-choose",
    );
    const search = button(
      details,
      "Search selected meetings",
      task(run),
      "slides-project-go",
    );
    details.append(out);
    search.hidden = true;
    function reset() {
      token++;
      list.replaceChildren();
      out.replaceChildren();
      search.hidden = true;
    }
    function clearResults() {
      token++;
      out.replaceChildren();
    }
    function refresh() {
      const next = JSON.stringify([doc()?.id, o.project()?.id]);
      if (next !== scope) {
        reset();
        scope = next;
      }
      combined.replaceChildren();
      const sources = doc()?.provenance?.sourceSessionIds;
      if (sources?.length) {
        el(
          combined,
          "p",
          "Original meetings keep their own slides and project boundaries. Open a source to review it.",
          "legal-note",
        );
        for (const [n, id] of sources.entries())
          button(
            combined,
            "Source " + (n + 1),
            task(() => o.openSession(id)),
          );
      }
      const p = o.project();
      details.hidden = !p?.id;
      choices.disabled = !p?.id;
      hint.textContent = p?.id
        ? "Search up to eight meetings in " +
          p.name +
          ". Use the search box above for titles, notes and linked remarks. Results stay local and separate from your draft."
        : "Select the matching project in Vocabulary first.";
    }
    async function choose() {
      reset();
      const stamp = token;
      const projectId = o.project()?.id;
      if (!projectId) return;
      const rows = await ask("meetings", { sessionId: doc().id, projectId });
      if (token !== stamp || o.project()?.id !== projectId) return;
      if (!rows.length)
        el(list, "p", "No meeting has slides saved for this project.");
      for (const row of rows) {
        const label = el(
          list,
          "label",
          row.title + " · " + new Date(row.startedAt).toLocaleDateString(),
          "slide-field",
        );
        const box = el(label, "input");
        box.type = "checkbox";
        box.value = row.sessionId;
        box.addEventListener("change", () => {
          token++;
          out.replaceChildren();
        });
      }
      search.hidden = !rows.length;
    }
    async function run() {
      const projectId = o.project()?.id;
      const ids = Array.from(
        list.querySelectorAll("input:checked"),
        (b) => b.value,
      );
      const text = query(),
        stamp = ++token;
      out.replaceChildren();
      if (!projectId || !text || !ids.length || ids.length > 8) {
        el(out, "p", "Enter search text above and select 1–8 meetings.");
        return;
      }
      const active = () => token === stamp && projectId === o.project()?.id;
      for (const id of ids) {
        const rows = await ask("search", {
          sessionId: id,
          projectId,
          explicit: true,
          query: text,
        });
        if (!active()) return;
        for (const row of rows) {
          const label =
            (row.title || "Slide") +
            " · " +
            new Date(row.at).toLocaleString() +
            " · " +
            row.match;
          button(
            out,
            label,
            task(async () => {
              if (active() && (id === doc()?.id || (await o.openSession(id))))
                await o.reveal(row.id);
            }),
          );
        }
      }
      if (!out.childElementCount)
        el(out, "p", "No slide metadata or linked speech matched.");
      else
        el(
          out,
          "p",
          "Up to 30 matches per meeting. Open a result to review the original.",
        );
    }
    return { reset, refresh, clearResults };
  }
  root.MinutesSlideSearch = Object.freeze({ mount });
})(/** @type {any} */ (globalThis));
