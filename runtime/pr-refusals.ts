import { existsSync } from 'node:fs'
import type { Pack } from './store.ts'
import type { PrAction } from './pr-next.ts'
import { storedWorkspace } from './pack-config.ts'
import { toolGrantDenial } from './toolkit/access.ts'

export type PressFix =
  { kind: 'allow'; agent: string; switches: { resource: string; member?: string }[] } | { kind: 'homebase' }
export type PressRefusal = { reason: string; fix?: PressFix }

const needs: Partial<Record<PrAction, string[]>> = {
  fix: ['github.watch'],
  retry: ['github.watch'],
  override: ['github.watch'],
  merge: ['github.watch', 'github.pull_request'],
  approve_run: ['github.watch', 'github.issue_update'],
}
const ability: Record<string, string> = {
  'github.watch': 'follow pull requests',
  'github.pull_request': 'change or merge pull requests',
  'github.issue_update': 'approve runs and reply on GitHub',
}
const listed = (items: string[]) => items.join(' or ')

/** Says why a press was refused from what is switched off or missing now, and what one more press can put right. */
export function explainRefusal(p: Pack, watch: string, action: PrAction, error: unknown): PressRefusal {
  const w = p.rows(
    'select w.member,w.resources,a.name from github_watches w join agents a on a.id=w.member where w.id=?',
    watch,
  )[0]
  const tools = needs[action] ?? []
  if (w) {
    const packOff = tools.filter((tool) => toolGrantDenial(p, tool, []))
    const agentOff = tools.filter(
      (tool) => p.rows('select 1 from kit_denials where member=? and resource=?', w.member, tool).length,
    )
    const sources: string[] = tools.length
      ? JSON.parse(w.resources).filter(
          (id: string) => p.rows('select 1 from kit_denials where member=? and resource=?', w.member, id).length,
        )
      : []
    const switches = [
      ...packOff.map((resource) => ({ resource })),
      ...[...agentOff, ...sources].map((resource) => ({ resource, member: w.member as string })),
    ]
    if (switches.length) {
      const blocked = [
        ...agentOff.map((tool) => ability[tool]),
        ...(sources.length ? ['read this project’s files'] : []),
      ]
      const reason = blocked.length
        ? `${w.name} isn’t allowed to ${listed(blocked)} yet`
        : `No agent in this Pack is allowed to ${listed(packOff.map((tool) => ability[tool]))} yet`
      return { reason, fix: { kind: 'allow', agent: w.name, switches } }
    }
  }
  if (action === 'approve_run') {
    const { homebase } = storedWorkspace(p)
    if (!homebase)
      return {
        reason: 'This Pack has no project folder yet, so it can’t reach the repository',
        fix: { kind: 'homebase' },
      }
    if (!existsSync(homebase))
      return { reason: 'This Pack’s project folder can’t be found on this Mac', fix: { kind: 'homebase' } }
  }
  return { reason: error instanceof Error ? error.message : String(error) }
}

/** Runs a press and returns a refusal the screen can act on instead of throwing it. */
export async function explained<T>(p: Pack, watch: string, action: PrAction, press: () => T | Promise<T>) {
  try {
    return { result: await press() }
  } catch (error) {
    return { refused: explainRefusal(p, watch, action, error) }
  }
}
