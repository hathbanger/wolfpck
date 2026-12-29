import { request } from 'node:https'
import { isIP } from 'node:net'
import { publicAddress, publicLookup } from '../runtime/link-preview.ts'

const limits = { bytes: 5 * 1024 * 1024, ms: 90_000, redirects: 3 }

export class BlockedAddress extends Error {}

export function publicTarget(value: string | URL) {
  const url = new URL(value)
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    (isIP(host) ? !publicAddress(host) : !host.includes('.'))
  )
    throw new BlockedAddress('Only public https addresses can be reached')
  return url
}

export function capped(body: AsyncIterable<Uint8Array>, limit = limits.bytes) {
  const source = body[Symbol.asyncIterator]()
  let size = 0
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await source.next()
        if (done) return controller.close()
        size += value.length
        if (size > limit) throw Error('The response is too large')
        controller.enqueue(new Uint8Array(value))
      } catch (error) {
        controller.error(error)
        await source.return?.()
      }
    },
    cancel: async () => void (await source.return?.()),
  })
}

function send(url: URL, asked: Request, body: Buffer, signal: AbortSignal) {
  return new Promise<Response>((done, fail) => {
    const headers = {
      ...Object.fromEntries(asked.headers),
      'accept-encoding': 'identity',
      'content-length': String(body.length),
    }
    const call = request(
      url,
      { method: asked.method, headers, signal, lookup: publicLookup, agent: false },
      (response) => {
        const status = response.statusCode ?? 502
        const pairs: [string, string][] = Object.entries(response.headersDistinct).flatMap(([name, values]) =>
          (values ?? []).map((value): [string, string] => [name, value]),
        )
        if (status === 204 || status === 205 || status === 304) {
          response.resume()
          return done(new Response(null, { status, headers: pairs }))
        }
        done(new Response(capped(response), { status, headers: pairs }))
      },
    )
    call.on('error', fail)
    call.end(body)
  })
}

/** fetch for addresses an outside service chose: public https only, no cross-origin redirects, capped size and time. */
export async function publicFetch(input: string | URL, init: RequestInit = {}): Promise<Response> {
  let url = publicTarget(input)
  const asked = new Request(url, { method: init.method, headers: init.headers, body: init.body })
  const body = Buffer.from(await asked.arrayBuffer())
  const signal = AbortSignal.any([AbortSignal.timeout(limits.ms), ...(init.signal ? [init.signal] : [])])
  for (let hop = 0; ; hop++) {
    const response = await send(url, asked, body, signal)
    const location = response.headers.get('location')
    if (response.status < 300 || response.status >= 400 || !location) return response
    if (init.redirect === 'manual' || asked.method !== 'GET') return response
    await response.body?.cancel()
    const next = publicTarget(new URL(location, url))
    if (next.origin !== url.origin || hop >= limits.redirects)
      throw new BlockedAddress('The redirect leaves this address')
    url = next
  }
}
