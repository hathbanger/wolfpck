import type { ToolHandler } from './index.ts'
import { digest as hashCodingInput, homeSource } from '../coding/local.ts'
import { storedWorkspace } from '../../pack-config.ts'
import { randomUUID } from 'node:crypto'
import { deny, KitError, type Row } from '../contracts.ts'
import { getSource } from '../sources.ts'
import { verify } from '../browser.ts'
import { access, rememberHealth, type InvokeState } from '../host.ts'

export async function fallbackTool(inv: InvokeState): Promise<void> {
  const t = inv.tool
  const evidence: { id: string; kind: string; bytes: Buffer }[] = []
  let browserSource: Row | undefined
  try {
    access(inv.p, inv.c, 'source.read')
    browserSource = homeSource(inv.p, inv.c)
  } catch (e) {
    if (inv.a.spec || !(e instanceof KitError)) throw e
  }
  const receiptScope = [inv.c.member, inv.c.session, inv.c.root]
  const destination = (path: string) =>
    hashCodingInput(JSON.stringify([inv.settings.origin, storedWorkspace(inv.p).homebase, path]))
  const saveDestinations = (paths: string[]) => {
    if (!inv.browserReceipt) return
    for (const path of paths)
      inv.p.run(
        'insert or ignore into kit_browser_targets values(?,?,?,?,?)',
        ...receiptScope,
        inv.browserReceipt,
        destination(path),
      )
  }
  if (inv.a.steps?.length || inv.a.spec) {
    const fingerprint = hashCodingInput(
      JSON.stringify([inv.settings.origin, inv.settings.interactions, storedWorkspace(inv.p).homebase, inv.a]),
    )
    const prior = inv.p.rows(
      "select token from kit_receipts where member=? and session=? and root=? and (token=? or (kind='browser.verify' and fingerprint=? and result in ('unknown','running')))",
      ...receiptScope,
      inv.token ?? inv.key,
      fingerprint,
    )[0]
    if (prior)
      throw new KitError(
        'conflict',
        'This preview action already has a receipt. Inspect the destination with a read-only verification before starting another attempt.',
      )
    const receipt = inv.token ?? inv.key
    inv.browserReceipt = receipt
    inv.p.tx(() => {
      inv.p.run(
        "insert into kit_receipts values(?,?,?,?,?,'browser.verify','running')",
        ...receiptScope,
        receipt,
        fingerprint,
      )
      if (inv.a.path) saveDestinations([inv.a.path])
    })
  }
  const browser = await verify(
    inv.p,
    inv.c,
    inv.a,
    inv.signal,
    (kind, bytes) => {
      if (bytes.length > 2000000) throw new KitError('limited', 'Browser evidence exceeded 2 MB.')
      const id = randomUUID()
      evidence.push({ id, kind, bytes })
      return id
    },
    browserSource,
    saveDestinations,
  )
  access(inv.p, inv.c, t)
  inv.signal.throwIfAborted()
  if (browserSource) {
    access(inv.p, inv.c, 'source.read')
    if (homeSource(inv.p, inv.c).id !== browserSource.id) deny()
    inv.projectResources.add('source.read')
    inv.projectResources.add(browserSource.id)
  }
  if (
    !inv.browserReceipt &&
    inv.a.path &&
    browser.data.status != null &&
    browser.data.status >= 200 &&
    browser.data.status < 300
  )
    inv.inspectedDestination = destination(inv.a.path)
  inv.p.tx(() => {
    for (const e of evidence)
      inv.p.run(
        'insert into kit_evidence values(?,?,?,?,?,?,?)',
        e.id,
        inv.key,
        inv.c.member,
        inv.c.session,
        e.kind,
        e.bytes,
        Date.now() + inv.settings.retention * 86400000,
      )
  })
  if ('verification' in browser.data) {
    access(inv.p, inv.c, 'source.read')
    getSource(inv.p, inv.c, browser.data.verification.source, true)
    inv.projectResources.add(browser.data.verification.source)
  }
  rememberHealth(
    inv.p,
    'browser.verify',
    'ready',
    'Verified the approved local preview.',
    browser.data.version,
    browser.data.executable,
    true,
  )
  inv.result.data = browser.data
  inv.result.artifacts = browser.artifacts
  inv.result.summary =
    'Preview HTTP ' +
    (browser.data.status ?? 'unknown') +
    ' · ' +
    browser.data.trace.filter((e) => /error|failed/i.test(e.event)).length +
    ' errors or failed requests'
  if ('verification' in browser.data) {
    inv.result.summary = browser.data.outline + ' · ' + browser.data.verification.test
    if (!browser.data.verification.passed) inv.result.outcome = 'failed'
  }
}

export const browserHandlers = {
  'browser.verify': fallbackTool,
} satisfies Record<string, ToolHandler>
