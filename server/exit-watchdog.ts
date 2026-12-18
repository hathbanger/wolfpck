// This process has its own event loop and filesystem workers.
const parent = Number(process.argv[2])
const deadline = performance.now() + 2000
const timer = setInterval(() => {
  // The parent PID changes as soon as the daemon exits. Never target a
  // process that has since reused the daemon's PID.
  if (process.ppid !== parent) {
    clearInterval(timer)
    return
  }
  if (performance.now() < deadline) return
  clearInterval(timer)
  console.log(JSON.stringify({ at: new Date().toISOString(), event: 'shutdown.exit_timeout', pid: parent }))
  if (process.ppid === parent) {
    try { process.kill(parent, 'SIGKILL') }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error }
  }
}, 50)

export {}
