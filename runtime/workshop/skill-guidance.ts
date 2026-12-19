import type { Row } from '../toolkit/contracts.ts'
import type { Pack } from '../store.ts'
import { skillCatalog } from './skills.ts'

const common = new Set('the this that and for with from using into verify check task before after'.split(' '))
const words = (s: string) => new Set((s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(w => w.length > 2 && !common.has(w)))

// Rank only the effective catalog. Do not fetch prompts, failures or skills from other tasks.
export function taskSkillGuidance(p: Pack, member: string, audience: string[], shared: boolean, intent: string, review: boolean) {
  const terms = words(intent.slice(0, 32000))
  const hits = (s: string) => [...words(s)].filter(w => terms.has(w)).length
  const ranked = skillCatalog(p, member, audience, shared).map(skill => ({skill, score:
    (review && skill.name === 'review-execution' ? 10000 : 0) +
    (intent.includes(skill.name) ? 100 : 0) + 4 * hits(skill.name) + hits(skill.description)}))
    .filter(r => r.score > 0).sort((a,b) => b.score-a.score || a.skill.name.localeCompare(b.skill.name))
  const selected: Row[] = [], descriptions = new Set<string>()
  for (const { skill } of ranked) {
    const key = skill.description.trim().toLowerCase()
    if (descriptions.has(key)) continue
    descriptions.add(key); selected.push(skill)
    if (selected.length === 3) break
  }
  return selected
}
