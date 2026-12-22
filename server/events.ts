import { randomBytes } from 'node:crypto'
import { sse, type Res } from './http.ts'

type Client = { send: ReturnType<typeof sse>; res: Res; deviceId: string; desktop: boolean; chief?: () => boolean; external?: () => boolean; presence: boolean; closed: AbortController }
type Kept = { seq: number; at: number; event: Record<string, unknown> }

function restarting(res: Res) {
  if (!res.headersSent) sse(res)
  res.end(`retry: 250\ndata: ${JSON.stringify({ type: 'restarting' })}\n\n`)
}

export function eventHub(heartbeat = 25_000, keep = { count: 200, ms: 15 * 60_000 }) {
  const clients = new Set<Client>()
  const boot = randomBytes(6).toString('hex')
  const notices: Kept[] = [], chiefNotices: Kept[] = []
  let seq = 0
  let closed = false
  const id = (n: number) => boot + '.' + n
  const timer = setInterval(() => {
    for (const c of clients) c.send({ type: 'ping' })
  }, heartbeat)
  timer.unref()
  const desktopConnected = () => [...clients].some(c => c.desktop)
  function publishPresence(connected: boolean, except?: Client) {
    for (const client of clients)
      if (client !== except && client.presence) client.send({ type: 'desktopPresence', connected })
  }
  function disconnect(client: Client) {
    if (!clients.delete(client)) return
    client.closed.abort()
    if (client.desktop && !desktopConnected()) publishPresence(false)
  }
  function missed(lastEventId?: string | null, chief?: () => boolean) {
    const [from, n] = (lastEventId ?? '').split('.')
    if (from !== boot || !/^\d+$/.test(n ?? '')) return []
    const after = Number(n)
    const since = Date.now() - keep.ms
    const available = chief?.() ? [...notices, ...chiefNotices].sort((a,b)=>a.seq-b.seq) : notices
    return available.filter((k) => k.seq > after && k.at >= since)
  }
  return {
    subscribe(res: Res, o: { deviceId: string; desktop?: boolean; chief?: () => boolean; external?: () => boolean; presence?: boolean; lastEventId?: string | null }) {
      if (closed) return restarting(res)
      const hadDesktop = desktopConnected()
      const client = { send: sse(res), res, deviceId: o.deviceId, desktop: !!o.desktop, chief: o.chief, external: o.external, presence: !!o.presence, closed: new AbortController() }
      clients.add(client)
      const replay = missed(o.lastEventId, client.chief)
      // A connection can drop after hello but before the first replayed notice.
      const checkpoint = replay.length ? replay[0].seq - 1 : seq
      client.send({ type: 'hello' }, id(checkpoint))
      for (const k of replay) client.send(k.event, id(k.seq))
      // This also acknowledges support, and makes a reconnect fetch the current page.
      if (client.external?.()) client.send({ type: 'externalConversations' })
      if (client.presence) client.send({ type: 'desktopPresence', connected: hadDesktop || client.desktop })
      if (client.desktop && !hadDesktop) publishPresence(true, client)
      res.once('close', () => disconnect(client))
    },
    revokeDevice(deviceId: string) {
      for (const client of clients) {
        if (client.deviceId !== deviceId) continue
        disconnect(client)
        client.res.end()
      }
    },
    externalChanged(history = false) {
      // Never retain guest activity in the replay buffer or include message data.
      for (const client of clients) if (client.external?.()) client.send({ type: history ? 'externalHistory' : 'externalConversations' })
    },
    publish(event: Record<string, unknown>) {
      for (const c of clients) c.send(event)
    },
    notice(event: Record<string, unknown>) {
      const kept = { seq: ++seq, at: Date.now(), event }
      notices.push(kept)
      while (notices.length > keep.count || (notices[0] && notices[0].at < Date.now() - keep.ms)) notices.shift()
      for (const c of clients) c.send(event, id(kept.seq))
    },
    chiefNotice(event: Record<string, unknown>) {
      const kept = { seq: ++seq, at: Date.now(), event }
      chiefNotices.push(kept)
      while (chiefNotices.length > keep.count || (chiefNotices[0] && chiefNotices[0].at < Date.now() - keep.ms)) chiefNotices.shift()
      for (const c of clients) if (c.chief?.()) c.send(event, id(kept.seq))
    },
    latestDesktop() {
      const desktop = [...clients].findLast((c) => c.desktop)
      if (desktop) return { send: desktop.send, closed: desktop.closed.signal }
    },
    get size() {
      return clients.size
    },
    close(handoff = false) {
      closed = handoff
      clearInterval(timer)
      for (const client of clients) {
        disconnect(client)
        if (handoff) restarting(client.res)
        else client.res.end()
      }
    },
  }
}
