import { useEffect, useRef, useState } from 'react'

// Supply the rail destination to the existing window-level file validation and drop handler.
export function useWolfFileTarget() {
  const [fileTarget, setFileTarget] = useState<string>()
  const droppedThread = useRef<string | undefined>(undefined)
  useEffect(() => {
    function recipient(e: DragEvent) {
      if (e.dataTransfer?.types.includes('Files') && e.target instanceof Element)
        return e.target.closest<HTMLElement>('.rail-agent[data-file-thread]')?.dataset.fileThread
    }
    const hover = (e: DragEvent) => setFileTarget(recipient(e))
    const clear = () => setFileTarget(undefined)
    function drop(e: DragEvent) {
      // Register before useFileDrop so its synchronous callback sees this drop's target,
      // not the last wolf hovered. Picker and later drops must not inherit it.
      droppedThread.current = recipient(e)
      clear()
    }
    window.addEventListener('dragenter', hover, true)
    window.addEventListener('dragover', hover, true)
    window.addEventListener('dragleave', clear, true)
    window.addEventListener('dragend', clear, true)
    window.addEventListener('blur', clear)
    window.addEventListener('drop', drop, true)
    return () => {
      window.removeEventListener('dragenter', hover, true)
      window.removeEventListener('dragover', hover, true)
      window.removeEventListener('dragleave', clear, true)
      window.removeEventListener('dragend', clear, true)
      window.removeEventListener('blur', clear)
      window.removeEventListener('drop', drop, true)
    }
  }, [])
  return {fileTarget, droppedThread}
}
