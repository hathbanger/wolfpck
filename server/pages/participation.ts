import { annotationScript } from './annotations.ts'
import { chatScript } from './chat.ts'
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
    <details class="wp-panel" id="wp-settings" hidden><summary>Page settings</summary>
      <h2>Link preview</h2>
      <p id="wp-preview-note"></p><button id="wp-preview" type="button"></button>
      <form hidden id="wp-embed"><h2>Embed a Wolfpoll</h2>
      <label>Poll link from this Pack<input type="url" required placeholder="Paste Wolfpoll link"></label>
      <button>Embed poll</button></form>
    </details>
  </div>`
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
#wp-start-status:empty{display:none}
#wp-tools summary{cursor:pointer;font-weight:600}#wp-tools form:not([hidden]){display:grid;grid-template-columns:minmax(0,1fr);gap:12px;margin:12px 0}
#wp-tools label{font-size:15px;display:grid;gap:6px;min-width:0}#wp-tools input,#wp-tools textarea{font:inherit;background:var(--bg);color:inherit;border:1px solid var(--line);border-radius:10px;padding:12px;min-width:0;width:100%;box-sizing:border-box}
#wp-tools p,#wp-tools a,#wp-tools code{overflow-wrap:anywhere}#wp-tools button{margin:4px 6px 6px 0;font-size:15px}
#wp-tools .wp-primary{background:#235ea2;color:white}#wp-work p{border-left:3px solid var(--accent);padding-left:12px}#wp-tools details:not(.wp-panel){margin-top:16px}
#wp-tools .wp-options button{margin:0}#wp-tools .wp-options{margin:16px 0}
@media print{#wp-tools,#wp-discussion,#wp-close,.wp-jump{display:none}}
`

// Keep chat and page actions on the same authenticated state snapshot.
export const participationScript = `
(()=>{
  const byId=id=>document.getElementById('wp-'+id)
  const status=byId('status'), close=byId('close')
  const choices=[...document.querySelectorAll('.wp-option')]
  let busy=false, state, timer, reading, disconnected=false
  const make=(tag,text,click)=>{
    const el=document.createElement(tag)
    el.textContent=text
    if(click) el.addEventListener('click',click)
    return el
  }
  const link=(text,url)=>Object.assign(make('a',text),{href:url})
  const button=(text,click)=>make('button',text,click)
  const has=(data,grant)=>data.grants?.includes(grant)
  const start=byId('start'), schedule=byId('schedule'), embed=byId('embed')
  const planNotice=byId('start-status')
  ${chatScript}
  ${annotationScript}
  function tools(data){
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
    renderChat(data)
    state=data
    annotations?.update(data)
  }
  async function send(operation,quiet=false){
    if(busy) return
    // A background read must never swallow a click or overwrite a later write.
    const read=operation.action==='read'
    if(read && reading) return
    reading=read ? operation : undefined
    busy=!read
    if(busy){personal.waiting(true);sharedChat.waiting(true)}
    const chat=operation.action==='ask'?personal:operation.action==='say'?sharedChat:null
    if(chat){chat.sending(true);status.textContent='Waiting for a reply…'}
    try{
      const response=await fetch(location.pathname+'/interact',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(operation)})
      if(read && reading!==operation) return
      if(response.status===403 || response.status===404){
        clearInterval(timer)
        timer=undefined
        state=undefined
        byId('work')?.replaceChildren()
        byId('execution-steps')?.replaceChildren()
        byId('run-updates')?.replaceChildren()
        if(byId('execution')) byId('execution').hidden=true
        if(planNotice) planNotice.textContent=''
        const lostNote=annotations?.reset()
        personal.reset()
        resetRoom()
        selectRoom(false)
        byId('switch').hidden=byId('welcome').hidden=true
        byId('tools').hidden=true
        byId('follow').replaceChildren()
        choices.forEach(button=>button.disabled=true)
        if(close) close.hidden=true
        byId('login').hidden=response.status!==403
        status.textContent=response.status===403?(chat?'Sign in again to send your question.':''):'This page is unavailable.'
        if(lostNote) status.textContent='Your note draft was cleared when access ended. Sign in again to check the saved notes.'
        return
      }
      if(!response.ok) throw Object.assign(Error(),{refused:response.status<500})
      const data=await response.json()
      if(read && reading!==operation) return
      const recovering=disconnected || !!start && (!state || start.disabled)
      disconnected=false
      draw(data)
      if(operation.action==='code') schedule.reset()
      if(operation.action==='embed') embed.reset()
      if(chat) chat.clear()
      if(operation.action==='preview') location.reload()
      if(!quiet || recovering) status.textContent=data.lead?'':'The lead is unavailable.'
      return true
    }catch(error){
      if(read && reading!==operation) return
      if(operation.action==='start') planNotice.textContent='Couldn’t confirm the start. Checking for the existing assignment…'
      disconnected=read
      status.textContent=chat?'Couldn’t load the reply. Try sending again.':quiet?'Connection interrupted. Checking again…':'Couldn’t update. Refresh to check the latest result.'
    }finally{
      if(read){
        if(reading===operation) reading=undefined
      }else{
        busy=false
        chat?.sending(false)
        personal.waiting(!!state?.pending)
        sharedChat.waiting(!!state?.room?.writing)
        if(chat && !chat.form.hidden && !byId(chat===personal?'private':'agent').hidden) chat.input.focus()
      }
    }
  }
  choices.forEach((button,choice)=>button.addEventListener('click',()=>send({action:'vote',choice,key:crypto.randomUUID()})))
  if(close) close.addEventListener('click',()=>{
    if(!busy && confirm('Close this poll? Votes will be final.')) send({action:'close',key:crypto.randomUUID()})
  })
  let lastCheck=0
  timer=setInterval(()=>{
    const checkPlan=start && (!state || start.disabled)
    const checkActivity=state && (choices.length || state.pending || state.embeds?.length || state.room || state.work?.length)
    if(!document.hidden && (checkPlan || checkActivity || disconnected) && (state?.room || !state || start?.disabled || Date.now()-lastCheck>=4500)){
      lastCheck=Date.now()
      send({action:'read'},true)
    }
  },2000)
  window.addEventListener('pageshow',event=>{if(event.persisted && timer) send({action:'read'},true)})
  send({action:'read'})
})()
`
