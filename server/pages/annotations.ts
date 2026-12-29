// The static Page contains only these controls. The signed-in reader's notes
// arrive on the private interaction route after the document is rendered.
export const selectionTools = `<div id="wp-selection" role="group" aria-label="Selected text" hidden>
  <span id="wp-selection-limit" hidden>Choose up to 1,200 characters.</span>
  <div id="wp-selection-actions">
    <button id="wp-tag-text"><svg viewBox="0 0 24 24"><path d="M3 3h9l9 9-9 9-9-9z"/><circle cx="8" cy="8" r="1"/></svg>Tag</button>
    <button id="wp-comment-text"><svg viewBox="0 0 24 24"><path d="M4 3h16v14H9l-5 4zM8 8h8m-8 4h5"/></svg>Comment</button>
    <button id="wp-ask-text"><svg viewBox="0 0 24 24"><path d="M5 10h14v11H5zM8 10V7a4 4 0 018 0v3"/></svg>Ask privately</button>
    <button id="wp-room-text" hidden>Ask room</button>
  </div>
</div>`

export const notesPanel = `<div id="wp-notes" class="wp-channel" hidden>
  <div class="wp-audience">Only you can see your notes and tags.</div>
  <div class="wp-notebook">
    <form id="wp-note-editor" hidden>
      <strong id="wp-note-title"></strong>
      <blockquote id="wp-note-quote"></blockquote>
      <label>Tags <span>Separate with commas</span>
        <input id="wp-note-tags" maxlength="190" placeholder="Decision, Follow up…" autocomplete="off">
      </label>
      <div id="wp-note-suggestions" class="wp-pills"></div>
      <label>Comment
        <textarea id="wp-note-comment" maxlength="1800" rows="4" placeholder="What stands out to you?"></textarea>
      </label>
      <div class="wp-note-actions">
        <button id="wp-note-save">Save</button>
        <button type="button" id="wp-note-cancel">Cancel</button>
        <button type="button" id="wp-note-delete" hidden>Delete</button>
      </div>
      <div id="wp-note-error" role="alert"></div>
    </form>
    <div id="wp-note-index">
      <div id="wp-note-filters" class="wp-pills" aria-label="Filter by tag"></div>
      <div id="wp-note-list"></div>
    </div>
  </div>
</div>`

export const annotationStyles = `
@media screen {
  ::highlight(wp-notes){background:#ffdf7780;text-decoration:underline #cc8e20}
  ::highlight(wp-focus){background:#ffca42ad;text-decoration:underline #ba8105}
  @media(prefers-color-scheme:dark){
    ::highlight(wp-notes){background:#9e68006e;text-decoration:underline #e1aa40}
    ::highlight(wp-focus){background:#ad7000ac;text-decoration:underline #fcce74}
  }
  #wp-document{min-width:0}
  #wp-selection{position:fixed;z-index:8;width:max-content;max-width:calc(100vw - 16px);padding:4px;border-radius:13px;
    color:#fff;background:#17263d;box-shadow:0 6px 21px #101e3640,0 1px 3px #101e361c;user-select:none;-webkit-user-select:none}
  #wp-selection-actions:not([hidden]){display:flex;flex-wrap:wrap;justify-content:center;align-items:center}
  #wp-selection button:not([hidden]){display:flex;align-items:center;gap:6px;border:0;border-radius:9px;
    font:600 14px/1.35 "Instrument Sans",system-ui,sans-serif;background:none;color:inherit;padding:9px 11px;cursor:pointer}
  #wp-selection button:hover,#wp-selection button:focus-visible{background:#ffffff21}
  #wp-selection svg{stroke:currentColor;stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round;fill:none;width:16px;height:16px}
  #wp-tag-text svg{color:#ffdc79}#wp-ask-text svg{color:#9bcaff}
  #wp-selection-limit{padding:5px 10px;font-size:14px}
  #wp-notes-button svg{flex:none}#wp-note-count{font-size:12px;color:var(--accent)}
  .wp-notebook{min-height:0;overflow:auto;overscroll-behavior:contain;padding:16px var(--pad) 24px}
  .wp-notebook blockquote,.wp-excerpt blockquote{margin:0;border-left:3px solid #e5ab27;background:color-mix(in srgb,#ffcd54 14%,var(--surface));padding:10px 12px;border-radius:3px 11px 11px 3px;white-space:pre-wrap;overflow-wrap:anywhere;max-height:150px;overflow:auto;font-size:14px}
  .wp-notebook label{display:block;font-weight:600;font-size:14px}
  .wp-notebook label span{font-size:12px;color:var(--muted);font-weight:400;margin-left:4px}
  .wp-notebook input,.wp-notebook textarea{display:block;width:100%;margin-top:5px;border:1px solid var(--line);border-radius:11px;padding:10px 12px;background:var(--surface);color:inherit;font:inherit;font-size:16px;font-weight:400;resize:vertical}
  #wp-note-editor:not([hidden]){display:grid;grid-template-columns:minmax(0,1fr);gap:14px}
  #wp-note-title{font-size:18px;letter-spacing:-.02em}
  #wp-note-error{font-size:14px;color:light-dark(#a93429,#ffa794)}
  #wp-note-error:empty,.wp-pills:empty{display:none}
  .wp-pills,.wp-note-actions{display:flex;align-items:center;flex-wrap:wrap;gap:6px}
  #wp-discussion .wp-pills button{padding:4px 10px;font-size:13px;border-radius:99px;color:var(--accent);font-weight:550}
  #wp-discussion .wp-pills button[aria-pressed=true],#wp-discussion #wp-note-save{color:white;background:#225cb6;border-color:transparent}
  #wp-discussion #wp-note-save:hover{background:#174890}
  #wp-discussion #wp-note-delete{color:light-dark(#af3929,#ffac9f);margin-left:auto}
  #wp-note-list>div{display:grid;gap:10px;grid-template-columns:minmax(0,1fr);padding:16px 0;border-bottom:1px solid var(--line)}
  #wp-note-list p{white-space:pre-wrap;margin:0}
  #wp-discussion .wp-anchor{border:0;border-left:3px solid #e5ab27;background:color-mix(in srgb,#ffcd54 14%,var(--surface));border-radius:3px 11px 11px 3px;text-align:left;font-weight:500;overflow-wrap:anywhere}
  .wp-anchor span{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
  #wp-discussion .wp-anchor:hover{border-color:#ce920d}
  #wp-discussion #wp-note-list .wp-note-actions button{padding:5px 10px;font-size:13px}
  .wp-excerpt:not(:empty){display:flex;align-items:flex-start;gap:8px;margin:10px var(--pad) 0}
  .wp-excerpt blockquote{min-width:0;flex:1;max-height:min(100px,14dvh);font-size:14px}
  #wp-discussion .wp-excerpt button{font-size:18px;padding:2px 9px}
  @media(max-width:550px){
    #wp-discussion .wp-switch button{font-size:13px;gap:4px}
    #wp-selection button:not([hidden]){padding:10px 8px;font-size:13px}
    #wp-selection-actions:has(#wp-room-text:not([hidden])) svg{display:none}
    #wp-selection-actions:has(#wp-room-text:not([hidden])) button{padding:10px 6px}
    #wp-selection button{min-height:40px}
  }
  @media(max-width:410px){#wp-discussion .wp-switch button svg{display:none}}
}
@media print{#wp-selection{display:none}}
`

// Map the formatted document once. Offsets count UTF-16 units just like Range.
// Keep adjacent paragraphs distinct and ignore live controls and chart labels.
export const annotationScript = String.raw`
  function documentPassages(root){
    const nodes=[], walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT)
    let text='', block
    for(let node=walker.nextNode();node;node=walker.nextNode()){
      const el=node.parentElement
      if(!node.length || el.closest('figure,svg,button,input,textarea,#wp-poll,[hidden]')) continue
      const next=el.closest('p,li,h1,h2,h3,h4,h5,h6,pre,td,th,div')
      if(text && next!==block && !text.endsWith('\n')) text+='\n'
      block=next
      nodes.push({node,start:text.length,end:text.length+node.length})
      text+=node.data
    }
    function selected(range){
      // The text map contains only article nodes, so a drag ending in the
      // footer (or starting above the article) clips to the document.
      if(!root.contains(range.startContainer) && !root.contains(range.endContainer)) return
      const hits=nodes.filter(item=>range.intersectsNode(item.node))
      if(!hits.length) return
      const first=hits[0],last=hits.at(-1)
      const from=first.start+(range.startContainer===first.node?range.startOffset:0)
      const to=range.endContainer===last.node?last.start+range.endOffset:last.end
      const raw=text.slice(from,to), quote=raw.trim()
      if(quote) return {start:from+raw.indexOf(quote),quote}
    }
    function locate({start,quote}){
      // A template heading can move the text. Relocate a unique passage only.
      if(text.slice(start,start+quote.length)!==quote){
        const found=text.indexOf(quote)
        if(found<0 || text.lastIndexOf(quote)!==found) return
        start=found
      }
      const first=nodes.find(item=>item.start<=start && start<item.end)
      const end=start+quote.length
      const last=nodes.find(item=>item.start<end && end<=item.end)
      if(!first || !last) return
      const range=document.createRange()
      range.setStart(first.node,start-first.start)
      range.setEnd(last.node,end-last.start)
      return range
    }
    return {selected,locate}
  }

  function setupNotes(){
    const root=byId('document'), bar=byId('selection')
    if(!root || !document.createRange) return
    const editor=byId('note-editor'), index=byId('note-index'), list=byId('note-list')
    const tags=byId('note-tags'), comment=byId('note-comment'), error=byId('note-error')
    const filters=byId('note-filters'), suggestions=byId('note-suggestions')
    const notebook=editor.parentElement, passages=documentPassages(root)
    let scope,items=[],marked=[],picked,editing,filter='',saving=false
    const isNarrow=()=>matchMedia('(max-width:1099px)').matches
    const allTags=()=>[...new Set(items.flatMap(item=>item.tags))].sort()
    const hasRoom=()=>state?.room?.active && !state.poll && !!state.lead
    function paint(key,ranges){
      if(!window.CSS?.highlights || !window.Highlight) return
      if(ranges.length) CSS.highlights.set(key,new Highlight(...ranges))
      else CSS.highlights.delete(key)
    }
    function focusPassage(item){
      const range=item && passages.locate(item)
      paint('wp-focus',range?[range]:[])
    }
    function place(){
      if(!picked || bar.hidden) return
      const range=passages.locate(picked)
      if(!range){bar.hidden=true;return}
      const rect=range.getBoundingClientRect()
      const top=document.querySelector('.topbar').getBoundingClientRect().bottom
      if(rect.bottom<top || rect.top>innerHeight || !rect.width){bar.hidden=true;return}
      const left=Math.max(8,Math.min(innerWidth-bar.offsetWidth-8,rect.left+(rect.width-bar.offsetWidth)/2))
      const above=rect.top-bar.offsetHeight-9
      const below=rect.bottom+9
      const fitsBelow=below+bar.offsetHeight+8<=innerHeight
      bar.style.left=left+'px'
      const preferTop=above>=top+4 && (!fitsBelow || !matchMedia('(pointer:coarse)').matches)
      bar.style.top=Math.max(top+4,preferTop?above:Math.min(below,innerHeight-bar.offsetHeight-8))+'px'
    }
    function selection(){
      const sel=document.getSelection()
      picked=scope && sel?.rangeCount===1 && !sel.isCollapsed ? passages.selected(sel.getRangeAt(0)) : undefined
      bar.hidden=!picked
      if(!picked) return
      byId('selection-limit').hidden=picked.quote.length<=1200
      byId('selection-actions').hidden=picked.quote.length>1200
      byId('room-text').hidden=!hasRoom() || byId('agent').hidden
      byId('ask-text').hidden=!state?.lead
      place()
    }
    document.addEventListener('selectionchange',selection)
    window.addEventListener('scroll',place,{passive:true})
    window.addEventListener('resize',place)
    bar.addEventListener('mousedown',e=>e.preventDefault())
    document.addEventListener('keydown',e=>{
      if(e.key==='Escape') bar.hidden=true
      if(e.key==='Tab' && !bar.hidden && !byId('selection-actions').hidden && !bar.contains(document.activeElement)){
        e.preventDefault()
        byId('tag-text').focus()
      }
    })
    function showPanel(){
      bar.hidden=true
      document.getSelection()?.removeAllRanges()
      if(isNarrow()) location.hash='wp-discussion'
    }
    function openNotes(){
      selectRoom(false,true)
      showPanel()
    }
    function jump(item){
      if(location.hash==='#wp-discussion') location.hash='wp-page'
      requestAnimationFrame(()=>{
        const range=passages.locate(item)
        if(!range) return
        focusPassage(item)
        range.startContainer.parentElement.scrollIntoView({block:'center',inline:'nearest'})
        const bounds=range.getBoundingClientRect()
        window.scrollBy(0,bounds.top-innerHeight*.35)
      })
    }
    function ask(item,shared){
      if(!item || !state?.lead || (shared && !hasRoom())) return
      selectRoom(shared)
      showPanel()
      const chat=shared?sharedChat:personal
      if(chat.input.disabled) return
      chat.attach(item.quote)
      chat.input.focus({preventScroll:!isNarrow()})
      focusPassage(item)
    }
    function tagButton(label,action,active){
      const pill=button(label,action)
      pill.type='button'
      if(active!==undefined) pill.setAttribute('aria-pressed',String(active))
      return pill
    }
    function renderList(){
      const available=allTags()
      if(!available.includes(filter)) filter=''
      filters.replaceChildren()
      if(available.length) for(const tag of ['',...available]){
        filters.append(tagButton(tag||'All',()=>{filter=tag;renderList()},filter===tag))
      }
      list.replaceChildren()
      byId('note-count').textContent=items.length?String(items.length):''
      if(!items.length){
        list.append(make('strong','Select text on the page'),make('p','Add a tag or comment to save a passage here. You can also ask about it in chat.'))
      }
      for(const item of items){
        if(filter && !item.tags.includes(filter)) continue
        const card=make('div','')
        const quote=button('',()=>jump(item))
        quote.className='wp-anchor'
        quote.title='Go to passage'
        quote.append(make('span',item.quote))
        card.append(quote)
        if(!passages.locate(item)){
          quote.disabled=true
          card.append(make('small','This passage could not be located.'))
        }
        if(item.tags.length){
          const pills=part('div','wp-pills')
          for(const tag of item.tags) pills.append(tagButton(tag,()=>{filter=tag;renderList()}))
          card.append(pills)
        }
        if(item.comment) card.append(make('p',item.comment))
        const actions=part('div','wp-note-actions')
        actions.append(button('Edit',()=>edit(item,'comment')))
        if(state?.lead) actions.append(button('Ask privately',()=>ask(item,false)))
        if(hasRoom()) actions.append(button('Ask room',()=>ask(item,true)))
        card.append(actions)
        list.append(card)
      }
    }
    function readTags(){
      return [...new Set(tags.value.split(',').map(t=>t.trim().replace(/^#/,'').trim()).filter(Boolean))]
    }
    function finish(){
      editing=undefined
      editor.hidden=true
      index.hidden=false
      comment.value=tags.value=error.textContent=byId('note-quote').textContent=''
      suggestions.replaceChildren()
      focusPassage()
    }
    function edit(item,field){
      if(!item || saving) return
      if(editing && (comment.value!==editing.comment || tags.value!==editing.tags.join(', ')) &&
        !confirm('Discard the changes to your current note?')) return
      editing=item.id?item:{...item,id:crypto.randomUUID(),tags:[],comment:'',version:0}
      openNotes()
      focusPassage(item)
      index.hidden=true
      editor.hidden=false
      byId('note-title').textContent=item.id?'Edit note':'New note'
      byId('note-delete').hidden=!item.id
      byId('note-quote').textContent=item.quote
      error.textContent=''
      tags.value=editing.tags.join(', ')
      comment.value=editing.comment
      suggestions.replaceChildren(...allTags().slice(0,8).map(tag=>tagButton('+ '+tag,()=>{
        tags.value=[...new Set([...readTags(),tag])].join(', ')
        tags.focus()
      })))
      notebook.scrollTop=0
      const target=field==='tags'?tags:comment
      target.focus({preventScroll:!isNarrow()})
    }
    byId('notes-button').onclick=()=>{openNotes();renderList()}
    byId('tag-text').onclick=()=>edit(picked,'tags')
    byId('comment-text').onclick=()=>edit(picked,'comment')
    byId('ask-text').onclick=()=>ask(picked,false)
    byId('room-text').onclick=()=>ask(picked,true)
    byId('note-cancel').onclick=finish
    root.addEventListener('click',e=>{
      if(e.target.closest('a,button,input,summary') || !document.getSelection().isCollapsed) return
      const match=marked.find(({range})=>Array.from(range.getClientRects()).some(r=>
        e.clientX>=r.left && e.clientX<=r.right && e.clientY>=r.top && e.clientY<=r.bottom))
      if(match) edit(match.item,'comment')
    })
    async function change(remove){
      if(!editing || saving) return
      if(busy){error.textContent='Wait for the current request to finish, then try again.';return}
      const labels=readTags()
      if(!remove && (labels.length>6 || labels.some(t=>t.length>30))){
        error.textContent='Use up to six tags, with 30 characters per tag.'
        return
      }
      if(remove && !confirm('Delete this note and its highlight?')) return
      const {id,version,quote,start}=editing
      const operation=remove?{action:'deleteNote',id,scope,version}:
        {action:'saveNote',id,scope,version,quote,start,tags:labels,comment:comment.value.trim()}
      saving=true
      error.textContent=''
      const controls=Array.from(editor.elements)
      controls.forEach(control=>control.disabled=true)
      let ok=await send(operation)
      if(!ok && editing && await send({action:'read'})){
        // A confirmed read of this exact revision can settle a lost save.
        const row=items.find(item=>item.id===id)
        ok=remove?!row:row?.version===version+1 && row.start===start && row.quote===quote &&
          row.comment===operation.comment && JSON.stringify(row.tags)===JSON.stringify(operation.tags)
      }
      controls.forEach(control=>control.disabled=false)
      saving=false
      if(!editing) return
      if(!ok){
        error.textContent='Couldn’t save this change. Your draft is here. If the note changed elsewhere, reopen it before editing again.'
        return
      }
      filter=''
      finish()
      renderList()
      const card=Array.from(list.children)[items.findIndex(row=>row.id===id)]
      if(card) card.scrollIntoView({block:'nearest'})
      else notebook.scrollTop=0
    }
    editor.onsubmit=e=>{e.preventDefault();change(false)}
    byId('note-delete').onclick=()=>change(true)
    function reset(){
      const draft=!!editing && (saving || comment.value!==editing.comment || tags.value!==editing.tags.join(', '))
      finish()
      picked=scope=undefined
      items=[]
      marked=[]
      filter=''
      bar.hidden=true
      list.replaceChildren()
      filters.replaceChildren()
      byId('note-count').textContent=''
      paint('wp-notes',[])
      return draft
    }
    function update(data){
      if(!data.notes) return
      if(scope!==data.notes.scope){
        reset()
        scope=data.notes.scope
      }else if(JSON.stringify(items)===JSON.stringify(data.notes.items)) return
      items=data.notes.items
      marked=items.map(item=>({item,range:passages.locate(item)})).filter(item=>item.range)
      paint('wp-notes',marked.map(entry=>entry.range))
      renderList()
    }
    return {update,reset}
  }
  const annotations=setupNotes()
`
