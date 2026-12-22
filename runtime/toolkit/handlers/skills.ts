import type { ToolHandler } from './index.ts'
import { discoverPublicPackSkills } from '../../public-pack-skills.ts'
import { inspectReview, propose } from '../../workshop/reviews.ts'
import { nominateSkill } from '../../workshop/skill-nominations.ts'
import { usageReport } from '../../workshop/activity.ts'
import { draftScoutSkill } from '../../workshop/skill-scout.ts'
import { searchBirdSkills } from '../integrations.ts'
import { recordPlanStep } from '../../plan-execution.ts'
import { reportRunbookStep } from '../../library-runs.ts'
import { readSkill, recordOutcome, skillCatalog } from '../../workshop/skills.ts'
import { scrub, deny, KitError } from '../contracts.ts'
import { access, type InvokeState } from '../host.ts'

async function sessionsInspectTool(inv: InvokeState) {
  const { p, c, a, result } = inv
  result.data = inspectReview(p, c, a.review, a.page, a.skill, a.path, a.previousProposal)
  result.summary = 'Read the submitted execution.'
}

async function skillsProposeTool(inv: InvokeState) {
  const { p, c, a, result } = inv
  result.data = propose(p, c, a)
  result.summary = 'Recorded the review decision.'
}

async function skillsNominateTool(inv: InvokeState) {
  const { p, c, a, result } = inv
  result.data = nominateSkill(p, c, a)
  result.summary = 'Nominated the verified procedure for Workshop review.'
}

async function runbookReportTool(inv: InvokeState) {
  const { p, c, a, result } = inv
  result.data = reportRunbookStep(p, c.runbookTask!, a.step, a.status, a.detail)
  result.summary = 'Recorded the result for step ' + a.step + '.'
}

async function skillsListTool(inv: InvokeState) {
  const { p, c, a, result } = inv
  if ((a.usage || a.skill || a.offset) && (!c.dexter || !c.privateAccess)) deny()
  result.data = {
    skills: skillCatalog(p, c.member, c.audience, !c.privateAccess),
    ...(a.usage ? { usage: usageReport(p, a.skill, a.offset) } : {}),
  }
  result.summary = 'Read the effective skill catalog.'
}

async function skillsDiscoverPublicTool(inv: InvokeState) {
  const { p, c, a, signal, result } = inv
  const found = await discoverPublicPackSkills(p, c.member, a.topic, signal)
  c.guard()
  result.data = found
  if (c.dexter) result.provenance = found.candidates.map((candidate) => candidate.source)
  result.summary = 'Compared published skill catalogues with Pack skills.'
}

async function birdSearchTool(inv: InvokeState) {
  const { p, c, a, signal, result, tool: t } = inv
  if (scrub(a.query) !== a.query) throw new KitError('failed', 'Use public search terms without credential material.')
  const found = await searchBirdSkills(a.query, signal)
  access(p, c, t)
  result.data = found
  result.provenance = found.items.map((item) => item.url)
  result.summary = 'Searched recent public X posts through Birdclaw.'
}

async function skillsScoutDraftTool(inv: InvokeState) {
  const { p, c, a, result } = inv
  result.data = draftScoutSkill(p, c, a)
  result.summary = 'Recorded the scouting draft result.'
}

async function skillsReadTool(inv: InvokeState) {
  const { p, c, a, result } = inv
  result.data = readSkill(p, c, a.id, a.path)
  result.summary = 'Loaded ' + a.id + '.'
}

async function skillsRecordOutcomeTool(inv: InvokeState) {
  const { p, c, a, result } = inv
  result.data = recordOutcome(p, c, a.invocation, a.outcome, scrub(a.detail))
  result.summary = 'Recorded the reported skill outcome.'
}

export const skillsHandlers = {
  'sessions.inspect': sessionsInspectTool,
  'skills.propose': skillsProposeTool,
  'skills.nominate': skillsNominateTool,
  'wolfplan.report': async ({ p, c, a, result }) => {
    result.data = recordPlanStep(p, c.planReportTask!, c.run, a.step, a.status, a.detail)
    result.summary = 'Recorded Wolfplan step ' + a.step + '.'
  },
  'runbook.report': runbookReportTool,
  'skills.list': skillsListTool,
  'skills.discover_public': skillsDiscoverPublicTool,
  'bird.search': birdSearchTool,
  'skills.scout_draft': skillsScoutDraftTool,
  'skills.read': skillsReadTool,
  'skills.recordOutcome': skillsRecordOutcomeTool,
} satisfies Record<string, ToolHandler>
