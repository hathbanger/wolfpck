/** Git's own words, on either stream and at any exit code, because agents often pipe them through another program. */
export function worktreeHint(output: string) {
  return /^(?:fatal|error): .*(?:\.git\/worktrees\b|\.git').*: Operation not permitted$/m.test(output)
    ? '. Commands cannot add or remove Git worktrees. For one of your own, use workspace.edit with worktree=add or worktree=remove, if this assignment has it.'
    : ''
}

// Describe what the child reported, not which filesystem or sandbox rule enforced it.
// This also reaches the saved summary; never copy paths or command output into it.
export function commandPermissionHint(stderr: string) {
  if (/\bsysmond service not found\b/.test(stderr))
    return '. Commands in the sandbox cannot search the processes on this Mac, so pgrep and pkill do not work. Start and stop it in one command: `your-server & pid=$!`, then your checks, then `kill $pid`. Anything still running stops when the command ends.'
  const denied = stderr
    .split('\n')
    .filter((line) => /\b(?:EPERM|EACCES|operation not permitted|permission denied)\b/i.test(line))
  if (!denied.length) return ''
  const prefix = '. The command ran and reported a permission error. '
  if (denied.some((line) => /\blisten\b/i.test(line) && /\.sock\b/.test(line)))
    return (
      prefix +
      'A command that may write the workspace can listen on a socket file there or in $TMPDIR, but not in a Git folder or anywhere else. ' +
      'Move the socket there, or report the socket test as unverified.'
    )
  if (
    denied.some(
      (line) => /\b(?:connect|connection|dial)\b/i.test(line) && /\.sock\b|\bunix\b|\bon socket\b/i.test(line),
    )
  )
    return (
      prefix +
      'Commands in the sandbox reach socket files only in their own workspace and work directory. Use the service on a localhost port, or start your own copy on one. ' +
      'Otherwise use computer.terminal if this assignment has it, or report that step as blocked.'
    )
  if (denied.some((line) => /(?:^|[\\/])\.npmrc\b/.test(line)))
    return (
      prefix +
      'Use a credential-free fixture with installed dependencies, or report the install as blocked. Do not copy the registry config.'
    )
  if (denied.some((line) => /\bElectron(?:\.app)?\b/i.test(line)))
    return (
      prefix +
      'For a supported UI preview, use desktop.verify if offered. Report any interaction it cannot check as unverified.'
    )
  if (denied.some((line) => /\b(?:simctl|xcrun)\b/i.test(line)))
    return prefix + 'Use an already authorized Simulator runner for a device check, or report that check as unverified.'
  return (
    prefix +
    'Check which operation failed in stderr. Report that step as blocked if the assignment has no authorized route; the exit code is not a missing tool grant.'
  )
}
