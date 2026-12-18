export const managedInputBytes = 32_000
export const claudeInputBytes = 256 * 1024
export const antigravityInputBytes = 96 * 1024

// Fresh provider-native turns can use their actual input envelope to fit
// required evidence. Ordinary conversation history retains the existing cap.
export function nativeManagedInputBudget(providerLimit: number | undefined, systemBytes: number, requiredBytes: number) {
  if (providerLimit === undefined) return managedInputBytes
  const remaining = Math.max(0, providerLimit - systemBytes - 8_000)
  return Math.min(remaining, Math.max(managedInputBytes, requiredBytes + 4_000))
}

// Character offsets match assignment.brief. Never split a surrogate pair.
function endOfPage(text: string, offset: number, size: number) {
  const end = Math.min(offset + size, text.length)
  const next = text.charCodeAt(end)
  return next >= 0xdc00 && next <= 0xdfff ? (end === offset + 1 ? end + 1 : end - 1) : end
}

export function contextPage(text: string, offset: number, size = 1_000) {
  const first = text.charCodeAt(offset)
  if (offset > text.length || first >= 0xdc00 && first <= 0xdfff)
    throw Error('Use an offset returned by the previous page, or start at 0.')
  const end = endOfPage(text, offset, size)
  return { text: text.slice(offset, end), next: end < text.length ? end : null }
}

export function managedContext() {
  const sections = new Map<string, () => string | undefined>()
  const sizes: Record<string, number> = Object.create(null)
  return {
    sizes,
    sections,
    render(name: string, text: string, inlineLimit: number, compact: boolean, read: () => string | undefined = () => text) {
      const bytes = sizes[name] = Buffer.byteLength(text)
      if (!compact || bytes <= inlineLimit) return text
      sections.set(name, read)
      const preview = text.slice(0, endOfPage(text, 0, 120))
      return '\n' + name + ' preview (quoted data): ' + JSON.stringify(preview) +
        '\nRead the complete ' + name + ' with assignment.brief section=' + name +
        ' from offset 0; request up to 8000 characters per page when your context allows. ' + (name === 'instruction' || name === 'owner-decisions'
          ? 'Read every page before acting.' : 'Follow next until null when exact or complete content is required.')
    },
  }
}
