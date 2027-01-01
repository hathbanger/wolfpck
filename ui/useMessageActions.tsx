import { api } from './api'
import { ownerInput, setOwnerInput } from './owner-inputs'
import { useEffect, useState, type RefObject, type MouseEvent } from 'react'
import { PackIcon, iconLabel, defaultPackIcon } from './PackIcon'
import { Copy, PanelRight, Reply, Send, Trash2 } from 'lucide-react'
import { ActionMenu, type MenuAnchor } from './ActionMenu'
import type { Row } from './cards'

export function useMessageActions({
  thread,
  pack,
  events,
  composer,
  active,
  act,
  packIcon = defaultPackIcon,
  senderName,
  reply,
  sendToAgent,
  canSendToAgent,
  fail,
  openSide,
  panel = false,
}: {
  thread: string
  pack: string
  events: Row[]
  composer: RefObject<HTMLTextAreaElement | null>
  active: boolean
  act: (action: string, args: Row) => Promise<any>
  packIcon?: string | null
  senderName: (author: string) => string
  reply: (message: Row) => void
  sendToAgent?: (message: Row) => void
  canSendToAgent?: (message: Row) => boolean
  fail: (text: string) => void
  openSide?: (id: string) => void
  /** Beside the chat: only its own messages and composer answer keys, and its messages are not removed. */
  panel?: boolean
}) {
  const [selected, select] = useState('')
  const [menu, open] = useState<(MenuAnchor & { message: Row }) | null>(null)
  const [removed, setRemoved] = useState<{
    id: string
    thread: string
    pack: string
  } | null>(null)
  const messages = events.filter((e) => e.kind === 'text')
  useEffect(() => {
    select('')
    open(null)
    setRemoved(null)
  }, [thread, pack, active])
  function highlight(id: string) {
    select(id)
    if (!id) {
      composer.current?.focus()
      return
    }
    // A reply that finished a task keeps its ID on a marker inside the entry.
    const el = document.getElementById(id)?.closest<HTMLElement>('.entry')
    el?.focus({ preventScroll: true })
    el?.scrollIntoView({ block: 'nearest' })
  }
  async function remove(id: string) {
    open(null)
    const index = messages.findIndex((e) => e.id === id)
    if (index < 0) return
    if (await act('messageVisibility', { thread, id, visible: false })) {
      setRemoved({ id, thread, pack })
      // Focus only while the user is still in the originating conversation.
      if (composer.current?.dataset.thread === thread)
        highlight(messages[index - 1]?.id ?? messages[index + 1]?.id ?? '')
    }
  }
  useEffect(() => {
    if (!active) return
    const keys = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.altKey ||
        e.metaKey ||
        e.ctrlKey ||
        e.shiftKey ||
        menu ||
        document.querySelector('dialog[open],[role="menu"],.popover[open]')
      )
        return
      const target = e.target as HTMLElement
      const field = composer.current
      const onMessage = !!selected && target.dataset.message === selected
      const atComposer = target === field && !field?.value
      if (
        !onMessage &&
        !atComposer &&
        (panel ||
          (target !== document.body && !target.matches('.rail-agent')))
      )
        return
      const index = onMessage
        ? messages.findIndex((m) => m.id === selected)
        : -1
      if (e.key === 'ArrowUp' && messages.length) {
        e.preventDefault()
        highlight(
          messages[index < 0 ? messages.length - 1 : Math.max(0, index - 1)].id,
        )
      } else if (onMessage && e.key === 'ArrowDown') {
        e.preventDefault()
        highlight(messages[index + 1]?.id ?? '')
      } else if (onMessage && e.key === 'Escape') {
        e.preventDefault()
        highlight('')
      } else if (!panel && onMessage && (e.key === 'Delete' || e.key === 'Backspace')) {
        e.preventDefault()
        if (!e.repeat) void remove(selected)
      }
    }
    document.addEventListener('keydown', keys)
    return () => document.removeEventListener('keydown', keys)
  })
  function openMessage(
    message: Row,
    trigger: HTMLElement,
    x: number,
    y: number,
  ) {
    select(message.id)
    open({ message, trigger, x, y })
  }
  const sideRecord = (message: Row) =>
    openSide && message.author === 'system' && message.kind === 'outcome' && typeof message.body.side === 'string'
      ? message.body.side as string
      : undefined
  function props(message: Row) {
    const record = sideRecord(message)
    if (message.kind !== 'text' && !record) return {}
    return {
      tabIndex: record ? 0 : -1,
      'data-message': message.id,
      'data-highlighted': selected === message.id || undefined,
      onContextMenu: (e: MouseEvent<HTMLElement>) => {
        e.preventDefault()
        openMessage(message, e.currentTarget, e.clientX, e.clientY)
      },
      onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
        if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
          e.preventDefault()
          const r = e.currentTarget.getBoundingClientRect()
          openMessage(message, e.currentTarget, r.left + 16, r.top + 12)
        }
      },
    }
  }
  const choices = ['👍', '❤️', '🎉', '👀', packIcon || defaultPackIcon]
  const reactionKey = (id: string) => ['message-reaction', pack, thread, id].join('/')
  function badge(value: string) {
    return value.startsWith('Gi') ? <PackIcon name={value} size={18} /> : value
  }
  function reaction(id: string) {
    const value = ownerInput(pack, reactionKey(id))
    return value && <span role="img" aria-label={'Reaction: ' + (value.startsWith('Gi') ? iconLabel(value) : value)}>{badge(value)}</span>
  }
  const recordId = menu && sideRecord(menu.message)
  const actions = active && menu && recordId && openSide ? (
    <ActionMenu label="Side quest actions" anchor={menu} close={() => open(null)}>
      <button role="menuitem" onClick={() => { open(null); openSide(recordId) }}>
        <PanelRight />Open record
      </button>
    </ActionMenu>
  ) : active &&
    menu &&
    messages.some((m) => m.id === menu.message.id) && (
      <ActionMenu
        label="Message actions"
        anchor={menu}
        close={() => open(null)}
      >
        {!panel && <div className="message-reactions" role="group" aria-label="Reactions">
        {choices.map(value => <button key={value} role="menuitem" aria-label={'React with ' + (value.startsWith('Gi') ? iconLabel(value) : value)} onClick={() => {
          const key = reactionKey(menu.message.id)
          if (ownerInput(pack, key) === value) setOwnerInput(pack, key, null)
          else setOwnerInput(pack, key, value)
          open(null)
        }}>{badge(value)}</button>)}
        </div>}
        <button role="menuitem" onClick={() => { open(null); reply(menu.message); composer.current?.focus() }}><Reply />Reply</button>
        {sendToAgent && (canSendToAgent?.(menu.message) ?? true) && <button role="menuitem" onClick={()=>{open(null);sendToAgent(menu.message)}}>
          <Send />
          Send to agent
        </button>}
        <button
          role="menuitem"
          onClick={async () => {
            open(null)
            try {
              await api.command('copyMessage', {
                pack,
                thread,
                id: menu.message.id,
                sender: senderName(menu.message.author),
              })
            } catch {
              fail('Could not copy this message.')
            }
          }}
        >
          <Copy />
          Copy message
        </button>
        {!panel && <button
          role="menuitem"
          className="danger"
          onClick={() => remove(menu.message.id)}
        >
          <Trash2 />
          Delete from chat
        </button>}
      </ActionMenu>
    )
  const undo = active &&
    removed?.thread === thread &&
    removed.pack === pack && (
      <div className="message-undo" role="status">
        Removed from your chat
        <button
          onClick={async () => {
            if (
              await act('messageVisibility', {
                thread,
                id: removed.id,
                visible: true,
              })
            )
              setRemoved(null)
          }}
        >
          Undo
        </button>
      </div>
    )
  return { props, actions, reaction, undo, clear: () => select('') }
}
