import { type Row, api } from '../cards'
import { commandCenterPack } from '../../runtime/command-center-id'
import { deploymentDrainMessage } from '../../runtime/deployment-maintenance'
import type { AuditTarget } from '../../runtime/workshop/homebase-audit'
import { openOwnerInputs, ownerInput, setOwnerInput } from '../owner-inputs'
import { assignmentAnswerNotice } from '../assignment-answer'
import type { ShellState } from './useShell'
import type { OverlaysState } from './useOverlays'
import type { NavigationState } from './useNavigation'
import type { PackSnapshotState } from './usePackSnapshot'
import type { ComposerDraftState } from './useComposerDraft'

export function useActions({
  shell,
  overlays,
  compose,
  feed,
  navigation,
}: {
  shell: ShellState
  overlays: OverlaysState
  compose: ComposerDraftState
  feed: PackSnapshotState
  navigation: NavigationState
}) {
  const { pack, E, thread, active, data } = shell
  const { consultCommand, setConsultDraft } = overlays
  const { sending, S } = compose
  const { refresh } = feed
  const { M, selectPack, nav } = navigation
  async function openVault(scope: 'global' | 'pack') {
    try {
      if (!api.openVault) throw Error('Restart Wolfpack to open the new biometric vaults.')
      await api.openVault(scope, scope === 'pack' ? pack : undefined)
    } catch (error) {
      E((error as Error).message)
    }
  }
  function askTeammate(source?: Row) {
    consultCommand.current = source?.id ?? crypto.randomUUID()
    setConsultDraft(source?.body.draft ?? null)
    E('')
    M('Ask a teammate')
  }
  async function act(
    op: string,
    args: Row = {},
    refreshAfterAcceptance = false,
    rejectComposerSend?: () => Promise<boolean>,
  ) {
    try {
      E('')
      const command =
        op === 'message' && pack === commandCenterPack && args.thread === thread && !args.recipient
          ? 'chiefMessage'
          : op
      const composerSendReceipt =
        (command === 'chiefMessage' || command === 'message' || command === 'attachFiles') && !!rejectComposerSend
      const result = await api.command(command, { pack, ...args, ...(composerSendReceipt && { composerSendReceipt }) })
      if (composerSendReceipt && result?.composerSend === 'rejected-before-acceptance') {
        const released = await rejectComposerSend?.()
        const reason = result.message === deploymentDrainMessage ? deploymentDrainMessage : `${result.message}.`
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
  async function openAuditDraft(target: AuditTarget, home: string, brief: string) {
    const origin = active.current
    const snapshot = await api.command('snapshot', { pack: target.pack, history: 'window' })
    await openOwnerInputs(target.pack, snapshot, E)
    if (
      active.current !== origin ||
      snapshot.pack.workspace.homebase !== home ||
      sending.current.has(target.thread) ||
      !snapshot.threads.some((row: Row) => row.id === target.thread)
    )
      throw Error('This conversation is unavailable. Reopen the audit and try again.')
    const key = 'draft:' + target.thread
    const previous = ownerInput(target.pack, key) ?? ''
    const next = previous.endsWith(brief) ? previous : [previous, brief].filter(Boolean).join('\n\n')
    setOwnerInput(target.pack, key, next)
    if (target.pack !== pack) selectPack(target.pack)
    nav(target.thread)
  }
  function draftInvestigation(memberId: string, reference: string, source: 'sentry' | 'github' | 'document') {
    const recipient = data?.threads.find(
      (t: Row) => t.owner === memberId && !t.peer && !t.surface && !data.groups.some((g: Row) => g.id === t.id),
    )
    if (!recipient || sending.current.has(recipient.id)) {
      E('This conversation is unavailable. Try again in a moment.')
      return
    }
    const key = 'draft:' + recipient.id
    const brief =
      source === 'document'
        ? reference
        : source === 'github'
          ? 'Babysit this GitHub issue and let me know when it changes.\n\n' + reference
          : 'Investigate this Sentry issue and check for an existing GitHub issue or PR that covers it. Tell me what you found and the next step.\n\n' +
            reference
    const previous = ownerInput(pack, key) ?? ''
    const next = previous.endsWith(brief) ? previous : [previous, brief].filter(Boolean).join('\n\n')
    setOwnerInput(pack, key, next)
    if (thread === recipient.id) S(next)
    nav(recipient.id)
  }
  async function answerAssignment(args: Row) {
    E('')
    try {
      const notice = await assignmentAnswerNotice(() => api.command('answerInput', { pack, ...args }))
      if (active.current === pack) await refresh().catch(() => {})
      return notice
    } catch (error) {
      E((error as Error).message)
      return ''
    }
  }
  return { act, openAuditDraft, answerAssignment, openVault, draftInvestigation, askTeammate }
}

export type ActionsState = ReturnType<typeof useActions>
