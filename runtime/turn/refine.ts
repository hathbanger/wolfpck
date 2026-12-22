import { swarmReadyForAssessment } from '../swarm-board.ts'
import { assessOwnerGoal, goalAssessmentInstructions } from '../owner-goal-assessment.ts'
import { toolId } from '../toolkit/contracts.ts'
import { access } from '../toolkit/host.ts'
import { join } from 'node:path'
import { accountTurn } from '../codex-account.ts'
import { nativeTurn } from '../codex-turn.ts'
import { claudeCodeReply } from '../claude-code.ts'
import { runAntigravityTask } from '../antigravity.ts'
import { followThrough, followThroughNote, promisesFollowUp, unbackedPromise } from '../follow-through.ts'
import { metered } from '../model-usage.ts'
import { taskExpired } from '../source-context.ts'
import { awakeNow } from '../awake-clock.ts'
import type {
  Turn,
  TurnSelection,
  TurnConversation,
  TurnRequest,
  TurnAccess,
  TurnPrompt,
  TurnSources,
  TurnReply,
} from './plan.ts'

export async function refineReply(
  turn: Turn,
  plan: TurnSelection & TurnConversation & TurnRequest & TurnAccess & TurnPrompt & TurnSources & TurnReply,
) {
  const { engine, controller, p, t } = turn
  const {
    readNotebookOnly,
    memory,
    result,
    expectedQuote,
    checkSources,
    followup,
    principal,
    ownerGoal,
    segment,
    deadline,
    live,
    accountMode,
    claudeMode,
    nativeMode,
    antigravityMode,
    personal,
    composing,
  } = plan
  const { binding } = live
  // A model can drop punctuation or a prefix when reading even a single
  // literal. A direct owner readback has an authoritative versioned source.
  // Never substitute a longer notebook or use this fallback in a peer turn.
  if (readNotebookOnly && /\b(?:exact|verbatim|as written)\b/i.test(t.input)) {
    const literal = memory.body?.trim() ?? ''
    if (/^\S{1,240}$/u.test(literal) && !result.text.includes(literal)) result.text = literal
    else if (!literal && !/\bempty\b/i.test(result.text)) result.text = 'My private notebook is empty.'
  }
  if (expectedQuote && !result.text.includes(expectedQuote)) {
    checkSources()
    if (taskExpired(p, followup!.answerTask))
      throw Error('The source of the teammate’s reply changed. Retry the lookup.')
    result.text = `I heard back from ${followup!.teammate}. Their exact words were “${expectedQuote}”`
  }
  if (principal.swarmRole === 'coordinator' && !swarmReadyForAssessment(p, principal)) {
    result.text +=
      '\n\n_Swarm completion is unverified: the host needs authorized board reads and tracked replies from every enrolled worker (at least two)._'
  } else if (ownerGoal && ownerGoal.state !== 'done') {
    const assessment = await assessOwnerGoal(
      p,
      t,
      segment,
      (id, input) => {
        try {
          checkSources()
          access(p, principal, toolId(id), input)
          return true
        } catch {
          return false
        }
      },
      async (prompt) => {
        const until = Math.min(deadline, awakeNow() + 45_000)
        const signal = AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(Math.max(1, Math.ceil(until - awakeNow()))),
        ])
        const dir = join(p.dir, 'native', 'goal-assessment', segment)
        let nativeReserved = false
        const common = {
          model: binding.model,
          prompt,
          system: goalAssessmentInstructions,
          signal,
          reserve: () => {
            signal.throwIfAborted()
            if (nativeReserved) throw Error('Goal assessment permits one host reservation.')
            checkSources()
            p.reserve(t, true)
            nativeReserved = true
          },
          opened: () => p.guard(t),
        }
        return (
          await metered(
            p,
            {
              member: t.owner,
              task: t.id,
              root: t.root,
              surface: 'goal-assessment',
              provider: String(binding.provider),
              model: binding.model,
              effort: accountMode ? 'low' : (binding.effort ?? null),
            },
            async () => {
              if (accountMode)
                return accountTurn({
                  ...common,
                  packDir: p.dir,
                  owner: t.owner,
                  thread: segment,
                  deadline: until,
                  effort: 'low',
                  answerOnly: true,
                  ephemeral: true,
                })
              if (claudeMode) {
                common.reserve()
                return claudeCodeReply({ ...common, effort: binding.effort })
              }
              if (nativeMode) return nativeTurn({ ...common, dir, executable: 'codex' })
              if (antigravityMode)
                return runAntigravityTask({
                  model: binding.model,
                  signal,
                  brief: goalAssessmentInstructions + '\n\n' + prompt,
                  reserve: common.reserve,
                  opened: common.opened,
                })
              let requested = false
              return engine.runModel({
                dir,
                binding,
                instructions: goalAssessmentInstructions,
                prompt,
                signal,
                tools: [],
                request: (body) => {
                  signal.throwIfAborted()
                  if (requested) throw Error('Goal assessment permits one provider request.')
                  requested = true
                  checkSources()
                  const ref =
                    binding.provider === 'ollama'
                      ? ''
                      : p.one(
                          'select ref from grants where member=? and scope=? and enabled=1 order by rowid desc limit 1',
                          t.owner,
                          binding.provider,
                        ).ref
                  p.reserve(t)
                  const payload = JSON.parse(body)
                  if (binding.provider === 'openai') payload.max_output_tokens = 384
                  else payload.max_tokens = 384
                  return engine.broker('provider', {
                    pack: p.id,
                    member: t.owner,
                    binding,
                    ref,
                    body: JSON.stringify(payload),
                  })
                },
              })
            },
          )
        ).text
      },
      result.text,
      () => principal.swarmRole !== 'coordinator' || swarmReadyForAssessment(p, principal),
    )
    if (assessment === 'met') result.text += '\n\n_Wolfpack assessed the scoped evidence and closed this goal._'
    else if (assessment === 'waiting')
      result.text += '\n\n_Wolfpack did not establish completion from the submitted evidence._'
    if (assessment !== 'met')
      result.text += '\n\n_To supply new evidence without starting over: `/goal evidence ' + t.id + ' <new evidence>`._'
  }
  if (
    personal &&
    !t.parent &&
    !composing &&
    promisesFollowUp(result.text) &&
    unbackedPromise(result.text, followThrough(p, { id: t.id, thread: t.thread, owner: t.owner }), t.input)
  )
    result.text = result.text.trimEnd() + '\n\n_' + followThroughNote + '_'
}
