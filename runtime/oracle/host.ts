import type { Pack } from '../store.ts'

const hosts = new WeakMap<Pack, Pack>()

export const belongsTo = (store: Pack, host: Pack) => void hosts.set(store, host)

/** The Pack an Oracle's store belongs to. Nothing for a Pack's own database. */
export const oracleHost = (store: Pack) => hosts.get(store)
