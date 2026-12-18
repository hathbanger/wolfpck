import { MessageCircle } from 'lucide-react'
import { PackIcon } from './PackIcon'
import type { GroupAppearance } from './sidebar-group-chats'

export function GroupChatIcon({ appearance, size = 17 }: { appearance?: GroupAppearance; size?: number }) {
  const color = appearance?.color ?? undefined
  return appearance?.icon
    ? <PackIcon name={appearance.icon} size={size} color={color} />
    : <MessageCircle size={size} aria-hidden="true" style={{ color, width: size, height: size }} />
}
