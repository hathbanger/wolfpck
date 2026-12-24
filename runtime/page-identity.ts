import type { PageBody } from './page-schema.ts'
import { createHash } from 'node:crypto'
import { dirname } from 'node:path'
import type { Pack } from './store.ts'
import type { Viewer } from './page-access.ts'

export const digest = (...parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
export const profiles = (p: Pack) => dirname(dirname(p.dir))
export const accountRule = (v: Viewer) => 'account:' + digest(v.provider, v.subject)
export const pageRevision = (body: PageBody, member: string) =>
  digest({ ...body, confidential: undefined, topic: undefined }, member)
