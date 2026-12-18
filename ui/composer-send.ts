async function fingerprint(value: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

// The journal holds only scoped request identities, not another copy of draft content.
// A pending send is never dispatched automatically, even after reopening the window.
export async function reserveComposerSend(command: (action: string, args: Record<string, string>) => Promise<any>,
  scope: string, text: string, message: object) {
  const [slot, envelope] = await Promise.all([fingerprint(JSON.stringify([scope, text])), fingerprint(JSON.stringify(message))])
  const pending = await command('reserveComposerSend', { slot, envelope, key: crypto.randomUUID() })
  if (typeof pending?.key !== 'string' || pending.envelope !== envelope)
    throw Error('This message may already have been sent. Check the conversation or retry with the original reply and task settings.')
  const finish = async () => { await command('finishComposerSend', { slot, key: pending.key }) }
  return {
    key: String(pending.key), finish,
    // A rejection of a later retry says nothing about an earlier unacknowledged attempt.
    rejectBeforeAcceptance: async () => {
      if (!pending.created) return false
      await finish()
      return true
    },
  }
}
