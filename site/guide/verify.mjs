// Local documentation integrity checks only. No browser, telemetry or live services.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Script } from "node:vm";
import { catalog, folder, groups, makeIndex, read, render, renderOffline, topics } from "./generate.mjs";

const failures = [];
const check = (condition, message) => { if (!condition) failures.push(message); };
const site = process.argv.indexOf("--site");
const root = site === -1 ? null : resolve(process.argv[site+1]);
const routes = new Set(["../","../overview/","../demo/","../download/"]);
const external = new Set(["https://benbenlabs.com/","https://github.com/benbenlabs/minutes"]);
const manifest = JSON.parse(read("../../manifest.json"));
const web = read("index.html");
const offline = read("../../guide.html");
const ids = topics.map(t=>t.id);
const data = JSON.stringify({catalog,groups});
const sections = topics.flatMap(t=>t.sections);
const index = makeIndex();
const figures = new Set();
const required = {
  "panel.html": ["07","12","13","16","19","20","21","22","23","25","31","33","36","37","38","39","44"],
  "vault.html": ["04","05","39","44"],
  "transcript-import.js": ["08","09","11"]
};
const sources = new Map();
const two = n => String(n).padStart(2,"0");

check(catalog.version === manifest.version, "Guide and extension versions differ");
check(topics.length>=50 && topics.every((t,i)=>t.id==="t"+two(i+1)), "Keep topic ids stable and contiguous");
check(new Set(topics.map(t=>t.title)).size===topics.length, "Repeated article title");
check(index.length===sections.length, "Missing search entry");
for (const group of groups) {
  check(/^g\d+$/.test(group.id) && group.topics.length, `Empty or invalid category ${group.id}`);
  for (const t of group.topics) {
    check(t.title && t.task && t.sections.length && t.keywords && Object.hasOwn(catalog.contexts,t.context), `Incomplete topic ${t.id}`);
    check(t.related.length>=2 && t.related.every(id=>ids.includes(id)&&id!==t.id), `Invalid related topic for ${t.id}`);
    for (const s of t.sections) {
      const id = t.id+"-"+s.id;
      check(/^[a-z0-9-]+$/.test(id)&&s.steps.length>=2 && s.title && s.intro && s.tip.length===2, `Incomplete section ${id}`);
      if (s.example) check(s.example.answers[s.example.correct]?.length===2, `Incomplete example ${id}`);
      const f = s.figure;
      if (!f) continue;
      check(f.file === id+".png", `Figure filename and section differ at ${id}`);
      figures.add(f.file);
      const file = join(folder,"figures",id+".png");
      if (!existsSync(file)) {
        failures.push(`Missing illustration for ${id}`);
        continue;
      }
      const bytes = readFileSync(file);
      check(bytes.subarray(0,8).toString("hex")==="89504e470d0a1a0a" && bytes.readUInt32BE(16)===f.width && bytes.readUInt32BE(20)===f.height, `Unexpected image dimensions or type at ${id}`);
      const [start,height] = f.crop;
      check(start>=0 && start+height<=f.height && f.pointer>start && f.pointer<start+height, `Annotation outside illustration at ${id}`);
      let offset = 8;
      let last = "";
      while (offset+12<=bytes.length) {
        last = bytes.toString("ascii",offset+4,offset+8);
        check(["IHDR","IDAT","IEND"].includes(last), `Unreviewed PNG metadata at ${id}`);
        offset += bytes.readUInt32BE(offset)+12;
      }
      check(offset===bytes.length && last==="IEND", `Incomplete PNG at ${id}`);
    }
  }
}
check(figures.size>=35,"Illustration coverage dropped below the baseline");
for (const name of readdirSync(join(folder,"figures"))) check(figures.has(name),`Unreferenced figure ${name}`);
for (const file of readdirSync(join(folder,"topics"))) check(groups.some(g=>file===g.id+".json"),`Unreferenced topic file ${file}`);

function inspect(html, standalone) {
  const variant = standalone ? "extension" : "web";
  const all = [...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);
  const targets = new Set(all);
  check(all.length===targets.size,`Duplicated ${variant} id`);
  const seen = new Set();
  for (const [,link] of html.matchAll(/<a\b[^>]*\bhref="([^"]*)"/g)) {
    if (link.startsWith("#")) {
      check(targets.has(link.slice(1)),`Missing ${variant} target ${link}`);
      seen.add(link);
    } else if (!standalone && external.has(link)) {
      seen.add(link);
    } else {
      check(!standalone && routes.has(link),`Unexpected ${variant} route ${link}`);
      if (root && link === "../" && process.argv.includes("--server-entry")) {
        check(existsSync(resolve(root,"../src/routes/index.tsx")),"Missing companion root source");
      } else if (root) check(existsSync(join(root,"guide",link,"index.html")),`Unresolved static route ${link}`);
      seen.add(link);
    }
  }
  if (!standalone) {
    for (const link of [...routes, ...external]) check(seen.has(link),`Missing product route ${link}`);
    for (const g of groups) check(seen.has("#"+g.id) && html.includes(`data-nav="${g.id}"`),`Missing navigation to ${g.id}`);
    for (const row of index) check(targets.has(row.id),`Bad search destination ${row.id}`);
    for (const [,id] of html.matchAll(/\bdata-copy="([^"]+)"/g)) check(targets.has(id),`Invalid section link ${id}`);
  }
  const articles = [...html.matchAll(/<article id="([^"]+)"[^>]*>([\s\S]*?)<\/article>/g)];
  check(articles.length===topics.length,`Missing ${variant} article`);
  articles.forEach(([,id,body],i)=>{
    check(ids[i]===id && seen.has("#"+id),`Missing ${variant} topic index entry ${id}`);
    if (i>0) check(body.includes(`href="#${ids[i-1]}" rel="prev"`),`Missing previous link in ${id}`);
    if (i+1<ids.length) check(body.includes(`href="#${ids[i+1]}" rel="next"`),`Missing next link in ${id}`);
    for (const s of topics[i]?.sections || []) check(targets.has(id+"-"+s.id),`Missing ${variant} section in ${id}`);
  });
  if (standalone) check(!/<(?:script|img|embed|object|iframe|link)\b|\bsrc=|@import|url\(/i.test(html),"Extension help must be self-contained and script-free");
  else check(!/\bsrc="(?!data:image\/png;base64,)/.test(html),"External web guide resource");
}
inspect(web,false);
inspect(offline,true);
if (root) check(readFileSync(join(root,"guide","index.html"),"utf8").replace(/\r\n?/g,"\n")===web,"Stale assembled guide");

for (const [name,expected] of Object.entries(required)) {
  const source = read("../../"+name);
  const links = [...source.matchAll(/["'](guide\.html[^"']*)["']/g)].map(m=>m[1]);
  for (const link of links) {
    const id = link.slice("guide.html#".length);
    check(link==="guide.html#"+id && ids.includes(id) && offline.includes(`<article id="${id}"`),`Invalid help target in ${name}`);
    if (!sources.has(id)) sources.set(id,new Set());
    sources.get(id).add(name);
  }
  for (const n of expected) check(links.includes("guide.html#t"+n),`Missing ${name} help link to t${n}`);
}

// Guard specific product boundaries in the authored copy. This cannot evaluate
// all possible claims. Release review still compares the text against the UI.
const claims = [
  /\b(?:Google Meet|Zoom) (?:allows|supports|offers|includes|has) (?:our |automatic )?live (?:capture|transcription|recording)/i,
  /\b(?:capture|record|transcribe) (?:a |your |live )?(?:Zoom|Google Meet) (?:call|meeting|webinar)/i,
  /\b(?:Minutes|the extension|the website) (?:automatically |can )?(?:sends? (?:the |your )?emails?|syncs? (?:your |the )?(?:vaults?|meetings?)|joins? (?:your |the )?(?:Meet|Zoom))\b/i,
  /\b(?:guaranteed zero retention|zero retention guaranteed|unlimited free AI|free cloud speech|verified live capture|official store release|fully certified)\b/i,
  /\b(?:see|on|go to) pages? \d+/i,
];
for (const rule of claims) check(!rule.test(data),`Review unsupported claim or stale reference matching ${rule}`);
for (const [,version] of data.matchAll(/\b(\d+\.\d+\.\d+)\b/g)) check(version===catalog.version,"Outdated guide version");
for (const [n,requiredText] of [[8,"Google Meet is import only"],[9,"Zoom is import only"],[23,"Standard"],[37,"separate passphrase"],[38,"back up that project separately"],[40,"cannot open an encrypted project file"]]) {
  check(JSON.stringify(topics[n-1]).includes(requiredText),`Recheck platform or backup scope in t${two(n)}`);
}
new Script(read("guide.js"),{filename:"guide.js"}); // Parse without executing.
if (!failures.length) {
  check(render()===web,"Stale site guide. Run node site/guide/generate.mjs");
  check(renderOffline()===offline,"Stale offline guide. Run node site/guide/generate.mjs");
}
if (failures.length) throw new Error(failures.join("\n"));
console.log(`${groups.length} categories, ${topics.length} topics, ${index.length} indexed sections, ${figures.size} illustrations, ${sources.size} distinct contextual destinations.${root?" Static site routes checked.":" Product route names checked. Use --site for a static build."}`);
console.log("Topic | Feature | Sections | Figures | Contextual help");
for (const t of topics) console.log([t.id,t.title,t.sections.length,t.sections.filter(s=>s.figure).length,[...(sources.get(t.id)||[])].join(", ") || "Guide navigation"].join(" | "));
