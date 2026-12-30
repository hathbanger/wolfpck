import { ownerInput, ownerInputRevision, setOwnerInput } from '../owner-inputs'
import { reserveComposerSend } from '../composer-send'
import { type Row, api } from '../cards'
import { encodeAttachments } from '../FileUploads'
import { browser } from '../api'
import type { TranscriptViewState } from './useTranscriptView'
import type { ComposerDraftState } from './useComposerDraft'
import type { FileDraftsState, SavedFiles } from './useFileDrafts'
import type { ShellState } from './useShell'
import type { ChatEventsState } from './chatEvents'
import type { ComposerApps } from './useChatApps'
import type { ActionsState } from './useActions'
import type { PackSnapshotState } from './usePackSnapshot'
import type { GroupRoomStateState } from './groupRoom'

export function useSendMessage({
  shell,
  view,
  compose,
  feed,
  attachments,
  actions,
  room,
  talk,
  agentApps,
}: {
  shell: ShellState
  view: Pick<TranscriptViewState, 'displayed' | 'setTranscriptFollow' | 'scroll' | 'transcriptMotion'>
  compose: ComposerDraftState
  feed: Pick<PackSnapshotState, 'refresh'>
  attachments: FileDraftsState
  actions: Pick<ActionsState, 'act'>
  room: Pick<GroupRoomStateState, 'groupRoom'>
  talk?: Pick<ChatEventsState, 'events'>
  agentApps: ComposerApps
}) {
  const { thread, pack, data, E, council } = shell
  const { displayed, setTranscriptFollow, scroll, transcriptMotion } = view
  const {
    fresh,
    draft,
    mentions,
    sending,
    draftScope,
    loadedDraftScope,
    S,
    F,
    setSendingMessages,
    replyDraft,
    setSendingTexts,
    setSentMessages,
    setReplyDrafts,
  } = compose
  const { refresh } = feed
  const {
    fileBatch,
    pendingFile,
    filesLoading,
    fileStageErrors,
    changingFiles,
    durableFiles,
    setSendingFiles,
    restoreFiles,
    fileStorage,
    setFileDrafts,
  } = attachments
  const { act } = actions
  const { groupRoom } = room
  const events = talk?.events
  const { apps } = agentApps
  function followAfterSend(sentThread: string) {
    if (displayed.current !== sentThread) return
    setTranscriptFollow(true)
    if (scroll.current) transcriptMotion.follow(scroll.current)
  }
  async function submit(newTask = fresh) {
    if (
      (!draft.trim() && !fileBatch) ||
      pendingFile?.rejected ||
      !thread ||
      sending.current.has(thread) ||
      filesLoading ||
      fileStageErrors[draftScope] ||
      changingFiles.current.has(draftScope)
    )
      return
    const caption = pendingFile?.caption ?? draft
    const submittedFresh = pendingFile?.fresh ?? newTask
    const submittedMentions = pendingFile ? pendingFile.mentions : mentions.length ? mentions : undefined
    const previewChoice = compose.suppressLinkPreview ? { suppressLinkPreview: true } : {}
    let completedFiles = false
    const draftKey = 'draft:' + thread
    const edit = ownerInputRevision(pack, draftKey)
    function clearCaption() {
      if (ownerInputRevision(pack, draftKey) === edit && (ownerInput(pack, draftKey) ?? '') === caption) {
        if (setOwnerInput(pack, draftKey, null) === false) return false
        setOwnerInput(pack, 'draft-no-preview:' + thread, null)
        // The transcript can mount after the composer and its scroll ref is not draft ownership.
        if (loadedDraftScope.current === draftScope) {
          S('')
          F(false)
        }
      }
      return true
    }
    let reservation: Awaited<ReturnType<typeof reserveComposerSend>> | undefined
    if (events && !fileBatch && /^show (?:them|the variants) again[.!]?$/i.test(draft.trim())) {
      const last = [...events]
        .reverse()
        .find((e) => e.kind === 'card' && data?.cards.find((c: Row) => c.id === e.body.id)?.kind === 'choice')
      if (!last) {
        E('No variants in this conversation')
        return
      }
      setTranscriptFollow(false)
      document.getElementById(last.id)?.scrollIntoView({ block: 'start' })
      document.getElementById(last.id)?.querySelector<HTMLButtonElement>('button[data-reopen]')?.click()
    } else {
      sending.current.add(thread)
      let key = fileBatch?.key ?? crypto.randomUUID()
      setSendingMessages((messages) => ({ ...messages, [draftScope]: key }))
      let releaseAttachment: (() => void) | undefined
      try {
        if (fileBatch && durableFiles) {
          E('')
          setSendingFiles((scopes) => [...scopes, draftScope])
          const item = apps.attachment
          const selection = item ? [item.app, item.version, item.id, item.revision] : null
          async function recordRejection(selected: boolean) {
            restoreFiles(draftScope, await fileStorage(selected ? 'markRejected' : 'reject', thread, { key }))
            return true
          }
          // Recover before touching the app. A receipt is positive evidence from
          // the original scope; a missing receipt says nothing about a late send.
          const receipt = pendingFile && (await api.command('attachmentSendStatus', { pack, thread, key }))
          if (receipt?.status === 'rejected') {
            await recordRejection(!!pendingFile?.selection)
            E(`Wolfpack didn’t send this attachment. ${receipt.message}`)
            return
          }
          if (receipt?.status !== 'accepted' || receipt.key !== key) {
            if (pendingFile && JSON.stringify(selection) !== JSON.stringify(pendingFile.selection))
              throw Error(
                'This send is still unconfirmed. Restore the original selected app item to retry, or check Send again for a receipt. Nothing was resent.',
              )
            const attachment = await apps.resolveAttachment()
            releaseAttachment = attachment.close
            // Commit the exact caption, bytes and task mode before the first dispatch.
            const saved: SavedFiles & { created: boolean } = await fileStorage('begin', thread, {
              key,
              pending: {
                caption,
                fresh: submittedFresh,
                selection,
                ...previewChoice,
                ...(submittedMentions && { mentions: submittedMentions }),
              },
            })
            restoreFiles(draftScope, saved)
            const intent = saved.pending!
            if (intent.rejected || JSON.stringify(selection) !== JSON.stringify(intent.selection))
              throw Error('The saved attachment attempt changed. Reopen this chat before sending.')
            const accepted = await act(
              'attachFiles',
              {
                thread,
                key,
                files: saved.files,
                send: true,
                caption: intent.caption,
                suppressLinkPreview: intent.suppressLinkPreview,
                mentions: intent.mentions,
                fresh: intent.fresh,
                appSelection: attachment.selector,
                attachmentRetry: !saved.created,
              },
              true,
              async () => {
                // A rejection of a retry does not settle the earlier attempt.
                if (!saved.created) return false
                return recordRejection(!!intent.selection)
              },
            )
            if (accepted !== key) return
          } else {
            void refresh().catch(() => {})
          }
          completedFiles = true
          if (!clearCaption()) return
          try {
            restoreFiles(draftScope, await fileStorage('finish', thread, { key }))
          } catch {
            E('The attachment was sent, but its retry record could not be cleared. Check Send again for its receipt.')
            return
          }
        } else {
          const attachment = await apps.resolveAttachment()
          releaseAttachment = attachment.close
          if (fileBatch) {
            setSendingFiles((scopes) => [...scopes, draftScope])
            const files = await encodeAttachments(fileBatch.files)
            if (
              !(await act(
                'attachFiles',
                {
                  thread,
                  key,
                  files,
                  send: true,
                  caption: draft,
                  ...previewChoice,
                  mentions: submittedMentions,
                  fresh: newTask,
                  appSelection: attachment.selector,
                },
                true,
              ))
            )
              return
            setFileDrafts((all) => (all[draftScope]?.key === fileBatch.key ? { ...all, [draftScope]: null } : all))
          } else {
            const payload = {
              thread,
              text: draft,
              ...previewChoice,
              mentions: submittedMentions,
              replyTo: replyDraft?.id,
              copiedQuote: replyDraft?.copiedQuote,
              fresh: newTask,
              appSelection: attachment.selector,
            }
            if (!browser && !groupRoom && !council) {
              // Persist identity before dispatch. Retrying an uncertain submission must use the same key,
              // not turn a single owner message into a second task after a dropped reply or a restart.
              const selected = apps.attachment
              reservation = await reserveComposerSend(api.command, draftScope, draft, {
                ...payload,
                // An app view token can change when re-opening the same selected revision.
                appSelection: selected && {
                  app: selected.app,
                  version: selected.version,
                  id: selected.id,
                  revision: selected.revision,
                },
              })
              key = reservation.key
              setSendingMessages((messages) => ({ ...messages, [draftScope]: key }))
            }
            const sent = key
            setSendingTexts((texts) => ({
              ...texts,
              [sent]: { thread, text: draft, at: Date.now(), mentions: submittedMentions, ...previewChoice },
            }))
            if (!(await act('message', { ...payload, key }, true, reservation?.rejectBeforeAcceptance))) {
              setSendingTexts((texts) => {
                const next = { ...texts }
                delete next[sent]
                return next
              })
              return
            }
          }
        }
        setSentMessages((messages) => new Set(messages).add(key))
        window.setTimeout(
          () =>
            setSentMessages((messages) => {
              const next = new Set(messages)
              next.delete(key)
              return next
            }),
          3000,
        )
        setReplyDrafts((drafts) =>
          drafts[draftScope] === replyDraft ? { ...drafts, [draftScope]: undefined } : drafts,
        )
        apps.clearDraftItem()
      } catch (e) {
        setSendingTexts((texts) => {
          const next = { ...texts }
          delete next[key]
          return next
        })
        E((e as Error).message)
        return
      } finally {
        releaseAttachment?.()
        if (fileBatch) setSendingFiles((scopes) => scopes.filter((scope) => scope !== draftScope))
        setSendingMessages((messages) => {
          const next = { ...messages }
          delete next[draftScope]
          return next
        })
        sending.current.delete(thread)
      }
      followAfterSend(thread)
    }
    if (!completedFiles) clearCaption()
    await reservation
      ?.finish()
      .catch(() =>
        E(
          'The message was sent, but Wolfpack could not clear its retry record. Check the conversation before sending the same text again.',
        ),
      )
  }
  return { submit, followAfterSend }
}

export type SendMessageState = ReturnType<typeof useSendMessage>
