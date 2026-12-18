export type ReadOnlyScope = 'task' | 'workspace'

// Quoted evidence can describe a restriction without imposing it on this job.
export function requestedReadOnlyScope(objective: string): ReadOnlyScope | undefined {
  const instruction = objective.replace(/```[\s\S]*?```|`[^`\n]*`|“[^”]*”|"(?:\\.|[^"\\])*"|^\s*>.*$/gm, ' ').trim()
  const standalone = /(?:^|[.!?;:\n]\s*)(?:please\s+)?(?:read[- ]only(?:\s+(?:task|mode|pass|review|analysis|investigation))?|(?:inspect|review) only)(?=$|[.,;:!?\n])/i
  const task = /\b(?:keep|make) (?:this(?: (?:task|assignment|review|job|request))?|the (?:task|assignment|job|request)) read[- ]only\b|\b(?:this|the) (?:task|assignment|job|request) (?:is|must be|should be) read[- ]only\b|\bthis is a read[- ]only (?:task|assignment|job|review|investigation)\b/i
  const workspace = /\b(?:keep|make) (?:this|the|our|my) (?:checkout|workspace|repo(?:sitory)?|homebase|code) read[- ]only\b/i
  const forbidEdits = /\b(?:do not|don['’]t|never) (?:edit|modify|write(?: to)?|change) (?:any |the |my |our |project )?(?:files?|code|source(?: code)?|checkout|repository|repo|homebase)\b|(?:^|[.!?;:\n]\s*)no (?:file |code )?(?:edits|changes)\s*(?=$|[.,;:!?\n])/i
  if (task.test(instruction) || standalone.test(instruction)) return 'task'
  if (workspace.test(instruction) || forbidEdits.test(instruction)) return 'workspace'
}

export function strictestReadOnlyScope(...scopes: (ReadOnlyScope | undefined | null)[]): ReadOnlyScope | undefined {
  if (scopes.includes('task')) return 'task'
  if (scopes.includes('workspace')) return 'workspace'
}
