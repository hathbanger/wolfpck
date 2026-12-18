import { createHash, randomUUID } from 'node:crypto'
import type { Pack } from '../store.ts'
import { deny, scrub, KitError, type Row, type Principal } from './contracts.ts'
export function memory(
  p: Pack,
  c: Principal,
  tool: string,
  a: Row,
  id: string,
  token?: string,
) {
  const visible = "(m.visibility='shared' or (m.author=? and ?=1))",
    args = [c.member, Number(c.privateAccess)]
  if (tool === 'memory.search') {
    if (a.version && !a.id) throw new KitError('failed','Select a memory to read a specific version.')
    const allowed = " and not exists(select 1 from kit_denials d where d.member in(select value from json_each(?)) and d.resource='memory/'||m.id)"
    const query = '%' + (a.query ?? '').replace(/[\\%_]/g, '\\$&') + '%'
    return p
      .rows(
        'select m.id,m.author,m.visibility,v.* from kit_memory m join kit_versions v on v.memory=m.id where ' +
          visible + allowed +
          " and (? or v.version=m.head) and (? is null or v.version=?) and (? is not null or v.state='active') and (? is null or m.id=?) and (? is null or m.visibility=?) and (v.title like ? escape '\\' or v.body like ? escape '\\') order by v.at desc,v.version desc limit 10 offset ?",
        ...args,
        JSON.stringify(c.audience),
        Number(!!a.id && (a.history === true || !!a.version)),
        a.version ?? null, a.version ?? null,
        a.id ?? null,
        a.id ?? null,
        a.id ?? null,
        a.visibility ?? null,
        a.visibility ?? null,
        query,
        query,
        a.offset ?? 0,
      )
      .map((r) => ({ ...r, body: r.body.slice(0, a.id ? 6000 : 650) }))
  }
  if (
    [a.title, a.body].some(
      (value) => typeof value === 'string' && scrub(value) !== value,
    )
  )
    throw new KitError('denied', 'Use the Secure Vault for credentials.')
  const fingerprint = createHash('sha256')
    .update(JSON.stringify(a))
    .digest('hex')
  return p.tx(() => {
    if (token) {
      const receipt = p.rows(
        'select * from kit_receipts where member=? and session=? and root=? and token=?',
        c.member,
        c.session,
        c.root,
        token,
      )[0]
      if (receipt) {
        if (receipt.fingerprint !== fingerprint || receipt.kind !== tool)
          throw new KitError(
            'conflict',
            'The request reference already identifies a different write.',
          )
        return JSON.parse(receipt.result)
      }
    }
    let key = a.id ?? randomUUID(),
      v = 1,
      title = a.title,
      body = a.body,
      kind = a.kind,
      state = 'active'
    if (tool === 'memory.write') {
      if (a.visibility === 'private' && !c.privateAccess) deny()
      p.run(
        'insert into kit_memory values(?,?,?,1)',
        key,
        c.member,
        a.visibility,
      )
    } else {
      const m = p.rows(
        'select m.*,v.title,v.body,v.kind,v.state from kit_memory m join kit_versions v on m.id=v.memory and v.version=m.head where m.id=? and ' +
          visible,
        key,
        ...args,
      )[0]
      if (!m) deny()
      if (a.version !== m.head)
        throw new KitError(
          'conflict',
          'This memory has a newer version. Read it before saving.',
        )
      if (a.action === 'promote') {
        if (m.visibility !== 'private' || m.author !== c.member) deny()
        // Copy only the selected revision. Earlier private versions stay private.
        key = randomUUID()
        p.run("insert into kit_memory values(?,?,'shared',1)", key, c.member)
      } else {
        v = m.head + 1
        p.run(
          'update kit_memory set head=? where id=? and head=?',
          v,
          key,
          a.version,
        )
      }
      if (['correct', 'supersede'].includes(a.action) && !a.title && !a.body)
        throw new KitError('failed', 'Provide a corrected title or text.')
      title = a.title ?? m.title
      body = a.body ?? m.body
      kind = m.kind
      state = a.action === 'archive' ? 'archived' : 'active'
    }
    const result = { id: key, version: v, state, change: a.action ?? 'created' }
    p.run(
      'insert into kit_versions values(?,?,?,?,?,?,?,?,?,?)',
      key,
      v,
      c.member,
      kind,
      title,
      body,
      state,
      id,
      Date.now(),
      result.change,
    )
    if (token)
      p.run(
        'insert into kit_receipts values(?,?,?,?,?,?,?)',
        c.member,
        c.session,
        c.root,
        token,
        fingerprint,
        tool,
        JSON.stringify(result),
      )
    return result
  })
}
