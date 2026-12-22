import assert from 'node:assert/strict'
import { packHistoryPage, packSnapshotReply, packSyncDelta } from '../../runtime/pack-snapshot.ts'

const contracts = { snapshot: packSnapshotReply, sync: packSyncDelta, history: packHistoryPage }

export function snapshotContractErrors(action: string, result: unknown): string[] {
  if (!Object.hasOwn(contracts, action)) return []
  if (result && typeof result === 'object' && 'unchanged' in result) return []
  const parsed = contracts[action as keyof typeof contracts].safeParse(JSON.parse(JSON.stringify(result)))
  return parsed.success ? [] : parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`)
}

export function assertSnapshotContract(action: string, result: unknown) {
  assert.deepEqual(snapshotContractErrors(action, result), [], 'Update runtime/pack-snapshot.ts to match what the runtime sends.')
}
