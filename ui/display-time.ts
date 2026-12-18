export function displayTime(
  value: number | string | null | undefined,
  now = new Date(),
  timeZone?: string,
) {
  if (value == null || value === '') return 'Unavailable'
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return 'Unavailable'
  const calendar = (d: Date) => d.toLocaleDateString('en-CA', { timeZone })
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  const day =
    calendar(date) === calendar(now)
      ? 'Today'
      : calendar(date) === calendar(yesterday)
        ? 'Yesterday'
        : date.toLocaleDateString(undefined, {
            timeZone,
            month: 'short',
            day: 'numeric',
            ...(date.getFullYear() !== now.getFullYear()
              ? { year: 'numeric' as const }
              : {}),
          })
  return (
    day +
    ' at ' +
    date.toLocaleTimeString(undefined, {
      timeZone,
      hour: 'numeric',
      minute: '2-digit',
      ...(timeZone ? { timeZoneName: 'short' as const } : {}),
    })
  )
}
