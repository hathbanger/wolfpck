import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'

export const artifactUriPattern = /^artifact:\/\/sha256\/([a-f0-9]{64})$/

export function formatArtifactUri(sha256: string): string {
  const normalized = typeof sha256 === 'string' ? sha256.trim().toLowerCase() : ''
  if (!/^[a-f0-9]{64}$/.test(normalized)) throw Error('Invalid artifact sha256: expected 64 hex characters.')
  return `artifact://sha256/${normalized}`
}

export function parseArtifactUri(uri: string): { scheme: 'artifact'; algorithm: 'sha256'; sha256: string } | null {
  if (typeof uri !== 'string') return null
  const match = artifactUriPattern.exec(uri)
  return match ? { scheme: 'artifact', algorithm: 'sha256', sha256: match[1] } : null
}

export const extensionIdPattern = /^[a-z][a-z0-9-]{1,31}$/
export const extensionId = z.string().regex(extensionIdPattern, 'Use a lowercase id of 2 to 32 letters, digits or hyphens, starting with a letter.')
const host = z.string().regex(/^(?:\*|(?:\*\.)?[a-z0-9][a-z0-9.-]{0,252})$/i, 'Use a host name, *.domain, or * for any host.')
const setting = z.strictObject({
  type: z.enum(['string', 'number', 'boolean']),
  label: z.string().min(1).max(80),
  description: z.string().max(400).optional(),
  default: z.union([z.string().max(2000), z.number(), z.boolean()]).optional(),
  secret: z.boolean().optional(),
})
const sha256Hex = z.string().regex(/^[a-f0-9]{64}$/, 'Use a 64-character lowercase SHA-256 hex digest.')
const metricKey = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/, 'Use a key of up to 64 letters, digits, dots, hyphens or underscores.')

export const evalSchema = z.strictObject({
  command: z.string().trim().min(1).max(400),
  datasetSha256: sha256Hex.optional(),
  gates: z.record(metricKey, z.union([z.string().max(120), z.number().finite(), z.boolean()]))
    .refine(g => Object.keys(g).length <= 32, 'Use at most 32 eval gates.')
    .optional(),
})

export const verificationSchema = z.strictObject({
  commit: z.string().regex(/^[a-f0-9]{7,64}$/, 'Use a lowercase hex git commit hash (7 to 64 characters).'),
  verifiedAt: z.iso.datetime({ offset: true }),
  passed: z.boolean(),
  tests: z.strictObject({
    passed: z.number().int().min(0),
    failed: z.number().int().min(0),
  }).optional(),
  metrics: z.record(metricKey, z.number().finite())
    .refine(m => Object.keys(m).length <= 64, 'Use at most 64 verification metrics.')
    .optional(),
  canaries: z.record(metricKey, z.number().finite())
    .refine(c => Object.keys(c).length <= 32, 'Use at most 32 verification canaries.')
    .optional(),
})

export const manifestSchema = z.strictObject({
  id: extensionId,
  name: z.string().trim().min(1).max(80),
  version: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/, 'Use a semantic version such as 1.0.0.'),
  description: z.string().max(400).default(''),
  tagline: z.string().trim().max(120).optional(),
  tags: z.array(z.string().regex(/^[a-z][a-z0-9-]{0,23}$/, 'Use lowercase tags of up to 24 letters, digits or hyphens.')).max(8).default([]),
  wolfpack: z.string().max(40).default('*'),
  main: z.string().regex(/^(?!\/)(?!.*\.\.)[\w./-]+\.(?:ts|mjs|js)$/, 'main must be a relative .ts, .mjs or .js file inside the extension.'),
  permissions: z.strictObject({
    network: z.array(host).max(64).default([]),
    secrets: z.array(z.string().regex(/^[A-Z][A-Z0-9_]{1,63}$/)).max(64).default([]),
    commands: z.array(z.string().regex(/^[\w.-]{1,64}$/)).max(64).default([]),
    files: z.array(z.string().max(300)).max(32).default([]),
  }).default({ network: [], secrets: [], commands: [], files: [] }),
  settings: z.record(z.string().regex(/^[a-zA-Z][\w]{0,39}$/), setting).default({}),
  links: z.array(z.string().max(500)).max(16).default([]),
  eval: evalSchema.optional(),
  verification: verificationSchema.optional(),
})
export type ExtensionEval = z.infer<typeof evalSchema>
export type ExtensionVerification = z.infer<typeof verificationSchema>
export type ExtensionManifest = z.infer<typeof manifestSchema>
export type ExtensionPermissions = ExtensionManifest['permissions']

export function readManifest(dir: string): ExtensionManifest {
  let raw: unknown
  try { raw = JSON.parse(readFileSync(join(dir, 'wolfpack-extension.json'), 'utf8')) }
  catch { throw Error(`No readable wolfpack-extension.json in ${dir}.`) }
  const parsed = manifestSchema.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw Error(`Invalid extension manifest: ${issue.path.join('.') || 'manifest'}: ${issue.message}`)
  }
  for (const pattern of parsed.data.links) {
    try { new RegExp(pattern) } catch { throw Error(`Invalid extension manifest: links: ${pattern} is not a regular expression.`) }
    if (!pattern.startsWith('^https://') || !pattern.endsWith('$')) throw Error('Invalid extension manifest: links must be anchored ^https://…$ patterns.')
  }
  return parsed.data
}

export function settingDefaults(m: ExtensionManifest) {
  return Object.fromEntries(Object.entries(m.settings).flatMap(([key, s]) => s.default === undefined ? [] : [[key, s.default]]))
}

export function resolveSettings(m: ExtensionManifest, saved: Record<string, unknown> = {}) {
  const out: Record<string, string | number | boolean> = settingDefaults(m)
  for (const [key, s] of Object.entries(m.settings)) {
    const value = saved[key]
    if (value === undefined) continue
    if (typeof value !== s.type) throw Error(`Setting ${key} must be a ${s.type}.`)
    out[key] = value as string | number | boolean
  }
  return out
}

export function permissionChanges(before: ExtensionPermissions, after: ExtensionPermissions) {
  return (Object.keys(after) as (keyof ExtensionPermissions)[]).flatMap(kind =>
    after[kind].filter(v => !before[kind].includes(v)).map(v => `${kind}: ${v}`))
}
