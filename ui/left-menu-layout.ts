export const leftMenus = ['packs', 'chat'] as const
export type LeftMenu = (typeof leftMenus)[number]

const minimum = { packs: 96, chat: 132 }
const maximum = { packs: 248, chat: 296 }

export function leftMenuBounds(menu: LeftMenu, viewport: number) {
  // Give each menu a slice of the available space so resizing either one
  // never pushes the other or takes over the conversation.
  const workspace = Math.max(180, Math.ceil(viewport * 0.4))
  const extra = Math.max(0, Math.floor(viewport) - workspace - minimum.packs - minimum.chat)
  const packsExtra = Math.floor(extra * 0.45)
  const share = menu === 'packs' ? packsExtra : extra - packsExtra
  return { min: minimum[menu], max: Math.min(maximum[menu], minimum[menu] + share) }
}

export function leftMenuWidth(menu: LeftMenu, viewport: number, preferred?: number) {
  const { min, max } = leftMenuBounds(menu, viewport)
  const initial = menu === 'packs'
    ? Math.min(152, viewport * 0.14)
    : Math.min(196, Math.max(148, viewport * 0.3))
  return Math.min(max, Math.max(min, Math.round(preferred ?? initial)))
}
