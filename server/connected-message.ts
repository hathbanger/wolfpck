import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { connectionRequest, connectionSelector, type ConnectionTarget, type ConnectionRequest, type ConnectionResult, type ConnectionScope } from '../runtime/connected-message-contract.ts'

export type ResolvedConversation = {id:string}
export type OutboundConnection = {
  channel:NonNullable<ConnectionRequest['channel']>
  scope:ConnectionScope
  identity:string
  resolve: (recipient: string, signal: AbortSignal) => Promise<ResolvedConversation[]>
  context?: (id:string) => string | undefined
  send: (id: string, text: string, signal: AbortSignal) => Promise<string | null>
}

export const address = (value:string) => value.normalize('NFKC').trim().replace(/^@/,'').toLowerCase()

export function connectedReply(file:string, channel:OutboundConnection['channel'], identity:string, pack:string,
  destination:string, reference:string):string|undefined {
  const db = new DatabaseSync(file,{readOnly:true,timeout:1500})
  try {
    if (!db.prepare("select 1 from sqlite_schema where name='connected_message_deliveries' and type='table'").get()) return
    return db.prepare(`select body from connected_message_deliveries where state='sent' and channel=? and identity=?
      and pack=? and destination=? and reference=?`).get(channel,identity,pack,destination,reference)?.body as string|undefined
  } finally {db.close()}
}

type Selector = ReturnType<typeof connectionSelector.parse>
type Match = {route:OutboundConnection; target:ResolvedConversation}

async function selectConnection(routes:readonly (OutboundConnection|undefined)[], request:Selector, signal:AbortSignal,
  pinned?:ConnectionTarget):Promise<{match:Match}|{reason:string}> {
  const eligible = routes.filter((route): route is OutboundConnection => !!route &&
    (!request.channel || route.channel===request.channel) && (!pinned || route.channel===pinned.channel &&
      route.identity===pinned.identity && route.scope.pack===pinned.scope.pack &&
      route.scope.member===pinned.scope.member && route.scope.thread===pinned.scope.thread) &&
    request.scopes.some(scope => scope.pack===route.scope.pack &&
      (!scope.member || scope.member===route.scope.member || !!scope.thread && scope.thread===route.scope.thread)))
  let matches: Match[]
  try {
    matches = (await Promise.all(eligible.map(async route =>
      (await route.resolve(request.recipient,signal)).filter(target=>!pinned || target.id===pinned.id).map(target=>({route,target}))))).flat()
  } catch {
    return {reason:'A connected inbox could not verify the recipient. Use the exact account or try again once it reconnects.'}
  }
  if (matches.length!==1) return {reason:matches.length
    ? 'Several connected conversations match. Specify the exact account, Pack agent, or channel.'
    : 'No active private conversation matches that contact in the selected Pack. Use the exact account or have them open the Pack bot chat first.'}
  return {match:matches[0]}
}

export function connectedMessageResolver(connections:()=>readonly (OutboundConnection|undefined)[]) {
  return async (input:unknown, signal:AbortSignal) => {
    const request = connectionSelector.parse(input)
    const resolved = await selectConnection(connections(),request,signal)
    if (!('match' in resolved)) return resolved
    const {route,target} = resolved.match
    return {target:{channel:route.channel,identity:route.identity,scope:route.scope,id:target.id},context:route.context?.(target.id)}
  }
}

export function connectedMessageSender(file:string, connections:()=>readonly (OutboundConnection|undefined)[],
  authorize?: (request:ConnectionRequest)=>Promise<boolean>) {
  return async (input:unknown, signal:AbortSignal):Promise<ConnectionResult> => {
    const request = connectionRequest.parse(input)
    signal.throwIfAborted()
    const db = new DatabaseSync(file,{timeout:1500})
    try {
      db.exec(`create table if not exists connected_message_deliveries(
        origin text primary key, digest text not null, state text not null,
        channel text not null, pack text not null, reference text,
        identity text not null, destination text not null, body text
      );
      create index if not exists connected_message_reply on connected_message_deliveries(channel,identity,pack,destination,reference) where state='sent';
      create table if not exists connected_message_groups(id text primary key,body_digest text not null);
      create table if not exists connected_message_group_targets(
        group_id text not null,channel text not null,identity text not null,pack text not null,destination text not null,origin text not null,
        primary key(group_id,channel,identity,pack,destination)
      )`)
      const digest = createHash('sha256').update(JSON.stringify([request.recipient,request.channel,request.text,request.scopes])).digest('hex')
      const previous = (origin=request.origin, sameConversation=false):ConnectionResult|undefined => {
        const row = db.prepare('select * from connected_message_deliveries where origin=?').get(origin)
        if (!row) return
        return {state:row.state as ConnectionResult['state'],receipt:origin,
          channel:row.channel as ConnectionResult['channel'],pack:String(row.pack),...(row.reference && {reference:String(row.reference)}),
          ...(sameConversation ? {reason:'This verified conversation already has a receipt for this occurrence.'}
            : row.digest!==digest && {reason:'This receipt is for the original send attempt.'})}
      }
      const saved = previous()
      if (saved) return saved
      const resolved = await selectConnection(connections(),request,signal,request.target)
      if (!('match' in resolved)) return {state:'unavailable',reason:resolved.reason}
      signal.throwIfAborted()
      const {route,target} = resolved.match
      if (authorize && !await authorize(request)) return {state:'rejected',reason:'The owner request or destination authorization changed before delivery.'}
      signal.throwIfAborted()
      // Reserve all aliases of the same verified conversation under one receipt,
      // and bind the report body across all recipients of this occurrence.
      db.exec('begin immediate')
      try {
        const concurrent = previous()
        if (concurrent) { db.exec('commit'); return concurrent }
        if (request.deliveryGroup) {
          const bodyDigest = createHash('sha256').update(request.text).digest('hex')
          const existing = db.prepare('select body_digest from connected_message_groups where id=?').get(request.deliveryGroup)
          if (existing && existing.body_digest!==bodyDigest) {
            db.exec('commit')
            return {state:'rejected',reason:'Use the identical report text already bound to this delivery occurrence.'}
          }
          const groupTarget = db.prepare(`select origin from connected_message_group_targets where group_id=? and channel=?
            and identity=? and pack=? and destination=?`).get(request.deliveryGroup,route.channel,route.identity,route.scope.pack,target.id)
          if (groupTarget) {
            const receipt = previous(String(groupTarget.origin),true)
            db.exec('commit')
            return receipt ?? {state:'unconfirmed',reason:'An earlier delivery reservation exists for this conversation.'}
          }
          db.prepare('insert or ignore into connected_message_groups values(?,?)').run(request.deliveryGroup,bodyDigest)
          db.prepare('insert into connected_message_group_targets values(?,?,?,?,?,?)')
            .run(request.deliveryGroup,route.channel,route.identity,route.scope.pack,target.id,request.origin)
        }
        db.prepare("insert into connected_message_deliveries values(?,?,'unconfirmed',?,?,null,?,?,null)")
          .run(request.origin,digest,route.channel,route.scope.pack,route.identity,target.id)
        db.exec('commit')
      } catch (error) {
        db.exec('rollback')
        throw error
      }
      try {
        const reference = await route.send(target.id,request.text,signal)
        db.prepare('update connected_message_deliveries set state=?,reference=?,body=? where origin=?')
          .run(reference ? 'sent' : 'rejected',reference,reference ? request.text : null,request.origin)
      } catch {
        // A timeout or process exit may occur after the provider accepted the send.
        // Leave the reservation in place so retries cannot send it twice.
      }
      return previous()!
    } finally { db.close() }
  }
}
