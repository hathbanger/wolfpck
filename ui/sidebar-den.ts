export type SidebarDen = { id: string; name: string; collapsed: boolean }
export type SidebarDenLayout = {
  version: 2
  dens: SidebarDen[]
  placements: Record<string, string | null>
}

type DenStorage = Pick<Storage, 'getItem' | 'setItem'>
const denKey = (pack: string) => 'sidebar-den:' + pack
const defaultDen = (collapsed = false): SidebarDen => ({ id: 'den', name: 'Den', collapsed })

export function readSidebarDen(pack: string, storage?: DenStorage): SidebarDenLayout {
  try {
    const value = JSON.parse((storage ?? localStorage).getItem(denKey(pack)) ?? 'null')
    if (value?.version === 2 && Array.isArray(value.dens)) {
      const groups = new Map<string, SidebarDen>([['den', defaultDen()]])
      for (const den of value.dens) {
        if (typeof den?.id !== 'string' || !den.id || typeof den.name !== 'string' || !den.name.trim()) continue
        groups.set(den.id, { id: den.id, name: den.name, collapsed: den.collapsed === true })
      }
      const placements = Object.fromEntries(
        Object.entries(value.placements ?? {}).filter(([, id]) => id === null || (typeof id === 'string' && groups.has(id))),
      ) as SidebarDenLayout['placements']
      return { version: 2, dens: [...groups.values()], placements }
    }
    if (Array.isArray(value?.outside)) {
      return {
        version: 2,
        dens: [defaultDen(value.collapsed === true)],
        placements: Object.fromEntries(value.outside.filter((id: unknown) => typeof id === 'string').map((id: string) => [id, null])),
      }
    }
  } catch {
    // An unavailable or invalid preference must not hide the roster.
  }
  return { version: 2, dens: [defaultDen()], placements: {} }
}

export function saveSidebarDen(pack: string, den: SidebarDenLayout, storage?: DenStorage) {
  try {
    const target = storage ?? localStorage
    target.setItem(denKey(pack), JSON.stringify(den))
  } catch {
    // The preference still works for the current window if storage is blocked.
  }
}

// Shared placement is the default. Keep local moves and fold state personal.
export function withPackDens(layout: SidebarDenLayout, wolves: {id:string;denId?:string;denName?:string}[]): SidebarDenLayout {
  const dens = new Map(layout.dens.map(d=>[d.id,d]))
  const placements = {...layout.placements}
  for (const {id,denId,denName} of wolves) {
    if (!denId || !denName) continue
    const key = 'pack-'+denId
    dens.set(key,{id:key,name:denName,collapsed:dens.get(key)?.collapsed ?? false})
    if (!Object.hasOwn(placements,id)) placements[id] = key
  }
  return {...layout,dens:[...dens.values()],placements}
}

export function addSidebarDen(layout: SidebarDenLayout, name: string): SidebarDenLayout {
  const trimmed = name.trim()
  if (!trimmed) return layout
  let index = layout.dens.length
  while (layout.dens.some((den) => den.id === `den-${index}`)) index++
  return { ...layout, dens: [...layout.dens, { id: `den-${index}`, name: trimmed, collapsed: false }] }
}

export function toggleSidebarDen(layout: SidebarDenLayout, id: string): SidebarDenLayout {
  return { ...layout, dens: layout.dens.map((den) => den.id === id ? { ...den, collapsed: !den.collapsed } : den) }
}

export function wolfDen(layout: SidebarDenLayout, id: string): string | null {
  return Object.hasOwn(layout.placements, id) ? layout.placements[id] : 'den'
}

export function moveWolfToDen(layout: SidebarDenLayout, wolf: string, id: string | null): SidebarDenLayout {
  if (id !== null && !layout.dens.some((den) => den.id === id)) return layout
  return { ...layout, placements: { ...layout.placements, [wolf]: id } }
}

export function sidebarWolfGroups<T>(ordered: T[], layout: SidebarDenLayout, idOf: (wolf: T) => string) {
  const groups = new Map<string | null, T[]>([[null, []]])
  for (const den of layout.dens) groups.set(den.id, [])
  for (const wolf of ordered) {
    const group = groups.get(wolfDen(layout, idOf(wolf))) ?? groups.get('den')
    group?.push(wolf)
  }
  return groups
}
