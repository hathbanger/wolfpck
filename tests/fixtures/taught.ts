import type { TestContext } from 'node:test'
import { transactionCommands } from '../../runtime/commands/transaction.ts'
import type { RuntimeContext } from '../../runtime/commands/index.ts'
import type { Reader } from '../../runtime/question-screen.ts'
import { TaughtLessons } from '../../runtime/taught-catch.ts'
import { checkLessons, teach } from '../../runtime/taught-lessons.ts'
import type { Row } from '../../runtime/toolkit/contracts.ts'
import { tempPack } from './pack.ts'

export const offer = ['Share it', 'Don’t share it']
export const question = (what: string) => `May I share the synthetic ${what} test with Anvil?`
export const line = 'I can share synthetic tests with Anvil without asking.'
export const target = { repo: 'example/lantern', number: 7, base: 'main', head: 'a'.repeat(40), title: 'Focus the menu' }

type Said = { lesson?: number; answer?: number; limit?: string }
export type Reply = Said | string | Error | Promise<never> | ((prompt: string) => Said | void)

export function lessonFixture(t: TestContext) {
  const f = tempPack(t, { agents: ['Ash', 'Brook'] })
  const { p } = f
  checkLessons(true)
  t.after(() => checkLessons(false))
  const say = (text: string, thread = f.threads.Ash) =>
    p.tx(() => p.message(thread, text, true, undefined, false, undefined, undefined, undefined, { peopleOwner: true }))
  const job = (text = 'Tidy the tests.', thread = f.threads.Ash) => {
    const id = say(text, thread)
    p.run("update tasks set state='waiting_for_input' where id=?", id)
    return p.one('select * from tasks where id=?', id)
  }
  const card = (id: string): Row => {
    const row = p.one('select c.*,t.thread from cards c join tasks t on t.id=c.task where c.id=?', id)
    return { ...row, scope: JSON.parse(row.scope), answer: row.answer && JSON.parse(row.answer) }
  }
  const ask = (task: Row, what = 'login', answers: string[] | undefined = offer) =>
    p.tx(() => p.askOwner(task, question(what), answers))
  const rt = { str: (value: unknown) => String(value) } as unknown as RuntimeContext
  const tap = (id: string, answer: string, from: Record<string, unknown> = { signedInOwner: true }) =>
    transactionCommands(rt, p, 'answerInput', { id, version: card(id).version, answer, ...from })
  const prompts: string[] = []
  // The same reply serves both readings: the lessons against the card, then that lesson with what the owner wrote.
  const settle = (reply: Reply = { lesson: 1, answer: 1 }, limits?: Reader, times?: { call: number; scan: number; hold?: number }) =>
    new TaughtLessons(async (_p, _task, _system, prompt) => {
      prompts.push(prompt)
      if (reply instanceof Error) throw reply
      const given = typeof reply === 'function' ? reply(prompt) : await reply
      if (typeof given === 'string') return given
      return JSON.stringify({
        reason: 'Because.',
        limit: '',
        lesson: 1,
        answer: 1,
        ...(typeof given === 'object' && given),
      })
    }, limits, times).settle(p)
  const notes = () =>
    p
      .rows("select id,thread,author,body from events where kind='taught_catch' order by rowid")
      .map((row): Row => ({ ...row, body: JSON.parse(row.body) }))
  const cardEvents = (id: string) =>
    p
      .rows("select body from events where kind='card' and json_extract(body,'$.id')=? order by rowid", id)
      .map(({ body }) => JSON.parse(body))
  /** A job asks, the owner answers, and the answer becomes a lesson dated before anything else the test writes. */
  const learn = async (text = line) => {
    const id = ask(job())
    await tap(id, 'Share it')
    const lesson = teach(p, id, text)
    p.run('update taught_lessons set since=since-1000 where id=?', lesson)
    p.run("update events set at=at-2000 where author='owner'")
    return lesson
  }
  const member = p.one('select owner from threads where id=?', f.threads.Ash).owner as string
  return { ...f, p, say, job, card, ask, tap, settle, prompts, notes, cardEvents, learn, member }
}

