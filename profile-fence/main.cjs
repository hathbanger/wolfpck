process.umask(0o077)
const { app, safeStorage } = require('electron')

// All source reads happen in the lock holder itself, not its parent CLI.
async function run() {
  const [profile, root, sessionData] = JSON.parse(process.env.WOLFPACK_PROFILE_IMPORT)
  app.setName('Wolfpack')
  app.setPath('userData', profile)
  app.setPath('sessionData', sessionData)
  if (!app.requestSingleInstanceLock()) {
    console.error('The desktop owns this profile. Quit Wolfpack before importing.')
    return 1
  }
  try {
    const [{ importProfile }, { masterKey }] = await Promise.all([import('../server/profile-import.ts'), import('../runtime/master-key.ts')])
    await app.whenReady()
    const legacy = safeStorage.isEncryptionAvailable() ? { key: () => masterKey(), protector: { decrypt: (sealed) => safeStorage.decryptString(sealed) } } : undefined
    const { packs, preferences, secrets } = importProfile(profile, root, legacy)
    console.log(`Imported ${packs} Pack(s); preferences ${preferences ? 'imported' : 'unchanged'}.`)
    console.log(`Secrets: ${secrets.moved} moved, ${secrets.kept} already on the server, ${secrets.failed.length} failed.`)
    for (const id of secrets.failed) console.log(`  could not move ${id}`)
    return secrets.failed.length ? 2 : 0
  } finally {
    app.releaseSingleInstanceLock()
  }
}

run().then((status) => app.exit(status), (error) => {
  console.error(error.message)
  app.exit(1)
})
