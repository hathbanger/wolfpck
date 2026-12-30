import type { WorkshopHomeView } from '../runtime/workshop/home'

export type Progress = WorkshopHomeView['progress']
export type Metric = 'worked' | 'rate' | 'wolves'
type Period = Progress['current']

export const plural = (value: number, noun: string, many = noun + 's') =>
  `${value.toLocaleString()} ${value === 1 ? noun : many}`
export function valueOf(p: Pick<Period, 'worked' | 'failed' | 'wolves'>, metric: Metric) {
  if (metric !== 'rate') return p[metric]
  return p.worked + p.failed ? (100 * p.worked) / (p.worked + p.failed) : null
}
export function displayed(value: number | null, metric: Metric) {
  if (value == null) return '—'
  if (metric !== 'rate') return value.toLocaleString()
  if (value > 99.9 && value < 100) return '>99.9%'
  return value.toLocaleString(undefined, { maximumFractionDigits: 1 }) + '%'
}
export function comparable(progress: Progress) {
  return progress.earliest != null && progress.earliest <= progress.now - 2 * progress.days * 86400000
}
export function series(period: Period, metric: Metric) {
  let total = 0
  return period.points.map((day) => {
    if (metric === 'rate') return valueOf(day, metric)
    total += day[metric]
    return total
  })
}

export function takeaway(progress: Progress) {
  const { current: p, prior, days } = progress
  const reports = p.worked + p.failed,
    previous = prior.worked + prior.failed
  const reach = `${plural(p.wolves, 'wolf', 'wolves')} in ${plural(p.packs, 'Pack')}`
  const evidence = `${p.worked.toLocaleString()} of ${plural(reports, 'reported use')} helped`
  if (reports === 0)
    return {
      title: 'Waiting for lesson results',
      detail: 'When a wolf reports how a Workshop lesson went, its result appears here.',
    }
  if (reports >= 50 && p.failed === 0 && p.packs >= 2)
    return {
      title: `A clean sweep. ${p.worked.toLocaleString()} wins, zero misses.`,
      detail: `${reach} reported that Workshop lessons helped.${p.unknown ? ` ${plural(p.unknown, 'use')} still unrated.` : ''}`,
    }
  if (
    comparable(progress) &&
    reports >= 50 &&
    previous >= 50 &&
    prior.failed >= 10 &&
    p.failed / reports <= prior.failed / previous / 2 &&
    reports >= previous * 0.75
  ) {
    return {
      title: 'The lesson failure rate fell off a cliff.',
      detail: `${prior.failed} misses in ${previous} reports → ${p.failed} in ${reports} over the last ${days} days.`,
    }
  }
  if (
    comparable(progress) &&
    reports >= 50 &&
    previous >= 50 &&
    p.failed >= 10 &&
    p.failed / reports >= (2 * prior.failed) / previous
  )
    return {
      title: 'Lesson failures are climbing',
      detail: `${p.failed} of ${reports} reported uses failed, up from ${prior.failed} of ${previous}.`,
    }
  return {
    title: p.wolves ? `Workshop lessons helped ${reach}` : 'How Workshop lessons performed',
    detail: `${evidence}. ${plural(p.failed, 'miss', 'misses')} over the last ${days} days.`,
  }
}
