import { sideHolding } from './side-holds.ts'
import type { Pack } from './store.ts'
import type { Principal } from './toolkit/contracts.ts'

/** The side session that holds a pull request may do what the repair job on its watch may do, on the same conditions. */
export function sideRepair(p: Pack, c: Principal, url: string) {
  const side = c.side === 'side' ? sideHolding(p, url) : undefined
  if (side?.thread !== c.session) return
  return p.rows(
    `select w.id watch,t.id task,w.url from github_watches w join segments s on s.id=? join tasks t on t.id=s.task and t.state='running'
      where w.url=? collate nocase and w.status='watching'`,
    c.run,
    url,
  )[0] as { watch: string; task: string; url: string } | undefined
}
