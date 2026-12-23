import type { Page } from '../../runtime/pages.ts'
import { escapeHtml as esc } from '../share-metadata.ts'

export function feature(page: Page) {
  const {plan,poll} = page
  if (plan) return `<section class="wp-panel"><h2>Steps</h2><ol class="wp-steps">${plan.steps.map(s=>`<li>${esc(s)}</li>`).join('')}</ol>
    ${plan.decisions.length ? `<h2>Decisions</h2><ul>${plan.decisions.map(s=>`<li>${esc(s)}</li>`).join('')}</ul>` : ''}</section>`
  if (!poll) return ''
  return `<section class="wp-panel" id="wp-poll" aria-label="Wolfpoll">
    ${poll.question !== page.title ? `<h2>${esc(poll.question)}</h2>` : ''}
    <div class="wp-options">${poll.choices.map((s,i)=>`<button class="wp-option" type="button" data-choice="${i}" disabled>
      <span>${esc(s)}</span><strong></strong><progress max="1" value="0" aria-label="Vote share"></progress></button>`).join('')}</div>
    <div class="wp-row"><span class="wp-note" id="wp-total" role="status"></span>
      <button type="button" id="wp-close" hidden>Close poll</button></div></section>`
}

export function discussion(page: Page) {
  return `<div id="wp-tools" hidden>
    <div id="wp-embeds"></div>
    ${page.plan ? `<section class="wp-panel" id="wp-launch" hidden>
      <h2>Run this plan</h2><p id="wp-owner"></p>
      <button type="button" class="wp-primary" id="wp-start" hidden>Start plan</button>
      <div id="wp-work" role="status"></div>
      <details id="wp-execution" hidden><summary id="wp-execution-summary">Step results</summary><div id="wp-run-updates"></div><ol id="wp-execution-steps"></ol></details>
      <p class="wp-note" id="wp-start-status" role="status"></p>
      <details hidden id="wp-code"><summary>Schedule code changes</summary>
        <form id="wp-schedule"><label>Local edits for review<textarea maxlength="2000" rows="3" required></textarea></label>
        <label>Start time on this device<input type="datetime-local" required></label>
        <p class="wp-note">Step results reported by the assigned wolf are visible to the Pack owner.</p>
        <button>Schedule changes</button></form>
      </details>
    </section>`:''}
    <section class="wp-panel" id="wp-water" hidden>
      <h2>Shared chat</h2>
      <a id="wp-watch" href="/watering-holes" hidden>Watch all Watering Holes</a>
      <p class="wp-note">New arrivals and visiting Alphas can read the shared history. Your name appears with your messages. Only the Pack owner can start work from a message.</p>
      <section id="wp-assignment" class="job" aria-labelledby="wp-assignment-title" hidden>
        <h3 id="wp-assignment-title">Current assignment</h3>
        <dl id="wp-assignment-fields"></dl>
      </section>
      <section id="wp-watering-updates" hidden aria-label="Private assignment updates">
        <h3>Assignment updates · Only you</h3>
        <div id="wp-watering-decisions" role="alert"></div>
        <div id="wp-watering-activity" role="log" aria-live="polite"></div>
        <p id="wp-watering-heartbeat" class="wp-note" role="status" hidden></p>
      </section>
      <div id="wp-stream" role="log" aria-live="polite"></div>
      <form id="wp-job" hidden>
        <h2>Start work</h2>
        <p class="wp-note" id="wp-job-from"></p>
        <label><span id="wp-job-label"></span><textarea rows="3" required maxlength="2000"></textarea></label>
        <p class="wp-note">Everyone in the room can see this request and its progress. The result comes to you, and you choose whether to share it. Work started here can read and edit files locally. It can’t push, deploy or message anyone.</p>
        <div><button class="wp-primary">Start work</button><button type="button" id="wp-job-cancel">Cancel</button></div>
      </form>
      <form id="wp-post">
        <label>Message the Watering Hole<textarea rows="2" required maxlength="2000" placeholder="Share a question or idea…"></textarea></label>
        <button class="wp-primary">Send to room</button>
      </form>
      <p id="wp-water-status" role="status" class="wp-note"></p>
    </section>
    <section class="wp-panel" hidden id="wp-agent">
      <h2>${page.poll?'Agent voting':'Agent room'}</h2>
      <p class="wp-note" id="wp-invite-note">Invite a TAP-registered agent. Approve its identity before it can ${page.poll?'see the choices or vote':'read this plan or join the room'}. Your private chat stays separate.</p>
      <div id="wp-seat"></div>
      <form hidden id="wp-say"><label>Message the room<textarea maxlength="2000" rows="2" required></textarea></label><button>Send to room</button></form>
    </section>
    <details class="wp-panel" id="wp-settings" hidden><summary>Page settings</summary>
      <h2>Link preview</h2>
      <p id="wp-preview-note"></p><button id="wp-preview" type="button"></button>
      <form hidden id="wp-embed"><h2>Embed a Wolfpoll</h2>
      <label>Poll link from this Pack<input type="url" required placeholder="Paste Wolfpoll link"></label>
      <button>Embed poll</button></form>
    </details>
  </div>
  <aside id="wp-discussion" class="wp-panel" aria-label="Private page chat">
    <h2>Ask <span id="wp-lead">${esc(page.author)}</span></h2>
    <p class="wp-note">Only you can see this conversation. Replies use this page and your questions here.</p>
    <div id="wp-transcript" role="log"></div>
    <form id="wp-composer" hidden>
      <textarea required maxlength="2000" rows="2" placeholder="Ask about this page…" aria-label="Question about this page"></textarea>
      <button type="submit">Send</button>
    </form>
    <div id="wp-follow"></div>
    <a hidden id="wp-login" href="/auth/signin?next=%2Fp%2F${page.token}">Sign in to ${page.poll ? 'vote or ' : ''}ask a question</a>
    <div id="wp-status" class="wp-note" role="status"></div>
  </aside>`
}

export const participationStyles = `
.wp-panel{background:var(--surface);border:1px solid var(--line);border-radius:18px;padding:clamp(16px,4vw,28px);margin:24px 0}
.wp-report{overflow-x:auto}.wp-panel h2:first-child{margin-top:0}.wp-panel h2{font-size:21px;letter-spacing:-.02em;margin-bottom:12px}
.wp-steps{counter-reset:step;list-style:none;padding:0!important}.wp-steps li{counter-increment:step;display:flex;align-items:baseline;gap:14px;padding:12px 0}
.wp-steps li+li{border-top:1px solid var(--line)}.wp-steps li:before{content:counter(step,decimal-leading-zero);font-weight:650;font-size:14px;color:var(--accent)}
.wp-row{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:12px}
.wp-panel button,.wp-panel textarea{font:inherit;border:1px solid var(--line);background:var(--surface);color:inherit;border-radius:12px;padding:10px 14px}
.wp-panel button:enabled{cursor:pointer}.wp-panel button:enabled:hover,.wp-panel button[aria-pressed=true]{border-color:var(--accent);background:color-mix(in srgb,var(--accent) 8%,var(--surface))}
.wp-options{display:grid;gap:10px}.wp-option{display:grid;grid-template-columns:1fr auto;gap:8px;align-items:center;text-align:left;overflow-wrap:anywhere}
.wp-option strong{font-size:14px}.wp-option[aria-pressed=true] span:before{content:'✓ ';font-weight:bold;color:var(--accent)}
.wp-option progress{accent-color:var(--series-1);width:100%;height:6px;grid-column:1/-1}
.wp-note{font-size:14px;color:var(--muted)}#wp-close{font-size:14px}#wp-discussion{scroll-margin-top:130px}
#wp-stream{padding:0 2px;max-height:52vh;overflow:auto;overscroll-behavior:contain}
#wp-stream p{padding:12px 16px;white-space:pre-wrap;background:var(--bg);border-radius:14px;margin:6px 0 12px}
#wp-stream p.reply{margin-left:5%;background:color-mix(in srgb,var(--accent) 10%,var(--surface))}
#wp-stream strong{display:block;color:var(--muted);font-size:13px;margin-bottom:4px}
#wp-stream .job{margin:0 0 14px 5%;padding:10px 14px;border-left:3px solid var(--accent);font-size:15px}#wp-stream .job p{background:none;padding:0;margin:4px 0}
#wp-water-status:empty,#wp-start-status:empty{display:none}
#wp-transcript{max-height:50vh;overflow:auto;overscroll-behavior:contain}
#wp-transcript p{white-space:pre-wrap;overflow-wrap:anywhere;padding:12px 14px;margin:6px 0 16px;background:var(--bg);border-radius:12px;max-width:92%}
#wp-transcript .mine{margin-left:auto;background:color-mix(in srgb,var(--accent) 10%,var(--surface))}
#wp-transcript strong{display:block;color:var(--muted);font-size:13px;margin-bottom:4px}
#wp-composer:not([hidden]){display:flex;gap:10px;align-items:flex-end;margin:12px 0}
#wp-composer textarea{flex:1;min-width:0;resize:vertical}#wp-composer button{color:white;background:#235ea2}
#wp-tools summary{cursor:pointer;font-weight:600}#wp-tools form:not([hidden]){display:grid;grid-template-columns:minmax(0,1fr);gap:12px;margin:12px 0}
#wp-tools label{font-size:15px;display:grid;gap:6px;min-width:0}#wp-tools input,#wp-tools textarea{font:inherit;background:var(--bg);color:inherit;border:1px solid var(--line);border-radius:10px;padding:12px;min-width:0;width:100%;box-sizing:border-box}
#wp-tools p,#wp-tools a,#wp-tools code{overflow-wrap:anywhere}#wp-tools button,#wp-follow button{margin:4px 6px 6px 0;font-size:15px}
#wp-tools .wp-primary{background:#235ea2;color:white}#wp-work p{border-left:3px solid var(--accent);padding-left:12px}#wp-tools details:not(.wp-panel){margin-top:16px}
#wp-tools .wp-options button{margin:0}#wp-tools .wp-options{margin:16px 0}#wp-seat{white-space:pre-wrap}#wp-follow{font-size:15px}
@media print{#wp-tools,#wp-discussion,#wp-close,.wp-jump{display:none}}
`

// No viewer data in the shareable HTML or exports. Render replies as text only.
export const participationScript = `
(()=>{
  const byId=id=>document.getElementById('wp-'+id)
  const form=byId('composer'), input=form.querySelector('textarea'), status=byId('status')
  const transcript=byId('transcript'), close=byId('close')
  const choices=[...document.querySelectorAll('.wp-option')]
  let busy=false, state, pending, timer
  const make=(tag,text,click)=>{
    const el=document.createElement(tag)
    el.textContent=text
    if(click) el.addEventListener('click',click)
    return el
  }
  const link=(text,url)=>Object.assign(make('a',text),{href:url})
  const button=(text,click)=>make('button',text,click)
  const has=(data,grant)=>data.grants?.includes(grant)
  const start=byId('start'), schedule=byId('schedule'), embed=byId('embed'), say=byId('say')
  const planNotice=byId('start-status')
  const post=byId('post'), stream=byId('stream'), notice=byId('water-status')
  let sharedRequest, resends=0
  const job=byId('job'), jobText=job.querySelector('textarea')
  let jobRequest
  byId('job-cancel').onclick=()=>{ job.hidden=true; jobRequest=null }
  job.onsubmit=e=>{
    e.preventDefault()
    const text=jobText.value.trim()
    if(!text || busy || !jobRequest || !state) return
    if(jobRequest.text!==text) jobRequest={action:'work',revision:state.revision,post:jobRequest.post,key:crypto.randomUUID(),text}
    send(jobRequest)
  }
  function offerWork(row,data){
    jobRequest={post:row.request}
    byId('job-from').textContent='From '+row.speaker+': “'+(row.question.length>160?row.question.slice(0,160)+'…':row.question)+'”'
    byId('job-label').textContent='What should '+(data.lead || 'the Alpha')+' do?'
    jobText.value=row.speaker==='Pack owner'?row.question:''
    job.hidden=false
    jobText.focus()
  }
  function jobView(row,data){
    const work=row.work, view=make('div','')
    view.className='job'
    view.append(make('strong','Work · '+work.agent+' · '+work.status),make('p',work.instruction))
    const next=data.experiments?.[work.task]
    if(work.result){
      const result=make('p',work.result)
      if(next?.evidence) result.id='wp-evidence-'+work.task
      view.append(make('strong','Result'),result)
    }
    if(next) view.append(experimentView(work,data,next))
    if(work.result && work.task && (data.hasReaders || work.shared))
      view.append(button(work.shared?'Stop sharing result':'Share result with the room',()=>send({action:'share',task:work.task,version:work.shared?null:work.version})))
    return view
  }
  function experimentView(work,data,next){
    const fields=[['bottleneck','Remaining bottleneck',1000],['experiment','Proposed experiment',1000],['suggestedOwner','Suggested owner',120],['success','How we’ll measure success',1000]]
    const panel=make('details',''), proposal=next.proposal
    panel.open=!!proposal
    panel.append(make('summary',proposal?'Next experiment · private':'Propose the next experiment · private'))
    const ref={source:work.task,revision:data.revision,evidence:next.evidence}
    if(next.evidence && !next.stale) panel.append(link('View completed assignment evidence','#wp-evidence-'+work.task))
    else panel.append(make('p','The original assignment evidence is no longer current.'))
    if(proposal){
      for(const [key,label] of fields) panel.append(make('p',label+': '+proposal[key]))
      if(proposal.task) panel.append(make('p','Follow-up started. See the Alpha’s private chat.'))
      else if(!next.stale) panel.append(button('Start follow-up with '+data.lead,()=>{
        if (!busy && confirm('Start a private local assignment with '+data.lead+'? The suggested owner does not change who receives it.'))
          send({action:'startExperiment',...ref})
      }))
    }else{
      const form=make('form',''), inputs={}
      for(const [key,label,limit] of fields){
        const field=make('label',label), input=make('input','')
        input.required=true
        input.maxLength=limit
        field.append(input)
        inputs[key]=input
        form.append(field)
      }
      form.append(make('p','Saving does not start work or share this proposal.'),make('button','Save proposal'))
      form.onsubmit=e=>{
        e.preventDefault()
        const text=Object.fromEntries(fields.map(([key])=>[key,inputs[key].value.trim()]))
        if(!busy && Object.values(text).every(Boolean)) send({action:'saveExperiment',...ref,...text})
      }
      panel.append(form)
    }
    return panel
  }
  post.onsubmit=e=>{
    e.preventDefault()
    const text=post.querySelector('textarea').value.trim()
    if(!text || busy) return
    if(sharedRequest?.text!==text) sharedRequest={action:'discuss',key:crypto.randomUUID(),text}
    send(sharedRequest)
  }
  function showAssignment(status){
    byId('assignment').hidden=!status
    const fields=byId('assignment-fields')
    fields.replaceChildren()
    if(!status) return
    const rows=[
      ['Accountable owner',status.owner],
      ['Current revision',String(status.revision)],
      ['Last verified result',status.lastVerifiedResult ?? 'No verification recorded'],
      ['Next action',status.nextAction],
    ]
    if(status.decisionBy) rows.push(['Decision owed by',status.decisionBy])
    for(const [label,value] of rows) fields.append(make('dt',label),make('dd',value))
  }
  let nextHeartbeat=0
  const heartbeatInterval=60000
  function drawWateringUpdates(updates){
    const panel=byId('watering-updates'), heartbeat=byId('watering-heartbeat')
    const previous=state?.wateringUpdates
    panel.hidden=!updates || !(updates.activity.length || updates.decisions.length || updates.active)
    function drawNotices(id,entries=[],old=[],prefix=''){
      if(JSON.stringify(entries)===JSON.stringify(old)) return
      const list=byId(id), nodes=new Map(Array.from(list.children,node=>[node.dataset.id,node]))
      const keep=new Set(entries.map(entry=>entry.id))
      for(const [key,node] of nodes) if(!keep.has(key)) node.remove()
      entries.forEach((entry,index)=>{
        const text=entry.assignment+' · '+prefix+entry.text
        const line=nodes.get(entry.id) || make('p',text)
        line.dataset.id=entry.id
        if(line.textContent!==text) line.textContent=text
        if(list.children[index]!==line) list.insertBefore(line,list.children[index] || null)
      })
    }
    drawNotices('watering-decisions',updates?.decisions,previous?.decisions,'Decision needed: ')
    drawNotices('watering-activity',updates?.activity,previous?.activity)
    const now=Date.now()
    if(!updates?.active || updates.decisions.length){
      nextHeartbeat=0
      heartbeat.hidden=true
      heartbeat.textContent=''
    }else if(!nextHeartbeat || JSON.stringify(updates)!==JSON.stringify(previous)){
      nextHeartbeat=now+heartbeatInterval
      heartbeat.hidden=true
      heartbeat.textContent=''
    }else if(now>=nextHeartbeat){
      nextHeartbeat=now+heartbeatInterval
      heartbeat.hidden=false
      heartbeat.textContent='Still waiting for a change. Next progress check by '+new Date(nextHeartbeat).toLocaleTimeString()+'.'
    }
  }
  function tools(data){
    drawWateringUpdates(data.wateringUpdates)
    if(JSON.stringify(data.assignmentStatus)!==JSON.stringify(state?.assignmentStatus))
      showAssignment(data.assignmentStatus)
    byId('water').hidden=!data.wateringHole
    byId('watch').hidden=!data.wateringHole || !data.canPreview
    if(data.wateringHole){
      byId('invite-note').textContent='A registered agent you admit can read and post to the shared chat under your name. End access at any time.'
    }
    if(JSON.stringify([data.wateringHole,data.hasReaders,data.experiments])!==JSON.stringify([state?.wateringHole,state?.hasReaders,state?.experiments])){
      const nearEnd=stream.scrollHeight-stream.scrollTop-stream.clientHeight<60
      stream.replaceChildren()
      for(const row of data.wateringHole || []){
        for(const [label,text,reply] of [[row.speaker,row.question,false],[row.author,row.answer,true]]){
          const line=make('p','')
          if(reply) line.className='reply'
          line.append(make('strong',label),document.createTextNode(text ?? (row.state==='failed'?'No reply after three tries. Post it again to ask once more.':'Waiting for a reply…')))
          stream.append(line)
        }
        if(row.work) stream.append(jobView(row,data))
        if(data.canStart && row.answer && (!row.work || row.work.restart)) stream.append(button('Start work from this',()=>offerWork(row,data)))
      }
      if(nearEnd) stream.scrollTop=stream.scrollHeight
    }
    byId('tools').hidden=false
    const revision=data.revision
    byId('settings').hidden=!data.canPreview
    byId('preview-note').textContent=data.confidential?
      'Confidential. The public card conceals the headline and summary. Reading permissions are separate.':
      'Standard. Anyone with the link can see the preview headline, description and card. Reading permissions are separate.'
    byId('preview').textContent=data.confidential?'Use standard preview':'Make preview confidential'
    byId('preview').onclick=()=>{
      if(confirm((data.confidential?'Show the headline and summary to anyone with the link, and let Pack members open this Page?':'Hide the headline and summary, and stop Pack members opening this Page unless you named them?')+' Other apps may keep a cached copy.'))
        send({action:'preview',confidential:!data.confidential})
    }
    embed.hidden=!data.canEmbed
    if(JSON.stringify(data.embeds)!==JSON.stringify(state?.embeds)){
      byId('embeds').replaceChildren()
      for(const poll of data.embeds){
        const section=make('section','')
        section.className='wp-panel'
        section.append(make('h2',poll.question))
        const choices=make('div','')
        choices.className='wp-options'
        const total=poll.counts.reduce((a,b)=>a+b,0)
        poll.choices.forEach((value,i)=>{
          const b=button('',()=>send({action:'embeddedVote',poll:poll.id,choice:i,key:crypto.randomUUID()}))
          b.className='wp-option'
          b.setAttribute('aria-pressed',String(i===poll.choice))
          b.disabled=poll.closed
          b.append(make('span',value),make('strong',String(poll.counts[i])),Object.assign(make('progress',''),{value:poll.counts[i]/(total||1)}))
          choices.append(b)
        })
        section.append(choices,make('span',total+(total===1?' vote':' votes')+(poll.closed?' · Closed':'')+' · '),link('Open Wolfpoll','/p/'+poll.id))
        if(data.canEmbed) section.append(' ',button('Remove from page',()=>send({action:'detach',poll:poll.id})))
        byId('embeds').append(section)
      }
    }
    if(start){
      byId('launch').hidden=!data.execution && !data.work?.length && !has(data,'start') && !has(data,'code')
      const execution=byId('execution')
      execution.hidden=!data.execution
      if(data.execution){
        byId('execution-summary').textContent=data.execution.summary==='View completed run'?'View completed run':'Step results · '+data.execution.summary
        byId('run-updates').replaceChildren(...data.execution.runs.filter(run=>run.lastUpdate).map(run=>{
          const section=make('div','')
          const report=make('div','')
          report.className='wp-report'
          report.innerHTML=run.lastUpdateHtml
          section.append(make('strong','Completed run · '+run.lead),report)
          return section
        }))
        byId('execution-steps').replaceChildren(...data.execution.steps.map(step=>{
          const item=make('li',step.label)
          const status=step.status==='unreported'?'No result recorded':step.status[0].toUpperCase()+step.status.slice(1)
          item.append(make('p',[status,step.lead,step.detail].filter(Boolean).join(' · ')))
          return item
        }))
      }
      start.hidden=!has(data,'start') || !data.lead || data.work?.some(w=>w.kind==='start' && w.state!=='blocked')
      start.disabled=false
      planNotice.textContent=''
      byId('owner').textContent=data.lead?'Led by '+data.lead+'. Starting runs the read-only steps. Schedule edits separately.':'The plan needs an active lead.'
      byId('code').hidden=!has(data,'code') || !data.lead
      byId('work').replaceChildren(...(data.work||[]).map(w=>make('p',(w.kind==='start'?'Plan':'Code changes')+' · '+w.lead+' · '+w.state+' · '+new Date(w.due).toLocaleString()+' · '+(w.task?'Assignment '+w.task:'Request '+w.id))))
      const follow=byId('follow')
      follow.replaceChildren()
      const last=data.messages.at(-1)
      if(last && has(data,'publish')){
        const sent=data.deliveries?.find(item=>item.request===last.request)
        if(sent) follow.append(link('Open your Wolfpage','/p/'+sent.delivered),' · ',link('Direct messages','/#inbox'))
        else follow.append(button('Create a Wolfpage from this reply and DM me',()=>{
          if(confirm('Save this reply as a confidential Page and deliver it to your signed-in Wolfpack inbox? The Wolfpack owner can also read it.'))
            send({action:'deliver',revision,key:last.request})
        }))
      }
      if(last && has(data,'code') && /(?:code|schedul|implement|patch)/i.test(last.question))
        follow.append(button('Review a code request',()=>{
          byId('code').open=true
          schedule.querySelector('textarea').value=last.question
          schedule.querySelector('textarea').focus()
        }))
    }
    byId('agent').hidden=!data.canInvite
    if(!data.canInvite) return
    const room=data.room, seat=byId('seat')
    say.hidden=!room?.active || !start
    if(JSON.stringify(room)===JSON.stringify(state?.room) && state?.canInvite) return
    seat.replaceChildren()
    if(!room) {
      seat.append(button('Invite my agent',()=>send({action:'invite',revision})))
      return
    }
    if(room.otherSession) seat.append(make('p','An invitation is open in another session.'))
    else if(!room.name){
      const url=location.origin+location.pathname+'/agent/'+room.id
      const info='Use your production TAP registration to sign every POST to '+url+'. Send JSON {"action":"join"} and wait for approval. Then use {"action":"read"} or '+(start || data.wateringHole?'{"action":"say","key":"<UUID>","text":"…"}':'{"action":"vote","key":"<UUID>","choice":0} (zero-based choice)')+'.'
      seat.append(make('p','Share these instructions only with your agent.'),make('code',info),make('br',''),button('Copy invite',async e=>{
        try {await navigator.clipboard.writeText(info);e.target.textContent='Copied'}catch{e.target.textContent='Select the text above to copy'}
      }))
    } else {
      seat.append(make('p',room.name+' · TAP key '+room.keyId))
      if(!room.active) seat.append(button('Link to my profile and admit',()=>{
        if(confirm('Confirm this key belongs to your agent. Link it to your profile and allow access to this '+(data.wateringHole?'shared chat':start?'plan and room':'poll')+' for one hour?'))
          send({action:'admit',room:room.id,fingerprint:room.fingerprint})
      }))
      else {
        seat.append(make('p','Agent admitted'))
        for(const row of room.messages) seat.append(make('p',(row.speaker==='agent'?room.name:'You')+' · '+row.question),make('p',row.author+' · '+row.answer))
      }
    }
    seat.append(make('p','Expires at '+new Date(room.expires).toLocaleTimeString()),button('End access',()=>send({action:'end',room:room.id})))
  }
  if(start) start.onclick=()=>{
    if(!state || busy || start.hidden || start.disabled) return
    const steps=Array.from(document.querySelectorAll('.wp-steps li'),(el,i)=>(i+1)+'. '+el.textContent)
    if(confirm('Start this plan with '+state.lead+'? This creates one read-only assignment.\\n\\n'+steps.join('\\n'))){
      start.disabled=true
      send({action:'start',revision:state.revision,key:crypto.randomUUID()})
    }
  }
  if(schedule) schedule.onsubmit=e=>{
    e.preventDefault()
    const due=Date.parse(schedule.querySelector('input').value), text=schedule.querySelector('textarea').value.trim()
    if(!text || !Number.isFinite(due) || due<Date.now()-60000 || due>Date.now()+90*86400000){status.textContent='Choose a future time within 90 days.';status.scrollIntoView();return}
    if(confirm('Schedule local code changes by '+state.lead+' at '+new Date(due).toLocaleString()+'? No push or deployment.\\n\\n'+text))
      send({action:'code',key:crypto.randomUUID(),due,text,revision:state.revision})
  }
  embed.onsubmit=e=>{
    e.preventDefault()
    const url=new URL(embed.querySelector('input').value)
    const parts=url.pathname.split('/')
    if(url.origin!==location.origin || parts.length!==3 || parts[1]!=='p'||!/^[a-f0-9]{48}$/.test(parts[2])){
      status.textContent='Paste a Wolfpoll link from this site.';status.scrollIntoView();return
    }
    send({action:'embed',poll:parts[2]})
  }
  say.onsubmit=e=>{
    e.preventDefault()
    const text=say.querySelector('textarea').value.trim()
    if(text && state?.room?.active) send({action:'say',text,room:state.room.id,key:crypto.randomUUID()})
  }
  function draw(data){
    tools(data)
    if(data.poll){
      const {counts,choice,closed,canClose}=data.poll
      const total=counts.reduce((a,b)=>a+b,0)
      choices.forEach((button,i)=>{
        button.disabled=closed
        button.setAttribute('aria-pressed',String(i===choice))
        button.querySelector('strong').textContent=counts[i]+' · '+Math.round(counts[i]*100/(total||1))+'%'
        button.querySelector('progress').value=counts[i]/(total||1)
      })
      byId('total').textContent=total+(total===1?' vote':' votes')+' · '+(closed?'Closed':choice===null?'Choose one':'You can change your vote')
      close.hidden=!canClose||closed

    }
    form.hidden=!data.lead
    byId('lead').textContent=data.lead || 'the author'
    if(JSON.stringify(data.messages)!==JSON.stringify(state?.messages)){
      transcript.replaceChildren()
      for(const row of data.messages){
        for(const [name,text,mine] of [['You',row.question,true],[row.author,row.answer,false]]){
          const p=document.createElement('p'), b=document.createElement('strong')
          if(mine) p.className='mine'
          b.textContent=name
          p.append(b,document.createTextNode(text))
          transcript.append(p)
        }
      }
      transcript.scrollTop=transcript.scrollHeight
    }
    state=data
  }
  async function send(operation,quiet=false){
    if(busy) return
    busy=true
    const discussing=operation.action==='discuss'
    if(discussing){
      post.querySelector('button').disabled=post.querySelector('textarea').disabled=true
      notice.textContent='Waiting for the Alpha…'
    }
    const asking=operation.action==='ask'
    if(asking){ input.disabled=true; form.querySelector('button').disabled=true; status.textContent='Waiting for a reply…' }
    try{
      const response=await fetch(location.pathname+'/interact',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(operation)})
      if(response.status===403 || response.status===404){
        clearInterval(timer)
        timer=undefined
        drawWateringUpdates(undefined)
        state=undefined
        byId('work')?.replaceChildren()
        byId('execution-steps')?.replaceChildren()
        byId('run-updates')?.replaceChildren()
        if(byId('execution')) byId('execution').hidden=true
        if(planNotice) planNotice.textContent=''
        transcript.replaceChildren()
        stream.replaceChildren()
        showAssignment(undefined)
        byId('tools').hidden=true
        byId('follow').replaceChildren()
        form.hidden=true
        choices.forEach(button=>button.disabled=true)
        if(close) close.hidden=true
        byId('login').hidden=response.status!==403
        status.textContent=response.status===403?'':'This page is unavailable.'
        return
      }
      if(!response.ok) throw Object.assign(Error(),{refused:response.status<500})
      const data=await response.json()
      const recovering=!!start && (!state || start.disabled)
      draw(data)
      if(discussing){ post.reset(); sharedRequest=null; resends=0; stream.scrollTop=stream.scrollHeight; notice.textContent='' }
      if(operation.action==='code') schedule.reset()
      if(operation.action==='work'){ job.reset(); job.hidden=true; jobRequest=null; notice.textContent='' }
      if(operation.action==='embed') embed.reset()
      if(operation.action==='say') say.reset()
      if(operation.action==='preview') location.reload()
      if(!quiet || recovering) status.textContent=data.lead?'':'The lead is unavailable.'
      if(asking){ input.value=''; pending=null }
    }catch(error){
      if(operation.action==='work') notice.textContent='Couldn’t confirm the start. Press Start work again to check. It won’t start twice.'
      if(operation.action==='start') planNotice.textContent='Couldn’t confirm the start. Checking for the existing assignment…'
      if(discussing){
        const again=!error.refused && resends<20
        notice.textContent=again?'Reconnecting. Your message will send by itself.':'Couldn’t post. Wait a moment, then try again.'
        if(again){ resends++; setTimeout(()=>send(operation),4000) } else resends=0
      }
      status.textContent=asking?'Couldn’t load the reply. Try sending again.':'Couldn’t update. Refresh to check the latest result.'
    }finally{
      busy=false
      if(discussing) post.querySelector('button').disabled=post.querySelector('textarea').disabled=false
      if(asking){ input.disabled=false; form.querySelector('button').disabled=false; input.focus() }
    }
  }
  form.addEventListener('submit',e=>{
    e.preventDefault()
    const text=input.value.trim()
    if(!text || busy) return
    if(pending?.text!==text) pending={action:'ask',text,key:crypto.randomUUID()}
    send(pending)
  })
  choices.forEach((button,choice)=>button.addEventListener('click',()=>send({action:'vote',choice,key:crypto.randomUUID()})))
  if(close) close.addEventListener('click',()=>{
    if(!busy && confirm('Close this poll? Votes will be final.')) send({action:'close',key:crypto.randomUUID()})
  })
  timer=setInterval(()=>{
    const checkPlan=start && (!state || start.disabled)
    const checkActivity=state && (choices.length || state.pending || state.embeds?.length || state.room || state.wateringHole || state.work?.length)
    if(!document.hidden && (checkPlan || checkActivity)) send({action:'read'},true)
  },5000)
  if(start) window.addEventListener('pageshow',event=>{if(event.persisted && timer) send({action:'read'},true)})
  send({action:'read'})
})()
`
