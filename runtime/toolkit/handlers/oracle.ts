import * as map from '../../oracle/map.ts'
import { openedSource } from '../../oracle/opened.ts'
import { askIdea } from '../../oracle/ideas.ts'
import { KitError, type Row } from '../contracts.ts'
import type { InvokeState } from '../invocation.ts'
import type { ToolHandler } from './index.ts'

const asksPerTurn = 3

function need<T>(value: T | undefined, name: string): T {
  if (value === undefined) throw new KitError('failed', `Give ${name}.`)
  return value
}

/** The map refuses in words the agent can act on. */
function answer(inv: InvokeState, act: () => { data: Row; summary: string }) {
  try {
    Object.assign(inv.result, act())
  } catch (error) {
    if (error instanceof map.MapRefused) throw new KitError('failed', error.message)
    throw error
  }
}

async function mapTool(inv: InvokeState) {
  const { p, a } = inv
  answer(inv, () => {
    if (a.action === 'read') {
      const idea = map.readIdea(p, need(a.id, 'the id of an idea'))
      return { data: idea, summary: idea.name }
    }
    if (a.action === 'history') {
      const changes = map.history(p, { idea: a.id, before: a.before })
      return { data: { changes }, summary: `${changes.length} changes` }
    }
    const { total, ideas } = map.listIdeas(p, { text: a.text, states: a.state && [a.state], offset: a.offset })
    const brief = ideas.map(({ id, name, summary, state, reason, revision }) => ({
      id,
      name,
      summary,
      state,
      reason,
      revision,
    }))
    return { data: { goals: map.listGoals(p), ideas: brief, total }, summary: `${total} ideas` }
  })
}

async function changeTool(inv: InvokeState) {
  const { p, c, a } = inv
  const role = c.oracle
  if (!role || role.kind === 'none') throw new KitError('denied', 'This chat has no idea map.')
  const by: map.Author = role
  answer(inv, () =>
    p.tx(() => {
      switch (a.action) {
        case 'add': {
          const idea = map.addIdea(p, by, { name: need(a.name, 'a name'), summary: need(a.summary, 'a summary') })
          const { notes } = map.editIdea(
            p,
            by.kind === 'idea' ? { kind: 'idea', idea: idea.id } : by,
            idea.id,
            undefined,
            details(inv),
          )
          return { data: { idea: map.ideaById(p, idea.id), notes }, summary: 'Added ' + idea.name }
        }
        case 'edit': {
          const { idea, notes } = map.editIdea(
            p,
            by,
            need(a.id, 'the id of an idea'),
            need(a.revision, 'the revision you read'),
            {
              name: a.name,
              summary: a.summary,
              ...details(inv),
            },
          )
          return { data: { idea, notes }, summary: 'Changed ' + idea.name }
        }
        case 'link':
          map.linkIdeas(
            p,
            by,
            need(a.id, 'an id'),
            need(a.other, 'the other idea'),
            need(a.kind, 'a kind'),
            need(a.why, 'why'),
          )
          return { data: {}, summary: 'Linked' }
        case 'unlink':
          map.unlinkIdeas(p, by, need(a.id, 'an id'), need(a.other, 'the other idea'), need(a.kind, 'a kind'), a.why)
          return { data: {}, summary: 'Unlinked' }
        case 'merge': {
          const idea = map.mergeIdeas(
            p,
            by,
            need(a.id, 'an id'),
            need(a.other, 'the idea to merge into'),
            need(a.why, 'why'),
          )
          return { data: { idea }, summary: 'Merged into ' + idea.name }
        }
        case 'add_goal': {
          const goal = map.addGoal(p, by, {
            name: need(a.name, 'a name'),
            meaning: need(a.summary, 'a summary'),
            doneWhen: need(a.doneWhen, 'when it is done'),
          })
          return { data: { goal }, summary: 'Drafted a goal. The owner confirms it.' }
        }
        default: {
          const state = ({ park: 'parked', kill: 'killed', bring_back: 'open' } as const)[
            a.action as 'park' | 'kill' | 'bring_back'
          ]
          const idea = map.moveIdea(p, by, need(a.id, 'an id'), state, a.why)
          return { data: { idea }, summary: `${idea.name} is ${idea.state}` }
        }
      }
    }),
  )
}

const details = ({ p, c, a }: InvokeState): map.IdeaEdit => ({
  needs: a.needs,
  removeFacts: a.removeFacts,
  addFacts: a.facts?.map((fact: map.NewFact) => ({
    ...fact,
    // Only what this chat opened counts as a source. The map keeps the rest as guesses.
    checked: !!fact.source && openedSource(p, c.session)(fact.source),
  })),
})

async function askTool(inv: InvokeState) {
  const { p, c, a, key } = inv
  const asked = p.one(
    "select count(*) n from kit_activity where run=? and tool='oracle.ask' and id<>? and outcome in ('ok','running')",
    c.run,
    key,
  ).n
  if (asked >= asksPerTurn)
    throw new KitError('limited', `You already asked ${asksPerTurn} ideas this turn. Say what you have first.`)
  const task = p.one('select t.* from segments s join tasks t on t.id=s.task where s.id=?', c.run)
  answer(inv, () => {
    const idea = askIdea(p, task as never, a.id, a.question)
    return { data: { idea: idea.id }, summary: `Asked "${idea.name}". It answers in its own chat.` }
  })
}

export const oracleHandlers = {
  'oracle.map': mapTool,
  'oracle.change': changeTool,
  'oracle.ask': askTool,
} satisfies Record<string, ToolHandler>
