import { createHash, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import type { SecretStore } from '../runtime/secrets.ts'
import { AgentMailError, agentMailClient, mailAddress, readMailInput, sendMailInput, sendMailResult, type AgentMailSettings } from '../runtime/agentmail.ts'

const scope = 'profile.agentmail'
const custody = 'a33e1a11-85da-4a2d-995e-2da2f2664001'
const identity = z.object({pack:z.uuid(),member:z.uuid()})
const apiKey = z.string().trim().min(12).max(1024).regex(/^am_[\x21-\x7e]+$/)

export function agentMailService(file: string, vault: () => SecretStore, request = fetch) {
  const db = new DatabaseSync(file)
  db.exec(`
    CREATE TABLE IF NOT EXISTS connection(singleton INTEGER PRIMARY KEY CHECK(singleton=1), ref TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS mailboxes(pack TEXT NOT NULL,member TEXT NOT NULL,inbox TEXT NOT NULL UNIQUE,
      can_send INTEGER NOT NULL,PRIMARY KEY(pack,member));
    CREATE TABLE IF NOT EXISTS deliveries(pack TEXT NOT NULL,member TEXT NOT NULL,root TEXT NOT NULL,
      fingerprint TEXT NOT NULL,result TEXT,PRIMARY KEY(pack,member,root,fingerprint));
  `)
  const current = () => db.prepare('select ref from connection where singleton=1').get()?.ref as string | undefined
  const credentials = (ref: string) => ({pack:custody,member:custody,ref})
  const clientFor = (ref: string) => agentMailClient(vault().open(credentials(ref),scope).value,request)
  const mailbox = (pack:string, member:string) => db.prepare(
    'select inbox,can_send from mailboxes where pack=? and member=?',
  ).get(pack,member) as {inbox:string;can_send:number} | undefined
  const assignmentsFor = (pack: string) => db.prepare(
    'select member,inbox,can_send from mailboxes where pack=? order by inbox',
  ).all(pack).map((row) => ({member:String(row.member),inbox:String(row.inbox),canSend:row.can_send===1}))
  type Inboxes = Awaited<ReturnType<ReturnType<typeof agentMailClient>['listInboxes']>>
  function settings(pack: string, result?: Inboxes): AgentMailSettings {
    return {
      connected: !!current(),
      assignments: assignmentsFor(pack),
      inboxes: result?.inboxes.map((row) => ({address:row.inbox_id.toLowerCase(),name:row.display_name ?? undefined})) ?? [],
      nextPageToken: result?.next_page_token ?? undefined,
    }
  }

  return {
    close: () => db.close(),
    async admin(args: Record<string, unknown>, signal: AbortSignal) {
      const pack = z.uuid().parse(args.pack)
      const ref = current()
      switch (args.action) {
        case 'status':
          return settings(pack)
        case 'list':
          if (!ref) return settings(pack)
          return settings(pack,await clientFor(ref).listInboxes(signal,z.string().max(1024).optional().parse(args.pageToken)))
        case 'connect': {
          const key = apiKey.parse(args.key)
          if (ref && vault().open(credentials(ref),scope).value === key) return settings(pack)
          if (ref) throw Error('Disconnect the existing AgentMail organization before connecting a different one.')
          const next = randomUUID()
          const inboxes = await agentMailClient(key,request).listInboxes(signal)
          signal.throwIfAborted()
          if (current() !== ref) throw Error('The connection changed. Open the latest settings and retry.')
          if (!vault().seal({...credentials(next),scope},key)) throw Error('Could not save AgentMail credential.')
          db.exec('BEGIN')
          try {
            // A new organization key needs fresh mailbox assignments from its own inventory.
            db.prepare('delete from mailboxes').run()
            db.prepare('insert into connection values(1,?) on conflict(singleton) do update set ref=excluded.ref').run(next)
            db.exec('COMMIT')
          } catch (error) {
            db.exec('ROLLBACK')
            throw error
          }
          return settings(pack,inboxes)
        }
        case 'disconnect':
          db.exec('BEGIN')
          try {
            db.prepare('delete from mailboxes').run()
            db.prepare('delete from connection').run()
            db.exec('COMMIT')
          } catch (error) {
            db.exec('ROLLBACK')
            throw error
          }
          return settings(pack)
        case 'assign': {
          const {member} = identity.parse(args)
          const inbox = mailAddress.nullable().parse(args.inbox)?.toLowerCase() ?? null
          if (inbox === null) {
            db.prepare('delete from mailboxes where pack=? and member=?').run(pack,member)
            return settings(pack)
          }
          if (!ref) throw Error('Connect AgentMail first.')
          const canSend = z.boolean().parse(args.canSend)
          const seen = new Set<string>()
          let cursor: string | undefined
          let found = false
          do {
            const page = await clientFor(ref).listInboxes(signal,cursor)
            found = page.inboxes.some((item) => item.inbox_id.toLowerCase() === inbox)
            cursor = page.next_page_token ?? undefined
            if (found || !cursor || seen.has(cursor)) break
            seen.add(cursor)
          } while (seen.size < 100)
          if (!found) throw Error('The connected AgentMail organization did not list this inbox.')
          signal.throwIfAborted()
          if (current() !== ref) throw Error('The connection changed. Open the latest settings and retry.')
          if (db.prepare('select 1 from mailboxes where inbox=? and (pack!=? or member!=?)').get(inbox,pack,member))
            throw Error('That inbox is already assigned to an agent.')
          db.prepare(`insert into mailboxes values(?,?,?,?) on conflict(pack,member)
            do update set inbox=excluded.inbox, can_send=excluded.can_send`).run(pack,member,inbox,Number(canSend))
          return settings(pack)
        }
        default:
          throw Error('Unknown AgentMail settings operation.')
      }
    },
    async use(args: Record<string, unknown>, signal: AbortSignal) {
      const {pack,member} = identity.parse(args)
      const ref = current()
      const assigned = mailbox(pack,member)
      if (!ref || !assigned) return {failure:'setup_required',message:'Assign this agent an inbox in AgentMail settings.'}
      const client = clientFor(ref)
      if (args.action === 'read') {
        const data = await client.read(assigned.inbox,readMailInput.parse(args.input),signal)
        if (current() !== ref || mailbox(pack,member)?.inbox !== assigned.inbox)
          return {failure:'denied',message:'The AgentMail inbox assignment changed.'}
        return {inbox:assigned.inbox,data}
      }
      if (args.action !== 'send' || !assigned.can_send)
        return {failure:'denied',message:'This inbox has read access. Enable sending in AgentMail settings.'}
      const input = sendMailInput.parse(args.input)
      const root = z.string().min(1).max(160).parse(args.root)
      const fingerprint = createHash('sha256').update(JSON.stringify([assigned.inbox,input])).digest('hex')
      const binding = [pack,member,root,fingerprint] as const
      signal.throwIfAborted()
      const claimed = db.prepare('insert or ignore into deliveries values(?,?,?,?,NULL)').run(...binding)
      if (claimed.changes === 0) {
        const prior = db.prepare('select result from deliveries where pack=? and member=? and root=? and fingerprint=?').get(...binding)
        return prior?.result
          ? {inbox:assigned.inbox,data:sendMailResult.parse(JSON.parse(String(prior.result)))}
          : {failure:'unknown',message:'AgentMail may have sent this email. Check Sent mail before requesting another send.'}
      }
      try {
        const receipt = await client.send(assigned.inbox,input,signal)
        db.prepare('update deliveries set result=? where pack=? and member=? and root=? and fingerprint=?').run(JSON.stringify(receipt),...binding)
        return {inbox:assigned.inbox,data:receipt}
      } catch (error) {
        if (error instanceof AgentMailError && [400,401,403,404,415,422,429].includes(error.status)) {
          db.prepare('delete from deliveries where pack=? and member=? and root=? and fingerprint=?').run(...binding)
          return {failure:'failed',message:error.message}
        }
        return {failure:'unknown',message:'AgentMail did not confirm delivery. Check Sent mail before requesting another send.'}
      }
    },
  }
}
