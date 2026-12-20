import type { Pack } from '../store.ts'
import type { Row } from '../toolkit/contracts.ts'
import { log, releaseSkill, stageSkill, inspectVersion } from './skills.ts'
import { harnessHabits } from '../learned-rules.ts'

const day = 86400000
export const garden = {
  idleDays: 10,
  slipMinRuns: 5,
  slipShare: 0.3,
  promoteApplied: 8,
  promoteTasks: 3,
  promoteFailShare: 0.1,
  globalApplied: 15,
  globalAgents: 3,
  everyMs: 60 * 60000,
}

type Stat = { scope: string; owner: string; name: string; version: number; generation: number; created: number; uses: number; applied: number; failed: number; judged: number; tasks: number; agents: number }

export function skillStats(w: Pack): Stat[] {
  return w.rows(`select h.scope, h.owner, h.name, h.version, h.generation, v.created,
      (select count(*) from skill_uses u where u.scope=h.scope and u.owner=h.owner and u.name=h.name) uses,
      (select count(*) from skill_uses u where u.scope=h.scope and u.owner=h.owner and u.name=h.name and u.version=h.version and u.outcome='applied') applied,
      (select count(*) from skill_uses u where u.scope=h.scope and u.owner=h.owner and u.name=h.name and u.version=h.version and u.outcome='failed') failed,
      (select count(*) from skill_uses u where u.scope=h.scope and u.owner=h.owner and u.name=h.name and u.version=h.version and u.outcome in ('applied','failed')) judged,
      (select count(distinct u.task) from skill_uses u where u.scope=h.scope and u.owner=h.owner and u.name=h.name and u.version=h.version and u.outcome='applied') tasks,
      (select count(distinct u.pack||'/'||u.agent) from skill_uses u where u.scope=h.scope and u.owner=h.owner and u.name=h.name and u.version=h.version and u.outcome='applied') agents
    from skill_heads h join skill_versions v using(scope,owner,name,version)
    where h.status='active'`).map((r: Row) => ({
    scope: String(r.scope), owner: String(r.owner), name: String(r.name), version: Number(r.version), generation: Number(r.generation),
    created: Number(r.created), uses: Number(r.uses), applied: Number(r.applied), failed: Number(r.failed), judged: Number(r.judged),
    tasks: Number(r.tasks), agents: Number(r.agents),
  }))
}

const packOf = (s: Stat) => s.scope === 'global' ? '' : s.owner.split('/')[0]

export type GardenAction = { action: 'retired' | 'slipped' | 'promoted' | 'folded'; scope: string; owner: string; name: string; to?: string; detail: string }

export function planGarden(w: Pack, autopilot: Set<string>, now = Date.now()): GardenAction[] {
  const stats = skillStats(w)
  const out: GardenAction[] = []
  const active = new Set(stats.map(s => `${s.scope}|${s.owner}|${s.name}`))
  for (const s of stats) {
    if (s.scope === 'global' || !autopilot.has(packOf(s))) continue
    if (s.scope === 'agent' && harnessHabits.has(s.name)) {
      out.push({ action: 'folded', scope: s.scope, owner: s.owner, name: s.name, detail: 'Its lesson is now part of every agent’s instructions.' })
      continue
    }
    if (s.uses === 0 && now - s.created >= garden.idleDays * day) {
      out.push({ action: 'retired', scope: s.scope, owner: s.owner, name: s.name, detail: `No agent used it in ${Math.floor((now - s.created) / day)} days.` })
      continue
    }
    if (s.judged >= garden.slipMinRuns && s.failed / s.judged > garden.slipShare) {
      out.push({ action: 'slipped', scope: s.scope, owner: s.owner, name: s.name, detail: `Failed ${s.failed} of ${s.judged} recorded uses.` })
      continue
    }
    const proven = s.applied >= garden.promoteApplied && s.tasks >= garden.promoteTasks && s.failed / Math.max(1, s.judged) <= garden.promoteFailShare
    if (proven && s.scope === 'agent' && !active.has(`pack|${packOf(s)}|${s.name}`))
      out.push({ action: 'promoted', scope: s.scope, owner: s.owner, name: s.name, to: 'pack', detail: `Applied ${s.applied} times across ${s.tasks} tasks, so every agent in the Pack gets it.` })
    else if (proven && s.scope === 'pack' && s.applied >= garden.globalApplied && s.agents >= garden.globalAgents && !active.has(`global||${s.name}`))
      out.push({ action: 'promoted', scope: s.scope, owner: s.owner, name: s.name, to: 'global', detail: `Applied ${s.applied} times by ${s.agents} agents, so every Pack starts with it.` })
  }
  return out
}

export function applyGarden(w: Pack, actions: GardenAction[]) {
  for (const a of actions) w.tx(() => {
    const head = w.rows('select version, generation from skill_heads where scope=? and owner=? and name=? and status=?', a.scope, a.owner, a.name, 'active')[0]
    if (!head) return
    const key = { scope: a.scope, owner: a.owner, name: a.name, version: Number(head.version) }
    if (a.action === 'promoted') {
      const owner = a.to === 'global' ? '' : a.owner.split('/')[0]
      const staged = stageSkill(w, a.to!, owner, 'Workshop garden', inspectVersion(w, key).package)
      const target = w.one('select generation from skill_heads where scope=? and owner=? and name=?', staged.scope, staged.owner, staged.name)
      releaseSkill(w, staged, Number(target.generation), 'active')
    } else releaseSkill(w, key, Number(head.generation), 'disabled')
    log(w, 'garden-' + a.action, a.name, JSON.stringify(a))
  })
}

const last = new WeakMap<Pack, number>()
export function tendGarden(w: Pack, now = Date.now()) {
  if (now - (last.get(w) ?? 0) < garden.everyMs) return []
  last.set(w, now)
  const autopilot = new Set(w.rows('select pack from dexter_sources').map(r => String(r.pack)))
  const actions = planGarden(w, autopilot, now)
  applyGarden(w, actions)
  return actions
}

export function agentHabits(w: Pack, pack: string, member: string) {
  return w.rows(`select h.name, v.description, v.created from skill_heads h join skill_versions v using(scope,owner,name,version)
    where h.status='active' and h.scope='agent' and h.owner=? order by v.created desc`, pack + '/' + member)
    .map(r => ({ name: String(r.name), description: String(r.description), created: Number(r.created) }))
}

export function slippedHabits(w: Pack, pack: string, since: number) {
  return w.rows("select detail, at from improvement_log where kind='garden-slipped' and at>? order by id", since)
    .map(r => ({ ...JSON.parse(String(r.detail)) as GardenAction, at: Number(r.at) }))
    .filter(a => a.scope === 'agent' && a.owner.startsWith(pack + '/'))
}

export function foldHabits(w: Pack, pack: string, member: string, names: string[], session: string) {
  for (const name of names) w.tx(() => {
    const head = w.rows("select version, generation from skill_heads where scope='agent' and owner=? and name=? and status='active'", pack + '/' + member, name)[0]
    if (!head) return
    releaseSkill(w, { scope: 'agent', owner: pack + '/' + member, name, version: Number(head.version) }, Number(head.generation), 'disabled')
    log(w, 'garden-folded', name, JSON.stringify({ action: 'folded', scope: 'agent', owner: pack + '/' + member, name, session, detail: 'Folded into the agent’s notebook by therapy.' }))
  })
}
