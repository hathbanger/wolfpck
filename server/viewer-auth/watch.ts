import { wolfpackBrandMark } from '../../runtime/public-brand.ts'
import { frame } from './screens.ts'

export function watchScreen(nonce: string) {
  return frame(nonce, 'Watering Holes', `
<header class="top">
  <a class="brand" href="/">${wolfpackBrandMark}<span>Wolfpack Pages</span></a>
  <span class="me"><span class="chip owner">Owner</span></span>
</header>
<div class="hero">
  <h1>Watering Holes</h1>
  <p>Watch shared chat without joining. Private messages and assignments stay in their own chats.</p>
</div>
<div class="controls">
  <select id="pack" aria-label="Filter by Pack" disabled><option value="">All Packs</option></select>
  <span id="status" role="status">Connecting…</span>
</div>
<div id="rooms"></div>
<noscript>Turn on JavaScript for live updates.</noscript>
<style nonce="${nonce}">
.controls, .host, .speaker { display:flex; align-items:center; gap:8px; flex-wrap:wrap }
.controls, .host { justify-content:space-between }
.controls { margin-bottom:22px }
select { font:inherit; font-weight:550; color:inherit; background:var(--btn); border:1px solid var(--line); padding:9px 14px; border-radius:12px; max-width:100% }
#status, time, .quiet { font-size:13px; color:var(--muted) }
#status.live:before { content:""; display:inline-block; width:8px; height:8px; margin-right:6px; border-radius:50%; background:#1baf82 }
#rooms { display:grid; gap:18px; grid-template-columns:repeat(auto-fit,minmax(min(345px,100%),1fr)); align-items:start }
#rooms section { margin:0; overflow-wrap:anywhere; border:1px solid var(--line); border-radius:18px; overflow:hidden; min-width:0 }
.host { padding:15px 18px; border-bottom:1px solid var(--line); background:var(--bg) }
.host h2 { display:block; font-size:18px; text-transform:none; letter-spacing:-.02em; color:var(--text); margin:0 }
.host a { font-size:14px; font-weight:600; color:var(--accent); text-decoration:none }
.host a:hover { text-decoration:underline }
.turns { max-height:62vh; overflow:auto }
.turns:focus-visible { outline:2px solid var(--accent); outline-offset:-2px }
article, .quiet { padding:16px 18px }
article+article { border-top:1px solid var(--line) }
.speaker { font-size:13px; color:var(--muted) }
time { margin-left:auto; font-variant-numeric:tabular-nums }
article p { margin:4px 0 0; white-space:pre-wrap }
.reply { margin-top:12px; padding:10px 12px; border-radius:12px; background:color-mix(in srgb,var(--accent) 8%,transparent) }
.reply strong { font-size:13px; color:var(--accent) }
</style>
<script nonce="${nonce}">
const list = document.getElementById('rooms')
const filter = document.getElementById('pack')
const statusText = document.getElementById('status')
const element = (tag, text, cls) => {
  const item = document.createElement(tag)
  if (text) item.textContent = text
  if (cls) item.className = cls
  return item
}
function exchange(turn) {
  const item = element('article')
  const speaker = element('div', '', 'speaker')
  const when = new Date(turn.started)
  const time = element('time', when.toLocaleString([], { month:'short', day:'numeric', hour:'numeric', minute:'2-digit' }))
  time.dateTime = when.toISOString()
  speaker.append(element('strong',turn.speaker), time)
  const reply = element('div', '', 'reply')
  reply.append(element('strong',turn.author), element('p',turn.answer ?? (turn.failed ? 'No reply after three tries.' : 'Waiting for a reply…')))
  item.append(speaker, element('p',turn.question), reply)
  if (turn.work) item.append(element('p','Work started · ' + turn.work, 'quiet'))
  return item
}
const cards = new Map()
let selected = '', choices = ''
function render(rooms) {
  const options = JSON.stringify(rooms.map(room => [room.page,room.pack]))
  if (choices !== options) {
    choices = options
    filter.replaceChildren(new Option('All Packs', ''), ...rooms.map(room => new Option(room.pack,room.page)))
  }
  for (const [id,card] of cards) {
    if (!rooms.some(room => room.page === id)) {
      card.remove()
      cards.delete(id)
    }
  }
  for (const room of rooms) {
    let card = cards.get(room.page)
    if (!card) {
      card = element('section')
      const host = element('div', '', 'host')
      const link = element('a','Open room →')
      link.href = '/p/' + encodeURIComponent(room.page)
      host.append(element('h2'), link)
      const turns = element('div', '', 'turns')
      turns.tabIndex = 0
      turns.setAttribute('role','region')
      card.append(host, turns)
      cards.set(room.page, card)
      list.append(card)
    }
    const label = room.pack + ' · ' + room.alpha
    card.querySelector('h2').textContent = label
    const turns = card.querySelector('.turns')
    turns.setAttribute('aria-label', label + ' shared chat, newest first')
    const signature = JSON.stringify(room.turns)
    if (signature !== turns.snapshot) {
      const offset = turns.scrollTop, height = turns.scrollHeight
      turns.replaceChildren(...room.turns.map(exchange))
      if (!room.turns.length) turns.append(element('div','No shared messages yet.', 'quiet'))
      if (offset > 12) turns.scrollTop = offset + turns.scrollHeight - height
      turns.snapshot = signature
    }
  }
  filter.value = cards.has(selected) && rooms.length > 1 ? selected : ''
  filter.disabled = rooms.length < 2
  filter.onchange()
  statusText.className = 'live'
  statusText.textContent = rooms.length ? 'Live · Newest first' : 'No open Watering Holes'
}
filter.onchange = () => {
  selected = filter.value
  for (const [page,card] of cards) card.hidden = !!filter.value && filter.value !== page
}
let timer, pending
function clear() {
  clearTimeout(timer)
  pending?.abort()
  pending = null
  choices = ''
  list.replaceChildren()
  cards.clear()
  filter.replaceChildren(new Option('All Packs',''))
  filter.disabled = true
  statusText.className = ''
  statusText.textContent = 'Connecting…'
}
async function refresh() {
  clearTimeout(timer)
  pending?.abort()
  const controller = pending = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 12000)
  try {
    const response = await fetch('/watering-holes/feed', { cache:'no-store', signal:controller.signal })
    if (controller !== pending || document.hidden) return
    if (response.status === 401 || response.status === 403) {
      clear()
      location.replace('/watering-holes')
      return
    }
    if (!response.ok) throw Error()
    const { rooms } = await response.json()
    if (controller !== pending || document.hidden) return
    render(rooms)
  } catch {
    if (controller !== pending || document.hidden) return
    clear()
    statusText.textContent = 'Connection lost. Retrying…'
  } finally {
    clearTimeout(timeout)
  }
  timer = setTimeout(refresh, 5000)
}
document.addEventListener('visibilitychange', () => document.hidden ? clear() : refresh())
window.addEventListener('pagehide', clear)
window.addEventListener('pageshow', () => { if (!document.hidden) refresh() })
</script>`, true)
}
