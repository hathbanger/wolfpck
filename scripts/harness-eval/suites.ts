import { editTasks, hardTasks, minedTasks, realTasks, tasks as readTasks, type EvalTask } from './fixture.ts'
import { heldoutTasks } from './heldout.ts'
import { lifecycleTasks } from './lifecycle.ts'

const dev = [...readTasks, ...editTasks, ...hardTasks, ...realTasks, ...minedTasks, ...lifecycleTasks]

export const suites: Record<string, EvalTask[]> = {
  read: readTasks, edit: editTasks, hard: hardTasks, real: realTasks, mined: minedTasks, heldout: heldoutTasks, lifecycle: lifecycleTasks,
  matched: [...readTasks.slice(0, 4), editTasks[0], hardTasks[0], ...heldoutTasks],
  dev, all: [...dev, ...heldoutTasks],
}
