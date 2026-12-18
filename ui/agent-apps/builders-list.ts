export const buildFilters = {
  unfinished: 'Unfinished',
  all: 'All statuses',
  running: 'Building',
  pr: 'Pull request',
  held: 'Blocked',
  deferred: 'Deferred',
  input: 'Needs input or approval',
  closed: 'Closed',
  completed: 'Completed',
  neutral: 'Other',
} as const

export type BuildFilter = keyof typeof buildFilters

export type BuildTone = Exclude<BuildFilter, 'all' | 'unfinished'>
const buildsPerPage = 10

type BuildRow = { tone: BuildTone; state: string; current?: boolean; builder: string; search: string; preflight?: string; activity?: 'working' | 'queued' }

function priority(row: BuildRow) {
  if (row.current === false || row.tone === 'closed' || row.tone === 'completed' || row.state === 'cancelled') return 5
  if (row.activity === 'working' || row.tone === 'running' || row.state === 'running') return 0
  if (row.activity === 'queued' || (row.state === 'queued' && row.tone === 'neutral')) return 1
  if (row.tone === 'input') return 2
  if (row.tone === 'pr') return 3
  return 4
}

export function buildsPage<T extends BuildRow>(
  rows: T[], status: BuildFilter, builder: string, query: string, requestedPage: number,
) {
  const text = query.trim().toLowerCase().replace(/^#/, '')
  const matches = rows.filter(row => {
    const unfinished = row.tone !== 'closed' && row.tone !== 'completed' &&
      !(row.tone === 'neutral' && row.state === 'cancelled')
    const tone = unfinished && row.preflight ? 'deferred' : row.tone
    return (!builder || builder === row.builder) && row.search.toLowerCase().includes(text) &&
      (status === 'all' || (row.current !== false && (status === 'unfinished' ? unfinished : tone === status)))
  }).sort((a,b) => priority(a) - priority(b))
  const total = matches.length
  const pages = Math.max(1, Math.ceil(total / buildsPerPage))
  const page = Math.min(pages, Math.max(1, requestedPage))
  const start = (page - 1) * buildsPerPage
  const end = Math.min(total, start + buildsPerPage)
  return { page, pages, total, start, end, rows: matches.slice(start, end) }
}
