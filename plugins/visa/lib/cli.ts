import { execFile } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { userInfo } from 'node:os'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { KitError, scrub, z, type Row } from 'wolfpack/extension'

export const approvalLink = '^https://app\\.visacli\\.sh/protected-agent\\?setupId=[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$'
export function visaApprovalUrl(value: unknown): boolean {
  return typeof value === 'string' && new RegExp(approvalLink, 'i').test(value)
}

const execute = promisify(execFile)

export function visaCliArgs(input: Row) {
  const {action,operation,limit,cursor,taskId,query,target,method,marketplaces,guide}=input
  switch (action) {
    case 'version':
      return ['--version']
    case 'status':
      return ['status', JSON.stringify(operation ? {operation} : {})]
    case 'history':
      return ['history', JSON.stringify({limit,cursor})]
    case 'tasks':
      return ['read', JSON.stringify({service:'taskmarket',action:taskId ? 'status' : 'list',
        args:taskId ? {task_id:taskId} : {query,limit,cursor}})]
    case 'discover': {
      if ([query,target,marketplaces,guide].filter(Boolean).length !== 1)
        throw new KitError('failed','Choose one of query, target, marketplaces, or guide.')
      if (target) {
        const url = new URL(target)
        if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash)
          throw new KitError('failed','Use a public HTTPS merchant URL without credentials or a fragment.')
      }
      return ['discover', JSON.stringify({query,target,method,marketplaces,guide,limit})]
    }
    default:
      throw new KitError('denied','Choose a supported Visa CLI read action.')
  }
}

function publicFields<Field extends string>(value: unknown, fields: Field[]): Partial<Record<Field,string|boolean|number>> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const record = value as Row
  return Object.fromEntries(fields.flatMap<[string,string|boolean|number]>(field => {
    const item = record[field]
    return typeof item === 'string' ? [[field,scrub(item).slice(0,600)]] :
      typeof item === 'boolean' || typeof item === 'number' ? [[field,item]] : []
  })) as Partial<Record<Field,string|boolean|number>>
}

const priceFields=['micros','asset','amount','currency']
function publicUrl(input: unknown) {
  if (typeof input !== 'string' || input.length>1800) return
  try {
    const url=new URL(input)
    if (url.protocol!=='https:' || url.username || url.password) return
    url.hash=''
    for (const key of [...url.searchParams.keys()])
      if (/token|secret|password|signature|api.?key|credential/i.test(key)) url.searchParams.delete(key)
    return scrub(url.href)
  } catch {}
}
function merchant(value: Row) {
  return {...publicFields(value,['name','description','method','request_format','pricing_dynamic','service_id']),
    url:publicUrl(value.url),
    request_schema:value.input && typeof value.input === 'object' ? scrub(JSON.stringify(value.input)).slice(0,2000) : undefined,
    listed_price:publicFields(value.listed_price,priceFields),
    rails:Array.isArray(value.rails) ? value.rails.filter((x: unknown) => typeof x==='string').slice(0,8).map((x: string)=>scrub(x).slice(0,40)) : undefined,
    untrusted:true}
}
function task(value: Row) {
  return {...publicFields(value,['task_id','marketplace','description','state','status','mode','stake_required','expires_at']),
    reward:publicFields(value.reward,priceFields),
    task_url:publicUrl(value.task_url),
    untrusted:true}
}
function payment(value: Row) {
  return {...publicFields(value,['id','rail','description','state','status','not_paid_reason','created_at']),
    merchant:typeof value.merchant==='string' ? scrub(value.merchant).slice(0,130) : publicFields(value.merchant,['name','host']),
    money:publicFields(value.money,['asset','micros','charge_micros','fee_micros','total_micros']),
    hasReceipt:Boolean(value.receipt || value.settlement?.receipt)}
}
function objects(value: unknown, limit: number): Row[] {
  return Array.isArray(value) ? value.filter(item => item && typeof item === 'object' && !Array.isArray(item)).slice(0,limit) : []
}

export function visaCliResult(action: string, value: Row) {
  const common=publicFields(value,['ok','code','detail','fix','next','turn'])
  if (value.ok !== true) return common ?? {}
  if (action==='status')
    return {...common, connection:publicFields(value.connection,['state','can_spend','next']),
      readiness:objects(value.readiness,12).map(x=>publicFields(x,['capability','status'])),
      pendingOwnerSteps:objects(value.owner_steps,20).length,
      payment:value.payment ? payment(value.payment) : undefined,
      state:publicFields(value,['state'])?.state}
  if (action==='history')
    return {...common,payments:objects(value.payments,12).map(payment),page:publicFields(value.page,['next_cursor'])}
  if (action==='tasks')
    return {...common,tasks:objects(value.tasks,12).map(task),task:value.task ? task(value.task) : undefined,
      next_cursor:publicFields(value,['next_cursor'])?.next_cursor}
  return {...common,results:objects(value.results,12).map(merchant),
    marketplaces:objects(value.marketplaces,12).map(x=>publicFields(x,['id','name','service'])),
    actions:objects(value.catalogue?.actions,24).map(x=>publicFields(x,['action','effect','says','example'])),
    probe:value.probe ? {...publicFields(value.probe,['method','rail','status','reason']),max:publicFields(value.probe.max,priceFields)} : undefined,
    tasks:objects(value.tasks,12).map(task)}
}

function installation() {
  const dirs=[join(userInfo().homedir,'.local','bin'),dirname(process.execPath),'/opt/homebrew/bin','/usr/local/bin','/usr/bin','/bin']
  const configured = process.env.WOLFPACK_VISA_BIN_DIR
  if (configured && !isAbsolute(configured))
    throw new KitError('setup_required','The configured Visa CLI directory must be an absolute path.')
  for (const dir of new Set(configured ? [configured] : dirs)) {
    const binary=join(dir,'visa-tool')
    try {
      accessSync(binary,constants.X_OK)
      if (statSync(binary).isFile()) return {dir, dirs:[dir,...dirs]}
    } catch {}
  }
  throw new KitError('setup_required','Install Visa CLI on the Wolfpack host and connect the owner’s Visa agent there.')
}

const visaAuth = 'https://auth.visacli.sh'
const visaConsole = 'https://app.visacli.sh'
const setupAnswer = z.object({ setup_id:z.uuid().optional(), owner_url:z.url(), expires_at:z.iso.datetime() })
const connectedAnswer = z.object({ agent:z.object({ id:z.uuid() }), installation_id:z.uuid() })

function memberCliEnv(dirs: string[], home: string, origin?: string): NodeJS.ProcessEnv {
  // The desktop daemon's HOME points at the Pack profile. Visa needs the Mac user's Keychain.
  const env: NodeJS.ProcessEnv = {
    ...process.env,HOME:userInfo().homedir,PATH:dirs.join(delimiter),VISA_CLI_HOME:home,VISA_V4_HOME:join(home,'wallet'),
  }
  delete env.VISA_CLI_AGENT_SLOT
  if (origin) env.VISA_AUTH_URL = origin
  return env
}

async function visaToolAnswer(binary: string, args: string[], signal: AbortSignal, env: NodeJS.ProcessEnv): Promise<Row> {
  let stdout: string
  try {
    ({stdout}=await execute(binary,args,{signal,maxBuffer:512*1024,env}))
  } catch (error) {
    signal.throwIfAborted()
    const refusal=error as {code?: unknown;stdout?: string}
    if (refusal.code !== 1 || !refusal.stdout)
      throw new KitError('failed','Visa CLI did not return a readable response.')
    stdout=refusal.stdout
  }
  let answer
  try { answer=JSON.parse(stdout) } catch { throw new KitError('failed','Visa CLI did not return JSON.') }
  if (typeof answer?.ok!=='boolean') throw new KitError('failed','Visa CLI did not return a tool answer.')
  return answer
}

function enrollmentRefusal(answer: Row) {
  if (answer.detail==='owner_agent_room_full') return {state:'capacity' as const}
  if (answer.code==='agent_inactive') return {state:'inactive' as const}
  if (answer.code==='local_keystore') return {state:'key_store' as const}
  if (answer.detail==='rc_access_required') return {state:'rc_access_required' as const}
  if (answer.code==='update_required') return {state:'update_required' as const}
  return {state:'unverified' as const}
}

export async function visaEnrollmentCli(options: {
  home: string; origin?: string; setupId?: string; agent?: string
}) {
  const origin = options.origin || process.env.VISA_AUTH_URL || visaAuth
  if (origin !== visaAuth) return {state:'anchor_changed' as const}
  try {
    const {dir,dirs} = installation()
    const env = memberCliEnv(dirs,options.home,origin)
    const binary = join(dir,'visa-tool')
    const call = (action: 'connect'|'status', args: Row = {}) =>
      visaToolAnswer(binary,[action,JSON.stringify(args)],AbortSignal.timeout(25_000),env)
    const checking = Boolean(options.setupId || options.agent)
    // The compact status omits the agent and installation IDs needed for custody checks.
    const status = () => call('status', {full:true,...(options.agent ? {agent:options.agent} : {})})
    let answer = checking ? await status() : await call('connect')
    if (!answer.ok) return enrollmentRefusal(answer)
    if (!checking && answer.state==='connected') answer = await status()
    if (!answer.ok) return enrollmentRefusal(answer)
    if (answer.connected===true) {
      const live = connectedAnswer.safeParse(answer)
      if (live.success && (!options.agent || options.agent===live.data.agent.id)) {
        return {state:'connected' as const,agentId:live.data.agent.id,installationId:live.data.installation_id,origin}
      }
      return {state:'unverified' as const}
    }
    // Status can claim this installation's saved approval. It cannot start a setup.
    const step: Row | undefined = checking ? answer.setup : answer
    if (checking && answer.connected===false && !step) {
      return options.agent ? {state:'inactive' as const} : {state:'ended' as const,reason:'closed' as const}
    }
    if (step?.state==='ended' && ['declined','expired'].includes(step.reason))
      return {state:'ended' as const,reason:step.reason as 'declined'|'expired'}
    if (step?.state==='completing' && (!step.setup_id || step.setup_id===options.setupId)) return {state:'finishing' as const}
    const pending = setupAnswer.safeParse(step)
    if ((step?.state==='waiting_for_owner' || step?.state==='asking') && pending.success) {
      const { setup_id, owner_url, expires_at } = pending.data
      const approval = new URL(owner_url)
      const setupId = approval.searchParams.get('setupId')
      if (setupId && visaApprovalUrl(owner_url) && approval.origin===visaConsole &&
          (setup_id ?? options.setupId)===setupId && (!options.setupId || options.setupId===setupId)) {
        return {state:'approval' as const,url:owner_url,setupId,expiresAt:expires_at,origin}
      }
    }
    return {state:'unverified' as const}
  } catch (error) {
    if (error instanceof KitError || (error as {code?: unknown})?.code === 'ENOENT')
      return {state:error instanceof KitError && error.outcome!=='setup_required' ? 'unverified' as const : 'setup_required' as const}
    return {state:'unverified' as const}
  }
}

export async function runVisaCli(input: Row, signal: AbortSignal, profile?: {
  home: string; agent?: string; origin?: string
}) {
  const args=visaCliArgs(input)
  if (profile?.agent && input.action!=='version')
    args[1] = JSON.stringify({...JSON.parse(args[1]),agent:profile.agent})
  const {dir,dirs}=installation()
  const binary=join(dir,input.action==='version' ? 'visa' : 'visa-tool')
  const env = profile ? memberCliEnv(dirs,profile.home,profile.origin) : {...process.env,PATH:dirs.join(delimiter)}
  if (input.action==='version') {
    const {stdout}=await execute(binary,args,{signal,maxBuffer:64*1024,env}).catch(() => {
      signal.throwIfAborted()
      throw new KitError('failed','Visa CLI did not return a readable response.')
    })
    const version=stdout.trim()
    if (!/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(version))
      throw new KitError('failed','Visa CLI returned an unreadable version.')
    return {version}
  }
  return visaCliResult(input.action,await visaToolAnswer(binary,args,signal,env))
}
