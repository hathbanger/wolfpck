import type { ConnectionStatus } from './ServerConnection'

export function commandCenterAccess(connection: ConnectionStatus, verifyRole: boolean) {
  const { role, state } = connection
  if (verifyRole && (state !== 'connected' || !role)) return {
    home: false, chief: false,
    feedback: 'Wolfpack couldn’t verify this device’s role. Check the server connection in App Settings → General, then try Command Center again.',
  }
  if (role === 'viewer' || role === 'member') return {
    home: false, chief: false,
    feedback: 'Command Center requires an operator or administrator device. You can still use your Packs. Ask the server administrator if you need access.',
  }
  return { home: true, chief: role !== 'operator', feedback: '' }
}

export const chiefAccessFeedback = 'Chief requires an administrator device. Check your device role in App Settings → General.'

type ChiefChat = { pack: string; thread: string }
let chiefChat: ChiefChat | undefined
/** Where Chief’s chat is, once the Command Center has said so, so the next visit opens straight into it. */
export const rememberChief = (chat: ChiefChat) => { chiefChat = chat }
export const knownChief = () => chiefChat
