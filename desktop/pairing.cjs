const fs = require('node:fs')
const { join } = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { serverEvents } = require('./server-events.cjs')
const roles = ['viewer', 'member', 'operator', 'admin']

function origin(value) {
  const message = 'Enter an HTTPS server URL (HTTP is allowed only on loopback), without a path or credentials.'
  if (typeof value !== 'string' || value.length > 2048 || !/^https?:\/\/[^/?#\\\s]+\/?$/i.test(value.trim())) throw Error(message)
  let url
  try { url = new URL(value.trim()) } catch { throw Error(message) }
  if (url.username || url.password || (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) throw Error(message)
  return url.origin
}
const validToken = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)
const validCursor = value => typeof value === 'string' && /^[a-f0-9]{12}\.[0-9]{1,16}$/.test(value)
const validDevice = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)
const validSession = value => validToken(value?.access) && validToken(value?.refresh)
const pairingRequired = 'Pair this device again.'

// Ordinary device credentials belong to the Electron main process, not the renderer.
function pairedProfile(profile, storage) {
  const file = join(profile, 'desktop-server.json')
  const noticeFile = join(profile, 'desktop-notice-cursor.json')
  const secure = () => storage.isEncryptionAvailable() && (process.platform !== 'linux' || storage.getSelectedStorageBackend?.() !== 'basic_text')
  function write(file, record) {
    const temp = file + '.' + randomUUID()
    try {
      fs.writeFileSync(temp, JSON.stringify(record), { mode: 0o600, flag: 'wx' })
      fs.renameSync(temp, file)
    } finally { fs.rmSync(temp, { force: true }) }
  }
  function saveSession({ url, id, refresh }) {
    if (!secure() || !validDevice(id) || !validToken(refresh)) throw Error('Could not store the paired session securely.')
    const sealed = storage.encryptString(JSON.stringify({ id, refresh })).toString('base64')
    write(file, { url, id, sealed })
  }
  return {
    load() {
      let saved
      try { saved = fs.readFileSync(file, 'utf8') } catch (e) { return e.code === 'ENOENT' ? null : { url: '' } }
      let url = ''
      try {
        const data = JSON.parse(saved)
        url = origin(data.url)
        if (data.refreshPending) return { url }
        if (data.sealed && secure()) {
          const token = storage.decryptString(Buffer.from(data.sealed, 'base64'))
          if (validDevice(data.id)) {
            const session = JSON.parse(token)
            if (session.id === data.id && validToken(session.refresh)) return { url, id: data.id, refresh: session.refresh }
          }
          if (validToken(token)) return { url, token }
        }
      } catch {}
      // A broken selection still means remote mode. Never start embedded implicitly.
      return { url }
    },
    async pair(value, input, signal) {
      const url = origin(value)
      if (typeof input !== 'string' || !/^[A-Z0-9]{4}-?[A-Z0-9]{4}$/i.test(input.trim())) throw Error('Enter the pairing code from wolfpackctl pair.')
      if (!secure()) throw Error('Secure credential storage is unavailable. Unlock your system keychain and try again.')
      let response, data
      try {
        response = await fetch(url + '/v1/pair', {
          method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
          headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: input.trim(), name: 'Wolfpack Desktop' }),
        })
        if (response.ok) data = await response.json()
        else await response.body?.cancel()
      } catch { throw Error('Could not reach the server. Check the URL and try again.') }
      if (response.status === 403) throw Error('That pairing code is wrong or expired. Generate a new code and try again.')
      const session = validDevice(data?.id) && validSession(data)
        ? { url, id: data.id, token: data.access, refresh: data.refresh }
        : null
      if (!response.ok || (!session && !validToken(data?.token))) throw Error('The server did not return a device credential.')
      signal.throwIfAborted()
      try {
        if (session) saveSession(session)
        else write(file, { url, sealed: storage.encryptString(data.token).toString('base64') })
      }
      catch { throw Error('Could not save the device credential securely. Generate a new pairing code and try again.') }
      return session ?? { url, token: data.token }
    },
    refreshPending({ url, id }) {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (!secure() || saved.url !== url || saved.id !== id || !saved.sealed || saved.refreshPending)
        throw Error('The paired session is unavailable.')
      write(file, { ...saved, refreshPending: true })
    },
    finishRefresh(session) {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (saved.url !== session.url || saved.id !== session.id || !saved.refreshPending)
        throw Error('The paired session changed.')
      saveSession(session)
    },
    noticeCursor({ url, token, id }, managed = false) {
      if (!id && !token) return
      const cursorFile = managed ? join(profile, 'managed-notice-cursor.json') : noticeFile
      const key = createHash('sha256').update(url).update('\0').update(id ? 'device:' + id : token).digest('hex')
      return {
        read() {
          try {
            const saved = JSON.parse(fs.readFileSync(cursorFile, 'utf8'))
            if (saved.key === key && validCursor(saved.id)) return saved.id
          } catch {}
        },
        write(id) { if (validCursor(id)) write(cursorFile, { key, id }) },
      }
    },
    invalidated(url) {
      write(file, { url })
      fs.rmSync(noticeFile, { force: true })
    },
    clear() {
      fs.rmSync(file, { force: true })
      fs.rmSync(noticeFile, { force: true })
    },
  }
}

function deviceConnection({ url, token, id, refresh }, onRevoked, onChanged, { cursor, deliver, refreshPending, finishRefresh } = {}) {
  const lifetime = new AbortController()
  let state = token || refresh ? 'connecting' : 'pairing', role, timer, refreshing, refreshAfter = 0
  let lastEventId = cursor?.read()
  let refreshRole = async () => undefined
  const commandSurface = import('../runtime/command-surface.ts')

  function revoked() {
    if (lifetime.signal.aborted) return
    state = 'pairing'
    role = undefined
    stop()
    onRevoked()
  }
  function stop() {
    lifetime.abort()
    clearTimeout(timer)
  }
  function renew(previous) {
    if (token && token !== previous) return token
    if (!refresh) throw Error(pairingRequired)
    if (refreshing) return refreshing
    if (Date.now() < refreshAfter) throw Error('The server is limiting session refreshes.')
    refreshing = (async () => {
      lifetime.signal.throwIfAborted()
      refreshPending?.({ url, id })
      let response
      try {
        response = await fetch(url + '/v1/devices/refresh', {
          method: 'POST', redirect: 'error', signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(8000)]),
          headers: { 'content-type': 'application/json' }, body: JSON.stringify({ refresh }),
        })
      } catch (error) {
        if (lifetime.signal.aborted) throw error
        if (['ENOTFOUND','EAI_AGAIN','ECONNREFUSED'].includes(error?.cause?.code)) {
          finishRefresh?.({ url, id, refresh })
          throw error
        }
        revoked()
        throw Error(pairingRequired)
      }
      if (response.status === 403 || response.status === 429 ||
          response.status === 503 && response.headers.has('x-wolfpack-restarting')) {
        if (response.status === 429) {
          const seconds = Number(response.headers.get('retry-after'))
          refreshAfter = Date.now() + (seconds > 0 && Number.isFinite(seconds) ? Math.min(seconds, 60) : 5) * 1000
        }
        await response.body?.cancel()
        lifetime.signal.throwIfAborted()
        finishRefresh?.({ url, id, refresh })
        throw Error('The server declined this session refresh.')
      }
      const next = response.ok ? await response.json().catch(() => null) : null
      lifetime.signal.throwIfAborted()
      if (!validSession(next)) {
        await response.body?.cancel().catch(() => {})
        revoked()
        throw Error(pairingRequired)
      }
      try { finishRefresh?.({ url, id, refresh: next.refresh }) }
      catch { revoked(); throw Error(pairingRequired) }
      refresh = next.refresh
      token = next.access
      return token
    })().finally(() => { refreshing = undefined })
    return refreshing
  }

  async function authorized(path, options) {
    const access = token ?? await renew()
    function send(credential) {
      return fetch(url + path, {
        ...options, redirect: 'error', headers: { ...options.headers, authorization: 'Bearer ' + credential },
      })
    }
    const response = await send(access)
    if (response.status !== 401) return response
    const expired = refresh && (await response.json().catch(() => null))?.error === 'token_expired'
    if (expired) {
      const next = await send(await renew(access))
      if (next.status !== 401) return next
      await next.body?.cancel()
    } else await response.body?.cancel().catch(() => {})
    revoked()
    throw Error(pairingRequired)
  }
  async function listen() {
    const stream = new AbortController()
    let watchdog = setTimeout(() => stream.abort(), 8000)
    let roleTimer, readingRole
    function readRole() {
      if (stream.signal.aborted || lifetime.signal.aborted) return Promise.resolve(undefined)
      return readingRole ??= (async () => {
        let next
        try {
          const response = await authorized('/v1/session', {
            signal: AbortSignal.any([lifetime.signal, stream.signal, AbortSignal.timeout(4000)]),
          })
          const value = response.ok ? (await response.json())?.device?.role : undefined
          if (!response.ok) await response.body?.cancel()
          if (roles.includes(value)) next = value
        } catch { /* An unknown role must not retain the old privileges in the UI. */ }
        if (!stream.signal.aborted && !lifetime.signal.aborted) return role = next
      })().finally(() => { readingRole = undefined })
    }
    async function pollRole() {
      await readRole()
      if (!stream.signal.aborted && !lifetime.signal.aborted) roleTimer = setTimeout(pollRole, 10_000)
    }
    try {
      const response = await authorized('/v1/events', {
        headers: { ...(lastEventId && { 'last-event-id': lastEventId }) },
        signal: AbortSignal.any([lifetime.signal, stream.signal]),
      })
      if (!response.ok || !response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) return
      refreshRole = readRole
      await pollRole()
      if (lifetime.signal.aborted || stream.signal.aborted) return
      state = 'connected'
      for await (const { event, id } of serverEvents(response.body)) {
        if (lifetime.signal.aborted) break
        clearTimeout(watchdog)
        watchdog = setTimeout(() => stream.abort(), 40000)
        if (event?.type === 'hello') onChanged?.({ resync: true })
        if (event?.type === 'changed' && typeof event.pack === 'string' && Number.isSafeInteger(event.rev)) {
          onChanged?.({ pack: event.pack, rev: event.rev })
        }
        if (event?.type === 'data' && typeof event.pack === 'string') onChanged?.({ data: event.pack })
        if (event?.type === 'notice' && event.notice && (!id || id !== lastEventId)) await deliver?.(event.notice)
        if (lifetime.signal.aborted) break
        if (validCursor(id) && id !== lastEventId) {
          lastEventId = id
          try { cursor?.write(id) }
          catch { console.warn('Could not save the paired notification replay position.') }
        }
      }
    } catch {} finally {
      clearTimeout(watchdog)
      clearTimeout(roleTimer)
      stream.abort()
      role = undefined
      if (!lifetime.signal.aborted) {
        state = 'offline'
        timer = setTimeout(listen, Math.max(1500, refreshAfter - Date.now()))
      }
    }
  }
  async function request(path, body, timeout = 30000) {
    if (state !== 'connected') throw Error('The paired server is not connected.')
    let response
    try {
      response = await authorized(path, {
        method: body ? 'POST' : 'GET',
        signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(timeout)]),
        headers: body ? { 'content-type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined,
      })
    } catch (error) {
      if (error.message === pairingRequired) throw error
      throw Error('The server did not respond. Check the connection before retrying the action.')
    }
    if (response.status === 503 && response.headers.has('x-wolfpack-restarting')) {
      await response.body?.cancel()
      throw Error('Runtime restarted. Refresh the conversation.')
    }
    return response
  }
  if (token || refresh) void listen()
  return {
    get state() { return state },
    get role() { return role },
    get connected() { return state === 'connected' },
    refreshRole: () => refreshRole(),
    stop,
    async download(action, args) {
      const { downloadPath, readDownload } = await import('../runtime/file-downloads.ts')
      return readDownload(await request(downloadPath(action, args)))
    },
    async command(action, args) {
      const { runtimeCommands, commandCenterPack } = await commandSurface
      if (!runtimeCommands.has(action)) throw Error('Unavailable with a paired device.')
      const response = await request('/v1/command', { action, args }, action === 'interviewCreate' ? 180000 : 30000)
      let data
      try { data = await response.json() }
      catch { throw Error('The server returned an invalid response.') }
      if (response.status === 403 && (typeof args?.pack === 'string' && args.pack.toLowerCase() === commandCenterPack ||
          action.startsWith('chiefIntake') ||
          ['commandCenter', 'commandCenterHome', 'commandCenterSetup', 'commandCenterBrief', 'chiefMessage'].includes(action)) &&
          roles.some(value => data.error === `This device's role (${value}) cannot run ${action}`)) {
        await refreshRole()
        throw Error('Command Center access changed. Check your device role in App Settings → General.')
      }
      if (!response.ok) throw Error(data.error || 'Server command failed.')
      return data.result
    },
    async envKeys(body) {
      const response = await request('/v1/secrets/env', body)
      let data
      try { data = await response.json() }
      catch { throw Error('The server returned an invalid response.') }
      if (!response.ok) throw Error(data.error || 'The server could not read the key selection.')
      return data.result
    },
  }
}
module.exports = { origin, pairedProfile, deviceConnection }
