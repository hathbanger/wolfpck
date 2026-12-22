import { join } from 'node:path'
import type { Pack } from '../store.ts'
import { KitError, packTools, type Row } from '../toolkit/contracts.ts'
import { readCatalog } from '../extensions/catalog.ts'
import { listExtensions } from '../extensions/install.ts'

export const pluginReads = ['workshop.plugin_catalog', 'workshop.plugin_inventory'] as const
export type PluginRead = (typeof pluginReads)[number]
export function isPluginRead(resource: string): resource is PluginRead {
  return pluginReads.some((id) => id === resource)
}

export function routeEpoch(p: Pack, member: string, resource: string): number {
  return p.rows('select epoch from kit_epoch where member=? and resource=?', member, resource)[0]?.epoch ?? 0
}

const routeCommand =
  /^(?:Latch[, ]+)?(?:please )?(open|enable|close|disable|revoke) routes? (.+?) for (.+?) in (.+?)[.!]?$/iu
export const requestsRoutes = (text: string) => routeCommand.test(text.trim())

// The exact selection comes only from the owner's authenticated composer text.
// Quotes, uploads, agent-authored instructions and tool arguments never add routes.
export function ownerRoutes(original: string, authenticated: boolean, packs: Pack[], workshop: Pack) {
  const match = routeCommand.exec(original.trim())
  if (!match) return
  const deny = (message: string): never => {
    throw new KitError('denied', message, 'context')
  }
  if (!authenticated) return deny('Send the route selection from your signed-in owner chat with Chief or Latch.')
  const [, verb, list, agent, name] = match
  const matches = packs.filter(
    (p) => p.id === name || p.one('select name from pack').name.toLowerCase() === name.toLowerCase(),
  )
  if (matches.length !== 1) return deny('Choose the exact Pack name or ID for these routes.')
  const target = matches[0]
  const members = target.rows('select id,name from active_agents where id=? or name=? collate nocase', agent, agent)
  if (members.length !== 1) return deny('Choose the exact member name or ID for these routes.')
  const member = members[0]
  const resources = [...new Set(list.split(/\s*,\s*(?:and\s+)?|\s+and\s+/iu).map((s) => s.trim()))]
  const available = new Set<string>(packTools(target).map(([id]) => id))
  const routes = resources.map((resource) => {
    if (isPluginRead(resource) && target !== workshop) return deny('Server plugin reads require a Workshop member.')
    if (
      !available.has(resource) &&
      !target.rows('select 1 from kit_sources where id=? and (owner is null or owner=?)', resource, member.id).length
    )
      return deny(
        'Use exact tool IDs enabled in this Pack or mounted source IDs. Check the permission directory first.',
      )
    return { resource, epoch: routeEpoch(target, member.id, resource) }
  })
  return { target, member, routes, enabled: /^(open|enable)$/i.test(verb) }
}

export function selectedRoutes(row: Row): { resource: string; epoch: number }[] {
  return row.target_routes ? JSON.parse(row.target_routes) : []
}

// No command, URL, path, plugin code or setting is supplied by the caller.
// The same server-owned readers back wolfpackctl ext catalog and ext list.
export async function readPlugins(w: Pack, resource: PluginRead) {
  const root = join(w.dir, '../..')
  if (resource === 'workshop.plugin_catalog') {
    const { plugins, failures } = await readCatalog(root)
    if (failures.length)
      throw new KitError('failed', `Could not read ${failures.length} plugin catalog(s). Keep the last good snapshot.`)
    return {
      plugins: plugins.map(({ id, name, version, sha256, description, permissions, installed, update }) => ({
        id,
        name,
        version,
        sha256,
        description,
        permissions,
        installed,
        update,
      })),
    }
  }
  return {
    plugins: listExtensions(root).map(({ id, name, version, sha256, enabled, allPacks, packs, permissions }) => ({
      id,
      name,
      version,
      sha256,
      enabled,
      allPacks,
      packs,
      permissions,
    })),
  }
}

// An owner can ask any agent to restore its own access. Resolve the name against
// this Pack's catalog and pin the same epoch used for owner-selected routes.
export function selfAccessRequest(p: Pack, member: string, original: string, authenticated: boolean) {
  if (!authenticated) return
  const name =
    /^(?:please\s+)?(?:restore|enable|grant|allow|fix|repair) (?:your )?(?:access to |permission to use )([\w. -]+?)[.!]?$/iu.exec(
      original.trim(),
    )?.[1]
  if (!name) return
  const matches = packTools(p).filter(([id]) => id === name || id.replace(/[._-]/gu, ' ') === name.toLowerCase())
  if (matches.length !== 1) return
  const resource = matches[0][0]
  return {
    target: p,
    member: { id: member },
    routes: [{ resource, epoch: routeEpoch(p, member, resource) }],
    enabled: true,
  }
}
