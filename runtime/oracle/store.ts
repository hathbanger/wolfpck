import { existsSync, readdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../migrations.ts'
import { digest, Pack } from '../store.ts'
import { oracleMigrations } from './schema.ts'

/**
 * An Oracle keeps its chats and map in a database of its own, beside the Packs folder. Any wolf can run
 * SQL on its Pack's database, and much of Wolfpack lists every Pack it knows. Neither can reach a store that
 * is in no Pack's database and in no list of Packs, so only code that asks for an Oracle by name finds one.
 */
export type OracleStores = Map<Pack, Pack>

export const oracleBase = (host: Pack) => {
  const packs = dirname(host.dir)
  return join(basename(packs) === 'packs' ? dirname(packs) : packs, 'oracles')
}

/** Caches and locks go by Pack id, so a store has its own. It follows from the Pack's, so no link can be lost. */
export function oracleId(host: { id: string }) {
  const h = digest('oracle:' + host.id)
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
}

export const hasOracle = (host: Pack) => existsSync(join(oracleBase(host), oracleId(host), 'state.sqlite'))

const hosts = new WeakMap<Pack, Pack>()

/** The Pack an Oracle's store belongs to. Nothing for a Pack's own database. */
export const oracleHost = (store: Pack) => hosts.get(store)

/** Opening a store also brings its tables up to date, as it does for a Pack. */
export function openOracle(host: Pack, name?: string) {
  const store = new Pack(oracleBase(host), oracleId(host), name)
  applyMigrations(store, oracleMigrations)
  hosts.set(store, host)
  return store
}

/** Opens the Oracles that are switched on. One that will not open is reported and left alone: its Pack still starts. */
export function openOracles(
  packs: Iterable<Pack>,
  report: (host: Pack, error: unknown) => void,
  open: (host: Pack) => Pack = openOracle,
): OracleStores {
  const stores: OracleStores = new Map()
  for (const host of packs) {
    if (!hasOracle(host)) continue
    try {
      const store = open(host)
      if (store.rows('select 1 from oracle where is_on=1').length) stores.set(host, store)
      else store.db.close()
    } catch (error) {
      report(host, error)
    }
  }
  return stores
}

/**
 * Oracles whose Pack is no longer in the Packs folder. Wolfpack never opens or deletes one. It says where it
 * is, and the Oracle works again once its Pack is back.
 */
export function strayOracles(root: string) {
  const base = join(root, 'oracles')
  if (!existsSync(base)) return []
  const packs = join(root, 'packs')
  const known = new Set(
    (existsSync(packs) ? readdirSync(packs) : [])
      .filter((id) => existsSync(join(packs, id, 'state.sqlite')))
      .map((id) => oracleId({ id })),
  )
  return readdirSync(base)
    .filter((id) => !known.has(id) && existsSync(join(base, id, 'state.sqlite')))
    .map((id) => {
      const path = join(base, id)
      try {
        const db = new DatabaseSync(join(path, 'state.sqlite'), { readOnly: true })
        try {
          return { path, pack: String(db.prepare('select name from pack').get()?.name ?? '') }
        } finally {
          db.close()
        }
      } catch {
        // Still worth reporting when its file cannot be read.
        return { path, pack: '' }
      }
    })
}
