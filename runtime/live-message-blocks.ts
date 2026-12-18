import { z } from 'zod'

const key = z.string().regex(/^[\w-]{1,48}$/)
const label = z.string().max(140)
const value = z.string().max(360)
const source = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('task'), id: z.uuid() }),
  z.strictObject({ kind: z.literal('watch'), id: z.uuid() }),
  z.strictObject({ kind: z.literal('audit'), id: z.uuid() }),
  z.strictObject({
    kind: z.literal('app_task'),
    app: z.string().regex(/^[a-z][a-z0-9-]{0,59}$/),
    id: z.uuid(),
  }),
])
const leaf = z.discriminatedUnion('kind', [
  z.strictObject({ key, kind: z.literal('text'), text: z.string().max(4000) }),
  z.strictObject({ key, kind: z.literal('metric'), label, value }),
  z.strictObject({
    key,
    kind: z.literal('progress'),
    label,
    value: z.number().min(0).max(100),
  }),
  z.strictObject({
    key,
    kind: z.literal('list'),
    label,
    items: z.array(value).max(20),
  }),
  z.strictObject({
    key,
    kind: z.literal('table'),
    label,
    columns: z.array(label).min(1).max(8),
    rows: z.array(z.array(value).max(8)).max(20),
  }),
  z.strictObject({ key, kind: z.literal('source'), label, source }),
])
export const liveBlock = z.union([
  leaf,
  z.strictObject({
    key,
    kind: z.literal('section'),
    label,
    blocks: z.array(leaf).max(10),
  }),
])
export const liveBlocks = z
  .array(liveBlock)
  .max(16)
  .superRefine((blocks, ctx) => {
    const keys = new Set<string>()
    for (const block of blocks.flatMap((block) =>
      block.kind === 'section' ? [block, ...block.blocks] : [block],
    )) {
      if (keys.has(block.key))
        ctx.addIssue({ code: 'custom', message: 'Block keys must be unique.' })
      keys.add(block.key)
    }
    if (JSON.stringify(blocks).length > 32000)
      ctx.addIssue({
        code: 'custom',
        message: 'Blocks exceed the card size limit.',
      })
  })
export type LiveBlock = z.infer<typeof liveBlocks>[number]
export type LiveSource = z.infer<typeof source>
export type LiveBlockView =
  | Exclude<LiveBlock, { kind: 'source' | 'section' }>
  | {
      key: string
      kind: 'source'
      label: string
      value: string
      verifiedAt?: number
      stale?: boolean
    }
  | { key: string; kind: 'section'; label: string; blocks: LiveBlockView[] }
export function layout(blocks: LiveBlock[]): unknown {
  return blocks.map((block) =>
    block.kind === 'section'
      ? { key: block.key, kind: block.kind, blocks: layout(block.blocks) }
      : { key: block.key, kind: block.kind },
  )
}
