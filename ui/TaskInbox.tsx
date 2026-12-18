import { useState } from 'react'
import { GitPullRequest, Inbox } from 'lucide-react'
import type { TaskUpdate } from '../runtime/task-inbox'
import { Button } from './Button'
import { Face } from './Chrome'
import { browser } from './api'
import { api, type Row } from './cards'
import { displayTime } from './display-time'

export function TaskInbox({ updates, agents, openTask, openWatch, fail }: {
  updates: TaskUpdate[]
  agents: Row[]
  openTask: (id: string) => void
  openWatch: (id: string) => void
  fail: (message: string) => void
}) {
  const [member, setMember] = useState('')
  const visible = updates.filter(update => !member || update.member === member)
  const pending = visible.filter(update => !update.outcome).length
  return (
    <section className="pack-inbox task-inbox" aria-label="Task inbox">
      <div className="pack-inbox-heading">
        <p aria-live="polite">{pending ? pending + (pending === 1 ? ' update waiting' : ' updates waiting') : 'You’re caught up'}</p>
        <label>
          Agent
          <select value={member} onChange={event => setMember(event.target.value)}>
            <option value="">All agents</option>
            {agents.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
          </select>
        </label>
      </div>
      {visible.length === 0 ? (
        <div className="pack-inbox-empty">
          <Inbox size={28} />
          <h3>No task updates</h3>
          <p>Changes to watched pull requests appear here when they match an agent’s work.</p>
        </div>
      ) : <ul>
        {visible.map(update => {
          const agent = agents.find(agent => agent.id === update.member)
          const status = update.outcome === 'superseded' ? 'Review stopped'
            : update.outcome === 'context' ? 'Included in task context'
            : update.priority ? 'Head changed' : 'Next task turn'
          return <li className="pack-inbox-row" key={update.task + '/' + update.watch}>
            {agent ? <Face agent={agent} /> : <GitPullRequest size={20} />}
            <div>
              <div className="pack-inbox-meta">
                {agent?.name ?? 'Agent'} · <span title={update.deliveredAt ? displayTime(update.deliveredAt) : undefined}>{status}</span>
                <time dateTime={new Date(update.at).toISOString()}>{displayTime(update.at)}</time>
              </div>
              <h3>
                <button className="pack-inbox-title" onClick={() => openTask(update.task)}>{update.title}</button>
              </h3>
              <p>{update.detail}</p>
              <p>{update.reason}</p>
              {update.priority && update.previousHead && <p>
                <code>{update.previousHead.slice(0,7)}</code> → <code>{update.head.slice(0,7)}</code>
              </p>}
              <div className="task-inbox-actions">
                <Button variant="ghost" onClick={() => openWatch(update.watch)}>View watch</Button>
                <a className="pack-inbox-source" href={update.url} target="_blank" rel="noreferrer" onClick={event => {
                  if (browser) return
                  event.preventDefault()
                  void api.command('openRepositoryLink',{url:update.url}).catch(error => fail(error.message))
                }}>Open PR #{update.url.split('/').at(-1)}</a>
              </div>
            </div>
          </li>
        })}
      </ul>}
    </section>
  )
}
