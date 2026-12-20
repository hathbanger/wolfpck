import cluster from 'node:cluster'

export const supervising = (env: NodeJS.ProcessEnv = process.env, primary = cluster.isPrimary, desktop = !!process.send) =>
  primary && !desktop && env.WOLFPACK_SUPERVISE !== '0' &&
  (env.WOLFPACK_SUPERVISE === '1' || env.XPC_SERVICE_NAME === 'com.wolfpack.wolfpackd')

if (import.meta.main) {
  if (supervising() && !process.argv.includes('--help')) (await import('./supervisor.ts')).supervise()
  else await (await import('./daemon.ts')).runDaemon()
}
