import { useEffect, useState } from 'react'
import { type Row, api } from '../cards'
import type { ShellState } from './useShell'
import type { VisitsState } from './useVisits'
import type { FoldHandoffsState } from './foldHandoffs'
import type { ChatEventsState } from './chatEvents'

export function useTaskArchive({
  shell,
  talk,
  folding,
  visiting,
}: {
  shell: ShellState
  talk: ChatEventsState
  folding: FoldHandoffsState
  visiting: VisitsState
}) {
  const { data, member, pack, E } = shell
  const { tasks } = talk
  const { tasksById } = folding
  const { workspacePage } = visiting
  const [taskArchive, setTaskArchive] = useState<{ pack: string; tasks: Row[]; roots: Row[]; replied: string[] }>()
  const replied = new Set(
    (data?.events ?? [])
      .filter((e: Row) => e.kind === 'text' && member(e.author))
      .map((e: Row) => e.task + '/' + e.author),
  )
  const showingTasks = workspacePage === 'Tasks' && !!data
  useEffect(() => {
    if (!showingTasks) return
    let live = true
    api.command('taskHistory', { pack }).then(
      (archive: Row) => {
        if (live) setTaskArchive({ pack, tasks: archive.tasks, roots: archive.roots, replied: archive.replied })
      },
      (error: Error) => {
        if (live) E(error.message)
      },
    )
    return () => {
      live = false
    }
  }, [pack, showingTasks])
  const archive = taskArchive?.pack === pack ? taskArchive : undefined
  const archived = new Set(archive?.tasks.map((task) => task.id))
  const taskList = archive
    ? [
        ...archive.tasks.map((task) => tasksById.get(task.id) ?? task),
        ...tasks.filter((task) => !archived.has(task.id)),
      ]
    : tasks
  const taskRoots = new Map<string, Row>(
    [...(archive?.roots ?? []), ...(data?.roots ?? [])].map((root: Row) => [root.id, root]),
  )
  const taskReplied = new Set([...replied, ...(archive?.replied ?? [])])
  return { taskList, taskReplied, taskRoots }
}

export type TaskArchiveState = ReturnType<typeof useTaskArchive>
