import type { Pack } from './store.ts'
import type { Row } from './toolkit/contracts.ts'
import { ownerStopped } from './watch-stops.ts'

// What the owner can do, other than writing, that keeps a lesson from answering a card. tests/taught-stops.test.ts holds
// the whole list, command by command: a new command fails there until somebody decides what it means for a lesson.
//   This module                 the merge is theirs, or they stopped or turned something down since
//   ownersAlone in taught-catch  the card itself is theirs, or the Pack is paused
//   answerStands in taught-lessons  they took back an answer that was already given

/** For the stops that leave no record of their own that a lesson could be held against. */
export const noteStop = (p: Pack, what: string, now = Date.now()) =>
  void p.run('insert or replace into taught_stops values(?,?)', what, now)
export const endStop = (p: Pack, what: string) => void p.run('delete from taught_stops where what=?', what)
/** They changed what this wolf is told: its profile, notebook or instruction files. A trigger catches its role. */
export const noteInstructed = (p: Pack, member: string) => noteStop(p, 'wolf:' + member)
/** They changed the instructions every wolf in the Pack gets. */
export const notePackInstructed = (p: Pack) => noteStop(p, 'pack')
/** What the owner told this wolf to do or not do has changed after this moment. */
export const instructedSince = (p: Pack, member: string, at: number) =>
  stoppedSince(p, 'wolf:' + member, at) || stoppedSince(p, 'pack', at)
export const repairOf = (watch: string) => 'repair:' + watch
/** One tool of a connected service, which they can allow for good and take back. */
export const standingTool = (connection: string, tool: string) => `tool:${connection}:${tool}`

const stoppedSince = (p: Pack, what: string, at: number) =>
  p.rows('select 1 from taught_stops where what=? and at>=?', what, at).length > 0
/** They turned off pull requests landing by themselves after this moment. */
export const mergesStoppedSince = (p: Pack, at: number) => stoppedSince(p, 'merges', at)

/** They stopped this pull request's watch, merge or repair, or keep every merge in the repository for themselves. */
export const mergeIsOwners = (p: Pack, repo: string, number: number) =>
  ownerStopped(p, repo, number) ||
  p.rows(
    `select 1 from github_watches w where w.number=?1 and w.repository=?2 collate nocase and (
        exists(select 1 from pr_finish_watches where watch=w.id and held=1)
        or exists(select 1 from taught_stops where what='repair:'||w.id))
      union all select 1 from review_ready_policy where id=1 and json_extract(config,'$.repository')=?2 collate nocase limit 1`,
    number,
    repo,
  ).length > 0

/** The same question, however it is spaced, cased or punctuated. */
export const sameQuestion = (a: unknown, b: unknown) => plain(a) === plain(b)
const plain = (text: unknown) =>
  (
    String(text)
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  ).join(' ')

/**
 * Since this lesson, or since they last picked its answer, the owner did something that means they want to be asked again:
 * gave another answer to the same offer, dismissed a card with it, changed this wolf's or the Pack's instructions, took back a tool
 * they had allowed for good, or turned off automatic merging. The card then comes to them with the answer marked. Picking it starts a fresh count.
 */
export function stoppedSinceTaught(p: Pack, member: string, lesson: Row, card: Row, answer: string) {
  const since = Number(lesson.picked ?? lesson.since)
  const scope = JSON.parse(card.scope)
  if (scope.tool && stoppedSince(p, scope.tool, since)) return true
  if (instructedSince(p, member, since) || (scope.merge && mergesStoppedSince(p, since))) return true
  return p
    .rows(
      `select c.task id,t.root,t.owner,c.state,json_extract(c.scope,'$.question') question,json_extract(c.scope,'$.answers') answers
        from cards c join tasks t on t.id=c.task join roots r on r.id=t.root where c.kind='input' and (
          c.state='submitted' and json_extract(c.answer,'$.lesson') is null and json_extract(c.answer,'$.answer')!=?1
            and exists(select 1 from events where task=c.task and author='owner' and at>?2 and json_extract(body,'$.request')=c.id)
          or c.state='cancelled' and (t.state='cancelled' or r.cancelled=1)
            and exists(select 1 from dismissed_cards where card=c.id and at>=?2)
            and not exists(select 1 from deck_actions where root=t.root and action='auto_cleared'))`,
      answer,
      since,
    )
    .filter((one) =>
      one.answers
        ? JSON.parse(one.answers).includes(answer)
        : one.state === 'cancelled' && sameQuestion(one.question, scope.question),
    )
    .some((one) => p.ownerQuestionTarget(one as Row).author === member)
}
