import { z } from 'zod'

const sample = z.strictObject({
  provider: z.string().trim().min(1).max(64), model: z.string().trim().min(1).max(120),
  effort: z.string().trim().min(1).max(32).optional(),
  attempted: z.number().int().min(0).max(100), accepted: z.number().int().min(0).max(100),
  p50Ms: z.number().nonnegative().finite().optional(), p90Ms: z.number().nonnegative().finite().optional(),
  tokens: z.number().int().nonnegative().optional(), referenceUsd: z.number().nonnegative().finite().optional(), referencePricedCases: z.number().int().nonnegative().optional(),
  reportedUsd: z.number().nonnegative().finite().optional(), reportedCostCalls: z.number().int().nonnegative().optional(),
})
export const modelTaskClass = z.enum(['report-draft','triage-draft','routine-read','coordination-draft','research-draft','review-draft','support-draft'])
export const placementCohort = z.strictObject({
  taskClass: modelTaskClass,
  pack: z.uuid().optional(),
  member: z.uuid().optional(),
}).refine(value => !value.member || !!value.pack, 'A member-specific evaluation must identify its Pack.')
export const modelEvaluationInput = z.strictObject({
  // Timestamp keys may use ISO T/Z. Persist one canonical key per spelling.
  key: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,59}$/).toLowerCase().describe('1–60 letters, digits or hyphens, starting with a letter or digit. Saved in lowercase.'), subject: z.string().trim().min(1).max(120),
  cohort: placementCohort.optional(),
  cases: z.number().int().min(1).max(100), baseline: sample, candidate: sample,
  acceptance: z.string().trim().min(1).max(300), finding: z.string().trim().min(1).max(500),
}).superRefine((entry,ctx)=>{
  for(const name of ['baseline','candidate'] as const){
    const row=entry[name]
    if(row.attempted>entry.cases||row.accepted>row.attempted||row.reportedCostCalls!==undefined&&row.reportedCostCalls>row.attempted||row.p50Ms!==undefined&&row.p90Ms!==undefined&&row.p50Ms>row.p90Ms)
      ctx.addIssue({code:'custom',path:[name],message:'Measurements must fit the matching fixture count and ordered latency percentiles.'})
    if((row.referenceUsd===undefined)!==(row.referencePricedCases===undefined)||row.referenceUsd!==undefined&&(!row.referencePricedCases||row.referencePricedCases>row.attempted))
      ctx.addIssue({code:'custom',path:[name],message:'Reference dollars require the number of cases with measured prices.'})
    if((row.reportedUsd===undefined)!==(row.reportedCostCalls===undefined)||row.reportedUsd!==undefined&&!row.reportedCostCalls)
      ctx.addIssue({code:'custom',path:[name],message:'Reported charges require a nonzero receipt count.'})
  }
})
export type Evaluation = z.infer<typeof modelEvaluationInput>
