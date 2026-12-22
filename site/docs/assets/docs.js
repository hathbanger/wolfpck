import { search } from './search.js'

const $ = (selector, root = document) => root.querySelector(selector)
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)]
const calm = matchMedia('(prefers-reduced-motion: reduce)')

async function copy(text, button) {
  const label = button.dataset.label ??= button.textContent
  try { await navigator.clipboard.writeText(text); button.textContent = 'Copied' } catch { button.textContent = 'Select and copy' }
  setTimeout(() => { button.textContent = label }, 1600)
}

for (const button of $$('[data-copy]')) {
  button.hidden = false
  button.addEventListener('click', () => copy($('code', button.parentElement).textContent, button))
}

for (const root of $$('[data-tabs]')) {
  const buttons = $$('[role=tab]', root)
  const select = (button, focus) => {
    for (const item of buttons) {
      const on = item === button
      item.setAttribute('aria-selected', on)
      item.tabIndex = on ? 0 : -1
      document.getElementById(item.getAttribute('aria-controls')).toggleAttribute('data-on', on)
    }
    if (focus) button.focus()
    root.dispatchEvent(new CustomEvent('pick', { bubbles: true }))
  }
  buttons.forEach((button, index) => {
    button.addEventListener('click', () => select(button))
    button.addEventListener('keydown', event => {
      const move = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
      const to = move ? (index + move + buttons.length) % buttons.length : { Home: 0, End: buttons.length - 1 }[event.key]
      if (to === undefined) return
      event.preventDefault()
      select(buttons[to], true)
    })
  })
}

const trail = $('[data-trail]')
if (trail) {
  const replay = $('[data-replay]', trail)
  let run = 0
  const play = async () => {
    const mine = ++run
    const steps = $$('.panel[data-on] .steps li', trail)
    for (const step of $$('.steps li', trail)) step.removeAttribute('data-seen')
    if (calm.matches) return trail.classList.remove('playing')
    trail.classList.add('playing')
    for (const step of steps) {
      await new Promise(done => setTimeout(done, step === steps[0] ? 250 : 1050))
      if (mine !== run) return
      step.setAttribute('data-seen', '')
    }
  }
  replay.hidden = calm.matches
  replay.addEventListener('click', play)
  trail.addEventListener('pick', play)
  if (!calm.matches && 'IntersectionObserver' in window && trail.getBoundingClientRect().top > innerHeight * .4) {
    new IntersectionObserver((entries, observer) => {
      if (!entries.some(entry => entry.isIntersecting)) return
      observer.disconnect()
      play()
    }, { rootMargin: '0px 0px -25% 0px' }).observe(trail)
  }
}

const reader = $('[data-reader]')
if (reader) {
  const source = $('link[type="text/markdown"]').href
  const person = $('[data-person]')
  const agent = $('[data-agent]')
  let loaded
  const show = async view => {
    if (view === 'agent') {
      try {
        loaded ??= await fetch(new URL(source).pathname).then(response => { if (!response.ok) throw new Error(); return response.text() })
      } catch { $('[data-size]', reader).textContent = 'Couldn’t load the Markdown. Try again.'; return }
      $('code', agent).textContent = loaded
      $('[data-size]', reader).textContent = `What an agent reads: about ${Math.max(100, Math.round(loaded.length / 400) * 100).toLocaleString()} tokens`
    } else $('[data-size]', reader).textContent = ''
    person.hidden = view === 'agent'
    agent.hidden = view !== 'agent'
    for (const button of $$('button', reader)) button.setAttribute('aria-pressed', button.dataset.view === view)
  }
  reader.hidden = false
  for (const button of $$('button', reader)) button.addEventListener('click', () => {
    if (document.startViewTransition && !calm.matches) document.startViewTransition(() => show(button.dataset.view))
    else show(button.dataset.view)
  })
}

const ask = $('[data-ask]')
if (ask) {
  const prompt = $('textarea', ask)
  const questions = $$('[data-question]', ask)
  const links = () => { for (const link of $$('[data-open]', ask)) link.href = link.dataset.open + encodeURIComponent(prompt.value) }
  questions.forEach((button, index) => {
    button.hidden = false
    button.setAttribute('aria-pressed', index === 0)
    button.addEventListener('click', () => {
      for (const item of questions) item.setAttribute('aria-pressed', item === button)
      prompt.value = `Read ${ask.dataset.page}. ${button.textContent}`
      links()
    })
  })
  prompt.addEventListener('input', links)
  const button = $('[data-copy-prompt]', ask)
  button.hidden = false
  button.addEventListener('click', () => copy(prompt.value, button))
  links()
}

const filter = $('[data-filter]')
if (filter) {
  const entries = $$('[data-entry]').map(node => ({ node, text: `${node.id} ${node.textContent}`.toLowerCase(), role: node.dataset.role }))
  const ladder = ['viewer', 'member', 'operator', 'admin']
  const role = filter.elements.role
  const params = new URLSearchParams(location.search)
  filter.elements.q.value = params.get('q') ?? ''
  if (role && ladder.includes(params.get('role'))) role.value = params.get('role')
  const apply = () => {
    const words = filter.elements.q.value.toLowerCase().split(/\s+/).filter(Boolean)
    const most = role?.value ? ladder.indexOf(role.value) : -1
    let count = 0
    for (const entry of entries) {
      const on = words.every(word => entry.text.includes(word)) && (most < 0 || (ladder.includes(entry.role) && ladder.indexOf(entry.role) <= most))
      entry.node.hidden = !on
      count += on
    }
    for (const group of $$('[data-group]')) group.hidden = !$('[data-entry]:not([hidden])', group)
    $('output', filter).textContent = count ? `${count} of ${entries.length}` : 'Nothing matches. Try fewer letters.'
    const next = new URLSearchParams()
    if (filter.elements.q.value) next.set('q', filter.elements.q.value)
    if (role?.value) next.set('role', role.value)
    history.replaceState(null, '', `${location.pathname}${next.size ? `?${next}` : ''}${location.hash}`)
  }
  filter.hidden = false
  filter.addEventListener('input', () => {
    apply()
    const first = entries.find(entry => !entry.node.hidden)?.node
    if (first && first.getBoundingClientRect().top < filter.getBoundingClientRect().bottom) first.scrollIntoView({ behavior: 'instant' })
  })
  filter.addEventListener('submit', event => event.preventDefault())
  apply()
  const target = location.hash && document.getElementById(decodeURIComponent(location.hash.slice(1)))
  if (target) {
    const land = () => target.scrollIntoView({ behavior: 'instant' })
    land()
    requestAnimationFrame(() => requestAnimationFrame(land))
  }
}

const toc = $('[data-toc]')
if (toc) {
  const links = $$('a', toc)
  const heads = links.map(link => document.getElementById(link.hash.slice(1)))
  const mark = () => {
    const past = heads.filter(head => head.getBoundingClientRect().top < 160)
    const current = innerHeight + scrollY >= document.body.scrollHeight - 4 ? heads.length - 1 : past.length - 1
    links.forEach((link, index) => index === current ? link.setAttribute('aria-current', 'true') : link.removeAttribute('aria-current'))
  }
  addEventListener('scroll', mark, { passive: true })
  mark()
}

const dialog = $('#search')
const find = $('[data-find]')
const input = $('input', dialog)
const results = $('#results')
const status = $('p', dialog)
const suggested = ['/start', '/agents', '/how-it-works', '/reference/cli']
let index
let chosen = 0

function choose(at) {
  const items = [...results.children]
  if (!items.length) return input.removeAttribute('aria-activedescendant')
  chosen = (at + items.length) % items.length
  items.forEach((item, place) => item.setAttribute('aria-selected', place === chosen))
  input.setAttribute('aria-activedescendant', items[chosen].id)
  items[chosen].scrollIntoView({ block: 'nearest' })
}

function draw() {
  if (!index) return
  const query = input.value.trim()
  const found = query ? search(index, query, 12) : suggested.map(url => index.find(entry => entry.url === url)).filter(Boolean)
  results.replaceChildren(...found.map((entry, place) => {
    const item = document.createElement('li')
    item.id = `result-${place}`
    item.setAttribute('role', 'option')
    const link = document.createElement('a')
    link.href = entry.url
    link.tabIndex = -1
    const [title, page, text] = ['b', 'span', 'p'].map(tag => document.createElement(tag))
    title.textContent = entry.title
    page.textContent = entry.page === entry.title ? 'Page' : entry.page
    text.textContent = entry.text
    link.append(title, page, text)
    link.addEventListener('click', () => dialog.close())
    item.append(link)
    item.addEventListener('pointermove', () => { if (chosen !== place) choose(place) })
    return item
  }))
  status.textContent = found.length ? '' : `Nothing here matches “${query}”. Your agent might know: point it at ${location.host}/llms.txt`
  choose(0)
}

async function openSearch() {
  if (dialog.open) return
  dialog.showModal()
  input.select()
  if (index) return draw()
  status.textContent = 'Loading…'
  try { index = await fetch('/search.json').then(response => response.json()); draw() } catch { status.textContent = 'Search didn’t load. Close this and try again.' }
}

if (dialog.showModal) {
  if (!/Mac|iPhone|iPad/.test(navigator.platform)) $('kbd', find).textContent = 'Ctrl K'
  find.hidden = false
  find.addEventListener('click', openSearch)
  input.addEventListener('input', draw)
  input.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); choose(chosen + (event.key === 'ArrowDown' ? 1 : -1)) }
    if (event.key === 'Enter') { event.preventDefault(); $('a', results.children[chosen] ?? results)?.click() }
  })
  dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close() })
  addEventListener('keydown', event => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName)
    if (((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') || (event.key === '/' && !typing)) { event.preventDefault(); openSearch() }
  })
}
