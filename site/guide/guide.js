(() => {
  "use strict";
  const get = id => document.getElementById(id);
  const all = (selector, within = document) => [...within.querySelectorAll(selector)];
  const pages = all(".page");
  const find = get("find");
  const results = get("results");
  const list = results.querySelector("nav");
  const index = JSON.parse(get("index").textContent);
  const title = document.title;
  const zoom = get("zoom");
  const menu = get("menu");
  const offline = location.protocol === "file:";
  let current = get("home");
  let cursor = -1;
  let timer;

  // The exported document also works as a lone file, away from the larger site.
  if (offline) {
    // Keep standalone copies independent of the location of the saved guide.
    all("[data-install]").forEach(a => {
      a.href = "https://minutes.benbenlabs.com/download/";
      a.textContent += " (online)";
    });
    const local = [["#t01", "Welcome"], ["#t06", "Rehearse"], ["#t40", "Web app help"]];
    all(".product a").forEach((a,i) => {
      a.href = local[i][0];
      a.textContent = local[i][1];
    });
  }

  get("theme").addEventListener("change", event => {
    for (const node of [document.documentElement, document.body]) {
      node.dataset.theme = event.target.value;
    }
  });

  const setMenu = open => menu.setAttribute("aria-expanded",String(open));
  menu.addEventListener("click", () => setMenu(menu.getAttribute("aria-expanded") !== "true"));
  function clearResults() {
    find.value = "";
    get("clear").hidden = true;
    get("key").hidden = false;
    results.hidden = true;
    list.replaceChildren();
    current.hidden = false;
    cursor = -1;
  }
  function go(initial = false) {
    let anchor = get(location.hash.slice(1));
    if (!anchor?.matches(".page,.lesson")) anchor = get("home");
    current = anchor.closest(".page");
    clearResults();
    for (const page of pages) page.hidden = page !== current;
    setMenu(false);
    if (zoom.open) zoom.close();
    const heading = current.querySelector("h1").textContent.trim();
    document.title = current.id === "home" ? title : `${heading} · ${title}`;
    const group = current.dataset.group || current.id;
    for (const groupNav of all("[data-nav]")) groupNav.open = groupNav.dataset.nav === group;
    for (const link of all("#topics a")) {
      if (link.hash.slice(1) === current.id) link.setAttribute("aria-current","page");
      else link.removeAttribute("aria-current");
    }
    if (!initial) anchor.focus({ preventScroll:true });
    if (anchor !== current) anchor.scrollIntoView({ block:"start" });
    else window.scrollTo(0,0);
    const active = document.querySelector("#topics [aria-current]");
    const shelf = document.querySelector(".shelf");
    if (active && getComputedStyle(shelf).position === "sticky") {
      shelf.scrollTop = Math.max(0, active.offsetTop - shelf.clientHeight / 2);
    } else shelf.scrollTop = 0;
  }

  function highlight(parent, value, pattern) {
    let start = 0;
    for (const match of value.matchAll(pattern)) {
      const mark = document.createElement("mark");
      mark.textContent = match[0];
      parent.append(value.slice(start, match.index), mark);
      start = match.index + match[0].length;
    }
    parent.append(value.slice(start));
  }

  function hits(terms) {
    const best = new Map();
    for (const entry of index) {
      const fields = [entry.title,entry.section,entry.task,entry.terms,entry.text]
        .map(s => s.toLowerCase());
      let score = 0;
      for (const term of terms) {
        const where = fields.findIndex(s => s.includes(term));
        if (where === -1) { score = 0; break; }
        score += [15,10,8,5,1][where];
      }
      if (!score) continue;
      if (fields[0] === terms.join(" ")) score += 20;
      if ((best.get(entry.topic)?.score || 0) < score) best.set(entry.topic,{entry,score});
    }
    return [...best.values()].sort((a,b) => b.score-a.score);
  }

  function search() {
    const words = find.value.toLowerCase().match(/[\p{L}\p{N}]+/gu);
    if (!find.value.trim()) { clearResults(); return; }
    const terms = [...new Set(words || [])];
    // Each term is limited to letters and digits. A search never becomes HTML or a URL.
    const pattern = new RegExp(terms.sort((a,b)=>b.length-a.length).join("|"),"giu");
    const matches = terms.length ? hits(terms) : [];
    current.hidden = true;
    results.hidden = false;
    get("clear").hidden = false;
    get("key").hidden = true;
    cursor = -1;
    results.querySelector("p").textContent = matches.length
      ? `${matches.length} ${matches.length===1?"topic":"topics"} found`
      : "No topics found. Try one word, such as “backup”, “import” or “captions”.";
    list.replaceChildren();
    for (const {entry} of matches) {
      const a = document.createElement("a");
      a.href = "#" + entry.id;
      const heading = document.createElement("strong");
      const section = document.createElement("small");
      highlight(heading,entry.title,pattern);
      highlight(section,entry.section,pattern);
      a.append(heading,section);
      const first = entry.text.search(pattern);
      const start = Math.max(0,first-50);
      let snippet = (start?"…":"") + entry.text.slice(start,start+184);
      if (start+184 < entry.text.length) snippet += "…";
      highlight(a,snippet,pattern);
      if (![entry.title,entry.section,snippet].some(s=>s.search(pattern)!==-1)) {
        const matched = document.createElement("small");
        highlight(matched,"Also indexed under " + terms.join(", "),pattern);
        a.append(matched);
      }
      list.append(a);
    }
  }
  function reset() {
    clearResults();
    find.focus();
    find.scrollIntoView({block:"nearest"});
  }
  find.addEventListener("input",search);
  get("clear").addEventListener("click",reset);
  find.addEventListener("keydown", event => {
    if (event.isComposing) return;
    if (event.key==="Escape") { event.preventDefault(); reset(); return; }
    const links = all("a", list);
    if (!links.length) return;
    if (event.key==="Enter") {
      event.preventDefault();
      links[Math.max(cursor,0)].click();
    } else if (["ArrowDown","ArrowUp"].includes(event.key)) {
      event.preventDefault();
      cursor = event.key === "ArrowDown" ? (cursor+1)%links.length
        : (cursor<=0?links.length:cursor)-1;
      links.forEach((a,i)=>a.classList.toggle("selected",i===cursor));
      links[cursor].scrollIntoView({block:"nearest"});
    }
  });
  document.addEventListener("keydown", event => {
    if (zoom.open || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
    if (event.key==="/" && event.target!==find) {
      event.preventDefault();
      find.focus();
      find.select();
      find.scrollIntoView({block:"nearest"});
    } else if (event.key==="Escape" && list.contains(event.target)) reset();
    else if (event.key==="Escape" && menu.getAttribute("aria-expanded")==="true") {
      setMenu(false);
      menu.focus();
    }
  });

  async function copyLink(id) {
    // Never propagate a URL query, a previous fragment, a user name or a local file path.
    const link = offline ? "#" + id : location.origin + location.pathname + "#" + id;
    try {
      await navigator.clipboard.writeText(link);
      const message = get("toast");
      message.textContent = offline ? "Section anchor copied. Append it to your copy of this file." : "Link copied";
      message.hidden = false;
      clearTimeout(timer);
      timer = setTimeout(()=>{message.hidden=true;},3500);
    } catch {
      window.prompt(offline ? "Copy this section anchor" : "Copy this link",link);
    }
  }
  document.addEventListener("click",event=>{
    const button = event.target.closest("button");
    const link = event.target.closest("a");
    if (button?.hasAttribute("data-print")) window.print();
    if (button?.dataset.copy) copyLink(button.dataset.copy);
    if (button?.dataset.choice !== undefined) {
      const box = button.closest(".exercise");
      all("[data-choice]",box).forEach(b=>b.setAttribute("aria-pressed",String(b===button)));
      all("[data-feedback]",box).forEach(p=>{p.hidden=p.dataset.feedback!==button.dataset.choice;});
    }
    if (link?.dataset.enlarge) {
      event.preventDefault();
      const full = link.querySelector("img").cloneNode();
      full.loading = "eager";
      zoom.querySelector("figure").replaceChildren(full,link.nextElementSibling.cloneNode(true));
      zoom.showModal();
      zoom.scrollTop = 0;
    } else if (link?.getAttribute("href")?.startsWith("#") && link.hash===location.hash
      && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      go();
    }
  });
  get("close").addEventListener("click",()=>zoom.close());
  zoom.addEventListener("close",()=>zoom.querySelector("figure").replaceChildren());
  window.addEventListener("hashchange",()=>go());
  if ("scrollRestoration" in history) history.scrollRestoration = "manual";
  document.body.classList.add("ready");
  go(true);
})();
