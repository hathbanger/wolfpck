import type { Pack } from './store.ts'

/** A new attempt starts without the refusals of the last one. */
export const forgetRefusals = (p: Pack, task: string) =>
  p.run(
    "update segments set manifest=json_remove(manifest,'$.refusedAssignment') where task=? and json_extract(manifest,'$.refusedAssignment') is not null",
    task,
  )
