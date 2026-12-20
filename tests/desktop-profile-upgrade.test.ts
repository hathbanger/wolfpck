import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { compileFunction } from 'node:vm'

const entry = new URL('../desktop/main.cjs', import.meta.url)
const loadMain = compileFunction(readFileSync(entry, 'utf8'), ['require', 'process', '__dirname'])
const requireMain = createRequire(entry)
const canonical = 'app.wolfpck.wolfpack'
const legacy = 'local.wolfpack.desktop'
const key = 'WolfpackProfilePath'
const stopAfterProfileSelection = Symbol('stop before opening the profile database')

type Options = {
  bundle?: string
  saved?: 'chosen' | 'unavailable'
  legacyValue?: 'directory' | 'missing' | 'relative'
  explicit?: boolean
  bundled?: boolean
  platform?: string
  nativePlist?: boolean
}

function launch(t: TestContext, options: Options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-profile-upgrade-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const contents = join(root, 'Wolfpack.app', 'Contents')
  const resourcesPath = join(contents, 'Resources')
  const preferences = join(root, 'Library', 'Preferences')
  mkdirSync(resourcesPath, { recursive: true })
  mkdirSync(preferences, { recursive: true })
  const existing = join(root, 'Saved Pack & friends ')
  const unavailable = join(root, 'Unavailable Pack')
  const explicit = join(root, 'Explicit Pack')
  const chosen = join(root, 'Canonical Pack')
  const defaultProfile = join(root, 'wolfpack-desktop')
  for (const dir of [existing, explicit, chosen]) mkdirSync(dir)
  const legacyValue = options.legacyValue === 'relative' ? 'Saved Pack' : options.legacyValue === 'missing' ? unavailable : existing
  const values = new Map<string, { name: string; value: string }>()
  function writePlist(file: string, name: string, value: string) {
    values.set(file, { name, value })
    writeFileSync(file, `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>${name}</key><string>${value.replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</string></dict></plist>\n`)
  }
  writePlist(join(contents, 'Info.plist'), 'CFBundleIdentifier', options.bundle ?? canonical)
  if (options.legacyValue) writePlist(join(preferences, legacy + '.plist'), key, legacyValue)
  writePlist(join(preferences, legacy + '.dev.plist'), key, unavailable)

  const reads: string[] = []
  const writes: unknown[][] = []
  let profile = defaultProfile, exitCode: number | undefined, error = ''
  const electron = {
    app: {
      // A locally assembled canonical bundle can report isPackaged=false.
      isPackaged: false,
      getAppPath: () => join(resourcesPath, options.bundled === false ? 'unbundled' : 'app'),
      getPath: (name: string) => name === 'home' ? root : profile,
      setPath: (_name: string, value: string) => { profile = value },
      setName() {},
      requestSingleInstanceLock: () => true,
      exit: (code: number) => { exitCode = code },
    },
    dialog: { showErrorBox: (title: string) => { error = title } },
    protocol: { registerSchemesAsPrivileged() {} },
    systemPreferences: {
      getUserDefault: () => options.saved === 'chosen' ? chosen : options.saved === 'unavailable' ? unavailable : '',
      setUserDefault: (...args: unknown[]) => { writes.push(args) },
    },
  }
  try {
    loadMain((id: string) => {
      if (id === 'electron') return electron
      if (id === './profile-preferences.cjs') throw stopAfterProfileSelection
      if (id === './vault.cjs') return { vaultWindows() {} }
      if (id.startsWith('.')) return {}
      if (id !== 'node:child_process') return requireMain(id)
      return { ...requireMain(id), execFileSync: (program: string, args: string[], settings: { encoding: 'utf8' }) => {
        const file = args.at(-1)!
        reads.push(relative(root, file))
        if (options.nativePlist) return execFileSync(program, args, settings)
        const entry = values.get(file)
        if (program !== '/usr/bin/plutil' || !entry || args[1] !== entry.name) throw Error('Preference not found')
        return entry.value
      } }
    }, { env: options.explicit ? { WOLFPACK_PROFILE: explicit } : {}, platform: options.platform ?? 'darwin', resourcesPath, umask() {} }, dirname(fileURLToPath(entry)))
  } catch (caught) {
    if (caught !== stopAfterProfileSelection) throw caught
  }
  return { profile, existing, explicit, chosen, defaultProfile, reads, writes, exitCode, error }
}

function assertMigration(t: TestContext, nativePlist = false) {
  const result = launch(t, { legacyValue: 'directory', nativePlist })
  assert.equal(result.profile, result.existing)
  assert.deepEqual(result.reads, [join('Wolfpack.app', 'Contents', 'Info.plist'), join('Library', 'Preferences', legacy + '.plist')])
  assert.deepEqual(result.writes, [[key, 'string', result.existing]])
  assert.equal(result.exitCode, undefined)
}

test('canonical packaged startup reuses and saves the legacy profile', t => assertMigration(t))

// Spawn the system parser on macOS CI; the isolated PR runner disallows external commands.
test('macOS can read the disposable bundle and preference plists during startup', {
  skip: process.platform !== 'darwin' || process.env.GITHUB_ACTIONS !== 'true',
}, t => assertMigration(t, true))

test('explicit and canonical profile choices each take priority over legacy', t => {
  const explicit = launch(t, { legacyValue: 'directory', saved: 'unavailable', explicit: true })
  assert.equal(explicit.profile, explicit.explicit)
  assert.deepEqual(explicit.reads, [])
  assert.deepEqual(explicit.writes, [])
  const canonical = launch(t, { legacyValue: 'directory', saved: 'chosen' })
  assert.equal(canonical.profile, canonical.chosen)
  assert.deepEqual(canonical.reads, [])
  assert.deepEqual(canonical.writes, [])
})

test('unavailable saved paths stop startup without persisting a replacement', t => {
  for (const options of [{ legacyValue: 'missing' }, { legacyValue: 'relative' }, { legacyValue: 'directory', saved: 'unavailable' }] as const) {
    const result = launch(t, options)
    assert.equal(result.exitCode, 1)
    assert.equal(result.error, 'Wolfpack could not open your profile')
    assert.deepEqual(result.writes, [])
  }
})

test('no saved legacy choice, unrelated bundle, unbundled and non-Mac launches keep their default', t => {
  for (const options of [{}, { bundle: legacy + '.dev', legacyValue: 'directory' }, { bundled: false, legacyValue: 'directory' }, { platform: 'linux', legacyValue: 'directory' }] as const) {
    const result = launch(t, options)
    assert.equal(result.profile, result.defaultProfile)
    assert.equal(result.exitCode, undefined)
    assert.deepEqual(result.writes, [])
  }
})
