import { useEffect, useRef, useState } from 'react'
import type { FirstRunState } from '../../runtime/first-run'
import { api } from '../cards'
import type { ShellState } from './useShell'

export function useFirstRun({ shell }: { shell: ShellState }) {
  const { localSetup } = shell
  const [firstRunHomebase, setFirstRunHomebase] = useState('')
  const [onboard, setOnboard] = useState<FirstRunState>()
  const [onboardCheck, setOnboardCheck] = useState(0)
  const [onboardTarget, setOnboardTarget] = useState<{ pack: string; thread?: string }>()
  const onboarding = useRef(false)
  useEffect(() => {
    if (!localSetup) return
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let waits = 0
    const check = async () => {
      try {
        const next = (await api.command('firstRun')) as FirstRunState
        if (!live) return
        if (next.stage === 'alpha' && !onboarding.current) {
          const alpha = (await api.command('workshopAlpha')) as { pack: string; thread: string }
          if (!live) return
          onboarding.current = true
          setOnboardTarget({ pack: alpha.pack, thread: alpha.thread })
        }
        if (next.stage === 'done' && onboarding.current && !next.thread && waits++ < 10) {
          timer = setTimeout(check, 3000)
          return
        }
        if (next.stage === 'done' && onboarding.current) {
          onboarding.current = false
          if (next.pack) setOnboardTarget({ pack: next.pack, thread: next.thread })
        }
        setOnboard(next)
        if (next.stage !== 'done') timer = setTimeout(check, 3000)
      } catch {
        if (!live) return
        setOnboard((current) => current ?? { stage: 'done' })
        if (onboarding.current) timer = setTimeout(check, 5000)
      }
    }
    void check()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [localSetup, onboardCheck])
  return { setOnboardTarget, onboardTarget, onboard, firstRunHomebase, setFirstRunHomebase, setOnboardCheck }
}

export type SetupState = ReturnType<typeof useFirstRun>
