import { useRef, useState } from 'react'
import { type SnapshotTranscript, readSnapshotTranscript, restoreSnapshotTranscript } from '../snapshot-transcript'
import {
  readSnapshotSections,
  restoreSnapshotSections,
  type SectionSnapshotReply,
  type SnapshotSectionBase,
} from '../snapshot-sections'
import type { PackSnapshotView } from '../../runtime/pack-snapshot'
import { type PackHistory, mergeSnapshotHistory, retainSnapshotHistory } from '../snapshot-history'
import { commandCenterPack } from '../../runtime/command-center-id'
import { applySyncDelta, syncedRecently } from '../snapshot-sync'
import { type Row, api } from '../cards'
import { openOwnerInputs } from '../owner-inputs'
import { deploymentDrainMessage } from '../../runtime/deployment-maintenance'
import { serverUnreachableMessage } from '../api'
import { packOpeningFailure } from '../pack-opening'
import type { ShellState } from './useShell'

export function usePackSnapshot({ shell }: { shell: ShellState }) {
  const { active, currentCenterAccess, E, D, T } = shell
  const request = useRef(0)
  const lastRev = useRef<number | undefined>(undefined)
  const transcript = useRef<SnapshotTranscript | undefined>(undefined)
  const sectionBase = useRef<SnapshotSectionBase | undefined>(undefined)
  const rawSnapshot = useRef<PackSnapshotView | undefined>(undefined)
  const windowAt = useRef(0)
  const windowPack = useRef('')
  const syncFollowUp = useRef<number | undefined>(undefined)
  const histories = useRef(new Map<string, PackHistory>())
  const historyLoads = useRef(new Set<string>())
  const [packFailure, setPackFailure] = useState<{ pack: string; message: string }>()
  const [maintenance, setMaintenance] = useState(false)
  const recoveringMaintenance = useRef(false)
  const snapshotError = useRef('')
  function packHistory(id: string) {
    const history = histories.current.get(id) ?? new Map()
    histories.current.set(id, history)
    return history
  }
  async function refresh(conditional = false, navigationRead = false) {
    if (!active.current) return
    if (active.current === commandCenterPack && !currentCenterAccess.current.chief) return
    const id = active.current
    const seq = ++request.current
    const current = () => id === active.current && seq === request.current
    const rev = conditional ? lastRev.current : undefined
    function waitForMaintenance() {
      recoveringMaintenance.current = true
      setMaintenance(true)
      setPackFailure(undefined)
      const previousError = snapshotError.current
      snapshotError.current = ''
      if (previousError) E((previous) => (previous === previousError ? '' : previous))
    }
    let s: PackSnapshotView & { unchanged?: boolean }
    try {
      const base = rawSnapshot.current
      if (
        conditional &&
        base?.syncSeq !== undefined &&
        windowPack.current === id &&
        syncedRecently(windowAt.current, Date.now())
      ) {
        const delta = await api.command('sync', { pack: id, since: base.syncSeq })
        if (!current()) return
        if (!delta.reset && delta.deploymentMaintenance !== true) {
          const next = applySyncDelta(base, delta)
          rawSnapshot.current = next
          D(mergeSnapshotHistory(next, packHistory(id)))
          window.clearTimeout(syncFollowUp.current)
          syncFollowUp.current = window.setTimeout(
            () => {
              void refresh(true, true).catch(() => {})
            },
            Math.max(0, windowAt.current + 10_000 - Date.now()),
          )
          return next
        }
      }
      const before = transcript.current?.pack === id ? transcript.current : undefined
      const sections = before && sectionBase.current?.pack === id ? sectionBase.current : undefined
      const reply: SectionSnapshotReply = await api.command('snapshot', {
        pack: id,
        history: 'window',
        rev: before ? rev : undefined,
        transcriptVersion: before?.version ?? null,
        sectionVersion: sections?.version ?? null,
      })
      if (!current()) return
      const projected = restoreSnapshotSections(reply, id, sections)
      const restored = projected && restoreSnapshotTranscript(projected, before)
      if (restored) s = restored
      else {
        s = await api.command('snapshot', {
          pack: id,
          history: 'window',
          transcriptVersion: null,
          sectionVersion: null,
        })
        if (!current()) return
      }
      if (s.deploymentMaintenance === true) {
        waitForMaintenance()
        return
      }
      if (s.unchanged !== true) {
        await openOwnerInputs(
          id,
          s,
          (message) => {
            if (current()) E(message)
          },
          { readOnly: recoveringMaintenance.current },
        )
      }
    } catch (error) {
      if (!current()) return
      const message = (error as Error).message
      if (message === deploymentDrainMessage) {
        waitForMaintenance()
        return
      }
      // A transport gap can be part of the planned restart. A real failure
      // from the reachable server still gets the normal failed-load treatment.
      if (
        recoveringMaintenance.current &&
        (message === serverUnreachableMessage || /Runtime (?:unavailable|restarted|disconnected)/.test(message))
      )
        return
      recoveringMaintenance.current = false
      setMaintenance(false)
      const failure = packOpeningFailure(message, serverUnreachableMessage)
      setPackFailure({ pack: id, message: failure })
      if (!navigationRead) throw error
      snapshotError.current = failure
      E(failure)
      return
    }
    if (current()) {
      recoveringMaintenance.current = false
      setMaintenance(false)
      setPackFailure(undefined)
      const previousError = snapshotError.current
      snapshotError.current = ''
      E((previous) => (previous === previousError || previous === deploymentDrainMessage ? '' : previous))
      if (s.unchanged === true) return
      lastRev.current = s.rev
      transcript.current = readSnapshotTranscript(s)
      sectionBase.current = readSnapshotSections(s, id)
      const history = packHistory(id)
      retainSnapshotHistory(history, rawSnapshot.current, s)
      rawSnapshot.current = s
      windowAt.current = Date.now()
      windowPack.current = id
      D(mergeSnapshotHistory(s, history))
      T((prev) => (s.threads.some((t: Row) => t.id === prev) ? prev : (s.threads[0]?.id ?? '')))
    }
    if (id === active.current) return s
  }
  return {
    recoveringMaintenance,
    setMaintenance,
    snapshotError,
    setPackFailure,
    lastRev,
    transcript,
    rawSnapshot,
    histories,
    refresh,
    maintenance,
    request,
    packHistory,
    historyLoads,
    packFailure,
  }
}

export type PackSnapshotState = ReturnType<typeof usePackSnapshot>
