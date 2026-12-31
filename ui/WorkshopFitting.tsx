import { useRef, useState } from 'react'
import { api } from './api'
import { lastNewModel } from './app/useAgentBuilders'
import { NewAgent } from './NewAgent'
import { WolfFittingRoom, type Selection } from './WolfFittingRoom'
import type { BlueprintWolf } from '../runtime/workshop/blueprint'

export function WorkshopFitting({
  workshop,
  initial,
  back,
  added,
}: {
  workshop: string
  initial: string
  back: () => void
  added: (wolf: BlueprintWolf) => void
}) {
  const [fit, review] = useState<Selection>()
  const [created, setCreated] = useState<{ name: string; pack: string }>()
  const [error, setError] = useState('')
  const attempt = useRef<{ args: string; id: string }>(undefined)
  async function confirm(pack: string, name: string) {
    setError('')
    try {
      const roster: BlueprintWolf[] = await api.command('workshopBlueprint', { pack: workshop })
      const wolf = roster.find((w) => w.source === pack && w.name === name)
      if (wolf) {
        added(wolf)
        return
      }
      setError('The Pack saved the wolf. The roster has not refreshed yet.')
    } catch {
      setError('Saved. Waiting to reconnect to the roster.')
    }
  }
  if (created)
    return (
      <section className="shop">
        <p role="status">
          {created.name} was added. {error}
        </p>
        {error && (
          <>
            <button className="shop-go" onClick={() => confirm(created.pack, created.name)}>
              Check roster
            </button>
            <button className="shop-plain" onClick={back}>
              Back to blueprints
            </button>
          </>
        )}
      </section>
    )
  return (
    <>
      <div className="fit-stage" hidden={!!fit}>
        <WolfFittingRoom initial={initial} choose={review} back={back} />
      </div>
      {fit && (
        <NewAgent
          seed={fit}
          pack={fit.pack}
          initial={fit.initial ?? lastNewModel()}
          portraitIndex={fit.portraitIndex}
          homebase={fit.homebase}
          visible
          cancel={() => review(undefined)}
          background={() => {}}
          onProgress={() => {}}
          create={async (op, args) => {
            const payload = { ...args, pack: fit.pack }
            const key = JSON.stringify(payload)
            if (attempt.current?.args !== key) attempt.current = { args: key, id: crypto.randomUUID() }
            const name = String(args.name ?? args.overrides?.name).trim()
            await api.command(op, { ...payload, ...(op === 'agent' ? { request: attempt.current.id } : {}) })
            setCreated({ name, pack: fit.pack })
            await confirm(fit.pack, name)
          }}
        />
      )}
    </>
  )
}
