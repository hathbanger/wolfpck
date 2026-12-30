import { type Row, api } from '../cards'

/** Runs a command for one chat and shows what went wrong there. */
export function commandRunner({
  pack,
  chiefThread,
  E,
  refresh,
}: {
  pack: string
  chiefThread?: string
  E: (error: string) => void
  refresh: () => Promise<unknown>
}) {
  return async function act(
    op: string,
    args: Row = {},
    refreshAfterAcceptance = false,
    rejectComposerSend?: () => Promise<boolean>,
  ) {
    try {
      E('')
      const command =
        op === 'message' && chiefThread !== undefined && args.thread === chiefThread && !args.recipient
          ? 'chiefMessage'
          : op
      const composerSendReceipt =
        (command === 'chiefMessage' || command === 'message' || command === 'attachFiles') && !!rejectComposerSend
      const result = await api.command(command, { pack, ...args, ...(composerSendReceipt && { composerSendReceipt }) })
      if (composerSendReceipt && result?.composerSend === 'rejected-before-acceptance') {
        const released = await rejectComposerSend?.()
        const reason = String(result.message).replace(/\.?$/, '.')
        E(
          released && result.explained
            ? result.message
            : released
              ? `Wolfpack didn’t send this message. ${reason} Check the reply, task settings, or selected item and try again.`
              : `Wolfpack rejected this retry, but the earlier send is still unconfirmed. Check the conversation. ${reason}`,
        )
        return false
      }
      if (refreshAfterAcceptance) {
        // Refresh failure cannot turn an acknowledged send into a failed send.
        void refresh().catch(() => {})
      } else await refresh()
      return result ?? true
    } catch (e) {
      E((e as Error).message)
      return false
    }
  }
}
