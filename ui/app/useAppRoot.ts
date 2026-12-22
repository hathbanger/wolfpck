import { useEffect, useRef } from 'react'
import { startWolfMotion } from '../wolf-motion'
import { restoreAppearance } from '../Settings'

export function useAppRoot() {
  const appRoot = useRef<HTMLDivElement>(null)
  useEffect(() => startWolfMotion(appRoot.current!), [])
  useEffect(restoreAppearance, [])
  return { appRoot }
}

export type AppRootState = ReturnType<typeof useAppRoot>
