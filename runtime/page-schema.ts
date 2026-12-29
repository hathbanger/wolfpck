import { z } from 'zod'

const line = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\x00-\x1f\x7f]+$/)
const cell = z.union([z.string().max(200), z.number().finite(), z.null()])

const chart = z.strictObject({
  kind: z.enum(['bar', 'line']),
  title: line(120),
  unit: line(24).optional(),
  x: z.array(line(40)).min(1).max(60),
  series: z.array(z.strictObject({ name: line(40), values: z.array(z.number().finite().nullable()).min(1).max(60) })).min(1).max(4),
}).refine((c) => c.series.every((s) => s.values.length === c.x.length), 'Give each series one value per x label.')

const table = z.strictObject({
  columns: z.array(line(60)).min(1).max(8),
  rows: z.array(z.array(cell).min(1).max(8)).min(1).max(200),
}).refine((t) => t.rows.every((r) => r.length === t.columns.length), 'Give each table row one cell per column.')

export const plan = z.strictObject({
  steps: z.array(line(400)).min(1).max(24),
  decisions: z.array(line(400)).max(12),
})
export const poll = z.strictObject({
  question: line(240),
  choices: z.array(line(120)).min(2).max(10).refine(values =>
    new Set(values.map(value => value.normalize('NFKC').toLowerCase())).size === values.length, 'Give distinct choices.'),
})

export const release = z.strictObject({
  version: line(80).optional(),
  status: z.enum(['planned', 'rolling out', 'live', 'rolled back', 'unconfirmed']).describe('Use unconfirmed unless the rollout state is known.'),
  changes: z.array(line(480)).min(1).max(16),
  verification: z.array(line(480)).min(1).max(12),
  next: z.array(line(480)).max(12).optional(),
})

export const pageInput = {
  release: release.optional(),
  confidential:z.boolean().optional().describe('Only named people open it; hide title and summary in link previews. Defaults on for plans and releases.'),
  plan: plan.optional(),
  poll: poll.optional(),
  title: line(140).describe('Plain headline.'),
  summary: z.string().trim().min(20).max(800).describe('Answer first, then any caveat.'),
  preview: z.strictObject({
    title: line(64),
    description: line(120),
  }).optional(),
  stats: z.array(z.strictObject({ label: line(40), value: line(24), note: line(80).optional() })).max(4).optional()
    ,
  sections: z.array(z.strictObject({
    heading: line(100),
    body: z.string().trim().min(1).max(6000).describe('Markdown, no HTML.'),
    chart: chart.optional(),
    table: table.optional(),
  })).max(12).describe('Include at least one section unless this is a WolfRelease.'),
  sources: z.array(z.strictObject({ label: line(120), url: z.url().max(500).optional() })).max(12).optional(),
  dataAsOf: z.iso.datetime({ offset: true }).optional(),
}

/** What a Watering Hole is for. Set by the owner; it never changes the revision guests were admitted to. */
export const roomTopic = z.strictObject({ name: line(60).optional(), about: z.string().trim().min(1).max(500).optional() })

export const pageBody = z.strictObject({ ...pageInput, topic: roomTopic.optional() })
  .refine(page => [page.plan, page.poll, page.release].filter(Boolean).length <= 1, 'Choose one Page type.')
  .refine(page => !!page.release || page.sections.length > 0, 'Give the Page at least one section.')
export type PageBody = z.infer<typeof pageBody>
