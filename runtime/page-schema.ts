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

export const pageInput = {
  title: line(140).describe('What the page shows, as a plain headline. Not a conclusion.'),
  summary: z.string().trim().min(20).max(800).describe('Two to four sentences: the answer first, then the one caveat that matters.'),
  preview: z.strictObject({
    title: line(64),
    description: line(120),
  }).optional().describe('Share copy from the report. Keep facts exact.'),
  stats: z.array(z.strictObject({ label: line(40), value: line(24), note: line(80).optional() })).max(4).optional()
    .describe('Up to four headline numbers.'),
  sections: z.array(z.strictObject({
    heading: line(100),
    body: z.string().trim().min(1).max(6000).describe('Markdown. Links, lists, emphasis and tables are allowed; raw HTML is shown as text.'),
    chart: chart.optional(),
    table: table.optional(),
  })).min(1).max(12),
  sources: z.array(z.strictObject({ label: line(120), url: z.url().max(500).optional() })).max(12).optional(),
  dataAsOf: z.iso.datetime({ offset: true }).optional().describe('When the data was read, as an ISO 8601 time.'),
}

export const pageBody = z.strictObject(pageInput)
export type PageBody = z.infer<typeof pageBody>
