import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export type SecretMetadata = { pack: string; ref: string; scope: string; member: string } & Record<string, unknown>
export type SecretRecord = SecretMetadata & { value: string }
export type SecretStore = ReturnType<typeof secretStore>

export const xAccountSecretScopes = ['account.x.password', 'account.x.chat-pin'] as const
export function isXAccountSecret(scope: string) {
  return (xAccountSecretScopes as readonly string[]).includes(scope)
}


const uuid = (s: unknown) => typeof s === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(s)
const version = 1

export function secretStore(root: string, masterKey: Buffer) {
  if (masterKey.length !== 32) throw Error('Master key must be 32 bytes')
  const key = Buffer.from(masterKey)
  function sealedPath(pack: string, ref: string) {
    if (!uuid(pack) || !uuid(ref)) throw Error('Invalid secret reference')
    const dir = join(root, pack)
    mkdirSync(dir, { mode: 0o700, recursive: true })
    return join(dir, ref)
  }
  const bound = (pack: string, ref: string) => Buffer.from(pack.toLowerCase() + '/' + ref.toLowerCase())
  return {
    has: (pack: string, ref: string) => existsSync(sealedPath(pack, ref)),
    seal(metadata: SecretMetadata, value: string) {
      if (typeof value !== 'string' || !value || Buffer.byteLength(value) > 65536) throw Error('Enter a value up to 64 KiB')
      const file = sealedPath(metadata.pack, metadata.ref)
      if (existsSync(file)) return false
      const nonce = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, nonce)
      cipher.setAAD(bound(metadata.pack, metadata.ref))
      const body = Buffer.concat([cipher.update(JSON.stringify({ ...metadata, value }), 'utf8'), cipher.final()])
      const tmp = file + '.' + randomUUID()
      writeFileSync(tmp, Buffer.concat([Buffer.from([version]), nonce, cipher.getAuthTag(), body]), { flag: 'wx', mode: 0o600 })
      try {
        linkSync(tmp, file)
      } catch (e: any) {
        if (e?.code !== 'EEXIST') throw e
        return false
      } finally {
        unlinkSync(tmp)
      }
      return true
    },
    open(a: { pack: string; ref: string; member: string }, scope: string): SecretRecord {
      const file = sealedPath(a.pack, a.ref)
      let record: SecretRecord
      try {
        const sealed = readFileSync(file)
        if (sealed[0] !== version || sealed.length < 30) throw Error()
        const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(1, 13))
        decipher.setAAD(bound(a.pack, a.ref))
        decipher.setAuthTag(sealed.subarray(13, 29))
        record = JSON.parse(Buffer.concat([decipher.update(sealed.subarray(29)), decipher.final()]).toString('utf8'))
      } catch {
        throw Error('Protected storage unavailable')
      }
      if (record.pack !== a.pack || record.ref !== a.ref || record.scope !== scope || record.member !== a.member)
        throw Error('Credential scope mismatch')
      return record
    },
  }
}
