import { randomUUID } from 'node:crypto'
import { packAlphaContacts } from './command-center-home.ts'
import type { Pack } from './store.ts'
import { toolLabels } from './tool-labels.ts'
import { openToolAccess, toolGrantDenial } from './toolkit/access.ts'
import { KitError, packTools, type Principal } from './toolkit/contracts.ts'
import { isPluginRead } from './workshop/permission-routes.ts'

export type ClosedSetting = { resource: string; member?: string }
type SavedSetting = ClosedSetting & { epoch: number }

const settingKey = (setting: ClosedSetting) => JSON.stringify([setting.resource, setting.member ?? null])
const count = (n: number) => `${n} ${n === 1 ? 'setting' : 'settings'}`

// Closing a tool raises its epoch, so a card made before the owner closed it cannot open it again.
function settingEpoch(p: Pack, { resource, member }: ClosedSetting): number {
  return Number(
    p.one(
      'select coalesce(max(epoch),0) n from kit_epoch where resource=? and (? is null or member=?)',
      resource,
      member ?? null,
      member ?? null,
    ).n,
  )
}

/** Every tool the owner can switch back on: the ones off for the whole Pack, then the ones off for one agent. */
export function closedSettings(p: Pack): ClosedSetting[] {
  const tools = new Set<string>(
    packTools(p)
      .map(([id]) => id)
      .filter((id) => !isPluginRead(id)),
  )
  const pack = p.rows('select tool resource from kit_disabled order by tool')
  const members = p.rows(`select d.resource,d.member from kit_denials d join active_agents a on a.id=d.member
    where a.id in (select id from roster_agents) order by d.resource,a.name`)
  return [
    ...pack.map(({ resource }) => ({ resource: String(resource) })),
    ...members.map(({ resource, member }) => ({ resource: String(resource), member: String(member) })),
  ].filter(({ resource }) => tools.has(resource))
}

function describe(p: Pack, settings: ClosedSetting[]) {
  const names = new Map(p.rows('select id,name from active_agents').map(({ id, name }) => [String(id), String(name)]))
  const audiences = new Map<string, string[]>()
  for (const { resource, member } of settings)
    audiences.set(resource, [...(audiences.get(resource) ?? []), member ? (names.get(member) ?? member) : 'everyone'])
  return [...audiences].map(([resource, audience]) => {
    const label = toolLabels[resource]
    return `- ${label ? `**${label}** (${resource})` : `**${resource}**`}: ${audience.join(', ')}`
  })
}

export function proposeAccess(p: Pack, c: Principal, input: { settings?: { tool: string; agent?: string }[] }) {
  return p.tx(() => {
    c.guard()
    const alpha = packAlphaContacts(p).alpha
    if (!c.packCapacityAlpha || !c.ownerPeople || alpha?.member !== c.member || alpha.thread !== c.session)
      throw new KitError('denied', 'Ask the current Alpha in their personal owner chat.')
    const closed = closedSettings(p)
    const chosen = (input.settings ?? []).map(({ tool, agent }) => {
      const matches = agent
        ? p.rows('select id from active_agents where id=? or name=? collate nocase', agent, agent)
        : []
      if (agent && matches.length !== 1) throw new KitError('failed', `Choose ${agent} by exact name or ID.`)
      return { resource: tool, ...(agent && { member: String(matches[0].id) }) }
    })
    const wanted = new Set(chosen.map(settingKey))
    const settings = input.settings ? closed.filter((setting) => wanted.has(settingKey(setting))) : closed
    const open = chosen.filter((setting) => !closed.some((other) => settingKey(other) === settingKey(setting)))
    const alreadyOpen = open.map(({ resource }) => resource)
    if (!settings.length) return { settings: [], alreadyOpen }
    const task = String(p.one('select task from segments where id=? and thread=?', c.run, c.session).task)
    const saved = settings.map((setting) => ({ ...setting, epoch: settingEpoch(p, setting) }))
    const code = randomUUID().slice(0, 8)
    p.run('delete from access_proposals where task=? and opened is null', task)
    p.run(
      'insert into access_proposals(code,task,alpha,thread,settings,created) values(?,?,?,?,?,?)',
      code,
      task,
      c.member,
      c.session,
      JSON.stringify(saved),
      Date.now(),
    )
    return { settings: describe(p, settings), alreadyOpen }
  })
}

// Render the exact stored settings beside the button. The model cannot change what the owner approves.
export function accessPreview(p: Pack, task: string, reply: string) {
  const draft = p.rows('select code,settings from access_proposals where task=? and opened is null', task)[0]
  if (!draft) return
  const settings: SavedSetting[] = JSON.parse(draft.settings)
  const label = settings.length === 1 ? 'Open it and continue' : `Open all ${settings.length} and continue`
  const command = `${label} · ${draft.code}`
  return {
    text: [reply.trim(), '', `${count(settings.length)} to open:`, '', ...describe(p, settings)].join('\n').trim(),
    replyOptions: [command],
    replyLabels: { [command]: label },
  }
}

export const accessApproval = /^open (?:it|all \d+) and continue · ([a-f0-9]{8})$/i

/** Runs in the message transaction. The owner's message then continues the conversation as usual. */
export function openAccess(p: Pack, thread: string, code: string) {
  const draft = p.rows(
    `select d.* from access_proposals d join tasks t on t.id=d.task join roots r on r.id=t.root
      where d.code=? and d.thread=? and t.state in ('completed','blocked') and r.cancelled=0`,
    code.toLowerCase(),
    thread,
  )[0]
  const alpha = packAlphaContacts(p).alpha
  if (
    !draft ||
    alpha?.thread !== thread ||
    alpha.member !== draft.alpha ||
    toolGrantDenial(p, 'team.access', [alpha.member])
  )
    throw Error('Open an available access card in the current Alpha’s personal chat.')
  if (draft.opened) return
  if (Date.now() - draft.created > 7 * 86400000) throw Error('This card expired. Ask the Alpha for a fresh one.')
  const settings: SavedSetting[] = JSON.parse(draft.settings)
  if (settings.some((setting) => settingEpoch(p, setting) !== setting.epoch))
    throw Error('Access changed after this card was made. Ask the Alpha for a fresh one.')
  for (const { resource, member } of settings) openToolAccess(p, resource, member)
  p.run('update kit_settings set revision=revision+1')
  p.run('update access_proposals set opened=? where code=?', Date.now(), draft.code)
  return `${count(settings.length)} opened. ${alpha.name} is picking the work back up.`
}

export const accessGuidance =
  '\nWhen tools are switched off in this Pack and the owner wants them on, or the work needs them, use team.access once. It shows the owner one card with one button, and their tap opens everything listed and continues this chat. Do not send the owner Open routes commands, one button per setting, or a message to forward to someone else for these.'
