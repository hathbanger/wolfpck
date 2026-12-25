import { z } from 'zod'
import type { Row } from './contracts.ts'
import { formatMeaning } from './field-format.ts'

function fieldPath(schema: Row, path: PropertyKey[]) {
  let label = ''
  let current = schema
  for (const part of path) {
    if (typeof part === 'number' && current.items && !Array.isArray(current.items)) {
      label += '[' + part + ']'
      current = current.items
    } else if (typeof part === 'string' && current.properties && Object.hasOwn(current.properties,part)) {
      label += (label ? '.' : '') + part
      current = current.properties[part]
    } else break
  }
  return label || 'input'
}

function slugMeaning(pattern = '') {
  const slug = /\^\[a-z0-9\]\[a-z0-9-\]\{0,(\d+)\}\$/.exec(pattern)
  return slug && `1-${Number(slug[1]) + 1} lowercase letters, digits or hyphens, starting with a letter or digit, such as q9-latency`
}

// Zod messages and unknown key names can contain rejected input. Describe only schema facts.
export function describeInputError(schema: z.ZodType, error: z.ZodError, input?: unknown) {
  const shape = z.toJSONSchema(schema,{unrepresentable:'any'})
  const issues = error.issues.slice(0,5).map(issue => {
    const field = fieldPath(shape,issue.path)
    switch (issue.code) {
      case 'invalid_type': return field + ' expects ' + issue.expected
      case 'invalid_value': {
        const choices = issue.values.filter(value=>typeof value === 'string' || typeof value === 'number')
        return choices.length && choices.length <= 12
          ? field + ' accepts ' + choices.join(', ')
          : field + ' has an unsupported value'
      }
      case 'too_big': {
        const value = issue.path.reduce<any>((at, part) => at?.[part], input)
        return field + ' exceeds the limit of ' + issue.maximum + (issue.origin === 'string'
          ? ' characters' + (typeof value === 'string' ? ' (sent ' + value.length + ')' : '') : issue.origin === 'array' ? ' items' : '')
      }
      case 'too_small': return field + ' requires at least ' + issue.minimum
      case 'invalid_format': return field + ' expects ' + (formatMeaning(issue) ?? (issue.format === 'regex' ? slugMeaning(issue.pattern) ?? 'the documented format' : issue.format + ' format'))
      case 'unrecognized_keys': {
        const known = issue.path.length ? [] : Object.keys(shape.properties ?? {})
        return field + ' contains unexpected fields' + (known.length && known.length <= 14 ? '; it accepts ' + known.join(', ') : '')
      }
      // Only the schema author's fixed wording is repeated. A custom message could contain input.
      case 'custom': return field + (typeof issue.params?.expects === 'string' ? ' expects ' + issue.params.expects : ' does not match the documented input')
      default: return field + ' does not match the documented input'
    }
  })
  return [...new Set(issues)].join('. ').slice(0,285)
}
