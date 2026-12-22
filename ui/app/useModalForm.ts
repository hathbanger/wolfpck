import React, { useRef, useState } from 'react'
import { api } from '../cards'
import type { ShellState } from './useShell'
import type { NavigationState } from './useNavigation'
import type { PackDirectoryState } from './usePackDirectory'
import type { PackSnapshotState } from './usePackSnapshot'
import type { ActionsState } from './useActions'
import type { OverlaysState } from './useOverlays'
import type { ComposerDraftState } from './useComposerDraft'

export function useModalForm({
  shell,
  overlays,
  compose,
  feed,
  navigation,
  packList,
  actions,
}: {
  shell: ShellState
  overlays: OverlaysState
  compose: ComposerDraftState
  feed: PackSnapshotState
  navigation: NavigationState
  packList: PackDirectoryState
  actions: ActionsState
}) {
  const { modal, E, active, thread } = shell
  const { consultCommand, consultDraft } = overlays
  const { fresh, F } = compose
  const { refresh } = feed
  const { selectPack, goWorkspace, M } = navigation
  const { directory } = packList
  const { act } = actions
  const creatingPack = useRef(false)
  const [packPending, setPackPending] = useState(false)
  const formValue = (f: FormData, key: string) => String(f.get(key) ?? '')
  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const f = new FormData(e.currentTarget),
      v = (k: string) => formValue(f, k)
    let result
    if (modal === 'New Pack') {
      if (creatingPack.current) return
      creatingPack.current = true
      setPackPending(true)
      const workspace = {
        repositoryUrl: v('repositoryUrl'),
        homebase: v('homebase'),
        instructionMode: v('instructionMode'),
        instructionText: v('instructionText'),
        instructionFile: v('instructionFile'),
      }
      try {
        const savedId = await api.command('createPack', { name: v('name'), workspace })
        selectPack(savedId)
        E('')
        await directory()
        const snapshot = await refresh()
        const currentHomebase = snapshot?.pack.workspace.homebase
        if (active.current === savedId && currentHomebase) goWorkspace('Team')
        result = true
      } catch (e) {
        E((e as Error).message)
      } finally {
        creatingPack.current = false
        setPackPending(false)
      }
    } else if (modal === 'Register executable') result = await act('register', { name: v('name'), path: v('path') })
    else if (modal === 'Request credential') result = await act('form', { thread, kind: 'secret', scope: v('scope') })
    else if (modal === 'Ask a teammate')
      result = await act('message', {
        thread,
        recipient: v('recipient'),
        text: v('question'),
        key: consultCommand.current,
        draft: !!consultDraft,
        fresh: consultDraft ? false : fresh,
      })
    else if (modal === 'Propose note')
      result = await act('form', {
        thread,
        kind: 'note',
        title: v('title'),
        text: v('text'),
      })
    if (result) {
      if (modal === 'Ask a teammate' && !consultDraft) F(false)
      M('')
    }
  }
  return { creatingPack, save, packPending }
}

export type ModalFormState = ReturnType<typeof useModalForm>
