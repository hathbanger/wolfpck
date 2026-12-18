import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { extensionId } from './manifest.ts'

const permissions = z.object({
  network: z.array(z.string()), secrets: z.array(z.string()), commands: z.array(z.string()), files: z.array(z.string()),
})
export const installedRecord = z.object({
  id: extensionId,
  name: z.string(),
  version: z.string(),
  source: z.string(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  permissions,
  enabled: z.boolean(),
  allPacks: z.boolean().default(false),
  settings: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).default({}),
  installedAt: z.number(),
  updatedAt: z.number().optional(),
})
export type InstalledRecord = z.infer<typeof installedRecord>
const installedFile = z.object({ v: z.literal(1), extensions: z.record(z.string(), installedRecord) })

export const extensionsDir = (root: string) => join(root, 'extensions')
export const installedPath = (root: string) => join(extensionsDir(root), 'installed.json')
export const versionDir = (root: string, id: string, version: string) => join(extensionsDir(root), id, version)

export function readInstalled(root: string): Record<string, InstalledRecord> {
  const file = installedPath(root)
  if (!existsSync(file)) return {}
  return installedFile.parse(JSON.parse(readFileSync(file, 'utf8'))).extensions
}

export function writeInstalled(root: string, extensions: Record<string, InstalledRecord>) {
  mkdirSync(extensionsDir(root), { recursive: true, mode: 0o700 })
  const file = installedPath(root), temp = file + '.' + process.pid + '.tmp'
  writeFileSync(temp, JSON.stringify({ v: 1, extensions }, null, 2) + '\n', { mode: 0o600 })
  renameSync(temp, file)
}

export function installedStamp(root: string) {
  try { return statSync(installedPath(root)).mtimeMs } catch { return 0 }
}

export const packExtensionsSchema = `create table if not exists pack_extensions(
  id text primary key, enabled integer not null check(enabled in (0,1)), at integer not null);
create table if not exists ext_migrations(
  extension text not null, id text not null, at integer not null, primary key(extension,id));`

