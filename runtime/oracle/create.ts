import { setSideSessions } from '../side-sessions.ts'
import type { Pack } from '../store.ts'
import { hasOracle, openOracle } from './store.ts'

export const oracleRow = (store: Pack) =>
  store.rows('select member,thread,review,created from oracle')[0] as
    { member: string; thread: string; review: number; created: number } | undefined

export const setOracleOn = (store: Pack, on: boolean) => store.run('update oracle set is_on=?', Number(on))

/** Makes a Pack's Oracle, or finishes making one that was cut off. One Pack has one. */
export function createOracle(host: Pack, name: string, binding: Parameters<Pack['agent']>[3]): Pack {
  const store = openOracle(host, hasOracle(host) ? undefined : host.one('select name from pack').name)
  try {
    if (!oracleRow(store)) {
      const member = store.rows('select id from active_agents')[0]?.id
      const thread = member
        ? store.one('select id from threads where owner=? order by rowid', member).id
        : store.agent(name, 'Oracle', 'O', binding)
      store.run(
        'insert into oracle(one,member,thread,created) values(1,?,?,?)',
        store.one('select owner from threads where id=?', thread).owner,
        thread,
        Date.now(),
      )
    }
    setOracleOn(store, true)
    setSideSessions(store, true)
    return store
  } catch (error) {
    store.db.close()
    throw error
  }
}
