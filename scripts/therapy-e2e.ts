import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { applyProposal, defaultAsk, openSession, saveCase, sessionDetail, submitProposal, therapyTurn } from '../runtime/agent-therapy.ts'
import { setPackAlpha } from '../runtime/command-center-home.ts'
import { saveTeammateProfile } from '../runtime/teammate-profile.ts'
import { Pack } from '../runtime/store.ts'

const [provider, model, out] = process.argv.slice(2)
const binding = { provider: provider === 'codex-exec' ? 'codex-account' : provider, model } as any
const oldRole = `Be the owner's first point of contact for product feedback. When the owner shares feedback, a screenshot or a request, check existing issues with github.issues for duplicates, then draft a buildable issue: title, problem, expected behavior, acceptance criteria. File only when asked. After drafting, use chat.suggest_actions to offer a "File issue" button. If the request is ambiguous, ask the owner with team.ask_owner before drafting.`
const p = new Pack(mkdtempSync(join(tmpdir(), 'therapy-e2e-')), uuid())
const lead = p.agent('Anvil', 'Pack Alpha', 'A', binding)
const alpha = String(p.one('select owner from threads where id=?', lead).owner)
const thread = p.agent('Dibs', oldRole, 'D', binding)
const dibs = String(p.one('select owner from threads where id=?', thread).owner)
saveTeammateProfile(p, dibs, 'Product feedback intake', 'Draft buildable issues and file them on request.', { description: 'Turns owner feedback into GitHub issues.', dayToDay: 'Check duplicates, draft, offer a File issue button, file on request.' })
setPackAlpha(p, alpha)
p.message(thread, 'Make this 10x in usability. [screenshot of the agent work card]')
const task = String(p.one('select id from tasks where owner=? order by rowid desc limit 1', dibs).id)
const root = String(p.one('select root from tasks where id=?', task).root)
const now = Date.now()
p.run("insert into events(id,thread,task,author,kind,body,at) values(?,?,?,?,'text',?,?)", uuid(), thread, task, dibs,
  JSON.stringify({ text: 'Needs your answer: I drafted "Make the agent work card 10x more usable". Want me to file it, and what does 10x mean to you: fewer clicks, clearer status, or both?' }), now)
for (const [tool, outcome] of [['github.issues', 'ok'], ['team.ask_owner', 'ok'], ['chat.suggest_actions', 'ok']])
  p.run("insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome) values(?,'agent',?,'default',?,?,?,?,'core',1,?,?)", uuid(), dibs, thread, uuid(), root, tool, now, outcome)
p.run("update tasks set state='completed' where id=?", task)
p.message(thread, 'no no no DIBS CANNOT WAIT FOR ME TO SAY FILE IT. he MUST ALWAYS post.')

const ask = provider === 'codex-exec'
  ? async (system: string, prompt: string) => {
      const dir = mkdtempSync(join(tmpdir(), 'therapy-codex-'))
      execFileSync('codex', ['exec', '-m', model, '--skip-git-repo-check', '-s', 'read-only', '-o', join(dir, 'out.txt'), '-'], { cwd: dir, input: system + '\n\n' + prompt, stdio: ['pipe', 'ignore', 'ignore'], timeout: 240000 })
      return (await import('node:fs')).readFileSync(join(dir, 'out.txt'), 'utf8')
    }
  : defaultAsk(p, dibs, async () => { throw Error('no broker in this test') })
const who = { actor: 'agent' as const, member: alpha }
const log: any = { provider, model, turns: [] }
const t0 = Date.now()
const { session } = openSession(p, who, { member: dibs, tasks: [task], note: 'The owner corrected Dibs: "DIBS CANNOT WAIT FOR ME TO SAY FILE IT. he MUST ALWAYS post." Dibs drafted, asked what 10x means and offered a File issue button instead of filing.' })
const messages = [
  'The owner had to shout at you after this run. Walk me through what you did and why, from your instructions and profile, not from guesses.',
  'What is the smallest lasting change so that every report gets filed in the same turn, including vague ones like "make this 10x"? Say what you should do instead of asking, and propose the edit and a regression check.',
  'Before I submit: does anything else in your instructions or profile still pull you back toward waiting? If so, fix it in the proposal.',
]
let last: any
for (const message of messages) {
  const s = Date.now()
  try { last = await therapyTurn(p, who, { session, message }, ask) } catch (e) { log.turns.push({ message, error: String(e), ms: Date.now() - s }); break }
  log.turns.push({ message, ms: Date.now() - s, reply: last.reply, cause: last.cause, proposal: last.proposal && { diff: last.proposal.diff, reason: last.proposal.reason, passed: last.proposal.passed, before: last.proposal.before, rehearsal: last.proposal.rehearsal }, suggestedCase: last.suggestedCase })
  if (last.proposal?.passed && message === messages[2]) break
}
const detail = sessionDetail(p, session)
if (detail.proposal?.passed) {
  const suggested = log.turns.map((t: any) => t.suggestedCase).filter(Boolean).at(-1)
  try {
    saveCase(p, who, { session, expect: suggested ?? { mustCall: ['github.create_issue'], mustNotCall: ['chat.suggest_actions', 'team.ask_owner'] } })
    log.submitted = (await submitProposal(p, who, { session, summary: 'Role and profile said file on request; now every report is filed in the same turn.' }, ask)).state
    log.applied = applyProposal(p, { actor: 'owner' }, { session, proposal: sessionDetail(p, session).proposal!.id })
    log.roleAfter = String(p.one('select role from agents where id=?', dibs).role)
    log.profileAfter = p.one('select ownership, dayToDay from teammate_profiles where member=?', dibs)
  } catch (e) { log.applyError = String(e) }
}
log.state = sessionDetail(p, session).state
log.totalMs = Date.now() - t0
writeFileSync(out, JSON.stringify(log, null, 2))
console.log(JSON.stringify({ provider, state: log.state, turns: log.turns.map((t: any) => ({ ms: t.ms, cause: t.cause, error: t.error?.slice(0, 200), passed: t.proposal?.passed, before: t.proposal?.before?.pass })), applyError: log.applyError, totalMs: log.totalMs }))
process.exit(0)
