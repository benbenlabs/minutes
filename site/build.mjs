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
 const doc='<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="description" content="'+description+'"><meta name="referrer" content="no-referrer">'+metadata+'<title>'+pageTitle+'</title><link rel="icon" href="/media/minutes.png"><link rel="stylesheet" href="/product.css"><script defer src="/product.js"></script></head><body data-page="'+key+'"><!--'+license+'--><div class="wrap"><nav><a class="logo" href="/overview/"><img src="/media/minutes.png" alt="" width="36" height="36">Minutes</a><div class="navlinks">'+nav.replace('href="/'+key+'/"','aria-current="page" href="/'+key+'/"')+'</div><a class="btn small soft" href="/">Open Minutes '+glyph('external')+'</a></nav><main>'+body+'</main><footer><div class="footlinks"><a href="/overview/">Minutes</a><a href="/guide/">User guide</a><a href="/whats-new/">What’s new</a><a href="/privacy">Privacy</a><a href="/security/">Security</a><a href="/support">Support</a><a href="/known-issues">Known issues</a><a href="/licenses/">Licenses</a><a href="https://github.com/benbenlabs/minutes">GitHub ↗</a></div><p>Minutes by '+studio+' · 3.0.1 · Start with fictional data in a separate profile.</p></footer></div></body></html>'
 publish(key+'/index.html',doc)
}
function lead(eyebrow,title,p){return '<section class="lede"><div class="eyebrow">'+eyebrow+'</div><h1>'+title+'</h1><p>'+p+'</p></section>'}
function list(rows){return '<ol class="list">'+rows.map(([name,desc])=>'<li><h3>'+name+'</h3><p>'+desc+'</p></li>').join('')+'</ol>'}
function story(file,title,body,link,label,flip=false){
 const pic='<figure><img loading="lazy" src="/media/'+file+'.png" alt="'+title.replace(/<[^>]*>/g,'')+'"><figcaption class="caption">Minutes panel · Fictional example</figcaption></figure>'
 const words='<article><h2>'+title+'</h2><p>'+body+'</p><a href="'+link+'">'+label+' →</a></article>'
 return '<section class="story">'+(flip?words+pic:pic+words)+'</section>'
}
html('licenses','Licenses and credits','Source code, license terms, project notices and third-party credits for Minutes 3.0.1.',
 lead('Minutes 3.0.1','Licenses and credits','Eligible first-party code uses the Mozilla Public License 2.0. Names, logos, artwork and the official distribution identity are separate. Third-party components keep their own terms.')+
 '<p>'+sourceLink+'</p>'+
 '<ul><li><a href="/licenses/license.txt">Mozilla Public License 2.0</a></li><li><a href="/licenses/notice.txt">Extension artwork and theme credits</a></li><li><a href="/licenses/third-party.txt">Third-party attributions</a></li><li><a href="/licenses/dependencies.json">Dependency inventory</a></li><li><a href="/licenses/dependency-licenses.txt">Dependency licenses and notices</a></li></ul>')
html('overview','Private notes for Chrome','Write notes, import an authorized transcript or review the Teams web caption workflow. Check the source of a decision and follow a commitment across meetings.',
'<div class="hero"><article><div class="eyebrow">'+glyph('lock')+' Stored in your browser</div><h1>Meeting notes<br><em>with context.</em></h1><p>Keep the exact words behind a decision. Turn a promise into a task and trace it back to the conversation.</p><div class="actions"><a class="btn" href="/">Open Minutes '+glyph('arrow')+'</a><a class="btn soft" href="/download/">Install for Chrome</a></div><span class="fine">Free to use · No account needed · AI optional</span></article>'+workshop+'</div>'+
 story('source','A draft you can <em>check.</em>','A recap says Jo promised a longer outline. Jo actually said “I’ll send the launch plan.” Follow the citation and restore the quote before sharing.','/guide/#t25','Check a draft')+
 story('action','A date changes. <em>Keep the reason.</em>','Sam has a new deadline for the workshop handouts. Update the action once and keep the earlier date and the reason in project history.','/guide/#t30','Explore project history',true)+
 list([['Start anywhere','Write a class note, paste an interview, import an authorized Zoom or Google Meet transcript or explore Teams web captions in Chrome. Live capture requires consent and remains unverified. <a href="/features/">Compare workflows.</a>'],['Keep your own copy','Save an encrypted project with its evidence. Check it in a fresh vault before you change devices. <a href="/guide/#t37">Practice recovery.</a>'],['Know what leaves','Local note-taking and search need no provider. Optional services can charge separately. Review the destination and what you will send. <a href="/security/">Read the data flow.</a>']]))
html('features','Features','Find the right starting point for notes, cross-meeting projects, captions and optional assistance.',lead('Choose a workflow','Start with what you have.','A paragraph, a transcript or a browser call can all become a useful record.')+
 list([['Class or interview','Use <a href="/guide/#t10">New note</a> to draft locally, choose headings and make practice cards. Check an exact passage against a local video or subtitle cue.'],['Teams on the web','With authorization and participant consent, Standard reads visible captions in Chrome. Check capture health and the final save. Live behavior needs verification. <a href="/guide/#t07">Teams setup.</a>'],['Meet or Zoom','Export a transcript with permission. Use <a href="/guide/#t08">Google Meet</a> or <a href="/guide/#t09">Zoom</a> in Import transcript, check speaker labels and times. These are import-only workflows.'],['Weekly project','Link related records. Search an earlier decision, attach the supporting words, assign a deadline and prepare the next meeting. <a href="/guide/#t29">Manage a project.</a>'],['Optional AI','With your own account and separate approval, OpenAI or Google Gemini can process tab audio and vocabulary. OpenRouter and the selected model provider can process reviewed text and images. Live connections are unverified. Check provider terms and fees. <a href="/guide/#t22">Understand costs.</a>']])+
 story('slides','Keep the slide <em>in context.</em>','Check the crop before saving. With permission, keep a presentation image beside a remark. Short slides may be missed, and sensitive material can appear in the crop.','/guide/#t16','Set slide boundaries'))
html('demo','Workshop planning','An interactive sample transcript. Check the original words, assign an action and practice recovery.','<div class="sample-workspace">'+workshop+'</div>')
// The archive and checksum are served independently of the static website.
// Only this page changes when the versioned downloads are enabled.
const offer301=process.env.MINUTES_DOWNLOAD_301 === '1'
const installVersion=offer301?'3.0.1':'2.6.0'
const zip=offer301?'/downloads/minutes-chrome-v3.0.1.zip':'/minutes-chrome.zip'
const installIntro=offer301
 ? 'Start with fictional notes in a separate Chrome profile. Keep your current installation and vault intact while you try 3.0.1.'
 : 'The available Chrome download is version 2.6.0. This website and its guide cover 3.0.1. Some features shown here are missing from 2.6.0.'
const previous=offer301
 ? '<p>Need the previous version? <a download href="/downloads/minutes-chrome-v2.6.0.zip">Download 2.6.0 (ZIP)</a> · <a download href="/downloads/minutes-chrome-v2.6.0.zip.sha256">2.6.0 SHA-256 checksum</a></p>'
 : ''
html('download','Install for Chrome','Download Minutes '+installVersion+' for Chrome, check its SHA-256 checksum and learn how to update or roll back without losing your original vault.',
 '<section class="lede"><div class="eyebrow">Chrome 116 or later · Extension '+installVersion+'</div><h1>Install Minutes for Chrome</h1><p>'+installIntro+'</p>'+
 '<div class="actions"><a class="btn" download href="'+zip+'">Download '+installVersion+' (ZIP)</a><a class="btn soft" download href="'+zip+'.sha256">'+installVersion+' SHA-256 checksum</a></div>'+
 previous+'<p>Want to try it first? <a href="/demo/">Open a sample meeting</a> without installing anything.</p></section>'+
 list([
  ['Protect your work first','Finish edits and confirm the last save. Keep your original profile, installation folder, version and extension ID. Back up the library and any projects separately. <a href="/guide/#t39">Test recovery</a> in a separate profile before changing anything. Read about <a href="/known-issues">timer delays and high memory use during large restores</a>.'],
  ['Check the download','Save the ZIP and its matching checksum. Use a local file checksum tool to calculate the ZIP’s SHA-256. Compare all 64 characters with the digest in the checksum file. Stop if they differ. Extract the ZIP to a new folder and keep it there.'],
  ['Install in a separate profile','In Chrome, add a new profile, continue without signing in and leave sync off. Open <b>chrome://extensions</b>. Turn on <b>Developer mode</b> and choose <b>Load unpacked</b>. Select the folder containing <b>manifest.json</b>. Check that Minutes shows version '+installVersion+' and pin it from the Extensions menu.'],
  ['Check your vault','Start with fictional content and leave providers disconnected. Store your vault passphrase and recovery key separately. Save a short example, reopen it and check the last line. Live Teams capture and provider connections remain unverified. Get permission and participant consent before any capture.'],
  ['Update safely','Load the new version from its own folder in a separate profile. A different folder can change the extension ID and open a different vault. The website also keeps its own vault tied to the browser profile and site address. Nothing syncs automatically. Restore a compatible backup copy and verify the records and attachments before switching. <a href="/guide/#t48">Updating Minutes</a>'],
  ['Roll back','Save any new work separately. Disable the new extension and return to your previous version in its original profile and folder. Never open a newer vault with older software. Use only a verified backup compatible with the earlier version. Clearing storage or removing the extension can erase local records. <a href="/guide/#t49">Uninstall safely</a>']
 ])+
 '<p>Minutes 3.0.1 · '+sourceLink+' · <a href="/support">Installation help</a></p>')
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
html('whats-new','What’s new','Changes in Minutes 3.0.1, backup compatibility and known issues.',
 lead('Version 3.0.1','What’s new in Minutes','Minutes now handles temporary data differently during encrypted backups. Existing vault and backup formats stay the same.')+
 list([
  ['Before updating','The companion and extension can update separately. Check the version on the <a href="/download/">Chrome installation page</a> and verify a backup in a separate profile. Keep the original profile and installation.'],
  ['Bring a transcript','In Minutes 3, import an authorized Zoom or Google Meet transcript and check names and times before saving. Both platforms are import only. Live Teams capture and provider connections remain unverified.'],
  ['Read offline','Open help inside the extension or save the illustrated <a href="/guide/">web guide</a> as an HTML file to use offline.'],
  ['Know the limits','Updates can lag under load, and large library restores can use substantial memory. Read the <a href="/known-issues">known issues</a> and <a href="/changelog">changes by version</a>.'],
  ['Explore the source','<a href="https://github.com/benbenlabs/minutes">Visit Minutes on GitHub</a> to read the code or suggest an improvement. See <a href="/licenses/">licenses and credits</a> for the MPL 2.0, third-party terms and branding.']
 ]))
console.log('Prepared product pages and offline guide')
