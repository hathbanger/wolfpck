// Commands that can start a browser. Reading a saved log with cat or rg is not a launch.
const launchers = /^(?:node|npm|npx|pnpm|yarn|bun|bunx|playwright|pytest|python[\d.]*|make|sh|bash|zsh)$/

// In the macOS command sandbox WebKit launches, then exits before its first page. Playwright does not name the engine there.
const closedAtOnce = /browser\.new(?:Page|Context)(?=: Target page, context or browser has been closed)/

/**
 * Recognizes a browser that never opened a page in a command's output, whatever its exit code:
 * a script that catches the error and exits 0 has not checked anything.
 */
export function webkitBlocker(command: string, output: string) {
  if (!launchers.test(command)) return
  const closed = closedAtOnce.exec(output)?.[0]
  if (closed)
    return {
      step: closed,
      reason: 'The browser closed before its first page opened',
      summary: `Browser check unverified: the browser closed before its first page opened (${closed}) in this command environment.`,
      note: 'Report this check as unverified, not passed, and name this reason. No page was checked. WebKit is known to close this way in the macOS command sandbox and can still work when run directly on the Mac.',
    }
  const step = /browserType\.launch\w*(?=:)/i.exec(output)?.[0]
  if (!step || !/[\\/]webkit[-_][\w.-]*[\\/](?:pw_run\.sh|Playwright\.exe)/i.test(output)) return
  const reason = /Executable doesn't exist at [^\n]*[\\/]webkit[-_]/i.test(output)
    ? 'Playwright WebKit is not installed'
    : 'WebKit did not start'
  return {
    step,
    reason,
    summary: 'WebKit check unverified: ' + reason + ' (' + step + ') in this command environment.',
    note: 'Report this check as unverified, not passed, and name this reason. Safari behaviour was not checked, and the result outside this command environment may differ.',
  }
}
