import { attachmentType } from '../runtime/upload-types.ts'

// A drop on the floating avatar that fails this is ignored without an error.
export function acceptsAvatarDrop(files: readonly { name: string }[], busy: boolean) {
  if (busy || !files.length) return false
  try {
    return files.every((file) => attachmentType(file.name).startsWith('image/'))
  } catch {
    return false
  }
}
