import { alphaTasks } from './alpha-replies.ts'
import { editTasks, hardTasks, minedTasks, realTasks, tasks as readTasks, type EvalTask } from './fixture.ts'
import { heldoutTasks } from './heldout.ts'
import { lifecycleTasks } from './lifecycle.ts'

const dev = [...readTasks, ...editTasks, ...hardTasks, ...realTasks, ...minedTasks, ...lifecycleTasks]

const matched = [...readTasks.slice(0, 4), editTasks[0], hardTasks[0], ...heldoutTasks]

export const suites: Record<string, EvalTask[]> = {
  'alpha-fast': alphaTasks, 'alpha-execute': alphaTasks,
  read: readTasks, edit: editTasks, hard: hardTasks, real: realTasks, mined: minedTasks, heldout: heldoutTasks, lifecycle: lifecycleTasks,
  matched, release: [...matched, ...lifecycleTasks],
  dev, all: [...dev, ...heldoutTasks],
}
