import { readFileSync, writeFileSync, copyFileSync, mkdirSync, lstatSync } from "node:fs"
import { dirname, join } from "node:path"
import { execFileSync } from "node:child_process"
const root=dirname(import.meta.dirname)
const dest=join(root,'Data/public')
function publish(relative,body){
 const file=join(dest,relative)
 mkdirSync(dirname(file),{recursive:true})
 writeFileSync(file,body)
}
const node=(file)=>execFileSync(process.execPath,[file],{cwd:root,stdio:'inherit',windowsHide:true})
node('site/guide/generate.mjs')
node('scripts/package-extension.mjs')
const resources=['product.css','product.js','media/sample.png','media/action.png','media/source.png','media/slides.png','guide/index.html']
for(const file of resources){const source=join(import.meta.dirname,file);if(!lstatSync(source).isFile())throw Error('Missing '+file);publish(file,readFileSync(source))}
publish('media/minutes.png',readFileSync(join(root,'icons/icon128.png')))
// Include notices with the built companion, including self-hosted distributions.
for(const [target,source] of Object.entries({
 'license.txt':'LICENSE','notice.txt':'NOTICE','third-party.txt':'THIRD_PARTY_NOTICES.md',
 'dependencies.json':'docs/DEPENDENCIES.json','dependency-licenses.txt':'docs/DEPENDENCY-LICENSES.txt'
}))publish('licenses/'+target,readFileSync(join(root,source)))
const revision=process.env.MINUTES_SOURCE_REVISION
if(revision!==undefined && !/^[a-f0-9]{40}$/.test(revision))throw Error('Expected a full lowercase commit ID')
const sourceUrl='https://github.com/benbenlabs/minutes'+(revision?'/tree/'+revision:'')
const sourceLink='<a rel="noreferrer" href="'+sourceUrl+'">'+(revision?'Source for this build · '+revision.slice(0,12):'Minutes source repository')+'</a>'
publish('licenses/index.html','<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Licenses · Minutes by Benben Labs</title><link rel="stylesheet" href="/product.css"><main class="wrap"><p><a href="/overview/">← Minutes</a></p><h1>Licenses and credits</h1><p>Minutes by Benben Labs · 3.0.1 · Source preview</p><p>Eligible first-party code uses the Mozilla Public License 2.0. Names, logos, artwork and the official distribution identity are separate. Third-party components keep their own terms.</p><ul><li><a href="/licenses/license.txt">Mozilla Public License 2.0</a></li><li><a href="/licenses/notice.txt">Extension artwork and theme credits</a></li><li><a href="/licenses/third-party.txt">Third-party attributions</a></li><li><a href="/licenses/dependencies.json">Dependency inventory</a></li><li><a href="/licenses/dependency-licenses.txt">Dependency licenses and notices</a></li></ul><p>'+sourceLink+'</p></main></html>')
const routes=[['overview','Overview'],['features','Features'],['demo','Sample meeting'],['guide','Guide'],['download','Install']]
// Reuse the product's checked-in Lucide glyphs with their full source notice.
const glyphs=readFileSync(join(root,'interface-icons.svg'),'utf8').split('\n').filter(x=>x.startsWith('<svg x='))
const license=readFileSync(join(root,'interface-icons.css'),'utf8').split('*/')[0].slice(3)
const names={bookmark:0,marked:1,flag:2,slide:4,play:6,check:10,shield:12,lock:13,action:16,chat:17,project:23,people:25,arrow:30,external:31,sound:33,file:34,restart:41,book:42}
function glyph(name){
 const source=glyphs[names[name]]
 if(!source?.includes('viewBox="0 0 24 24"'))throw Error('Missing interface icon '+name)
 const icon=source.replace(/^<svg x="[0-9]+"/,'<svg class="glyph" aria-hidden="true"')
 if(icon===source)throw Error('Unrecognized interface sprite')
 return icon
}
const workshop='<section id="demo"><noscript>This sample needs JavaScript. <a href="/guide/">Read the illustrated guide.</a></noscript></section><template id="symbols">'+Object.keys(names).map(k=>'<span data-glyph="'+k+'">'+glyph(k)+'</span>').join('')+'</template>'
const nav=routes.map(([key,title])=>'<a href="/'+key+'/">'+title+'</a>').join('')
const art=process.env.MINUTES_STUDIO_ART
if(art){
 for(const [destName,sourceName] of [['studio','color'],['studio-dark','dark']]){
  const source=join(art,sourceName+'.svg')
  if(!lstatSync(source).isFile())throw Error('Studio export unavailable')
  publish('media/'+destName+'.svg',readFileSync(source))
 }
}
const studio=art?'<a data-studio href="https://benbenlabs.com/" style="display:inline-flex;align-items:center;gap:6px"><picture><source media="(prefers-color-scheme: dark)" srcset="/media/studio-dark.svg"><img width="24" height="24" alt="" src="/media/studio.svg"></picture>Benben Labs</a>':'<a data-studio href="https://benbenlabs.com/">Benben Labs</a>'
const origin='https://minutes.benbenlabs.com'
const attribution='Minutes by Benben Labs'
const supportMail='<a href="mailto:minutes@benbenlabs.com">minutes@benbenlabs.com</a>'
function html(key,title,description,body){
 const canonical=origin+'/'+key+'/'
 const pageTitle=title+' · '+attribution
 const metadata=`<meta name="author" content="Benben Labs">
   <link rel="canonical" href="${canonical}">
   <meta property="og:type" content="website">
   <meta property="og:site_name" content="${attribution}">
   <meta property="og:title" content="${pageTitle}">
   <meta property="og:description" content="${description}">
   <meta property="og:url" content="${canonical}">
   <meta property="og:image" content="${origin}/media/minutes.png">
   <meta property="og:image:alt" content="Minutes app icon">`
 const doc='<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="description" content="'+description+'"><meta name="referrer" content="no-referrer">'+metadata+'<title>'+pageTitle+'</title><link rel="icon" href="/media/minutes.png"><link rel="stylesheet" href="/product.css"><script defer src="/product.js"></script></head><body data-page="'+key+'"><!--'+license+'--><div class="wrap"><nav><a class="logo" href="/overview/"><img src="/media/minutes.png" alt="" width="36" height="36">Minutes</a><div class="navlinks">'+nav.replace('href="/'+key+'/"','aria-current="page" href="/'+key+'/"')+'</div><a class="btn small soft" href="/">Open Minutes '+glyph('external')+'</a></nav><main>'+body+'</main><footer><div class="footlinks"><a href="/overview/">Minutes</a><a href="/guide/">User guide</a><a href="/whats-new/">What’s new</a><a href="/privacy">Privacy</a><a href="/security/">Security</a><a href="/support">Support</a><a href="/known-issues">Known issues</a><a href="/licenses/">Licenses</a><a href="https://github.com/benbenlabs/minutes">GitHub ↗</a></div><p>Minutes by '+studio+' · 3.0.1 · Source preview. Try it with fictional data in a separate profile.</p></footer></div></body></html>'
 publish(key+'/index.html',doc)
}
function lead(eyebrow,title,p){return '<section class="lede"><div class="eyebrow">'+eyebrow+'</div><h1>'+title+'</h1><p>'+p+'</p></section>'}
function list(rows){return '<ol class="list">'+rows.map(([name,desc])=>'<li><h3>'+name+'</h3><p>'+desc+'</p></li>').join('')+'</ol>'}
function story(file,title,body,link,label,flip=false){
 const pic='<figure><img loading="lazy" src="/media/'+file+'.png" alt="'+title.replace(/<[^>]*>/g,'')+'"><figcaption class="caption">Minutes panel · Fictional example</figcaption></figure>'
 const words='<article><h2>'+title+'</h2><p>'+body+'</p><a href="'+link+'">'+label+' →</a></article>'
 return '<section class="story">'+(flip?words+pic:pic+words)+'</section>'
}
html('overview','Private notes for Chrome','Write notes, import an authorized transcript or review the Teams web caption workflow. Check the source of a decision and follow a commitment across meetings.',
'<div class="hero"><article><div class="eyebrow">'+glyph('lock')+' Stored in your browser</div><h1>Meeting notes<br><em>with context.</em></h1><p>Keep the exact words behind a decision. Turn a promise into a task and trace it back to the conversation.</p><div class="actions"><a class="btn" href="/">Open Minutes '+glyph('arrow')+'</a><a class="btn soft" href="/download/">Install for Chrome</a></div><span class="fine">Free to use · No account needed · AI optional</span></article>'+workshop+'</div>'+
 story('source','A draft you can <em>check.</em>','A recap says Jo promised a longer outline. Jo actually said “I’ll send the launch plan.” Follow the citation and restore the quote before sharing.','/guide/#t25','Check a draft')+
 story('action','A date changes. <em>Keep the reason.</em>','Sam has a new deadline for the workshop handouts. Update the action once and keep the earlier date and the reason in project history.','/guide/#t30','Explore project history',true)+
 list([['Start anywhere','Write a class note, paste an interview, import an authorized Zoom or Google Meet transcript or explore Teams web captions in Chrome. Live capture requires consent and remains unverified. <a href="/features/">Compare workflows.</a>'],['Keep your own copy','Save an encrypted project with its evidence. Check it in a fresh vault before you change devices. <a href="/guide/#t37">Practice recovery.</a>'],['Know what leaves','Local note-taking and search need no provider. Optional services can charge separately. Review the destination and what you will send. <a href="/security/">Read the data flow.</a>']]))
html('features','Features','Find the right starting point for notes, cross-meeting projects, captions and optional assistance.',lead('Choose a workflow','Start with what you have.','A paragraph, a transcript or a browser call can all become a useful record.')+
 list([['Class or interview','Use <a href="/guide/#t10">New note</a> to draft locally, choose headings and make practice cards. Check an exact passage against a local video or subtitle cue.'],['Teams on the web','With authorization and participant consent, Standard reads visible captions in Chrome. Check capture health and the final save. Live behavior needs verification. <a href="/guide/#t07">Teams setup.</a>'],['Meet or Zoom','Export a transcript with permission. Use <a href="/guide/#t08">Google Meet</a> or <a href="/guide/#t09">Zoom</a> in Import transcript, check speaker labels and times. These are import-only workflows.'],['Weekly project','Link related records. Search an earlier decision, attach the supporting words, assign a deadline and prepare the next meeting. <a href="/guide/#t29">Manage a project.</a>'],['Optional AI','With your own account and separate approval, OpenAI or Google Gemini can process tab audio and vocabulary. OpenRouter and the selected model provider can process reviewed text and images. Live connections are unverified. Check provider terms and fees. <a href="/guide/#t22">Understand costs.</a>']])+
 story('slides','Keep the slide <em>in context.</em>','Check the crop before saving. With permission, keep a presentation image beside a remark. Short slides may be missed, and sensitive material can appear in the crop.','/guide/#t16','Set slide boundaries'))
html('demo','Workshop planning','An interactive sample transcript. Check the original words, assign an action and practice recovery.','<div class="sample-workspace">'+workshop+'</div>')
html('download','Local installation','Build Minutes from source in a fresh Chrome profile and explore a sample without credentials.',lead('3.0.1 · Source preview','Try it in a fresh profile.','Keep your everyday extension and data in place. Review <a href="/known-issues">timer delays and memory use during large restores</a> before testing. Use fictional content only.')+
 list([['Build locally','Open the checkout for this preview. '+sourceLink+'. With Node 24.19.0 and pnpm 11.19.0, follow docs/INSTALL.md and run <b>pnpm run build</b>. Extract the archive from <b>dist/</b> to a new folder. There is no 3.0.1 download. Older packages are for earlier versions. To explore without installing, <a href="/demo/">open a sample meeting</a>.'],['Choose a new profile','In Chrome 116 or later, create a separate profile, continue without signing in and keep sync off. Open <b>chrome://extensions</b>, turn on Developer mode and choose <b>Load unpacked</b>. Select the folder containing manifest.json.'],['Start with a sample','Check the version, pin Minutes and choose <b>Try a sample</b>. No call or key is needed. Before saving real work in an approved release, set a vault passphrase and store the recovery key separately.'],['Leave safely','Confirm any save, verify a backup in another practice vault and close the practice profile. Disabling the extension is safer than uninstalling with the only copy of your records. <a href="/guide/#t49">Uninstall safely.</a>']]))
html('security','Data and security','How Minutes separates local storage, optional processing, sensitive exports and recovery.',lead('Privacy by choice','Your device holds the record.','The extension and companion have separate encrypted browser vaults. They do not automatically synchronize.')+
 list([
  ['On your device','Write notes, import authorized transcripts and search locally. The core workflow is free without an account, subscription, ads or default telemetry. Loading this website contacts its host. The companion makes no AI requests.'],
  ['Before capture','Get authorization and participant consent first. Standard reads captions shown in Teams on the web. Teams handles speech recognition. Google Meet and Zoom are import only. Live Teams and provider behavior remain unverified.'],
  ['Chrome permissions','Storage holds the library. The side panel shows controls. Teams site access reads captions and meeting state. Temporary tab access or a separate screen selection permits slide capture. <a href="/privacy">Review all permissions.</a>'],
  ['Speech and sound','With separate approval, OpenAI or Google Gemini receives selected vocabulary, session settings and sound from the selected Teams tab. Optional tab capture and an offscreen document allow streaming even if you close the panel. Use <b>Stop AI audio</b> and return to Standard.'],
  ['Text and images','OpenRouter and the chosen model provider receive the text or prepared slide copies you approve. Review the exact request before sending. Your provider may charge for speech, text and images. Decline external requests to keep review local.'],
  ['Revoke access','Connection checks contact the provider. Disconnect in Settings and revoke the key separately at the provider. Stop slide sharing independently. You cannot recall content already sent. <a href="/guide/#t44">Privacy controls.</a>'],
  ['Keep a backup','Encryption cannot protect an unlocked screen, readable exports or older unencrypted copies. Clearing a profile can erase records. A project backup needs its own passphrase. Library backups require the matching export-time passphrase or recovery key. Without these, support cannot recover the file. <a href="/guide/#t39">Recovery options.</a>'],
  ['Report privately','Keep vulnerabilities out of public issues. Use the <a href="https://github.com/benbenlabs/minutes/security/advisories/new">private GitHub report form</a>. If unavailable, ask support for a private channel without sending incident details. Never share credentials, backups or real meeting details.'],
  ['Get product help','Start with the <a href="/guide/">searchable illustrated guide</a>. Email '+supportMail+' for setup, product or documentation questions. Use <a href="https://github.com/benbenlabs/minutes/issues">GitHub Issues</a> for ordinary bugs, compatibility reports and suggestions with fictional examples.']
 ]))
html('whats-new','What’s new','Changes in the proposed Minutes 3.0.1 release, compatibility and ways to contribute.',lead('Version 3.0.1','What’s new in Minutes.','This preview adds guided transcript imports, a searchable illustrated guide and a practice meeting.')+list([['Bring a transcript','Start from Zoom and Meet files with a speaker and timing preview. The existing Teams browser flow remains separate.'],['Read offline','Open contextual help inside the extension or keep a copy of the standalone <a href="/guide/">web guide</a>.'],['Build together','Source review makes data handling inspectable and gives contributors a way to improve adapters and documentation. The MPL 2.0 covers first-party code. Third-party materials retain their own terms. Product and studio branding stay separate. <a href="https://github.com/benbenlabs/minutes">View the project on GitHub.</a>'],['Review limits','A slowed-page timer and high-memory historical recovery are still open. The <a href="/known-issues">known issues</a> and <a href="/changelog">earlier notes</a> remain available.']]))
console.log('Prepared product pages and offline guide')
