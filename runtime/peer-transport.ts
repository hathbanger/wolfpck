import { createHash } from 'node:crypto'
import type { PeerConnection, PeerTransport } from './extensions/api.ts'
import type { PackEnvelope } from './pack-envelope.ts'
import { peerTransport } from './extensions/registry.ts'

const local = new Map<string, (from: string, body: PackEnvelope) => void>()

export const localPeerTransport: PeerTransport = {
  async open(keyPath, inbound): Promise<PeerConnection> {
    const peer = 'local-' + createHash('sha256').update(keyPath).digest('hex').slice(0, 40)
    let open = true
    local.set(peer, inbound)
    return {
      peer, port: 0, cert: '',
      alive: () => open,
      close() {
        open = false
        if (local.get(peer) === inbound) local.delete(peer)
      },
      async send(target, body) {
        const deliver = open && local.get(target.peer)
        if (!deliver) return false
        setImmediate(() => deliver(peer, body))
        return true
      },
    }
  },
}

export function currentPeerTransport(): PeerTransport {
  return peerTransport() ?? localPeerTransport
}
