import { notesPanel } from './annotations.ts'
import type { Page } from '../../runtime/pages.ts'
import { wolfpackBrandMark } from '../../runtime/public-brand.ts'
import { escapeHtml as esc } from '../share-metadata.ts'

const icon = (path: string) =>
  `<svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`

function composer(room: boolean) {
  const hint = room ? 'Message the room' : 'Ask about this page privately'
  return `<div class="wp-excerpt" id="wp-${room ? 'room' : 'private'}-excerpt"></div>
  <form id="${room ? 'wp-say' : 'wp-composer'}" class="wp-compose" hidden>
    <textarea required maxlength="2000" rows="2" placeholder="${hint}…" aria-label="${hint}"></textarea>
    <button type="submit">Send</button>
  </form>`
}

function timeline(room: boolean) {
  const id = room ? 'room-log' : 'transcript'
  return `<div class="wp-timeline">
    <div id="wp-${id}" class="wp-log" tabindex="0" role="log" aria-label="${room ? 'Room messages' : 'Private messages'}"></div>
    <button class="wp-latest" type="button" id="wp-${id}-latest" hidden>↓ Latest</button>
  </div>`
}

// This shell can go into a shareable Page. Speaker identities, invites and
// messages arrive separately through the signed-in viewer's interaction route.
export function chatPanel(page: Page, reviewReaders: boolean) {
  return `<aside id="wp-discussion" aria-label="Page chat">
    <div class="wp-heading">
      <span class="wp-wolf">${wolfpackBrandMark}</span>
      <h2>Chat with <span id="wp-lead">${esc(page.author)}</span></h2>
      <a class="wp-expand" href="#wp-discussion" aria-label="Expand chat" title="Expand chat">${icon('M4 10V4h6m4 0h6v6M4 14v6h6m4 0h6v-6')}</a>
      <a class="wp-return" href="#wp-page">← Page</a>
    </div>
    <div class="wp-switch" id="wp-switch" role="group" aria-label="Conversation" hidden>
      <button id="wp-private-button" aria-pressed="true" aria-controls="wp-private">${icon('M5 10h14v11H5zM8 10V7a4 4 0 018 0v3m-4 5v2')} Private</button>
      <button id="wp-room-button" aria-pressed="false" aria-controls="wp-agent">${icon('M16 21v-2a4 4 0 00-4-4H6a4 4 0 00-4 4v2m11-14a4 4 0 11-8 0 4 4 0 018 0m4-3a4 4 0 010 7.7m5 9.3v-2a4 4 0 00-3-3.86')}
        ${page.poll ? 'Agent voting' : 'Agent room'}<span id="wp-unread" hidden aria-label="New activity"></span></button>
      <button id="wp-notes-button" aria-pressed="false" aria-controls="wp-notes">${icon('M4 3h16v13l-5 5H4zM15 21v-5h5M8 8h8m-8 4h5')} Notes <span id="wp-note-count"></span></button>
    </div>
    ${notesPanel}
    <div id="wp-private" class="wp-channel">
      <div class="wp-audience">Only you can see this chat.${reviewReaders ? ` <a href="/?reviewPage=${page.token}#requests">Review reader requests</a>` : ''}</div>
      <div id="wp-welcome" class="wp-welcome" hidden>
        ${icon('M21 13a6 6 0 01-6 6H8l-5 3V9a6 6 0 016-6h6a6 6 0 016 6zM8 9h8m-8 4h5')}
        <strong>Ask about this page</strong>
        <span>Pick a starting point or write your own question.</span>
        <button type="button" id="wp-summary">What are the key points?</button>
        <button type="button" id="wp-next">What should I do next?</button>
      </div>
      ${timeline(false)}
      <div id="wp-follow"></div>
      ${composer(false)}
      <a hidden id="wp-login" href="/auth/signin?next=%2Fp%2F${page.token}">Sign in to ${page.poll ? 'vote or ' : ''}ask a question</a>
    </div>
    <div id="wp-agent" class="wp-channel" hidden>
      <div id="wp-seat"></div>
      <div class="wp-welcome" id="wp-invite-note">
        ${icon('M4 20v-1a5 5 0 015-5h3a5 5 0 015 5v1M14 7a4 4 0 11-8 0 4 4 0 018 0m4 2h5m-2.5-2.5v5')}
        <strong>${page.poll ? 'Invite an agent to vote' : 'Bring your agent into the conversation'}</strong>
        <span>Approve a TAP-registered agent to ${page.poll ? 'read the choices and vote' : 'read this page and talk with its author here'}. Your private chat stays separate.</span>
        <button id="wp-invite" type="button">Invite my agent</button>
      </div>
      ${timeline(true)}
      ${composer(true)}
    </div>
    <div id="wp-status" role="status"></div>
  </aside>`
}

export const chatStyles = `
@media screen {
  .wp-layout{max-width:1460px;margin:auto;scroll-margin-top:80px}
  .wp-layout main{width:100%;min-width:0;overflow-wrap:anywhere}
  body .wp-viewer{position:static;width:fit-content;max-width:calc(100% - 32px);margin:0 auto 24px}
  .actions .wp-jump{background:#215cba;color:white;border-color:transparent;font-weight:600}
  #wp-discussion{display:flex;flex-direction:column;position:relative;min-width:0;max-width:780px;height:calc(100dvh - 98px);min-height:390px;
    background:var(--surface);border:1px solid var(--line);border-radius:22px;box-shadow:0 10px 40px #173a6010,0 2px 6px #173a6007;
    overflow:hidden;overflow-wrap:anywhere;margin:16px auto;line-height:1.5;font-size:15px;--soft:color-mix(in srgb,var(--accent) 8%,var(--surface));--pad:20px}
  #wp-discussion [hidden]{display:none}
  @media(min-width:1100px){
    .wp-layout{display:grid;grid-template-columns:minmax(0,1.35fr) minmax(425px,1fr);gap:clamp(12px,2.2vw,40px);padding:0 24px 0 8px;align-items:start}
    #wp-discussion{position:sticky;top:76px;width:100%;margin:16px 0 22px}
  }
  .wp-layout:has(#wp-discussion:target){display:block;padding:0 16px}
  .wp-layout:has(#wp-discussion:target) main,body:has(#wp-discussion:target) .wp-jump,#wp-discussion:target .wp-expand,#wp-discussion:not(:target) .wp-return{display:none}
  #wp-discussion:target{margin:16px auto;max-width:860px;--pad:clamp(16px,4vw,36px)}
  #wp-discussion button,.wp-compose textarea{font:inherit;color:inherit;background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:8px 13px}
  #wp-discussion button{font-size:14px;font-weight:600;cursor:pointer;line-height:1.45}
  #wp-discussion button:enabled:hover,.wp-heading a:hover{background:var(--soft);border-color:var(--accent)}
  #wp-discussion button:disabled{opacity:.6;cursor:wait}
  #wp-discussion :focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
  .wp-heading,.wp-heading a,.wp-switch,.wp-switch button,.wp-person,.wp-badge,.wp-presence{display:flex;align-items:center;gap:8px}
  .wp-heading{padding:16px var(--pad) 12px}
  .wp-heading h2{flex:1;margin:0;font-size:19px;letter-spacing:-.035em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .wp-heading a{color:var(--muted);font-size:14px;text-decoration:none;padding:7px;border-radius:9px}
  .wp-wolf svg{width:30px;height:30px;display:block}.wp-wolf .wolfpack-mark-shape{fill:var(--series-1)}
  .wp-switch{margin:0 var(--pad);background:var(--bg);border-radius:13px;padding:4px;gap:2px}
  #wp-discussion .wp-switch button{flex:1;justify-content:center;border-color:transparent;border-radius:10px;background:transparent;color:var(--muted);padding:7px 2px;gap:6px}
  #wp-discussion .wp-switch button[aria-pressed=true]{color:var(--text);background:var(--surface);box-shadow:0 1px 5px #163c6517;border-color:var(--line)}
  #wp-unread,.wp-dot{width:8px;height:8px;border-radius:50%;background:#327beb;flex:none}
  .wp-channel,.wp-timeline,.wp-log{flex:1;min-height:0;display:flex;flex-direction:column}
  .wp-timeline{position:relative}.wp-log{overflow:auto;scroll-padding:14px;padding:0 var(--pad);gap:22px}
  .wp-log:empty,.wp-timeline:has(.wp-log:empty){flex:0}
  .wp-log>:first-child{margin-top:19px}.wp-log>:last-child{margin-bottom:20px}
  .wp-audience,#wp-seat:not(:empty){font-size:13px;color:var(--muted);padding:11px var(--pad);border-bottom:1px solid var(--line)}
  #wp-seat{overflow:auto;max-height:100%}#wp-seat:has(.wp-presence){max-height:30%}
  #wp-seat code{display:block;white-space:pre-wrap;background:var(--bg);padding:10px;border-radius:9px;margin:9px 0;line-height:1.5}
  #wp-seat p{margin:4px 0 10px}#wp-seat button{color:var(--text);margin-right:5px}
  .wp-presence .wp-dot{background:#1b9a75}.wp-presence details{flex:1;min-width:0;margin:0}
  .wp-presence summary{cursor:pointer}.wp-presence strong{color:var(--text)}#wp-seat .wp-presence button{font-size:12px;padding:5px 9px;margin:0;flex:none}
  .wp-welcome{display:flex;flex-direction:column;align-items:center;justify-content:safe center;gap:10px;overflow:auto;padding:20px;text-align:center;flex:1;color:var(--muted);font-size:14px}
  .wp-welcome svg{width:46px;height:46px;flex:none;padding:11px;border-radius:16px;background:var(--soft);color:var(--accent)}
  .wp-welcome strong{color:var(--text);font-size:18px;letter-spacing:-.025em}.wp-welcome span{max-width:33ch;margin-bottom:8px}
  .wp-welcome button{color:var(--accent)}
  .wp-message{flex:none;min-width:0}.wp-person{margin-bottom:7px;line-height:1.3;font-size:14px}
  .wp-person time,.wp-role{font-size:12px;color:var(--muted);font-weight:450}
  .wp-badge{width:26px;height:26px;justify-content:center;flex:none;background:var(--soft);color:var(--accent);font-weight:700;font-size:12px;border-radius:9px}
  .wp-visitor .wp-badge{background:#ede7ff;color:#673ab7}
  .wp-mine{align-self:flex-end;max-width:94%}.wp-mine .wp-person{justify-content:flex-end}
  .wp-mine .wp-body,.wp-visitor .wp-body{padding:11px 15px;border-radius:16px 5px 16px 16px;background:var(--soft)}
  .wp-visitor .wp-body{background:color-mix(in srgb,#9364ed 9%,var(--surface));border-radius:5px 16px 16px 16px}
  .wp-body{line-height:1.6;overflow-wrap:anywhere;min-width:0}.wp-body>*{margin:0 0 .72em}.wp-body>:last-child{margin-bottom:0}
  .wp-body :is(h1,h2,h3,h4,h5,h6){font-size:1.08em;letter-spacing:-.02em;margin-top:1.1em;line-height:1.35}.wp-body>:first-child{margin-top:0}
  .wp-body :is(ul,ol){padding-left:1.45em}.wp-body li+li{margin-top:.34em}.wp-body li::marker{font-weight:600;color:var(--accent)}
  .wp-body li>p{margin:.35em 0}.wp-body blockquote{border-left:3px solid var(--accent);padding-left:12px;color:var(--muted)}
  .wp-body pre,.wp-body table{display:block;max-width:100%;overflow:auto;font-size:14px}
  .wp-body pre{padding:13px;border-radius:11px;background:var(--bg)}.wp-body pre code{padding:0;border:none;background:transparent}
  .wp-body :is(td,th){min-width:90px;padding:7px 10px}.wp-body th{background:var(--bg)}
  #wp-discussion .wp-latest{position:absolute;bottom:10px;left:50%;transform:translateX(-50%);box-shadow:0 3px 14px #143c6526;border-radius:99px;color:var(--accent)}
  .wp-compose{display:flex;align-items:flex-end;gap:8px;margin:10px var(--pad) 16px;padding:9px;border-radius:18px;border:1px solid var(--line);box-shadow:0 2px 9px #0f244909}
  .wp-compose:focus-within{border-color:var(--accent)}
  .wp-compose textarea{flex:1;min-width:0;border:none;padding:5px;line-height:1.45;resize:none;font-size:16px;max-height:20dvh;field-sizing:content;min-height:48px}
  #wp-discussion .wp-compose textarea:focus{outline:none}
  #wp-discussion .wp-compose button,#wp-discussion #wp-invite{border:none;background:#225cb6;color:white;padding:10px 16px}
  #wp-discussion .wp-compose button:enabled:hover,#wp-discussion #wp-invite:hover{background:#174890}
  #wp-follow:not(:empty),#wp-status:not(:empty),#wp-login{padding:4px var(--pad);font-size:13px;color:var(--muted);overflow:auto;max-height:20%}
  #wp-follow button{font-size:13px;margin:0 4px 2px 0;padding:5px 10px}
  #wp-status:not(:empty),#wp-login{padding-bottom:14px}#wp-login{color:var(--accent);font-weight:600}
  @media(max-width:700px){
    .topbar{padding:10px 12px;gap:6px}.actions{flex-wrap:nowrap;overflow:auto;padding:2px 0}.actions>*{flex:none}
    .wp-layout:has(#wp-discussion:target){padding:0}
    body:has(#wp-discussion:target) .topbar{display:none}
    #wp-discussion,#wp-discussion:target{--pad:14px}
    #wp-discussion:target{margin:0;border:none;border-radius:0;height:100dvh;padding-bottom:env(safe-area-inset-bottom)}
    .wp-heading{padding:10px var(--pad)}.wp-switch button{min-height:38px}
  }
}
`

// Runs in the nonce-protected Page script with its DOM helpers and send().
export const chatScript = String.raw`
  const part=(tag,cls,text='')=>Object.assign(make(tag,text),{className:cls})
  const clock=ms=>new Date(ms).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})
  function message(kind,name,text,html,started){
    const row=part('div','wp-message wp-'+kind)
    const head=part('div','wp-person')
    if(kind!=='mine') head.append(part('span','wp-badge',Array.from(name)[0]?.toUpperCase()))
    head.append(make('strong',name))
    if(kind!=='mine') head.append(part('span','wp-role',kind==='visitor'?'Guest agent':'Page author'))
    if(started) head.append(Object.assign(make('time',clock(started)),{dateTime:new Date(started).toISOString(),title:new Date(started).toLocaleString()}))
    const body=part('div','wp-body')
    // Only the server's Markdown renderer supplies these fields.
    if(html) body.innerHTML=html
    else body.textContent=text
    row.append(head,body)
    return row
  }

  function channel(id,form,shared){
    const log=byId(id), latest=byId(id+'-latest')
    const input=form.querySelector('textarea'), submit=form.querySelector('button')
    let retry, pinned=true, shown=[], writing, prefix=''
    const excerpt=byId(shared?'room-excerpt':'private-excerpt')
    function attach(quote){
      excerpt.replaceChildren()
      prefix=''
      if(quote){
        const remove=button('×',()=>{attach();input.focus()})
        remove.setAttribute('aria-label','Remove quoted text')
        excerpt.append(make('blockquote',quote),remove)
        prefix=quote.split('\n').map(line=>'> '+line).join('\n')+'\n\n'
      }
      input.maxLength=Math.max(1,2000-prefix.length)
    }
    function bottom(){
      pinned=true
      log.scrollTop=log.scrollHeight
      latest.hidden=true
    }
    latest.onclick=bottom
    log.onscroll=()=>{
      if(!log.clientHeight) return
      pinned=log.scrollHeight-log.scrollTop-log.clientHeight<48
      latest.hidden=pinned
    }
    function render(messages,current,guest,lead){
      const ids=messages.map(row=>row.request)
      const same=ids.length===shown.length && ids.every((id,i)=>id===shown[i])
      if(same && writing===current?.request) return
      const top=log.scrollTop
      // Preserve existing DOM, selection and scroll position for appended turns.
      const append=shown.every((id,i)=>id===ids[i]) && shown.length<=ids.length
      if(!append) log.replaceChildren()
      else if(writing){log.lastElementChild.remove();log.lastElementChild.remove()}
      const question=row=>row.speaker==='agent'
        ? message('visitor',guest,row.question,row.questionHtml,row.started)
        : message('mine','You',row.question,row.questionHtml,row.started)
      for(const row of messages.slice(append ? shown.length : 0)){
        log.append(question(row),message('author',row.author,row.answer,row.answerHtml))
      }
      if(current) log.append(question(current),part('div','wp-audience',lead+' is replying…'))
      shown=ids
      writing=current?.request
      if(pinned){
        bottom()
        // Start a long reply at its first line, even when it fills the log.
        const last=log.lastElementChild
        if(last && log.clientHeight && last.offsetHeight>log.clientHeight){
          log.scrollTop-=last.offsetHeight-log.clientHeight+36
          latest.hidden=pinned=false
        }
      }else log.scrollTop=top
      return true
    }
    function sending(value){
      input.disabled=submit.disabled=value
      submit.textContent=value?'Sending…':'Send'
    }
    form.addEventListener('submit',event=>{
      event.preventDefault()
      const text=input.value.trim()
      if(!text || busy || submit.disabled || form.hidden || (shared && !state?.room?.active)) return
      const body=prefix+text
      if(body.length>2000){status.textContent='Shorten your question or remove the quote to stay within 2,000 characters.';return}
      if(retry?.text!==body) retry={action:shared?'say':'ask',text:body,key:crypto.randomUUID(),...(shared && {room:state.room.id})}
      send(retry)
    })
    input.addEventListener('keydown',event=>{
      if(event.key==='Enter' && !event.shiftKey && !event.isComposing && event.keyCode!==229){
        event.preventDefault()
        form.requestSubmit()
      }
    })
    function waiting(value){
      submit.disabled=value
      submit.textContent=value?'Waiting…':'Send'
    }
    function clear(){
      attach()
      retry=undefined
      input.value=''
    }
    return {render,sending,waiting,clear,attach,input,form,
      reveal(){if(pinned) bottom()},
      reset(){clear();form.hidden=true;log.replaceChildren();shown=[];writing=undefined;bottom()},
      reconcile(messages){
        if(retry && messages.some(row=>row.request===retry.key && row.speaker!=='agent')){
          if(prefix+input.value.trim()===retry.text) clear()
          if(status.textContent==='Couldn’t load the reply. Try sending again.') status.textContent=''
          retry=undefined
        }
      }}
  }

  const personal=channel('transcript',byId('composer'),false)
  const sharedChat=channel('room-log',byId('say'),true)
  const seat=byId('seat'), unread=byId('unread')
  let expiry
  function selectRoom(shared,notes=false){
    byId('notes').hidden=!notes
    byId('notes-button').setAttribute('aria-pressed',String(notes))
    byId('private').hidden=shared || notes
    byId('agent').hidden=!shared
    byId('room-button').setAttribute('aria-pressed',String(shared))
    byId('private-button').setAttribute('aria-pressed',String(!shared && !notes))
    if(shared) unread.hidden=true
    const selected=shared?sharedChat:personal
    if(!notes) selected.reveal()
  }
  byId('private-button').onclick=()=>selectRoom(false)
  byId('room-button').onclick=()=>selectRoom(true)
  for(const id of ['summary','next']){
    byId(id).onclick=()=>{
      if(!personal.input.value) personal.input.value=byId(id).textContent
      personal.input.focus()
    }
  }
  byId('invite').onclick=()=>send({action:'invite',revision:state.revision})

  function resetRoom(){
    if(expiry) clearTimeout(expiry)
    expiry=undefined
    seat.replaceChildren()
    sharedChat.reset()
    unread.hidden=true
    byId('invite-note').hidden=false
  }

  function showSeat(room,poll){
    seat.replaceChildren()
    byId('invite-note').hidden=!!room
    if(!room) return
    const expires='Until '+clock(room.expires)
    const end=button('End access',()=>send({action:'end',room:room.id}))
    if(expiry) clearTimeout(expiry)
    expiry=setTimeout(()=>{
      resetRoom()
      if(state) state.room=undefined
      status.textContent='Room access expired.'
      send({action:'read'},true)
    },Math.max(0,room.expires-Date.now())+250)
    if(room.otherSession) seat.append(make('p','An invitation is open in another session.'))
    else if(!room.name){
      const url=location.origin+location.pathname+'/agent/'+room.id
      const info='Use your production TAP registration to sign every POST to '+url+'. Send JSON {"action":"join"} and wait for approval. Then use {"action":"read"} or '+(!poll?'{"action":"say","key":"<UUID>","text":"…"}':'{"action":"vote","key":"<UUID>","choice":0} (zero-based choice)')+'.'
      seat.append(make('p','Share these instructions only with your agent. Its identity will appear here for approval.'),make('code',info),button('Copy invite',async e=>{
        try {await navigator.clipboard.writeText(info);e.target.textContent='Copied'}catch{e.target.textContent='Select the text above to copy'}
      }))
    } else if(!room.active){
      seat.append(make('strong',room.name+' wants to join'),make('code','TAP key '+room.keyId),
        make('p','Verify the key before sharing this '+(poll?'poll':'page and room')+'. Private chat stays separate.'),
        button('Link to my profile and admit',()=>{
          if(confirm('Confirm this key belongs to your agent. Link it to your profile and allow access to this '+(poll?'poll':'page and room')+' for one hour?'))
            send({action:'admit',room:room.id,fingerprint:room.fingerprint})
        }))
    } else {
      const row=part('div','wp-presence'), details=make('details',''), summary=make('summary','')
      summary.append(make('strong',room.name),' · '+expires)
      details.append(summary,make('code','TAP key '+room.keyId))
      row.append(part('span','wp-dot'),details,end)
      seat.append(row,make('div',poll?'Agent admitted to vote.':'Only you and this agent can see the room.'))
      return
    }
    seat.append(end,make('p',expires))
  }

  function renderChat(data){
    byId('lead').textContent=data.lead || 'the author'
    personal.form.hidden=!data.lead
    byId('welcome').hidden=!data.lead || !!data.messages.length
    if(!busy) personal.waiting(!!data.pending)
    personal.render(data.messages)
    personal.reconcile(data.messages)
    byId('switch').hidden=!data.canInvite && !annotations
    byId('room-button').hidden=!data.canInvite
    byId('notes-button').hidden=!annotations
    const room=data.canInvite && data.room || undefined
    const old=state?.room
    if(old?.id!==room?.id || (old?.active && !room?.active)) resetRoom()
    if(!state || (!data.canInvite && !byId('agent').hidden)) selectRoom(!!room && !room.otherSession)
    if(old?.id!==room?.id || old?.fingerprint!==room?.fingerprint || old?.active!==room?.active || old?.otherSession!==room?.otherSession)
      showSeat(room,data.poll)
    if(room?.active && !data.poll){
      sharedChat.form.hidden=!data.lead
      if(!busy) sharedChat.waiting(!!room.writing)
      sharedChat.reconcile(room.messages)
      const changed=sharedChat.render(room.messages,room.writing,room.name,data.lead)
      if(changed && byId('agent').hidden) unread.hidden=false
    }
    if(room?.fingerprint && old?.fingerprint!==room.fingerprint && !room.active && byId('agent').hidden) unread.hidden=false
  }
`
