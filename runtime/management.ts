import { liveMessagesCommand } from './live-messages.ts'
import { createServer } from 'node:http'
import {
  randomBytes,
  randomUUID,
  timingSafeEqual,
  createHash,
} from 'node:crypto'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  renameSync,
  chmodSync,
  symlinkSync,
  existsSync,
  unlinkSync,
} from 'node:fs'
import type { Pack } from './store.ts'
import { storedWorkspace } from './pack-config.ts'
import { isManagementTool, managementTools } from './management-tools.ts'
import { terminalChat, terminalScope } from './terminal-chat.ts'
import { guestCall, guestScope, hearingHome } from './council-hearing.ts'
import { saveTeammateProfile } from './teammate-profile.ts'
import type { Row } from './toolkit/contracts.ts'
import {
  dispatchRoutine,
  pauseRoutine,
  saveRoutine,
  routineState,
} from './routines.ts'

const grantPath = (p: Pack) => join(p.dir, 'assistant-management.grant')
const bridgeDir = (p: Pack) => join(dirname(dirname(p.dir)), 'mcp')
export function connection(p: Pack, enable?: boolean) {
  const path = grantPath(p),
    dir = bridgeDir(p)
  if (enable && !existsSync(path)) {
    writeFileSync(
      path,
      JSON.stringify({
        token: randomBytes(32).toString('hex'),
        endpoint: join(dir, 'endpoint'),
        pack: p.id,
      }),
      { mode: 0o600, flag: 'wx' },
    )
  } else if (enable === false && existsSync(path)) unlinkSync(path)
  const enabled = existsSync(path)
  return {
    enabled,
    config: enabled
      ? {
          command: join(dir, 'node'),
          args: [join(dir, 'management-client.ts'), '--grant', path],
        }
      : null,
  }
}
type Command = (action: string, args: Row) => Promise<any>
export async function managementCall(
  p: Pack,
  tool: string,
  raw: unknown,
  command: Command,
) {
  if (!isManagementTool(tool)) throw Error('Unknown management operation.')
  const a = managementTools[tool].input.parse(raw) as Row
  if (tool === 'wolfpack_live_message') return liveMessagesCommand(p,a)
  if (tool === 'wolfpack_pack')
    return {
      name: p.one('select name from pack').name,
      homebase: storedWorkspace(p).homebase,
      agents: p.rows(
        'select a.id,a.name,a.role,x.specialties,x.ownership,(select h.id from app_threads h where h.owner=a.id and h.peer is null and not exists(select 1 from groups g where g.id=h.id)) personalThread from roster_agents a left join teammate_profiles x on x.member=a.id order by a.name',
      ),
    }
  if (tool === 'wolfpack_create_agent')
    return p.tx(() => {
      const fingerprint = createHash('sha256')
        .update(JSON.stringify(a))
        .digest('hex')
      const old = p.rows(
        'select * from management_creations where request=?',
        a.requestId,
      )[0]
      if (old && old.fingerprint !== fingerprint)
        throw Error('This request ID belongs to a different creation.')
      if (
        old &&
        !p.rows('select 1 from active_agents where id=?', old.member).length
      )
        throw Error('The agent created by this request has since been removed.')
      const thread =
        old?.thread ?? p.agent(a.name, a.role, a.name[0], a.binding)
      const member = p.one('select owner from threads where id=?', thread).owner
      if (!old) {
        saveTeammateProfile(p, member, a.specialties, a.ownership)
        p.run(
          'insert into management_creations values(?,?,?,?)',
          a.requestId,
          fingerprint,
          member,
          thread,
        )
      }
      return { name: a.name, member, thread }
    })
  if (tool === 'wolfpack_team_builder') {
    const op =
      a.action === 'start'
        ? 'enterTeam'
        : a.action === 'answer'
          ? 'answerTeam'
          : 'teamReview'
    await command(op, {
      pack: p.id,
      revision: a.revision,
      brief: { goal: a.goal, answers: a.answers },
    })
    const view = await command('teamReview', { pack: p.id })
    return {
      state: view.state,
      phase: view.phase,
      revision: view.revision,
      questions: view.questions,
      team: view.report?.team ?? [],
    }
  }
  if (tool === 'wolfpack_recruit_team')
    return {
      threads: await command('addRecommendedTeam', {
        pack: p.id,
        revision: a.revision,
        picks: a.picks,
        binding: a.binding,
        startAssignments: false,
      }),
    }
  if (a.action === 'configure') return saveRoutine(p, a)
  if (a.action === 'run') {
    const task = dispatchRoutine(p, Date.now(), a.requestId, a.routine)
    if (!task) throw Error('Configure a routine first.')
    return { task }
  }
  if (a.action === 'pause' || a.action === 'resume')
    return pauseRoutine(p, a.action === 'pause', Date.now(), a.routine)
  return routineState(p, a.routine)
}
export function startManagement(
  base: string,
  packs: Set<Pack>,
  command: Command,
) {
  const dir = join(dirname(base), 'mcp')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  for (const [target, name] of [
    [process.execPath, 'node'],
    [
      fileURLToPath(new URL('./management-client.ts', import.meta.url)),
      'management-client.ts',
    ],
    [
      fileURLToPath(new URL('./council-guest.ts', import.meta.url)),
      'council-guest.ts',
    ],
  ]) {
    const tmp = join(dir, randomUUID())
    symlinkSync(target, tmp)
    renameSync(tmp, join(dir, name))
  }
  hearingHome(dir)
  const socket = '/tmp/wolfpack-' + randomUUID() + '.sock'
  const server = createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json')
    try {
      if (req.method !== 'POST' || (req.url !== '/manage' && req.url !== '/chat' && req.url !== '/council')) {
        res.writeHead(404).end()
        return
      }
      let raw = ''
      for await (const chunk of req) {
        raw += chunk
        if (Buffer.byteLength(raw) > 256000) {
          res.writeHead(413).end()
          return
        }
      }
      const supplied = req.headers.authorization?.match(
        /^Bearer ([a-f0-9]{64})$/,
      )?.[1]
      const body = JSON.parse(raw)
      if (req.url === '/council') {
        const scope = guestScope(dir, supplied)
        const pack = scope && [...packs].find(p => p.id === scope.pack)
        if (!scope || !pack) {
          res.writeHead(403).end('This invitation is no longer valid.')
          return
        }
        res.end(JSON.stringify(guestCall(pack, dir, scope, body) ?? null))
        return
      }
      if (req.url === '/chat') {
        const scope = terminalScope(dir, supplied)
        const pack = scope && [...packs].find(p => p.id === scope.pack)
        if (!scope || !pack) {
          res.writeHead(403).end('Chat connection denied.')
          return
        }
        res.end(JSON.stringify(await terminalChat(pack, scope.thread, body, command) ?? null))
        return
      }
      const pack = [...packs].find((p) => p.id === body.pack)
      let expected: string | undefined
      if (pack && supplied) {
        try {
          expected = JSON.parse(readFileSync(grantPath(pack), 'utf8')).token
        } catch {}
      }
      if (
        !pack ||
        !supplied ||
        !expected ||
        !timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))
      ) {
        res.writeHead(403).end('Pack connection denied.')
        return
      }
      const result = await managementCall(pack, body.tool, body.input, command)
      res.end(JSON.stringify(result ?? null))
    } catch (e) {
      res
        .writeHead(400)
        .end(
          e instanceof Error ? e.message : 'Invalid Pack management request.',
        )
    }
  })
  server.requestTimeout = 15000
  server.listen(socket, () => {
    chmodSync(socket, 0o600)
    const tmp = join(dir, randomUUID())
    writeFileSync(tmp, socket, { mode: 0o600 })
    renameSync(tmp, join(dir, 'endpoint'))
  })
  // Node removes the Unix socket when the service shuts down normally.
  return server
}
