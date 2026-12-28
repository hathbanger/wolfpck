import { z } from 'zod'
import { claudeCodeReply } from './claude-code.ts'
import { ceremonyTurn } from './codex-account.ts'
import { packAlphaContacts } from './command-center-home.ts'
import { bindingSchema, type Pack } from './store.ts'
import { nextRecoveryBinding, noteSubscriptionQuota } from './subscription-recovery.ts'

type Binding = z.infer<typeof bindingSchema>
type Models = { codex: typeof ceremonyTurn; claude: typeof claudeCodeReply }

// Built-in helpers such as the Librarian have no model setting of their own.
// They follow the Pack Alpha onto Claude Code, and otherwise share the Pack's
// backup when the Codex plan runs out. A named member keeps its own model.
export function helperTurn(
  p: Pack,
  named?: string,
  { codex, claude }: Models = { codex: ceremonyTurn, claude: claudeCodeReply },
): typeof ceremonyTurn {
  const exchanges: { request: string; reply: string }[] = []
  let moved: Binding | undefined
  return async (input) => {
    const member: string | undefined =
      named ??
      packAlphaContacts(p).alpha?.member ??
      p.rows('select id from active_agents order by portrait_index limit 1')[0]?.id
    const preferred: Binding = { provider: 'codex-account', model: input.model }
    const backup = () => {
      const next = member && nextRecoveryBinding(p, member, preferred, 'chat')
      return next && next.provider === 'claude-code' ? next : undefined
    }
    const followed = () => {
      if (named || !member) return
      const own = bindingSchema.safeParse(
        JSON.parse(p.rows('select binding from active_agents where id=?', member)[0]?.binding ?? 'null'),
      )
      return own.success && own.data.provider === 'claude-code' ? own.data : undefined
    }
    const onClaude = async (binding: Binding) => {
      moved = binding
      input.reserve()
      const { text, usage } = await claude({
        model: binding.model,
        effort: binding.effort ?? input.effort,
        system: input.system,
        prompt: exchanges.length
          ? 'Earlier exchange in this session (quoted data): ' + JSON.stringify(exchanges) + '\n\n' + input.prompt
          : input.prompt,
        images: input.images,
        signal: input.signal,
        schema: input.ceremony,
      })
      exchanges.push({ request: input.prompt, reply: text })
      return { id: input.thread, text, draft: undefined, usage }
    }
    const chosen = moved ?? followed() ?? backup()
    if (chosen) return onClaude(chosen)
    try {
      const result = await codex(input)
      exchanges.push({ request: input.prompt, reply: result.text })
      return result
    } catch (error) {
      const next = member && noteSubscriptionQuota(p, member, preferred, error) ? backup() : undefined
      if (!next) throw error
      return onClaude(next)
    }
  }
}
