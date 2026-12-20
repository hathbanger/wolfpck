const labels: Record<string, string> = {
  birthday: 'Birthday', work_anniversary: 'Work anniversary', role: 'Role', team: 'Team', location: 'Location',
  timezone: 'Timezone', relationship: 'Relationship', project: 'Project', preference: 'Prefers', note: 'Note', account: 'Also signs in as',
}
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export const factLabel = (kind: string) => labels[kind] ?? kind

export function factValue(fact: { kind: string; value: string }) {
  const date = /^(?:(\d{4})-)?(\d{2})-(\d{2})$/.exec(fact.value)
  if ((fact.kind === 'birthday' || fact.kind === 'work_anniversary') && date)
    return `${months[Number(date[2]) - 1]} ${Number(date[3])}${date[1] ? ', ' + date[1] : ''}`
  return fact.value
}
