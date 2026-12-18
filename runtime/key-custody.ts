import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { secretStore, type SecretStore } from './secrets.ts'

// The platform's protected storage that older desktop versions sealed secrets with: Electron safeStorage, or a fake in tests.
export type Protector = { decrypt(sealed: Buffer): string }

const uuid = (s: string) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(s)

// Reseal secrets that earlier desktop versions kept under <profile>/secure. Originals stay in place.
// The master key and protected storage are only touched when a secret still needs moving.
export function migrateLegacySecrets(from: string, to: string, key: () => Buffer, protector: Protector) {
  const result = { moved: 0, kept: 0, skipped: [] as string[] }
  if (!existsSync(from)) return result
  let store: SecretStore | undefined
  for (const pack of readdirSync(from).filter(uuid))
    for (const ref of readdirSync(join(from, pack)).filter(uuid)) {
      if (existsSync(join(to, pack, ref))) {
        result.kept++
        continue
      }
      try {
        const { value, ...metadata } = JSON.parse(protector.decrypt(readFileSync(join(from, pack, ref))))
        if (metadata.pack !== pack || metadata.ref !== ref) throw Error('Record does not match its location')
        ;(store ??= secretStore(to, key())).seal(metadata, value)
        result.moved++
      } catch {
        result.skipped.push(pack + '/' + ref)
      }
    }
  return result
}
