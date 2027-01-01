// The desktop's connection to wolfpackd: start it (or use a remote one), call it, and serve its desktop-only requests.
const fs = require('node:fs')
const path = require('node:path')
const { serverEvents } = require('./server-events.cjs')
const { fork } = require('node:child_process')
const http = require('node:http')
const net = require('node:net')

const restartedError = 'Runtime restarted. Refresh the conversation.'

function retryDelay(attempt, random = Math.random) {
  if (attempt <= 1) return 0
  const ceiling = Math.min(5000, 250 * 2 ** (attempt - 2))
  return Math.round(ceiling / 2 + random() * ceiling / 2)
}

// Paired clients such as the Chrome extension keep the address they were given, so reuse it while it is free.
async function lastPort(file) {
  let port = 0
  try { port = Number(fs.readFileSync(file, 'utf8')) } catch {}
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return 0
  return new Promise((resolve) => {
    const probe = net.createServer()
    probe.once('error', () => resolve(0))
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(port)))
  })
}

function wolfpackd(o) {
  let worker = null,
    endpoint = null,
    stopping = false,
    restarts = 0,
    restartTimer,
    managed = !!o.localManaged,
    events = null,
    openedEvents = false,
    lastEventId = o.noticeCursor?.read()
  const commandSurface = import('../runtime/command-surface.ts')
  const waiting = new Set()
  const controllers = new Map()

  function ready() {
    if (endpoint) return Promise.resolve(endpoint)
    return new Promise((resolve, reject) => {
      const notify = (value) => {
        clearTimeout(timer)
        waiting.delete(notify)
        resolve(value)
      }
      const timer = setTimeout(() => {
        waiting.delete(notify)
        reject(Error('Runtime unavailable. Try again in a moment.'))
      }, 15000)
      waiting.add(notify)
    })
  }

  class NotSent extends Error {}

  async function send(at, route, method, headers, payload) {
    if (o.remote) {
      try {
        const response = await fetch(at.url + route, { method, headers, body: payload })
        return { status: response.status, restarting: response.headers.has('x-wolfpack-restarting'), text: await response.text() }
      } catch {
        throw Error('The server did not respond. Check the connection before retrying the action.')
      }
    }
    return new Promise((resolve, reject) => {
      let sent = false
      const req = http.request(at.url + route, { method, headers: payload === undefined ? headers : { ...headers, 'content-length': Buffer.byteLength(payload) }, agent: false }, (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('aborted', () => reject(Error(restartedError)))
        res.on('error', () => reject(Error(restartedError)))
        res.on('end', () => resolve({ status: res.statusCode, restarting: !!res.headers['x-wolfpack-restarting'], text: Buffer.concat(chunks).toString('utf8') }))
      })
      req.on('socket', (socket) => socket.once('connect', () => (sent = true)))
      req.on('error', (e) => reject(!sent && (e.code === 'ECONNREFUSED' || e.syscall === 'connect' || e.code === 'ECONNRESET') ? new NotSent() : Error(restartedError)))
      req.end(payload)
    })
  }

  const request = async (...args) => (await exchange(...args)).result

  async function exchange(route, body, method = 'POST', retried = false) {
    const at = await ready()
    const headers = { authorization: 'Bearer ' + at.token, 'x-wolfpack-client': 'desktop', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }
    let response
    try {
      response = await send(at, route, method, headers, body === undefined ? undefined : JSON.stringify(body))
    } catch (e) {
      if (!(e instanceof NotSent)) throw e
      if (retried || stopping) throw Error(restartedError)
      if (endpoint === at) disconnect(at)
      return exchange(route, body, method, true)
    }
    if (response.status === 503 && response.restarting) {
      if (retried || stopping || o.remote) throw Error(restartedError)
      if (endpoint === at) disconnect(at)
      return exchange(route, body, method, true)
    }
    let data = {}
    try {
      data = JSON.parse(response.text)
    } catch {
      if (response.status >= 200 && response.status < 300) throw Error(restartedError)
    }
    if (response.status < 200 || response.status >= 300) throw Error(data.error || 'Runtime error')
    return data
  }

  async function listen(at) {
    if (stopping) return
    const controller = new AbortController()
    events = controller
    try {
      const response = await fetch(at.url + '/v1/events?desktop=1', {
        headers: { authorization: 'Bearer ' + at.token, ...(lastEventId && { 'last-event-id': lastEventId }) },
        signal: controller.signal,
      })
      for await (const { event, id } of serverEvents(response.body)) {
        if (event.type === 'chiefNotice' || event.type === 'notice' && o.noticeCursor) {
          if (!id || id !== lastEventId) await handle(at, event)
        } else void handle(at, event)
        if (controller.signal.aborted) break
        if (id !== undefined && id !== lastEventId) {
          lastEventId = id
          try { o.noticeCursor?.write(id) }
          catch { console.warn('Could not save the managed notification replay position.') }
        }
      }
    } catch {}
    if (events !== controller || stopping || controller.signal.aborted) return
    if (managed) {
      disconnect(at)
    } else if (o.remote || worker?.connected) {
      o.onDisconnect?.()
      setTimeout(() => {
        if (events === controller && !controller.signal.aborted && !stopping) void listen(at)
      }, Math.max(1000, retryDelay(++restarts)))
    }
  }

  function disconnect(at) {
    if (endpoint === at) endpoint = null
    if (!managed || stopping) return
    o.onDisconnect?.()
    events?.abort()
    for (const controller of controllers.values()) controller.abort()
    controllers.clear()
    schedule(connectManaged)
  }

  function schedule(next) {
    clearTimeout(restartTimer)
    if (!stopping) restartTimer = setTimeout(next, retryDelay(++restarts))
  }

  function connectManaged() {
    if (stopping) return
    try {
      const dir = path.join(o.root, 'server')
      const record = JSON.parse(fs.readFileSync(path.join(dir, 'server.json'), 'utf8'))
      if (record.root === path.resolve(o.root) && Number.isSafeInteger(record.pid) && record.pid > 0 &&
          Number.isInteger(record.port) && record.port > 0 && record.port <= 65535) {
        process.kill(record.pid, 0)
        const token = fs.readFileSync(path.join(dir, 'control.token'), 'utf8').trim()
        if (token) {
          void listen({ url: 'http://127.0.0.1:' + record.port, token })
          return
        }
      }
    } catch { /* The supervisor may be replacing the process or its endpoint file. */ }
    schedule(connectManaged)
  }

  async function handle(at, event) {
    if (event.type === 'hello') {
      opened(at)
      if (openedEvents) o.onChanged?.({ resync: true })
      openedEvents = true
      return
    }
    if (event.type === 'changed') return o.onChanged?.({ pack: event.pack, rev: event.rev })
    if (event.type === 'data' && typeof event.pack === 'string') return o.onChanged?.({ data: event.pack })
    if (event.type === 'chiefNotice' && /^http:\/\/127\.0\.0\.1:\d+$/.test(at.url)) return o.onChiefNotice?.(event.target)
    if (event.type === 'notice') return o.onNotice(event.notice)
    if (event.type === 'brokerCancel') return controllers.get(event.id)?.abort()
    if (event.type !== 'broker') return
    const controller = new AbortController()
    controllers.set(event.id, controller)
    let reply
    try {
      const takeCredential = async () => {
        if (!/^[a-f0-9-]{36}$/.test(event.id) || !/^http:\/\/127\.0\.0\.1:\d+$/.test(at.url))
          throw Error('Credential use is available on the local Mac.')
        const response = await fetch(at.url + '/v1/broker/' + event.id + '/credential', {
          method:'POST',headers:{authorization:'Bearer '+at.token},redirect:'error',signal:controller.signal,
        })
        if (!response.ok) throw Error('Credential use unavailable')
        const {value} = await response.json()
        if (typeof value !== 'string' || !value) throw Error('Credential use unavailable')
        return value
      }
      reply = { result: await o.desktopOp(event.op, event.args, controller.signal, takeCredential) }
    } catch (e) {
      reply = { error: e instanceof Error ? e.message : 'Desktop request failed' }
    } finally {
      controllers.delete(event.id)
    }
    try {
      const acknowledgement=await fetch(at.url + '/v1/broker/' + event.id, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + at.token, 'content-type': 'application/json' },
        body: JSON.stringify(reply),
        ...(['desktopPreviewShow','desktopPreviewConfirm'].includes(event.op) && {signal:AbortSignal.timeout(10000)}),
      })
      if (!acknowledgement.ok) o.onBrokerDeliveryFailure?.(event.op,event.args,reply)
    } catch { o.onBrokerDeliveryFailure?.(event.op,event.args,reply) }
  }

  function opened(at) {
    if (endpoint === at) return
    endpoint = at
    restarts = 0
    for (const notify of waiting) notify(at)
  }

  async function start() {
    try {
      if (!managed) {
        const probe = o.isManagedRoot ?? (await import('../profile-fence/supervisor.mts')).isLaunchAgentRoot
        managed = probe(path.resolve(o.root))
      }
    } catch {
      schedule(start)
      return
    }
    if (stopping) return
    if (managed) {
      connectManaged()
      return
    }
    const portFile = path.join(o.root, 'server', 'desktop-port')
    const port = await lastPort(portFile)
    if (stopping) return
    const child = fork(path.join(__dirname, '../server/main.ts'), ['--root', o.root, '--port', String(port), '--public-port', '0'], {
      execPath: o.execPath,
      execArgv: [],
      env: { NODE_COMPILE_CACHE: path.join(o.root, 'server', 'compile-cache'), ...o.env() },
      stdio: ['ignore', 'pipe', o.stderr ? 'inherit' : 'ignore', 'ipc'],
    })
    worker = child
    const logFile = path.join(o.root, 'server', 'wolfpackd.log')
    try {
      if (fs.statSync(logFile).size > 5_000_000) fs.renameSync(logFile, logFile + '.1')
    } catch {}
    let buffer = ''
    child.stdout.on('data', (chunk) => {
      buffer += chunk.toString()
      let end
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end)
        buffer = buffer.slice(end + 1)
        if (o.stderr) process.stdout.write(line + '\n')
        fs.appendFile(logFile, line + '\n', { mode: 0o600 }, () => {})
        let entry
        try {
          entry = JSON.parse(line)
        } catch {
          continue
        }
        if (entry.event === 'listening' && worker === child) {
          const token = fs.readFileSync(path.join(o.root, 'server', 'control.token'), 'utf8').trim()
          fs.writeFile(portFile, String(entry.port), () => {})
          void listen({ url: 'http://127.0.0.1:' + entry.port, token })
        }
      }
    })
    child.on('exit', () => {
      if (worker !== child) return
      worker = null
      endpoint = null
      events?.abort()
      for (const c of controllers.values()) c.abort()
      controllers.clear()
      o.onExit?.()
      if (!stopping) restartTimer = setTimeout(start, Math.max(500, retryDelay(++restarts)))
    })
  }

  if (o.remote) void listen(o.remote)
  else void start()

  return {
    command: async (action, args) => {
      const { shellCommands } = await commandSurface
      const route = shellCommands.has(action) ? '/v1/desktop/command' : '/v1/command'
      return request(route, { action, args })
    },
    request,
    /** A one-time link that connects another client: the server's address, then its pairing code. */
    async pairingLink(role) {
      const { url } = await ready()
      const { code, expires, address } = await exchange('/v1/pairing-codes', { role })
      return { link: (address ?? url) + '/#' + code, expires }
    },
    envKeys: body => request('/v1/secrets/env', body),
    get connected() {
      return !!endpoint
    },
    get managed() {
      return managed
    },
    stop(grace = 5000) {
      stopping = true
      clearTimeout(restartTimer)
      events?.abort()
      const child = worker
      if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
      return new Promise((resolve) => {
        const force = setTimeout(() => child.kill('SIGKILL'), grace)
        child.once('exit', () => {
          clearTimeout(force)
          resolve()
        })
        if (child.connected) child.disconnect()
        else child.kill('SIGTERM')
      })
    },
  }
}

module.exports = { wolfpackd, retryDelay }
