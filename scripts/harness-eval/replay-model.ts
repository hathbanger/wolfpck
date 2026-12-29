import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { accountTurn, ceremonyTurn } from '../../runtime/codex-account.ts'
import { goalForTask } from '../../runtime/durable-goals.ts'
import { goalAssessmentInstructions, goalEvidencePrompt, goalVerdict } from '../../runtime/owner-goal-assessment.ts'
import {
  checkedScreen,
  ownerWords,
  safeQuestion,
  screenInstructions,
  screenPrompt,
  screenTimeout,
} from '../../runtime/question-screen.ts'
import type { Pack } from '../../runtime/store.ts'
import { scrub, toolId, type Row } from '../../runtime/toolkit/contracts.ts'
import { agentPrincipal, checkAccessPolicy } from '../../runtime/toolkit/host.ts'

export type Reader = (model: string, system: string, prompt: string) => Promise<string>
export const readModel: Reader = async (model, system, prompt) => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-replay-'))
  try {
    process.env.WOLFPACK_CODEX_ACCOUNT_HOME ??= process.env.CODEX_HOME || join(homedir(), '.codex')
    const packDir = join(root, 'data', 'packs', 'replay')
    mkdirSync(packDir, { recursive: true })
    const timeout = system === screenInstructions ? screenTimeout : 45000
    const signal = AbortSignal.timeout(timeout)
    const input = {
      model,
      packDir,
      owner: crypto.randomUUID(),
      thread: crypto.randomUUID(),
      ephemeral: true,
      isolatedReader: true,
      effort: 'low' as const,
      system,
      prompt,
      signal,
      deadline: performance.now() + timeout,
      reserve: () => signal.throwIfAborted(),
      opened: () => {},
    }
    const result =
      system === screenInstructions
        ? await ceremonyTurn({ ...input, ceremony: 'question-screen' })
        : await accountTurn(input)
    if (!result.text) throw Error()
    return result.text
  } catch {
    throw Error('Provider unavailable')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

function taskForSample(p: Pack, id: string) {
  return p.rows(
    `select t.* from tasks t join roster_agents a on a.id=t.owner join active_threads th on th.id=t.thread
    where t.id=? and json_extract(a.binding,'$.provider')='codex-account' and not context_expired(t.id)
    and not exists(select 1 from events e join hidden_messages h on h.event=e.id where e.task=t.id)`,
    id,
  )[0]
}

export async function replayQuestion(p: Pack, row: Row, model: string, read: Reader) {
  const task = taskForSample(p, row.task)
  if (!task) return
  const asked = JSON.parse(p.one('select scope from cards where id=? and task=?', row.id, row.task).scope)
  if (!asked.question) return
  const said = ownerWords(p, task, row.position)
  if (!said.length) return
  const raw = await read(model, screenInstructions, screenPrompt(said, safeQuestion(asked)))
  if (!taskForSample(p, row.task) || JSON.stringify(ownerWords(p, task, row.position)) !== JSON.stringify(said)) return
  return {
    task: row.task,
    before: row.screen ? 'settled' : 'asked',
    overruled: !!row.screen && row.state === 'submitted',
    after: checkedScreen(raw, said) ? 'settled' : 'asked',
  }
}

export async function replayGoal(p: Pack, row: Row, model: string, read: Reader) {
  const task = taskForSample(p, row.task)
  const goal = task && goalForTask(p, row.task)
  if (!goal) return
  const body = JSON.parse(p.one('select body from events where id=?', row.id).body)
  const automatic = body.nomination.startsWith('deliverable:')
  const nomination = automatic
    ? undefined
    : p.rows(
        `select body from events where id=? and task=? and kind='goal_evidence' and author='system' and rowid<?`,
        body.nomination,
        row.task,
        row.position,
      )[0]
  if (!automatic && !nomination) return
  const nominated = nomination && JSON.parse(nomination.body)
  const run = automatic ? body.nomination.slice('deliverable:'.length) : nominated.run
  if (
    !p.rows(
      `select 1 from segments where id=? and task=? and not context_expired(id)
    and json_extract(binding,'$.provider')='codex-account'`,
      run,
      row.task,
    ).length
  )
    return
  const evidence = automatic
    ? p
        .rows(
          `select json_extract(body,'$.id') id from events where task=? and kind='goal_receipt'
    and author='system' and json_extract(body,'$.run')=? and rowid<? order by rowid desc limit 12`,
          row.task,
          run,
          row.position,
        )
        .map((r) => r.id)
    : nominated.evidence
  // Older waiting verdicts did not retain the attempted deliverable.
  if (automatic && !body.finalText && body.deliverable !== false) return
  const finalText = automatic && body.deliverable !== false ? body.finalText : undefined
  if (finalText && (Buffer.byteLength(finalText) > 12000 || scrub(finalText) !== finalText)) return
  if (!evidence.length && !finalText) return
  const promptForTask = () => {
    if (!taskForSample(p, row.task)) return
    const principal = agentPrincipal(p, task, run)
    return goalEvidencePrompt(p, task, run, goal.original_criteria, evidence, !automatic, finalText, (tool, input) => {
      try {
        checkAccessPolicy(p, principal, toolId(tool), input)
        return true
      } catch {
        return false
      }
    })
  }
  const prompt = promptForTask()
  if (!prompt || scrub(prompt) !== prompt) return
  let failed = false
  const swarm = !!p.rows('select 1 from swarm_sessions where root=?', task.root).length
  const { result } = await goalVerdict(prompt, swarm, async (text) => {
    try {
      return await read(model, goalAssessmentInstructions, text)
    } catch {
      failed = true
      return ''
    }
  })
  if (failed) throw Error('Provider unavailable')
  if (promptForTask() !== prompt) return
  return { task: row.task, before: body.verdict as string, after: result }
}
