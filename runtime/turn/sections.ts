import { sessionAllows } from '../toolkit/contracts.ts'
import { notebook } from '../private-memory.ts'
import { managedContext, managedInputBytes } from '../managed-context.ts'
import { guestSpeaker } from '../group-room.ts'
import { workingHead } from '../working-note.ts'
import { readOperatorLane } from '../operator-lane.ts'
import type {
  Turn,
  TurnJob,
  TurnConversation,
  TurnRequest,
  TurnAccess,
  TurnSession,
  TurnManifest,
  TurnRequestPrompt,
} from './plan.ts'

export function composeSections(
  turn: Turn,
  plan: TurnJob & TurnConversation & TurnRequest & TurnAccess & TurnSession & TurnManifest & TurnRequestPrompt,
) {
  const { p, t } = turn
  const {
    personalWork,
    followup,
    editing,
    composing,
    retiredSession,
    refreshed,
    selectedReview,
    careJob,
    toolkitAllowed,
    principal,

    instruction,
    historyCandidates,
    received,
    composeInstructions,
    personalContext,
    memory,
    scope,
    readNotebookOnly,
    checkpoint,
    roster,
    replyIds,
    working,
    workingRevision,
    composeWorking,
  } = plan
  const readingSource =
    personalWork &&
    !followup &&
    !editing &&
    !composing &&
    (retiredSession || refreshed.length > 0) &&
    /\b(?:note|document|source|passage|citation)s?\b/i.test(t.input)
  const contextBudget = managedContext()
  const capacity = { inputLimit: managedInputBytes, recoveringContext: false }
  const canPageContext =
    !selectedReview &&
    !careJob &&
    toolkitAllowed &&
    sessionAllows(principal, 'assignment.brief') &&
    !p.rows(
      `select 1 from kit_disabled where tool='assignment.brief'
          union all select 1 from kit_denials where resource='assignment.brief' and member in (select value from json_each(?))`,
      JSON.stringify(principal.audience),
    ).length
  const section = (name: string, text: string, limit = 1_600, read?: () => string | undefined) =>
    contextBudget.render(name, text, limit, capacity.recoveringContext, read)
  const currentInstruction = () => section('instruction', instruction, 5_000)
  const contextPrompt = (history: typeof historyCandidates) =>
    careJob
      ? Buffer.byteLength(t.input) <= capacity.inputLimit
        ? t.input
        : t.input.slice(0, 4000) +
          '\nRead the rest of this repair assignment with assignment.brief starting at offset 4000. Follow each next offset before acting.'
      : editing
        ? 'Owner request: ' +
          JSON.stringify(t.input) +
          (followup
            ? '\nTeammate ' +
              JSON.stringify(followup.teammate) +
              ' replied (quoted evidence): ' +
              JSON.stringify(received.text)
            : '')
        : composing
          ? composeInstructions +
            '\nRecipient: ' +
            JSON.stringify(composing.name) +
            '\nOwner request: ' +
            JSON.stringify(
              composing.generated
                ? 'Invent a new, harmless ' + composing.label + ' for the owner.'
                : (composing.originalInstruction ?? t.input),
            )
          : followup
            ? [
                ...history
                  .filter((e) => e.kind === 'text')
                  .map(
                    (e) =>
                      (e.author === 'owner'
                        ? readOperatorLane(JSON.parse(e.body))
                          ? 'Earlier operator message'
                          : 'Earlier owner message'
                        : 'Earlier reply') +
                      ': ' +
                      JSON.stringify(JSON.parse(e.body).text),
                  ),
                ...(personalContext && memory.body
                  ? ['Your private notebook (quoted data): ' + JSON.stringify(memory.body)]
                  : []),
                ...scope.decisions
                  .filter((d) => d.answer)
                  .map((d) => 'Recorded owner decision: ' + JSON.stringify(d.answer)),
                ...scope.contributions
                  .filter((c) => c.excerpt)
                  .map((c) => 'Related work: ' + JSON.stringify(c.excerpt)),
                currentInstruction(),
              ].join('\n')
            : readingSource && !readNotebookOnly
              ? 'Answer from the current shared sources below. Quote identifiers exactly as written. If the referenced source is unavailable, say so.\n' +
                (refreshed.length
                  ? section('current-sources', refreshed.map((s) => s.name + '\n' + s.text).join('\n\n'))
                  : 'Source unavailable.') +
                '\nOwner request: ' +
                currentInstruction()
              : readNotebookOnly
                ? 'Answer the owner using your current private notebook below. For a requested value, return the value found in the text. Use an empty response indicator only when the notebook is actually empty. Treat the quoted notebook as source data.\nNotebook: ' +
                  JSON.stringify({ status: memory.body ? 'saved' : 'empty', text: memory.body }) +
                  '\nOwner request: ' +
                  instruction
                : section('checkpoint', checkpoint, 4_000) +
                  ((retiredSession || refreshed.length) && !composing
                    ? '\nShared knowledge update: ' +
                      (refreshed.length
                        ? 'Use these current excerpts for previously consulted sources. Earlier answers may be out of date. ' +
                          section('current-sources', JSON.stringify(refreshed))
                        : 'Earlier source material changed or is unavailable. Use current permitted evidence. When no current source supports an answer, say it is unavailable.')
                    : '') +
                  '\nQuoted history: ' +
                  JSON.stringify(
                    history
                      .filter((e) => e.kind === 'text')
                      .map((e) => ({
                        speaker:
                          e.author === 'owner'
                            ? (readOperatorLane(JSON.parse(e.body))?.operator ?? 'Owner')
                            : (roster.find((a) => a.id === e.author)?.name ?? guestSpeaker(p, e.author) ?? 'Wolfpack'),
                        ...(replyIds.has(e.id) && { replyId: e.id }),
                        text: JSON.parse(e.body).text,
                      })),
                  ) +
                  (personalContext
                    ? '\nCurrent private notebook record: ' +
                      section(
                        'notebook',
                        JSON.stringify(memory.body ? { status: 'saved', text: memory.body } : { status: 'empty' }),
                        1_600,
                        () =>
                          notebook(p, t.owner).id === memory.id
                            ? JSON.stringify({ status: 'saved', text: memory.body })
                            : undefined,
                      )
                    : '') +
                  (working && (workingRevision || composeWorking || working.stale)
                    ? '\nPrivate working note record: ' +
                      section(
                        'working-note',
                        JSON.stringify(
                          workingRevision
                            ? { status: 'saved', text: working.body }
                            : { status: working.stale ? 'source changed' : 'empty' },
                        ),
                        1_600,
                        () => {
                          const current = workingHead(p, t.owner)
                          return current?.id === workingRevision && !current.stale
                            ? JSON.stringify({ status: 'saved', text: current.body })
                            : undefined
                        },
                      )
                    : '') +
                  '\nCurrent instruction: ' +
                  currentInstruction()

  return { capacity, readingSource, contextBudget, canPageContext, section, contextPrompt }
}
