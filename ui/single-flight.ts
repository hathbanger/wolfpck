type Command = (action: string, args?: Record<string, any>) => Promise<any>

export function singleFlight(run: Command, reads: ReadonlySet<string>): Command {
  const pending = new Map<string, Promise<any>>()
  return (action, args) => {
    if (!reads.has(action)) return run(action, args)
    const key = action + '\u0000' + JSON.stringify(args ?? {})
    const shared = pending.get(key)
    if (shared) return shared
    const call = run(action, args).finally(() => pending.delete(key))
    pending.set(key, call)
    return call
  }
}

export const sharedReads: ReadonlySet<string> = new Set(['snapshot', 'sync'])
