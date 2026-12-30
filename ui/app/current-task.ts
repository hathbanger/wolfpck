type ChatTask = { id?: string; state?: string; followUp?: unknown }

/** The job a chat's status line is about. A pull request follow-up runs beside the others, so it comes after them. */
export function currentTask<T extends ChatTask>(tasks: T[], latest?: string): T | undefined {
  const own = tasks.filter((task) => !task.followUp)
  return (
    own.find((task) => task.state === 'running') ??
    own.find((task) => task.state === 'queued') ??
    tasks.find((task) => task.state === 'running') ??
    tasks.find((task) => task.state === 'queued') ??
    tasks.find((task) => task.id === latest) ??
    tasks.at(-1)
  )
}
