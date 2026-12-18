export const workingPhrases = ['Handling it', 'Thinking it through', 'Still at it'] as const

export const toolPhrases: Record<string, string> = {
  'github.issues': 'Checking GitHub issues',
  'github.repository': 'Checking GitHub',
  'github.pull_request': 'Checking the pull request',
  'github.issue_update': 'Working on GitHub',
  'github.watch': 'Checking what changed on GitHub',
  'builders.list': 'Reading the build queue',
  'computer.run': 'Running a local command',
  'workspace.edit': 'Editing the workspace',
  'desktop.verify': 'Verifying in the desktop app',
  'source.read': 'Reading project files',
  'project.context': 'Gathering project context',
  'knowledge.search': 'Searching the project library',
  'team.consult': 'Sending an assignment',
  'routine.chat': 'Setting up a follow-up',
}
