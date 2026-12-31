// Commands run without the owner's GitHub sign-in. Their auth errors read like a lost login, so say which it is.
const commands = new Set(['gh', 'git', 'sh', 'bash', 'zsh'])
const authFailure =
  /\bgh auth login\b|could not read (?:Username|Password) for 'https:\/\/(?:[^'@/]+@)?github\.com|Authentication failed for 'https:\/\/github\.com\/|git@github\.com: Permission denied/

// Full access commands run with the owner's login, so their auth errors are real.
export function sandboxGithubNotice(command: string, exitCode: number, stderr: string, fullAccess = false) {
  if (fullAccess || exitCode === 0 || !commands.has(command)) return ''
  // gh can exit 4 with no diagnostic. Shell and Git exit codes have different meanings.
  if (!(command === 'gh' && exitCode === 4) && !authFailure.test(stderr)) return ''
  return (
    '\nWolfpack: commands run here never get the GitHub sign-in, so this does not show that it is missing, and reconnecting will not change this result. ' +
    'Use the GitHub tools instead: github.repository or github.pull_request to read, github.watch to merge when ready. ' +
    'If this job is not offered the one it needs, report the job as blocked and name the GitHub access it lacks.'
  )
}
