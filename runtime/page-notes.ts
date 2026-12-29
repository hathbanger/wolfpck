import { z } from 'zod'
import type { Pack } from './store.ts'
import { scrub } from './credential-redaction.ts'
import { digest, pageRevision } from './page-identity.ts'
import type { PageBody } from './page-schema.ts'

const key = { scope: z.string().regex(/^[a-f0-9]{64}$/), id: z.uuid(), version: z.int().nonnegative() }
const save = z.strictObject({
  action: z.literal('saveNote'),
  ...key,
  start: z.int().nonnegative(),
  quote: z
    .string()
    .min(1)
    .max(1200)
    .refine((text) => !!text.trim()),
  tags: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(30)
        .regex(/^[^,\n\r]+$/),
    )
    .max(6),
  comment: z.string().trim().max(1800),
})
const remove = z.strictObject({ action: z.literal('deleteNote'), ...key })
export const noteActions = [save, remove] as const
type Change = z.infer<typeof save> | z.infer<typeof remove>

// Scope private notes to the account and document, independent of which
// wolf currently answers questions or whether the link preview is visible.
export function pageNotes(p: Pack, page: string, reader: string, body: PageBody, change?: Change) {
  const scope = digest(reader, pageRevision(body, ''))
  if (change) {
    if (change.scope !== scope) throw Error('Page or reader changed')
    p.tx(() => {
      const args = [page, scope, change.id]
      const prev = p.rows('select * from page_notes where page=? and scope=? and id=?', ...args)[0]
      if (change.action === 'deleteNote') {
        if (!prev) return
        if (prev.version !== change.version) throw Error('Note changed')
        p.run('delete from page_notes where page=? and scope=? and id=?', ...args)
        return
      }
      const { start, quote, comment, version } = change
      const tags = JSON.stringify(change.tags)
      if ([quote, comment, ...change.tags].some((text) => scrub(text) !== text)) throw Error('Cannot save this note')
      if (prev) {
        if (prev.start !== start || prev.quote !== quote) throw Error('Passage changed')
        if (prev.version === version + 1 && prev.tags === tags && prev.comment === comment) return
        if (prev.version !== version) throw Error('Note changed')
        p.run(
          'update page_notes set tags=?, comment=?, version=version+1 where page=? and scope=? and id=?',
          tags,
          comment,
          ...args,
        )
        return
      }
      if (version || p.one('select count(*) n from page_notes where page=? and scope=?', page, scope).n >= 100)
        throw Error('Note unavailable')
      p.run(
        'insert into page_notes(page,scope,id,start,quote,tags,comment,version) values(?,?,?,?,?,?,?,1)',
        ...args,
        start,
        quote,
        tags,
        comment,
      )
    })
  }
  const items = p
    .rows(
      'select id,start,quote,tags,comment,version from page_notes where page=? and scope=? order by start,rowid',
      page,
      scope,
    )
    .map((row) => ({ ...row, tags: JSON.parse(row.tags) as string[] }))
  return { scope, items }
}
