type Binding = { model: string }
import { ceremonyTurn, conversationSessionExists } from './codex-account.ts'
import { metered } from './model-usage.ts'
import { digest, type Pack } from './store.ts'

export const seedPrompt = 'Wolfpack sends each owner message to you as the next user turn, using these instructions. Return action reply with empty text and task now.'

type Run = typeof ceremonyTurn
type Turn = { member: string }
const planting = new Set<string>()

function seedFor(p: Pack, member: string, model: string, system: string, exists: typeof conversationSessionExists) {
  const key = digest(system)
  const row = p.rows('select native,at from conversation_seeds where member=? and model=? and digest=?', member, model, key)[0]
  if (!row) return { key }
  if (exists(p.dir, row.native, row.at)) return { key, native: String(row.native) }
  p.run('delete from conversation_seeds where member=? and model=? and digest=?', member, model, key)
  return { key }
}

async function plant(p: Pack, turn: Turn, binding: Binding, system: string, key: string, run: Run) {
  const slot = [p.id, turn.member, binding.model, key].join('\n')
  if (planting.has(slot)) return
  planting.add(slot)
  try {
    const seed = await metered(p, { member: turn.member, surface: 'chat', provider: 'codex-account', model: binding.model },
      () => run({
        ceremony: 'conversation', packDir: p.dir, owner: turn.member + '-conversation-seed', thread: key.slice(0, 32),
        model: binding.model, system, prompt: seedPrompt, signal: AbortSignal.timeout(60_000),
        deadline: performance.now() + 60_000, reserve: () => {}, opened: () => {},
      }))
    p.run('insert or replace into conversation_seeds values(?,?,?,?,?)', turn.member, binding.model, key, seed.id, Date.now())
  } catch {} finally {
    planting.delete(slot)
  }
}

export async function seededConversationTurn(
  p: Pack, turn: Turn, binding: Binding, system: string, prompt: string,
  attempt: (input: { system: string; prompt: string; seed?: string }) => Promise<Awaited<ReturnType<Run>>>,
  run: Run = ceremonyTurn, exists = conversationSessionExists,
) {
  const { key, native } = seedFor(p, turn.member, binding.model, system, exists)
  const result = await attempt(native ? { system: '', prompt, seed: native } : { system, prompt })
  if (!native) void plant(p, turn, binding, system, key, run)
  return result
}
