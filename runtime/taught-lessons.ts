import { z } from 'zod'
import { scrub } from './credential-redaction.ts'
import type { Pack } from './store.ts'
import { instructedSince } from './taught-stops.ts'
import type { Row } from './toolkit/contracts.ts'

// Not “insert or replace”: inside a trigger, the conflict rule of the statement that fired it wins over that.
const stamp = (table: string, key: string, value: string) =>
  `delete from ${table} where ${key}=${value}; insert into ${table} values(${value},cast(unixepoch('subsec')*1000 as integer));`

// A lesson is the owner's standing answer for one wolf. They teach it from a card they answered. When a later card
// from that wolf is covered by it, taught-catch.ts gives that card the taught answer the way the owner's tap would.
//   active   answers cards by itself
//   asks     the owner corrected it, so the card comes to them with its answer proposed until they pick it
//   removed  answers nothing; kept because earlier catches name it
// What the owner wrote after the answer can limit it. `taught` is the event of that answer and never moves. `read_to` is the
// last event read for this lesson, and taught_words holds the events in between that bear on it. So a lesson remembers a
// hold for good, however much they write. taught-stops.ts lists what the owner can do besides writing.
export const taughtSchema = `
create table taught_lessons(id text primary key, member text not null references agents on delete cascade, text text not null,
  question text not null, reply text not null, card text, answer text, state text not null default 'active' check(state in ('active','asks','removed')),
  version integer not null default 1, since integer not null, taught text not null, read_to text not null, picked integer, confirmed integer not null default 0, used integer, created integer not null);
create unique index taught_lessons_card on taught_lessons(card) where state!='removed';
create index taught_lessons_member on taught_lessons(member,state);
create table taught_catches(id text primary key, lesson text not null references taught_lessons on delete cascade, card text not null unique,
  question text not null, answer text not null, state text not null check(state in ('open','confirmed','corrected','quiet')),
  version integer not null, at integer not null);
create table taught_words(lesson text not null references taught_lessons on delete cascade, event text not null, part integer not null, primary key(lesson,event,part));
create table taught_stops(what text primary key, at integer not null);
create table dismissed_cards(card text primary key, at integer not null);
create index cards_pending on cards(task) where state='pending';
create trigger card_dismissed after update of state on cards
  when new.state='cancelled' and old.state='pending' and json_extract(new.scope,'$.checking') is null
  begin ${stamp('dismissed_cards', 'card', 'new.id')} end;
create trigger card_restored after update of state on cards when old.state='cancelled' and new.state!='cancelled'
  begin delete from dismissed_cards where card=new.id; end;
create trigger wolf_instructed after update of role on agents when old.role!=new.role
  begin ${stamp('taught_stops', 'what', "'wolf:'||new.id")} end`

/** After this many good catches the lesson works without telling the owner each time. */
export const confirmsNeeded = 3

export const lessonText = z
  .string()
  .transform((text) => scrub(text).replace(/\s+/g, ' ').trim())
  .pipe(z.string().min(3).max(400))

const clip = (text: string, length: number) => (text.length > length ? text.slice(0, length - 1).trimEnd() + '…' : text)

/** What the lesson says when no model could write it. */
export const plainLesson = (question: string, answer: string) =>
  lessonText.parse(`When I ask “${clip(question, 240)}”, your answer is “${clip(answer, 110)}”.`)

export const liveLessons = (p: Pack, member: string) =>
  p.rows(
    "select * from taught_lessons where member=? and state!='removed' order by coalesce(used,created) desc,rowid desc",
    member,
  )

/** Cards whose yes stays in force: a tool switched on, a guest let in, a service connected. No lesson may answer them. */
export const opensAccess = (scope: Row) => !!(scope.grant || scope.standing)

/**
 * Whether an answer may still be acted on. The owner's own always may. One a lesson gave counts only while that lesson
 * has the version that gave it, which removing, rewording and “Not quite” all change, and while the owner has not hidden
 * the answer. Read it where something is allowed, never from a saved result.
 */
export function answerStands(p: Pack, card: string) {
  const row = p.rows("select task,json_extract(answer,'$.lesson') lesson from cards where id=?", card)[0]
  if (!row?.lesson) return true
  return p
    .rows(
      `select e.at,l.member from taught_catches k join taught_lessons l on l.id=k.lesson and l.version=k.version
        join events e on e.task=? and e.author='owner' and json_extract(e.body,'$.request')=k.card
        where k.card=? and not exists(select 1 from hidden_messages where event=e.id)`,
      row.task,
      card,
    )
    .some(({ at, member }) => !instructedSince(p, member, Number(at)))
}
/** The same, for an answer that came from a lesson. */
export const byLesson = (p: Pack, card: string) =>
  p.rows("select 1 from cards where id=? and json_extract(answer,'$.lesson') is not null", card).length > 0

/** A card the owner answered themselves, with the wolf that asked. */
export function teachable(p: Pack, card: string) {
  const row = p.rows(
    `select c.*,t.root,t.thread,t.owner from cards c join tasks t on t.id=c.task where c.id=? and c.kind='input' and c.state='submitted'
      and json_extract(c.scope,'$.assignmentQuestion')=1 and json_extract(c.answer,'$.lesson') is null
      and json_extract(c.answer,'$.signedIn')=1`,
    card,
  )[0]
  if (!row) throw Error('You can teach from a question you answered yourself.')
  const given = p.one(
    "select id,at from events where task=? and author='owner' and json_extract(body,'$.request')=? order by rowid desc limit 1",
    row.task,
    row.id,
  )
  const scope = JSON.parse(row.scope)
  if (scope.packMessageBody || scope.signIn || scope.sourceBlocker || opensAccess(scope))
    throw Error('This question has no answer to reuse.')
  return {
    card: String(row.id),
    task: row as Row,
    member: p.ownerQuestionTarget({ id: row.task, root: row.root, owner: row.owner }).author as string,
    question: scrub(String(scope.question)),
    context: scrub(String(scope.context ?? '')),
    offered: (scope.answers ?? []) as string[],
    answer: String(JSON.parse(row.answer).answer),
    at: Number(given.at),
    event: String(given.id),
  }
}

export const lessonFrom = (p: Pack, card: string) =>
  p.rows("select * from taught_lessons where card=? and state!='removed'", card)[0]

export function teach(p: Pack, card: string, text: string, now = Date.now()) {
  return p.tx(() => {
    const from = teachable(p, card)
    const known = lessonFrom(p, card)
    if (known) return String(known.id)
    const id = crypto.randomUUID()
    // Anything the owner wrote after giving the answer can limit it, so the lesson counts from the answer.
    p.run(
      'insert into taught_lessons(id,member,text,question,reply,card,answer,since,taught,read_to,created) values(?,?,?,?,?,?,?,?,?,?,?)',
      id,
      from.member,
      lessonText.parse(text),
      from.question,
      scrub(from.answer),
      card,
      from.offered.includes(from.answer) ? from.answer : null,
      from.at,
      from.event,
      from.event,
      now,
    )
    return id
  })
}

const live = (p: Pack, id: string, version: number) => {
  const row = p.rows("select * from taught_lessons where id=? and state!='removed'", id)[0]
  if (!row) throw Error('This lesson was removed.')
  if (row.version !== version) throw Error('This lesson changed. Look at it again first.')
  return row
}

// Words that did not bear on the old wording may bear on the new one, so everything since the answer is read again.
function reword(p: Pack, id: string, version: number, text: string) {
  live(p, id, version)
  p.run(
    'update taught_lessons set text=?,answer=null,read_to=taught,confirmed=0,version=version+1 where id=?',
    lessonText.parse(text),
    id,
  )
  p.run('delete from taught_words where lesson=?', id)
}

/** The owner's own wording from now on. The button they once chose no longer decides the answer. */
export function editLesson(p: Pack, id: string, version: number, text: string) {
  p.tx(() => reword(p, id, version, text))
}

export function removeLesson(p: Pack, id: string) {
  p.run("update taught_lessons set state='removed',version=version+1 where id=? and state!='removed'", id)
}

export function confirmCatch(p: Pack, id: string) {
  p.tx(() => {
    // A note from before the owner changed the wording says nothing about the new one.
    if (p.run("update taught_catches set state='confirmed' where id=? and state='open'", id).changes)
      p.run(
        `update taught_lessons set confirmed=confirmed+1 where exists(
          select 1 from taught_catches k where k.id=? and k.lesson=taught_lessons.id and k.version=taught_lessons.version)`,
        id,
      )
  })
}

/** That catch was wrong. The lesson takes the correction and proposes its answer until the owner picks it on a card. */
export function correctCatch(p: Pack, id: string, text: string) {
  p.tx(() => {
    const caught = p.one('select * from taught_catches where id=?', id)
    if (caught.state !== 'open') throw Error('You already settled this one.')
    const lesson = p.one('select * from taught_lessons where id=?', caught.lesson)
    if (lesson.state === 'removed') throw Error('This lesson was removed.')
    reword(p, lesson.id, lesson.version, text)
    p.run("update taught_lessons set state='asks' where id=?", lesson.id)
    p.run("update taught_catches set state='corrected' where id=?", id)
  })
}

/**
 * Runs with the signed-in owner's answer to a card that proposed one. Picking it means the lesson has it right, so it works
 * again. The pick is kept beside what limited the lesson and replaces none of it: a hold on another item still stands.
 */
export function pickedProposal(p: Pack, card: Row, answer: string, now = Date.now()) {
  const { taught } = JSON.parse(card.scope)
  if (taught?.answer !== answer) return
  const lesson = [taught.lesson, taught.version]
  if (
    p.run(
      "update taught_lessons set state='active',picked=? where id=? and version=? and state!='removed'",
      now,
      ...lesson,
    ).changes
  )
    p.run(
      `insert or ignore into taught_words select ?,id,0 from events where task=? and author='owner' and json_extract(body,'$.request')=?`,
      taught.lesson,
      card.task,
      card.id,
    )
}

export function lessonsView(p: Pack, member: string) {
  return liveLessons(p, member).map((row) => ({
    id: String(row.id),
    version: Number(row.version),
    text: String(row.text),
    question: String(row.question),
    reply: String(row.reply),
    asks: row.state === 'asks',
    taught: Number(row.created),
    used: row.used === null ? null : Number(row.used),
    confirmed: Math.min(Number(row.confirmed), confirmsNeeded),
  }))
}

export function catchView(p: Pack, id: string) {
  const row = p.rows(
    `select k.state,k.question,k.answer,l.text,l.state lesson from taught_catches k join taught_lessons l on l.id=k.lesson where k.id=?`,
    id,
  )[0]
  return row && { state: String(row.state), text: String(row.text), removed: row.lesson === 'removed' }
}

let checking = false
/** The server turns this on once it can run the check. Without it every card goes straight to the owner. */
export function checkLessons(on: boolean) {
  checking = on
}

/** Holds a new card back while its wolf's lessons are checked. settleTaught posts it or answers it. */
export function heldForLesson(p: Pack, member: string, card: string) {
  if (!checking || !liveLessons(p, member).length) return false
  const scope = JSON.parse(p.one('select scope from cards where id=?', card).scope)
  // A notice means the owner is already in the middle of answering this card.
  if (scope.notice || scope.signIn || scope.packMessageBody || scope.taught) return false
  p.run("update cards set scope=json_set(scope,'$.checking',?) where id=?", Date.now(), card)
  return true
}
