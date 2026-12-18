import { createHash } from 'node:crypto'
import { z } from 'zod'
import { chiefChat } from './command-center.ts'
import type { Pack } from './store.ts'
import { uploadLimits } from './upload-types.ts'

type Destination = {
  pack: string; packName: string; thread: string; member: string; name: string
  color: string | null; glasses: string | null; packIcon: string | null; chief: boolean
}

export function iosShareCatalog(packs: readonly Pack[], center?: Pack): Destination[] {
  const destinations: Destination[] = []
  const identity = chiefChat(center)
  if (center && identity) {
    const member = center.rows('select name,color,glasses from active_agents where id=?', identity.member)[0]
    if (member) {
      const pack = center.one('select name,icon from pack')
      destinations.push({ pack: center.id, packName: pack.name, packIcon: pack.icon,
        thread: identity.thread, member: identity.member, name: member.name,
        color: member.color, glasses: member.glasses, chief: true })
    }
  }
  for (const project of packs) {
    const pack = project.one('select name,icon from pack')
    const owners = new Set<string>()
    for (const agent of project.rows(`select h.id thread,a.id member,a.name,a.color,a.glasses
      from threads h join active_agents a on a.id=h.owner join app_threads t on t.id=h.id
      where h.peer is null and not exists(select 1 from groups g where g.id=h.id)
      and not exists(select 1 from councils c where c.id=h.id) order by h.rowid`)) {
      if (owners.has(agent.member)) continue
      owners.add(agent.member)
      destinations.push({ pack: project.id, packName: pack.name, packIcon: pack.icon,
        thread: agent.thread, member: agent.member, name: agent.name,
        color: agent.color, glasses: agent.glasses, chief: false })
    }
  }
  return destinations
}

const input = z.strictObject({
  device: z.uuid(), pack: z.uuid(), thread: z.uuid(), member: z.uuid(), key: z.uuid(), text: z.string().trim().max(16000),
  files: z.array(z.strictObject({ name: z.string().max(160), bytes: z.string().max(Math.ceil(uploadLimits.each / 3) * 4) })).max(uploadLimits.count),
})

export function parseIOSShare(payload: unknown, device: string) {
  const share = input.safeParse(payload)
  if (!share.success || share.data.device !== device) throw Error('This share contains an invalid conversation, message or attachment.')
  const { pack, thread, member, key, text, files } = share.data
  if (!text && !files.length) throw Error('Share some text, a link, or an attachment.')
  const ids = [device, pack, thread, member, key].map(id => id.toLowerCase())
  const digest = createHash('sha256').update('wolfpack-ios-share:' + ids.join(':')).digest()
  digest[6] = (digest[6] & 15) | 0x80
  digest[8] = (digest[8] & 63) | 0x80
  const hex = digest.subarray(0, 16).toString('hex')
  const receiptKey = [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
  return { pack, thread, member, text, files, key: receiptKey }
}
