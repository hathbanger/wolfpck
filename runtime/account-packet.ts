import { z } from 'zod'
import { ProviderStopped } from './account-errors.ts'

const packet = z.strictObject({
  reply: z.string(),
  tool: z.string(),
  arguments: z.string(),
})

export class AccountToolArgumentsError extends Error {}

export function readAccountPacket(raw: string, provider = 'Codex') {
  let value: z.infer<typeof packet>
  try {
    value = packet.parse(JSON.parse(raw))
  } catch {
    throw new ProviderStopped(provider + ' returned an incomplete response. Retry this turn.')
  }
  if (value.tool === '' && value.arguments === '' && value.reply.trim())
    return { kind: 'answer' as const, text: value.reply }
  if (value.tool && value.reply === '') {
    const field = /^[\w.-]{1,100}$/.test(value.tool) ? value.tool + ' arguments' : 'Tool arguments'
    if (value.arguments.length > 12000)
      throw new AccountToolArgumentsError(field + ' exceeded 12000 characters.')
    let decoded: unknown
    try {
      decoded = JSON.parse(value.arguments)
    } catch (error) {
      // Parser messages can quote user input. Report only the offset and cause.
      const message = error instanceof SyntaxError ? error.message : ''
      const offset = / at position (\d+)\b/.exec(message)
      const location = offset ? ' at character ' + (Number(offset[1]) + 1) : ''
      const reason = /escape/i.test(message) ? 'an invalid JSON escape' : 'invalid JSON'
      throw new AccountToolArgumentsError(field + ' contained ' + reason + location + '.')
    }
    const args = z.record(z.string(), z.unknown()).safeParse(decoded)
    if (!args.success) throw new AccountToolArgumentsError(field + ' must encode a JSON object.')
    return { kind: 'call' as const, tool: value.tool, args: args.data }
  }
  throw new ProviderStopped(provider + ' returned an incomplete response. Retry this turn.')
}
