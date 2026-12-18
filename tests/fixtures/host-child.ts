import { z } from 'zod'
import { forkHost } from '../../runtime/host.ts'

const host = forkHost(Number(process.argv[2] ?? 110000))
let resumed = 0
host.onResume(() => resumed++)
host.onShutdown(() => {
  process.stderr.write('shutdown')
})
host.onCommand(async (action, args) => {
  if (action === 'echo') return args
  if (action === 'resumed') return resumed
  if (action === 'invalid') return z.object({ n: z.number() }).parse(args)
  if (action === 'fail') throw Error('Nope')
  if (action === 'weird') throw 'text'
  if (action === 'notice') return host.notice({ title: args.title })
  if (action === 'ask') return host.broker('provider', { q: args.q })
  if (action === 'askAbort') {
    const c = new AbortController()
    setTimeout(() => c.abort(Error('Stopped')), 20)
    return host.broker('provider', {}, c.signal)
  }
  throw Error('Unknown action')
})
host.ready()
