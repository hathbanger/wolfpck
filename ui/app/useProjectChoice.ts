import { useRef, useState } from 'react'
import type { ProjectShelf } from '../ChiefProjectPicker'

export function useProjectChoice() {
  const [projectChoice, setProjectChoice] = useState<{
    page: ProjectShelf
    section: string
    thread: string
    from: string
  }>()
  const activeProjectChoice = useRef(projectChoice)
  const [chiefReturn, setChiefReturn] = useState<{ pack: string; thread: string }>()
  function closeProjectChoice() {
    activeProjectChoice.current = undefined
    setProjectChoice(undefined)
  }
  return { activeProjectChoice, setProjectChoice, closeProjectChoice, setChiefReturn, chiefReturn, projectChoice }
}

export type ProjectChoiceState = ReturnType<typeof useProjectChoice>
