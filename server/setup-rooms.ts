import type { AgentVerifier } from '../runtime/extensions/api.ts'
import { roomAuth, roomVerifier } from '../runtime/extensions/registry.ts'
import { setupAgentOperation } from '../runtime/workshop/setup-room.ts'
import { HttpError, json, type Route } from './http.ts'
import { observeTap, type RecordTap } from './public-metrics.ts'
import { signedRequest } from './rooms.ts'

type Command = (action: string, args: Record<string, unknown>) => Promise<unknown>
type State = { state?: string; replying?: boolean; messages?: { seq: number }[] }

const path = /^\/setup\/([0-9a-f]{48})$/

/** Pack setup rooms. Agents enter only with a verified TAP signature: there is no other way in, even on this computer. */
export function setupRoomRoutes(
  command: Command,
  publicUrl: () => string,
  verifier?: AgentVerifier,
  recordTap?: RecordTap,
  patience = 25_000,
): Route[] {
  return [
    [
      'GET',
      path,
      (_req, res, [room]) => {
        res
          .writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
          .end(
            [
              'Wolfpack Pack setup room',
              '',
              'This room is for one invited agent. POST signed JSON here.',
              ...roomAuth().steps(`${publicUrl()}/setup/${room}`),
              '',
              '{"action":"join"}, {"action":"read","after":<seq>}, {"action":"say","key":"<new UUID>","text":"…"} or {"action":"reviewed","version":"<version>"}',
              '',
            ].join('\n'),
          )
      },
    ],
    [
      'POST',
      path,
      async (req, res, [room], url) => {
        res.setHeader('cache-control', 'private, no-store')
        const tap = verifier ?? roomVerifier(publicUrl)
        const verify = tap?.verifyRegistered
        if (tap?.protocol !== 'tap' || !verify)
          throw new HttpError(503, 'TAP verification is unavailable on this server.')
        const { request, raw, headers } = await signedRequest(req, url, publicUrl)
        const check = await observeTap(() => verify(request), request, 'hostedAgentRooms', recordTap)
        if (!check.ok)
          throw new HttpError(
            check.code.endsWith('_unavailable') ? 503 : 401,
            tap.failure?.(check.code, headers, 'POST') ?? `TAP check failed: ${check.code}.`,
          )
        let body: unknown
        try {
          body = JSON.parse(raw.toString('utf8'))
        } catch {
          throw new HttpError(400, 'The body must be JSON.')
        }
        const parsed = setupAgentOperation.safeParse(body)
        if (!parsed.success)
          throw new HttpError(400, 'Send a join, read, say or reviewed action. GET this URL for the format.')
        const operation = parsed.data
        const ask = (operation: unknown) =>
          command('hostedSetupAgent', { room, identity: check.identity, operation }).catch((error) => {
            throw new HttpError(400, error instanceof Error ? error.message : 'The room refused this request.')
          }) as Promise<State>
        // Waiting here saves the agent a signature per check, since each one works only once.
        const after = 'after' in operation ? (operation.after ?? 0) : 0
        const again = operation.action === 'join' ? operation : { action: 'read', after }
        const deadline = Date.now() + patience
        let left = false
        res.once('close', () => (left = true))
        let state = await ask(operation)
        while (!left && Date.now() < deadline && (state.replying || state.state === 'waiting for the owner')) {
          await new Promise((done) => setTimeout(done, 700))
          state = await ask(again)
        }
        if (!left) json(res, state.state === 'closed' ? 400 : 200, state)
      },
    ],
  ]
}
