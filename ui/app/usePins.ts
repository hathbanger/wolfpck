import React, { useState } from 'react'
import { browser } from '../api'
import { pinnedWolfChats, readWolfPins, saveWolfPins, toggleWolfPin } from '../pinned-wolves'
import { commandCenterPack } from '../../runtime/command-center-id'
import type { Row } from '../cards'
import type { ShellState } from './useShell'

export function usePins({ shell }: { shell: ShellState }) {
  const { pack, data } = shell
  const [pinsByPack, setPinsByPack] = useState(() => new Map<string, string[]>())
  const savedPins = React.useMemo(() => (pack && !browser ? readWolfPins(pack) : []), [pack, browser])
  const canPinWolves = !browser && !!pack && pack !== commandCenterPack && data?.pack.id === pack
  const wolfPins = pinsByPack.get(pack) ?? savedPins
  const pinnedWolves = canPinWolves ? pinnedWolfChats(data, pack, wolfPins) : []
  function togglePin(id: string) {
    if (!canPinWolves || !data?.agents.some((agent: Row) => agent.id === id)) return
    const next = toggleWolfPin(wolfPins, id)
    saveWolfPins(pack, next)
    setPinsByPack((current) => new Map(current).set(pack, next))
  }
  return { wolfPins, canPinWolves, togglePin, pinnedWolves }
}

export type PinsState = ReturnType<typeof usePins>
