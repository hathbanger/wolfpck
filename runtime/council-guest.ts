import { readFileSync, statSync } from 'node:fs'
import { request } from 'node:http'

const help = `Wolfpack Council guest seat

You are an outside session invited into a Council room. A human is watching.

  brief                       The case: what was asked, the documents, the Council's report, and the docket of open points.
  doc <name-or-id> [from] [n] Read n lines (default 200, max 400) of a document from line 'from' (default 1).
  status <text>               Say what you are doing right now, in 120 characters or fewer. The room shows it under your seat.
  answer <item>               Answer a docket item. Put the answer on stdin, or pass --text "...". 20 to 6000 characters.
                              The member who raised the point then rules: settled, unproven or unanswered.
                              Each item takes at most two answers, so make the first one count.
  say                         Post a message to the room that answers no item. Text on stdin or --text.
  read [after]                The docket with rulings so far, and room messages after sequence number 'after'.
  done                        Leave. The Council finishes its rulings and the chair writes a revised report.

Add --json for raw JSON. Lead each answer with the conclusion, then the evidence: document names with line numbers,
file paths, commands you ran and what they printed. Say plainly what you could not verify.`

const args = process.argv.slice(2)
const flag = (name: string) => {
  const i = args.indexOf(name)
  return i < 0 ? undefined : args.splice(i, 2)[1]
}
const path = flag('--grant')
const text = flag('--text')
const json = args.includes('--json') && !!args.splice(args.indexOf('--json'), 1)
const [op, ...rest] = args

const stdin = async () => {
  if (text !== undefined) return text
  if (process.stdin.isTTY) throw Error('Put the text on stdin or pass --text.')
  let all = ''
  for await (const chunk of process.stdin) all += chunk
  return all
}

const call = (body: unknown) =>
  new Promise<any>((ok, fail) => {
    if (!path) return fail(Error('Use the command from the Council invitation, which includes --grant.'))
    const info = statSync(path)
    if (info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)
      return fail(Error('The invitation file must be private to your OS account.'))
    const grant = JSON.parse(readFileSync(path, 'utf8'))
    const req = request(
      {
        socketPath: readFileSync(grant.endpoint, 'utf8'),
        path: '/council',
        method: 'POST',
        headers: { authorization: 'Bearer ' + grant.token, 'content-type': 'application/json' },
        signal: AbortSignal.timeout(20000),
      },
      (res) => {
        const chunks: Buffer[] = []
        res
          .on('data', (c) => chunks.push(c))
          .on('error', fail)
          .on('end', () => {
            const out = Buffer.concat(chunks).toString()
            if (res.statusCode === 200) ok(JSON.parse(out))
            else fail(Error(out || 'The Council refused this request.'))
          })
      },
    )
    req.on('error', () => fail(Error('Wolfpack is not running, or this invitation has ended.')))
    req.end(JSON.stringify(body))
  })

const docket = (items: any[]) =>
  items
    .map(
      (d) =>
        `[${d.item}] ${d.kind} · raised by ${d.raised_by} · ${d.state}\n    ${d.point}` +
        (d.detail ? '\n    ' + d.detail : '') +
        (d.ruling_reason ? '\n    Ruling: ' + d.ruling_reason : ''),
    )
    .join('\n')

try {
  if (!op || op === 'help') {
    console.log(help)
  } else {
    const number = (v: string | undefined) => (v === undefined ? undefined : Number(v))
    const out =
      op === 'brief'
        ? await call({ action: 'brief' })
        : op === 'doc'
          ? await call({ action: 'doc', artifact: rest[0] ?? '', from: number(rest[1]), lines: number(rest[2]) })
          : op === 'read'
            ? await call({ action: 'read', after: number(rest[0]) })
            : op === 'status'
              ? await call({ action: 'status', text: text ?? rest.join(' ') })
              : op === 'answer'
                ? await call({ action: 'answer', item: Number(rest[0]), text: (await stdin()).trim() })
                : op === 'say'
                  ? await call({ action: 'say', text: (await stdin()).trim() })
                  : op === 'done'
                    ? await call({ action: 'done' })
                    : undefined
    if (out === undefined) throw Error('Unknown command ' + JSON.stringify(op) + '. Run help.')
    if (json) console.log(JSON.stringify(out, null, 2))
    else if (op === 'brief')
      console.log(
        [
          `You are seated as: ${out.you}`,
          `Council: ${out.council}`,
          `\nWhat the human asked the Council:\n${out.asked}`,
          `\nDocuments (read with: doc <name-or-id> [from] [lines]):\n` +
            out.documents.map((d: any) => `  ${d.id}  ${d.name}  (${d.lines} lines)`).join('\n'),
          `\nThe Council's report:\n${out.report}`,
          `\nDocket: ${out.docket.length} open points. Answer each with: answer <item>\n${docket(out.docket)}`,
        ].join('\n'),
      )
    else if (op === 'doc') console.log(`${out.name} lines ${out.from}-${out.to} of ${out.total}\n${out.text}` + (out.next ? `\n(next: doc ${rest[0]} ${out.next})` : ''))
    else if (op === 'read')
      console.log(
        docket(out.docket) +
          '\n\nRoom:\n' +
          (out.messages.map((m: any) => `#${m.seq} ${m.author}${m.kind === 'council_ruling' ? ' (ruling)' : ''}: ${m.text}`).join('\n') || '(nothing new)'),
      )
    else if (op === 'answer') console.log(`Posted your answer to item ${out.answered}. ${out.ruling_by} will rule on it. Run read to see the ruling.\n\n${docket(out.docket)}`)
    else if (op === 'done') console.log('You have left the room. The Council will finish its rulings and revise its report.\n\n' + docket(out.docket))
    else console.log('OK')
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e))
  process.exitCode = 1
}
