// Says why an isolated git command failed. A merge conflict never reaches this message:
// the caller reads the unmerged files and names them itself.
import { KitError, scrub } from './contracts.ts'

/** Git could not find or read an object in the repository it worked in. What a remote says about itself does not count. */
export const namesUnreadableObject = (error: unknown) =>
  String((error as { stderr?: string })?.stderr ?? '')
    .split('\n')
    .some(
      (line) =>
        /^(?:fatal|error): /.test(line) &&
        /unable to read (?:tree|blob|sha1 file|[0-9a-f]{40})|missing (?:object|blob|tree|commit)|bad (?:object|tree object)|could not parse (?:object|commit)|object .* is corrupt|does not match index|inflate|packed object .* corrupt|unable to unpack|failed to read object|unable to (?:open|find) .*object|packfile .* (?:cannot|is far too short|is truncated|invalid)/i.test(
          line,
        ),
    )

export function gitFailure(command: string, error: unknown, hide: string[] = []) {
  const failure = error as { killed?: boolean; code?: number | string; stderr?: string }
  const retry = ' Re-read the current PR before retrying.'
  const prefix = 'Isolated git ' + command
  if (failure.killed) return new KitError('failed', prefix + ' timed out.' + retry)
  const stderr = String(failure.stderr ?? '')
  const clean = (text: string) => scrub(hide.filter(Boolean).reduce((out, path) => out.replaceAll(path, '.'), text))
  const merge = command === 'merge' ? ' This is not a merge conflict.' : ''
  const fail = (why: string) => new KitError('failed', prefix + ' failed.' + merge + ' ' + why)
  if (/would be overwritten by/.test(stderr)) {
    const files = stderr
      .split('\n')
      .filter((line) => line.startsWith('\t'))
      .map((line) => line.trim())
    return fail(
      'The fresh checkout already differs from its commit in ' +
        clean(JSON.stringify(files.slice(0, 20))) +
        '. Look for paths that differ only by letter case, or line-ending attributes, and fix them on the branch.',
    )
  }
  if (/from promisor remote|unable to read (?:tree|blob|sha1 file)/i.test(stderr))
    return fail('GitHub did not supply a file object the command needed.' + retry)
  if (/No space left on device/.test(stderr))
    return new KitError('setup_required', prefix + ' failed. The Mac has no free disk space.')
  const line = stderr.split('\n').find((text) => /^(?:fatal|error): /.test(text))
  const reason = line ? clean(line).slice(0, 240) : 'Exit ' + (failure.code ?? 'unknown') + '.'
  return fail(reason + retry)
}
