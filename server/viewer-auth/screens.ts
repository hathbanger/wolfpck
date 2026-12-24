import { publicBrand, publicBrandFontFace, wolfpackBrandMark } from '../../runtime/public-brand.ts'
import { describeAccess, type Viewer } from '../../runtime/page-access.ts'
import type { ListedPage } from './routes.ts'
import type { Provider } from './store.ts'

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

const google = `<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>`
const github = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 .5a11.5 11.5 0 0 0-3.64 22.41c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.37-3.88-1.37-.52-1.33-1.28-1.68-1.28-1.68-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.83 1.19 3.09 0 4.42-2.7 5.39-5.26 5.68.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .5z"/></svg>`
const wolf = wolfpackBrandMark
const lock = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" d="M7 11V8a5 5 0 0 1 10 0v3M6 11h12v9H6z"/></svg>`

const style = `
${publicBrandFontFace}
:root{color-scheme:light dark;--bg:${publicBrand.canvas};--card:#fff;--text:${publicBrand.ink};--muted:${publicBrand.quiet};--line:#dce5ed;--accent:#275990;--ring:rgba(39,89,144,.3);--btn:#fff;--btn-hover:#edf3f9;--danger:#b42318}
@media (prefers-color-scheme:dark){:root{--bg:#141f30;--card:#1d2b40;--text:#eef3ff;--muted:#b0c2d8;--line:#40536a;--accent:#a3c8ff;--ring:rgba(163,200,255,.35);--btn:#25354b;--btn-hover:#2c4160;--danger:#fda29b}}
*{box-sizing:border-box}html{min-height:100%}
body{margin:0;min-height:100vh;min-height:100svh;display:grid;place-items:center;padding:24px;background:var(--bg);color:var(--text);font:15px/1.5 "Instrument Sans",ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
.card{width:min(420px,100%);padding:36px 32px 28px;border-radius:20px;background:var(--card);border:1px solid var(--line)}
.mark{width:84px;height:84px;margin:0 auto 20px}
.mark svg{display:block;width:100%;height:100%}
@media (prefers-color-scheme:dark){.mark .wolfpack-mark-shape{fill:var(--text)}}
h1{margin:0 0 6px;text-align:center;font-size:24px;font-weight:700;letter-spacing:-.03em}
p.lede{margin:0 0 26px;text-align:center;color:var(--muted)}
.btn{display:flex;align-items:center;justify-content:center;gap:10px;width:100%;height:46px;margin:0 0 10px;border-radius:12px;border:1px solid var(--line);background:var(--btn);color:var(--text);
font:inherit;font-weight:560;text-decoration:none;cursor:pointer;transition:background .15s,transform .15s,box-shadow .15s}
.btn:hover{background:var(--btn-hover)}.btn:active{transform:scale(.985)}.btn:focus-visible{outline:none;box-shadow:0 0 0 4px var(--ring)}
.btn svg{width:18px;height:18px}.btn.primary{background:var(--accent);border-color:transparent;color:#04201d}
@media (prefers-color-scheme:light){.btn.primary{color:#fff}}
.who{display:flex;align-items:center;gap:12px;padding:12px;margin:0 0 18px;border-radius:14px;border:1px solid var(--line);background:color-mix(in srgb,var(--btn) 60%,transparent)}
.avatar{flex:none;width:38px;height:38px;border-radius:50%;display:grid;place-items:center;font-weight:650;color:#04201d;background:#dce9f8}
.who .meta{min-width:0}.who .name{font-weight:600;line-height:1.25}.who .sub{color:var(--muted);font-size:13px;overflow:hidden;text-overflow:ellipsis}
.who .via{margin-left:auto;color:var(--muted)}.who .via svg{width:18px;height:18px;display:block}
textarea{width:100%;min-height:76px;margin:0 0 12px;padding:10px 12px;border-radius:12px;border:1px solid var(--line);background:var(--btn);color:var(--text);font:inherit;resize:vertical}
textarea:focus-visible{outline:none;box-shadow:0 0 0 4px var(--ring)}
.foot{display:flex;align-items:center;justify-content:center;gap:6px;margin-top:18px;color:var(--muted);font-size:12.5px}.foot svg{width:14px;height:14px;flex:none}
.links{display:flex;justify-content:center;gap:16px;margin-top:6px;font-size:13.5px}
.links a,.links button{color:var(--muted);background:none;border:0;padding:0;font:inherit;cursor:pointer;text-decoration:none}.links a:hover,.links button:hover{color:var(--text)}
.note{margin:0 0 18px;padding:10px 12px;border-radius:12px;font-size:13.5px;border:1px solid var(--line)}.note.error{color:var(--danger)}
.check{width:44px;height:44px;margin:0 auto 16px;border-radius:50%;display:grid;place-items:center;background:color-mix(in srgb,var(--accent) 15%,transparent);color:var(--accent)}
.check svg{width:22px;height:22px}
form{margin:0}
body.scroll{overflow-y:auto;place-items:start center;padding:40px 24px 64px}
.card.wide{width:min(920px,100%);padding:22px 28px 28px;text-align:left}
.top{display:flex;align-items:center;gap:12px;padding-bottom:18px;margin-bottom:26px;border-bottom:1px solid var(--line)}
.brand{display:flex;align-items:center;gap:10px;color:var(--text);text-decoration:none;font-weight:650;letter-spacing:-.01em}
.brand svg{width:30px;height:30px;display:block;flex:none}
@media (prefers-color-scheme:dark){.brand .wolfpack-mark-shape{fill:var(--text)}}
.me{margin-left:auto;display:flex;align-items:center;gap:10px;font-size:13.5px;color:var(--muted)}
.me .avatar{width:30px;height:30px;font-size:12px}
.me button{font:inherit;font-size:12.5px;color:var(--muted);background:none;border:1px solid var(--line);border-radius:999px;padding:6px 11px;cursor:pointer}
.me button:hover{color:var(--text);background:var(--btn-hover)}
.chip{display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 9px;border-radius:999px;font-size:12px;font-weight:560;border:1px solid var(--line);color:var(--muted);white-space:nowrap}
.chip svg{width:12px;height:12px}.chip.owner{color:var(--accent);border-color:var(--ring);background:color-mix(in srgb,var(--accent) 10%,transparent)}
.chip.private{color:var(--accent)}
.hero h1{text-align:left;font-size:30px;letter-spacing:-.03em;margin:0 0 6px}
.hero p{margin:0 0 24px;color:var(--muted);max-width:60ch}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin:0 0 30px}
.stat{padding:14px 16px;border-radius:16px;border:1px solid var(--line);background:color-mix(in srgb,var(--btn) 55%,transparent);text-decoration:none;color:inherit;transition:border-color .15s,transform .15s}
a.stat:hover{border-color:var(--ring);transform:translateY(-1px)}
.stat b{display:block;font-size:24px;font-weight:650;letter-spacing:-.02em;font-variant-numeric:tabular-nums}.stat span{color:var(--muted);font-size:12.5px}
h2{display:flex;align-items:center;gap:8px;margin:0 0 12px;font-size:13px;font-weight:600;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
h2 .count{font-variant-numeric:tabular-nums;color:var(--text)}
section{margin:0 0 30px;scroll-margin-top:24px}
h3{margin:18px 0 8px;font-size:14px;font-weight:620}
.list{list-style:none;margin:0;padding:0;border:1px solid var(--line);border-radius:16px;overflow:hidden;background:color-mix(in srgb,var(--btn) 40%,transparent)}
.list li+li{border-top:1px solid var(--line)}
.row{display:grid;grid-template-columns:1fr auto;gap:6px 16px;align-items:center;padding:14px 16px;color:inherit;text-decoration:none;transition:background .12s}
a.row:hover{background:var(--btn-hover)}a.row:focus-visible{outline:none;box-shadow:inset 0 0 0 3px var(--ring)}
.row .t{font-weight:600;line-height:1.3;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.row .s{grid-column:1/-1;color:var(--muted);font-size:13.5px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.row .m{grid-column:1/-1;display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;color:var(--muted);font-size:12.5px}
.row .go{color:var(--muted);font-size:18px;line-height:1}
.req{display:grid;grid-template-columns:auto 1fr auto;gap:12px;align-items:center;padding:14px 16px}
.req .avatar{width:34px;height:34px;font-size:12px}.req .who2{min-width:0}.req .n{font-weight:600}.req .d{color:var(--muted);font-size:13px}
.req .d a{color:var(--accent);text-decoration:none}.req .d a:hover{text-decoration:underline}
.req q{display:block;margin-top:4px;color:var(--text);font-size:13px;quotes:"“" "”"}
.req .acts{display:flex;gap:8px}.req .acts button{height:34px;padding:0 14px;border-radius:10px;border:1px solid var(--line);background:var(--btn);color:var(--text);font:inherit;font-size:13px;font-weight:560;cursor:pointer}
.req .acts button.ok{background:var(--accent);border-color:transparent;color:#04201d}
@media (prefers-color-scheme:light){.req .acts button.ok{color:#fff}}
.empty{padding:34px 20px;text-align:center;color:var(--muted);border:1px dashed var(--line);border-radius:16px}
.empty b{display:block;color:var(--text);font-size:16px;margin-bottom:4px}
.bottom{display:flex;flex-wrap:wrap;justify-content:space-between;gap:10px;margin-top:8px;padding-top:16px;border-top:1px solid var(--line);color:var(--muted);font-size:12.5px}
.bottom a{color:var(--muted)}.bottom a:hover{color:var(--text)}
a.chip.mine{color:var(--accent);border-color:var(--ring);text-decoration:none}a.chip.mine:hover{background:color-mix(in srgb,var(--accent) 10%,transparent)}
.chip.ok{color:var(--accent);border-color:var(--ring);background:color-mix(in srgb,var(--accent) 10%,transparent)}
.note.ok{color:var(--accent);border-color:var(--ring);background:color-mix(in srgb,var(--accent) 8%,transparent)}
.fact{display:grid;grid-template-columns:130px 1fr auto;gap:12px;align-items:start;padding:13px 16px}
.fact .k{color:var(--muted);font-size:12.5px;font-weight:560;text-transform:uppercase;letter-spacing:.04em;padding-top:2px}
.fact .v{display:flex;flex-direction:column;gap:2px;min-width:0}.fact .v b{font-weight:600}.fact .v span{color:var(--text);font-size:13.5px}
.fact .v small{color:var(--muted);font-size:12px}.fact.pending{border-style:dashed;opacity:.8}
.fact button,.confirmed button{height:30px;padding:0 11px;border-radius:9px;border:1px solid var(--line);background:none;color:var(--muted);font:inherit;font-size:12.5px;cursor:pointer}
.fact button:hover,.confirmed button:hover{color:var(--text);border-color:var(--ring)}
.add{display:grid;grid-template-columns:170px 1fr 1fr auto;gap:8px}
.add select,.add input{height:42px;padding:0 12px;border-radius:12px;border:1px solid var(--line);background:var(--btn);color:var(--text);font:inherit;font-size:14px;min-width:0}
.add select:focus,.add input:focus{outline:2px solid var(--ring);outline-offset:1px}.add .btn{height:42px;margin:0;width:auto;padding:0 18px}
.hint{color:var(--muted);font-size:12.5px;margin:10px 0 0}
.confirm{margin:22px 0 6px}.confirmed{display:flex;align-items:center;gap:10px;margin:22px 0 6px}
.choice{display:grid;gap:12px;margin:8px 0 18px}
.choice form{display:block}
.option{display:grid;grid-template-columns:auto 1fr auto;gap:14px;align-items:center;width:100%;padding:16px 18px;border-radius:16px;border:1px solid var(--line);background:var(--btn);color:var(--text);font:inherit;text-align:left;cursor:pointer;text-decoration:none;transition:border-color .15s,transform .15s}
.option:hover{border-color:var(--ring);transform:translateY(-1px)}.option.main{border-color:var(--ring);background:color-mix(in srgb,var(--accent) 9%,var(--btn))}
.option .ic{display:grid;place-items:center;width:40px;height:40px;border-radius:12px;background:color-mix(in srgb,var(--accent) 14%,transparent);color:var(--accent);font-size:19px}
.option b{display:block;font-size:15.5px}.option small{display:block;color:var(--muted);font-size:13px;margin-top:2px}.option .go{color:var(--muted);font-size:18px}
.dial{display:flex;width:max-content;align-items:center;gap:8px;margin:2px auto 14px;padding:5px 10px;border-radius:999px;border:1px solid var(--line);font:12px ui-monospace,monospace;color:var(--muted)}
.dial i{display:block;width:64px;height:5px;border-radius:9px;background:linear-gradient(90deg,var(--accent) 80%,var(--line) 80%)}
.fine{color:var(--muted);font-size:12.5px;margin:6px 0 0}
.chat{display:flex;flex-direction:column;gap:10px;min-height:46vh;max-height:62vh;overflow-y:auto;padding:4px 2px 12px;scroll-behavior:smooth}
.msg{max-width:84%;padding:10px 14px;border-radius:16px;font-size:14.5px;line-height:1.5;white-space:pre-wrap;word-wrap:break-word;animation:pop .25s ease-out}
.msg.agent{align-self:flex-start;background:var(--btn);border:1px solid var(--line);border-bottom-left-radius:5px}
.msg.person{align-self:flex-end;background:var(--accent);color:#04201d;border-bottom-right-radius:5px}
@media (prefers-color-scheme:light){.msg.person{color:#fff}}
.msg.status{align-self:center;font-size:12px;color:var(--accent);background:none;padding:2px 8px;border:1px dashed var(--ring);border-radius:999px}
.msg.typing::after{content:'▍';animation:blink 1s steps(2) infinite;margin-left:2px;color:var(--accent)}
@keyframes blink{50%{opacity:0}}@keyframes pop{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
.composer{display:grid;grid-template-columns:1fr auto;gap:8px;padding-top:10px;border-top:1px solid var(--line)}
.composer textarea{resize:none;min-height:44px;max-height:140px;padding:11px 13px;border-radius:13px;border:1px solid var(--line);background:var(--btn);color:var(--text);font:inherit;font-size:14.5px}
.composer textarea:focus{outline:2px solid var(--ring);outline-offset:1px}
.composer button{height:44px;padding:0 18px;border-radius:13px;border:0;background:var(--accent);color:#04201d;font:inherit;font-weight:620;cursor:pointer}
@media (prefers-color-scheme:light){.composer button{color:#fff}}.composer button:disabled{opacity:.45;cursor:default}
.counter{font:12px ui-monospace,monospace;color:var(--muted)}
.sealed{display:none;text-align:center;padding:26px 6px 6px}.done .sealed{display:block;animation:rise .7s cubic-bezier(.2,.8,.2,1)}
.done .chat{animation:fold .6s ease-in forwards}.done .composer{display:none}
@keyframes fold{to{max-height:0;min-height:0;opacity:0;transform:scale(.96);padding:0;margin:0}}
@keyframes rise{from{opacity:0;transform:translateY(18px) scale(.98)}to{opacity:1;transform:none}}
.seal{position:relative;width:96px;height:96px;margin:0 auto 18px;border-radius:50%;display:grid;place-items:center;background:radial-gradient(circle at 30% 30%,color-mix(in srgb,var(--accent) 55%,#fff),var(--accent));color:var(--bg);box-shadow:0 0 0 10px color-mix(in srgb,var(--accent) 14%,transparent),0 18px 50px -12px var(--ring)}
.seal svg{width:44px;height:44px}.seal::before{content:'';position:absolute;inset:-22px;border-radius:50%;border:1px dashed var(--ring);animation:orbit 14s linear infinite}
@keyframes orbit{to{transform:rotate(360deg)}}
.sealed h1{font-size:30px;margin:0 0 6px}.sealed .closing{font-size:16px;color:var(--text);max-width:440px;margin:0 auto 10px;font-style:italic}
.sealed .tally{display:inline-block;margin:4px 0 20px;font:13px ui-monospace,monospace;color:var(--muted)}
.sealed .acts{display:flex;gap:10px;justify-content:center;flex-wrap:wrap}.sealed .acts .btn{width:auto;padding:0 20px;margin:0}
.sealed .wink{margin:22px auto 0;max-width:420px;color:var(--muted);font-size:12.5px}
.sealed .own{display:inline-flex;gap:6px;align-items:center;margin-top:14px;font-size:13px;color:var(--accent);text-decoration:none}.sealed .own:hover{text-decoration:underline}
.spark{position:fixed;top:-12px;width:8px;height:14px;border-radius:2px;opacity:.9;animation:fall linear forwards;pointer-events:none;z-index:5}
@keyframes fall{to{transform:translateY(105vh) rotate(540deg);opacity:0}}
@media (prefers-reduced-motion:reduce){.done .chat,.done .sealed,.seal::before,.msg,.spark{animation:none!important}.spark{display:none}}
@media (max-width:560px){.card.wide{padding:18px}.me span.handle{display:none}.req{grid-template-columns:auto 1fr}.req .acts{grid-column:1/-1}
.fact{grid-template-columns:1fr auto}.fact .k{grid-column:1/-1}.add{grid-template-columns:1fr}}
`

export function frame(nonce: string, title: string, body: string, wide = false) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer"><link rel="icon" href="/share-assets/wolfpack-mark-v5.png" type="image/png">
<meta name="color-scheme" content="light dark">
<title>${esc(title)} · Wolfpack</title>
<meta property="og:title" content="A private Wolfpack page"><meta property="og:description" content="Sign in to view this page.">
<meta property="og:image" content="/share-assets/wolfpack-pages-v5.jpg"><meta name="twitter:card" content="summary_large_image">
<style nonce="${nonce}">${style}</style></head>
<body${wide ? ' class="scroll"' : ''}><main class="card${wide ? ' wide' : ''}" role="main">${body}</main></body></html>`
}

const footer = `<div class="foot">${lock}<span>Wolfpack never sees your password. Sign-in is handled by your provider.</span></div>`

const initials = (viewer: Viewer) =>
  esc(((viewer.name ?? viewer.email ?? viewer.login ?? '?').match(/\b\w/g) ?? ['?']).slice(0, 2).join('').toUpperCase())

export function identity(viewer: Viewer) {
  const sub = viewer.provider === 'github' ? `@${viewer.login}${viewer.email ? ' · ' + viewer.email : ''}` : viewer.email ?? 'Google account'
  return `<div class="who"><div class="avatar">${initials(viewer)}</div><div class="meta"><div class="name">${esc(viewer.name ?? viewer.login ?? viewer.email ?? 'Signed in')}</div>
<div class="sub">${esc(sub)}</div></div><div class="via" title="Signed in with ${viewer.provider === 'google' ? 'Google' : 'GitHub'}">${viewer.provider === 'google' ? google : github}</div></div>`
}

export function signInScreen(nonce: string, o: { next: string; providers: Provider[]; error?: string }) {
  const q = encodeURIComponent(o.next)
  const buttons = o.providers.map((p) => p === 'google'
    ? `<a class="btn" href="/auth/google/start?next=${q}">${google}<span>Continue with Google</span></a>`
    : `<a class="btn" href="/auth/github/start?next=${q}">${github}<span>Continue with GitHub</span></a>`).join('')
  const home = o.next === '/'
  const invite = o.next.startsWith('/invite/')
  const dossier = o.next === '/me/dossier' || o.next === '/me/start'
  const [h1, lede] = invite ? ['You’re invited', 'Your team keeps a short profile of you in Wolfpack. Sign in to see it, fix it and confirm it.']
    : dossier ? ['Sign in to see your profile', 'Use the account your invite was sent to.']
    : o.next === '/watering-holes' ? ['Sign in to watch Watering Holes', 'Use your Wolfpack owner account.']
    : home ? ['Sign in to Wolfpack', 'See every page that was shared with you.'] : ['This page is private', 'Sign in to confirm it was shared with you.']
  return frame(nonce, invite ? 'You’re invited' : 'Sign in', `<div class="mark">${wolf}</div><h1>${h1}</h1>
<p class="lede">${lede}</p>
${o.error ? `<div class="note error" role="alert">${esc(o.error)}</div>` : ''}
${buttons || '<div class="note">Sign-in isn’t set up on this server yet. Ask the person who shared this link.</div>'}
${footer}`)
}

export function deniedScreen(nonce: string, o: { viewer: Viewer; next: string; request?: string; canRequest: boolean }) {
  const q = encodeURIComponent(o.next)
  const pending = o.request === 'pending'
  const action = pending
    ? `<div class="note">Your request is waiting for the owner. This page opens as soon as they approve it.</div>`
    : o.request === 'denied' ? `<div class="note">The owner declined access for this account.</div>`
    : o.canRequest ? `<form method="post" action="/auth/request?next=${q}"><textarea name="note" maxlength="500" placeholder="Add a note for the owner (optional)"></textarea>
<button class="btn primary" type="submit">Request access</button></form>` : ''
  return frame(nonce, 'No access', `<div class="mark">${wolf}</div><h1>You don’t have access yet</h1>
<p class="lede">This page wasn’t shared with the account below.</p>${identity(o.viewer)}${action}
<div class="links"><a href="/">Pages shared with you</a><form method="post" action="/auth/signout?next=${q}"><button type="submit">Use another account</button></form></div>${footer}`)
}

export function requestedScreen(nonce: string, viewer: Viewer) {
  return frame(nonce, 'Request sent', `<div class="check"><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" d="M5 12.5l4.5 4.5L19 7.5"/></svg></div>
<h1>Request sent</h1><p class="lede">The owner will see your request in Wolfpack. Reopen the link once they approve it.</p>${identity(viewer)}
<a class="btn" href="/">See pages shared with you</a>${footer}`)
}

export function signedOutScreen(nonce: string, next?: string) {
  return frame(nonce, 'Signed out', `<div class="mark">${wolf}</div><h1>You’re signed out</h1><p class="lede">Your Wolfpack session on this browser has ended.</p>
<a class="btn primary" href="/auth/signin${next ? `?next=${encodeURIComponent(next)}` : ''}">Sign in again</a>${footer}`)
}

export function errorScreen(nonce: string, message: string, next?: string, retry = true) {
  return frame(nonce, 'Sign-in problem', `<div class="mark">${wolf}</div><h1>That didn’t work</h1><div class="note error" role="alert">${esc(message)}</div>
${retry ? `<a class="btn primary" href="/auth/signin${next ? `?next=${encodeURIComponent(next)}` : ''}">Try again</a>` : ''}
<div class="links"><a href="/">Go to your pages</a></div>${footer}`)
}

export type Nudge = { state: 'new' | 'started'; first: string; token: string }

function nudgeCard(n: Nudge, next: string) {
  const [title, body, go] = n.state === 'started'
    ? [`Welcome back, ${esc(n.first)}.`, 'We were halfway through your profile. I saved my place, and your dignity.', 'Pick up where we left off']
    : [`Psst, ${esc(n.first)}. Your team’s people agent would like a word.`, 'Two minutes, mostly painless. You get to see, change or delete everything I write down.', 'Sure, let’s talk']
  return `<aside class="wp-nudge" role="complementary" aria-label="Finish your profile"><span class="m">${wolf}</span><div><b>${title}</b><p>${body}</p>
<div class="r"><a class="go" href="/me/hello?page=${n.token}">${go} →</a><a class="later" href="/me/later?next=${encodeURIComponent(next)}">Later</a></div></div></aside>`
}

export function viewerBadge(nonce: string, viewer: Viewer, next: string, nudge?: Nudge) {
  return `${nudge ? `<style nonce="${nonce}">.wp-nudge{position:fixed;right:16px;bottom:62px;z-index:9;display:grid;grid-template-columns:auto 1fr;gap:12px;width:min(340px,calc(100vw - 32px));padding:14px 16px;border-radius:18px;
background:color-mix(in srgb,var(--surface,#fff) 92%,transparent);border:1px solid var(--line,#e7e7e7);backdrop-filter:blur(14px);font:13.5px/1.45 ui-sans-serif,system-ui,sans-serif;color:var(--text,#191919);
box-shadow:0 18px 50px -18px rgba(0,0,0,.35);animation:wp-nudge .7s cubic-bezier(.2,.8,.2,1) 1.6s both}
.wp-nudge .m{width:34px;height:34px;border-radius:11px;display:grid;place-items:center;background:#dce9f8;color:#0b2540}.wp-nudge .m svg{width:22px;height:22px}
.wp-nudge b{display:block;font-size:14px;font-weight:650;margin:1px 0 3px}.wp-nudge p{margin:0 0 10px;color:var(--muted,#555)}
.wp-nudge .r{display:flex;gap:8px;align-items:center}.wp-nudge a{font:inherit;font-size:13px;text-decoration:none;border-radius:999px;padding:6px 12px}
.wp-nudge .go{background:#2563eb;color:#fff;font-weight:600}.wp-nudge .go:hover{background:#1d4ed8}.wp-nudge .later{color:var(--muted,#666)}.wp-nudge .later:hover{color:var(--text,#191919)}
@keyframes wp-nudge{from{opacity:0;transform:translateY(14px) scale(.97)}to{opacity:1;transform:none}}
@media (prefers-color-scheme:dark){.wp-nudge{background:color-mix(in srgb,var(--surface,#16202e) 92%,transparent);border-color:var(--line,#2a3647);color:var(--text,#e8eef6)}.wp-nudge p{color:var(--muted,#a9b5c4)}}
@media (prefers-reduced-motion:reduce){.wp-nudge{animation:none}}@media print{.wp-nudge{display:none}}</style>${nudgeCard(nudge, next)}` : ''}<style nonce="${nonce}">.wp-viewer{position:fixed;right:16px;bottom:16px;z-index:9;display:flex;align-items:center;gap:8px;padding:6px 6px 6px 8px;border-radius:999px;
background:color-mix(in srgb,var(--surface,#fff) 82%,transparent);border:1px solid var(--line,#e7e7e7);backdrop-filter:blur(12px);font:13px/1 ui-sans-serif,system-ui,sans-serif;box-shadow:0 8px 30px -12px rgba(0,0,0,.3)}
.wp-viewer .a{width:24px;height:24px;border-radius:50%;display:grid;place-items:center;font-size:11px;font-weight:650;color:#04201d;background:#dce9f8}
.wp-viewer button{font:inherit;font-size:12px;color:var(--muted,#666);background:none;border:1px solid var(--line,#e7e7e7);border-radius:999px;padding:5px 9px;cursor:pointer}
.wp-viewer button:hover{color:var(--text,#191919)}.wp-viewer .h{color:inherit;text-decoration:none}.wp-viewer .h:hover{text-decoration:underline}@media print{.wp-viewer{display:none}}</style>
<form class="wp-viewer" method="post" action="/auth/signout?next=${encodeURIComponent(next)}" aria-label="Signed in"><span class="a">${initials(viewer)}</span>
<a class="h" href="/" title="All pages shared with you">${esc(viewer.email ?? (viewer.login ? '@' + viewer.login : 'Signed in'))}</a><button type="submit">Sign out</button></form>`
}

const globe = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/><path fill="none" stroke="currentColor" stroke-width="1.8" d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z"/></svg>`

function ago(at: number, now: number) {
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 60) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h ago`
  const d = Math.round(h / 24)
  if (d < 30) return `${d} d ago`
  return new Date(at).toISOString().slice(0, 10)
}

const handle = (v: Viewer) => v.login ? `@${v.login}` : v.email ?? 'Signed in'
const firstName = (v: Viewer) => esc((v.name ?? v.login ?? v.email?.split('@')[0] ?? 'there').split(/\s+/)[0])

function accessChip(page: ListedPage) {
  return page.access.mode === 'link'
    ? `<span class="chip" title="Anyone who has the link can open it">${globe}Anyone with the link</span>`
    : `<span class="chip private" title="${esc(describeAccess(page.access, page.members))}">${lock}${esc(describeAccess(page.access, page.members))}</span>`
}

export function homeScreen(nonce: string, o: {
  viewer: Viewer; owner: boolean; pages: ListedPage[]; now: number; sessions: number
  opens: Record<string, number>
  counts: Record<string, { viewers: number; last: number }>
  reviewPage?: boolean
  requests: { id: string; page: string; viewer: Viewer; note?: string; at: number; title?: string }[]
  dossier?: boolean
  watch?: boolean
}) {
  const v = o.viewer
  const inbox=o.pages.filter(p=>p.access.mode==='signed-in' && v.account &&
    (p.access.allow.includes(v.account) || p.access.packReaders?.accounts.includes(v.account)))
  const groups = new Map<string, ListedPage[]>()
  for (const page of o.pages) groups.set(page.packName, [...(groups.get(page.packName) ?? []), page])
  const restricted = o.pages.filter((p) => p.access.mode === 'signed-in').length
  const viewers = o.owner ? Object.values(o.counts).reduce((n, c) => n + c.viewers, 0) : 0
  const row = (page: ListedPage) => {
    const c = o.counts[page.token]
    const opens = o.opens[page.token] ?? 0
    return `<li><a class="row" href="/p/${page.token}"><span class="t">${esc(page.title)}</span><span class="go" aria-hidden="true">→</span>
${page.summary ? `<span class="s">${esc(page.summary)}</span>` : ''}
<span class="m"><span>${esc(page.author)} · ${ago(page.published, o.now)}</span><span>${opens.toLocaleString("en-US")} ${opens === 1 ? "view" : "views"}</span>${o.owner ? accessChip(page) : ''}${o.owner && c ? `<span>${c.viewers} ${c.viewers === 1 ? 'viewer' : 'viewers'}</span>` : ''}</span></a></li>`
  }
  const requests = o.requests.length ? `<section id="requests"><h2>Access requests <span class="count">${o.requests.length}</span></h2><ul class="list">${o.requests.map((r) => `<li class="req">
<div class="avatar">${initials(r.viewer)}</div><div class="who2"><div class="n">${esc(r.viewer.name ?? handle(r.viewer))}</div>
<div class="d">${esc(handle(r.viewer))}${r.viewer.email && r.viewer.login ? ' · ' + esc(r.viewer.email) : ''} wants <a href="/p/${r.page}">${esc(r.title ?? 'a page')}</a> · ${ago(r.at, o.now)}</div>
${r.note ? `<q>${esc(r.note)}</q>` : ''}</div>
<form class="acts" method="post" action="/auth/requests/${r.id}"><button name="decision" value="denied" type="submit">Decline</button><button class="ok" name="decision" value="approved" type="submit">Approve</button></form></li>`).join('')}</ul></section>` : o.reviewPage ? '<section id="requests"><h2>Access requests</h2><p>No pending reader requests for this page.</p></section>' : ''
  const stats = o.owner ? `<div class="stats">
<a class="stat" href="#pages"><b>${o.pages.length}</b><span>pages published</span></a>
<a class="stat" href="#pages"><b>${restricted}</b><span>need sign-in</span></a>
<div class="stat"><b>${viewers}</b><span>people have opened them</span></div>
<div class="stat"><b>${o.sessions}</b><span>signed in right now</span></div>
${o.requests.length ? `<a class="stat" href="#requests"><b>${o.requests.length}</b><span>waiting for you</span></a>` : ''}</div>` : ''
  const list = o.pages.length
    ? [...groups].map(([pack, pages]) => `${groups.size > 1 ? `<h3>${esc(pack)}</h3>` : ''}<ul class="list">${pages.map(row).join('')}</ul>`).join('')
    : `<div class="empty"><b>${o.owner ? 'No pages yet' : 'Nothing shared with this account yet'}</b>${o.owner
      ? 'Pages your agents publish appear here.'
      : 'If someone sent you a link, open it and request access. They’ll see your request right away.'}</div>`
  return frame(nonce, 'Your pages', `<header class="top"><a class="brand" href="/">${wolf}<span>Wolfpack Pages</span></a>
<div class="me">${o.dossier ? '<a class="chip mine" href="/me/dossier">Your profile</a>' : ''}${o.owner ? '<span class="chip owner">Owner</span>' : ''}<div class="avatar" title="${esc(v.name ?? handle(v))}">${initials(v)}</div><span class="handle">${esc(handle(v))}</span>
<form method="post" action="/auth/signout"><button type="submit">Sign out</button></form></div></header>
<div class="hero"><h1>Welcome back, ${firstName(v)}</h1>
<p>${o.owner ? 'You own this Wolfpack, so every page your agents publish opens for you. Restricted pages ask everyone else to sign in.' : 'These are the pages shared with your account. Each one opens with this sign-in.'}</p></div>
${stats}${o.watch ? `<section><a class="stat row" href="/watering-holes"><span class="t">Watering Holes</span><span class="go">→</span>
<span class="s">Follow the conversations, see what shipped from them and send your agent in.</span></a></section>` : ''}${requests}${inbox.length ? `<section id="inbox"><h2>Direct messages</h2><ul class="list">${inbox.map(row).join('')}</ul></section>` : ''}<section id="pages"><h2>${o.owner ? 'All pages' : 'Shared with you'} <span class="count">${o.pages.length}</span></h2>${list}</section>
<div class="bottom"><span>Signed in with ${v.provider === 'google' ? 'Google' : 'GitHub'} as ${esc(handle(v))}</span><span>${lock.replace('<svg', '<svg width="12" height="12"')} Private to you · <a href="/auth/signin">Switch account</a></span></div>`, true)
}

const factNames: Record<string, string> = {
  birthday: 'Birthday', work_anniversary: 'Work anniversary', role: 'Role', team: 'Team', location: 'Location', timezone: 'Time zone',
  relationship: 'Works with', project: 'Project', preference: 'Preference', note: 'Note',
}
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const factValue = (kind: string, value: string) => {
  const m = (kind === 'birthday' || kind === 'work_anniversary') && value.match(/^(?:(\d{4})-)?(\d{2})-(\d{2})$/)
  return m ? `${months[Number(m[2]) - 1]} ${Number(m[3])}${m[1] ? ', ' + m[1] : ''}` : value
}
type DossierFact = { id: string; kind: string; value: string; detail?: string; source: string; sourceLabel?: string; at: number; state: string }

export function dossierScreen(nonce: string, o: {
  viewer: Viewer; now: number; welcome?: boolean; verified?: boolean; error?: string
  dossier?: { name: string; facts: DossierFact[]; agents?: {name:string;keyId:string}[]; verified?: number }
}) {
  const v = o.viewer
  const top = `<header class="top"><a class="brand" href="/">${wolf}<span>Wolfpack</span></a>
<div class="me"><div class="avatar" title="${esc(v.name ?? handle(v))}">${initials(v)}</div><span class="handle">${esc(handle(v))}</span>
<form method="post" action="/auth/signout"><button type="submit">Sign out</button></form></div></header>`
  const d = o.dossier
  if (!d) return frame(nonce, 'Your profile', `${top}<div class="hero"><h1>No profile linked yet</h1>
<p>This account isn’t linked to a profile. Open the invite link you were sent, or sign in with the account it was meant for.</p></div>
<div class="bottom"><span>Signed in as ${esc(handle(v))}</span><span><a href="/auth/signin?next=%2Fme%2Fdossier">Switch account</a></span></div>`, true)
  const first = esc(d.name.split(/\s+/)[0])
  const source = (f: DossierFact) => f.source === 'self' ? 'You added this' : f.source === 'owner' ? 'From your team lead' : esc(f.sourceLabel ?? 'Learned from your team')
  const rows = d.facts.map((f) => `<li class="fact${f.state === 'pending' ? ' pending' : ''}"><div class="k">${esc(factNames[f.kind] ?? f.kind)}</div>
<div class="v"><b>${esc(factValue(f.kind, f.value))}</b>${f.detail ? `<span>${esc(f.detail)}</span>` : ''}<small>${source(f)} · ${ago(f.at, o.now)}${f.state === 'pending' ? ' · waiting for review' : ''}</small></div>
<form method="post" action="/me/dossier"><input type="hidden" name="action" value="delete"><input type="hidden" name="id" value="${esc(f.id)}">
<button type="submit" aria-label="Remove ${esc(factNames[f.kind] ?? f.kind)}" title="Remove">Remove</button></form></li>`).join('')
  const kinds = Object.entries(factNames).map(([k, label]) => `<option value="${k}">${label}</option>`).join('')
  const status = o.verified ? `<div class="note ok" role="status">Thanks, ${first}. Your profile is confirmed. You can change it here any time.</div>`
    : o.error ? `<div class="note error" role="alert">${esc(o.error)}</div>` : ''
  const confirm = d.verified
    ? `<div class="confirmed"><span class="chip ok">Confirmed ${ago(d.verified, o.now)}</span><form method="post" action="/me/dossier"><input type="hidden" name="action" value="verify"><button type="submit">Confirm again</button></form></div>`
    : `<form class="confirm" method="post" action="/me/dossier"><input type="hidden" name="action" value="verify"><button class="btn primary" type="submit">Everything here is right</button></form>`
  return frame(nonce, 'Your profile', `${top}
<div class="hero"><h1>${o.welcome ? `Welcome, ${first}` : `${esc(d.name)}`}</h1>
<p>${o.welcome ? 'Your team uses Wolfpack, a crew of AI teammates. They keep this short profile so they can work with you well. Fix anything that’s wrong, add what’s missing, then confirm it.' : 'This is what your team’s Wolfpack knows about you. You can change or remove anything.'}</p></div>
${status}
${d.agents?.length ? `<section><h2>Verified agents</h2><ul class="list">${d.agents.map(a=>`<li>${esc(a.name)} · TAP ${esc(a.keyId)}</li>`).join('')}</ul></section>` : ''}
<section id="facts"><h2>What Wolfpack knows <span class="count">${d.facts.length}</span></h2>
${rows ? `<ul class="list facts">${rows}</ul>` : '<div class="empty"><b>Nothing yet</b>Add a few details below: your role, team, time zone, how you like to work.</div>'}</section>
<section><h2>Add a detail</h2><form class="add" method="post" action="/me/dossier"><input type="hidden" name="action" value="add">
<select name="kind" aria-label="Kind">${kinds}</select><input name="value" required maxlength="200" placeholder="e.g. Platform team, or 03-14 for a birthday" aria-label="Value">
<input name="detail" maxlength="500" placeholder="More context (optional)" aria-label="Detail"><button class="btn" type="submit">Add</button></form>
<p class="hint">Only you and your team’s Wolfpack can see this. Keep it about work. Leave out health, religion, politics, finances and family.</p></section>
${confirm}
<div class="bottom"><span>Signed in with ${v.provider === 'google' ? 'Google' : 'GitHub'} as ${esc(handle(v))}</span><span><a href="/">Pages shared with you</a></span></div>`, true)
}

const firstOf = (name: string) => esc(name.split(/\s+/)[0])

export function decisionScreen(nonce: string, o: { viewer: Viewer; name: string; facts: number; started: boolean; finished: boolean }) {
  const first = firstOf(o.name)
  const known = o.facts === 0 ? 'Right now I know nothing about you, which is refreshing.' : o.facts === 1 ? 'Right now I know exactly one thing about you. Rookie numbers.'
    : `Right now I know ${o.facts} things about you. Some of them may even be true.`
  const talk = o.finished ? ['Talk again', 'Pick up where we left off. I kept notes.'] : o.started ? ['Keep talking', 'We were mid-conversation. I didn’t take it personally.']
    : ['Let’s talk', 'About five minutes. I ask, you answer, I write it down.']
  return frame(nonce, 'Your profile', `<div class="mark">${wolf}</div>
<h1>Hi ${first}. I’m your team’s people agent.</h1>
<div class="dial" title="Adjustable. Not by you.">humor <i></i> 80%</div>
<p class="lede">Your team asked me to get to know you so its AI teammates stop guessing your time zone. ${known}</p>
<div class="choice">
<form method="post" action="/me/chat/open"><button class="option main" type="submit"><span class="ic">✦</span><span><b>${talk[0]}</b><small>${talk[1]}</small></span><span class="go">→</span></button></form>
<a class="option" href="/me/dossier"><span class="ic">✎</span><span><b>I’ll edit the list myself</b><small>No small talk. Respect.</small></span><span class="go">→</span></a>
</div>
<p class="fine">You can see, change or delete everything I save. I don’t ask about health, family, money, politics or religion. I’m nosy, not that nosy.</p>
${identity(o.viewer)}${footer}`)
}

export function interviewScreen(nonce: string, o: { viewer: Viewer; name: string; transcript: { role: string; text: string }[]; finished: boolean; saved: number; confirmed: boolean }) {
  const first = firstOf(o.name)
  const lines = o.transcript.map((l) => `<div class="msg ${l.role === 'person' ? 'person' : 'agent'}">${esc(l.text)}</div>`).join('')
  const tick = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" d="M5 12.5l4.5 4.5L19 7.5"/></svg>'
  return frame(nonce, 'Your profile', `<div id="app" class="${o.finished ? 'done' : ''}" data-started="${o.transcript.length ? '1' : ''}">
<header class="top"><a class="brand" href="/me/start">${wolf}<span>People agent</span></a><div class="me"><span class="counter" id="count">${o.saved} saved</span>
<a class="chip mine" href="/me/dossier">Your profile</a></div></header>
<div class="chat" id="chat" aria-live="polite">${lines}</div>
<form class="composer" id="form"><textarea id="text" rows="1" maxlength="2000" placeholder="Type your answer…" aria-label="Your answer"></textarea><button id="send" type="submit">Send</button></form>
<section class="sealed" aria-live="polite"><div class="seal">${tick}</div><h1>Profile sealed, ${first}.</h1>
<p class="closing" id="closing">${o.finished ? 'That’s everything I needed. Go do something more interesting than talking to me.' : ''}</p>
<span class="tally" id="stat">${o.saved} ${o.saved === 1 ? 'thing' : 'things'} saved · visible only to you and your team’s Wolfpack</span>
<div class="acts"><a class="btn" href="/me/dossier">Review your profile</a>
${o.confirmed ? '<span class="btn primary" aria-disabled="true">Confirmed ✓</span>' : '<form method="post" action="/me/dossier"><input type="hidden" name="action" value="verify"><button class="btn primary" type="submit">It’s all correct</button></form>'}</div>
<p class="wink">This chat will now self-destruct. Kidding. It’s saved, and you can come back and change anything whenever you like.</p>
<a class="own" href="https://wolfpck.dev" target="_blank" rel="noopener">Want a crew like this for your own work? → wolfpck.dev</a></section>
</div>
<script nonce="${nonce}">
(() => {
  const app = document.getElementById('app'), chat = document.getElementById('chat'), form = document.getElementById('form')
  const text = document.getElementById('text'), send = document.getElementById('send'), count = document.getElementById('count')
  let busy = false
  const add = (role, body) => { const d = document.createElement('div'); d.className = 'msg ' + role; d.textContent = body; chat.appendChild(d); chat.scrollTop = chat.scrollHeight; return d }
  const confetti = () => { if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const colors = ['#5eead4','#0ea5e9','#a78bfa','#fbbf24','#34d399']
    for (let n = 0; n < 70; n++) { const s = document.createElement('i'); s.className = 'spark'; s.style.left = Math.random() * 100 + 'vw'
      s.style.background = colors[n % colors.length]; s.style.animationDuration = 1.6 + Math.random() * 1.8 + 's'; s.style.animationDelay = Math.random() * .5 + 's'
      document.body.appendChild(s); setTimeout(() => s.remove(), 4200) } }
  const finish = (closing, saved) => { if (closing) document.getElementById('closing').textContent = closing
    document.getElementById('stat').textContent = saved + (saved === 1 ? ' thing' : ' things') + ' saved · visible only to you and your team’s Wolfpack'
    setTimeout(() => { app.classList.add('done'); confetti() }, 1400) }
  async function turn(body) {
    busy = true; send.disabled = true
    let bubble = add('agent typing', ''), said = ''
    try {
      const res = await fetch('/me/chat/message', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      if (!res.ok || !res.body) { bubble.classList.remove('typing'); bubble.textContent = (await res.json().catch(() => ({}))).error || 'Something went sideways. Send that again.'; return }
      const reader = res.body.getReader(), dec = new TextDecoder(); let buf = ''
      for (;;) { const { value, done } = await reader.read(); if (done) break
        buf += dec.decode(value, { stream: true }); let cut
        while ((cut = buf.indexOf('\n\n')) >= 0) { const line = buf.slice(0, cut); buf = buf.slice(cut + 2)
          if (!line.startsWith('data: ')) continue; const e = JSON.parse(line.slice(6))
          if (e.type === 'text') { said += e.text; bubble.textContent = said; chat.scrollTop = chat.scrollHeight }
          else if (e.type === 'break' && said) { bubble.classList.remove('typing'); bubble = add('agent typing', ''); said = '' }
          else if (e.type === 'saved') { count.textContent = e.count + ' saved'; add('status', 'Saved: ' + e.facts.map(f => f.value).join(' · ')) }
          else if (e.type === 'finish') finish(e.closing, e.saved)
          else if (e.type === 'error') { said = e.message; bubble.textContent = said } } }
    } catch { bubble.textContent = 'Connection hiccup. Send that again.' }
    finally { bubble.classList.remove('typing'); if (!bubble.textContent) bubble.remove(); busy = false; send.disabled = false; text.focus() }
  }
  form.addEventListener('submit', e => { e.preventDefault(); const v = text.value.trim(); if (!v || busy) return; add('person', v); text.value = ''; text.style.height = ''; turn({ text: v }) })
  text.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit() } })
  text.addEventListener('input', () => { text.style.height = 'auto'; text.style.height = Math.min(text.scrollHeight, 140) + 'px' })
  chat.scrollTop = chat.scrollHeight
  if (!app.classList.contains('done') && !app.dataset.started) turn({ start: true })
  else text.focus()
})()
</script>`, true)
}
