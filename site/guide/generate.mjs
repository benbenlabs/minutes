// No browser, network, package installs or site runtime required.
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(import.meta.url);
export const folder = dirname(here);
export const read = name => readFileSync(join(folder, name), "utf8").replace(/\r\n?/g, "\n");
const parse = name => JSON.parse(read(name));
export const catalog = parse("catalog.json");
export const groups = catalog.groups.map(group => ({
  ...group,
  topics: parse(`topics/${group.id}.json`)
}));
export const topics = groups.flatMap(g => g.topics);

const escape = value => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const prose = value => escape(value).replace(/\*([^*\n]+)\*/g, "<strong>$1</strong>");
const byId = id => {
  const entry = topics.find(t => t.id === id);
  if (!entry) throw new Error(`Unknown article ${id}`);
  return entry;
};
const topicLink = t => `<a href="#${t.id}">${escape(t.title)}</a>`;
const arrow = '<span class="arrow" aria-hidden="true">→</span>';
const row = t => `<a href="#${t.id}" class="row"><span>${escape(t.task)}<small>${escape(t.title)}</small></span>${arrow}</a>`;
const copy = (id,label) => `<button class="copy" data-copy="${id}" type="button" title="Copy link to ${escape(label)}" aria-label="Copy link to ${escape(label)}">
  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M9 15l6-6M7 11l-2 2a4.25 4.25 0 006 6l3-3m-4-8 3-3a4.25 4.25 0 016 6l-2 2"/></svg></button>`;
const version = `${escape(catalog.product)} ${escape(catalog.version)} · ${escape(catalog.status)}`;
const digest = s => createHash("sha256").update(s).digest("base64");

export function makeIndex() {
  // Search each section separately so that "time marks" opens the video instructions.
  return topics.flatMap(t => t.sections.map((s,i) => ({
    id: i === 0 ? t.id : `${t.id}-${s.id}`, topic: t.id,
    title: t.title, section: s.title, task: t.task, terms: t.keywords,
    text: [s.intro, ...s.steps.flat(), ...s.tip, s.figure?.caption, s.example?.question]
      .filter(Boolean).join(" ").replaceAll("*", "")
  })));
}

function figure(section, id, rules) {
  const f = section.figure;
  if (!f) return "";
  if (!/^[a-z0-9-]+\.png$/.test(f.file)) throw new Error("Invalid figure name");
  const [top, height] = f.crop;
  const bytes = readFileSync(join(folder,"figures", f.file)).toString("base64");
  const selector = `#${id} .frame`;
  rules.push(`${selector}{aspect-ratio:${f.width}/${height};max-width:${f.width}px}${selector} img{top:${-100*top/height}%}${selector}::before{top:${100*(f.pointer-top)/height}%}`);
  return `<figure>
    <a class="frame" href="#${id}" data-enlarge="${id}" title="Open full illustration" aria-label="Open full illustration for ${escape(section.title)}">
      <span><img width="${f.width}" height="${f.height}" loading="lazy" decoding="async" src="data:image/png;base64,${bytes}" alt="${escape(f.caption)}"></span>
    </a>
    <figcaption><span>Illustration · Fictional example</span>${prose(f.caption)}</figcaption>
  </figure>`;
}

function practice({example}) {
  if (!example) return "";
  return `<div class="exercise">
    <strong>Try an example</strong><p>${escape(example.question)}</p>
    <div>${example.answers.map(([option],i) =>
      `<button type="button" aria-pressed="false" data-choice="${i}">${escape(option)}</button>`).join("")}</div>
    ${example.answers.map(([,feedback],i) =>
      `<p hidden data-feedback="${i}" role="status"><strong>${example.correct===i?"Correct.":"Try again."}</strong> ${escape(feedback)}</p>`).join("")}
  </div>`;
}

function section(s, topicId, rules) {
  const id = `${topicId}-${s.id}`;
  return `<section id="${id}" tabindex="-1" class="lesson">
    <h2>${escape(s.title)} ${copy(id,s.title)}</h2>
    <p>${prose(s.intro)}</p>
    <div class="${s.figure?"illustrated":"plain"}">
      <ol>${s.steps.map(([label,text]) =>
        `<li><h3>${prose(label)}</h3><p>${prose(text)}</p></li>`).join("")}</ol>
      ${figure(s,id,rules)}
    </div>
    <aside class="tip"><h3>${prose(s.tip[0])}</h3><p>${prose(s.tip[1])}</p></aside>
    ${practice(s)}
  </section>`;
}

function article(t,g,rules) {
  const i = topics.indexOf(t);
  const previous = topics[i-1], next = topics[i+1];
  return `<article id="${t.id}" class="page" tabindex="-1" data-group="${g.id}">
    <nav class="crumbs" aria-label="Breadcrumb"><a href="#home">Guide</a><span>›</span><a href="#${g.id}">${escape(g.title)}</a></nav>
    <h1>${escape(t.title)} ${copy(t.id,t.title)}</h1>
    <div class="meta"><span>${version}</span><button type="button" data-print>Print article</button></div>
    <p class="context">${prose(catalog.contexts[t.context])}</p>
    ${t.id === "t02" || t.id === "t48" ? '<p><a data-install href="../download/">Chrome downloads and checksums</a></p>' : ""}
    ${t.sections.length>1?`<nav class="contents" aria-label="On this page">${t.sections.map(s =>
      `<a href="#${t.id}-${s.id}">${escape(s.title)}</a>`).join("")}</nav>`:""}
    ${t.sections.map(s => section(s,t.id,rules)).join("")}
    <nav class="related" aria-label="Related articles"><h2>Related topics</h2>${t.related.map(id => topicLink(byId(id))).join("")}</nav>
    <nav class="pager" aria-label="More topics">
      ${previous?`<a href="#${previous.id}" rel="prev"><small>← Previous</small>${escape(previous.title)}</a>`:'<a href="#home">← Guide home</a>'}
      ${next?`<a href="#${next.id}" rel="next"><small>Next →</small>${escape(next.title)}</a>`:'<a href="#all">All topics →</a>'}
    </nav>
  </article>`;
}

function category(g) {
  return `<section class="page" tabindex="-1" id="${g.id}">
    <nav class="crumbs" aria-label="Breadcrumb"><a href="#home">Guide</a><span>›</span><a href="#all">All topics</a></nav>
    <h1>${escape(g.title)}</h1><p>${escape(g.intro)}</p>
    <h2>All topics <small>${g.topics.length}</small></h2>${g.topics.map(row).join("")}
  </section>`;
}

export function render() {
  const rules = [read("guide.css")];
  const pages = groups.map(g => category(g) + g.topics.map(t => article(t,g,rules)).join("")).join("\n");
  const css = rules.join("\n");
  const script = read("guide.js");
  const index = JSON.stringify(makeIndex()).replaceAll("<","\\u003c");
  const name = escape(catalog.product);
  const homeTitle = `${name} user guide`;
  const attribution = `${name} by ${escape(catalog.source)}`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'sha256-${digest(css)}'; script-src 'sha256-${digest(script)}' 'sha256-${digest(index)}'; base-uri 'none'; form-action 'none'; connect-src 'none'">
<meta name="description" content="Learn to write notes, import a transcript, review decisions and protect your work in ${name}. Illustrated tasks and offline search.">
<meta name="author" content="${escape(catalog.source)}">
<meta property="og:title" content="Illustrated guide · ${attribution}">
<meta property="og:description" content="Search step-by-step help for notes, transcript imports, project review and backups.">
<meta property="og:url" content="https://minutes.benbenlabs.com/guide/">
<link rel="canonical" href="https://minutes.benbenlabs.com/guide/">
<title>${homeTitle}</title>
<style>${css}</style>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="mast"><div>
  <a class="brand" href="#home">${name}<span>Guide</span></a>
  <nav aria-label="Product" class="product">
    <a href="../overview/">Overview</a><a href="../demo/">Try the demo</a><a class="open" href="../">Open ${name} ${arrow}</a>
  </nav>
  <select id="theme" aria-label="Guide appearance" title="Guide appearance">
    <option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option>
  </select>
</div></header>
<div class="layout">
  <aside class="shelf">
    <button id="menu" aria-expanded="false" aria-controls="topics">Browse topics <span>⌄</span></button>
    <nav id="topics" aria-label="Guide topics">
      <a class="all" href="#all">All topics <span>${topics.length}</span></a>
      ${groups.map(g=>`<details data-nav="${g.id}"><summary>${escape(g.title)}<span>${g.topics.length}</span></summary>
        <a href="#${g.id}">All topics in ${escape(g.title)}</a>${g.topics.map(topicLink).join("")}
      </details>`).join("\n")}
    </nav>
    <small>${version}</small>
  </aside>
  <main id="main" tabindex="-1">
    <div class="search" role="search">
      <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="7.75"/><path d="m16 16 5 5"/></svg>
      <input type="search" id="find" maxlength="100" autocomplete="off" spellcheck="false" placeholder="Find a topic" aria-label="Find a topic" aria-controls="results" aria-keyshortcuts="/">
      <kbd id="key">/</kbd><button type="button" hidden id="clear">Clear</button>
    </div>
    <div id="results" hidden><p role="status"></p><nav aria-label="Search results"></nav></div>
    <section id="home" tabindex="-1" class="page">
      <div class="intro"><p class="eyebrow">${version}</p><h1>${homeTitle}</h1>
        <p>Start with a note, bring in a transcript or find the words behind a decision. You can try each step with a fictional meeting.</p>
        <a class="start" href="#t01">Explore the sample ${arrow}</a>
      </div>
      <h2>Common tasks</h2>
      <div class="featured">${catalog.featured.map(id=>row(byId(id))).join("")}</div>
      <p class="fine">Search works offline and stays on this page. Press <kbd>/</kbd> to start. Use ↑ and ↓ to choose a topic, Enter to open it and Esc to clear.</p>
      <p class="fine">Keep this HTML file to read and print articles offline. Illustrations use fictional examples. Live meetings and provider connections are unverified in 3.0.1.</p>
    </section>
    <section id="all" tabindex="-1" class="page">
      <nav class="crumbs" aria-label="Breadcrumb"><a href="#home">Guide</a><span>›</span>All topics</nav>
      <h1>All topics</h1>
      ${groups.map(g => `<h2><a href="#${g.id}">${escape(g.title)} ${arrow}</a></h2><div class="directory">${g.topics.map(topicLink).join("")}</div>`).join("")}
    </section>
    ${pages}
    <footer><a href="#home">Guide home</a><a href="#all">All topics</a><a href="#t50">Get support</a><a href="https://github.com/benbenlabs/minutes">GitHub</a><span>${name} by <a href="https://benbenlabs.com/">${escape(catalog.source)}</a></span></footer>
  </main>
</div>
<dialog id="zoom"><div><button type="button" id="close">Close</button></div><figure></figure></dialog>
<div id="toast" role="status" hidden></div>
<script type="application/json" id="index">${index}</script>
<script>${script}</script>
</body>
</html>
`;
}

// The extension can be installed alone. Keep help, including recovery steps,
// independent of the site, network, vault, extension messages and JavaScript.
export function renderOffline() {
  const nav = groups.map(g => `<section><h2>${escape(g.title)}</h2>
    <ol start="${topics.indexOf(g.topics[0])+1}">${g.topics.map(t => `<li>${topicLink(t)}</li>`).join("")}</ol></section>`).join("\n");
  const body = topics.map((t,i) => `<article id="${t.id}">
    <p><a href="#contents">All topics</a> · ${version}</p>
    <h2>${i+1}. ${escape(t.title)}</h2>
    <p>${prose(catalog.contexts[t.context])}</p>
    ${t.sections.map(s=>`<section id="${t.id}-${s.id}">
      <h3>${escape(s.title)}</h3><p>${prose(s.intro)}</p>
      <ol>${s.steps.map(([label,words])=>`<li><strong>${prose(label)}</strong><br>${prose(words)}</li>`).join("")}</ol>
      <aside><strong>${prose(s.tip[0])}</strong><br>${prose(s.tip[1])}</aside>
    </section>`).join("")}
    <h3>Related topics</h3>
    <nav>${t.related.map(id=>topicLink(byId(id))).join(" · ")}</nav>
    <p>${i>0 ? `<a href="#${topics[i-1].id}" rel="prev">← Previous</a> · ` : ""}<a href="#contents">All topics</a>${i+1<topics.length?` · <a href="#${topics[i+1].id}" rel="next">Next →</a>`:""}</p>
  </article>`).join("\n");
  const style = read("offline.css");
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'sha256-${digest(style)}'; base-uri 'none'; form-action 'none'">
<title>${escape(catalog.product)} offline guide</title>
<meta name="author" content="${escape(catalog.source)}">
<style>${style}</style>
</head>
<body>
<header id="contents"><h1>${escape(catalog.product)} offline guide</h1>
<p>${version}</p>
<p>Choose a topic or use your browser’s Find command to search the entire guide. This copy opens without a connection. Follow the steps and examples in the illustrated web guide for additional practice.</p>
<p><a href="#t05">Recovery keys</a> · <a href="#t39">Restore a backup</a> · <a href="#t44">Privacy</a> · <a href="#t50">Get support</a></p>
<nav>${nav}</nav></header>
<main>${body}</main>
<footer><p>${escape(catalog.product)} by ${escape(catalog.source)} · <a href="#t50">Get support</a></p></footer>
</body></html>
`;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(here)) {
  writeFileSync(join(folder, "index.html"), render());
  writeFileSync(join(folder, "../../guide.html"), renderOffline());
  console.log(`Generated ${topics.length} articles in site/guide/index.html and guide.html`);
}
