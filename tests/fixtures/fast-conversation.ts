import { randomUUID as uuid } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

export const binding = {
  provider: 'ollama',
  model: 'fast-conversation-fixture',
} as const

export async function until<T>(check: () => Promise<T | false | undefined>) {
  const end = Date.now() + 9000
  while (Date.now() < end) {
    const result = await check()
    if (result) return result
    await delay(45)
  }
  throw Error('Expected state did not arrive')
}

export function workerReply(text: string) {
  const chunk = (delta: object, finish_reason: string | null) =>
    'data: ' +
    JSON.stringify({
      id: uuid(),
      object: 'chat.completion.chunk',
      created: 1,
      model: binding.model,
      choices: [{ index: 0, delta, finish_reason }],
    }) +
    '\n\n'
  return {
    type: 'text/event-stream',
    content:
      chunk({ role: 'assistant', content: text }, null) +
      chunk({}, 'stop') +
      'data: [DONE]\n\n',
  }
}
