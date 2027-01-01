import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { externalEvidenceUrl } from './toolkit/evidence-url.ts'
import { z } from 'zod'
import { storedWorkspace } from './pack-config.ts'
import { alphaProofAnchor } from './proof-source.ts'
import type { Pack } from './store.ts'
import {
  layout,
  liveBlock,
  liveBlocks,
  type LiveBlock,
  type LiveBlockView,
} from './live-message-blocks.ts'
import type { Row } from './toolkit/contracts.ts'

export const liveMessageSchema = `
  CREATE TABLE IF NOT EXISTS live_messages (
    id TEXT PRIMARY KEY REFERENCES events, thread TEXT NOT NULL REFERENCES threads,
    author TEXT NOT NULL REFERENCES agents, app TEXT NOT NULL, writer TEXT NOT NULL,
    source TEXT UNIQUE, anchor TEXT REFERENCES events, revision INTEGER NOT NULL,
    body TEXT NOT NULL, updated INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS live_message_revisions (
    seq INTEGER PRIMARY KEY, message TEXT NOT NULL REFERENCES live_messages,
    revision INTEGER NOT NULL, body TEXT NOT NULL, updated INTEGER NOT NULL,
    UNIQUE(message,revision)
  );
  CREATE TABLE IF NOT EXISTS live_message_requests (
    id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, message TEXT NOT NULL,
    revision INTEGER NOT NULL, FOREIGN KEY(message,revision) REFERENCES live_message_revisions(message,revision)
  );
  CREATE TABLE IF NOT EXISTS live_message_task_writes (
    message TEXT NOT NULL, revision INTEGER NOT NULL, task TEXT NOT NULL REFERENCES tasks,
    PRIMARY KEY(message,revision), FOREIGN KEY(message,revision) REFERENCES live_message_revisions(message,revision)
  );
  CREATE INDEX IF NOT EXISTS live_message_task_writes_task ON live_message_task_writes(task);
  CREATE TABLE IF NOT EXISTS live_message_actions (
    message TEXT NOT NULL REFERENCES live_messages, revision INTEGER NOT NULL,
    action TEXT NOT NULL, task TEXT REFERENCES tasks, PRIMARY KEY(message,revision,action)
  );
  CREATE TABLE IF NOT EXISTS live_message_layouts (
    author TEXT NOT NULL REFERENCES agents, name TEXT NOT NULL, layout TEXT NOT NULL,
    PRIMARY KEY(author,name)
  );`

const action = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('open_evidence'),
    id: z.string().min(1).max(48),
    label: z.string().min(1).max(70),
    url: z
      .string()
      .max(1000)
      .refine((url) => !!externalEvidenceUrl(url)),
  }),
  z.strictObject({
    kind: z.literal('refresh_source'),
    id: z.string().min(1).max(48),
    label: z.string().min(1).max(70),
    block: z.string().min(1).max(48),
  }),
  z.strictObject({
    kind: z.literal('open_chat'),
    id: z.string().min(1).max(48),
    label: z.string().min(1).max(70),
    thread: z.uuid(),
  }),
  z.strictObject({
    kind: z.literal('ask_agent'),
    id: z.string().min(1).max(48),
    label: z.string().min(1).max(70),
    thread: z.uuid(),
    instruction: z.string().trim().min(1).max(1600),
  }),
])
export const liveMessageBody = z
  .strictObject({
    title: z.string().trim().min(1).max(140),
    status: z.enum([
      'queued',
      'waiting',
      'working',
      'needs_input',
      'succeeded',
      'blocked',
      'stopped',
    ]),
    summary: z.string().trim().max(4000).optional(),
    details: z.string().max(16000).optional(),
    rows: z
      .array(
        z.strictObject({
          label: z.string().max(140),
          value: z.string().max(360),
        }),
      )
      .max(20)
      .optional(),
    blocks: liveBlocks.optional(),
    actions: z.array(action).max(8).optional(),
  })
  .superRefine((body, ctx) => {
    if (
      body.actions &&
      new Set(body.actions.map((item) => item.id)).size !== body.actions.length
    )
      ctx.addIssue({
        code: 'custom',
        path: ['actions'],
        message: 'Action IDs must be unique.',
      })
  })
export type LiveMessageBody = z.infer<typeof liveMessageBody>
export const liveMessageOperation = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('create'),
    requestId: z.uuid(),
    thread: z.uuid(),
    app: z.string().trim().min(1).max(60),
    body: liveMessageBody,
  }),
  z.strictObject({
    action: z.literal('update'),
    requestId: z.uuid(),
    id: z.uuid(),
    expectedRevision: z.number().int().positive(),
    body: liveMessageBody,
  }),
  z.strictObject({ action: z.literal('get'), id: z.uuid() }),
  z.strictObject({
    action: z.literal('changes'),
    after: z.number().int().nonnegative().optional(),
    thread: z.uuid().optional(),
  }),
])

const templateName = z.string().trim().min(1).max(60)
export const agentLiveMessageInput = z.strictObject({
  operation: z.discriminatedUnion('action', [
    z.strictObject({
      action: z.literal('create'),
      requestId: z.uuid(),
      body: liveMessageBody,
      template: templateName.optional(),
    }),
    z.strictObject({
      action: z.literal('update'),
      requestId: z.uuid(),
      id: z.uuid(),
      expectedRevision: z.number().int().positive(),
      body: liveMessageBody,
    }),
    z.strictObject({
      action: z.literal('update_block'),
      requestId: z.uuid(),
      id: z.uuid(),
      expectedRevision: z.number().int().positive(),
      block: liveBlock,
    }),
    z.strictObject({ action: z.literal('get'), id: z.uuid() }),
    z.strictObject({
      action: z.literal('save_layout'),
      id: z.uuid(),
      name: templateName,
    }),
    z.strictObject({ action: z.literal('get_layout'), name: templateName }),
  ]),
})

function view(row: Row) {
  return {
    protocol: 1,
    id: row.id,
    thread: row.thread,
    author: row.author,
    app: row.app,
    source: row.source,
    anchor: row.anchor,
    revision: row.revision,
    updated: row.updated,
    body: JSON.parse(row.body) as LiveMessageBody,
  }
}

function actionRevision(
  p: Pack,
  message: ReturnType<typeof view>,
  actionId: string,
) {
  const intent = (body: LiveMessageBody) => {
    const item = body.actions?.find((item) => item.id === actionId)
    if (item?.kind !== 'refresh_source') return JSON.stringify(item)
    const block = body.blocks
      ?.flatMap((b) => (b.kind === 'section' ? b.blocks : [b]))
      .find((b) => b.key === item.block)
    return JSON.stringify([item, block?.kind === 'source' && block.source])
  }
  const current = intent(message.body)
  let revision = message.revision
  for (const past of p.rows(
    'select revision,body from live_message_revisions where message=? and revision<=? order by revision desc',
    message.id,
    revision,
  )) {
    if (intent(JSON.parse(past.body)) !== current) break
    revision = past.revision
  }
  return revision
}

function project(
  p: Pack,
  row: Row,
  audience: string,
  members: readonly string[] = [],
) {
  const message = view(row)
  let currentAudience: string | undefined
  const audienceJson = () =>
    (currentAudience ??= JSON.stringify([
      ...new Set([
        ...members,
        row.author,
        ...p
          .rows(
            `select owner member from active_threads where id=?
      union select peer from active_threads where id=? and peer is not null
      union select j.value from groups g,json_each(g.members) j where g.id=?`,
            row.thread,
            row.thread,
            row.thread,
          )
          .map((r) => r.member),
      ]),
    ]))
  const map = (b: LiveBlock): LiveBlockView | undefined => {
    if (b.kind === 'section') {
      const blocks = b.blocks.flatMap((child) => map(child) ?? [])
      return blocks.length ? { ...b, blocks } : undefined
    }
    if (b.kind !== 'source') return b
    // The existing Pack MCP grant has no member/chat audience for bound data.
    if (audience === 'mcp') return
    const member = audience === 'desktop' ? row.author : audience
    const { kind, id } = b.source
    const source =
      kind === 'task'
        ? p.rows(
            `select t.state value from tasks t join active_threads h on h.id=t.thread
        where t.id=? and t.thread=? and t.owner=? and not context_expired(t.id)`,
            id,
            row.thread,
            member,
          )[0]
        : kind === 'audit'
          ? // Team Audit is an owner view; no report or homebase details are projected.
            audience === 'desktop' &&
            p.rows(
              `select state value,at verifiedAt from team_audit
            where revision=? and homebase=?`,
              id,
              storedWorkspace(p).homebase,
            )[0]
          : kind === 'app_task'
            ? // Only an installed app's task receipt, never its free-form result or state.
              p.rows(
                `select t.state value from app_requests r join app_installs i on i.app=r.app and i.version=r.version
            join tasks t on t.id=r.task join active_threads h on h.id=t.thread
            where r.app=? and r.id=? and r.thread=? and t.thread=r.thread and t.owner=? and i.enabled=1
            and not exists(select 1 from kit_disabled where tool='apps.invoke')
            and not exists(select 1 from kit_denials where member in(select value from json_each(?)) and resource='apps.invoke')`,
                b.source.app,
                id,
                row.thread,
                member,
                audienceJson(),
              )[0]
            : p.rows(
                `select json_extract(coalesce(l.snapshot,w.snapshot),'$.state') value,
          coalesce(l.observed,w.checked) verifiedAt,w.error is not null stale
        from github_watches w join active_threads h on h.id=w.thread
        left join watch_live l on l.watch=w.id and l.generation=w.generation and l.observed>w.checked
        where w.id=? and w.thread=? and w.member=?
        and not exists(select 1 from kit_disabled where tool in ('github.watch','github.issues'))
        and not exists(select 1 from kit_denials where member in(select value from json_each(?)) and (resource in ('github.watch','github.issues') or resource in (select value from json_each(w.resources))))
        and not exists(select 1 from json_each(w.resources) r where not exists(select 1 from kit_sources where id=r.value and (owner is null or (owner=w.member and json_array_length(?)=1))))`,
                id,
                row.thread,
                member,
                audienceJson(),
                audienceJson(),
              )[0]
    if (!source || typeof source.value !== 'string') return
    return {
      kind: 'source',
      key: b.key,
      label: b.label,
      value: source.value,
      verifiedAt: source.verifiedAt,
      stale: !!source.stale,
    }
  }
  const deliveries =
    audience === 'desktop' && row.writer === 'agent'
      ? p
          .rows(
            `select r.revision,r.action,t.state from live_message_actions r join tasks t on t.id=r.task
      join active_threads h on h.id=t.thread where r.message=? order by r.revision desc`,
            row.id,
          )
          .filter(
            (r) =>
              message.body.actions?.some(
                (item) => item.kind === 'ask_agent' && item.id === r.action,
              ) && r.revision === actionRevision(p, message, r.action),
          )
          .map(({ action, state }) => ({ action, state }))
      : []
  const { blocks: stored, ...body } = message.body
  const blocks = stored?.flatMap((block) => map(block) ?? [])
  if (body.actions?.some((item) => item.kind === 'refresh_source')) {
    const sources = blocks?.flatMap((block) =>
      block.kind === 'section' ? block.blocks : [block],
    )
    body.actions = body.actions.filter(
      (item) =>
        item.kind !== 'refresh_source' ||
        sources?.some(
          (block) => block.kind === 'source' && block.key === item.block,
        ),
    )
  }
  return {
    ...message,
    ...(row.writer === 'agent' && { stableActions: true }),
    ...(deliveries.length > 0 && { deliveries }),
    body: { ...body, ...(blocks && { blocks }) },
  }
}

function mcpView(p: Pack, row: Row) {
  const message = project(p, row, 'mcp')
  // The external Pack grant can publish cards. Summaries and results written
  // by ordinary private conversations remain inside the desktop chat.
  if (
    row.writer === 'native' &&
    row.app === 'Task' &&
    message.body.title !== 'Issue backlog'
  ) {
    const { status, rows } = message.body
    return { ...message, body: { title: 'Wolfpack task', status, rows } }
  }
  return message
}

const access = `select m.* from live_messages m join active_threads h on h.id=m.thread
  where not exists(select 1 from hidden_messages d where d.event=m.id)`
export function liveMessageView(p: Pack, ids?: string[], since: Record<string, number> | null = {}) {
  const rows = ids && since === null
    ? p.rows(access + ' and m.id in (select value from json_each(?)) order by m.rowid', JSON.stringify(ids))
    : ids
    ? p.rows(access + ' and (m.id in (select value from json_each(?)) or m.updated>=coalesce((select value from json_each(?) where key=m.thread),0)) order by m.rowid', JSON.stringify(ids), JSON.stringify(since))
    : p.rows(access + ' order by m.rowid')
  return rows.map((row) => {
    if (!row.anchor && row.writer === 'native' && row.app === 'Verification' && row.source?.startsWith('work-proof/'))
      row.anchor = alphaProofAnchor(p, row) ?? null
    return project(p, row, 'desktop')
  })
}
function validateActions(p: Pack, body: LiveMessageBody) {
  for (const item of body.actions ?? []) {
    if (item.kind === 'open_evidence' || item.kind === 'refresh_source')
      continue
    if (item.kind === 'open_chat')
      p.one('select id from active_threads where id=?', item.thread)
    else
      p.one(
        `select h.id from active_threads h where h.id=? and h.peer is null
      and not exists(select 1 from groups g where g.id=h.id)`,
        item.thread,
      )
  }
}

function write(
  p: Pack,
  current: Row | undefined,
  thread: string,
  author: string,
  app: string,
  writer: string,
  body: LiveMessageBody,
  source?: string,
  anchor?: string,
) {
  const json = JSON.stringify(body)
  if (current?.body === json) return view(current)
  validateActions(p, body)
  const updated = Date.now(),
    revision = (current?.revision ?? 0) + 1
  const id = current?.id ?? randomUUID()
  if (!current) {
    p.event(thread, null, author, 'live_message', { id }, id)
    p.run(
      'insert into live_messages values(?,?,?,?,?,?,?,?,?,?)',
      id,
      thread,
      author,
      app,
      writer,
      source ?? null,
      anchor ?? null,
      revision,
      json,
      updated,
    )
  } else {
    p.run(
      'update live_messages set revision=?,body=?,updated=? where id=?',
      revision,
      json,
      updated,
      id,
    )
  }
  p.run(
    'insert into live_message_revisions(message,revision,body,updated) values(?,?,?,?)',
    id,
    revision,
    json,
    updated,
  )
  return view(p.one('select * from live_messages where id=?', id))
}

export function publishNativeLiveMessage(
  p: Pack,
  source: string,
  thread: string,
  author: string,
  app: string,
  body: LiveMessageBody,
  anchor?: string,
) {
  const publish = () => {
    const previous = p.rows(
      'select * from live_messages where source=?',
      source,
    )[0]
    return write(
      p,
      previous,
      thread,
      author,
      app,
      'native',
      liveMessageBody.parse(body),
      source,
      anchor,
    )
  }
  return p.db.isTransaction ? publish() : p.tx(publish)
}

export function liveMessagesCommand(p: Pack, raw: unknown) {
  const a = liveMessageOperation.parse(raw)
  if (a.action === 'get')
    return mcpView(p, p.one(access + " and m.id=? and m.writer!='agent'", a.id))
  if (a.action === 'changes') {
    if (a.thread) p.one('select id from active_threads where id=?', a.thread)
    const after = a.after ?? 0
    const events = p.rows(
      `select m.id,m.thread,m.author,m.app,m.writer,m.source,m.anchor,v.seq,v.revision,v.body,v.updated
      from live_message_revisions v join live_messages m on m.id=v.message join active_threads h on h.id=m.thread
      where m.writer!='agent' and v.seq>? and (? is null or m.thread=?) and not exists(select 1 from hidden_messages d where d.event=m.id)
      order by v.seq limit 101`,
      after,
      a.thread ?? null,
      a.thread ?? null,
    )
    const page = events.slice(0, 100)
    return {
      events: page.map((row) => ({ sequence: row.seq, ...mcpView(p, row) })),
      next: page.at(-1)?.seq ?? after,
      hasMore: events.length > 100,
    }
  }
  return p.tx(() => {
    const digest = createHash('sha256').update(JSON.stringify(a)).digest('hex')
    const prior = p.rows(
      'select * from live_message_requests where id=?',
      a.requestId,
    )[0]
    if (prior) {
      if (prior.fingerprint !== digest)
        throw Error('This requestId belongs to a different live-message write.')
      const message = p.one(
        access + " and m.id=? and m.writer='mcp'",
        prior.message,
      )
      const old = p.one(
        'select revision,body,updated from live_message_revisions where message=? and revision=?',
        message.id,
        prior.revision,
      )
      return mcpView(p, { ...message, ...old })
    }
    let result: ReturnType<typeof view>
    if (a.action === 'create') {
      const { owner } = p.one(
        `select owner from active_threads h where id=? and h.peer is null
        and not exists(select 1 from groups g where g.id=h.id)`,
        a.thread,
      )
      result = write(p, undefined, a.thread, owner, a.app, 'mcp', a.body)
    } else {
      const message = p.one(access + " and m.id=? and m.writer='mcp'", a.id)
      if (message.revision !== a.expectedRevision)
        throw Error(
          'Live message changed. Read the current revision before updating.',
        )
      result = write(
        p,
        message,
        message.thread,
        message.author,
        message.app,
        'mcp',
        a.body,
      )
    }
    p.run(
      'insert into live_message_requests values(?,?,?,?)',
      a.requestId,
      digest,
      result.id,
      result.revision,
    )
    return mcpView(p, p.one(access + ' and m.id=?', result.id))
  })
}

// The host supplies thread and author, not the model.
export function agentLiveMessage(
  p: Pack,
  thread: string,
  author: string,
  raw: unknown,
  members: readonly string[] = [],
  task?: string,
) {
  p.one(
    `select h.id from active_threads h where h.id=? and (
    h.owner=? or h.peer=? or exists(select 1 from groups g,json_each(g.members) j where g.id=h.id and j.value=?))`,
    thread,
    author,
    author,
    author,
  )
  const { operation: a } = agentLiveMessageInput.parse(raw)
  const visible = access + ' and m.thread=? and m.id=?'
  const owned = visible + " and m.author=? and m.writer='agent'"
  const readLayout = (name: string) =>
    p.one(
      'select layout from live_message_layouts where author=? and name=?',
      author,
      name,
    ).layout
  if (a.action === 'get')
    return project(p, p.one(visible, thread, a.id), author, members)
  if (a.action === 'get_layout')
    return { layout: JSON.parse(readLayout(a.name)) }
  return p.tx(() => {
    if (a.action === 'save_layout') {
      const message = view(p.one(owned, thread, a.id, author))
      const shape = layout(message.body.blocks ?? [])
      p.run(
        `insert into live_message_layouts values(?,?,?) on conflict(author,name) do update set layout=excluded.layout`,
        author,
        a.name,
        JSON.stringify(shape),
      )
      return { name: a.name, layout: shape }
    }
    const digest = createHash('sha256')
      .update(JSON.stringify([thread, author, a]))
      .digest('hex')
    const prior = p.rows(
      'select * from live_message_requests where id=?',
      a.requestId,
    )[0]
    if (prior) {
      if (prior.fingerprint !== digest)
        throw Error('This requestId belongs to a different live-message write.')
      const message = p.one(owned, thread, prior.message, author)
      return project(
        p,
        {
          ...message,
          ...p.one(
            'select revision,body,updated from live_message_revisions where message=? and revision=?',
            message.id,
            prior.revision,
          ),
        },
        author,
        members,
      )
    }
    const current =
      a.action === 'create' ? undefined : p.one(owned, thread, a.id, author)
    if (a.action !== 'create' && current?.revision !== a.expectedRevision)
      throw Error(
        'Live message changed. Read the current revision before updating.',
      )
    if (
      a.action === 'create' &&
      a.template &&
      readLayout(a.template) !== JSON.stringify(layout(a.body.blocks ?? []))
    )
      throw Error('The new blocks must match the saved layout.')
    let body: LiveMessageBody
    if (a.action === 'update_block') {
      const previous = view(current!).body
      let found = false
      const replace = (block: LiveBlock): LiveBlock => {
        if (block.key === a.block.key) {
          found = true
          return a.block
        }
        if (block.kind !== 'section') return block
        return {
          ...block,
          blocks: block.blocks.map((child) => {
            if (child.key !== a.block.key) return child
            if (a.block.kind === 'section')
              throw Error('Sections cannot be nested.')
            found = true
            return a.block
          }),
        }
      }
      const blocks = previous.blocks?.map(replace)
      if (!found) throw Error('The block key is not present on this card.')
      body = liveMessageBody.parse({ ...previous, blocks })
    } else body = a.body
    const result = write(p, current, thread, author, 'Chat', 'agent', body)
    if (task && result.revision!==current?.revision) {
      p.one('select id from tasks where id=? and thread=? and owner=?',task,thread,author)
      p.run('insert into live_message_task_writes values(?,?,?)',result.id,result.revision,task)
    }
    p.run(
      'insert into live_message_requests values(?,?,?,?)',
      a.requestId,
      digest,
      result.id,
      result.revision,
    )
    return project(p, p.one(access + ' and m.id=?', result.id), author, members)
  })
}

// A handoff can return only cards written for its own receiving task. Older
// revisions predate explicit task bindings. Recover an old create only when one
// successful invocation, its exact native output and the original write request agree.
export function taskLiveMessageResults(p: Pack, root: string, thread: string, author: string) {
  const rows = p.rows(`select m.id,m.body,m.updated from live_messages m
    where m.thread=? and m.author=? and m.writer='agent' and m.app='Chat'
      and not exists(select 1 from hidden_messages h where h.event=m.id)
      and not exists(select 1 from live_message_revisions r
        where r.message=m.id and not exists(select 1 from live_message_task_writes w
          join tasks t on t.id=w.task where w.message=r.message and w.revision=r.revision
          and t.root=? and t.thread=m.thread and t.owner=m.author))
    order by m.updated,m.id`,thread,author,root)
  const calls = p.rows(`select k.id,k.at,s.native from kit_activity k
    join segments s on s.id=k.run and s.thread=k.session
    join tasks t on t.id=s.task and t.thread=s.thread
    where k.root=? and t.root=k.root and k.session=? and k.member=? and t.owner=k.member
      and k.tool='chat.live_message' and k.outcome='ok' and k.finished is not null
    order by k.at limit 32`,root,thread,author)
  const traces = new Map<string, Row[]>()
  for (const call of calls) {
    if (!z.uuid().safeParse(call.native).success) continue
    let trace = traces.get(call.native)
    if (!trace) {
      trace = []
      traces.set(call.native,trace)
      // The isolated app-server transcript is selected by the receiving task's
      // stored session ID. Never consult another agent's or owner's history.
      try {
        const profile = realpathSync(resolve(p.dir,'../..'))+'.codex-work'
        const sessions = join(profile,p.id,author,thread,'app-server','sessions')
        const paths = [-1,0,1].flatMap(offset=>{
          const day = new Date(call.at+offset*86400000)
          const dir = join(sessions,String(day.getFullYear()),String(day.getMonth()+1).padStart(2,'0'),String(day.getDate()).padStart(2,'0'))
          try { return readdirSync(dir).filter(name=>name.startsWith('rollout-') && name.endsWith('-'+call.native+'.jsonl')).map(name=>join(dir,name)) }
          catch { return [] }
        })
        if (paths.length!==1 || statSync(paths[0]).size>4*1024*1024 || realpathSync(paths[0])!==paths[0]) continue
        for (const line of readFileSync(paths[0],'utf8').split('\n')) {
          if (!line.includes('function_call') || !line.includes('chat.live_message') && !line.includes('Live message operation completed')) continue
          const item = JSON.parse(line)
          if (item.type==='response_item' && item.payload) trace.push(item.payload)
        }
      } catch { trace.length=0 }
    }
    for (const output of trace.filter(item=>item.type==='function_call_output')) {
      try {
        const receipt = JSON.parse(output.output)
        const {id,revision} = receipt.data ?? {}
        if (receipt.id!==call.id || receipt.outcome!=='ok' || revision!==1 || !z.uuid().safeParse(id).success || rows.some(row=>row.id===id)) continue
        const input = trace.find(item=>item.type==='function_call' && item.call_id===output.call_id)
        if (!input) continue
        const args = JSON.parse(input.arguments)
        const op = input.name==='pack_tools_call' && args.tool==='chat.live_message' ? args.input?.operation : undefined
        if (op?.action!=='create' || !z.uuid().safeParse(op.requestId).success) continue
        const card = p.rows(`select m.id,m.body,m.updated from live_messages m join live_message_requests q on q.message=m.id and q.revision=m.revision
          where m.id=? and m.revision=1 and q.id=? and m.thread=? and m.author=? and m.writer='agent' and m.app='Chat'
          and not exists(select 1 from hidden_messages h where h.event=m.id)
          and not exists(select 1 from live_message_task_writes w where w.message=m.id)`,id,op.requestId,thread,author)[0]
        if (card) rows.push(card)
      } catch { /* Missing or malformed legacy receipts cannot authorize a card. */ }
    }
  }
  const textBlocks = (blocks: LiveBlock[]): string[] => blocks.flatMap(block=>{
    switch (block.kind) {
      case 'source': return []
      case 'section': return [block.label,...textBlocks(block.blocks)]
      case 'text': return [block.text]
      case 'list': return [block.label,...block.items]
      case 'table': return [block.label,block.columns.join(' | '),...block.rows.map(row=>row.join(' | '))]
      case 'metric': case 'progress': return [block.label+': '+block.value]
    }
  })
  return rows.sort((a,b)=>a.updated-b.updated || a.id.localeCompare(b.id)).map(row=>{
    const body = liveMessageBody.parse(JSON.parse(row.body))
    return {id:row.id,text:[body.title,body.status,body.summary,body.details,
      ...(body.rows ?? []).map(row=>row.label+': '+row.value),...textBlocks(body.blocks ?? [])].filter(Boolean).join('\n')}
  })
}

// A live message can propose an assignment, which only the owner can start by
// selecting the button in the desktop. The writer cannot invoke this operation.
export function runLiveMessageAction(
  p: Pack,
  id: string,
  revision: number,
  actionId: string,
) {
  const deliver = () => deliverLiveMessageAction(p, id, revision, actionId)
  return p.db.isTransaction ? deliver() : p.tx(deliver)
}

function deliverLiveMessageAction(
  p: Pack,
  id: string,
  revision: number,
  actionId: string,
) {
  const row = p.one(access + ' and m.id=?', id)
  const message = view(row)
  let receiptRevision = revision
  if (row.writer === 'agent') {
    receiptRevision = actionRevision(p, message, actionId)
    if (revision < receiptRevision || revision > message.revision)
      throw Error('This live message action changed.')
  } else if (revision !== message.revision)
    throw Error('This live message action changed.')
  const item = message.body.actions?.find((value) => value.id === actionId)
  if (item?.kind === 'refresh_source') {
    const blocks = message.body.blocks?.flatMap((block) =>
      block.kind === 'section' ? block.blocks : [block],
    )
    const bound = blocks?.find((block) => block.key === item.block)
    const projected = project(p, row, 'desktop').body.blocks?.flatMap(
      (block) => (block.kind === 'section' ? block.blocks : [block]),
    )
    if (
      bound?.kind !== 'source' ||
      bound.source.kind !== 'watch' ||
      !projected?.some((block) => block.key === item.block)
    )
      throw Error('This bound source is unavailable for refresh.')
    p.run(
      "update github_watches set next_at=min(next_at,?) where id=? and status='watching'",
      Date.now(),
      bound.source.id,
    )
    return { refreshed: true }
  }
  if (item?.kind !== 'ask_agent')
    throw Error('This live message action is unavailable.')
  validateActions(p, {
    title: message.body.title,
    status: message.body.status,
    actions: [item],
  })
  const prior = p.rows(
    'select task from live_message_actions where message=? and revision=? and action=?',
    id,
    receiptRevision,
    actionId,
  )[0]
  if (prior) return { thread: item.thread, task: prior.task }
  const task = p.message(item.thread, item.instruction, true)
  p.run(
    'insert into live_message_actions values(?,?,?,?)',
    id,
    receiptRevision,
    actionId,
    task,
  )
  return { thread: item.thread, task }
}
