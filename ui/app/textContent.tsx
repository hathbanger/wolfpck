import { withoutCardCode } from '../card-approval'
import { ChatReply } from '../ChatReply'
import { LinkPreview } from '../LinkPreview'
import type { Row } from '../cards'
import { Button } from '../Button'
import { quoteSnippet } from '../reply-preview'
import { commandCenterPack } from '../../runtime/command-center-id'
import { displayTime } from '../display-time'
import { ChatAttachments } from '../FileUploads'
import { ReplyActions } from '../ReplyActions'
import { ArrowUpRight } from 'lucide-react'
import { WorkHandoff } from '../WorkHandoff'
import { NoteSources } from '../NoteSources'
import type { ShellState } from './useShell'
import type { NavigationState } from './useNavigation'
import type { ChatEventsState } from './chatEvents'
import type { ConversationLinksState } from './useConversationLinks'
import type { ComposerDraftState } from './useComposerDraft'
import type { ActionsState } from './useActions'
import type { ChatAppsState } from './useChatApps'
import type { RelayRecoveryState } from './relayRecovery'

export function textContent({
  shell,
  compose,
  navigation,
  links,
  actions,
  talk,
  agentApps,
  relays,
  e,
  liveTask,
  ch,
}: {
  shell: ShellState
  compose: ComposerDraftState
  navigation: NavigationState
  links: ConversationLinksState
  actions: ActionsState
  talk: ChatEventsState
  agentApps: ChatAppsState
  relays: RelayRecoveryState
  e: Row
  liveTask: Row | undefined
  ch: NonNullable<ShellState['ch']>
}) {
  const { council, pack, agent, data, thread, E, member } = shell
  const { addPreviewToDraft } = compose
  const { goWorkspace, nav } = navigation
  const { openChiefIntakeSource } = links
  const { act, askTeammate } = actions
  const { events, messageFiles, latestReply } = talk
  const { auditThread, apps, homebaseAuditApp } = agentApps
  const { recoverableMessage } = relays
  const files = messageFiles.get(e.id)
  const summary = liveTask?.result === e.id ? liveTask?.ownerSummary : undefined
  const attached = files && <ChatAttachments event={files} pack={pack} addText={addPreviewToDraft} />
  // Pictures read as part of the message, so they follow its text.
  const pictured = files?.body.files.some((f: Row) => f.type?.startsWith('image/'))
  return (
    <ChatReply
      text={e.author === 'owner' ? withoutCardCode(String(e.body.text)) : e.body.text}
      mentions={e.author === 'owner' ? e.body.mentions : undefined}
      summary={summary ?? undefined}
      full={!!council}
      initiallyExpanded={!liveTask && e.body.defaultView === 'full'}
      agentReply={e.author !== 'owner'}
      pack={pack}
      member={agent?.id}
      sharedOnly={!!ch?.peer || !!data?.groups.some((g: Row) => g.id === thread)}
      onError={E}
      before={
        <>
          {Array.from(
            new Set(
              String(e.body.text)
                .split('\n')
                .filter((line) => line.startsWith('Project document: '))
                .map((line) => line.slice(18)),
            ),
          ).map((path) => (
            <Button key={path} onClick={() => goWorkspace('Runbooks', path)}>
              Open {path}
            </Button>
          ))}
          {e.body.quote &&
            (() => {
              const quote = e.body.quote
              if (quote.sender)
                return (
                  <blockquote className="copied-quote">
                    <strong>{quote.sender}</strong>
                    {quote.external && quote.delivery === 'unverified' && <small> · Delivery unverified</small>}
                    <div>{quote.text}</div>
                  </blockquote>
                )
              const sender = quote.author === 'owner' ? 'You' : (member(quote.author)?.name ?? 'Wolfpack')
              const source = events.find((event) => event.kind === 'text' && event.id === quote.id)
              const snippet = quoteSnippet(String(source?.body.text ?? quote.text ?? ''))
              const content = (
                <>
                  <strong>{sender}</strong>
                  <span>{snippet}</span>
                </>
              )
              return source ? (
                <button
                  type="button"
                  className="message-quote sent-quote"
                  onClick={() => nav(thread, source.id)}
                  aria-label={`Jump to original message from ${sender}: ${snippet}`}
                >
                  {content}
                </button>
              ) : (
                <blockquote className="message-quote sent-quote">{content}</blockquote>
              )
            })()}
          {e.body.residentWin && (e.body.procedure || e.body.sourceThread) && (
            <div className="pack-operation-buttons">
              {e.body.procedure && (
                <Button onClick={() => goWorkspace('Knowledge', e.body.procedure)}>Open recovery steps</Button>
              )}
              {e.body.sourceThread && <Button onClick={() => nav(e.body.sourceThread)}>Open affected chat</Button>}
            </div>
          )}
          {(!e.body.quote?.pack || e.body.quote.pack === pack) && e.body.quote?.thread && e.body.quote?.event && (
            <Button onClick={() => nav(e.body.quote.thread, e.body.quote.event)}>Open original message</Button>
          )}
          {pack === commandCenterPack && e.body.chiefIntake && e.body.quote?.event && (
            <Button onClick={() => void openChiefIntakeSource(e.id)}>Open original message</Button>
          )}
          {!!e.watch_observation && <small className="forwarded-by">Watch update · {displayTime(e.at)}</small>}
          {!pictured && attached}
          {e.body.forwardedFrom && (
            <small className="forwarded-by">Forwarded from {member(e.body.forwardedFrom)?.name ?? 'teammate'}</small>
          )}
        </>
      }
    >
      {pictured && attached}
      {e.author === 'owner' && <LinkPreview text={String(e.body.text)} pack={pack} onError={E} />}
      {e.author !== 'owner' && !ch?.peer && !data?.groups.some((g: Row) => g.id === thread) && (
        <ReplyActions
          key={e.id}
          event={e}
          latest={e.id === latestReply}
          onError={E}
          openToolkit={() => goWorkspace('Toolkit')}
          openWorkspace={() => goWorkspace('Edit Pack')}
          send={async (text, key) => !!(await act('message', { thread, text, key }))}
        />
      )}
      {auditThread === thread && (e.body.auditReport || e.body.auditorUpdate) && (
        <Button onClick={() => apps.open({ app: homebaseAuditApp, title: 'Homebase audit', placement: 'side' })}>
          Open homebase audit <ArrowUpRight size={14} />
        </Button>
      )}
      {e.body.workBrief && <WorkHandoff key={e.id} pack={pack} thread={thread} event={e.id} />}
      {!!e.hasSources && <NoteSources pack={pack} thread={thread} event={e.id} />}
      {recoverableMessage(e)}
      {e.relay_label && (
        <div className="relay-permission">
          Available when {e.relay_audience ?? 'a Pack teammate'} asks{' '}
          <button onClick={() => act('unshareRelay', { thread, id: e.id })}>Stop sharing</button>
        </div>
      )}
      {e.body.draft && <Button onClick={() => askTeammate(e)}>Review question</Button>}
    </ChatReply>
  )
}
