import { createInterface } from 'node:readline'
import { resolvePack } from '../agents-cli.ts'

type Call = (method: string, path: string, body?: unknown, timeout?: number) => Promise<any>
type Flags = { json?: boolean; all?: boolean }

export const authUsage = `Usage:
  wolfpackctl auth                               Show sign-in status, redirect URIs and open requests.
  wolfpackctl auth google <client-id>            Set up Google sign-in. Paste the client secret when asked, or pipe it on stdin.
  wolfpackctl auth github <client-id>            Set up GitHub sign-in the same way.
  wolfpackctl auth disable <google|github>       Turn a provider off and forget its secret.
  wolfpackctl auth owner <rule>...               Identities that are always you, e.g. you@company.com github:you.
  wolfpackctl auth pack <pack> [link|inherit|<rule>...]
                                                 Show or set who can open a Pack's pages by default.
  wolfpackctl auth page <pack> <token> <link|inherit|<rule>...>
                                                 Set who can open one page.
  wolfpackctl auth sessions                      List signed-in viewers.
  wolfpackctl auth signout <session id> | --all  End viewer sessions.
  wolfpackctl auth views [<token>]               Who opened signed-in pages, newest first.
  wolfpackctl auth requests                      Open access requests.
  wolfpackctl auth approve|deny <request id>     Decide a request. Approving adds the person to that page.

Rules: ada@company.com, @company.com (a whole Google Workspace or verified email domain),
github:<login>, github-org:<org> (members of a GitHub organization), only-me.
Pack members also open signed-in pages unless the page is confidential. Add only-me to keep them out.`

const ago = (t: number) => {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000))
  return s < 90 ? `${s}s ago` : s < 5400 ? `${Math.round(s / 60)}m ago` : s < 129600 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86400)}d ago`
}
const who = (v: { provider: string; email?: string; login?: string; name?: string }) =>
  `${v.name ? v.name + ' ' : ''}<${v.email ?? '@' + v.login}> via ${v.provider === 'google' ? 'Google' : 'GitHub'}`

async function readSecret(prompt: string) {
  if (!process.stdin.isTTY) {
    let data = ''
    for await (const chunk of process.stdin) data += chunk
    return data.trim()
  }
  return new Promise<string>((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true })
    const write = (rl as unknown as { _writeToOutput: (s: string) => void })
    rl.question(prompt, (answer) => {
      rl.close()
      process.stdout.write('\n')
      resolve(answer.trim())
    })
    write._writeToOutput = (s: string) => { if (s.includes(prompt)) process.stdout.write(prompt) }
  })
}

function access(args: string[]) {
  if (!args.length) throw Error('Give link, inherit, or one or more rules.')
  if (args.length === 1 && args[0] === 'link') return { mode: 'link' }
  if (args.length === 1 && args[0] === 'inherit') return null
  return { mode: 'signed-in', allow: args.filter((a) => a !== 'only-me'), ...(args.includes('only-me') ? { members: false } : {}) }
}

const describe = (a: { mode: string; allow?: string[]; members?: false } | null | undefined) =>
  !a ? 'inherits (anyone with the link)' : a.mode === 'link' ? 'anyone with the link'
    : a.allow?.filter((r) => r !== 'owner').length ? `signed in: ${a.allow!.filter((r) => r !== 'owner').join(', ')} (and you)${a.members === false ? '' : ', plus Pack members unless confidential'}`
    : a.members === false ? 'only you (signed in)' : 'you, plus Pack members unless confidential (signed in)'

export async function runAuthCommand(call: Call, argv: string[], flags: Flags) {
  const out = (data: unknown, text: string) => console.log(flags.json ? JSON.stringify(data) : text)
  const [sub, ...rest] = argv
  const pack = async (ref: string | undefined) => resolvePack((await call('POST', '/v1/command', { action: 'packs', args: {} })).result, ref)

  if (sub === 'help') return console.log(authUsage)
  if (!sub) {
    const s = await call('GET', '/v1/viewer-auth')
    const requests = await call('GET', '/v1/viewer-auth/requests')
    const lines = [
      `Public address: ${s.publicUrl ?? 'not set'}${s.secure ? '' : '  (sign-in needs an https public address, see docs/Server.md#signed-in-pages)'}`,
      ...(['google', 'github'] as const).map((p) => {
        const c = s.providers[p]
        const name = p === 'google' ? 'Google' : 'GitHub'
        return `${name.padEnd(7)} ${c.ready ? 'ready' : c.clientId ? (c.secret ? 'disabled' : 'needs its client secret') : 'not set up'}${c.clientId ? `  client ${c.clientId}` : ''}\n        redirect URI: ${c.redirectUri}`
      }),
      `Owner identities: ${s.owner.length ? s.owner.join(', ') : 'none (run: wolfpackctl auth owner you@company.com)'}`,
      `Sessions last ${s.sessionDays} days; ${s.sessions} active.`,
      ...(requests.length ? ['', 'Open access requests:', ...requests.map((r: any) => `  ${r.id}  ${who(r.viewer)}  page ${r.page.slice(0, 12)}…  ${ago(r.at)}${r.note ? `\n    “${r.note}”` : ''}`)] : []),
    ]
    return out({ ...s, openRequests: requests }, lines.join('\n'))
  }
  if (sub === 'google' || sub === 'github') {
    const clientId = rest[0]
    if (!clientId || rest.length > 1) throw Error(authUsage)
    const s = await call('GET', '/v1/viewer-auth')
    const secret = await readSecret(`${sub === 'google' ? 'Google' : 'GitHub'} client secret (hidden): `)
    if (!secret) throw Error('No client secret given.')
    const next = await call('PUT', '/v1/viewer-auth', { [sub]: { clientId, clientSecret: secret, enabled: true } })
    return out(next.providers[sub], `${sub === 'google' ? 'Google' : 'GitHub'} sign-in is ${next.providers[sub].ready ? 'ready' : 'saved'}. Its redirect URI must be exactly:\n  ${s.providers[sub].redirectUri}`)
  }
  if (sub === 'disable') {
    const p = rest[0]
    if (p !== 'google' && p !== 'github') throw Error(authUsage)
    await call('PUT', '/v1/viewer-auth', { [p]: { enabled: false, clientSecret: null } })
    return out({ disabled: p }, `${p === 'google' ? 'Google' : 'GitHub'} sign-in is off.`)
  }
  if (sub === 'owner') {
    if (!rest.length) throw Error(authUsage)
    const next = await call('PUT', '/v1/viewer-auth', { owner: rest })
    return out(next.owner, `You are: ${next.owner.join(', ')}`)
  }
  if (sub === 'pack') {
    const p = await pack(rest[0])
    const result = rest.length > 1
      ? await call('PUT', `/v1/viewer-auth/packs/${p.id}/access`, { access: access(rest.slice(1)) })
      : await call('GET', `/v1/viewer-auth/packs/${p.id}/access`)
    return out(result, `${p.name} pages: ${describe(result.access)}`)
  }
  if (sub === 'page') {
    const [ref, token, ...rules] = rest
    if (!token || !/^[a-f0-9]{48}$/.test(token)) throw Error('Give the page token, the 48 characters after /p/ in its link.')
    const p = await pack(ref)
    const result = await call('POST', `/v1/viewer-auth/packs/${p.id}/pages/${token}/access`, { access: access(rules) })
    return out(result, `Page ${token.slice(0, 12)}…: ${describe(result.access)}`)
  }
  if (sub === 'sessions') {
    const sessions = await call('GET', '/v1/viewer-auth/sessions')
    return out(sessions, sessions.length ? sessions.map((s: any) => `${s.id}  ${who(s.viewer)}  last seen ${ago(s.seen)}`).join('\n') : 'Nobody is signed in.')
  }
  if (sub === 'signout') {
    if (!flags.all && !/^[A-Za-z0-9_-]{16}$/.test(rest[0] ?? '')) throw Error('Give a session id from `wolfpackctl auth sessions`, or --all.')
    const r = await call('DELETE', `/v1/viewer-auth/sessions${flags.all ? '' : '/' + rest[0]}`)
    return out(r, `Ended ${r.revoked} session${r.revoked === 1 ? '' : 's'}.`)
  }
  if (sub === 'views') {
    const token = rest[0]
    const r = await call('GET', `/v1/viewer-auth/views${token ? '?page=' + token : ''}`)
    return out(r, r.views.length ? r.views.map((v: any) => `${ago(v.at).padEnd(8)} ${v.email ?? v.name ?? v.provider}  page ${v.page.slice(0, 12)}…`).join('\n') : 'No signed-in views yet.')
  }
  if (sub === 'requests') {
    const r = await call('GET', '/v1/viewer-auth/requests')
    return out(r, r.length ? r.map((x: any) => `${x.id}  ${who(x.viewer)}  page ${x.page.slice(0, 12)}…  ${ago(x.at)}${x.note ? `\n  “${x.note}”` : ''}`).join('\n') : 'No open requests.')
  }
  if (sub === 'approve' || sub === 'deny') {
    if (!/^[0-9a-f-]{36}$/.test(rest[0] ?? '')) throw Error('Give a request id from `wolfpackctl auth requests`.')
    await call('POST', `/v1/viewer-auth/requests/${rest[0]}`, { decision: sub === 'approve' ? 'approved' : 'denied' })
    return out({ decision: sub }, sub === 'approve' ? 'Approved. They can open the page now.' : 'Declined.')
  }
  throw Error(authUsage)
}
