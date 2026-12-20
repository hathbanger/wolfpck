import { wolfpackBrandMark } from '../../runtime/public-brand.ts'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { HttpError, json, log, readJson, sse, type Req, type Res, type Route } from '../http.ts'
import type { InterviewStore } from './store.ts'
import type { Send } from './interviewer.ts'
import { shareMetadata } from '../share-metadata.ts'
import type { Insights } from '../insights.ts'

const limits = { body: 16_000, text: 8_000, turns: 160, inputTokens: 6_000_000 }
const page = readFileSync(join(import.meta.dirname, 'page.html'), 'utf8')

type Turn = (i: NonNullable<ReturnType<InterviewStore['get']>>, text: string | undefined, send: Send) => Promise<void>

function pageHeaders(res: Res, nonce: string, frameSrc = '') {
  res.setHeader(
    'content-security-policy',
    `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; font-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'${frameSrc}`,
  )
  res.setHeader('referrer-policy', 'no-referrer')
  res.setHeader('x-robots-tag', 'noindex, nofollow')
  res.setHeader('x-frame-options', 'DENY')
  res.setHeader('x-content-type-options', 'nosniff')
  res.setHeader('cache-control', 'no-store')
}

export function interviewRoutes(store: InterviewStore, turn: Turn, publicUrl?: () => string | undefined, insights?: Insights): Route[] {
  const busy = new Set<string>()
  const find = (id: string) => {
    const i = store.get(id)
    if (!i) throw new HttpError(404, 'Not found')
    return i
  }
  return [
    ['GET', /^\/i\/([a-f0-9]{48})$/, (_req: Req, res: Res, [id]) => {
      const i = find(id)
      const nonce = randomBytes(16).toString('base64')
      pageHeaders(res, nonce, insights?.frameSrc())
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      const plain = (s: string) => s.replace(/[<>&"']/g, '')
      const metadata = shareMetadata({surface:'interview',title:'Wolfpack Council Seat Interview',
        description:'An invitation to share how you review proposals with a Wolfpack Council interviewer.',base:publicUrl?.()})
      res.end(page
        .replace('</head>',() => metadata+'\n</head>')
        .replace('</body>',() => (insights?.frame('interview') ?? '')+'</body>')
        .replaceAll('{{nonce}}', nonce)
        .replace('{{wolfpackMark}}', () => wolfpackBrandMark)
        .replaceAll('{{name}}', plain(i.name))
        .replaceAll('{{focus}}', i.setup?.roles.length ? ' · ' + plain(i.setup.roles.join(', ')) : '')
        .replaceAll('{{length}}', i.setup ? `Plan on about ${i.setup.minutes} minutes.` : 'Plan on 45–60 minutes.'))
    }],
    ['GET', /^\/i\/([a-f0-9]{48})\/state$/, (_req, res, [id]) => {
      const i = find(id)
      json(res, 200, {
        name: i.name,
        minutes: i.setup?.minutes ?? null,
        started: i.messages.length > 0,
        transcript: i.transcript,
        busy: busy.has(i.id),
        seat: i.seat ? { name: i.seat.file.split('/').pop(), download: `/i/${i.id}/seat` } : null,
      })
    }],
    ['GET', /^\/i\/([a-f0-9]{48})\/seat$/, (_req, res, [id]) => {
      const i = find(id)
      if (!i.seat) throw new HttpError(404, 'No seat file yet')
      res.writeHead(200, {
        'cache-control': 'no-store',
        'content-type': 'text/markdown; charset=utf-8',
        'content-disposition': `attachment; filename="${i.seat.file.split('/').pop()}"`,
      })
      res.end(readFileSync(i.seat.file))
    }],
    ['POST', /^\/i\/([a-f0-9]{48})\/message$/, async (req, res, [id]) => {
      const i = find(id)
      if (busy.has(i.id)) throw new HttpError(409, 'The interviewer is still replying.')
      if (i.usage.input > limits.inputTokens) throw new HttpError(429, 'This interview has reached its size limit. Ask the host for a new link.')
      const input = await readJson(req, limits.body).catch((e) => {
        throw e instanceof HttpError && e.status === 413 ? new HttpError(413, 'That message is too long.') : e
      })
      const start = input.start === true
      const text = typeof input.text === 'string' ? input.text.trim() : ''
      if (start && i.messages.length) throw new HttpError(409, 'This interview has already started.')
      if (!start && (!text || text.length > limits.text)) throw new HttpError(400, `Write a message of up to ${limits.text} characters.`)
      if (!start && !i.messages.length) throw new HttpError(409, 'Start the interview first.')
      if (i.transcript.filter((l) => l.role === 'person').length >= limits.turns)
        throw new HttpError(429, 'This interview has reached its turn limit. Ask the host for a new link.')
      busy.add(i.id)
      const send = sse(res)
      try {
        await turn(i, start ? undefined : text, send)
        log('interview.turn')
      } catch (e) {
        log('interview.error')
      } finally {
        busy.delete(i.id)
        res.end()
      }
    }],
  ]
}
