import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Row } from '../toolkit/contracts.ts'
import type { Pack } from '../store.ts'
import { packageInfo } from './skills.ts'

const shapes = new Map([
  ['verify-candidate-review-handoff', ['candidate-review-handoff', 'changed-head-handoff']],
  ['verify-desktop-renderer-change', ['desktop-renderer', 'missing-renderer-proof']],
])
export const canaryShapes = (name: string) => shapes.get(name)
const ref = z.string().regex(/^[a-f0-9]{64}$/)
const observation = z.strictObject({pass:z.boolean(), receipt:z.uuid()})
const pair = z.strictObject({fixture:z.string().min(1).max(64), fixtureRef:ref, model:z.string().min(1).max(128), opening:z.string().regex(/^[a-f0-9]{40}$/), baseline:observation, candidate:observation})
const schema = z.strictObject({proposal:z.uuid(), baseline:ref.nullable(), candidate:ref, reviewer:z.uuid(), trials:z.array(pair).length(2), rollback:z.strictObject({restored:ref.nullable(),receipt:z.uuid()}), receiving:z.uuid()})

// Canonical field order comes from the strict schema, not the submitter's JSON order.
export function canaryProofTarget(raw: unknown) {
  const {receiving:_, ...comparison} = schema.parse(raw)
  return 'skill-canary/' + createHash('sha256').update(JSON.stringify(comparison)).digest('hex')
}

// Imported by the owner through Improvements, never accepted from skills.propose.
// This validates identity and the matched comparison; the operator checks the
// independent receiving artifacts before importing. IDs alone are not attestations.
export function recordSkillCanary(w: Pack, p: Row, raw: unknown) {
  const required = canaryShapes(p.name)
  if (!required) return
  const receipt = schema.safeParse(raw)
  if (!receipt.success) throw Error('Attach the independently reviewed matched canary, rollback and receiving receipt before approval.')
  const r = receipt.data, gauge = w.one('select member from workshop_engineer').member
  const base = w.rows('select v.ref from skill_heads h join skill_versions v using(scope,owner,name,version) where h.scope=? and h.owner=? and h.name=? and h.generation=?',p.scope,p.owner,p.name,p.base)[0]?.ref ?? null
  if (r.proposal !== p.id || r.reviewer !== gauge || r.baseline !== base || r.candidate !== packageInfo(JSON.parse(p.package)).ref || r.rollback.restored !== base) throw Error('Canary identities or rollback do not match the current proposal.')
  const proofs = [r.receiving,r.rollback.receipt,...r.trials.flatMap(t=>[t.baseline.receipt,t.candidate.receipt])]
  if (new Set(proofs).size !== proofs.length || required.some(f=>!r.trials.some(t=>t.fixture===f)) || r.trials.some(t=>!t.candidate.pass)) throw Error('Each required fixture needs a distinct passing candidate readback; missing, reused or losing trials cannot promote.')
  if (!w.rows(`select 1 from live_messages m where m.id=? and m.writer='native' and m.app='Verification'
    and m.source like 'work-proof/%' and m.author=? and m.updated>=? and m.body->>'status'='succeeded' and m.body->>'title'=?
    and exists(select 1 from json_each(m.body,'$.rows') r where r.value->>'label'='Evidence')
    and not exists(select 1 from hidden_messages h where h.event=m.id)`,r.receiving,gauge,p.created,canaryProofTarget(r)).length)
    throw Error('Supply the confirmed Gauge receiving proof for this exact matched comparison.')
  w.run('insert into skill_canary_receipts(proposal,receipt) values(?,?)',p.id,JSON.stringify(r))
}
