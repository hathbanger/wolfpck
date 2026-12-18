import { randomUUID } from 'node:crypto'

const routing = new Map<string, string>()
const send = (message: Record<string, unknown>) => process.send?.(message)
process.on('message', (incoming) => {
  const message = incoming as {
    id?: string; action?: string; args?: unknown
    reply?: string; error?: string; result?: unknown
  }
  if (message.reply) {
    const id = routing.get(message.reply)
    if (!id) return
    routing.delete(message.reply)
    send(message.error === undefined ? { id, result: message.result } : { id, error: message.error })
  } else if (message.id && message.action === 'ask') {
    const broker = randomUUID()
    routing.set(broker, message.id)
    send({ broker, op: 'provider', args: message.args })
  } else if (message.id && message.action === 'echo') {
    send({ id: message.id, result: message.args })
  }
})
process.on('disconnect', () => process.exit())
send({ ready: true })
