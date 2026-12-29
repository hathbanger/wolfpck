import { z } from 'zod'
import type { Pack } from './store.ts'

const entry = z.object({ key: z.string().max(180), value: z.string().nullable() })
const uuid = '[a-f0-9-]{36}'
const draftKey = new RegExp('^(?:draft|draft-tags|draft-no-preview):(' + uuid + ')$')
const builderKey = new RegExp('^pack-builder-brief:(' + uuid + ')$')
const reactionKey = new RegExp('^message-reaction/(' + uuid + ')/(' + uuid + ')/(' + uuid + ')$')
const intentKey = new RegExp('^model\\.intent:(' + uuid + '):(' + uuid + ')$')

function belongsToPack(p: Pack, key: string) {
  if (key === 'knowledge-draft:' + p.id) return true
  const reaction = reactionKey.exec(key)
  if (reaction) return reaction[1] === p.id &&
    !!p.rows("select 1 from events where id=? and thread=? and kind='text'", reaction[3], reaction[2]).length
  const intent = intentKey.exec(key)
  if (intent && intent[1] !== p.id) return false
  const thread = intent?.[2] ?? draftKey.exec(key)?.[1]
  if (thread) return !!p.rows('select 1 from threads where id=?', thread).length
  const revision = builderKey.exec(key)?.[1]
  return !!revision && !!p.rows('select 1 from team_audit where revision=?', revision).length
}

export function ownerInputState(p: Pack) {
  return {
    values: Object.fromEntries(p.rows('select key,value from owner_inputs').map(r => [r.key, r.value])),
    builderRevision: p.rows('select revision from team_audit')[0]?.revision,
  }
}

export function saveOwnerInput(p: Pack, input: unknown) {
  const { key, value } = entry.parse(input)
  if (value === null || value === '') {
    p.run('delete from owner_inputs where key=?', key)
    return
  }
  if (!belongsToPack(p, key)) throw Error('This draft or message belongs to a different or expired conversation.')
  p.run('insert into owner_inputs values(?,?) on conflict(key) do update set value=excluded.value', key, value)
}

export function importOwnerInputs(p: Pack, input: unknown) {
  const entries = z.array(entry).max(100).parse(input)
  return p.tx(() => {
    const imported: string[] = []
    for (const { key, value } of entries) {
      if (value === null || !belongsToPack(p, key)) continue
      p.run('insert or ignore into owner_inputs values(?,?)', key, value)
      imported.push(key)
    }
    return imported
  })
}
