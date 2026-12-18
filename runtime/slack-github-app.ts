import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { sign } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { z } from 'zod'
import type { Pack } from './store.ts'
import { KitError, type Row } from './toolkit/contracts.ts'
import { environment, ghBin, GithubWriteRejected } from './toolkit/github-repository.ts'

export const slackGithubApp = z.strictObject({
  appId: z.number().int().positive(),
  installationId: z.number().int().positive(),
  repositoryId: z.number().int().positive(),
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,80}$/),
})
export type SlackGithubApp = z.infer<typeof slackGithubApp>
const slackGithubAccount = z.strictObject({
  mode:z.literal('account'),
  login:z.string().regex(/^[a-z0-9][a-z0-9-]{0,38}$/),
  id:z.number().int().positive(),
})
export const slackGithubPublisher = z.union([slackGithubApp,slackGithubAccount])
export type SlackGithubPublisher = z.infer<typeof slackGithubPublisher>

export function slackGithubAuthor(publisher: SlackGithubPublisher, user: Row | undefined) {
  return 'mode' in publisher
    ? typeof user?.login==='string' && user.login.toLowerCase()===publisher.login && user.id===publisher.id
    : user?.login===publisher.slug+'[bot]'
}

const github = 'https://api.github.com'
const permissions = {issues:'write',pull_requests:'write'}
const installationToken = z.object({
  token:z.string().min(1),
  repositories:z.array(z.object({id:z.number(),full_name:z.string()})).length(1),
  permissions:z.object({issues:z.literal('write'),pull_requests:z.literal('write')}),
})

async function installationCredential(p: Pack, repo: string, app: SlackGithubApp, request: GithubRequest, signal: AbortSignal) {
  const file = resolve(p.dir,'../../server/slack-github-app.pem')
  let jwt: string
  try {
    const stat = statSync(file)
    if (!stat.isFile() || (stat.mode & 0o077)!==0) throw Error()
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
    const now = Math.floor(Date.now()/1000)
    const claims = encode({alg:'RS256',typ:'JWT'})+'.'+encode({iat:now-30,exp:now+300,iss:String(app.appId)})
    jwt = claims+'.'+sign('RSA-SHA256',Buffer.from(claims),readFileSync(file)).toString('base64url')
  } catch {
    throw new KitError('setup_required','Connect the Slack GitHub App private key on the server.')
  }
  const tokenUrl = new URL('/app/installations/'+app.installationId+'/access_tokens',github)
  let tokenResult
  try {
    const identity = await request(new URL('/app',github),jwt,'GET')
    if (!identity.ok) throw Error()
    const installedApp = z.object({id:z.number(),slug:z.string()}).parse(await identity.json())
    if (installedApp.id!==app.appId || installedApp.slug!==app.slug)
      throw new KitError('denied','GitHub returned a different app from the configured Slack publisher.')
    const issued = await request(tokenUrl,jwt,'POST',{repository_ids:[app.repositoryId],permissions})
    if (!issued.ok) throw Error()
    tokenResult = installationToken.parse(await issued.json())
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof KitError) throw error
    throw new KitError('setup_required','GitHub could not issue a repository token for the Slack agent. Check the configured app installation and permissions.')
  }
  const repository = tokenResult.repositories[0]
  if (repository.id!==app.repositoryId || repository.full_name.toLowerCase()!==repo)
    throw new KitError('denied','GitHub returned a token outside the configured Slack repository.')
  return tokenResult.token
}

type GithubRequest = (url:URL, token:string, method:string, body?:Row) => Promise<Response>

async function signedInCredential(login:string, signal:AbortSignal) {
  const {stdout} = await promisify(execFile)(await ghBin(),[
    'auth','token','--hostname','github.com','--user',login,'--no-refresh',
  ],{cwd:'/',env:environment(),signal,timeout:5000,maxBuffer:16384})
  return stdout.trim()
}

export async function connectSlackGithub(p: Pack, repo: string, publisher: SlackGithubPublisher, signal: AbortSignal,
  credential = signedInCredential) {
  const request = (url:URL, token:string, method:string, body?:Row) => fetch(url,{
    method, redirect:'error',
    headers:{authorization:'Bearer '+token,accept:'application/vnd.github+json',
      'x-github-api-version':'2022-11-28','content-type':'application/json','user-agent':'Wolfpack'},
    body:body ? JSON.stringify(body) : undefined,
    signal:AbortSignal.any([signal,AbortSignal.timeout(16_000)]),
  })
  let token: string
  if ('mode' in publisher) {
    try {
      token = await credential(publisher.login,signal)
      if (!token) throw Error()
      const identity = await request(new URL('/user',github),token,'GET')
      if (!identity.ok) throw Error()
      if (!slackGithubAuthor(publisher,await identity.json()))
        throw new KitError('denied','GitHub returned a different account from the configured Slack publisher.')
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof KitError) throw error
      throw new KitError('setup_required','Sign in to GitHub CLI as the configured Slack publisher on this Mac.')
    }
  } else {
    token = await installationCredential(p,repo,publisher,request,signal)
  }
  const prefix = '/repos/'+repo
  return async (endpoint:string, method:'GET'|'POST'|'PATCH' = 'GET', body?:Row) => {
    const target = new URL(prefix+(endpoint ? '/'+endpoint : ''),github)
    if (target.origin!==github || (target.pathname!==prefix && !target.pathname.startsWith(prefix+'/')))
      throw new KitError('denied','The GitHub request must stay in the Slack channel’s repository.')
    if ('mode' in publisher && method!=='GET') {
      const review = /^pulls\/[1-9]\d*\/reviews$/.test(endpoint) && body?.event==='COMMENT' &&
        /^[a-f0-9]{40}$/.test(body?.commit_id)
      const comment = /^issues\/[1-9]\d*\/comments$/.test(endpoint)
      if (method!=='POST' || (!review && !comment))
        throw new KitError('denied','The signed-in Slack publisher can submit PR reviews and issue comments.')
    }
    let response: Response
    try { response = await request(target,token,method,body) }
    catch {
      signal.throwIfAborted()
      throw new KitError(method==='GET' ? 'failed' : 'unknown',
        method==='GET' ? 'GitHub could not read this item.' : 'GitHub did not confirm the write. Read the same item before retrying.')
    }
    if (!response.ok) {
      if (method!=='GET' && [400,401,403,404,405,409,410,422,429].includes(response.status))
        throw new GithubWriteRejected(String(response.status))
      throw new KitError(method==='GET' ? 'failed' : 'unknown','GitHub could not confirm the request.')
    }
    try { return await response.json() }
    catch { throw new KitError(method==='GET' ? 'failed' : 'unknown','GitHub did not provide a usable receipt.') }
  }
}
