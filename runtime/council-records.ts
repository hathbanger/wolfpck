import { isWorkshopEngineer } from './conversation-profile.ts'
import { councilSittings } from './council.ts'
import { hearingDocket } from './council-hearing.ts'
import type { Pack } from './store.ts'
import { deny, KitError, scrub, type Principal, type Row } from './toolkit/contracts.ts'
import { workshopOf, workshopPack } from './workshop/workspace.ts'

const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
const packName = (p: Pack): string => p.one('select name from pack').name

function mentionsPack(message: string, name: string) {
  const escaped = normalize(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp('(?<![\\p{L}\\p{N}_])' + escaped + '(?![\\p{L}\\p{N}_])', 'u').test(normalize(message))
}

function sourcePack(p: Pack, c: Principal, requested?: string) {
  if (!requested || normalize(requested) === normalize(packName(p)) || requested === p.id) return p
  if (workshopOf(p) !== p || !isWorkshopEngineer(p, c.member)) deny()
  const input = p.rows(
    `select json_extract(e.body,'$.text') text
      from events e join tasks t on t.id=e.task and t.thread=e.thread
      where t.root=? and e.thread=? and t.parent is null and e.author='owner' and e.kind='text'
      order by e.rowid desc limit 1`, c.root, c.session,
  )[0]?.text
  if (typeof input !== 'string' || !mentionsPack(input, requested))
    throw new KitError('denied', 'The owner needs to name the Pack in this request.')

  const candidates = p.rows('select pack from dexter_sources').flatMap(({ pack }) => {
    const match = workshopPack(p, pack)
    return match && (requested === match.id || normalize(requested) === normalize(packName(match))) ? [match] : []
  })
  if (candidates.length > 1)
    throw new KitError('failed', 'More than one subscribed Pack has that name. Ask for the Pack ID.')
  const source = candidates[0]
  if (!source || source.rows("select 1 from kit_disabled where tool='council.records'").length)
    throw new KitError('denied', 'Council records are unavailable for that Pack. Check its Workshop subscription and tool settings.')
  return source
}

export function readCouncilRecords(p: Pack, c: Principal, a: Row) {
  const source = sourcePack(p, c, a.pack)
  const pack = scrub(packName(source))
  const sittings = councilSittings(source,'all')
  const hearings = source.rows(
    `select h.id,h.council,h.name,h.state,h.opened,h.closed from council_hearings h
      join active_threads t on t.id=h.council order by h.opened desc,h.rowid desc`,
  )
  const groups = new Map<string, { name: string; sessions: number }>()
  for (const sitting of sittings) {
    const previous = groups.get(sitting.series)
    groups.set(sitting.series, { name: sitting.name, sessions: (previous?.sessions ?? 0) + 1 })
  }
  const seriesBySitting = new Map(sittings.map((sitting) => [sitting.id, sitting.series]))
  const matching = [...groups].filter(([id, group]) => !a.council || id === a.council ||
    id === seriesBySitting.get(a.council) || normalize(group.name) === normalize(a.council))
  const selected = a.hearing
    ? hearings.find((hearing) => hearing.id === a.hearing && matching.some(([id]) => id === seriesBySitting.get(hearing.council)))
    : matching.length === 1 && a.council
      ? hearings.find((hearing) => seriesBySitting.get(hearing.council) === matching[0][0])
      : undefined

  if (a.hearing && !selected) throw new KitError('failed', 'That hearing was not found in the selected council or Pack.')
  if (!selected) {
    if (a.item) throw new KitError('failed', 'Select one council or hearing to read a docket item.')
    if (a.council && matching.length === 1) return { pack, council: scrub(matching[0][1].name), hearing: null }
    return {
      pack,
      councils: (matching.length ? matching : [...groups]).map(([id, group]) => ({
        id, name: scrub(group.name), sessions: group.sessions,
        latestHearing: hearings.find((hearing) => seriesBySitting.get(hearing.council) === id)?.id ?? null,
      })).slice(0, 50),
    }
  }

  const items = hearingDocket(source, selected.id, a.item).map(d => ({
    n: d.n, kind: d.kind, owner: d.ownerName ? scrub(d.ownerName) : null, title: scrub(d.title),
    answered: d.answer !== null,
    ruling: d.ruling, reason: d.reason === null ? null : scrub(d.reason),
    ...(a.item ? { detail: scrub(d.detail), answer: d.answer === null ? null : scrub(d.answer) } : {}),
  }))
  if (a.item && !items.length) throw new KitError('failed', 'That docket item was not found in this hearing.')
  return {
    pack, council: scrub(groups.get(seriesBySitting.get(selected.council)!)!.name),
    hearing: { id: selected.id, name: scrub(selected.name), state: selected.state, opened: selected.opened, closed: selected.closed },
    items,
  }
}
