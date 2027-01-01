import { repairPlaces } from './repair-places.ts'
import { extraCheckPlaces } from './watch-places.ts'
import { githubLimitedUntil } from './apps/github-read.ts'
import { useLiveGoalReader } from './authority/goal-reader.ts'
import { useLiveSharingReader } from './authority/sharing.ts'
import { finishOwnerGoalTurn,goalForTask } from './durable-goals.ts'
import { deliverCouncilIssue,prepareCouncilOutputs } from './council-outputs.ts'
import { deliverCouncilRequests } from './council-convene.ts'
import { DeploymentSteering,ownerTasks } from './deployment-steering.ts'
import { pauseForUpdate } from './restart-recovery.ts'
import { reconcileConversationCancellation } from './conversation-work.ts'
import { refreshIssueBatch,cancelIssueWorkers,issueBuildLimit,syncIssueBatchLiveMessage } from './issue-batches.ts'
import { modelReviewStillAuthorized } from './workshop/model-finding.ts'
import { supersededReview } from './task-inbox.ts'
import { RoutineQuotaPacer } from './routine-quota-pacing.ts'
import { JobBudgetError } from './store.ts'
import { publicIssueHandoffAllowed } from './public-issue-handoff.ts'
import { settleWaitingTeams } from './parallel-consultations.ts'
import { randomUUID as uuid } from 'node:crypto'
import { scrub } from './credential-redaction.ts'
import { join } from 'node:path'
import { Pack,limits,digest } from './store.ts'
import { canSendTeamNote,dispatchTeamMessages,jobPaused } from './team-messages.ts'
import {
accountTurn,
accountAppServerAvailable,
accountAppServerTurn,
assertAccountIdle
} from './codex-account.ts'
import { runPi } from './pi.ts'
import type { PackEnvelope as Envelope } from './pack-envelope.ts'
import type { PeerConnection } from './extensions/api.ts'
import { currentPeerTransport } from './peer-transport.ts'
import { tickSides } from './side-work.ts'
import type { OracleStores } from './oracle/store.ts'
import { councilTick } from './council.ts'
import { roundTick } from './group-room.ts'
import { buildContext } from './turn/context.ts'
import { executeTurn } from './turn/execute.ts'
import { failTurn } from './turn/failure.ts'
import type { Turn } from './turn/plan.ts'
import { ReviewHeadChanged } from './turn/review-head.ts'
import { selectBinding } from './turn/select-binding.ts'
import { settleTurn } from './turn/settle.ts'
import { returnUnusedAnswer } from './authority/card-answer.ts'
import { runSpecialJob } from './turn/special-job.ts'
export type Broker = (op: string, args: Record<string, any>, signal?: AbortSignal) => Promise<any>
type Row = Record<string, any>
const reportTurnFault = (error: unknown) =>
  console.error('Task failure could not be recorded:', scrub(error instanceof Error ? error.stack ?? error.message : 'unexpected error').slice(0, 1000))

export class Engine {
  readonly deploymentSteering = new DeploymentSteering()
  readonly ownerTasks = ownerTasks
  private readonly routineQuota = new RoutineQuotaPacer()
  packs: Set<Pack>
  /** Each Pack's Oracle, by Pack. Kept apart from `packs`, which much of Wolfpack lists. */
  readonly oracles: OracleStores = new Map()
  broker: Broker
  // A task ID is local to a Pack and survives retries. The claimed row belongs
  // to exactly one run, so its cleanup cannot release a different attempt.
  active = new Map<Row, { p: Pack; t: Row; abort: AbortController }>()
  peers = new Map<string, Promise<PeerConnection>>()
  sending = new Set<string>()
  readonly runModel: typeof runPi
  readonly codexAccount: {
    available: typeof accountAppServerAvailable
    turn: typeof accountAppServerTurn
    plainTurn?: typeof accountTurn
  }
  constructor(packs: Set<Pack>, broker: Broker, runModel = runPi, codexAccount: Engine['codexAccount'] = {
    available: accountAppServerAvailable,
    turn: accountAppServerTurn,
  }) {
    this.runModel = runModel
    this.codexAccount = codexAccount
    this.packs = packs
    this.broker = broker
  }
  async peer(p: Pack, id: string) {
    const key = p.id + id
    let entry = this.peers.get(key)
    if (entry && !(await entry).alive()) {
      if (this.peers.get(key) === entry) this.peers.delete(key)
      entry = this.peers.get(key)
    }
    if (!entry) {
      entry = currentPeerTransport().open(join(p.dir, 'identities', id), (from, msg) => {
        try {
          p.receive(id, from, msg)
        } catch {
          p.run(
            "insert into rejection values('unaccepted peer envelope',1) on conflict(reason) do update set count=count+1",
          )
        }
      })
        .then((peer) => {
          const agent = p.rows(
            'select peer from active_agents where id=?',
            id,
          )[0]
          if (!agent || (agent.peer && agent.peer !== peer.peer)) {
            peer.close()
            throw Error('Membership identity changed')
          }
          p.run('update agents set peer=? where id=?', peer.peer, id)
          return peer
        })
        .catch((e) => {
          if (this.peers.get(key) === entry) this.peers.delete(key)
          throw e
        })
      this.peers.set(key, entry)
    }
    return entry
  }
  async deliver(p: Pack, row: Row) {
    this.sending.add(row.id)
    const body: Envelope = JSON.parse(row.body)
    const expired = () => body.expires <= Date.now() && !p.peerReceiptParent(body)
    const waitForReceipt = () => {
      if (body.kind === 'receipt' || !p.hasPeerInbox(body)) return false
      // Don't retransmit a saved message while its committed ACK is in flight.
      p.run("update outbox set state='awaiting_receipt',next=? where id=? and state in ('queued','unknown','awaiting_receipt','attempting')", body.expires, row.id)
      return true
    }
    try {
      if (body.kind === 'note' && !canSendTeamNote(p,body.from,body.to)) {
        p.run("update outbox set state='cancelled' where id=?",row.id)
        return
      }
      if (body.kind === 'note' && p.one('select paused from pack').paused) return
      if (body.kind === 'note' && jobPaused(p, body.task)) {
        // It steps aside, so messages of other jobs are not kept waiting behind it.
        p.run('update outbox set next=? where id=?',Date.now()+5000,row.id)
        return
      }
      if (
        expired() ||
        p.one('select cancelled from roots where id=?', body.root).cancelled
      ) {
        if (row.state==='queued' || !p.rows('select 1 from conversation_work w join tasks t on t.id=w.task where t.root=?',body.root).length)
          p.run("update outbox set state='expired' where id=? and state=?",row.id,row.state)
        else p.run("update outbox set state='unknown',next=? where id=? and state=?",Date.now()+3600000,row.id,row.state)
        return
      }
      if (waitForReceipt()) return
      if (!p.run(
        "update outbox set state='attempting',tries=tries+1,next=? where id=? and state=?",
        Date.now() + 6000,
        row.id,
        row.state,
      ).changes) return
      const [from, to] = await Promise.all([
        this.peer(p, body.from),
        this.peer(p, body.to),
      ])
      // The owner can remove a member while either connection is starting.
      if (
        p.one('select state from outbox where id=?', row.id).state !== 'attempting' ||
        p.one('select cancelled from roots where id=?',body.root).cancelled ||
        body.kind === 'note' && !canSendTeamNote(p,body.from,body.to)
      ) {
        p.run("update outbox set state='cancelled' where id=? and state='attempting'",row.id)
        return
      }
      if (body.kind === 'note' && (p.one('select paused from pack').paused || jobPaused(p, body.task))) {
        p.run("update outbox set state='queued',tries=max(tries-1,0) where id=? and state='attempting'",row.id)
        return
      }
      if (expired()) {
        p.run("update outbox set state='expired' where id=? and state='attempting'", row.id)
        return
      }
      if (waitForReceipt()) return
      if (body.kind === 'question' && (!modelReviewStillAuthorized(p, body.task, body.from, body.to) ||
          !publicIssueHandoffAllowed(p, body.task))) {
        p.run("update outbox set state='expired' where id=? and state='attempting'", row.id)
        return
      }
      const accepted = await from.send(to, body)
      p.run(
        "update outbox set state=? where id=? and state='attempting'",
        accepted ? 'awaiting_receipt' : 'unknown',
        row.id,
      )
    } catch {
      p.run(
        "update outbox set state='unknown' where id=? and state='attempting'",
        row.id,
      )
    } finally {
      this.sending.delete(row.id)
    }
  }
  private checkingIssueBatches = new Set<string>()
  private councilDeliveries = new Set<string>()
  private lastOrdinaryClaim?: Pack
  get inFlight() {
    return this.active.size + this.sending.size + this.checkingIssueBatches.size + this.councilDeliveries.size
  }
  tick(admit = true) {
    // Start after the Pack that received the last ordinary slot. Full ticks
    // leave the cursor alone until another slot actually becomes available.
    const packs = [...this.packs].flatMap((p) => [p, ...(this.oracles.has(p) ? [this.oracles.get(p)!] : [])])
    const start = packs.findIndex(p => p === this.lastOrdinaryClaim) + 1
    for (const p of [...packs.slice(start), ...packs.slice(0, start)]) {
      p.tx(() => settleWaitingTeams(p))
      tickSides(p)
      councilTick(p)
      roundTick(p)
      deliverCouncilRequests(p)
      prepareCouncilOutputs(p)
      if (admit && !this.councilDeliveries.has(p.id) &&
          p.rows("select 1 from council_issue_outputs where state in ('queued','posting') and (select paused from pack)=0 limit 1").length) {
        this.councilDeliveries.add(p.id)
        void deliverCouncilIssue(p).catch(error=>console.error('Council issue delivery:',error.message))
          .finally(()=>this.councilDeliveries.delete(p.id))
      }
      for (const batch of admit ? p.rows(`select b.* from issue_batches b join tasks t on t.id=b.task,pack
        where (t.state='cancelled' and b.next_check>0) or
          (t.state='waiting_for_teammate' and pack.paused=0 and b.next_check<=? and t.id not in (select task from task_pauses))`,Date.now()) : []) {
        if (this.checkingIssueBatches.has(batch.task)) continue
        if (p.one('select state from tasks where id=?',batch.task).state==='cancelled') {
          p.tx(() => {
            cancelIssueWorkers(p,batch)
            p.run("update issue_batches set next_check=0 where task=?",batch.task)
          })
          continue
        }
        this.checkingIssueBatches.add(batch.task)
        void refreshIssueBatch(p,batch,AbortSignal.timeout(60_000))
          .catch(error => console.error('Issue batch verification:', error instanceof Error ? error.message : 'unexpected error'))
          .finally(() => this.checkingIssueBatches.delete(batch.task))
      }
      if (admit) dispatchTeamMessages(p)
      for (const row of admit ? p.rows(
        "select * from outbox where state in ('queued','unknown','awaiting_receipt') and tries<=? and next<=? order by rowid limit 3",
        limits.retries,
        Date.now(),
      ) : []) {
        if (!this.sending.has(row.id)) void this.deliver(p, row)
      }
      p.run(
        "update outbox set state='unknown' where state='awaiting_receipt' and tries>? and next<=?",
        limits.retries,
        Date.now(),
      )
      for (const sw of p.rows('select * from switches')) {
        if (
          [...this.active.values()].some(
            (r) => r.p === p && r.t.thread === sw.thread,
          )
        )
          continue
        if (
          p.rows(
            "select o.id from operations o join tasks t on t.id=o.task where t.thread=? and o.state in ('executing','unknown')",
            sw.thread,
          ).length
        )
          continue
        const channel = p.one('select * from threads where id=?', sw.thread)
        try {
          assertAccountIdle(p.dir, channel.owner)
        } catch {
          continue
        }
        p.tx(() => {
          if (
            sw.grant_ref &&
            !p.rows(
              'select ref from grants where ref=? and enabled=1',
              sw.grant_ref,
            ).length
          ) {
            p.run('delete from switches where thread=?', sw.thread)
            p.event(sw.thread, null, 'system', 'error', {
              text: 'Pending switch cancelled after grant revocation',
            })
          } else p.applySwitch(channel, sw.binding)
        })
      }
      for (const { p: owner, t, abort } of this.active.values())
        if (p === owner) {
          p.settleSleep()
          const usage = p.one(
            "select r.budget_windows,r.ms+coalesce(sum(?-t.started-t.slept),0) used from roots r left join tasks t on r.id=t.root and t.state='running' where r.id=?",
            Date.now(),
            t.root,
          )
          if (p.one('select state from tasks where id=?', t.id).state === 'cancelled' || usage.used >= limits.computeMs * usage.budget_windows) abort.abort(usage.used >= limits.computeMs * usage.budget_windows ? new JobBudgetError() : undefined)
          else if (!abort.signal.aborted && supersededReview(p,t)) abort.abort(new ReviewHeadChanged())
        }
      for (;;) {
        // Further checks of an agent that already runs one have places of their own, like builds.
        const extra = [...this.active.values()].filter(r=>r.t.extraCheck).length
        if (!admit || this.active.size - extra >= limits.global + issueBuildLimit) break
        const issueBuilds = [...this.active.values()].filter(r=>r.t.issueBuild).length
        const activeTasks = [...this.active.values()].filter(r => r.p === p).map(r => r.t.id)
        const ordinary = this.active.size-issueBuilds-extra
        const elsewhere = this.runningBeside(p)
        const repairs = [...this.active.values()].filter((r) => r.t.watchedRepair).length
        if (this.isOracle(p) && (activeTasks.length >= limits.oracle || activeTasks.length + elsewhere >= limits.pack - limits.ownerPlaces)) break
        const t = this.routineQuota.claim(p, activeTasks, ordinary<limits.global, issueBuilds<issueBuildLimit, Date.now(), ordinary<limits.global-1, elsewhere, repairs < repairPlaces && ordinary < limits.global - 1, !githubLimitedUntil(), extra < extraCheckPlaces && ordinary + extra < limits.global)
        if (!t) break
        if (!t.issueBuild && !t.extraCheck) this.lastOrdinaryClaim = p
        const buildBatch=t.issueBuild && p.rows('select batch from issue_batch_items where worker=? limit 1',t.id)[0]?.batch
        if (buildBatch) syncIssueBatchLiveMessage(p,buildBatch)
        const abort = new AbortController()
        this.active.set(t, { p, t, abort })
        void this.run(p, t, abort).catch(error => reportTurnFault(error))
      }
    }
  }
  private isOracle(p: Pack) {
    return !this.packs.has(p)
  }
  /** A Pack and its Oracle share one set of places, but each database only counts its own jobs. */
  private runningBeside(p: Pack) {
    const beside = this.oracles.get(p) ?? [...this.oracles].find(([, store]) => store === p)?.[0]
    return [...this.active.values()].filter((r) => r.p === beside && !r.t.issueBuild && !r.t.extraCheck).length
  }
  removeMember(p: Pack, id: string) {
    const replies = p.tx(() => p.removeMember(id))
    this.releaseMember(p,id)
    return replies
  }
  releaseMember(p:Pack,id:string) {
    for (const r of this.active.values()) {
      if (
        r.p === p &&
        p.one('select state from tasks where id=?', r.t.id).state ===
          'cancelled'
      )
        r.abort.abort()
    }
    const key = p.id + id
    const peer = this.peers.get(key)
    if (peer) {
      this.peers.delete(key)
      void peer.then(
        (connection) => connection.close(),
        () => {},
      )
    }
  }
  stop(p: Pack, root?: string) {
    for (const r of this.active.values())
      if (r.p === p && (!root || r.t.root === root)) r.abort.abort()
  }
  /** Stop work that can safely continue after an update. Anything mid-step keeps running and is tried again on the next tick. */
  pauseForUpdate() {
    for (const { p, t, abort } of this.active.values())
      if (!abort.signal.aborted && pauseForUpdate(p, t as Row & { id: string; epoch: number; root: string; owner: string })) abort.abort()
  }
  stopTaskAttempts(p: Pack, ids: string[]) {
    for (const attempt of this.active.values())
      if (attempt.p === p && ids.includes(attempt.t.id)) attempt.abort.abort()
  }
  contribute(p: Pack, t: Row, text: string, verbatim = false) {
    const question = p.one(
      "select body from outbox where json_extract(body,'$.task')=? and json_extract(body,'$.kind')='question'",
      t.id,
    )
    const q: Envelope = JSON.parse(question.body)
    const consult = p.rows(
      'select child from consultations where child=?',
      t.id,
    )[0]
    const artifact = consult ? undefined : { id: uuid(), version: digest(text) }
    if (artifact)
      p.run(
        "insert into reports values(?,?,?,?,'proposed')",
        artifact.id,
        t.id,
        artifact.version,
        text,
      )
    p.queue({
      ...q,
      ...(verbatim ? { verbatim: true as const } : {}),
      artifact,
      kind: 'answer',
      id: uuid(),
      from: q.to,
      to: q.from,
      parent: q.id,
      text: text.slice(0, 8000),
      expires: Date.now() + 3600000,
    })
  }
  async run(p: Pack, t: Row, controller: AbortController): Promise<void> {
    // An engine given a stand-in model must not reach a live one.
    if (this.codexAccount.turn === accountAppServerTurn) {
      useLiveSharingReader(p)
      useLiveGoalReader(p)
    }
    // The durable verdict can commit just before a crash publish/finish boundary.
    if (goalForTask(p,t.id)?.state==='done') {
      try {
        p.tx(()=>{
          p.guard(t)
          const verdict = p.rows(`select rowid, json_extract(body,'$.finalText') text from events
            where task=? and kind='goal_assessment' and json_extract(body,'$.verdict')='met' order by rowid desc limit 1`,t.id)[0]
          if (verdict?.text && !p.rows(`select 1 from events where task=? and author=? and kind='text' and rowid>?`,t.id,t.owner,verdict.rowid).length)
            p.event(t.thread,t.id,t.owner,'text',{text:verdict.text+'\n\n_Wolfpack assessed the scoped evidence and closed this goal._'})
          p.finish(t,finishOwnerGoalTurn(p,t.id))
        })
      } finally { this.active.delete(t) }
      return
    }
    const turn: Turn = { engine: this, p, t, controller }
    const selection = selectBinding(turn)
    try {
      const job = await runSpecialJob(turn, selection)
      if (!job) return
      const context = await buildContext(turn, { ...selection, ...job })
      if (!context) return
      const reply = await executeTurn(turn, context)
      if (!reply) return
      await returnUnusedAnswer(p, t, controller.signal)
      settleTurn(turn, { ...context, ...reply })
    } catch (e) {
      try { failTurn(turn, selection, e) }
      catch (fault) {
        // One task that cannot record its failure must not stop the server for every Pack.
        reportTurnFault(fault)
        p.tx(() => p.finish(t, 'blocked'))
      }
    } finally {
      selection.timeout.clear()
      this.active.delete(t)
      p.tx(()=>reconcileConversationCancellation(p,t.root))
      p.run("update issue_batches set next_check=0 where task in (select i.batch from issue_batch_items i join tasks lead on lead.id=i.batch where i.worker=? and lead.state='waiting_for_teammate')",t.id)
    }
  }
}
