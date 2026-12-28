// The commands end by waiting on a promise that never settles (see finish() in ctl-commands.ts).
// Node reports that as an error when the entry file awaits it, so this import is not awaited.
void import('./ctl-commands.ts')

export {}
