import { kickoffRound, workshopAuthor } from '../group-room.ts'
import { ownerProjects } from './workspace.ts'
import { setRecoveryPolicy, type RecoveryPolicy } from '../subscription-recovery.ts'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import type { Pack } from '../store.ts'

export type CrewMember = { name: string; role: string; firstTask: string }
type Host = {
  command: (action: string, args: Record<string, any>) => Promise<any>
  pack: (id: string) => Pack
}
let host: Host | undefined
export function setOnboardingHost(next: Host) {
  host = next
}

export function productSlug(product: string) {
  return product.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'product'
}
const stableId = (...parts: string[]) => {
  const h = createHash('sha256').update(parts.join('\0')).digest('hex')
  return [h.slice(0, 8), h.slice(8, 12), '4' + h.slice(13, 16), '8' + h.slice(17, 20), h.slice(20, 32)].join('-')
}
const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

export function onboardHomebase(product: string, prd: string, root = ownerProjects()) {
  const homebase = join(root, productSlug(product))
  const file = join(homebase, 'PRD.md')
  if (existsSync(file)) {
    if (readFileSync(file, 'utf8') === prd) return { homebase, created: false }
    throw Error('A product folder with this name already has a different PRD. Choose another product name.')
  }
  if (existsSync(homebase) && readdirSync(homebase).length)
    throw Error('A folder with this product name already exists and is not empty. Choose another product name.')
  mkdirSync(homebase, { recursive: true })
  writeFileSync(file, prd)
  git(homebase, ['init', '-q', '-b', 'main'])
  git(homebase, ['add', 'PRD.md'])
  try {
    git(homebase, ['commit', '-q', '-m', 'Add PRD'])
  } catch {
    git(homebase, ['-c', 'user.name=Mason', '-c', 'user.email=mason@wolfpack.local', 'commit', '-q', '-m', 'Add PRD'])
  }
  return { homebase, created: true }
}

export function inspectExisting(homebase: string) {
  if (!isAbsolute(homebase)) throw Error('Ask the owner for the project folder’s full path, starting with /.')
  if (!existsSync(homebase) || !statSync(homebase).isDirectory()) throw Error('That folder does not exist on this Mac. Ask the owner to check the path.')
  const entries = readdirSync(homebase, { withFileTypes: true }).filter(e => !e.name.startsWith('.') || e.name === '.github')
    .slice(0, 60).map(e => e.name + (e.isDirectory() ? '/' : ''))
  const readme = ['README.md', 'readme.md', 'README'].map(name => join(homebase, name)).find(existsSync)
  let branch = ''
  try { branch = git(homebase, ['symbolic-ref', '--short', 'HEAD']).trim() } catch { try { branch = git(homebase, ['rev-parse', '--short', 'HEAD']).trim() } catch {} }
  return {
    homebase,
    git: !!branch,
    branch,
    prd: existsSync(join(homebase, 'PRD.md')),
    instructions: ['AGENTS.md', 'CLAUDE.md'].filter(name => existsSync(join(homebase, name))),
    entries,
    readme: readme ? readFileSync(readme, 'utf8').slice(0, 4000) : '',
  }
}

export const previewOrigin = 'http://127.0.0.1:4173'

export function kickoffText(product: string, crew: CrewMember[], brief = 'PRD.md in this Pack’s homebase') {
  const source = brief.startsWith('PRD.md') ? 'PRD.md' : 'the brief'
  return [
    'On the owner’s behalf: build ' + product + ' as specified in ' + brief + '.',
    'Build every feature and acceptance criterion in ' + source + '. Suggested first tasks:',
    ...crew.map(m => '- @' + m.name + ': ' + m.firstTask),
    'Commands can install packages and run real browsers: run Playwright tests directly (npx playwright install chromium once, then npx playwright test), serve previews on 127.0.0.1, and use browser.verify against ' + previewOrigin + ' for screenshots.',
  ].join('\n')
}

export async function onboardBuild(input: { product: string; homebase: string; crew: CrewMember[]; binding: unknown; brief?: string; briefOverFile?: boolean; recovery?: RecoveryPolicy }) {
  if (!host) throw Error('Onboarding is not available on this server.')
  const prd = !(input.briefOverFile && input.brief) && existsSync(join(input.homebase, 'PRD.md'))
  if (!prd && !input.brief) throw Error('Include the approved brief, or create the homebase with its PRD first.')
  const pack = await host.command('createPack', {
    name: input.product.slice(0, 80),
    request: stableId('pack', input.homebase),
    workspace: prd
      ? { homebase: input.homebase, instructionMode: 'file', instructionFile: 'PRD.md' }
      : { homebase: input.homebase, instructionMode: 'inline', instructionText: '# ' + input.product + ' brief\n\n' + input.brief },
  }) as string
  const p = host.pack(pack)
  await host.command('toolkitSettings', { pack, settings: { origin: previewOrigin, interactions: true, budget: 64, retention: 7 } })
  const members: string[] = []
  for (const m of input.crew) {
    const thread = await host.command('agent', {
      pack, name: m.name, role: m.role, avatar: m.name.slice(0, 1).toUpperCase(),
      binding: input.binding, request: stableId('agent', input.homebase, m.name),
    }) as string
    const member = p.one('select owner from threads where id=?', thread).owner
    if (input.recovery) setRecoveryPolicy(p, member, input.recovery)
    members.push(member)
  }
  const group = await host.command('group', { pack, members, title: ('Build ' + input.product).slice(0, 80), format: 'build', request: stableId('group', input.homebase) }) as string
  if (!p.rows("select 1 from events where thread=? and author=? limit 1", group, workshopAuthor).length)
    kickoffRound(p, group, kickoffText(input.product, input.crew, prd ? undefined : 'the approved brief in this Pack’s instructions, working in the existing homebase'), 'Mason (Workshop)')
  return { pack, group, members }
}
