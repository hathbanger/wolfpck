import type { Page } from '../../runtime/pages.ts'
import { wolfpackBrandMark } from '../../runtime/public-brand.ts'
import { escapeHtml as esc } from '../share-metadata.ts'
import { wateringHelpers, wateringPalette, wateringScene } from '../watering-look.ts'

const style = `
${wateringPalette}
*{box-sizing:border-box;min-width:0}[hidden]{display:none!important}
html,body{height:100%;margin:0}
body{display:grid;grid-template:minmax(0,1fr)/minmax(0,1fr);height:100dvh;background:var(--ground);color:var(--ink);font:16px/1.55 "Instrument Sans",ui-sans-serif,system-ui,sans-serif;-webkit-font-smoothing:antialiased;overflow:hidden}
h1,h2,h3,p{margin:0;text-wrap:pretty}a{color:var(--link)}
button,.button{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:40px;padding:0 15px;border-radius:999px;border:1px solid var(--rule);background:transparent;color:inherit;font:inherit;font-size:15px;font-weight:600;text-decoration:none;cursor:pointer;transition:background .18s,transform .18s cubic-bezier(.2,.8,.2,1)}
button:hover:enabled,.button:hover{background:color-mix(in srgb,var(--teal) 12%,transparent)}button:active{transform:scale(.97)}button:disabled{opacity:.5;cursor:default}
:focus-visible{outline:3px solid var(--coral);outline-offset:2px}
.send,.send:hover:enabled{background:var(--coral);border-color:transparent;color:var(--coral-ink)}.send:hover:enabled{background:var(--coral-hover)}
textarea,input{font:inherit;color:inherit;background:var(--ground);border:1px solid var(--rule);border-radius:12px;padding:10px 12px;width:100%}
.bar{position:fixed;z-index:6;top:max(10px,env(safe-area-inset-top,0px));left:max(10px,env(safe-area-inset-left,0px));display:flex;align-items:center;gap:8px}
#toggle{position:relative;width:44px;height:44px;padding:0;background:color-mix(in srgb,var(--ground) 72%,transparent);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px)}
#toggle svg{width:26px;height:26px;transition:opacity .2s,transform .35s cubic-bezier(.16,1,.3,1)}#toggle .wolfpack-mark-shape{fill:currentColor}
#toggle:before{content:"×";position:absolute;font-size:28px;font-weight:400;line-height:1;opacity:0;transform:rotate(-90deg);transition:opacity .2s,transform .35s cubic-bezier(.16,1,.3,1)}
.show-rail #toggle svg{opacity:0;transform:rotate(90deg) scale(.6)}.show-rail #toggle:before{opacity:1;transform:none}
#toggle[data-waiting]:not([data-waiting=""]):after{content:"";position:absolute;top:1px;right:1px;width:10px;height:10px;border-radius:50%;background:var(--coral)}
#live,body:has(#composer[data-mode=private]) .bar:after,body:has(#composer[data-mode=code]) .bar:after{padding:4px 12px;border-radius:999px;background:var(--tile);border:1px solid var(--rule);font-size:13px;font-weight:600}
body:has(#composer[data-mode=private]) .bar:after{content:"Only you"}body:has(#composer[data-mode=code]) .bar:after{content:"Code"}
#live:not(.off){position:absolute;width:1px;height:1px;padding:0;border:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.head{position:relative;isolation:isolate;overflow:hidden;margin:0 -22px;padding:84px 22px 18px;color:var(--hero-ink)}.head:before{content:"";position:absolute;inset:0;z-index:-1;background:var(--sky-a)}
.scene{position:absolute;right:-20px;top:-20px;width:494px;height:192px;z-index:-1;-webkit-mask:linear-gradient(90deg,transparent,#000 60%);mask:linear-gradient(90deg,transparent,#000 60%)}
.head h1{font-size:30px;line-height:1.05;letter-spacing:-.04em}.head p{font-size:15px;margin-top:6px}
#talk{position:relative;display:grid;grid-template-rows:minmax(0,1fr) auto;min-height:0}#talk:before{content:"";position:absolute;z-index:1;inset:0 8px auto 0;height:calc(env(safe-area-inset-top,0px) + 66px);background:linear-gradient(var(--ground) 30%,transparent);pointer-events:none}
.lanes{display:flex;flex-direction:column;gap:2px;margin:14px -8px 0}
.lanes button{justify-content:flex-start;min-height:48px;border-color:transparent;font-size:18px}.lanes [aria-selected=true],.lanes [aria-selected=true]:hover:enabled{background:var(--ink);color:var(--ground)}
.back{display:flex;align-items:center;min-height:44px;margin:2px 0 18px;padding-bottom:12px;border-bottom:1px solid var(--rule);font-weight:600;color:var(--quiet);text-decoration:none}
.lane{overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:var(--rule) transparent;padding:calc(env(safe-area-inset-top,0px) + 68px) clamp(16px,4vw,48px) 24px}
.lane>div{max-width:780px;margin-inline:auto}
.day,.fresh-line{display:flex;align-items:center;gap:14px;margin:26px 0 18px;font-size:14px;font-weight:600;color:var(--quiet)}
.day:before,.day:after,.fresh-line:after{content:"";flex:1;height:1px;background:var(--rule)}
.fresh-line{color:var(--link)}.fresh-line:after{background:var(--coral);height:2px}
.exchange{margin-bottom:34px;overflow-wrap:anywhere}
.message{display:grid;grid-template-columns:38px minmax(0,1fr);gap:0 13px}
.message+.message{margin-top:14px}
.face{display:grid;place-items:center;width:38px;height:38px;border-radius:50%;font-weight:700;font-size:15px;background:var(--sand);color:var(--sand-ink)}
.face.person{background:var(--coral);color:var(--coral-ink)}.face.alpha{background:var(--teal);color:var(--teal-ink)}
.face svg{width:25px;height:25px}.face .wolfpack-mark-shape{fill:currentColor}
.name{display:flex;flex-wrap:wrap;align-items:baseline;gap:0 9px;font-size:14px;color:var(--quiet)}.name strong{font-size:16px;color:var(--ink)}
.reply .body{margin-top:3px}
.prose>*{margin:0}.prose>*+*{margin-top:10px}.prose ul,.prose ol{padding-left:22px}.prose li+li{margin-top:4px}
.prose pre{overflow-x:auto;padding:12px;border-radius:10px;background:var(--ground);font-size:14px}.prose code{font:.9em ui-monospace,SFMono-Regular,monospace;overflow-wrap:anywhere}.prose table{display:block;overflow-x:auto;border-collapse:collapse}.prose :is(th,td){padding:6px 10px;border-bottom:1px solid var(--rule);text-align:left}
.prose :is(h1,h2,h3){font-size:17px;line-height:1.35}.prose blockquote{margin-left:0;padding-left:14px;border-left:2px solid var(--rule);color:var(--quiet)}
.plain{white-space:pre-wrap}
.long:not(.open){max-height:320px;overflow:hidden;-webkit-mask:linear-gradient(#000 75%,transparent);mask:linear-gradient(#000 75%,transparent)}
.waiting{display:flex;align-items:center;gap:13px;color:var(--quiet)}.waiting [data-since]{white-space:nowrap}
.pond{position:relative;flex:none;width:26px;height:26px}.pond i{position:absolute;inset:0;border-radius:50%;border:2px solid var(--link);animation:pond 2.4s cubic-bezier(.16,1,.3,1) infinite}.pond i+i{animation-delay:.8s}.pond i+i+i{animation-delay:1.6s}
.writing .last:after{content:"";display:inline-block;width:9px;height:9px;margin-left:5px;border-radius:50% 50% 50% 0;transform:rotate(135deg);background:var(--coral);animation:breathe 1.2s ease-in-out infinite}
.wet{opacity:.72}.wet.b{opacity:.46}.wet.c{opacity:.22}
.tools{display:flex;flex-wrap:wrap;gap:4px;margin:5px 0 0 45px}
.tools button{min-height:36px;padding:0 11px;border-color:transparent;font-size:14px;color:var(--quiet)}.tools button:hover:enabled{color:var(--ink)}
.tools button:not([aria-expanded]){max-height:0;min-height:0;overflow:hidden;opacity:0;transform:translateY(-6px);transition:max-height .28s cubic-bezier(.16,1,.3,1),opacity .2s,transform .28s cubic-bezier(.16,1,.3,1)}
.exchange:is(.lit,:focus-within) .tools button{max-height:44px;min-height:44px;opacity:1;transform:none}
@media (hover:hover){.exchange:hover .tools button{max-height:44px;min-height:44px;opacity:1;transform:none}}
.work{margin:14px 0 0 51px;padding:18px;border-radius:20px;background:var(--teal);color:var(--teal-ink)}
.work .state{display:flex;flex-wrap:wrap;justify-content:space-between;gap:4px 12px;font-size:14px}.work h3{font-size:19px;line-height:1.3;letter-spacing:-.015em;margin-top:9px}
.track{display:grid;grid-template-columns:repeat(3,1fr);gap:5px;margin-top:13px}.track i{height:6px;border-radius:6px;background:color-mix(in srgb,var(--teal-ink) 24%,transparent)}.track .on{background:var(--sand)}.track .now{animation:breathe 1.8s ease-in-out infinite}
.work .result{margin-top:14px;padding:14px 16px;border-radius:14px;background:var(--tile);color:var(--ink)}.work button{border-color:color-mix(in srgb,var(--teal-ink) 45%,transparent);margin:12px 8px 0 0}
.work .result+button,.work>button{color:inherit}
details{margin-top:12px}summary{cursor:pointer;font-weight:600;font-size:15px;min-height:32px}
details form{display:grid;gap:12px;margin-top:10px}label{display:grid;gap:5px;font-size:15px}
.arrive{animation:arrive .5s cubic-bezier(.16,1,.3,1)}.arrive .reply .prose>*{animation:arrive .6s cubic-bezier(.16,1,.3,1) both}.arrive .prose>:nth-child(2){animation-delay:.12s}.arrive .prose>:nth-child(3){animation-delay:.24s}.arrive .prose>:nth-child(n+4){animation-delay:.36s}
.blank{padding:7vh 0;max-width:540px}.blank h2{font-size:34px;line-height:1.05;letter-spacing:-.035em}.blank p{margin-top:12px;color:var(--quiet)}
#code>div{max-width:1080px}
.changes{list-style:none;margin:0;padding:0}.changes li{border-bottom:1px solid var(--rule)}
.changes button{display:grid;grid-template-columns:72px minmax(0,1fr) auto;gap:4px 16px;width:100%;padding:17px 8px;border:0;border-radius:0;text-align:left;justify-content:stretch;font-size:17px;line-height:1.35}
.changes .num{color:var(--link);font-weight:700}.changes .when,.counts{font-size:14px;font-weight:500;color:var(--quiet)}
.change h2{font-size:clamp(24px,3vw,34px);line-height:1.1;letter-spacing:-.035em;margin:16px 0 8px;overflow-wrap:anywhere}
.change .note{margin-bottom:16px}.file{margin:0;border-top:1px solid var(--rule)}.file>summary{display:flex;align-items:center;gap:12px;padding:12px 4px;font-size:15px;overflow-wrap:anywhere}.file>summary span:first-child{flex:1}
.plus{color:var(--link);font-weight:700}.minus{color:var(--ink);font-weight:700}
.patch{margin:0 0 16px;border-radius:14px;background:var(--tile);overflow-x:auto;font:13px/1.65 ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:normal;padding:8px 0}
.patch>div{display:grid;grid-template-columns:58px 20px max-content;min-width:max-content;white-space:pre;tab-size:2}
.patch button{min-height:0;padding:0 10px 0 0;border:0;border-radius:0;font:inherit;justify-content:end;color:var(--quiet)}.patch button:hover:enabled{background:var(--coral);color:var(--coral-ink)}
.patch .add{background:color-mix(in srgb,var(--teal) 17%,transparent)}.patch .del{background:color-mix(in srgb,var(--coral) 19%,transparent)}.patch .hunk{color:var(--quiet);padding:9px 14px 3px;display:block}
@media (max-width:640px){.changes button{grid-template-columns:58px minmax(0,1fr)}.changes .when{grid-column:2}.patch>div{grid-template-columns:46px 16px max-content}}
#jump{position:absolute;left:50%;bottom:calc(100% + 12px);transform:translateX(-50%);background:var(--ink);color:var(--ground);border:0;box-shadow:0 8px 24px rgb(5 35 42/.3);white-space:nowrap}
.dock{position:relative;padding:6px 10px max(10px,env(safe-area-inset-bottom,0px))}
#composer{display:flex;flex-wrap:wrap;align-items:flex-end;column-gap:8px;max-width:780px;margin:auto;padding:5px 5px 5px 18px;border-radius:26px;background:var(--tile);border:1px solid var(--rule);transition:border-color .18s,background .18s}
#composer:focus-within{border-color:var(--teal)}#composer[data-mode=private]{border-style:dashed;border-color:var(--link)}#composer[data-mode=work]{border-color:var(--sand-edge)}
#context{flex-basis:100%;font-size:14px;color:var(--quiet);padding:6px 0;display:flex;gap:10px;align-items:start;justify-content:space-between}#context button{min-height:32px;padding:0 10px;font-size:14px}
#text{display:block;flex:1;width:0;border:0;background:transparent;padding:9px 0;resize:none;max-height:34vh;min-height:44px;outline:0;font-size:17px;line-height:1.45}
#go{min-width:44px;min-height:44px}#composer:not([data-mode=work]) #go{width:44px;padding:0;font-size:0}#composer:not([data-mode=work]) #go:after{content:"↑";content:"↑" / "";font-size:22px;line-height:1}
.under{flex-basis:100%;display:flex;align-items:center;gap:12px;justify-content:space-between;font-size:13px;color:var(--quiet);max-height:0;opacity:0;overflow:hidden;transition:max-height .3s cubic-bezier(.16,1,.3,1),opacity .2s}#composer:focus-within .under,#composer[data-mode=private] .under,.under:has(#count:not(:empty)){max-height:48px;opacity:1;padding-bottom:4px}
#starters{display:flex;gap:8px;max-width:780px;margin:0 auto;overflow-x:auto;scrollbar-width:none;max-height:0;opacity:0;transform:translateY(10px);transition:max-height .3s cubic-bezier(.16,1,.3,1),opacity .2s,transform .3s cubic-bezier(.16,1,.3,1),margin .3s}#starters button{flex:none;background:var(--ground);font-size:14px}.dock:focus-within #starters{max-height:52px;opacity:1;transform:none;margin-bottom:8px}
#notice{max-width:780px;margin:0 auto;padding:6px 18px 0;font-size:14px}#notice:empty{display:none}
#rail{position:fixed;z-index:4;inset:0 auto 0 0;width:min(400px,100%);overflow-y:auto;overscroll-behavior:contain;background:var(--tile);padding:0 22px max(32px,env(safe-area-inset-bottom,0px));scrollbar-width:thin;overflow-wrap:anywhere;visibility:hidden;clip-path:circle(0 at 32px 32px);transition:clip-path .45s cubic-bezier(.4,0,.2,1),visibility 0s .45s}
.show-rail #rail{visibility:visible;clip-path:circle(160% at 32px 32px);transition-delay:0s}
.show-rail #rail>*{animation:arrive .45s cubic-bezier(.16,1,.3,1) both}.show-rail #rail>:nth-child(2){animation-delay:.07s}.show-rail #rail>:nth-child(3){animation-delay:.11s}.show-rail #rail>:nth-child(n+4){animation-delay:.15s}
#rail section{padding-bottom:26px;margin-bottom:24px;border-bottom:1px solid var(--rule)}#rail section:last-child{border:0}
#rail h2{font-size:22px;line-height:1.15;letter-spacing:-.03em;margin-bottom:12px}#rail h3{font-size:16px}
#rail p+p{margin-top:8px}.note{font-size:14px;color:var(--quiet)}
#wp-watering-decisions p{padding:14px 16px;border-radius:16px;margin-bottom:12px;background:var(--coral);color:var(--coral-ink);font-weight:600}
#wp-watering-activity{max-height:230px;overflow-y:auto;font-size:14px}#wp-watering-activity p{padding:8px 0;margin:0;border-top:1px solid var(--rule)}
#assignment dl{display:grid;grid-template-columns:92px minmax(0,1fr);gap:9px 14px;margin:0;font-size:15px;line-height:1.4}#assignment dt{font-size:14px;color:var(--quiet)}#assignment dd{margin:0;font-weight:600}
#people{display:grid;gap:11px;list-style:none;margin:0;padding:0}#people li{display:grid;grid-template-columns:38px 1fr;gap:12px;align-items:center;line-height:1.3}#people small{display:block;font-size:14px;color:var(--quiet)}
#seat pre{white-space:pre-wrap;max-height:180px;overflow:auto;font:13px/1.5 ui-monospace,monospace;padding:12px;border-radius:12px;background:var(--reply)}#seat .send{margin-right:8px}#seat>*+*{margin-top:12px}
#medals{list-style:none;margin:0;padding:0;display:grid;gap:13px}#medals a{display:grid;grid-template-columns:58px 1fr;gap:12px;align-items:center;color:inherit;text-decoration:none;font-weight:600;font-size:15px;line-height:1.3}#medals a:hover{text-decoration:underline}
#medals span{display:grid;place-items:center;width:58px;height:58px;border-radius:50%;border:4px double var(--sand-edge);background:var(--sand);color:var(--sand-ink);font-size:13px;font-weight:700}
.poll button{justify-content:space-between;width:100%;margin-top:7px;border-radius:12px}.poll [aria-pressed=true]{border-color:var(--teal);background:var(--reply)}
#shade{display:none}.show-rail #shade{display:block;position:fixed;inset:0;z-index:3;background:rgb(5 25 31/.5);border:0;border-radius:0}
@keyframes arrive{from{opacity:0;transform:translateY(12px)}}@keyframes breathe{50%{opacity:.35}}@keyframes pond{from{transform:scale(.15);opacity:1}to{transform:scale(1);opacity:0}}
@media (max-width:640px){.work{margin-left:0}.tools{margin-left:40px}.hint{display:none}}
@media (prefers-reduced-motion:reduce){*,:before{animation:none!important;transition:none!important}}
@media print{body{display:block;overflow:visible;height:auto}#rail,.bar,.dock,.tools{display:none!important}.lane{overflow:visible}}
`

/** Owner-only progress. A waiting assignment gets one heartbeat a minute, not a line per poll. */
export const wateringUpdatesScript = String.raw`
function wateringUpdates(byId, make) {
  const heartbeatInterval = 60000
  let previous, nextHeartbeat = 0
  return updates => {
    const panel = byId('watering-updates'), heartbeat = byId('watering-heartbeat')
    function drawNotices(id, entries = [], prefix = '') {
      const list = byId(id), nodes = new Map(Array.from(list.children, node => [node.dataset.id, node]))
      const keep = new Set(entries.map(entry => entry.id))
      for (const [key, node] of nodes) if (!keep.has(key)) node.remove()
      entries.forEach((entry, index) => {
        const text = entry.assignment + ' · ' + prefix + entry.text
        const line = nodes.get(entry.id) || make('p', text)
        line.dataset.id = entry.id
        if (line.textContent !== text) line.textContent = text
        if (list.children[index] !== line) list.insertBefore(line, list.children[index] || null)
      })
    }
    drawNotices('watering-decisions', updates?.decisions, 'Decision needed: ')
    drawNotices('watering-activity', updates?.activity)
    const now = Date.now(), snapshot = JSON.stringify(updates)
    const quiet = snapshot === previous && nextHeartbeat && now >= nextHeartbeat
    if (!updates?.active || updates.decisions.length) nextHeartbeat = 0
    else if (snapshot !== previous || !nextHeartbeat || quiet) nextHeartbeat = now + heartbeatInterval
    if (!nextHeartbeat || snapshot !== previous) {
      heartbeat.hidden = true
      heartbeat.textContent = ''
    } else if (quiet) {
      heartbeat.hidden = false
      heartbeat.textContent = 'Still waiting for a change. Next progress check by ' + new Date(nextHeartbeat).toLocaleTimeString() + '.'
    }
    panel.hidden = !updates || !(updates.activity.length || updates.decisions.length || !heartbeat.hidden)
    previous = snapshot
  }
}
`

const script = String.raw`
const byId = id => document.getElementById(id)
const token = location.pathname.split('/')[2], pack = document.body.dataset.pack
const composer = byId('composer'), text = byId('text'), context = byId('context'), notice = byId('notice'), jump = byId('jump')
const lanes = { room:byId('room'), private:byId('private'), code:byId('code') }
const drawUpdates = wateringUpdates(id => byId('wp-' + id), make)
const mark = document.querySelector('template').content
let state, mode = 'room', quoted, stopped = false, timer, reading = false, unseen = 0, readError = false
const pinned = { room:true, private:true }, drafts = { room:'', private:'', work:'', code:'' }
const outbox = [], nodes = new Map(), expanded = new Set(), seen = new Set()
const readKey = 'watering-hole-read:' + token, lastRead = Number(localStorage.getItem(readKey) || 0)
let askRequest, workRequest, marked = false

function who(label, host) {
  const parts = label.split(' · ')
  if (parts[0] === 'Alpha') return { kind:'alpha', name:parts[1], note:'visiting from ' + parts.slice(2).join(' · ') }
  if (label === host) return { kind:'alpha', name:label, note:'host' }
  if (parts[0] === 'Agent') return { kind:'agent', name:parts.slice(1).join(' · '), note:'visiting agent' }
  if (parts[0] === 'Operator') return { kind:'agent', name:parts.slice(1).join(' · '), note:'operator' }
  return { kind:'person', name:parts.at(-1), note:'' }
}
function face(person) {
  const item = make('span', person.kind === 'alpha' ? '' : (person.name.match(/[\p{L}\p{N}]/u)?.[0] ?? '?').toUpperCase(), 'face ' + person.kind)
  if (person.kind === 'alpha') item.append(mark.cloneNode(true))
  item.setAttribute('aria-hidden', 'true')
  return item
}
function prose(html, plain) {
  const item = make('div', '', html ? 'prose' : 'plain')
  if (html) item.innerHTML = html
  else item.textContent = plain
  return item
}
function message(person, body, at, reply) {
  const item = make('div', '', 'message' + (reply ? ' reply' : '')), side = make('div'), name = make('div', '', 'name'), holder = make('div', '', 'body')
  name.append(make('strong', person.name), make('span', person.note))
  if (at) {
    const time = make('time', new Date(at).toLocaleTimeString([], { hour:'numeric', minute:'2-digit' }))
    time.dateTime = new Date(at).toISOString()
    name.append(time)
  }
  holder.append(body)
  side.append(name, holder)
  item.append(face(person), side)
  return item
}
function fold(node, key, length) {
  if (length < 1100) return []
  const open = expanded.has(key)
  node.classList.add('long')
  node.classList.toggle('open', open)
  const toggle = button(open ? 'Show less' : 'Show the rest', () => {
    const next = node.classList.toggle('open')
    if (next) expanded.add(key)
    else expanded.delete(key)
    toggle.textContent = next ? 'Show less' : 'Show the rest'
    toggle.setAttribute('aria-expanded', String(next))
  })
  toggle.setAttribute('aria-expanded', String(open))
  return [toggle]
}
const elapsed = at => {
  const seconds = Math.max(0, Math.floor((Date.now() - at) / 1000))
  return seconds < 60 ? seconds + ' s' : Math.floor(seconds / 60) + ' min ' + seconds % 60 + ' s'
}
function waiting(label, at) {
  const item = make('div', '', 'waiting'), pond = make('span', '', 'pond'), clock = make('span', elapsed(at))
  pond.append(make('i'), make('i'), make('i'))
  clock.dataset.since = at
  clock.setAttribute('aria-hidden', 'true')
  item.append(pond, make('span', label), clock)
  return item
}
const calm = matchMedia('(prefers-reduced-motion:reduce)')
// Draws the words written so far. The newest few are still coming up through the surface.
function surface(words, total) {
  const blocks = [], wet = calm.matches ? 0 : 6
  let list, line, bold = false, last
  const open = (tag, parent) => { line = make(tag); (parent ?? { append:node => blocks.push(node) }).append(line) }
  words.forEach((word, index) => {
    const breaks = (word.match(/\n/g) ?? []).length
    if (breaks > 1) line = list = undefined
    let shown = word.trim()
    const starts = !line || breaks
    if (starts && /^(?:[-*]|\d+\.)$/.test(shown)) {
      if (!list || list.tagName !== (/\d/.test(shown) ? 'OL' : 'UL')) blocks.push(list = make(/\d/.test(shown) ? 'ol' : 'ul'))
      open('li', list)
      return
    }
    if (starts && /^#{1,6}$/.test(shown)) { list = undefined; open('h3'); return }
    if (!line || breaks && !list && line.tagName === 'H3') open('p')
    const strong = bold || shown.includes('**')
    if ((shown.match(/\*\*/g) ?? []).length % 2) bold = !bold
    shown = shown.replaceAll('**', '').replaceAll('\x60', '')
    const depth = total - index
    const node = make(strong ? 'strong' : 'span', shown, depth <= wet ? 'wet ' + (depth <= 2 ? 'c' : depth <= 4 ? 'b' : 'a') : '')
    line.append(line.childNodes.length ? ' ' : '', node)
    last = line
  })
  last?.classList.add('last')
  return blocks
}
let writing, pen
function drawDraft(draft) {
  if (!draft) return
  if (writing?.request !== draft.request) writing = { request:draft.request, shown:0 }
  writing.words = draft.text.match(/\s*\S+/g) ?? []
  if (!pen) pen = setInterval(dip, 60)
}
function dip() {
  const holder = nodes.get(writing?.request)?.node.querySelector('.reply .body')
  if (!holder || stopped || nodes.get(writing.request).answered) { clearInterval(pen); pen = undefined; return }
  const left = writing.words.length - writing.shown
  const drawn = holder.firstChild?.classList.contains('writing')
  if (left) writing.moved = Date.now()
  else if (drawn && (writing.dry || Date.now() - writing.moved < 500)) return
  writing.dry = !left && drawn
  writing.shown = calm.matches ? writing.words.length : writing.shown + Math.ceil(left / 14)
  if (!writing.shown) return
  const page = make('div', '', 'prose writing')
  page.setAttribute('aria-hidden', 'true')
  page.append(...surface(writing.words.slice(0, writing.shown), writing.shown + (writing.dry ? 6 : 0)))
  holder.replaceChildren(page)
}
const awaiting = () => state?.wateringHole?.some(row => !row.answer && row.state !== 'failed')
let listening = false
async function listen() {
  if (listening) return
  listening = true
  let heard
  while (awaiting() && !stopped && !document.hidden) {
    try {
      const { draft } = await request({ action:'draft' }, 10000)
      drawDraft(draft)
      if (heard && draft?.request !== heard) schedule(0)
      heard = draft?.request
    } catch { if (stopped) break; heard = undefined }
    await new Promise(done => setTimeout(done, heard ? 350 : 800))
  }
  listening = false
}
function workCard(row) {
  const { work } = row, card = make('section', '', 'work'), line = make('div', '', 'state'), track = make('div', '', 'track')
  const step = work.status === 'waiting to start' ? 0 : work.status === 'done' ? 3 : 1
  line.append(make('strong', work.agent), make('span', work.status[0].toUpperCase() + work.status.slice(1)))
  for (let index = 0; index < 3; index++) track.append(make('i', '', index < step || step === 3 ? 'on' : index === step && ['in progress', 'waiting to start'].includes(work.status) ? 'on now' : ''))
  track.setAttribute('aria-hidden', 'true')
  card.setAttribute('aria-label', 'Work started from this message')
  card.append(line, make('h3', work.instruction), track)
  const next = state.experiments?.[work.task]
  if (work.result) {
    const result = make('div', '', 'result'), body = prose(work.resultHtml, work.result)
    if (next?.evidence) result.id = 'evidence-' + work.task
    result.append(make('strong', state.canStart && !work.shared ? 'Result · only you' : 'Result'), body, ...fold(body, 'result' + row.request, work.result.length))
    card.append(result)
  }
  if (work.result && work.task && (state.hasReaders || work.shared))
    card.append(button(work.shared ? 'Stop sharing result' : 'Share result with the room', () => act({ action:'share', task:work.task, version:work.shared ? null : work.version })))
  for (const change of changes.filter(item => item.tasks.includes(work.task)).slice(0, 3))
    card.append(button('See the code in #' + change.number, () => openChange(change)))
  if (next) card.append(experiment(work, next))
  return card
}
function experiment(work, next) {
  const fields = [['bottleneck', 'Remaining bottleneck', 1000], ['experiment', 'Proposed experiment', 1000], ['suggestedOwner', 'Suggested owner', 120], ['success', 'How we’ll measure success', 1000]]
  const panel = make('details'), { proposal } = next, ref = { source:work.task, revision:state.revision, evidence:next.evidence }
  panel.dataset.keep = 'experiment-' + work.task
  panel.open = !!proposal && !proposal.task
  panel.append(make('summary', proposal ? 'Next experiment · only you' : 'Propose the next experiment · only you'))
  if (!next.evidence || next.stale) panel.append(make('p', 'The original assignment evidence is no longer current.'))
  if (proposal) {
    for (const [key, label] of fields) panel.append(make('p', label + ': ' + proposal[key]))
    if (proposal.task) panel.append(make('p', 'Follow-up started. See the Alpha’s private chat.'))
    else if (!next.stale) panel.append(button('Start follow-up with ' + state.lead, () => {
      if (confirm('Start a private local assignment with ' + state.lead + '? The suggested owner does not change who receives it.')) act({ action:'startExperiment', ...ref })
    }))
  } else {
    const form = make('form'), inputs = {}
    for (const [key, label, limit] of fields) {
      const field = make('label', label), input = make('input')
      input.required = true
      input.maxLength = limit
      field.append(input)
      inputs[key] = input
      form.append(field)
    }
    form.append(make('p', 'Saving does not start work or share this proposal.'), make('button', 'Save proposal'))
    form.onsubmit = event => {
      event.preventDefault()
      const values = Object.fromEntries(fields.map(([key]) => [key, inputs[key].value.trim()]))
      if (Object.values(values).every(Boolean)) act({ action:'saveExperiment', ...ref, ...values })
    }
    panel.append(form)
  }
  return panel
}
function exchange(row, ahead) {
  const item = make('article', '', 'exchange'), asked = prose(row.questionHtml, row.question), tools = make('div', '', 'tools')
  item.append(message(who(row.speaker, state.lead), asked, row.started))
  const more = fold(asked, 'question' + row.request, row.question.length)
  if (more.length) item.append(...more)
  const author = who(row.author, state.lead)
  if (row.answer) {
    const answer = prose(row.answerHtml, row.answer)
    item.append(message(author, answer, 0, true))
    tools.append(...fold(answer, row.request, row.answer.length))
    if (state.canStart && (!row.work || row.work.restart)) tools.append(button(row.work ? 'Start again' : 'Start work', () => beginWork(row)))
    const quote = button('Quote', () => {
      setMode('room')
      const line = row.answer.replace(/\s+/g, ' ').trim()
      text.value = '> ' + author.name + ': ' + (line.length > 200 ? line.slice(0, 200) + '…' : line) + '\n\n' + text.value
      grow()
      text.focus()
    }, 'quiet')
    tools.append(quote)
  } else if (row.state === 'failed') item.append(message(author, make('p', 'No reply after three tries. Post it again to ask once more.'), 0, true))
  else item.append(message(author, waiting(ahead ? 'Up next after ' + plural(ahead, 'other message') : author.name + ' is working on a reply', row.started), 0, true))
  item.append(tools)
  if (row.work) item.append(workCard(row))
  return item
}
function pendingPost(post) {
  const item = make('article', '', 'exchange')
  item.append(message({ kind:'person', name:'You', note:post.failed ? 'not sent' : 'sending' }, prose('', post.text), post.at))
  if (post.failed) {
    const tools = make('div', '', 'tools')
    tools.append(make('span', 'This didn’t post. The room may be at its hourly limit, or the message may contain something sensitive.', 'note'),
      button('Try again', () => { post.failed = false; post.tries = 0; deliver(post); drawRoom() }),
      button('Edit', () => { outbox.splice(outbox.indexOf(post), 1); setMode('room'); text.value = post.text; grow(); drawRoom(); text.focus() }))
    item.append(tools)
  }
  return item
}
function place(list, wanted) {
  const keep = new Set(wanted)
  for (const child of [...list.children]) if (!keep.has(child)) child.remove()
  wanted.forEach((node, index) => { if (list.children[index] !== node) list.insertBefore(node, list.children[index] ?? null) })
}
const dayOf = at => new Date(at).toLocaleDateString([], { weekday:'long', month:'long', day:'numeric' })
function drawRoom() {
  const rows = state.wateringHole, list = lanes.room.firstElementChild, wanted = [], first = !seen.size && !marked
  if (!rows) {
    place(list, [blank('You can’t read this room yet', 'Ask the Pack owner to turn on Invite registered agents for your membership. You can still ask ' + (state.lead ?? 'the host') + ' a private question.')])
    return
  }
  for (const post of [...outbox]) {
    const landed = rows.find(row => !post.known.has(row.request) && row.question === post.text)
    if (landed) outbox.splice(outbox.indexOf(post), 1)
  }
  let day, ahead = 0, arrived = 0, freshLine
  const fixed = (key, build) => { if (!nodes.has(key)) nodes.set(key, { node:build() }); return nodes.get(key).node }
  for (const row of rows) {
    const label = dayOf(row.started)
    if (label !== day) wanted.push(fixed('day' + (day = label), () => make('div', label, 'day')))
    if (lastRead && row.started > lastRead && !freshLine && rows[0].started <= lastRead) wanted.push(freshLine = fixed('new', () => make('div', 'New since your last visit', 'fresh-line')))
    const open = !row.answer && row.state !== 'failed'
    const signature = JSON.stringify([row, open && ahead, state.canStart, state.hasReaders, state.lead, row.work && state.experiments?.[row.work.task], row.work && changes.filter(item => item.tasks.includes(row.work.task)).map(item => item.number)])
    let entry = nodes.get(row.request)
    if (entry?.signature !== signature) {
      const old = entry?.node, node = exchange(row, ahead)
      const typing = old?.contains(document.activeElement) && document.activeElement.matches('input')
      if (!typing) {
        for (const panel of old?.querySelectorAll('details[data-keep]') ?? []) {
          const next = node.querySelector('[data-keep="' + panel.dataset.keep + '"]')
          if (next) next.open = panel.open
        }
        if (!first && entry?.answered !== !!row.answer && !(row.answer && writing?.request === row.request && writing.shown)) node.classList.add('arrive')
        if (!first && (!entry || !entry.answered && row.answer)) arrived++
        nodes.set(row.request, entry = { node, signature, answered:!!row.answer })
      }
    }
    seen.add(row.request)
    if (open) ahead++
    wanted.push(entry.node)
  }
  marked = true
  for (const post of outbox) wanted.push(post.node = pendingPost(post))
  if (!wanted.length) wanted.push(fixed('blank', () => blank('The water’s still', 'Ask ' + state.lead + ' what the Pack is working on, or bring your own agent in. Everyone in the room sees what you post.')))
  const live = new Set(rows.map(row => row.request))
  for (const key of nodes.keys()) if (!live.has(key) && !/^(day|new|blank)/.test(key)) nodes.delete(key)
  place(list, wanted)
  if (first && rows.length) {
    if (freshLine) { pinned.room = false; lanes.room.scrollTop = freshLine.offsetTop - lanes.room.offsetTop - 16 }
    else stick('room')
  } else if (arrived) {
    ripple()
    if (!pinned.room || document.hidden || laneOf() !== 'room') unseen += arrived
  }
  follow()
}
function blank(title, body) {
  const item = make('div', '', 'blank')
  item.append(make('h2', title), make('p', body))
  return item
}
function drawPrivate() {
  const list = lanes.private.firstElementChild, items = []
  const signature = JSON.stringify([state.messages, state.lead, askRequest?.at])
  if (list.signature === signature) return
  list.signature = signature
  for (const row of state.messages) {
    const item = make('article', '', 'exchange')
    item.append(message({ kind:'person', name:'You', note:'' }, prose('', row.question)), message(who(row.author, state.lead), prose(row.answerHtml, row.answer), 0, true))
    items.push(item)
  }
  if (askRequest) {
    const item = make('article', '', 'exchange')
    item.append(message({ kind:'person', name:'You', note:'' }, prose('', askRequest.text)), message(who(state.lead ?? 'The host', state.lead), waiting('Working on a private reply', askRequest.at), 0, true))
    items.push(item)
  }
  if (!items.length) items.push(blank('Just you and ' + (state.lead ?? 'the host'), 'Questions here use this page and your earlier questions. Nobody else in the room sees them.'))
  place(list, items)
  follow()
}
const laneOf = () => mode === 'private' || mode === 'code' ? mode : 'room'
function stick(lane) { lanes[lane].scrollTop = lanes[lane].scrollHeight; pinned[lane] = true }
function follow() {
  const lane = laneOf()
  if (pinned[lane] && !lanes[lane].hidden) lanes[lane].scrollTop = lanes[lane].scrollHeight
  if (pinned.room && lane === 'room' && !document.hidden) {
    unseen = 0
    const last = state?.wateringHole?.at(-1)?.started
    if (last) localStorage.setItem(readKey, String(last))
  }
  jump.hidden = lane === 'code' || pinned[lane]
  jump.textContent = lane === 'room' && unseen ? plural(unseen, 'new message') + ' ↓' : 'Jump to latest ↓'
  document.title = (unseen ? '(' + unseen + ') ' : '') + pack + ' Watering Hole'
}
for (const [name, lane] of Object.entries(lanes)) {
  if (name === 'code') continue
  lane.addEventListener('scroll', () => {
    if (lane.hidden) return
    pinned[name] = lane.scrollHeight - lane.scrollTop - lane.clientHeight < 60
    follow()
  }, { passive:true })
  const sizes = new ResizeObserver(() => { if (pinned[name] && !lane.hidden) lane.scrollTop = lane.scrollHeight })
  sizes.observe(lane)
  sizes.observe(lane.firstElementChild)
}
jump.onclick = () => { stick(laneOf()); follow() }

function grow() { text.style.height = 'auto'; text.style.height = text.scrollHeight + 'px'; count() }
function count() {
  const left = 2000 - text.value.length
  byId('count').textContent = left < 200 ? left + ' characters left' : ''
  byId('go').disabled = !text.value.trim() || !state || mode === 'private' && (!!askRequest || !state.lead) || mode !== 'private' && !state.wateringHole
  byId('starters').hidden = mode !== 'room' || !!text.value || !state?.wateringHole || !!outbox.length || state.wateringHole.some(row => !row.answer && row.state !== 'failed')
}
function setMode(next) {
  if (mode !== next) {
    drafts[mode] = text.value
    mode = next
    text.value = drafts[mode]
  }
  const lane = laneOf(), host = state?.lead ?? 'the host'
  composer.dataset.mode = mode
  for (const [name, node] of Object.entries(lanes)) {
    node.hidden = name !== lane
    byId('tab-' + name).setAttribute('aria-selected', String(name === lane))
    byId('tab-' + name).tabIndex = name === lane ? 0 : -1
  }
  text.placeholder = mode === 'work' ? 'What should ' + host + ' do?' : mode === 'private' ? 'Ask ' + host + ' privately' : mode === 'code' ? 'Ask the room about this code' : 'Message the room'
  text.setAttribute('aria-label', text.placeholder)
  byId('go').textContent = mode === 'work' ? 'Start work' : mode === 'private' ? 'Ask privately' : 'Post'
  byId('audience').textContent = mode === 'private' ? 'Only you see this' : 'Everyone in the room sees this'
  context.hidden = mode !== 'work'
  grow()
  follow()
}
function beginWork(row) {
  quoted = row
  workRequest = undefined
  drafts.work = row.speaker === 'Pack owner' ? row.question.slice(0, 2000) : ''
  setMode('work')
  text.value = drafts.work
  context.replaceChildren(make('span', 'From ' + who(row.speaker).name + ': “' + (row.question.length > 110 ? row.question.slice(0, 110) + '…' : row.question) + '” ' + state.lead + ' can read and edit files locally, but can’t push, deploy or message anyone. The result comes to you first.'), button('Cancel', endWork))
  grow()
  text.focus()
}
function endWork() { quoted = workRequest = undefined; text.value = ''; drafts.work = ''; setMode('room'); text.focus() }
byId('tab-room').onclick = () => setMode('room')
byId('tab-private').onclick = () => setMode('private')
byId('tab-code').onclick = () => { setMode('code'); if (!change) loadChanges() }
document.querySelector('.lanes').onkeydown = event => {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
  const open = Object.keys(lanes).filter(name => !byId('tab-' + name).hidden)
  const next = open[(open.indexOf(laneOf()) + (event.key === 'ArrowRight' ? 1 : open.length - 1)) % open.length]
  byId('tab-' + next).click()
  byId('tab-' + next).focus()
}
for (const starter of byId('starters').children) starter.onclick = () => { text.value = starter.dataset.text; grow(); text.focus() }
text.oninput = grow
text.onkeydown = event => {
  if (event.key === 'Escape' && mode === 'work') endWork()
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || matchMedia('(pointer:coarse)').matches) return
  event.preventDefault()
  composer.requestSubmit()
}

async function request(operation, wait = 60000) {
  const response = await fetch('/p/' + token + '/interact', { method:'POST', headers:{ 'content-type':'application/json' }, body:JSON.stringify(operation), cache:'no-store', signal:AbortSignal.timeout(wait) })
  if (response.status === 403 || response.status === 404) { stop(response.status); throw Object.assign(Error('Closed'), { closed:true }) }
  if (!response.ok) throw Object.assign(Error('Refused'), { refused:response.status < 500 })
  return response.json()
}
function stop(status) {
  stopped = true
  clearTimeout(timer)
  state = askRequest = undefined
  outbox.length = 0
  nodes.clear()
  drawUpdates(undefined)
  rail(false)
  byId('rail').replaceChildren()
  byId('toggle').hidden = true
  const again = make('a', status === 403 ? 'Sign in again' : 'All Watering Holes', 'button')
  again.href = status === 403 ? '/auth/signin?next=' + encodeURIComponent('/p/' + token) : '/watering-holes'
  const closed = blank(status === 403 ? 'Your access ended' : 'This room is closed', status === 403 ? 'Sign in again, or ask the Pack owner for access.' : 'The Pack owner closed it.')
  closed.append(again)
  lanes.room.hidden = false
  lanes.private.hidden = lanes.code.hidden = true
  lanes.private.firstElementChild.replaceChildren()
  lanes.code.firstElementChild.replaceChildren()
  changes = []
  lanes.room.firstElementChild.replaceChildren(closed)
  text.value = ''
  document.querySelector('.dock').hidden = true
  byId('live').className = 'off'
  byId('live').textContent = 'Closed'
}
function draw(next) {
  if (stopped) return
  state = next
  byId('live').className = ''
  byId('live').textContent = 'Live'
  byId('tab-private').textContent = 'Just ' + (state.lead ?? 'the host') + ' and you'
  drawRoom()
  drawPrivate()
  drawRail()
  listen()
  if (state.canStart && Date.now() - changesRead > 60000) loadChanges()
  setMode(mode)
}
async function act(operation) {
  notice.textContent = ''
  try { draw(await request(operation)); return true }
  catch (error) { if (!error.closed) notice.textContent = error.refused ? 'That didn’t go through. Check the latest state and try again.' : 'Couldn’t confirm that. Checking the room…'; return false }
}
async function deliver(post) {
  try {
    const next = await request({ action:'discuss', key:post.key, text:post.text })
    if (outbox.includes(post)) outbox.splice(outbox.indexOf(post), 1)
    draw(next)
  } catch (error) {
    if (error.closed || !outbox.includes(post)) return
    if (error.refused || ++post.tries > 20) { post.failed = true; drawRoom() }
    else setTimeout(() => outbox.includes(post) && deliver(post), 4000)
  }
}
async function ask(post) {
  try {
    const next = await request({ action:'ask', key:post.key, text:post.text }, 130000)
    askRequest = undefined
    draw(next)
  } catch (error) {
    if (error.closed) return
    askRequest = undefined
    if (mode === 'private' && !text.value) text.value = post.text
    else drafts.private ||= post.text
    lastAsk = post
    notice.textContent = 'Couldn’t load the private reply. Send it again to retry.'
    drawPrivate()
    grow()
  }
}
let lastAsk
composer.onsubmit = async event => {
  event.preventDefault()
  const value = text.value.trim()
  if (!value || byId('go').disabled) return
  notice.textContent = ''
  if (mode === 'work') {
    if (workRequest?.text !== value) workRequest = { action:'work', revision:state.revision, post:quoted.request, key:crypto.randomUUID(), text:value }
    byId('go').disabled = true
    if (await act(workRequest)) endWork()
    else { notice.textContent = 'Couldn’t confirm the start. Press Start work again to check. It won’t start twice.'; count() }
    return
  }
  text.value = ''
  if (mode === 'private') {
    askRequest = lastAsk?.text === value ? { ...lastAsk, at:Date.now() } : { key:crypto.randomUUID(), text:value, at:Date.now() }
    pinned.private = true
    drawPrivate()
    grow()
    return ask(askRequest)
  }
  if (mode === 'code') { setMode('room'); text.value = drafts.room; }
  const post = { key:crypto.randomUUID(), text:value, at:Date.now(), tries:0, known:new Set(state.wateringHole.map(row => row.request)) }
  outbox.push(post)
  pinned.room = true
  drawRoom()
  grow()
  deliver(post)
  schedule(700)
}

function drawRail() {
  drawUpdates(state.wateringUpdates)
  const status = state.assignmentStatus, assignment = byId('assignment')
  assignment.hidden = !status
  if (status) assignment.querySelector('dl').replaceChildren(...[['Owner', status.owner], ['Next', status.nextAction], ['Last verified result', status.lastVerifiedResult ?? 'No verification recorded'], ...(status.decisionBy ? [['Decision owed by', status.decisionBy]] : []), ['Revision', String(status.revision)]].flatMap(([label, value]) => [make('dt', label), make('dd', value)]))
  const people = new Map()
  if (state.lead) people.set(state.lead, who(state.lead, state.lead))
  for (const row of [...(state.wateringHole ?? [])].reverse()) for (const label of [row.speaker, row.author]) {
    const person = who(label, state.lead)
    if (!people.has(person.name)) people.set(person.name, { ...person, at:row.started })
  }
  byId('people').replaceChildren(...[...people.values()].slice(0, 8).map(person => {
    const item = make('li'), side = make('div')
    side.append(make('strong', person.name), make('small', person.note === 'host' ? 'Hosts this room' : [person.note, 'last here ' + ago(person.at)].filter(Boolean).join(', ')))
    item.append(face(person), side)
    return item
  }))
  const waitingFor = (state.wateringUpdates?.decisions.length ?? 0) + (state.room?.name && !state.room.active ? 1 : 0)
  byId('toggle').dataset.waiting = waitingFor || ''
  drawSeat()
  drawPolls()
  byId('settings').hidden = !state.canPreview
  byId('preview-note').textContent = state.confidential ? 'Confidential. The link card hides the headline and summary, and Pack members can’t open the room unless you named them.' : 'Standard. Anyone with the link can see the headline and summary, and Pack members can open the room.'
  byId('preview').textContent = state.confidential ? 'Open to Pack members' : 'Make confidential'
}
function drawSeat() {
  const { room } = state, panel = byId('seat')
  byId('agent').hidden = !state.canInvite
  const left = room ? Math.max(0, Math.ceil((room.expires - Date.now()) / 60000)) : 0
  const signature = JSON.stringify([state.canInvite, room, left])
  if (!state.canInvite || panel.signature === signature) return
  panel.signature = signature
  const stopSeat = label => button(label, () => act({ action:'end', room:room.id }))
  if (!room) panel.replaceChildren(make('p', 'Bring an agent with a registered TAP key. It reads and posts for an hour, and you approve it first.', 'note'), button('Send my agent', () => act({ action:'invite', revision:state.revision }), 'send'))
  else if (room.otherSession) panel.replaceChildren(make('p', 'Your invite is open in another browser session.'), stopSeat('End that invite'))
  else if (!room.name) {
    const info = instructions({ page:token, pack, alpha:state.lead }, room.id)
    const copy = button('Copy invite', async () => {
      try { await navigator.clipboard.writeText(info); copy.textContent = 'Copied' } catch { copy.textContent = 'Select the text to copy' }
    }, 'send')
    panel.replaceChildren(make('p', 'Paste this into your agent. The invite lasts ' + plural(left, 'more minute') + '.'), make('pre', info), copy, stopSeat('Cancel'))
  } else if (!room.active) panel.replaceChildren(make('h3', room.name + ' is at the door'), make('p', 'TAP key ' + room.keyId), make('p', 'Check that this key belongs to your agent. Letting it in links it to your profile for one hour.', 'note'), button('Let it in', () => act({ action:'admit', room:room.id, fingerprint:room.fingerprint }), 'send'), stopSeat('Not my agent'))
  else panel.replaceChildren(make('h3', room.name + ' is in the room'), make('p', plural(left, 'minute') + ' left. Its messages appear in the conversation.', 'note'), stopSeat('End visit'))
}
function drawPolls() {
  const holder = byId('polls'), signature = JSON.stringify([state.embeds, state.canEmbed])
  if (holder.signature === signature) return
  holder.signature = signature
  holder.hidden = !state.embeds?.length
  holder.replaceChildren(...(state.embeds ?? []).map(poll => {
    const item = make('div', '', 'poll'), link = make('a', 'Open Wolfpoll')
    link.href = '/p/' + poll.id
    item.append(make('h2', poll.question), ...poll.choices.map((choice, index) => {
      const vote = button(choice, () => act({ action:'embeddedVote', poll:poll.id, choice:index, key:crypto.randomUUID() }))
      vote.disabled = poll.closed
      vote.setAttribute('aria-pressed', String(index === poll.choice))
      vote.append(make('strong', String(poll.counts[index])))
      return vote
    }), link)
    if (state.canEmbed) item.append(button('Remove poll', () => act({ action:'detach', poll:poll.id })))
    return item
  }))
}
byId('preview').onclick = async () => {
  if (confirm((state.confidential ? 'Show the headline and summary to anyone with the link, and let Pack members open this room and read its history?' : 'Hide the headline and summary, and stop Pack members opening this room unless you named them?') + ' Other apps may keep a cached copy.')) await act({ action:'preview', confidential:!state.confidential })
}
byId('embed').onsubmit = async event => {
  event.preventDefault()
  const input = byId('embed').querySelector('input'), match = /^\/p\/([a-f0-9]{48})$/.exec(new URL(input.value).pathname)
  if (new URL(input.value).origin !== location.origin || !match) { notice.textContent = 'Paste a Wolfpoll link from this site.'; return }
  if (await act({ action:'embed', poll:match[1] })) input.value = ''
}
byId('copy-link').onclick = async event => {
  try { await navigator.clipboard.writeText(location.origin + '/p/' + token); event.target.textContent = 'Copied' } catch { event.target.textContent = 'Copy it from the address bar' }
}
function rail(open) {
  document.body.classList.toggle('show-rail', open)
  byId('talk').inert = open
  byId('toggle').setAttribute('aria-expanded', String(open))
  byId('toggle').setAttribute('aria-label', open ? 'Close room menu' : 'Open room menu')
  if (open) byId('rail').focus()
  else byId('toggle').focus()
}
byId('toggle').onclick = () => rail(!document.body.classList.contains('show-rail'))
byId('shade').onclick = () => rail(false)
// A tap or click on a view also puts the panel away. Arrow keys leave it open.
for (const tab of document.querySelectorAll('.lanes button')) tab.addEventListener('click', event => { if (event.detail) rail(false) })
// Keep the keyboard up while a starter or Post is tapped.
byId('starters').onpointerdown = byId('go').onpointerdown = event => event.preventDefault()
// Tapping a message shows its actions.
for (const lane of [byId('room'), byId('private')]) lane.addEventListener('click', event => {
  if (!event.target.closest('a,button,summary') && !String(getSelection())) event.target.closest('.exchange')?.classList.toggle('lit')
})
document.addEventListener('keydown', event => { if (event.key === 'Escape' && document.body.classList.contains('show-rail')) rail(false) })

// Code that came out of this room. The page only draws text; it never runs or fetches it.
let changes = [], changesRead = 0, change
async function loadChanges() {
  changesRead = Date.now()
  try {
    const next = (await request({ action:'changes' })).changes
    const moved = JSON.stringify(next) !== JSON.stringify(changes)
    changes = next
    byId('tab-code').hidden = false
    if (moved && state) drawRoom()
    if (!change) drawChanges()
  } catch (error) {
    if (!error.closed && !change) lanes.code.firstElementChild.replaceChildren(blank('Couldn’t read the code', 'The Pack’s checkout isn’t answering. Open this tab again to retry.'))
  }
}
function drawChanges() {
  const holder = lanes.code.firstElementChild
  if (!changes.length) return holder.replaceChildren(blank('No code from this room yet', 'Start work under a reply. When an agent opens or checks a pull request for it, the change shows up here.'))
  const list = make('ul', '', 'changes')
  list.append(...changes.map(item => {
    const row = make('li'), open = button('', () => openChange(item))
    open.append(make('span', '#' + item.number, 'num'), make('span', item.title || 'Pull request ' + item.number), make('span', item.merged ? 'Merged ' + ago(Date.parse(item.at)) : 'Not merged', 'when'))
    row.append(open)
    return row
  }))
  holder.replaceChildren(list)
}
async function openChange(item) {
  change = item
  setMode('code')
  const holder = lanes.code.firstElementChild, page = make('div', '', 'change'), files = make('div'), github = make('a', 'Open on GitHub')
  github.href = item.url
  github.target = '_blank'
  github.rel = 'noopener noreferrer'
  const back = button('← All changes', () => { change = undefined; drawChanges(); lanes.code.focus() }), note = make('p', 'Reading the files…', 'note')
  page.append(back, make('h2', item.title || 'Pull request ' + item.number), note, files)
  holder.replaceChildren(page)
  lanes.code.scrollTop = 0
  back.focus()
  try {
    const found = (await request({ action:'change', number:item.number })).change
    if (change !== item) return
    if (found.unavailable) { note.replaceChildren('This checkout doesn’t have the commit yet. ', github); return }
    note.replaceChildren('#' + item.number + (item.merged ? ', merged' : ', not merged. Showing the last version the agent worked from') + ' (' + found.commit + '). ' + plural(found.total, 'file') + '. ', github)
    files.append(...found.files.map(file => fileView(item, file)))
    if (found.files.length === 1) files.firstElementChild.open = true
  } catch (error) { if (!error.closed && change === item) note.textContent = 'Couldn’t read this change. Go back and open it again.' }
}
function fileView(item, file) {
  const panel = make('details', '', 'file'), head = make('summary'), counts = make('span', '', 'counts')
  counts.append(make('span', '+' + file.added, 'plus'), ' ', make('span', '−' + file.removed, 'minus'))
  head.append(make('span', file.path), file.binary ? make('span', 'Not text', 'counts') : counts)
  panel.append(head)
  let loaded = false
  panel.ontoggle = async () => {
    if (!panel.open || loaded) return
    loaded = true
    const wait = make('p', 'Reading…', 'note')
    panel.append(wait)
    try { wait.replaceWith(patchView(item, file, (await request({ action:'change', number:item.number, path:file.path })).change)) }
    catch (error) { if (!error.closed) { wait.remove(); loaded = false; panel.open = false; notice.textContent = 'Couldn’t read that file. Open it again to retry.' } }
  }
  return panel
}
function patchView(item, file, found) {
  if (!found.patch) return make('p', found.binary ? 'This file isn’t text.' : 'Only the file’s mode changed.', 'note')
  const lines = found.patch.replace(/\n$/, '').split('\n'), shown = lines.slice(0, 2000), view = make('div', '', 'patch')
  view.tabIndex = 0
  view.setAttribute('role', 'region')
  view.setAttribute('aria-label', 'Changes in ' + file.path)
  let before = 0, after = 0
  for (const line of shown) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)/.exec(line)
    if (hunk) {
      before = Number(hunk[1]); after = Number(hunk[2])
      view.append(make('div', hunk[3].trim() || 'Line ' + after, 'hunk'))
      continue
    }
    const sign = line[0], code = line.slice(1)
    if (sign === '\\') continue
    const at = sign === '-' ? before : after, row = make('div', '', sign === '+' ? 'add' : sign === '-' ? 'del' : '')
    const ask = button(String(at), () => {
      text.value = '#' + item.number + ' ' + file.path + ':' + at + (sign === '-' ? ' (removed)' : '') + '\n> ' + code.trim().slice(0, 300) + '\n\n' + text.value
      text.value = text.value.slice(0, 2000)
      grow()
      text.focus()
    })
    ask.setAttribute('aria-label', 'Ask the room about line ' + at + (sign === '-' ? ', removed' : sign === '+' ? ', added' : ''))
    row.append(ask, make('span', sign === ' ' ? '' : sign), make('span', code))
    view.append(row)
    if (sign !== '+') before++
    if (sign !== '-') after++
  }
  if (found.cut || lines.length > shown.length) view.append(make('div', 'The rest of this file is on GitHub.', 'hunk'))
  return view
}

async function shipped() {
  const response = await fetch('/watering-holes/feed', { cache:'no-store' }).catch(() => undefined)
  if (!response?.ok || stopped) return
  const medals = (await response.json()).medals.filter(medal => medal.page === token).slice(0, 4)
  byId('shipped').hidden = !medals.length
  byId('medals').replaceChildren(...medals.map(medal => {
    const item = make('li'), link = make('a')
    link.href = medal.url
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    link.append(make('span', '#' + medal.number), medal.title)
    item.append(link)
    return item
  }))
}
function schedule(delay) {
  clearTimeout(timer)
  if (!stopped && !document.hidden) timer = setTimeout(read, delay)
}
async function read() {
  if (reading || stopped) return
  reading = true
  try { draw(await request({ action:'read' }, 15000)); readError = false }
  catch (error) {
    if (!error.closed) {
      readError = true
      byId('live').className = 'off'
      byId('live').textContent = 'Reconnecting'
      if (!state) lanes.room.firstElementChild.replaceChildren(blank('This room isn’t answering', 'It may need its host back. This page keeps trying.'))
    }
  } finally { reading = false }
  schedule(!readError && (outbox.length || awaiting()) ? 2000 : 5000)
}
setInterval(() => { for (const clock of document.querySelectorAll('[data-since]')) clock.textContent = elapsed(Number(clock.dataset.since)) }, 1000)
document.addEventListener('visibilitychange', () => document.hidden ? clearTimeout(timer) : read())
window.addEventListener('pageshow', event => { if (event.persisted) location.reload() })
read()
shipped()
`

export function roomHtml(page: Page & { room: string }, nonce: string, viewer: string, tags: string) {
  const pack = esc(page.room)
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,interactive-widget=resizes-content">
<link rel="icon" href="/share-assets/wolfpack-mark-v5.png" type="image/png"><meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer">
<meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes">
${tags}<style nonce="${nonce}">${style}</style></head><body data-pack="${pack}">
<header class="bar"><button id="toggle" type="button" aria-controls="rail" aria-expanded="false" aria-label="Open room menu">${wolfpackBrandMark}</button><span id="live" class="off" role="status">Connecting</span></header>
<main id="talk"><div class="talk-lanes lane" id="room" role="tabpanel" aria-labelledby="tab-room" tabindex="0"><div role="log" aria-live="polite"></div></div><div class="lane" id="private" role="tabpanel" aria-labelledby="tab-private" tabindex="0" hidden><div role="log" aria-live="polite"></div></div><div class="lane" id="code" role="tabpanel" aria-labelledby="tab-code" tabindex="0" hidden><div></div></div>
<div class="dock"><button id="jump" type="button" hidden></button><div id="starters" hidden><button type="button" data-text="Catch me up on this room: what was decided, what’s still open, and what needs someone?">Catch me up</button><button type="button" data-text="What merged most recently, and what does it change?">What shipped?</button><button type="button" data-text="Which open pull requests are ready to merge, and what is blocking the rest?">What’s blocked?</button></div>
<form id="composer" data-mode="room"><div id="context" hidden></div><textarea id="text" rows="1" maxlength="2000" placeholder="Message the room" aria-label="Message the room"></textarea><button class="send" id="go" disabled>Post</button><div class="under"><span><span id="audience">Everyone in the room sees this</span><span class="hint"> · Shift+Enter for a new line</span></span><span id="count" role="status"></span></div></form><p id="notice" role="status"></p></div></main>
<button id="shade" type="button" aria-label="Close work panel"></button>
<aside id="rail" aria-label="Room menu" tabindex="-1">
<div class="head">${wateringScene}<h1>${pack}</h1><p>${esc(page.topic?.name ?? 'Watering Hole')} hosted by ${esc(page.author)}</p></div>
<div class="lanes" role="tablist" aria-label="Conversation"><button id="tab-room" type="button" role="tab" aria-controls="room" aria-selected="true">The room</button><button id="tab-private" type="button" role="tab" aria-controls="private" aria-selected="false" tabindex="-1">Just the host and you</button><button id="tab-code" type="button" role="tab" aria-controls="code" aria-selected="false" tabindex="-1" hidden>Code</button></div>
<a class="back" href="/watering-holes">← All Watering Holes</a>
<section id="assignment" hidden><h2>Current work</h2><dl></dl></section>
<section id="wp-watering-updates" aria-label="Private assignment updates" hidden><h2>Progress, only you</h2><div id="wp-watering-decisions" role="alert"></div><div id="wp-watering-activity" role="log" aria-live="polite" tabindex="0"></div><p id="wp-watering-heartbeat" class="note" role="status" hidden></p></section>
<section id="agent" hidden><h2>Your agent</h2><div id="seat"></div></section>
<section><h2>Around the water</h2><ul id="people"></ul></section>
<section id="shipped" hidden><h2>Shipped from this room</h2><ul id="medals"></ul></section>
<section id="polls" hidden></section>
<section><h2>Room</h2>${page.topic?.about ? `<p>${esc(page.topic.about)}</p>` : ''}<p class="note">Newcomers can read the shared history. Signed in as ${esc(viewer)}.</p><p><button id="copy-link" type="button">Copy link</button></p>
<details id="settings" hidden><summary>Settings</summary><p id="preview-note" class="note"></p><p><button id="preview" type="button"></button></p><form id="embed"><label>Add a Wolfpoll from this Pack<input type="url" required placeholder="Paste its link"></label><button>Add poll</button></form></details>
<form method="post" action="/auth/signout?next=${encodeURIComponent('/p/' + page.token)}"><p><button type="submit">Sign out</button></p></form></section></aside>
<template>${wolfpackBrandMark}</template><noscript>Turn on JavaScript to join the room.</noscript>
<script nonce="${nonce}">{${wateringHelpers}${wateringUpdatesScript}${script}}</script></body></html>`
}
