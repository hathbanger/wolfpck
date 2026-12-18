export const railwayId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

export async function railwayDeployments(projectId: string, environmentId: string, token: string, signal: AbortSignal, transport = fetch) {
  if (!railwayId.test(projectId) || !railwayId.test(environmentId)) throw Error('Invalid Railway target')
  const headers = new Headers({ 'Content-Type': 'application/json' })
  headers.set('Project-Access-Token', token)
  const request = async (query: string, variables?: object) => {
    const response = await transport('https://backboard.railway.com/graphql/v2', {
      method: 'POST', redirect: 'error', signal, headers,
      body: JSON.stringify({ query, variables }),
    })
    if (!response.ok) throw Error('Railway authorization or request failed')
    const body = await response.json()
    if (body.errors?.length || !body.data) throw Error('Railway authorization or request failed')
    return body.data
  }
  const identity = await request('query { projectToken { projectId environmentId } }')
  if (identity.projectToken?.projectId !== projectId || identity.projectToken?.environmentId !== environmentId) throw Error('Railway target mismatch')
  const data = await request(`query ($input: DeploymentListInput!) {
    deployments(input: $input, first: 15) { edges { node { id status createdAt } } }
  }`, { input: { projectId, environmentId } })
  if (!Array.isArray(data.deployments?.edges)) throw Error('Railway deployments unavailable')
  return data.deployments.edges.slice(0, 15).flatMap((edge: any) => {
    const d = edge?.node
    if (typeof d?.id !== 'string' || !railwayId.test(d.id) || d.id.includes(token) ||
      typeof d.createdAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(d.createdAt) || d.createdAt.includes(token)) return []
    const status = ['BUILDING', 'DEPLOYING', 'SUCCESS', 'FAILED', 'CRASHED', 'REMOVED', 'QUEUED', 'INITIALIZING', 'SKIPPED', 'SLEEPING', 'WAITING'].includes(d.status) && !d.status.includes(token) ? d.status : 'UNKNOWN'
    return [{ id: d.id, status, createdAt: d.createdAt }]
  })
}
