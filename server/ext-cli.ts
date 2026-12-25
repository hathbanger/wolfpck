import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createInterface } from 'node:readline/promises'
import {
  formatInspection, installExtension, listExtensions, packExtension, removeExtension, saveSettings,
  scaffoldExtension, setPackEnabled, setServerEnabled, updateExtension, type Inspection,
} from '../runtime/extensions/install.ts'
import { readInstalled, versionDir } from '../runtime/extensions/installed.ts'
import { extensionIdPattern, readManifest } from '../runtime/extensions/manifest.ts'
import { addRegistry, readCatalog, registries, removeRegistry, resolvePlugin } from '../runtime/extensions/catalog.ts'
import { importExtension, setPackExtension } from '../runtime/extensions/registry.ts'
import { Pack } from '../runtime/store.ts'

type Flags = { yes?: boolean; sha256?: string; force?: boolean; pack?: string; all?: boolean; purge?: boolean; out?: string; dir?: string; json?: boolean }

const usage = 'Usage: wolfpackctl ext <catalog|install|list|enable|disable|update|remove|settings|registry|pack|new|test> …'

async function ask(question: string) {
  if (!process.stdin.isTTY) throw Error('Confirmation needed. Re-run with --yes to accept.')
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  try { return /^y(?:es)?$/i.test((await rl.question(question)).trim()) } finally { rl.close() }
}

const confirmWith = (flags: Flags) => async (i: Inspection) => {
  console.log(formatInspection(i))
  return flags.yes || ask('Install this extension? [y/N] ')
}

function one(args: string[], name: string) {
  if (args.length !== 1) throw Error(`Usage: wolfpackctl ext ${name} <${name === 'pack' || name === 'test' ? 'folder' : name === 'install' ? 'id|source' : 'id'}>`)
  return args[0]
}

async function preflightExtension(folder: string) {
  const ext = await importExtension(folder, { others: [] })
  const migrations = ext.definition.migrations ?? []
  if (migrations.length) {
    const temp = mkdtempSync(join(tmpdir(), 'wolfpack-ext-test-'))
    let pack: Pack | undefined
    try {
      pack = new Pack(temp, randomUUID(), 'ext-test')
      setPackExtension(pack, ext.manifest.id, true)
      pack.tx(() => {
        for (const m of migrations) {
          try {
            pack!.db.exec(m.sql)
            pack!.run('insert into ext_migrations(extension,id,at) values(?,?,?)', ext.manifest.id, m.id, Date.now())
          } catch (error) {
            throw Error(`Extension ${ext.manifest.id} migration ${m.id} failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
          }
        }
      })
    } finally {
      pack?.db.close()
      rmSync(temp, { recursive: true, force: true })
    }
  }
  const tools = Object.keys(ext.definition.tools ?? {}).length
  console.log(`Validated ${ext.manifest.id} ${ext.manifest.version} (${tools} ${tools === 1 ? 'tool' : 'tools'}, ${migrations.length} ${migrations.length === 1 ? 'migration' : 'migrations'}).`)
}

export async function runExtensionCommand(root: string, argv: string[], flags: Flags): Promise<number> {
  const [sub, ...args] = argv
  if (flags.json && sub !== 'list' && sub !== 'catalog' && sub !== 'registry') throw Error('--json is supported by ext list, ext catalog and ext registry.')
  switch (sub) {
    case 'catalog': {
      const { plugins, failures } = await readCatalog(root)
      if (flags.json) { console.log(JSON.stringify({ plugins: plugins.map(({ readme, ...p }) => p), failures })); return 0 }
      for (const f of failures) console.error(`Could not read ${f}`)
      if (!plugins.length) { console.log('No plugins in your catalogs.'); return failures.length ? 1 : 0 }
      for (const p of plugins)
        console.log(`${p.id}\t${p.version}\t${p.installed ? p.update ? `installed ${p.installed}, update available` : 'installed' : 'available'}\t${p.tagline ?? p.description}`)
      console.log('\nInstall one with: wolfpackctl ext install <id>')
      return 0
    }
    case 'registry': {
      const [action, location] = args
      if (action === 'add' && location) { console.log(`Added catalog ${addRegistry(root, location)}.`); return 0 }
      if (action === 'remove' && location) { removeRegistry(root, location); console.log(`Removed catalog ${location}.`); return 0 }
      if (action === undefined || action === 'list') {
        const list = registries(root)
        console.log(flags.json ? JSON.stringify(list) : list.join('\n'))
        return 0
      }
      throw Error('Usage: wolfpackctl ext registry [list|add <url|file>|remove <url|file>]')
    }
    case 'install': {
      let target = one(args, 'install'), pinned = flags.sha256
      if (extensionIdPattern.test(target) && !existsSync(join(target, 'wolfpack-extension.json'))) {
        const plugin = await resolvePlugin(root, target)
        if (pinned && pinned !== plugin.sha256) throw Error(`The catalog lists ${plugin.id} ${plugin.version} as ${plugin.sha256}, not ${pinned}. Nothing changed.`)
        console.log(`${plugin.name} ${plugin.version} from ${plugin.registry}`)
        target = plugin.source
        pinned = plugin.sha256
      }
      const result = await installExtension(root, target, { confirm: confirmWith(flags), sha256: pinned, force: flags.force })
      const r = result.record
      console.log(result.changed ? `Installed ${r.id} ${r.version} (${r.sha256}).` : `${r.id} ${r.version} is already installed (${r.sha256}).`)
      if (result.changed) console.log(`Enable it for a Pack with: wolfpackctl ext enable ${r.id} --pack <uuid>, or --all.`)
      return 0
    }
    case 'list': {
      const rows = listExtensions(root)
      if (flags.json) { console.log(JSON.stringify(rows)); return 0 }
      if (!rows.length) { console.log('No extensions installed.'); return 0 }
      for (const r of rows)
        console.log(`${r.id}\t${r.version}\t${r.enabled ? r.allPacks ? 'on (all Packs)' : 'on' : 'off'}\t${r.packs.length} Packs\t${r.source}`)
      return 0
    }
    case 'enable':
    case 'disable': {
      const id = one(args, sub)
      const on = sub === 'enable'
      if (flags.pack && flags.all) throw Error('Use --pack or --all, not both.')
      if (flags.pack) setPackEnabled(root, id, flags.pack, on)
      else if (flags.all) setServerEnabled(root, id, on ? true : readInstalled(root)[id]?.enabled ?? false, on)
      else setServerEnabled(root, id, on)
      console.log(`${on ? 'Enabled' : 'Disabled'} ${id}${flags.pack ? ` for Pack ${flags.pack}` : flags.all ? ' for every Pack' : ' on this server'}.`)
      if (flags.pack && on && !readInstalled(root)[id]?.enabled)
        console.log(`Note: ${id} is disabled server-wide; run "wolfpackctl ext enable ${id}" when ready to activate it.`)
      return 0
    }
    case 'update': {
      const id = one(args, 'update')
      const latest = (await readCatalog(root)).plugins.find(p => p.id === id)
      if (latest) console.log(`${latest.name} ${latest.version} from ${latest.registry}`)
      const result = await updateExtension(root, id, { confirm: confirmWith(flags), ...(latest ? { latest } : {}) })
      console.log(result.changed ? `Updated ${result.record.id} to ${result.record.version}.` : `${result.record.id} ${result.record.version} is current.`)
      return 0
    }
    case 'remove': {
      const r = await removeExtension(root, one(args, 'remove'), { purge: flags.purge })
      console.log(`Removed ${r.id} ${r.version}${flags.purge ? ' and purged its Pack data' : ''}.`)
      return 0
    }
    case 'settings': {
      const [id, ...pairs] = args
      if (!id || !pairs.length) throw Error('Usage: wolfpackctl ext settings <id> key=value...')
      const record = readInstalled(root)[id]
      if (!record) throw Error(`Extension ${id} is not installed.`)
      const manifest = readManifest(versionDir(root, record.id, record.version))
      const values: Record<string, string | number | boolean> = {}
      for (const pair of pairs) {
        const at = pair.indexOf('=')
        if (at < 1) throw Error(`Use key=value, not ${pair}.`)
        const key = pair.slice(0, at), raw = pair.slice(at + 1), type = manifest.settings[key]?.type
        if (!type) throw Error(`${id} has no setting ${key}.`)
        if (type === 'boolean' && !/^(?:true|false)$/.test(raw)) throw Error(`${key} must be true or false.`)
        if (type === 'number' && !Number.isFinite(Number(raw))) throw Error(`${key} must be a number.`)
        values[key] = type === 'boolean' ? raw === 'true' : type === 'number' ? Number(raw) : raw
      }
      const saved = saveSettings(root, id, values)
      for (const [key, value] of Object.entries(saved)) console.log(`${key}=${manifest.settings[key]?.secret ? '••••' : value}`)
      return 0
    }
    case 'pack': {
      const out = packExtension(one(args, 'pack'), flags.out ? resolve(flags.out) : process.cwd())
      console.log(`${out.archive}\nsha256 ${out.sha256}\ntree   ${out.tree}`)
      return 0
    }
    case 'new': {
      const dir = scaffoldExtension(one(args, 'new'), flags.dir ? resolve(flags.dir) : process.cwd())
      console.log(`Created ${dir}. Test it with: wolfpackctl ext test ${dir}`)
      return 0
    }
    case 'test': {
      const folder = resolve(one(args, 'test'))
      await preflightExtension(folder)
      const tests = join(folder, 'test')
      const files = existsSync(tests) ? readdirSync(tests).filter(f => f.endsWith('.test.ts') || f.endsWith('.test.mjs')).map(f => join(tests, f)) : []
      if (!files.length) throw Error(`No tests in ${tests}.`)
      const register = join(import.meta.dirname, '../runtime/extensions/register.ts')
      const env = { ...process.env }
      delete env.NODE_TEST_CONTEXT
      delete env.NODE_TEST_WORKER_ID
      const run = spawnSync(process.execPath, ['--import', pathToFileURL(register).href, '--test', ...files], { stdio: 'inherit', env })
      return run.status ?? 1
    }
  }
  throw Error(usage)
}
