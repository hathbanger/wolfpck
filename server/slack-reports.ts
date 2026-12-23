import { z } from 'zod'
import { slackPreviews } from './slack-format.ts'
import { slackChannelId, slackTimestamp } from '../runtime/slack-channel.ts'
import type { SlackReportDestination, SlackReportJob } from '../runtime/slack-report-routines.ts'

type Origin = Omit<SlackReportDestination,'name'> & {botId?:string; channelName?:string}

type Ops = {
  pack:string
  reportOrigin:()=>Origin | undefined
  api:(method:string,args:Record<string,string | boolean | object>,signal?:AbortSignal)=>Promise<{channel?:unknown;ts?:string;messages?:unknown}>
  command:(action:string,args:Record<string,unknown>)=>Promise<unknown>
  savedReceipt:(key:string,channel:string)=>string | undefined
  saveReceipt:(key:string,channel:string,ts:string)=>void
  classify:(error:unknown)=>{code?:string;retryAfter:number} | undefined
  closed:()=>boolean
  onFailure:()=>void
  now?:()=>number
}

// A narrow adapter over the native connector. It cannot deliver generic Slack
// text and never receives credentials or exposes provider history to the agent.
export function slackReportBridge({pack,reportOrigin,api,command,savedReceipt,saveReceipt,classify,closed,onFailure,now = Date.now}:Ops) {
  const reportChannelInfo = z.object({
    id:slackChannelId, name:z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/),
    is_member:z.literal(true), is_archived:z.literal(false), is_ext_shared:z.literal(false).optional(),
    is_im:z.literal(false).optional(), is_mpim:z.literal(false).optional(),
    context_team_id:z.string().regex(/^T[A-Z0-9]+$/).optional(),
  })
  async function verifyReportChannel(origin: NonNullable<ReturnType<typeof reportOrigin>>, expected: string, signal?: AbortSignal, allowSchedulingBinding = false) {
    const {botId: _botId,channelName,...connector} = origin
    let historyVerified = false
    try {
      const response = await api('conversations.info',{channel:origin.channel},signal)
      const channel = reportChannelInfo.safeParse(response.channel)
      if (!channel.success || channel.data.id !== origin.channel || channel.data.name !== expected ||
          channel.data.context_team_id && channel.data.context_team_id !== origin.team) return
    } catch (error) {
      // The owner-configured name and existing history access can establish
      // the schedule. Posting still requires current channel audience metadata.
      if (!allowSchedulingBinding || classify(error)?.code!=='missing_scope' || channelName!==expected) throw error
      await api('conversations.history',{channel:origin.channel,include_all_metadata:true,limit:'1',oldest:String(now()/1000)},signal)
      historyVerified = true
    }
    if (JSON.stringify(reportOrigin()) !== JSON.stringify(origin)) return
    return {destination:{...connector,name:expected},historyVerified}
  }
  async function resolveReportChannel(args:Record<string,unknown>, signal:AbortSignal) {
    const origin = reportOrigin()
    if (!origin || args.pack !== pack || args.thread !== origin.thread ||
        typeof args.recipient !== 'string' || !/^#[a-z0-9][a-z0-9_-]{0,79}$/.test(args.recipient))
      return {failure:'No exact enabled Slack operator channel is bound to this Pack chat.'}
    try {
      const target = await verifyReportChannel(origin,args.recipient.slice(1),signal,true)
      if (!target) return {failure:'Slack did not verify the exact channel name, workspace, and bot membership.'}
      // Probe history narrowly: receipt recovery also has to be available.
      if (!target.historyVerified) await api('conversations.history',{channel:target.destination.channel,include_all_metadata:true,limit:'1',oldest:String(now()/1000)},signal)
      if (JSON.stringify(reportOrigin())===JSON.stringify(origin)) return {destination:target.destination}
    } catch (error) {
      return {failure:classify(error)?.code==='missing_scope'
        ? 'The connected Slack bot lacks permission to verify its channel or recover a receipt.'
        : 'Slack could not verify the scoped report channel.'}
    }
    return {failure:'The Slack channel grant changed while it was being verified.'}
  }
  const reportMetadata = 'wolfpack_scheduled_page'
  let flushingReports = false, nextReportPoll = 0
  async function flushPageReports() {
    const origin = reportOrigin()
    if (!origin || flushingReports || nextReportPoll > now()) return
    flushingReports = true
    nextReportPoll = now()+60_000
    try {
      const {botId: _botId,channelName: _channelName,...connector} = origin
      const queue = await command('slackRoutineReportQueue',{pack,connector}) as
        {destination:SlackReportDestination;jobs:SlackReportJob[]}[]
      for (const {destination,jobs} of queue) {
        if (destination.team!==connector.team || destination.thread!==connector.thread || destination.channel!==connector.channel ||
            destination.app!==connector.app || destination.bot!==connector.bot ||
            origin.channelName!==undefined && destination.name!==origin.channelName) continue
        let audienceVerified = false
        try { audienceVerified = !!await verifyReportChannel(origin,destination.name) }
        catch (error) { if (classify(error)?.code!=='missing_scope') throw error }
        for (const job of jobs.slice(0,5)) {
          if (JSON.stringify(reportOrigin())!==JSON.stringify(origin)) return
          const binding = {pack,destination,tick:job.tick}
          const event = 'report/'+job.key
          const confirm = async (ts:string,attempt:number) => {
            if (closed()) return
            saveReceipt(event,destination.channel,ts)
            await command('slackRoutineReportSettle',{...binding,attempt,result:{state:'confirmed',ts}})
          }
          if (job.startedAt !== undefined && job.attempt !== undefined) {
            const saved = savedReceipt(event,destination.channel)
            if (saved) {await confirm(saved,job.attempt); continue}
            // No repost after a lost ACK. A read from this exact channel and
            // bot, with the original metadata key, can settle the fence.
            let matches: {ts:string}[] = []
            try {
              const history = await api('conversations.history',{
                channel:destination.channel,include_all_metadata:true,limit:'100',
                oldest:String(job.startedAt/1000-5),latest:String(job.startedAt/1000+120),
              })
              matches = Array.isArray(history.messages) ? history.messages.filter(message=>
                (message?.user===origin.bot || !!origin.botId && message?.bot_id===origin.botId) && message.metadata?.event_type===reportMetadata &&
                message.metadata?.event_payload?.slot===job.key && slackTimestamp.safeParse(message.ts).success) : []
            } catch { /* Leave the send fenced when Slack cannot verify it. */ }
            if (matches.length===1) await confirm(matches[0].ts,job.attempt)
            else if (!closed()) await command('slackRoutineReportSettle',{...binding,attempt:job.attempt,result:{state:'unconfirmed'}})
            return // Slack histories can be limited to one request per minute.
          }
          if (!audienceVerified) continue
          const [claimed] = await command('slackRoutineReportClaim',binding) as SlackReportJob[]
          if (!claimed?.attempt) continue
          if (JSON.stringify(reportOrigin())!==JSON.stringify(origin)) {
            if (!closed()) await command('slackRoutineReportSettle',{...binding,attempt:claimed.attempt,result:{state:'retry',delay:60_000}})
            return
          }
          let ts: string
          try {
            const receipt = await api('chat.postMessage',{
              channel:destination.channel,text:'Scheduled report: '+claimed.url,...slackPreviews({text:claimed.url}),
              parse:'none',mrkdwn:false,metadata:{event_type:reportMetadata,event_payload:{slot:claimed.key}},
            })
            if (receipt.channel!==destination.channel || !receipt.ts || !slackTimestamp.safeParse(receipt.ts).success)
              throw Error('Slack report delivery receipt is uncertain.')
            ts = receipt.ts
          } catch (error) {
            const rejection = classify(error)
            if (rejection && !closed()) {
              // Only explicit no-effect provider rejections can reopen a claim.
              const result = ['ratelimited','rate_limited'].includes(rejection.code ?? '')
                ? {state:'retry',delay:Math.min(86_400_000,Math.max(0,Math.ceil(rejection.retryAfter)))}
                : ['not_in_channel','channel_not_found','is_archived','missing_scope','invalid_auth',
                    'token_revoked','account_inactive','no_permission'].includes(rejection.code ?? '')
                  ? {state:'rejected'} : undefined
              if (result) await command('slackRoutineReportSettle',{...binding,attempt:claimed.attempt,result})
            }
            return
          }
          await confirm(ts,claimed.attempt)
        }
      }
    } catch { if (!closed()) onFailure() }
    finally { flushingReports = false }
  }
  return {resolveReportChannel,flushPageReports}
}
