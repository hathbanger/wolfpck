import { z } from 'zod'
import { publicBase } from '../pages.ts'
import type { Pack } from '../store.ts'
import {
  inspectExtension, installExtension, listExtensions, removeExtension, saveSettings, setServerEnabled, updateExtension,
} from './install.ts'
import { extensionId, readManifest, resolveSettings } from './manifest.ts'
import { readInstalled, versionDir } from './installed.ts'
import { extensionCommand, extensionEnabledFor, extensionLinkAllowed, loadExtensions, loadedExtensions, setPackExtension } from './registry.ts'

export const extensionActions = [
  'extensionList', 'extensionInspect', 'extensionInstall', 'extensionUpdate', 'extensionRemove',
  'extensionEnable', 'extensionPackEnable', 'extensionSettings', 'extensionLinkAllowed', 'extensionCall',
] as const

const source = z.string().trim().min(1).max(2000)
const sha = z.string().regex(/^[a-f0-9]{64}$/)

type Context = { root: string; packs: () => ReadonlySet<Pack>; findPack: (id: string) => Pack }

function describe(root: string, packs: ReadonlySet<Pack>) {
  const loaded = new Map(loadedExtensions().map(e => [e.manifest.id, e]))
  return listExtensions(root).map(r => {
    let settings: { key: string; type: string; label: string; description?: string; secret?: boolean; value: unknown }[] = []
    let tools: string[] = []
    let description = ''
    try {
      const manifest = readManifest(versionDir(root, r.id, r.version))
      const values = resolveSettings(manifest, r.settings)
      description = manifest.description
      settings = Object.entries(manifest.settings).map(([key, s]) => ({ key, ...s, value: s.secret ? undefined : values[key] }))
    } catch { description = '' }
    const e = loaded.get(r.id)
    if (e) tools = Object.keys(e.definition.tools ?? {})
    return {
      id: r.id, name: r.name, version: r.version, source: r.source, sha256: r.sha256, description,
      permissions: r.permissions, enabled: r.enabled, allPacks: r.allPacks, loaded: !!e, tools, settings,
      packs: [...packs].map(p => ({ id: p.id, name: String(p.one('select name from pack').name), enabled: !!e && extensionEnabledFor(p, r.id) })),
    }
  })
}

export async function extensionServiceCommand(action: string, a: Record<string, any>, ctx: Context) {
  const reload = () => loadExtensions(ctx.root, true)
  switch (action) {
    case 'extensionList': return describe(ctx.root, ctx.packs())
    case 'extensionLinkAllowed': {
      const base = publicBase()
      if (base.startsWith('https://') && typeof a.url==='string' && a.url.startsWith(base+'/p/') &&
          /^\/p\/[a-f0-9]{48}(?:\.md|\.json)?$/.test(a.url.slice(base.length))) return true
      return extensionLinkAllowed(a.url)
    }
    case 'extensionInspect': return inspectExtension(ctx.root, source.parse(a.source))
    case 'extensionInstall': {
      const expected = sha.parse(a.sha256)
      const result = await installExtension(ctx.root, source.parse(a.source), { sha256: expected, force: a.force === true, confirm: () => true })
      await reload()
      return { id: result.record.id, version: result.record.version, changed: result.changed }
    }
    case 'extensionUpdate': {
      const id = extensionId.parse(a.id)
      const expected = a.sha256 === undefined ? undefined : sha.parse(a.sha256)
      const result = await updateExtension(ctx.root, id, { confirm: i => expected === i.sha256 })
      await reload()
      return { id, version: result.record.version, changed: result.changed, inspection: result.inspection }
    }
    case 'extensionRemove': {
      const id = extensionId.parse(a.id)
      await removeExtension(ctx.root, id, { purge: a.purge === true })
      await reload()
      return true
    }
    case 'extensionEnable': {
      const id = extensionId.parse(a.id)
      setServerEnabled(ctx.root, id, z.boolean().parse(a.enabled), z.boolean().optional().parse(a.allPacks))
      await reload()
      return true
    }
    case 'extensionPackEnable': {
      const id = extensionId.parse(a.id)
      if (!readInstalled(ctx.root)[id]) throw Error(`Extension ${id} is not installed.`)
      setPackExtension(ctx.findPack(z.uuid().parse(a.pack)), id, z.boolean().nullable().parse(a.enabled))
      return true
    }
    case 'extensionSettings': {
      const id = extensionId.parse(a.id)
      const values = z.record(z.string(), z.union([z.string().max(2000), z.number(), z.boolean()])).parse(a.values)
      saveSettings(ctx.root, id, values)
      await reload()
      return true
    }
    case 'extensionCall': {
      const name = z.string().max(80).parse(a.command)
      const found = extensionCommand(name)
      if (!found) throw Error(`No extension command ${name}.`)
      return found.run(z.record(z.string(), z.unknown()).parse(a.args ?? {}), { ...found.extension.base, packs: ctx.packs })
    }
  }
  throw Error('Unknown action')
}
