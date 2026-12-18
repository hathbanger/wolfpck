import { execFile } from 'node:child_process'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { promisify } from 'node:util'
import { z } from 'zod'

const run = promisify(execFile)
const status = z.enum(['granted', 'denied', 'undetermined', 'unchecked', 'unavailable', 'error'])
const probe = z.object({
  accessibility: status,
  automation: z.record(z.string(), status),
  folders: z.record(z.string(), status),
  fullDisk: status,
})
type Probe = z.infer<typeof probe>
export type PermissionStatus = z.infer<typeof status>

export const permissionIds = ['accessibility', 'automation', 'folders', 'fullDisk'] as const
export type PermissionId = typeof permissionIds[number]

const panes: Record<PermissionId, { label: string; detail: string; pane: string; prompts: boolean }> = {
  accessibility: { label: 'Accessibility', detail: 'UI scripting through System Events.', pane: 'Privacy_Accessibility', prompts: true },
  automation: { label: 'Automation', detail: 'Scripting apps with osascript.', pane: 'Privacy_Automation', prompts: true },
  folders: { label: 'Desktop, Documents and Downloads', detail: 'Terminal commands that read or write these folders.', pane: 'Privacy_FilesAndFolders', prompts: true },
  fullDisk: { label: 'Full Disk Access', detail: 'Mail, Messages, Safari and other protected data. macOS cannot ask for this; turn it on in Settings.', pane: 'Privacy_AllFiles', prompts: false },
}

export const settingsUrl = (id: PermissionId) => `x-apple.systempreferences:com.apple.preference.security?${panes[id].pane}`

export type PermissionItem = { id: PermissionId; label: string; detail: string; status: PermissionStatus; parts?: Record<string, PermissionStatus>; prompts: boolean }
export type HostPermissions =
  | { supported: false; reason: string }
  | { supported: true; app: 'Wolfpack Server'; checkedAt: string | null; promptedAt: string | null; items: PermissionItem[]; missing: PermissionId[]; checking: boolean; checkFailed?: boolean }

const savedReport = z.object({ checkedAt: z.iso.datetime(), promptedAt: z.iso.datetime().nullable(), probe })
type Saved = z.infer<typeof savedReport>

function combined(parts: Record<string, PermissionStatus>): PermissionStatus {
  const values = Object.values(parts)
  for (const s of ['denied', 'undetermined', 'error', 'unchecked'] as const) if (values.includes(s)) return s
  return values.includes('granted') ? 'granted' : 'unavailable'
}

export function permissionItems(p: Probe): PermissionItem[] {
  const statuses: Record<PermissionId, { status: PermissionStatus; parts?: Record<string, PermissionStatus> }> = {
    accessibility: { status: p.accessibility },
    automation: { status: combined(p.automation), parts: p.automation },
    folders: { status: combined(p.folders), parts: p.folders },
    fullDisk: { status: p.fullDisk },
  }
  return permissionIds.map((id) => ({ id, label: panes[id].label, detail: panes[id].detail, prompts: panes[id].prompts, ...statuses[id] }))
}

const missing = (items: PermissionItem[]) => items.filter((i) => i.status !== 'granted' && i.status !== 'unavailable').map((i) => i.id)

type Options = {
  helper?: string
  file: string
  platform?: string
  exec?: (file: string, args: string[], timeout: number) => Promise<string>
  open?: (url: string) => Promise<void>
  now?: () => Date
}

export function hostPermissions({
  helper,
  file,
  platform = process.platform,
  exec = async (f, args, timeout) => (await run(f, args, { timeout, encoding: 'utf8' })).stdout,
  open = async (url) => { await run('/usr/bin/open', [url], { timeout: 10_000 }) },
  now = () => new Date(),
}: Options) {
  let saved: Saved | undefined
  try { saved = savedReport.safeParse(JSON.parse(readFileSync(file, 'utf8'))).data } catch { saved = undefined }
  let running: Promise<HostPermissions> | undefined
  let checkFailed = false

  const view = (): HostPermissions => {
    if (platform !== 'darwin') return { supported: false, reason: 'Permissions apply only on macOS.' }
    if (!helper) return { supported: false, reason: 'This server is not running under Wolfpack Server. Reinstall it with wolfpackctl install.' }
    const items = saved ? permissionItems(saved.probe) : []
    return { supported: true, app: 'Wolfpack Server', checkedAt: saved?.checkedAt ?? null, promptedAt: saved?.promptedAt ?? null, items, missing: missing(items), checking: running !== undefined, checkFailed }
  }

  const check = (prompt: boolean) => running ??= (async () => {
    await Promise.resolve()
    try {
      if (platform !== 'darwin' || !helper) return view()
      const out = await exec(helper, ['--permissions', ...(prompt ? ['--prompt'] : [])], prompt ? 10 * 60_000 : 20_000)
      const result = probe.parse(JSON.parse(out))
      const at = now().toISOString()
      if (!prompt && saved) result.folders = Object.fromEntries(Object.entries(result.folders).map(([k, v]) => [k, v === 'unchecked' ? saved!.probe.folders[k] ?? v : v]))
      const next = { checkedAt: at, promptedAt: prompt ? at : saved?.promptedAt ?? null, probe: result }
      writeFileSync(file + '.tmp', JSON.stringify(next), { mode: 0o600 })
      renameSync(file + '.tmp', file)
      saved = next
      checkFailed = false
    } catch (error) {
      checkFailed = true
      throw error
    } finally {
      running = undefined
    }
    return view()
  })()

  return {
    view,
    check,
    async start({ promptEveryMs = 24 * 60 * 60_000 } = {}) {
      const current = await check(false)
      if (!current.supported) return current
      const recent = saved?.promptedAt && now().getTime() - Date.parse(saved.promptedAt) < promptEveryMs
      return current.missing.some((id) => panes[id].prompts) && !recent ? check(true) : current
    },
    async open(id: unknown) {
      const parsed = z.enum(permissionIds).parse(id)
      if (platform !== 'darwin') throw Error('Permissions apply only on macOS.')
      await open(settingsUrl(parsed))
      return { opened: parsed }
    },
  }
}

export type HostPermissionService = ReturnType<typeof hostPermissions>

let active: HostPermissionService | undefined
export const registerHostPermissions = (service: HostPermissionService | undefined) => { active = service }

export async function hostPermissionCommand(action: string, args: Record<string, unknown>) {
  if (action === 'hostPermissions') return active?.view() ?? { supported: false, reason: 'Permissions are reported by wolfpackd on macOS.' }
  if (!active) throw Error('Permissions are managed by wolfpackd on macOS.')
  if (action === 'hostPermissionsCheck') {
    void active.check(true).catch(() => {})
    return active.view()
  }
  if (action === 'hostPermissionsOpen') return active.open(args.id)
  throw Error('Unknown permission command')
}
