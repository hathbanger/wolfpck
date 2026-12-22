import { readCostFile, costReport } from './cost-ledger.ts'
import { readCloudUsage } from './cloud-usage.ts'
import { liveMessageBody } from './live-messages.ts'
import type { Pack } from './store.ts'
import { scrub } from './toolkit/contracts.ts'
import { workBriefSource } from './work-brief.ts'
import { modelEvaluations } from './workshop/model-evaluations.ts'
import { modelAdvisor, workshopModelMetrics } from './workshop/model-advisor.ts'
import { modelPlacementReceipts } from './model-placement.ts'
import { workshopPacks } from './workshop/workspace.ts'

const week = 7 * 86_400_000
const cacheMs = 5 * 60_000

function recommendation(w: Pack, advisor: { member: string; thread: string }) {
  const source = workBriefSource(w.id, advisor.member, advisor.thread, 'meter-model-advice')
  const row = w.rows(`select m.id,m.body,m.updated from live_messages m
    where m.source=? and m.author=? and m.thread=? and m.writer='native' and m.app='Brief'
    and not exists(select 1 from hidden_messages h where h.event=m.id)`, source, advisor.member, advisor.thread)[0]
  if (!row) return null
  let raw: unknown
  try { raw = JSON.parse(row.body) } catch { return null }
  const body = liveMessageBody.safeParse(raw)
  if (!body.success) return null
  const changes = (body.data.blocks ?? []).flatMap(block => {
    if (block.kind !== 'section') return []
    const detail = block.blocks.flatMap(child => child.kind === 'text' ? [scrub(child.text)] : []).join(' ')
    return [{ title: scrub(block.label), detail }]
  })
  return { updated: Number(row.updated), changes, target: { pack: w.id, thread: advisor.thread, event: String(row.id) } }
}

function modelEvidence(w: Pack, now: number) {
  const metrics = workshopModelMetrics(w, { asOf: now, days: 7, limit: 1 }, now)
  return {
    asOf: metrics.asOf,
    coverage: metrics.coverage,
    leaders: metrics.costLeaders.slice(0, 5),
    cohorts: metrics.costCohortLeaders,
    priceError: metrics.priceError,
  }
}

type ModelEvidence = ReturnType<typeof modelEvidence>

/** Retain only aggregate telemetry, independently of the visible Command Center polling loop. */
export class CommandCenterCosts {
  private readEvidence: typeof modelEvidence
  constructor(readEvidence=modelEvidence) {this.readEvidence=readEvidence}
  private cached?: { workshop: Pack; checkedAt: number; evidence: ModelEvidence | null; error?: string }

  read(root: string, workshop: Pack | undefined, now = Date.now()) {
    const { file, error } = readCostFile(root)
    const current = costReport(file, now)
    const prior = costReport(file, now - week)
    const advisor = workshop && modelAdvisor(workshop)
    let evidence: ModelEvidence | null = null
    let evidenceError: string | undefined
    if (workshop && advisor) {
      if (this.cached?.workshop === workshop && now >= this.cached.checkedAt && now - this.cached.checkedAt < cacheMs) {
        evidence = this.cached.evidence
        evidenceError = this.cached.error
      } else {
        try {
          evidence = this.readEvidence(workshop, now)
          this.cached = { workshop, checkedAt: now, evidence }
        } catch {
          evidenceError = 'Model usage could not be refreshed.'
          if (this.cached?.workshop === workshop) evidence = this.cached.evidence
          this.cached = {workshop,checkedAt:now,evidence,error:evidenceError}
        }
      }
    }
    const counts=new Map<string,number>()
    for (const entry of file.entries) if(entry.kind==='pending'&&entry.scope!=='outside') counts.set(entry.category,(counts.get(entry.category)??0)+1)
    const currencies=new Map<string,number>()
    for (const entry of current.unconverted) currencies.set(entry.currency,(currencies.get(entry.currency)??0)+1)
    return {
      asOf: now, entryCount: current.entryCount, error,
      cloudUsage: readCloudUsage(root,now),
      pool: current.pool, attributed: current.attributed, unallocated: current.unallocated,
      priorPool: prior.pool,
      vendors: current.vendors.slice(0, 8).map(v => ({ vendor: scrub(v.vendor), runRateMonthly: v.runRateMonthly, prepaid30: v.prepaid30 })),
      missing: [...[...counts].map(([category,n])=>`${category.replaceAll('_',' ')}: ${n} pending`),...[...currencies].map(([currency,n])=>`${currency}: ${n} conversion needed`)],
      evaluations:modelEvaluations(workshop),
      placements:workshop?workshopPacks(workshop).flatMap(pack=>{
        const packName=scrub(String(pack.one('select name from pack').name))
        const names=new Map(pack.rows('select id,name from agents').map(agent=>[agent.id,scrub(String(agent.name))]))
        return modelPlacementReceipts(pack).map(route=>({...route,pack:pack.id,packName,memberName:names.get(route.member)??'Wolf'}))
      }).sort((a,b)=>b.updated-a.updated).slice(0,20):[],
      evidence, evidenceError,
      meter: workshop && advisor ? { target: { pack: workshop.id, thread: advisor.thread }, recommendation: recommendation(workshop, advisor) } : null,
    }
  }
}

export type CommandCenterCostView = ReturnType<CommandCenterCosts['read']>
