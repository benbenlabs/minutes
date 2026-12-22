// All demonstration state is page-local. No extension messages, account, capture APIs or storage.
const stage=document.querySelector('#demo')
if(stage){
 const cues=[['00:03','June','We agreed to hold the workshop in the library.'],['00:18','Sam','I’ll invite the speakers on Monday.'],['00:44','Alex','Can we put a sign-up sheet by the door?']]
 const sequence=['Transcript','Review','Minutes','Tasks','Agenda','Recovery']
 const icon=name=>document.getElementById('symbols').content.querySelector('[data-glyph="'+name+'"]').innerHTML
 const compact=document.body.dataset.page==='overview'
 const pristine=()=>({step:0,n:3,started:true,marked:false,flag:false,slide:false,finished:false,source:0,draft:false,mail:false,owner:'Sam',task:false,linked:false,find:false,copied:false,reopened:false})
 let s=pristine(),timer
 const btn=(key,text,other=false,glyph='',active=false)=>'<button type="button" data-do="'+key+'" class="'+(other?'secondary':'continue')+(active?' selected':'')+'">'+(glyph?icon(glyph):'')+text+(!other?icon('arrow'):'')+'</button>'
 const cue=(n,interactive=false)=>{
   const [time,who,line]=cues[n]
   const chosen=n===0?s.marked:n===1?s.flag:false
   const control=n===0?btn('mark',s.marked?'Saved':'Bookmark',true,s.marked?'marked':'bookmark',s.marked):n===1?btn('flag',s.flag?'Flagged':'Flag action',true,'flag',s.flag):''
   return '<div class="turn speaker-'+n+(chosen?' chosen':'')+'"><b class="initial">'+who[0]+'</b><div><div class="by"><strong>'+who+'</strong><time>'+time+'</time></div><p>'+line+'</p></div>'+(interactive?control:'')+'</div>'
 }
 const presentation=()=>'<div class="presentation"><span class="slide-icon">'+icon('slide')+'</span><div><strong>Library · East room</strong><small>Slide 01 · Saturday at 10 am</small></div>'+btn('slide',s.slide?'Saved':'Save slide',true,s.slide?'check':'slide',s.slide)+'</div>'
 function draw(){
   const {step,n}=s
   let left='',right='',controls='',status=''
   if(step===0){
    left='Bookmark June’s decision or flag Sam’s offer.'
    right='<div class="conversation">'+cues.slice(0,n).map((_,i)=>cue(i,true)).join('')+presentation()+'</div>'
    controls=n===3?btn('end','Review meeting'):''
    status=n===3?([s.marked&&'Decision saved',s.flag&&'Action flagged',s.slide&&'Slide saved'].filter(Boolean).join(' · ')||'Nothing is recorded or saved to your vault.'):'Replaying sample captions…'
   }else if(step===1){
    left='Select a claim and check the exact words behind it. The question about a sign-up sheet is still open.'
    controls=btn('decision','Check decision',true)+btn('promise','Check action',true)+btn('draft','Make minutes')
    right='<h3>'+(s.source?'Invitation assigned':'Room agreed')+'</h3><p>Transcript evidence</p>'+cue(s.source)+(s.slide?presentation():'')
    status=(s.marked?'1 bookmark':'No bookmarks')+' · '+(s.flag?'1 flagged action':'No flags')+' · '+(s.slide?'1 slide':'No slides')
   }else if(step===2){
    left='Keep the decision, the promise and the open question separate. Review the follow-up before sharing it.'
    right=s.mail?'<h3>Draft · Workshop follow-up</h3><p>Thanks, everyone. We agreed on the library. Sam will invite the speakers Monday. Who can bring the sign-up sheet?</p>':'<h3>Studio workshop · Minutes</h3><p><b>Decision</b>　Meet at the library.</p><p><b>Action</b>　Sam to invite speakers by Monday.</p><p><b>Open</b>　Sign-up sheet by the door?</p>'
    controls=btn('mail',s.mail?'See minutes':'Review email',true)+btn('assign','Set an owner')
    status='Draft only. No email is sent.'
   }else if(step===3){
    left='Sam offered to invite the speakers. Assign the action and link this conversation to a project.'
    right=cue(1)+'<p><label>Owner　<select id="owner">'+['Sam','June','Alex'].map(n=>'<option'+(n===s.owner?' selected':'')+'>'+n+'</option>').join('')+'</select></label></p><div class="note">Invite speakers · Monday</div>'
    controls=btn('task','Assign to '+s.owner,true)+btn('link',s.linked?'Unlink project':'Link to Workshop',true)+(s.task&&s.linked?btn('prep','Prepare next call'):'')
    status=(s.task?'Assigned to '+s.owner:'Needs confirmation')+' · '+(s.linked?'Workshop linked':'No project selected')
   }else if(step===4){
    left='Look up “speakers” in the Workshop project. Compare the earlier conversation with this one before setting the next agenda.'
    right='<p><label>Search two meetings<br><input id="query" type="search" value="speakers"></label></p><div id="hits"></div>'
    controls=btn('agenda','Prepare agenda',true)+btn('recover','Explore recovery')
    status=s.find?'Agenda prepared. Confirm invitations with '+s.owner+' and settle the sign-up sheet.':'Project · Workshop'
   }else{
    left='Practice restoring the project. For real backups, protect the file with its own passphrase and verify it in a fresh vault before replacing the original.'
    right=s.reopened?'<h3>Practice copy reopened</h3><p>Workshop · 2 meetings · '+(s.slide?1:0)+' slides</p>'+cue(1)+'<p>Invite speakers · '+s.owner+' · Monday</p>':s.copied?'<h3>Preview · Workshop.mnproject</h3><p>Two meetings and one commitment. The original remains in place.</p>':'<div class="note">No passphrase needed here. No actual file will be created.</div>'
    controls=s.reopened?btn('reset','Start again'):s.copied?btn('open','Simulate restore')+btn('cancel','Cancel preview',true):btn('copy','Simulate backup')
    status=s.reopened?'Source and copy agree in this simulation.':'Practice only · No real encryption or storage'
   }
   const tag=compact?'h2':'h1'
   const reset=s.reopened&&step===5?'':step===0?btn('begin',n===3?'Replay':'Replaying',true,'play'):btn('reset','Restart',true,'restart')
   const heading='<div class="sample-head"><div><span class="sample-label">Sample meeting</span><'+tag+'>Workshop planning</'+tag+'></div>'+reset+'</div>'
   const tabs='<div class="tabs">'+sequence.map((name,i)=>'<button class="'+(i===step?'on':'')+'" '+(i>(s.max||0)?'disabled':'')+' data-go="'+i+'">'+name+'</button>').join('')+'</div>'
   const context='<div class="prompt">'+(step===0?'':'<h3>'+sequence[step]+'</h3>')+'<p>'+left+'</p></div>'
   const paper='<div class="paper" aria-live="polite">'+right+'</div>'
   const bar='<div class="bar"><p class="status">'+status+'</p><div class="group">'+controls+'</div></div>'
   stage.innerHTML=heading+'<div class="desk">'+tabs+'<div class="work">'+context+paper+bar+'</div></div>'
   if(step===0&&n<3)stage.querySelector('[data-do="begin"]').disabled=true
   const owner=document.getElementById('owner')
   if(owner)owner.onchange=()=>{s.owner=owner.value;s.task=false;s.max=3;draw()}
   const query=document.getElementById('query')
   if(query){query.oninput=()=>{const matches=['Planning · June asked how many speakers to invite.','Workshop · Sam offered to invite the speakers Monday.'].filter(x=>x.toLowerCase().includes(query.value.toLowerCase().trim()));document.getElementById('hits').innerHTML=matches.map(x=>'<div class="note">'+x+'</div>').join('')||'<p>No match. Try workshop or speakers.</p>'};query.oninput()}
 }
 stage.addEventListener('click',event=>{
   const button=event.target.closest('button');if(!button)return
   const name=button.dataset.do
   if(button.dataset.go!==undefined)s.step=Number(button.dataset.go)
   if(name==='reset'){clearInterval(timer);s=pristine()}
   if(name==='begin'){clearInterval(timer);s=pristine();s.n=1;timer=setInterval(()=>{s.n++;if(s.n===3)clearInterval(timer);draw()},950)}
   if(name==='mark')s.marked=!s.marked
   if(name==='slide')s.slide=!s.slide
   if(name==='flag')s.flag=!s.flag
   if(name==='decision'||name==='promise')s.source=Number(name==='promise')
   if(name==='mail')s.mail=!s.mail
   if(name==='task')s.task=true
   if(name==='link'){s.linked=!s.linked;if(!s.linked)s.max=3}
   if(name==='agenda')s.find=true
   if(name==='copy'||name==='cancel')s.copied=name==='copy'
   if(name==='open')s.reopened=true
   if(['end','draft','assign','prep','recover'].includes(name))s.step++
   s.max=Math.max(s.max||0,s.step);draw()
   if(['end','draft','assign','prep','recover','reset'].includes(name)||button.dataset.go!==undefined){
     const bounds=stage.getBoundingClientRect()
     if(bounds.top<0||bounds.bottom>innerHeight)stage.scrollIntoView({block:'start'})
   }
   const next=[...stage.querySelectorAll('button')].find(b=>b.dataset.do===name)
   ;(next||stage.querySelector('button.on')).focus({preventScroll:true})
 })
 draw()
}
