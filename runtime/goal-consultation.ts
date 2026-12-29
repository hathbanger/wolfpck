import { isWorkshopEngineer } from './conversation-profile.ts'
import { createHash } from 'node:crypto'
import { inheritAccess } from './toolkit/access.ts'
import { rememberSources, sourcesFor } from './source-context.ts'
import { handoffKey } from './workshop/operational-feed.ts'
import { routineHandoffOrigin } from './chat-routines.ts'
import { registeredModelEvaluator } from './workshop/model-evaluations.ts'
import { feedbackReviewTarget, ownerAnswersNaming, ownerRequestFor, publishedReviewTarget } from './pr-review-handoff.ts'
import { deferredDelivery } from './relay-memory.ts'
import { bindingSchema, limits, type Pack } from './store.ts'
import { approvedPlans, chainMembers, handoffChain, ownerAnswers } from './toolkit/owner-chain.ts'
import { envelopeTextLimit } from './pack-envelope.ts'
import { assignableTools } from './extensions/registry.ts'
import { agentKeptFromTeam, consultationReplies, implementationIssue, recommendationIssue, keptFromTeam, permitsSharedEvidence, sentryHandoffIssue, workBrief } from './work-handoffs.ts'
import { coordinationResources, mayPublishCoordination } from './job-coordination.ts'
import { swarmCriteria } from './swarm-state.ts'
import { withoutHowlBackground } from './howl-background.ts'
import { reconcileSources } from './source-context.ts'
import { buildQuestions, dependencyQuestions } from './toolkit/assignment-options.ts'
import { githubItemLink, githubIssueLinks } from './toolkit/evidence-url.ts'
import { chiefAssignmentOrigin, chiefRequestsOwnerReport, chiefRequestsHostedReport } from './command-center.ts'
import { pageLinks } from './pages.ts'
import { addressDen } from './dens.ts'
import { packAlphaContacts } from './command-center-home.ts'
import { packWorkload, type MemberWorkload } from './pack-workload.ts'
import {
  namedTeammates,
  addressedSpecialists,
  ownerCommandText,
  orderedDeliveryStep,
  wantsQuestionDraft,
  type Teammate,
} from './consultation.ts'
import {
  KitError,
  scrub,
  explicitlyReadOnly,
  type Principal,
  type Row,
} from './toolkit/contracts.ts'

const restricted =
  /\b(?:private|privately|confidential|secret|credential|password|off the record|between us|solo|alone|yourself|on your own|independently|no tools|without (?:using )?tools|without (?:asking|contacting|messaging|consulting|help|sharing)|no (?:contact|consultation|outreach|teammates?)|(?:do not|don['’]?t|never) (?:ask|contact|consult|involve|share|send|tell|use tools|reach out|message|talk to|loop in)|unless|only if|wait until|when i approve|after (?:my|i) (?:approval|approve)|hypothetical|pretend|roleplay|example (?:of|request)|hold off|until (?:i|we) (?:say|ask|approve)|no need to (?:ask|contact)|without (?:my|our) approval)\b/iu

export type SharingBlock = 'solo' | 'privacy' | 'contact' | 'condition' | 'example' | 'transcript' | 'draft' | 'credential' | 'empty' | 'chief'

// Each entry names the kind of wording that stops a handoff. The kinds are fixed
// text: the denial never repeats what the owner wrote.
const restrictedKinds: ReadonlyArray<[SharingBlock, RegExp]> = [
  ['privacy', /^(?:private|privately|confidential|secret|credential|password|off the record|between us)$/iu],
  ['solo', /^(?:solo|alone|yourself|on your own|independently|no tools|without (?:using )?tools|(?:do not|don['’]?t|never) use tools)$/iu],
  ['condition', /^(?:unless|only if|wait until|when i approve|after |hold off|until |without (?:my|our) approval)/iu],
  ['example', /^(?:hypothetical|pretend|roleplay|example )/iu],
]

const transcriptReference = /\btranscripts?\b/iu
const transcriptComponent = /\btranscript(?=[ \t-]+(?:cach(?:e|ing)|diff(?:ing|s)?|hydration|layout|loading|paginat(?:ion|ing)|parsing|projection|refresh(?:es)?|render(?:er|ing)?|reuse|routing|scroll(?:ing)?|search|serialization|sorting|stor(?:age|ing)|sync(?:ing)?|virtualization)\b)/giu
const transcriptSourceFile = /(^|[\s(`'"“])((?:\/?[\w.-]+\/)+[\w.-]*?)\btranscript\b(?=[\w.-]*\.(?:[cm]?[jt]sx?|swift|rs|py)(?![\w/-]|\.[\w.-]))/giu
const transcriptMaterial = /\b(?:attached|copied|forwarded|full|pasted|raw|verbatim)\s+(?:(?:chat|conversation|meeting)\s+)?transcripts?\b|\btranscripts?\s*(?::|(?:below|follows)\b)/iu
const transcriptOutput = /\b(?:attach|copy|extract|forward|include|paste|quote|send|share|summari[sz]e)\b[^.!?\n]{0,80}\btranscripts?\b[^.!?\n]{0,35}\b(?:contents|excerpts?|lines|matches|messages|output|results|text)\b/iu
const quotedExchange = /^\s*["“‘'][\s\S]*["”’']\s*$|(?:^|\n)[ \t]*(?:>|\[\d{1,2}:\d{2}(?::\d{2})?[^\n\]]*\])|(?:^|\n)[ \t]*[\p{Lu}][\p{L}\p{M}.'’ -]{0,40}:[ \t]+[^\n]+\n[ \t]*[\p{Lu}][\p{L}\p{M}.'’ -]{0,40}:[ \t]+/u

function referencesTranscriptMaterial(text: string) {
  if (!transcriptReference.test(text)) return false
  if (transcriptMaterial.test(text) || transcriptOutput.test(text) || quotedExchange.test(text)) return true
  // Product operations and source filenames can name the feature. Remove the
  // name only for this check, and check every other reference independently.
  return transcriptReference.test(text.replace(transcriptComponent, '').replace(transcriptSourceFile, '$1$2'))
}

// The same later wording that takes an answer back in pr-review-handoff.ts.
const takesBack = /^\s*(?:no|nope|nah)\b|\b(?:if|unless|until|never|not|don['’]?t|stop|cancel|wait|hold|skip|hypothetical|pretend|without posting|instead of|(?:once|after|when|before) (?:i|we))\b/i
const negated = /\b(?:no|not|never|without|stop|cancel|skip|hold|don['’]?t|won['’]?t|shouldn['’]?t|can['’]?t)\b/i
// "Don't review PR 27" contains "review PR 27", so a quote counts only when nothing before it in its sentence says no.
export const grantsPassage = (answer: string, topic: string) => {
  const at = answer.indexOf(topic)
  return at >= 0 && !negated.test(answer.slice(0, at).split(/[.!?;\n]/).at(-1)!)
}
// An answer that refuses the work or waits on something approves nothing. One that only limits it, such as
// "review it but don't change anything", still travels: the limit is enforced on the teammate too.
const refusesWork = /^\s*(?:no|nope|nah|stop|cancel|wait|hold|not (?:yet|now))\b|\b(?:if|unless|until|hypothetical|pretend|instead of|(?:once|after|when|before) (?:i|we))\b|\b(?:don['’]?t|do not|never)\s+(?:[\w’']+\s+){0,2}?(?:have|ask|tell|get|send|assign|start|run|do)\b/i

// True when the owner wrote a later “stop” or “don't” after every time they gave this answer.
export function answerTakenBack(p: Pack, tasks: string[], thread: string, answer: string) {
  const given = p.rows(`select e.rowid position,e.thread from events e
    join cards c on c.id=json_extract(e.body,'$.request') and c.task=e.task and c.state='submitted'
    where e.task in (select value from json_each(?)) and e.author='owner' and e.kind='text'
      and json_extract(e.body,'$.text')=? and not exists(select 1 from hidden_messages where event=e.id)`, JSON.stringify(tasks), answer)
  return given.every(row => p.rows(`select json_extract(body,'$.text') text from events
    where rowid>? and thread in (?,?) and author='owner' and kind='text'`, row.position, row.thread, thread)
    .some(later => takesBack.test(String(later.text))))
}

// A bare yes names no work, so it is never one of the texts a lead can hand on.
const bareYes = /^(?:yes|yesh|yep|yeah|yup|ok(?:ay)?|sure|go ahead|do it)[\s.!]*$/iu

// What the owner told this lead to do when answering its question cards, leaving out refusals and withdrawn answers.
const ownerInstructions = (p: Pack, tasks: string[], thread: string, name: string): string[] =>
  tasks.flatMap(id => ownerAnswers(p, id)).filter(text => consultationBrief(text, name) && !bareYes.test(text.trim()) &&
    !refusesWork.test(text) && !answerTakenBack(p, tasks, thread, text))

// Wolfpack opens some jobs itself, quoting what agents wrote. The owner did not write that opening, so its wording
// cannot be them asking for secrecy, and their answer naming a teammate is the instruction. It opens only that teammate.
export function answeredHandoffs(p: Pack, task: Row, name: string, tasks: string[] = [task.id]): { text: string; members: Teammate[] }[] {
  if (task.parent || !p.rows(`select 1 from events where task=? and thread=? and author='system' and kind='text'
      and json_extract(body,'$.text')=?`, tasks.at(-1)!, task.thread, task.input).length ||
      p.rows(`select 1 from events where task=? and author='owner' and kind='text' and json_extract(body,'$.text')=?`,
        tasks.at(-1)!, task.input).length) return []
  const others = (p.rows('select id,name from roster_agents') as Teammate[]).filter(member => member.id !== task.owner)
  return ownerInstructions(p, tasks, task.thread, name)
    .map(text => ({ text, members: namedTeammates(text, others) })).filter(({ members }) => members.length)
}

const questions = {
  revision: 'Which exact commit, checkout or identifiable build should I test for',
  implement: 'Implement the requested change',
  recommendation: 'What would you recommend for',
  constraint: 'Which constraints apply to',
  fact: 'What confirmed information do you have about',
  review: 'What would you flag in a review of',
  plan: 'Prepare or revise the requested plan for',
  closeout: 'Finalize the reviewed plan for',
}

const usefulResult = {
  revision: 'Return the revision or local build identity and how to exercise it. Identify any uncommitted changes relevant to the test.',
  implement: 'Make the requested changes in the Pack homebase, verify them and return the changed files and test results.',
  recommendation: 'Give a recommendation, the evidence behind it, and any remaining uncertainty.',
  constraint: 'Identify the applicable constraint, its source, and what it changes for this work.',
  fact: 'Return the confirmed fact and its source, or identify the evidence still missing.',
  review: 'Identify concrete findings, their evidence, and what would resolve them.',
  plan: 'Return the plan, first step, verification and any open decisions. Address attached findings when revising a plan.',
  closeout: 'Return the final plan, the review outcomes and any unresolved decisions.',
}

// The question uses a passage from the owner assignment. Reply attachments
// travel as references and are resolved for each specialist in the work brief.
export function consultationBrief(raw: string, agent: string) {
  return shareableBrief(raw, agent).brief
}

// Names why consultationBrief refused the same text, for the denial message.
export function consultationBlock(raw: string, agent: string): SharingBlock | undefined {
  return shareableBrief(raw, agent).block
}

function shareableBrief(raw: string, agent: string): { brief?: string; block?: SharingBlock } {
  const text = ownerCommandText(withoutHowlBackground(raw), agent).trim()
  const swarm = swarmCriteria(text)
  const scope = text
    // The compound describes the exercise, not who may work on it.
    .replace(/\bstand-alone(?= exercise\b)/giu, 'standalone')
    // "Leave any uncommitted files alone" protects work on disk, not who may do the job.
    // Only listed objects count, so a person or a bare "leave it alone" stays restricted.
    .replace(/\bleave\s+(?:(?:any|all|of|the|my|our|your|these|those|this|that|other|existing|uncommitted|untracked|unstaged|staged|unrelated|modified|dirty|local|open)\s+){0,5}(?:files?|changes?|edits?|branch(?:es)?|commits?|worktrees?|checkouts?|director(?:y|ies)|folders?|repos?|repositor(?:y|ies)|prs?|pull requests?|issues?|tests?|code|config|settings|docs)\s+alone\b/giu, '')
    // A standalone disk constraint can also qualify a folder by its path or location.
    // Change only the solo-work cue for this check; keep inspecting the path and keep
    // the original words for exact quotes. This does not grant access to the folder.
    .replace(/((?:^|[.!?\n][ \t]*)(?:please )?leave (?:the )?(?:`(?:~|\.{1,2})?\/(?:[\w.-]+\/)*[\w.-]+\/?` (?:folder|directory)|(?:folder|directory) on disk) )alone(?=$|[.!?\n])/giu, '$1untouched')
    // "Several small PRs, each useful alone" describes the deliverables, not who may work on them.
    .replace(/\b(each|every one|all)(\s+(?:of\s+(?:them|these|which)\s+)?(?:is\s+|are\s+)?(?:useful|usable|valuable|complete|reviewable|shippable|mergeable|releasable))\s+(?:alone|independently)\b/giu, '$1$2')
    // In a canonical macOS temporary path, "private" is a filesystem prefix.
    // Keep checking the rest of the path and keep the original text for the handoff.
    .replace(/(^|[\s([{=:"'`“‘])\/private(?=\/(?:tmp|var\/tmp|var\/folders\/[\w-]{2}\/[\w-]+\/T)\/)/gmu, '$1')
    // A standalone instruction to protect invite credentials limits the evidence
    // a teammate can receive. It does not prevent a separate QA handoff.
    .replace(/(^|[.!?\n]\s*)keep (?:(?:[\p{L}\p{N}_-]+['’]s real invite and )?(?:(?:all|any)(?: other)? )?)(?:tokens|credentials) private(?=$|[.!?])/gimu, '$1')
    .replace(/\bthen (?:check|review|verify) (?:it|the (?:plan|draft|proposal|result)) yourself\b/giu, '')
    // Independence belongs to the named recipient in this clause.
    .replace(/(\bask\s+@?[\p{L}][\p{L}\p{N}_-]*(?:\s+[\p{L}][\p{L}\p{N}_-]*){0,2}\s+to\s+)independently\b/giu, '$1')
    // The same holds when the owner assigns the work to someone by name. The name must be
    // capitalised or tagged, so "you have to independently review it" stays with the agent,
    // and a refusal earlier in the sentence ("do not have Robin ...") stays a refusal.
    .replace(/(?<!\b(?:[Dd]o not|[Dd]on['’]?t|[Nn]ever|[Nn]ot|[Cc]annot|[Cc]an['’]?t|[Ww]ithout|[Aa]void)\b[^.!?\n]*)(\b(?:(?:[Aa]ssign|[Gg]et|[Tt]ell)\s+(?:@[\p{L}]|(?!(?:I|You|It|This|That|Them|Me|Us)\b)\p{Lu})[\p{L}\p{N}_-]*\s+to|[Hh]ave\s+(?:@[\p{L}]|(?!(?:I|You|We|They|It|This|That|Them|Me|Us)\b)\p{Lu})[\p{L}\p{N}_-]*)\s+)independently\b/gu, '$1')
    // A whole sentence that only keeps secrets out of the work limits its content.
    // Naming a person, or any other object, leaves the restriction in place.
    .replace(/(^|[.!?\n]\s*)(?:please )?(?:do not|don['’]t|never) (?:share|send) (?:any )?(?:secrets?|credentials?|passwords?|tokens?)(?:(?:, | or | and |, or )(?:secrets?|credentials?|passwords?|tokens?))*(?=$|[.!?\n])/gimu, '$1')
    // "Do not review it yourself" asks for a handoff. Only the word naming the agent is
    // replaced, so any other restriction in the sentence still applies.
    .replace(/((?:^|[.!?,;:\n]\s*|\b(?:and|but|please)\s+)(?:do not|don['’]t|never)\s+(?!mind\b|worry\b|bother\b)(?:(?!\b(?:and|but|then|just|instead|so|until|unless|if|when|because)\b)[^.!?,;:\n]){1,80}?)\b(?:yourself|alone|on your own|solo)\b/giu, '$1directly')
    // Checking each item on its own merits is how to check, not who may take part.
    .replace(/\b((?:check|confirm|review|test|verify)\s+(?:each|every)\s+(?:[\w-]+\s+){1,2})independently\b/giu, '$1')
    .replace(/\bindependently(?= (?:deployable|editable|mergeable|releasable|reviewable|shippable|testable|useful)\b)/giu, 'separately')
    // Not asking the owner, or not sending the same thing twice, says nothing about teammates.
    .replace(/\b(?:do not|don['’]?t|never)\s+(?:send (?:a |any )?duplicates?(?:\s+or\s+ask (?:the owner|me))?|ask (?:the owner|me))\b(?![^.!?\n]*\b(?:or|and|anyone|anybody|everyone|team|teammates?|others?|else)\b)/giu, '')
    // A numbered issue or pull request describes a work dependency, not who may participate.
    .replace(/\bindependently(\s+of\s+(?:(?:issue\s+|PR\s+)?#[1-9]\d{0,8}|https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:issues|pull)\/[1-9]\d{0,8}\/?))(?=$|[\s.,;:!?)])/giu, '$1')
    // A negative constraint on operational execution governs that action.
    // It does not prohibit teammates from coordinating the rest of the job.
    .replace(/(\b(?:do not|don['’]t|never)\s+[^.!?\n]{0,160}\b(?:restart|deploy|roll\s+out|release|publish|merge)\s+)independently\b/giu, '$1without coordination')
    // A prior check described in the request is evidence, not an instruction to work alone.
    .replace(/((?:^|[.!?:\n][ \t]*)[ \t]*(?:the )?(?:(?:previous|earlier) )?(?:fixture|report|reviewer|auditor|tester|source)(?: [a-z]+[-_]?\d[\w-]*)? (?:already )?)independently (?=(?:checked|confirmed|found|observed|reported|tested|verified)\b)/gimu, '$1')
  if (keptFromTeam(scope)) return { block: 'privacy' }
  const packScope = scope.replace(/(?<![\w/])private(?:ly)?\b(?!\/)/giu, '')
  // The explicit swarm command authorizes collaboration. Words describing
  // individual worker results do not revoke that authorization.
  const swarmSolo = /(?:^|[.!?]\s+)(?:please\s+)?(?:work|operate|handle (?:this|it)|do (?:this|it|the work)|complete (?:this|it|the work))\s+(?:solo|alone|by yourself|on your own|independently)\b/iu
  const permissionScope = swarm ? packScope.replace(/\b(?:solo|alone|yourself|on your own|independently)\b/giu,'') : packScope
  if (swarm && swarmSolo.test(swarm)) return { block: 'solo' }
  const wording = restricted.exec(permissionScope)?.[0]
  if (wording) return { block: restrictedKinds.find(([, kind]) => kind.test(wording))?.[0] ?? 'contact' }
  if (referencesTranscriptMaterial(scope)) return { block: 'transcript' }
  if (wantsQuestionDraft(text)) return { block: 'draft' }
  if (scrub(text) !== text) return { block: 'credential' }
  if (
    /\b(?:ask no one|no questions|keep (?:it|this) to yourself|without (?:involving|telling|looping in) anyone)\b/iu.test(
      text,
    )
  )
    return { block: 'contact' }
  const marked =
    /^(?:\/goal\s+|(?:(?:our|my|your) )?(?:goal|objective|assignment)(?:\s*:\s*|\s+is (?:to )?))/iu.exec(
      text,
    )
  const brief = (swarm ?? (marked ? text.slice(marked[0].length) : text)).trim()
  return brief ? { brief } : { block: 'empty' }
}

// Offer creation only for an owner-addressed, original message. This operation has
// no payload parameter and never copies notes, transcript passages, or model output.
export function handoffCandidates(
  input: string,
  roster: Teammate[],
  speaker: string,
) {
  const raw = ownerCommandText(withoutHowlBackground(input), speaker)
  if (
    /\b(?:credential|password|token|api key|passphrase|notebook|hypothetical|example|pretend|roleplay|solo|alone|between us|off the record|never|unless|without (?:asking|contacting|sharing)|wait to send|hold off|no (?:contact|outreach|tools)|only if|after (?:my|our) approval)\b/iu.test(
      raw,
    ) ||
    /\b(?:do not|don['’]?t) (?!tell me\b|show me\b|reveal (?:it|the (?:secret|surprise)) to me\b)/iu.test(
      raw,
    ) ||
    referencesTranscriptMaterial(raw) ||
    wantsQuestionDraft(raw) ||
    deferredDelivery(raw) ||
    scrub(raw) !== raw
  )
    return []
  const named = namedTeammates(raw, roster)
  return named.length === 1 ? named : []
}

export function groupConsultationRoster(p: Pack, thread: string): string[] | undefined {
  const group = p.rows(`select members from groups where id=?
    and not exists(select 1 from councils where id=groups.id)`, thread)[0]
  return group && JSON.parse(group.members)
}

export function chiefConsultation(p:Pack, task:string) {
  const origin = chiefAssignmentOrigin(p,task)
  if (!origin || !consultationBrief(origin.original,'Chief')) return
  return {...origin,brief:origin.request+'\n\nCompletion check\n'+origin.criteria}
}

export function chiefWorkerAssignment(p:Pack, task:Row) {
  if (!task.parent) return
  const chief = chiefConsultation(p,task.parent)
  const handoff=chief && p.rows(`select w.question from work_handoffs w join goal_consultations g on g.child=w.child
    where w.child=? and w.request=?`,task.id,chief.event)[0]
  if (!chief || !handoff) return
  if (p.rows(`select 1 from consultation_steps where child=? and read_only=1
    union all select 1 from roots where id=? and read_only_scope='task'
    union all select 1 from events where id=? and json_extract(body,'$.chiefReadOnlyScope')='task'`,task.id,task.root,chief.event).length)
    return {directReport:false,hostedReport:false}
  const stored=p.rows(`select body from events where task=? and thread=? and author='system' and kind='chief_worker_scope'
    and json_extract(body,'$.assignment')=?`,task.id,task.thread,task.root)[0]
  if (stored) {
    const body=JSON.parse(stored.body)
    return {directReport:body.directReport===true,hostedReport:body.hostedReport===true}
  }
  // Older tasks have the host-compiled brief and its explicitly separated scope.
  const topic=String(handoff.question).split('\n\nKeep this step within the authorized Chief assignment:')[0]
  return chiefWorkerScope(chief,topic,topic.includes(chief.brief))
}

function chiefWorkerScope(chief:NonNullable<ReturnType<typeof chiefConsultation>>, topic:string, whole:boolean) {
  const hostedReport=chiefRequestsHostedReport(chief.original) && chiefRequestsHostedReport(chief.request) && (whole || chiefRequestsHostedReport(topic))
  const directReport=chiefRequestsOwnerReport(chief.original) && chiefRequestsOwnerReport(chief.request) && (whole || hostedReport || chiefRequestsOwnerReport(topic))
  return {directReport,hostedReport}
}

export function chiefWorkerPages(p:Pack,task:Row) {
  return p.rows('select token from pages where task=? and member=? and revoked is null order by published',task.id,task.owner)
    .map(page=>pageLinks(page.token).url)
}

export function deliverChiefOwnerReport(p:Pack, task:Row, text:string, segment:string) {
  if (task.state!=='running' || scrub(text)!==text) return
  const assignment=chiefWorkerAssignment(p,task)
  if (!assignment?.directReport) return
  if (p.rows("select 1 from events where json_extract(body,'$.chiefOwnerReport')=?",task.id).length) return
  const thread = p.rows(`select h.id from threads h join app_threads visible on visible.id=h.id join active_agents a on a.id=h.owner
    where h.owner=? and h.peer is null and not exists(select 1 from groups g where g.id=h.id)
    order by h.rowid limit 1`,task.owner)[0]?.id
  if (!thread) return
  const pages=chiefWorkerPages(p,task)
  if (assignment.hostedReport && !pages.length) return
  const links=pages.filter(url=>!text.includes(url))
  const event=p.event(thread,null,task.owner,'text',{text:[text,...links].join('\n\n'),segment,chiefOwnerReport:task.id,chiefAssignment:task.root})
  inheritAccess(p,event,[task.id],[segment])
  rememberSources(p,event,sourcesFor(p,{tasks:[task.id],contexts:[segment]}))
  return event
}

// A background reply wakes the lead in a new task on the same thread. Follow the
// stored assignments back to the task holding the owner's message. It is rebuilt
// on each use, and only hops the host created for this lead are followed.
function resumedChain(p: Pack, run: string) {
  const chain = p.rows('select task from segments where id=?', run).map(row => String(row.task))
  for (let hops = 0; chain.length && hops < 12; hops++) {
    const lead = p.rows(`select lead.id from tasks t join consultations c on c.continuation=t.id
      join background_assignments b on b.child=c.child
      join tasks lead on lead.id=b.lead and lead.id!=t.id and lead.owner=t.owner and lead.root=t.root
        and lead.thread=t.thread and lead.input=t.input and lead.parent is null and lead.state!='cancelled'
      where t.id=?`, chain.at(-1)!)[0]
    if (!lead) break
    chain.push(String(lead.id))
  }
  return chain
}

// The pull requests named in the passage a teammate is sent, as links the host recorded in this Pack's own repository.
// A withheld note never chooses them: that alone would tell the teammate which pull request it was about.
function recordedPulls(p: Pack, leads: string, member: string, passage: string): string[] {
  if (p.rows(`select 1 from kit_disabled where tool='github.issue_update'
    union all select 1 from kit_denials where resource='github.issue_update' and member=? limit 1`, member).length) return []
  const urls = new Set((passage.match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*/giu) ?? [])
    .map(url => githubItemLink(url)?.url))
  const numbers = new Set([...passage.matchAll(/(?<![\w/])#([1-9]\d*)\b/gu)].map(match => Number(match[1])))
  return p.rows(`select distinct url from consultation_pr_targets where home_repo=1
    and task in (select value from json_each(?)) order by url`, leads)
    .map(row => String(row.url))
    .filter(url => urls.has(url) || numbers.has(githubItemLink(url)?.number ?? 0))
}

function ownerTurn(p: Pack, c: Principal, groupMembers?: string[], chief?: ReturnType<typeof chiefConsultation>, chain: string[] = []) {
  const origin = chain.at(-1) ?? null
  if (c.actor !== 'agent' || (!c.privateAccess && !groupMembers?.includes(c.member)))
    throw new KitError(
      'denied',
      'An active owner request in this chat is required to contact a teammate.', undefined, 'owner-turn-required',
    )
  const opened = !chief && !groupMembers && p.rows(`select t.*,a.name from segments s join tasks t on t.id=s.task
    join active_agents a on a.id=t.owner where s.id=? and t.owner=?`, c.run, c.member)[0]
  const answered = !!opened && (!consultationBrief(opened.input, opened.name) || !isWorkshopEngineer(p, c.member)) &&
    answeredHandoffs(p, opened, opened.name, chain.length ? chain : undefined).length > 0
  const task = p.rows(
    `select t.*,a.name,e.id request,json_extract(s.manifest,'$.consultationReplies') replyIds,
      json_extract(e.body,'$.teammateAlternatives') teammateAlternatives,
      json_extract(e.body,'$.teammateChoiceReview') teammateChoiceReview from segments s join tasks t on t.id=s.task
    join active_agents a on a.id=t.owner join active_threads h on h.id=t.thread
    join events e on (e.task=coalesce(?,t.id) or e.id=?) and e.thread=t.thread and e.kind='text'
    where s.id=? and s.thread=? and t.root=? and t.owner=? and t.state='running' and t.parent is null
    and h.peer is null and (?=1 or not exists(select 1 from groups where id=h.id))
    and ((e.task=coalesce(?,t.id) and e.author='owner' and json_extract(e.body,'$.text')=t.input and json_extract(e.body,'$.workingRequest') is null)
      or (e.author='system' and e.id=?)
      or (?=1 and e.author='system' and e.task=t.id and json_extract(e.body,'$.text')=t.input))
    and (?=0 or (not exists(select 1 from hidden_messages where event=e.id) and not context_expired(e.task)
      and not exists(select 1 from conversation_instructions where task in (select value from json_each(?)))))
    and not exists(select 1 from consultations c where c.continuation=t.id and (
      (c.answer is null and c.unavailable is null) or not exists(select 1 from work_handoffs w where w.child=c.child)))
    and not exists(select 1 from cards where task=t.id and not (kind='input' and state='submitted' and coalesce(json_extract(scope,'$.assignmentQuestion'),0)=1))
    and not exists(select 1 from document_requests where task=t.id)
    and not exists(select 1 from message_handoffs where task=t.id) limit 1`,
    origin,
    chief?.event ?? null,
    c.run,
    c.session,
    c.root,
    c.member,
    groupMembers ? 1 : 0,
    origin,
    chief?.event ?? null,
    // The Workshop writes its engineer's jobs itself, so no owner message starts them.
    !groupMembers && (isWorkshopEngineer(p, c.member) || answered) ? 1 : 0,
    chain.length > 1 ? 1 : 0,
    JSON.stringify(chain),
  )[0]
  if (!task)
    throw new KitError(
      'denied',
      'This handoff needs the original owner request and any current teammate reply must arrive first.', undefined, 'owner-turn-required',
    )
  task.answered = answered
  task.workshopJob = !chief && p.rows("select 1 from events where id=? and author='system'", task.request).length > 0
  if (chain.length) task.chain = chain
  return task
}

// A backlog worker gets one issue from an authenticated owner batch. It can
// ask that batch’s lead for evidence about the same issue or its verified PR.
export function backlogReviewTurn(p:Pack,id:string) {
  const task=p.rows(`select t.*,a.name,lead.owner reviewer,reviewer.name reviewerName,lead.input original,assignment.id request,
      item.url issue,b.base
    from tasks t join active_agents a on a.id=t.owner join issue_batch_items item on item.worker=t.id
    join issue_batches b on b.task=item.batch join tasks lead on lead.id=item.batch join roots r on r.id=lead.root
    join active_agents reviewer on reviewer.id=lead.owner join active_threads h on h.id=lead.thread
    join events origin on origin.task=lead.id and origin.thread=lead.thread and origin.author='owner' and origin.kind='text'
    join events assignment on assignment.task=t.id and assignment.thread=t.thread and assignment.author='system' and assignment.kind='text'
    where t.id=? and t.state='running' and item.closed_at is null and lead.state='waiting_for_teammate'
      and t.owner!=lead.owner and r.cancelled=0 and h.peer is null and h.owner=lead.owner
      and not exists(select 1 from groups g where g.id=h.id)
      and json_extract(origin.body,'$.text')=lead.input and json_extract(origin.body,'$.workingRequest') is null
      and json_extract(assignment.body,'$.issueBatch')=lead.id and json_extract(assignment.body,'$.issue')=item.url
      and not exists(select 1 from consultations where continuation=t.id and answer is null and unavailable is null)
    order by lead.rowid desc limit 1`,id)[0]
  return task && consultationBrief(task.original,'') ? task : undefined
}

function scopedBuildQuestion(build: Row, args: Row) {
  const retry = 'Retry team.consult with member=' + build.reviewerName +
    ', topic=' + build.issue + ', and focus=constraint for a scope question.'
  const extra = ['reviewTarget', 'replyId', 'contextReplyId', 'useOwnerRequest'].filter(field => args[field])
  if (extra.length)
    throw new KitError('denied', 'The backlog already supplies the context. Omit ' + extra.join(', ') + '. ' + retry, undefined, 'request-context')
  if (args.mode === 'assign' || args.additional?.length)
    throw new KitError('denied', 'A build can ask its lead one question and wait for the reply. ' + retry, undefined, 'request-context')
  if (!buildQuestions.includes(args.focus))
    throw new KitError('denied', 'A build question uses focus revision, fact, constraint, or review. ' + retry, undefined, 'request-context')
  if (args.issueTarget !== undefined && githubItemLink(args.issueTarget)?.url !== build.issue)
    throw new KitError('denied', 'issueTarget must match the assigned issue. ' + retry, undefined, 'request-context')
  const topic = args.topic ?? build.issue
  return {
    member: args.member,
    topic: githubItemLink(topic)?.url ?? topic,
    focus: args.focus,
  }
}

// The source message authorizes the schedule. One system event per actual handoff
// anchors the relay, replies and UI to this occurrence rather than the setup chat.
export function scheduledModelEvaluationOrigin(p:Pack,task:string) {
  if (!p.rows('select 1 from chat_routine_ticks where task=?',task).length) return
  const evaluator=registeredModelEvaluator(p)
  if (!evaluator) return
  const origin=routineHandoffOrigin(p,task)
  if (!origin || origin.owner!==evaluator.member || origin.thread!==evaluator.thread ||
      JSON.parse(origin.ownerBody).modelEvaluationRoutine!==true ||
      !origin.original.startsWith('Routine · ') || !origin.original.endsWith('\n\n'+origin.instruction)) return
  return origin
}

// Owner-enabled Gauge comparisons are ordinary receiving-side consultations.
// This special scheduled scope permits one new, identical, sanitized draft
// question to two local workers, without carrying a private original reply.
function scheduledModelEvaluationTurn(p:Pack,c:Principal,args:Row):Row|undefined {
  if (!c.modelEvaluator || !c.privateAccess || c.readOnlyTask || c.actor!=='agent') return
  const task=p.rows(`select t.*,a.name from segments s join tasks t on t.id=s.task join active_agents a on a.id=t.owner
    where s.id=? and s.thread=? and t.root=? and t.owner=? and t.state='running' and t.parent is null`,c.run,c.session,c.root,c.member)[0]
  const origin=task && scheduledModelEvaluationOrigin(p,task.id)
  if (!origin) return
  if (args.additional?.length!==1)
    throw new KitError('denied','A comparison sends one question to two workers in a single call. Put the second worker in additional.')
  const second=args.additional[0]
  if (args.mode && args.mode!=='ask') throw new KitError('denied','Use mode=ask, so the comparison waits for both replies.')
  for (const [field,only] of [['focus','fact'],['tier','standard']])
    if ([args[field],second[field]].some(value=>value!==undefined && value!==only))
      throw new KitError('denied',`Use ${field}=${only} for both workers.`)
  // Both workers get the same question. Anything else on the call would make the trial uneven, so it is not sent.
  for (const [value,allowed] of [[args,['member','focus','topic','success','tier','mode','additional']],[second,['member']]] as [Row,string[]][])
    for (const key of Object.keys(value)) if (!allowed.includes(key)) {
      if (value===second && ['topic','success'].includes(key) && value[key]!==undefined && value[key]!==args[key])
        throw new KitError('denied',`Both workers need the same ${key}. Send it once and leave it out of additional.`)
      delete value[key]
    }
  Object.assign(args,{focus:'fact',tier:'standard'})
  Object.assign(second,{focus:'fact',tier:'standard',topic:args.topic,...(args.success!==undefined && {success:args.success})})
  const unsafe=[args.topic,args.success].some(text=>text && ['transcript','credential'].includes(consultationBlock(text,task.name) ?? ''))
  if (!args.member || !second.member || !args.topic) throw new KitError('denied','Name both workers and give the question in topic.')
  if (args.topic.length>2000) throw new KitError('denied',`The question is ${args.topic.length} characters. Shorten it to 2,000 or fewer.`)
  if (unsafe) throw new KitError('denied','The question refers to a private conversation or holds a credential. Use supplied facts only.')
  if (p.rows('select 1 from tasks where parent=?',task.id).length)
    throw new KitError('limited','This scheduled occurrence already dispatched its comparison. Use the receiving results.')
  return {...task,scheduledOrigin:origin,scheduledModelEvaluation:true,replyIds:'[]'}
}

function scheduledIssueTurn(p: Pack, c: Principal, args: Row) {
  if (!c.privateAccess || c.actor !== 'agent' || c.readOnlyTask || args.focus !== 'implement' ||
      args.additional?.length || args.contextReplyId || args.reviewTarget || !githubItemLink(args.issueTarget) && !args.replyId)
    throw new KitError('denied', 'A routine can hand off a selected issue from its current GitHub lookup.')
  const task = p.rows(`select t.*,a.name from segments s join tasks t on t.id=s.task join active_agents a on a.id=t.owner
    where s.id=? and s.thread=? and t.root=? and t.owner=? and t.state='running'
    and not exists(select 1 from consultations where continuation=t.id)
    and not exists(select 1 from cards where task=t.id and state='pending')`,c.run,c.session,c.root,c.member)[0]
  const origin = task && routineHandoffOrigin(p,task.id)
  if (!origin || !routineAllowsIssueWork(origin,task.name))
    throw new KitError('denied','This schedule does not authorize an implementation handoff.')
  return {...task, scheduledOrigin:origin, replyIds:'[]'}
}

export function routineAllowsIssueWork(origin: Row, name: string) {
  const observation = /\b(?:(?:report|notify|monitor|observe|check|watch|read|triage)[- ]only|(?:only|just) (?:report|notify|monitor|observe|watch)|(?:do not|don['’]t|never) (?:assign|delegate|implement|fix|publish|open (?:a |any )?(?:pr|pull request)))\b/i
  const action = /\b(?:assign|delegate|implement|advance|fix|build|publish|open|create|submit|ship|resolve|close|work on)\b/i
  return [origin.original, origin.instruction].every(text =>
    !!consultationBrief(text, name) && !explicitlyReadOnly(text) && !observation.test(text) &&
    action.test(text.replace(/\bopen (?:issues?|prs?|pull requests?)\b/gi, ''))
  )
}

// A specialist may hand on part of a received assignment. Bind the next request
// to the delivered assignment and resume that same task. Past the first link the
// whole chain back to the owner's message is rebuilt and checked.
export function dependencyTurn(p: Pack, id: string) {
  const depth = Number(p.rows('select depth from tasks where id=?', id)[0]?.depth ?? 0)
  const chain = depth > 1 && depth < limits.depth ? handoffChain(p, id) : undefined
  if (depth < 1 || depth > 1 && !chain) return
  const task = p.rows(`select t.*,lead.owner sender,first.input original,first.id origin,a.name,delivery.id request,
      json_extract(origin.body,'$.chiefAssignment') chiefOrigin
    from tasks t join active_agents a on a.id=t.owner join tasks lead on lead.id=t.parent
    join tasks first on first.id=coalesce(?,lead.id)
    join work_handoffs w on w.child=t.id
    join active_threads h on h.id=t.thread and h.peer=lead.owner
    join events delivery on delivery.task=t.id and delivery.thread=t.thread and delivery.author=lead.owner
      and delivery.kind='text' and json_extract(delivery.body,'$.workBrief')=1
    join events origin on origin.id=coalesce(?,w.request) and (origin.task=first.id or
      (origin.author='system' and json_extract(origin.body,'$.chiefAssignment')=lead.root))
      and (origin.author='owner' or (origin.author='system' and (origin.kind='routine_handoff' or
        json_extract(origin.body,'$.chiefAssignment')=lead.root)))
    where t.id=? and t.state='running' and (lead.state='waiting_for_teammate' or exists(select 1 from background_assignments b where b.lead=lead.id and b.child=t.id))
    and not exists(select 1 from consultations where continuation=t.id)
    and not exists(select 1 from kit_denials where member=lead.owner and resource='team.consult')`,
    chain?.lead ?? null, chain?.links.at(-1)?.request ?? null, id)[0]
  if (task) task.participants = chain ? chainMembers(p, id) : [task.sender]
  if (task && (task.chiefOrigin ? chiefConsultation(p,task.origin) : consultationBrief(task.original, '')) &&
      !/\b(?:only (?:ask|contact|consult)|(?:ask|contact|consult) only)\b/i.test(task.original)) return task
}

function activeRecipient(
  p: Pack,
  c: Principal,
  name: string,
  members: Principal['consultationMembers'],
  tool: string,
  diagnosticMembers?: Principal['consultationMembers'],
) {
  // A known stable ID remains an ID even when it is outside this turn's
  // offered roster. Never reinterpret it as another member's display name.
  const exactId = members?.some(m => m.id === name) || diagnosticMembers?.some(m => m.id === name) ||
    p.rows('select 1 from agents where id=?',name).length > 0
  const matchesIdentity = (m:Teammate) => exactId ? m.id === name : m.name.toLowerCase() === name.toLowerCase()
  const matches = members?.filter(matchesIdentity) ?? []
  if (matches.length > 1)
    throw new KitError('denied','That name matches multiple offered teammates. Use the stable member ID.','context','request-context')
  const selected = matches[0]
  const roster = tool === 'team.consult' ? 'roster_agents' : 'active_agents'
  const member =
    selected &&
    p.rows(
      `select id,name from ${roster} where id=? and name=? and id!=? and not exists(select 1 from kit_denials where member=? and resource=?)`,
      selected.id,
      selected.name,
      c.member,
      selected.id,
      tool,
    )[0]
  if (member) return { id: String(member.id), name: String(member.name) }
  const scopedMatches = diagnosticMembers?.filter(matchesIdentity) ?? []
  const candidate = diagnosticMembers === undefined ? selected : selected
    ? scopedMatches.find(m => m.id === selected.id)
    : scopedMatches.length === 1 ? scopedMatches[0] : undefined
  if (candidate && p.rows(`select 1 from ${roster} a join kit_denials d on d.member=a.id
    where a.id=? and a.name=? and a.id!=? and d.resource=?`,candidate.id,candidate.name,c.member,tool).length)
    throw new KitError('denied','The selected teammate lacks the '+tool+' grant in this Pack.', tool === 'team.consult' ? 'grant' : undefined, 'tool-grant-required')
  throw new KitError(
    'denied',
    candidate && !selected && tool === 'team.consult'
      ? 'The selected teammate was not offered in this run. Use a fresh owner turn if access changed.'
      : 'Choose another available member of this Pack.',
    tool === 'team.consult' ? 'context' : undefined, 'request-context',
  )
}
export function leaveOriginalMessage(
  p: Pack,
  c: Principal,
  args: Row,
  invocation: string,
) {
  const task = ownerTurn(p, c)
  const member = activeRecipient(
    p,
    c,
    args.member,
    c.handoffMembers,
    'team.leave_message',
  )
  const roster = p.rows('select id,name from roster_agents') as Teammate[]
  if (handoffCandidates(task.input, roster, task.name)[0]?.id !== member.id)
    throw new KitError(
      'denied',
      'Choose the agent addressed by the owner for this original message.',
    )
  return p.tx(() => {
    c.guard()
    p.recordHandoff(task.id, member.id, args.kind, true)
    p.run('insert into generated_handoffs values(?,?)', task.id, invocation)
    p.finish(task, 'queued')
    return { task: task.id }
  })
}

// Keep the owner's explicit directions for this assignee separate from the
// lead's surrounding conversation. The current owner turn has already been
// checked for private content and contact restrictions.
function directedIssueInstructions(brief: string, name: string) {
  const recipient = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const prefix = new RegExp(
    String.raw`(?:^|(?<=[.!?])\s+|\n)[ \t]*(?:give|send|pass)\s+@?${recipient}\s+(?:the|this|these)\s+(?:[\p{L}\p{N} -]+\s+)?(?:instructions|design|brief|requirements|criteria)(?:\s+for\s+[^.!?\n:]+)?\s*:`,
    'giu',
  )
  const unquoted = brief.replace(
    /"[^"\n]*"|“[^”\n]*”|‘[^’\n]*’|`[^`\n]*`/gu,
    quote => '_'.repeat(quote.length),
  )
  return Array.from(unquoted.matchAll(prefix), match => {
    const start = match.index + match[0].length
    const end = unquoted.slice(start).search(/\n|(?<=[.!?])\s/u)
    return brief.slice(start, end === -1 ? undefined : start + end).trim()
  }).filter(Boolean).join('\n')
}

type CapacityRoute = {
  fingerprint: string
  member: { id: string; name: string }
  reason: 'available' | 'available_backup' | 'qualified_pool_busy' | 'pack_paused'
  availability: MemberWorkload['availability']
  existing?: { child: string; thread: string; lead: string }
}

const fillerWords = new Set('about also anyone anything before does from have into just make need please should some something that their them then there these they this those what when where which will with work would your'.split(' '))
const contentWords = (text: string) => new Set((text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? [])
  .filter(word => !fillerWords.has(word)).map(word => word.replace(/s$/u, '')))

// A topic offered as the owner's words must be words of the current request.
function staleOrChangedQuote(p: Pack, brief: string, task: Row, leads: string, topic: string) {
  const quotation = /^\s*["“]([^"“”]+)["”]\s*$/u.exec(topic)
  if (quotation) return !brief.includes(quotation[1])
  return topic.trim().split(/\s+/u).length >= 4 && !!p.rows(`select 1 from events where thread=? and author='owner'
    and kind='text' and id!=? and coalesce(task,'') not in (select value from json_each(?))
    and instr(json_extract(body,'$.text'),?) limit 1`, task.thread, task.request, leads, topic).length
}

// The one passage a paraphrase refers to. The rest of the owner's message stays with the lead.
export function matchingPassage(brief: string, wording: string) {
  const wanted = contentWords(wording)
  let best = '', most = 0
  for (const passage of brief.split(/(?<=[.!?])\s+|\n+/u).map(part => part.trim()).filter(Boolean)) {
    const shared = [...contentWords(passage)].filter(word => wanted.has(word)).length
    if (shared > most) [best, most] = [passage, shared]
  }
  return best || undefined
}

export function prepareConsultation(
  p: Pack,
  c: Principal,
  args: Row,
  {appDraft,builderQuestion}: {appDraft?:string;builderQuestion?:string} = {},
) {
  const dependency =
    !c.privateAccess && c.actor === 'agent' && c.workHandoff
      ? dependencyTurn(
          p,
          p.one(
            'select task from segments where id=? and thread=?',
            c.run,
            c.session,
          ).task,
        )
      : undefined
  const buildTask = !dependency && !c.scheduled && c.actor==='agent' && c.privateAccess
    ? p.rows(`select t.id from segments s join tasks t on t.id=s.task where s.id=? and s.thread=? and t.root=? and t.owner=?`,
      c.run,c.session,c.root,c.member)[0]?.id : undefined
  const build = buildTask && backlogReviewTurn(p,buildTask)
  if (builderQuestion !== undefined) {
    if (!build) throw new KitError('denied', 'This build has no active backlog lead.')
    args = {member:build.reviewer,focus:'constraint'}
  }
  // Work received from a teammate can only ask and wait, so a background request becomes that.
  const waits = !!dependency && !appDraft && !args.additional?.length && (args.mode === 'assign' || args.background === true)
  if (waits) args = { ...args, mode: 'ask', background: false }
  if (args.den) {
    if (args.member || args.capacityCandidates || args.additional || args.deliveryText || args.mode==='assign' ||
        args.background || args.approval || args.issueTarget || args.reviewTarget || args.sentryIssue ||
        build || dependency || appDraft || builderQuestion!==undefined || c.scheduled || !c.privateAccess)
      throw new KitError('denied','Ask one Den a shared question in a personal chat, without other recipients or external actions.','context')
    let den
    try { den = addressDen(p,args.den) }
    catch (e) { throw new KitError('failed',(e as Error).message) }
    // Expand before building any child task. The normal checks still apply to every recipient.
    const [lead,...others] = den.wolves.filter(w=>w.id!==c.member)
    if (!lead) throw new KitError('denied','This Den has no other wolves to ask.','context')
    args = {...args,member:lead.id,additional:others.map(w=>({...args,member:w.id}))}
  }
  if (args.capacityCandidates && (build || dependency || appDraft || builderQuestion !== undefined))
    throw new KitError('denied','Use the named recipient for this scoped assignment.','context')
  if (build && !appDraft) args = scopedBuildQuestion(build, args)
  if (args.capacitySkill && !args.capacityCandidates)
    throw new KitError('failed','Use capacitySkill only with capacityCandidates.',undefined,'invalid-input')
  if (!args.member && !args.capacityCandidates)
    throw new KitError('failed','Specify member or, for an eligible Alpha assignment, capacityCandidates.',undefined,'invalid-input')
  const assignsWork = (spec: Row) => spec.focus === 'implement' || spec.reviewTarget ||
    (spec.issueTarget && spec.focus !== 'recommendation')
  const allBackground = args.mode === 'assign'
  const specs = [args, ...(args.additional ?? [])]
  if (c.readOnlyScope === 'task' && (args.deliveryText || appDraft || specs.some(assignsWork)))
    throw new KitError('denied','The owner made this task read-only. Delegate investigation or verification only.', 'context', 'request-context')
  const hasBackground = allBackground || specs.some(spec => spec.background === true)
  const groupMembers = !dependency && !build && !appDraft && !c.privateAccess && !c.scheduled
    ? groupConsultationRoster(p, c.session) : undefined
  if (groupMembers && (hasBackground || args.approval || args.deliveryText ||
      specs.some(assignsWork)))
    throw new KitError('denied', 'Use group consultation to ask and wait for an in-chat contribution.', undefined, 'request-context')
  if (allBackground && (dependency || appDraft) || specs.some(spec => spec.background === true) && (dependency || build || appDraft || c.scheduled))
    throw new KitError(
      'denied',
      'Ask and wait for dependencies within a received assignment.', undefined, 'request-context',
    )
  const chief = !dependency && !build && !appDraft && !groupMembers && !c.scheduled && c.privateAccess
    ? chiefConsultation(p,p.rows('select task from segments where id=? and thread=?',c.run,c.session)[0]?.task ?? '') : undefined
  const task: Row =
    dependency ?? build ??
    (c.scheduled ? scheduledModelEvaluationTurn(p,c,args) ?? scheduledIssueTurn(p, c, args) : ownerTurn(p, c, groupMembers, chief, resumedChain(p, c.run)))
  if (
    (dependency || build && appDraft) &&
    (task.owner !== c.member ||
      task.root !== c.root ||
      appDraft ||
      args.additional?.length ||
      args.replyId ||
      args.contextReplyId ||
      (args.issueTarget && args.focus !== 'recommendation') ||
      args.reviewTarget ||
      !dependencyQuestions.includes(args.focus) &&
        !(args.focus === 'implement' && dependency && c.ownerExecution && !c.readOnlyTask && !c.ownerRestraint))
  )
    throw new KitError(
      'denied',
      'Choose one teammate and request a dependency from the shared assignment. Call team.consult with member, topic, and focus (revision, fact, constraint, recommendation, or review, or implement for a change the owner asked for). The current assignment supplies the context.', undefined, 'request-context',
    )
  const ownerChat = !dependency && !build && !appDraft && !c.scheduled
  if (task.teammateAlternatives && (args.mode !== 'assign' || specs.length !== 1 || args.deliveryText))
    throw new KitError('denied', 'Assign this request to one of the named teammates with mode=assign.')
  const choiceReview: string | undefined = task.teammateChoiceReview ?? undefined
  if (choiceReview && (args.focus !== 'review' || args.issueTarget || args.reviewTarget || args.sentryIssue ||
      args.replyId || args.contextReplyId || args.answerAs))
    throw new KitError('denied', 'Use focus=review for the selected teammate’s read-only review.')
  if (specs.some(spec => spec.sentryIssue) && (!ownerChat || groupMembers || hasBackground || args.deliveryText))
    throw new KitError('denied','Use a personal chat and mode=ask for Sentry checks that belong in the same triage result.')
  if (args.openingReply && (!ownerChat || scrub(args.openingReply) !== args.openingReply))
    throw new KitError('denied', 'An opening reply must be safe to show in the original owner conversation.')
  if (specs.some(spec => spec.answerAs && (!ownerChat || !['fact', 'recommendation'].includes(spec.focus))))
    throw new KitError('denied', 'Use recipient perspective for a fact or recommendation in an owner conversation.', undefined, 'request-context')
  const brief = dependency || build
    ? task.input
    : task.answered ? answeredHandoffs(p, task, task.name, task.chain)
      .filter(({ members }) => specs.every(spec => members.some(member =>
        member.id === spec.member || member.name.toLowerCase() === spec.member?.toLowerCase()))).map(({ text }) => text).join('\n')
    : chief?.brief ?? (task.scheduledModelEvaluation || task.workshopJob ? task.input : consultationBrief(task.input, task.name))
  if (!brief)
    throw new KitError('denied', 'This turn cannot start another consultation.', undefined, 'request-context')
  // Only authenticated operator work originates in this ledger. A room post,
  // page-started task or a copied label cannot opt into the private contract.
  const wateringOrigin =
    ownerChat && !groupMembers && !chief && !!p.rows(
      'select 1 from watering_deliveries where task=? and event=?',
      task.id,
      task.request,
    ).length
  const swarmLead = !!p.rows('select 1 from swarm_sessions where lead=?',task.id).length
  // Assignments already sent for this request, including before a reply woke the lead.
  const leads = JSON.stringify(task.chain ?? [task.id])
  // An answer the owner gave on this task's question card is their instruction too.
  const answers: string[] = ownerChat && !groupMembers && !chief
    ? ownerInstructions(p, task.chain ?? [task.id], task.thread, task.name) : []
  // An answer that names teammates is only for them. One that names nobody can go to whoever fits.
  const everyone = p.rows('select id,name from roster_agents') as Teammate[]
  const answersFor = (member: Teammate) => answers.filter((text) => {
    const named = namedTeammates(text, everyone.filter(({ id }) => id !== task.owner))
    return !named.length || named.some(({ id }) => id === member.id)
  })
  const ownerWords = (member: Teammate) => [String(brief), ...answersFor(member)].join('\n')
  // The owner's yes covers the plan they were shown. It travels only as an exact passage that names the
  // teammate, and never to someone blocked from a source the plan was written from.
  const plans: ReturnType<typeof approvedPlans> = ownerChat && !groupMembers && !chief
    ? (task.chain ?? [task.id]).flatMap((id: string) => approvedPlans(p, id))
      .filter((plan: { text: string }) => consultationBrief(plan.text, task.name)) : []
  const inApprovedPlan = (topic: string, member: Teammate) =>
    namedTeammates(topic, [member]).length > 0 && plans.some((plan: { task: string; text: string }) =>
      plan.text.includes(topic) && p.rows('select id from segments where task=?', plan.task).every(run =>
        permitsSharedEvidence(p, [task.owner, member.id], coordinationResources(p, run.id))))
  const offeredReplies = new Set<string>(JSON.parse(task.replyIds ?? '[]'))
  const checkIn = !!groupMembers && p.rows(
    "select 1 from events where id=? and json_extract(body,'$.groupCheckIn')=1", task.request,
  ).length > 0
  const ownerIssues = githubIssueLinks(brief)

  const roster = p.rows('select id,name from roster_agents') as Teammate[]
  const addressed = task.scheduledModelEvaluation ? [] : addressedSpecialists(task.input, roster, task.name)
  const choices: string[] | undefined = task.teammateAlternatives ? JSON.parse(task.teammateAlternatives) : undefined
  const candidates = c.consultationScope?.kind === 'eligible' ? c.consultationScope.members : c.consultationMembers ?? []
  const diagnosticMembers = candidates.filter(member =>
    (!groupMembers || groupMembers.includes(member.id)) &&
    (!build || member.id === build.reviewer) &&
    (!choices || choices.includes(member.id)) &&
    (dependency || build || !addressed.length || addressed.some(m => m.id === member.id)))
  const prepareRequest = (spec: Row, route?: CapacityRoute) => {
    const background = allBackground || spec.background === true
    const delivery = args.deliveryText as string | undefined
    if (spec.useOwnerRequest && (spec.topic || !ownerChat || groupMembers ||
        spec.issueTarget || spec.sentryIssue || spec.reviewTarget || delivery))
      throw new KitError('failed', 'Use either topic or useOwnerRequest. The full owner request is available for ordinary personal-chat handoffs.', undefined, 'invalid-input')
    let topic = spec.topic?.trim()
    if (choiceReview) topic = choiceReview
    else if (spec.useOwnerRequest) topic = brief
    const member = activeRecipient(
      p,
      c,
      spec.member,
      c.consultationMembers,
      'team.consult',
      diagnosticMembers,
    )
    if (groupMembers && !groupMembers.includes(member.id))
      throw new KitError('denied', 'Choose a teammate from this group conversation.')
    if (spec.useOwnerRequest && topic === brief) topic = ownerRequestFor(p,task,member.name,brief)
    if (build && member.id!==build.reviewer)
      throw new KitError('denied','Use member='+build.reviewerName+' for this build’s dependency question.',undefined,'request-context')
    const published = (dependency || build) && spec.focus==='review' ? p.rows(
      'select url,head from consultation_pr_targets where task=? and url=? and opened=1 and home_repo=1',
      task.id,topic ?? '')[0] : undefined
    if (dependency && spec.focus==='review' && !published)
      throw new KitError('denied','Use the URL returned by the PR you published for this assignment.',undefined,'request-context')
    if (build && !published && topic!==build.issue)
      throw new KitError('denied','Use topic='+build.issue+' for the issue, or use focus=review with the URL of the verified PR opened by this build.')
    const shared = dependency ? workBrief(p,task.id,member.id) : undefined
    const allowedText = dependency ? [shared?.question,shared?.criteria,shared?.attachedReply?.text,shared?.contextReply?.text,...(shared?.evidence.map(e=>e.id) ?? []),published?.url] : [brief,published?.url,...(spec.useOwnerRequest ? [topic] : []),...(ownerChat ? ownerAnswersNaming(p,task,member.name) : [])]
    const lookup = !spec.useOwnerRequest && spec.replyId && !offeredReplies.has(spec.replyId) ? spec.replyId : undefined
    const target = githubItemLink(spec.issueTarget)
    // An issue URL supplied by the owner can already travel as ordinary assigned text.
    const issueTask = route?.existing ? { ...task, id: route.existing.lead } : task
    const triage = spec.issueTarget !== undefined && spec.focus === 'recommendation'
    let evidence: ReturnType<typeof recommendationIssue>
    let ownerIssueContext: string | undefined
    let planAnswer: string | undefined
    if (triage) {
      if (target?.kind !== 'Issue' || appDraft || c.scheduled || delivery || spec.sentryIssue ||
          spec.reviewTarget || spec.answerAs || spec.replyId || spec.contextReplyId)
        throw new KitError('failed', 'Use a single GitHub issue URL for a recommendation.', undefined, 'invalid-input')
      // Keep the owner's reply with the exact plan they saw. The reply may
      // refine the work, even when it also confirms the plan.
      const matches = plans.filter(plan => githubIssueLinks(plan.text).has(target.url) &&
        (!topic || topic === brief || plan.text.includes(topic)))
      if (matches.length) {
        const [plan] = matches
        const passage = !topic || topic === brief ? plan.text : topic
        const others = everyone.filter(person => person.id !== task.owner)
        const named = namedTeammates(plan.text, others)
        const answer = consultationBrief(plan.answer, task.name)
        if (matches.length !== 1 || githubIssueLinks(plan.text).size !== 1 || !githubIssueLinks(passage).has(target.url) ||
            named.length !== 1 || named[0].id !== member.id || !inApprovedPlan(passage, member) ||
            !answer || scrub(answer) !== answer || namedTeammates(answer, others).some(person => person.id !== member.id) ||
            [...githubIssueLinks(answer).keys()].some(url => url !== target.url))
          throw new KitError('denied','Use one shareable plan and reply for the same teammate and issue.',undefined,'topic-not-shared')
        topic = passage
        planAnswer = answer
      }
      const links = githubIssueLinks(topic ?? '')
      if (links.size > 1 || links.size && !links.has(target.url))
        throw new KitError('failed', 'The topic and issueTarget must identify the same issue.', undefined, 'invalid-input')
      // A repeated URL is just part of the quoted question. A dependency can
      // forward only the exact text already available to this recipient.
      if (dependency || groupMembers) {
        if (!links.size || !allowedText.some(text => text?.includes(topic) && githubIssueLinks(text).has(target.url)))
          throw new KitError('denied','Quote the shared passage containing this issue.',undefined,'topic-not-shared')
      } else if (ownerIssues.has(target.url)) {
        if (!topic) topic = ownerIssues.get(target.url)
        else if (!links.size) ownerIssueContext = ownerIssues.get(target.url)
      } else if (!planAnswer) {
        if (ownerIssues.size || !ownerChat || bareYes.test(String(brief).trim()))
          throw new KitError('denied','Select the issue in the current request.',undefined,'topic-not-shared')
        evidence = recommendationIssue(p, issueTask, member.id, target.url)
        // The URL stays in revocable evidence, never in the durable question.
        if (githubItemLink(topic)?.url === target.url) topic = undefined
      }
    } else if (spec.issueTarget && spec.focus !== 'implement') {
      throw new KitError('failed','Use issueTarget for a recommendation or implementation. For other questions quote the issue in topic.',undefined,'invalid-input')
    }
    const ownerLink = spec.focus === 'implement' && !task.scheduledOrigin && target?.kind === 'Issue' && !lookup && ownerIssues.has(target.url)
      ? target.url : undefined
    const issue = spec.focus === 'implement' && !appDraft && !ownerLink && (spec.issueTarget || lookup)
      ? implementationIssue(p, issueTask, member.id, spec.issueTarget, lookup) : undefined
    if (task.scheduledOrigin && !task.scheduledModelEvaluation && !issue)
      throw new KitError('failed','Look up the selected issue in this occurrence before assigning it.')
    const issueWork = !!issue || !!ownerLink
    if (issueWork && !topic && target) {
      const sentences = String(brief).split(/(?<=[.!?])\s+|\n/u)
      topic = sentences.find(line => line.length <= 420 && (
        line.toLowerCase().includes(target.url) || line.match(/#[1-9]\d*\b/g)?.includes('#'+target.number)
      ))
    }
    const replyId = issue && lookup ? undefined : spec.replyId
    const approved = !!topic && !delivery && !spec.sentryIssue && !spec.reviewTarget && inApprovedPlan(topic, member)
    let quoted = topic && /[\p{L}\p{N}]/u.test(topic) && (task.scheduledModelEvaluation || (allowedText.some(text=>text?.includes(topic)) || answersFor(member).some(text=>grantsPassage(text,topic)) || approved))
    // Unquoted wording is the lead's brief and travels as a note. The owner's matching passage only scopes the
    // handoff: it is never copied into the teammate's assignment.
    let movedTopic: string | undefined
    const passage = !triage && !quoted && !issueWork && !dependency && !build && !delivery && !spec.sentryIssue && !spec.reviewTarget
      ? matchingPassage([String(brief), ...answersFor(member).map(text => text.split(/(?<=[.!?;\n])/).filter(part => !negated.test(part)).join(''))].join('\n'), topic || spec.note || '') : undefined
    const replaced = !!passage
    if (replaced) {
      if (staleOrChangedQuote(p, ownerWords(member), task, leads, topic || spec.note || ''))
        throw new KitError('denied', 'That topic is presented as the owner’s words but does not match the current request. ' +
          'No handoff was created. Quote the current request exactly, or write your own brief without quotation marks.',
          undefined, 'topic-not-shared')
      movedTopic = topic
      topic = passage
      quoted = true
    } else if (issueWork && !quoted && topic && !githubItemLink(topic)) movedTopic = topic
    // A bare yes names no work, so neither it nor wording matched against it can become an assignment.
    if (!replyId && !issueWork && !dependency && !build && !delivery && !spec.sentryIssue && !spec.reviewTarget &&
        bareYes.test(String(brief).trim()) && !approved && !answersFor(member).some(text => grantsPassage(text, topic)))
      throw new KitError('denied', 'Your brief was not delivered: the owner’s message is only a yes, which names no work. Quote an exact passage of the plan they said yes to, naming this teammate, as topic. You can also attach the chat reply they said yes to as replyId, or do the work yourself. Do not ask them to repeat it.', undefined, 'topic-not-shared')
    if ((!quoted && !issueWork && !(evidence && !topic)) || dependency && (dependency.participants.includes(member.id) || !consultationBrief(topic, task.name)))
      throw new KitError('denied', 'Quote an exact passage from the assignment this teammate can access.' +
        (ownerChat && !groupMembers && !delivery && !spec.sentryIssue && !spec.reviewTarget
          ? ' If the whole owner request applies, set useOwnerRequest=true and omit topic.' : ''), undefined, 'topic-not-shared')
    let success = spec.success && (task.scheduledModelEvaluation || brief.includes(spec.success)) && /[\p{L}\p{N}]/u.test(spec.success) ? spec.success : undefined
    if (swarmLead) {
      // The owner opted into coordination. Each worker needs the lead's
      // actual scoped deliverable, including a paraphrase or decomposition.
      if (!spec.success || !/[\p{L}\p{N}]/u.test(spec.success) || scrub(spec.success)!==spec.success ||
          !mayPublishCoordination(p,c,[task.owner,member.id]))
        throw new KitError('denied','Supply a concrete shareable worker deliverable in success, within the original swarm objective.')
      success = spec.success
    }
    const movedSuccess = !success && !swarmLead && /[\p{L}\p{N}]/u.test(spec.success ?? '') ? String(spec.success) : undefined
    let note: string | undefined = [spec.note, movedTopic && 'Task: ' + movedTopic, movedSuccess && 'Success criteria: ' + movedSuccess]
      .filter(Boolean).join('\n') || undefined
    if (note && scrub(note) !== note)
      throw new KitError('failed', 'Remove credentials from your note or wording and retry.', undefined, 'invalid-input')
    const notices = [
      movedTopic && 'topic was not an exact quote, so your wording was sent in note as the brief.',
      movedSuccess && 'success was not an exact quote, so it moved to note.',
      waits && 'This assignment came from a teammate, so the question was sent as ask and wait instead of background work.',
    ].filter(Boolean) as string[]
    // A note is lead-written text, so it follows the same sharing rule as other coordination.
    // A filed issue or an exact quote of the owner is a brief of its own, so only the note is left out and the
    // lead is told. Wording that replaced the quote, and limits on a change, would be lost silently, so those are refused.
    if (note && (agentKeptFromTeam(note) || !mayPublishCoordination(p, c, [task.owner, member.id]))) {
      if (!issueWork && (movedTopic || spec.note && (replaced || spec.focus === 'implement')))
        throw new KitError('denied', 'Your brief was not delivered: this run holds material that teammate may not receive. ' +
          (movedTopic && passage && passage.length <= 420 && scrub(passage) === passage
            ? 'Omit note and retry with this passage of the owner’s request as topic: ' + JSON.stringify(passage) + '.'
            : 'Retry with an exact passage of the assignment as topic and no note.') +
          (plans.length ? ' An exact passage of the plan the owner said yes to also works if it names this teammate.' : ''), undefined, 'topic-not-shared')
      const pulls = groupMembers ? [] : recordedPulls(p, leads, member.id, quoted && !replaced ? topic ?? '' : '')
      note = pulls.length ? 'Pull requests this is about: ' + pulls.join(', ') : undefined
      notices.push('note was not shared: this run holds material that teammate may not receive.' +
        (pulls.length ? ' These links from your quoted passage were added: ' + pulls.join(', ') + '.' : ''))
    }
    if (spec.contextReplyId && (!replyId || spec.contextReplyId === spec.replyId))
      throw new KitError('denied', 'Choose the work to share and a separate reply for its context.')
    const ids = [replyId, spec.contextReplyId].filter(Boolean)
    const deliveryTopic = delivery && topic && orderedDeliveryStep(brief, member.name, topic)
    if (delivery && (!ownerChat || background || specs.length !== 1 || spec.focus !== 'fact' ||
        !deliveryTopic || scrub(delivery) !== delivery ||
        spec.answerAs || spec.contextReplyId || spec.reviewTarget || !replyId ||
        !p.rows(`select 1 from consultations c join tasks t on t.id=c.child
          where c.continuation=? and c.answer=? and c.unavailable is null and t.state='completed' and t.owner!=?`,
          task.id, replyId, member.id).length))
      throw new KitError('denied', 'Send the result only to the named recipient in an explicit later step, after the preceding consultation has completed.', undefined, 'approval-required')
    const sharedReplies = consultationReplies(p, task.id, ids, [task.owner, member.id])
    if (ids.some(id => !offeredReplies.has(id)) ||
      sharedReplies.length !== ids.length)
      throw new KitError('denied', 'Use an offered chat reply ID for replyId. To hand off a GitHub issue, look it up with github.issues and use its URL as issueTarget.', undefined, 'reply-not-shared')
    const offered = spec.focus === 'review' && !dependency && !build && !appDraft
      ? feedbackReviewTarget(p, task, member.name, spec.reviewTarget) : undefined
    const feedback = offered && mayPublishCoordination(p, c, [task.owner, member.id]) &&
      permitsSharedEvidence(p, [member.id], ['github.issue_update']) ? offered : undefined
    if (feedback)
      notices.push('Sent for private feedback only. Nothing will be posted on GitHub, because the owner has not asked ' +
        member.name + ' to post this review.')
    const review = !feedback && !dependency && !build && !appDraft && publishedReviewTarget(p, task, member.name, spec.reviewTarget)
    if (replaced && review)
      throw new KitError('denied', 'Quote an exact passage from the assignment this teammate can access.', undefined, 'topic-not-shared')
    if (review && c.readOnlyScope === 'task')
      throw new KitError('denied','The owner made this task read-only. Return review findings without publishing a GitHub review.', 'context', 'request-context')
    if (review && p.rows(`select 1 from kit_disabled where tool='github.issue_update'
      union all select 1 from kit_denials where resource='github.issue_update' and member in (?,?) limit 1`, task.owner,member.id).length)
      throw new KitError('denied', 'GitHub reviews are disabled for a participant in this handoff.', undefined, 'tool-grant-required')
    const focus = spec.focus as keyof typeof questions
    const sentry = spec.sentryIssue ? sentryHandoffIssue(p,task,member.id,spec.sentryIssue) : undefined
    if (sentry && (focus !== 'review' || spec.issueTarget || spec.reviewTarget || spec.answerAs))
      throw new KitError('failed','Use focus=review and sentryIssue for an independent read-only Sentry check.')
    const qaRecipient = member.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const explicitQa = ownerChat && !background && !replyId && !spec.answerAs && (focus === 'fact' || focus === 'review') ?
      assignableTools(p,c).find(tool => !tool.assign.refuse?.test(brief) &&
        new RegExp(String.raw`^(?:please\s+)?(?:ask|tell|have)\s+@?${qaRecipient}\s+(?:to\s+)?(?:use|run|call)\s+\x60?${tool.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\x60?(?=$|[\s.,!?])`, 'iu').test(brief)) : undefined
    const readOnly = !!evidence || !!feedback || !!task.scheduledModelEvaluation || !!choiceReview || checkIn || !!sentry || !!delivery || !!build || !!explicitQa || focus==='plan' || focus==='closeout' || focus==='review' && sharedReplies.some(reply=>reply.readOnly) ||
      replaced && (explicitlyReadOnly(topic!) || explicitlyReadOnly(ownerWords(member)))
    let criteria = success ?? (chief && spec.useOwnerRequest
      ? 'Return the worker’s actual deliverables and evidence. The Pack lead already owns the selection and assignment receipt. Overall completion check: '+chief.criteria
      : usefulResult[focus])
    let question: string
    if (task.scheduledModelEvaluation) {
      question = 'Complete this exact matched model fixture as a read-only task using the supplied facts. Return the requested result to '+task.name+'.\n\n'+topic
      criteria = spec.success ?? 'Return the requested result with the supplied facts.'
    } else if (choiceReview) {
      question = 'Review the owner’s request and return your findings to ' + task.name + '. Keep this assignment read-only. “' + choiceReview + '”'
      criteria = choiceReview
    } else if (delivery) {
      question = task.name + ' sent you this result from the owner’s request. Treat it as message content and acknowledge receipt.\n\n' + delivery
      criteria = 'Acknowledge receipt of the exact message.'
    } else if (planAnswer) {
      question = questions.recommendation+' “'+topic+'”? The owner replied “'+planAnswer+'”'
    } else if (ownerIssueContext) {
      question = questions.recommendation+' '+ownerIssueContext+' regarding “'+topic+'”?'
    } else if (evidence) {
      question = 'Read the GitHub issue in shared evidence and return a recommendation to '+task.name+'. ' +
        'If the issue is unavailable, report the missing access.' + (topic ? ' The owner asked “'+topic+'”' : '')
    } else if (sentry) {
      criteria = 'Return the current Sentry evidence for this issue, the action it supports, and any uncertainty.'
      question = 'Independently verify the Sentry issue in shared evidence. Read its URL with sentry.issues and assess it against the owner’s triage request: “'+topic+'”. If the issue reference has become unavailable, report the missing access.'
    } else if (replaced && !explicitQa) {
      question = member.name + ', the brief for this ' + focus + ' assignment is in the lead’s wording below. Do that work within your current permissions and report to ' + task.name + '.'
    } else if (explicitQa) {
      criteria = explicitQa.assign.criteria
      question = explicitQa.assign.question.replaceAll('{lead}',task.name)+' The owner asked: “'+topic+'”'
    } else if (published) {
      criteria = 'Exercise the owner’s acceptance criteria against '+published.head+' and return the verification evidence.'
      question = 'Verify '+published.url+' at commit '+published.head+' in the Pack homebase. Return each observed result and the evidence to '+task.name+'.'
    } else if (build) {
      criteria = 'Return the applicable prerequisite or review outcome, the evidence, and the next permitted step.'
      question = builderQuestion === undefined
        ? questions[focus]+' '+build.issue+' for the '+(build.base ?? 'default')+' base? Keep this review read-only.'
        : 'Triage the blocker for '+build.issue+' on '+(build.base ?? 'the default base')+
          '. Keep this review read-only. '+task.name+' asks: “'+scrub(builderQuestion).replace(/\s+/g,' ')+'”'
    } else if (review) {
      criteria = [success, 'Read the assigned diff and return the verified GitHub review permalink.'].filter(Boolean).join(' ')
      question = 'Read and review the PR diff at '+review.url+' on commit '+review.head+'. Use github.issue_update with action diff, then action review to post a formal GitHub review and return its permalink. The owner asked: “'+topic+'”'
    } else if (feedback) {
      criteria = [success, 'Return each finding with its file and line to ' + task.name + '. Do not post anything on GitHub.'].filter(Boolean).join(' ')
      question = 'Read and review the PR diff at ' + feedback.url + ' on commit ' + feedback.head +
        '. Use github.issue_update with action diff. Return private feedback to ' + task.name + '. The owner asked: “' + topic + '”'
    } else if (issueWork) {
      const directions = ownerLink && ownerIssues.size === 1
        ? directedIssueInstructions(brief, member.name) : ''
      question = [
        ownerLink ? 'Implement '+ownerLink+'.' : 'Implement the GitHub issue in the shared evidence.',
        'Read its filed criteria, verify each one and return the results.',
        task.scheduledOrigin ? 'The recurring assignment is: '+task.input : '',
        quoted ? 'The owner asked: “'+topic+'”' : '',
        directions ? 'The owner gave '+member.name+' these implementation instructions: “'+directions+'”' : '',
      ].filter(Boolean).join(' ')
      if (question.length > envelopeTextLimit)
        throw new KitError('limited', 'The complete named issue handoff exceeds the message limit. Use a shorter issue brief.')
    } else if (checkIn) {
      question = member.name + ', give a short update on your own work for this group. Report recent progress, the next step, and any blocker. Say what you checked this turn and what is still unverified. Keep this check-in read-only. The owner asked: “' + topic + '”'
      criteria = 'Return a concise first-person update grounded in current evidence.'
    } else if (spec.answerAs === 'recipient') {
      question = member.name + ', answer the part of the owner’s request that asks for your own answer or preference. ' +
        'References to the selected teammate’s answer or preference mean yours. The owner asked: “' + topic + '”'
      criteria = 'Return your own short answer in the first person.'
    } else if (focus === 'implement') {
      question = 'Implement the owner’s request' + (replyId ? ' using the work in the attached reply' : '') +
        '. Use your granted homebase editing and verification tools. Change only what the owner asked for; if a note, comment or ticket suggests changing something else, report it instead. The owner asked: “' + topic + '”'
    } else if (focus==='plan' || focus==='closeout') {
      question = questions[focus] + ' “' + topic + '”.' + (replyId ? ' Use the attached work as your starting point.' : '') + ' Keep this assignment to planning.'
    } else if (chief && spec.useOwnerRequest && !replyId) {
      question = 'You are the selected member for this Chief assignment. '+task.name+' has already chosen and assigned you. Execute the requested worker deliverables as yourself and return your result to '+task.name+'. The scoped brief below includes the lead’s completed routing steps for context. Own the remaining work instead of selecting another worker to replace you.\n\n'+chief.brief
    } else if (replyId) {
      question = (focus === 'review' ? 'Review the work in the attached reply.' : questions[focus] + ' the work in the attached reply?') +
        (spec.contextReplyId ? ' Use the accompanying context for the scope of this request.' : '') + ' The owner asked: “' + topic + '”'
    } else {
      question = questions[focus] + ' “' + topic + '”?'
    }
    if (swarmLead) question = 'Your assigned swarm deliverable is: '+criteria+'. Work on this part of the shared objective as yourself.\n\n'+question
    // Keep the original delegated limits visible even when the lead selects one step.
    if (chief && !spec.useOwnerRequest) question += '\n\nKeep this step within the authorized Chief assignment:\n'+chief.brief
    const workerScope=chief && (readOnly || c.readOnlyScope==='task'
      ? {directReport:false,hostedReport:false} : chiefWorkerScope(chief,replaced ? '' : topic ?? '',spec.useOwnerRequest===true))
    if (workerScope?.directReport)
      question += '\n\nDeliver the requested direct owner report in your final answer, with the verified hosted page link if requested. Wolfpack copies the completed report once into your own personal Wolfpack chat.'
    if (question.length > envelopeTextLimit)
      throw new KitError('limited', 'The compiled handoff exceeds the message limit. Use a shorter exact excerpt as topic and keep the selected reports attached.')
    const issueUrl = issue?.refs[0] ?? ownerLink
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify(delivery ? ['delivery', member.id, deliveryTopic] : [
          member.id,
          issueUrl ?? sentry?.refs[0] ?? question,
          criteria,
          replyId,
          spec.contextReplyId,
          review || undefined,
          // The passage is no longer in the question, so it still tells assignments apart.
          ...(replaced ? [topic] : []),
          ...(evidence ? [evidence.refs[0]] : []),
        ]),
      )
      .digest('hex')
    // Keep the existing dispatch identity. Retrying never rewrites the brief of
    // a child that already received the assignment.
    const wateringAssignment = wateringOrigin && !delivery && (background || focus === 'implement')
    if (spec.decisionScope && (!wateringAssignment || !brief.includes(spec.decisionScope))) {
      throw new KitError('denied', 'Use decisionScope only for an exact decision allowance from the private Watering Hole request.', undefined, 'request-context')
    }
    if (wateringAssignment) {
      const checklist = success
        ? String(success).split(/\r?\n/u).map(line => line.trim()).filter(Boolean).map((line, index) => (index + 1) + '. ' + line)
        : issueWork ? ['Use each acceptance criterion from the filed GitHub issue as a separate closeout item.']
        : ['The request states none. Say which observable result you are using as the finish line. The lead’s wording is a suggestion, not the operator’s.']
      criteria = [
        'Accountable owner: ' + member.name,
        'Decisions you can make: ' + (spec.decisionScope ?? 'No additional decisions were delegated. Ask the Alpha about choices outside the stated work.'),
        'This brief does not change tool grants or required approvals.',
        'Observable closeout criteria:',
        ...checklist,
        'In your private reply, give one numbered line per criterion: Met or Still open. Attach an evidence reference for each Met item and explain what is missing for each Still open item. Do not report the assignment complete while a criterion is still open.',
      ].join('\n')
    }
    const prior = route?.existing ?? (background ? p.rows(
        'select b.child,t.thread from background_assignments b join tasks t on t.id=b.child where lead in (select value from json_each(?)) and fingerprint=?',
        leads,
        fingerprint,
      )[0] : undefined)
    // An ask and an assignment are recorded separately, so each also checks the other's record.
    const asked = !prior && p.rows('select 1 from consultation_steps where lead in (select value from json_each(?)) and fingerprint=?',leads,fingerprint).length
    const assigned = !background && p.rows('select 1 from background_assignments where lead in (select value from json_each(?)) and fingerprint=?',leads,fingerprint).length
    if (asked || assigned)
      throw new KitError('conflict','That handoff was already sent. Use its result, or quote the next step and attach the relevant reply.')
    if (prior && replaced && p.rows("select json_extract(body,'$.note') note from events where task=? and kind='lead_note'", prior.child)[0]?.note !== note)
      throw new KitError('conflict','Your new wording was not delivered: that teammate already has this assignment with an earlier brief.')
    return {
      fingerprint,
      prior,
      background,
      readOnly,
      issueNumber: issueUrl ? githubItemLink(issueUrl)?.number : undefined,
      observationKey: task.scheduledOrigin
        ? undefined
        : handoffKey(p, c.root, member.id, {...spec, topic: replaced ? topic : spec.topic, success}, issueUrl, args),
      member: member.id,
      replyId: delivery ? undefined : replyId,
      contextReplyId: spec.contextReplyId,
      issue: issue ?? evidence ?? sentry,
      review,
      criteria,
      question,
      workerScope,
      route,
      note,
      notice: notices.join(' ') || undefined,
    }
  }
  const capacityRequest = () => {
    if (!ownerChat || groupMembers || swarmLead || choices || args.member || !allBackground || specs.length !== 1 ||
        args.deliveryText || args.reviewTarget || args.sentryIssue || args.answerAs || packAlphaContacts(p).alpha?.member !== c.member)
      throw new KitError('denied','Capacity routing is for one unnamed background assignment in the Pack Alpha’s owner chat. Use member for named or scoped work.','context')
    // Be conservative in ambiguous owner wording: an explicit name, choice or
    // ordered step must use the existing named handoff, never a substitution.
    if (addressed.length || namedTeammates(chief?.original ?? task.input, roster.filter(r => r.id !== c.member)).length ||
        roster.some(r => r.id !== c.member && String(chief?.original ?? task.input).includes(r.id)))
      throw new KitError('denied','The owner’s request names a teammate. Use the named member without capacity routing.','context')
    // Candidate preferences and live workload are intentionally not part of
    // identity. A restart or a different candidate order cannot send it again.
    const target = githubItemLink(args.issueTarget)?.url ?? args.issueTarget
    const success = args.success && brief.includes(args.success) && /[\p{L}\p{N}]/u.test(args.success) ? args.success : undefined
    const fingerprint = createHash('sha256').update(JSON.stringify([
      brief, args.focus, target ?? (args.useOwnerRequest || !args.topic ? brief : String(brief).includes(args.topic.trim()) ? args.topic : matchingPassage(String(brief), args.topic) ?? args.topic), success, args.replyId, args.contextReplyId,
    ])).digest('hex')
    const existing = p.rows(`select r.child,r.reason,r.availability,t.thread,t.owner,b.lead
      from consultation_capacity_routes r join tasks t on t.id=r.child
      join background_assignments b on b.child=r.child
      where r.root=? and r.sender=? and r.fingerprint=?`,task.root,c.member,fingerprint)[0]
    if (existing) {
      const member = activeRecipient(p,c,existing.owner,c.consultationMembers,'team.consult',diagnosticMembers)
      return prepareRequest({ ...args, member: member.id }, {
        fingerprint, member, reason: existing.reason, availability: existing.availability,
        existing: { child: existing.child, thread: existing.thread, lead: existing.lead },
      })
    }
    const loads = new Map(packWorkload(p).map(row => [row.id, row]))
    const pool = [...new Set<string>(args.capacityCandidates)].flatMap((id, index) => {
      const load = loads.get(id)
      return load ? [{ load, index }] : []
    })
    const rank = { available: 0, working: 1, at_capacity: 2, paused: 3 }
    pool.sort((a,b) => rank[a.load.availability] - rank[b.load.availability] ||
      (a.load.availability === 'available' ? 0 : a.load.queued - b.load.queued || a.load.running - b.load.running) || a.index - b.index)
    let denial: KitError | undefined
    for (const { load, index } of pool) {
      try {
        const member = activeRecipient(p,c,load.id,c.consultationMembers,'team.consult',diagnosticMembers)
        const reason = load.availability === 'paused' ? 'pack_paused' : load.availability !== 'available' ? 'qualified_pool_busy'
          : index ? 'available_backup' : 'available'
        return prepareRequest({ ...args, member: member.id }, { fingerprint, member, reason, availability: load.availability })
      } catch (error) {
        if (!(error instanceof KitError) || error.outcome !== 'denied') throw error
        denial ??= error
      }
    }
    if (denial) throw denial
    throw new KitError('denied','No qualified candidate is currently offered and granted for this assignment. No work was queued.','context')
  }
  const requests = args.capacityCandidates ? [capacityRequest()] : specs.map(spec => prepareRequest(spec))
  if (new Set(requests.map((r) => r.member)).size !== requests.length)
    throw new KitError('denied', 'Choose each specialist only once.')
  if (choices) {
    if (requests.length !== 1 || !choices.includes(requests[0].member))
      throw new KitError('denied', 'Choose one of the teammates named in the owner request.')
    if (!requests[0].prior && p.rows('select 1 from consultation_steps where lead in (select value from json_each(?)) union all select 1 from background_assignments where lead in (select value from json_each(?))', leads, leads).length)
      throw new KitError('conflict', 'One teammate has already received this request. Use the existing assignment.')
  }
  if (
    !dependency && !build &&
    addressed.length &&
    (requests.length !== addressed.length ||
      addressed.some((m) => !requests.some((r) => r.member === m.id)))
  )
    throw new KitError(
      'denied',
      'Include exactly the specialists named in this request.',
    )
  if (swarmLead) {
    const enrolled = p.one('select count(*) n from swarm_workers where root=?',task.root).n
    if (hasBackground || args.deliveryText || requests.length<2 || requests.length>4 ||
        requests.some(r=>r.readOnly) || enrolled && requests.some(r=>!r.prior))
      throw new KitError('denied','A swarm uses one ask-and-wait batch of two to four distinct workers. Do not use background assignments, delivery, or review-only mode.')
  }
  c.guard()
  if (task.scheduledModelEvaluation) {
    if (requests.length!==2 || requests[0].member===requests[1].member)
      throw new KitError('denied','Choose two distinct available model comparison workers.')
    const bindings = requests.map(request => {
      const personal = p.rows(`select h.binding from app_threads h where h.owner=? and h.peer is null
        and not exists(select 1 from groups g where g.id=h.id) order by h.id`,request.member)
      if (personal.length!==1) throw new KitError('denied','Choose comparison workers with a single active personal model.')
      return bindingSchema.parse(JSON.parse(personal[0].binding))
    })
    if (bindings[0].provider===bindings[1].provider && bindings[0].model===bindings[1].model && bindings[0].effort===bindings[1].effort)
      throw new KitError('denied','Choose workers configured with different model bindings.')
    task.modelEvaluationBindings = Object.fromEntries(requests.map((request,index) => [request.member,JSON.stringify(bindings[index])]))
  }
  const count = requests.filter((r) => !r.prior).length
  const background = requests.every(request => request.background)
  const extraContinuations = requests.filter(request => request.background && !request.prior).length
  const budget = p.one(
    'select messages,requests,budget_windows,request_limit from roots where id=?',
    task.root,
  )
  if (
    count &&
    (budget.messages + count * 2 > limits.messages ||
      (budget.request_limit !== null &&
        budget.requests + count + (extraContinuations + (background ? 0 : dependency ? 2 : 1)) >
          budget.request_limit * budget.budget_windows))
  )
    throw new KitError(
      'limited',
      'The remaining job budget cannot cover these questions, replies and a final answer. Choose fewer specialists.',
    )
  const childLimit = !dependency && !appDraft && !task.scheduledOrigin && !hasBackground ? Math.floor(limits.messages / 2) : limits.children
  if (
    task.depth >= limits.depth ||
    p.one('select count(*) n from tasks where parent=?', task.id).n + count > childLimit
  )
    throw new KitError(
      'limited',
      'This assignment has reached its delegation limit.',
    )
  return { task, requests, background, count, childLimit }
}

export function consultTeammate(
  p: Pack,
  c: Principal,
  args: Row,
  invocation: string,
  {appDraft,builderQuestion,approval}: {appDraft?:string;builderQuestion?:string;approval?: {
    begin?: () => void
    verify?: (plan: ReturnType<typeof prepareConsultation>) => void
    finish: (child: string) => void
  }} = {},
) {
  if (
    [args, ...(args.additional ?? [])].some(
      (a) => a.replyId || a.contextReplyId || a.issueTarget,
    )
  )
    reconcileSources(p)
  return p.tx(() => {
    approval?.begin?.()
    const plan = prepareConsultation(
      p,
      c,
      args,
      {appDraft,builderQuestion},
    )
    approval?.verify?.(plan)
    const { task, requests, background, count, childLimit } = plan
    if (count && args.openingReply && !p.rows(
      "select 1 from events where task=? and author=? and kind='text' and json_extract(body,'$.consultationOpening')=1 limit 1",
      task.id, task.owner,
    ).length) {
      p.event(task.thread, task.id, task.owner, 'text', { text: args.openingReply, consultationOpening: true })
    }
    if (task.scheduledOrigin && count) {
      const origin = task.scheduledOrigin
      task.request = p.event(
        task.thread,
        task.id,
        'system',
        'routine_handoff',
        {
          text: origin.instruction,
          routine: origin.routine,
          slot: origin.slot,
          origin: origin.origin,
        },
      )
    }
    const [primary, ...additional] = requests.map(
      ({
        member,
        note,
        notice,
        question,
        criteria,
        replyId,
        contextReplyId,
        review,
        issue,
        issueNumber,
        fingerprint: assignmentKey,
        prior,
        background: independent,
        readOnly,
        observationKey,
        workerScope,
        route,
      }) => {
        const receipt = (child: string, thread: string, reused: boolean) => {
          if (!route) return { child, thread }
          const now = Date.now()
          const skill = args.capacitySkill as string | undefined
          let shortage: { skill: string; roots: number; windowDays: number } | undefined
          if (!route.existing) {
            p.run(`insert into consultation_capacity_routes(root,sender,fingerprint,child,reason,availability,skill,created)
              values(?,?,?,?,?,?,?,?)`,task.root,task.owner,route.fingerprint,child,route.reason,route.availability,skill ?? null,now)
            if (!reused && skill && route.reason === 'qualified_pool_busy') {
              const day = 86_400_000, windowDays = 7
              const history = p.one(`select count(distinct root) roots,min(created) first,max(recommended) notified
                from consultation_capacity_routes where sender=? and skill=? and created>=? and reason='qualified_pool_busy'`,
                task.owner,skill,now-windowDays*day)
              if (history.roots >= 3 && now-history.first >= day && !history.notified) {
                p.run('update consultation_capacity_routes set recommended=1 where root=? and sender=? and fingerprint=?',
                  task.root,task.owner,route.fingerprint)
                shortage = { skill, roots: history.roots, windowDays }
              }
            }
          }
          return { child, thread, capacity: { member: route.member, reason: route.reason, availability: route.availability, reused,
            ...(shortage && { shortage }) } }
        }
        if (prior) return receipt(String(prior.child), String(prior.thread), true)
        const child = p.consult(
          task,
          member,
          task.request,
          appDraft
            ? 'Implement this local Agent App request: ' +
                args.topic +
                '. Your scoped draft ID is ' +
                appDraft +
                '. Use apps.author to describe, edit and build that draft. Return the verified build version to the requesting teammate.'
            : question,
          appDraft
            ? 'Return a compiled and tested app version with its fixture preview.'
            : criteria,
          childLimit,
          task.scheduledModelEvaluation ? {modelEvaluationBinding:task.modelEvaluationBindings[member]} : undefined,
        )
        const fingerprint = !task.scheduledOrigin && observationKey
        if (fingerprint)
          p.run(
            'insert into dexter_targets values(?,?,?)',
            child,
            fingerprint,
            issueNumber ?? null,
          )
        if (independent) {
          // The reply owns a distinct continuation on the lead's original thread.
          // Its receiver, wakeup, source checks and cancellation use the usual consultation path.
          const followup = p.task(
            task.root,
            task.owner,
            task.thread,
            task.input,
            'waiting_for_teammate',
          )
          inheritAccess(p, followup, [task.id])
          rememberSources(p, followup, sourcesFor(p, { tasks: [task.id] }))
          p.run(
            'update consultations set continuation=? where child=?',
            followup,
            child,
          )
          p.run(
            'insert into background_assignments values(?,?,?)',
            child,
            task.id,
            assignmentKey,
          )
        }
        if (review)
          p.run(
            'insert into consultation_pr_reviews(child,url,head) values(?,?,?)',
            child,
            review.url,
            review.head,
          )
        if (appDraft)
          p.run(
            'insert into app_build_assignments values(?,?)',
            child,
            appDraft,
          )
        if (issue)
          p.run(
            "update work_handoffs set checks=json_insert(checks,'$[#]',json(?)) where child=?",
            JSON.stringify(issue),
            child,
          )
        if (replyId)
          p.run(
            'insert into consultation_attachments(child,reply_event,context_event) values(?,?,?)',
            child,
            replyId,
            contextReplyId ?? null,
          )
        p.run('insert into goal_consultations values(?,?)', child, invocation)
        // Stored apart from the child's input, which scope, intent and quoting checks read.
        if (note) p.event(p.one('select thread from tasks where id=?', child).thread, child, 'system', 'lead_note', { note })
        p.run('insert into swarm_workers(root,task,member) select root,?,? from swarm_sessions where lead=?',child,member,task.id)
        if (workerScope) p.event(p.one('select thread from tasks where id=?',child).thread,child,'system','chief_worker_scope',
          {assignment:task.root,...workerScope})
        if (!independent || readOnly) p.run('insert into consultation_steps values(?,?,?,?)',child,task.id,assignmentKey,Number(readOnly))
        return { ...receipt(child, p.one('select thread from tasks where id=?', child).thread, false), ...(notice && { notice }) }
      },
    )
    if (!background) p.finish(task, 'waiting_for_teammate')
    approval?.finish(primary.child)
    return {
      ...primary,
      ...(background ? { mode: 'assign' as const } : {}),
      ...(additional.length ? { additional } : {}),
    }
  })
}
