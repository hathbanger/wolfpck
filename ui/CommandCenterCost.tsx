import { useEffect, useState } from 'react'
import { CloudUsageNote, CloudUsageRows } from './CloudUsage'
import { ArrowUpRight, RefreshCw, TrendingDown } from 'lucide-react'
import { api } from './api'
import { startVisibleInterval } from './visible-interval'
import type { CommandCenterCostView } from '../runtime/command-center-cost'

const preciseUsd = (value:number|undefined) => value===undefined?'—':new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:5}).format(value)
const dollars = new Intl.NumberFormat('en-US', {style:'currency',currency:'USD',maximumFractionDigits:2})
const money = (value: number | null | undefined) => value == null ? '—' : dollars.format(value)
const percent = (count: number, total: number) => total ? Math.round(count / total * 100) + '%' : '—'
const perCall = (value: {apiReferenceUsd:number|null;referencePricedCalls:number}) => value.apiReferenceUsd==null || !value.referencePricedCalls ? '—' : dollars.format(value.apiReferenceUsd/value.referencePricedCalls)
const ms = (value: unknown) => typeof value === 'number' ? (value / 1000).toFixed(1) + 's' : '—'

type Target = { pack: string; thread: string; event?: string }

export function CommandCenterCost({openChat}: {openChat:(target:Target)=>void}) {
  const [data,setData] = useState<CommandCenterCostView>()
  const [error,setError] = useState('')
  const [refresh,setRefresh] = useState(0)
  const [details,setDetails] = useState(false)
  useEffect(()=>{
    let live=true, reading:Promise<void>|undefined
    const load=()=>reading ??= api.command('commandCenterCost').then((value:CommandCenterCostView)=>{
      if(live){setData(value);setError('')}
    }).catch(()=>{if(live)setError('Cost information is unavailable. Check your connection or server version.')})
      .finally(()=>{reading=undefined})
    void load()
    const stop=startVisibleInterval(()=>void load(),300_000,{refreshOnWake:true})
    return ()=>{live=false;stop()}
  },[refresh])
  const current=data?.evidence?.coverage.current
  const previous=data?.evidence?.coverage.previous
  const cohort=data?.evidence?.cohorts[0]
  const evaluation=data?.evaluations[0]
  const prior=data?.priorPool
  const pool=data?.pool
  return <section className="center-cost" aria-labelledby="center-cost-title">
    <header className="center-cost-header">
      <div><h2 id="center-cost-title">Cost &amp; efficiency</h2><p className="command-center-meta">Operating costs and model efficiency across your Packs</p></div>
      <div className="center-cost-actions">
        <button type="button" className="center-cost-refresh" onClick={()=>setRefresh(n=>n+1)} aria-label="Refresh costs"><RefreshCw size={16}/></button>
        {data?.meter&&<button type="button" className="command-center-primary" onClick={()=>openChat(data.meter!.target)}>Chat with Meter <ArrowUpRight size={14}/></button>}
      </div>
    </header>
    {error&&<p className="command-center-error" role="alert">{error}</p>}
    {!data&&!error&&<p role="status" className="command-center-empty">Loading costs…</p>}
    {data&&pool&&<>
      {data.error&&<p role="alert" className="command-center-error">{data.error}</p>}
      {data.entryCount>0&&!data.error ? <div className="center-cost-grid">
        <div className="center-cost-main"><small>Shared operating run rate</small><strong>{money(pool.runRateMonthly)}<span> / mo</span></strong><small>{money(pool.runRateDaily)} / day · {money(pool.fixedMonthly)} recurring</small></div>
        <div><small>Cash funding / month</small><strong>{money(pool.cashFundingMonthly)}</strong><small>{money(pool.prepaid30)} prepaid in 30d</small></div>
        <div><small>Verified cash paid · 30d</small><strong>{money(pool.cash30)}</strong><small>{money(pool.estimateMonthly)} / mo hardware and other estimates</small></div>
      </div> : <p className="command-center-empty">Add verified cost entries in the Models &amp; tokens console to calculate your run rate.</p>}
      {data.cloudUsage&&<>
        <div className="center-cost-evidence"><CloudUsageRows usage={data.cloudUsage}/></div>
        <p className="center-cost-notice"><CloudUsageNote usage={data.cloudUsage}/></p>
      </>}
      <div className="center-cost-evidence">
        <div><small>API-reference usage · 7d</small><strong>{money(current?.apiReferenceUsd)}</strong><small>Previous 7d {money(previous?.apiReferenceUsd)} · {current?percent(current.measured,current.calls):'—'} measured calls</small></div>
        <div><small>Provider-reported charges · 7d</small><strong>{money(current?.reportedUsd)}</strong><small>{current?.reportedCostCalls??0} charge receipts · reconcile against invoices</small></div>
        <div><small>Operating rate 7d ago</small><strong>{data.entryCount&&!data.error?money(prior?.runRateMonthly):'—'}</strong><small>{pool&&prior&&data.entryCount&&!data.error?`${money(Math.abs(pool.runRateMonthly-prior.runRateMonthly))} ${pool.runRateMonthly<prior.runRateMonthly?'lower':pool.runRateMonthly>prior.runRateMonthly?'higher':'change'} · as recorded`:'Historical ledger comparison'}</small></div>
      </div>
      {data.evidenceError&&<p className="command-center-meta" role="status">{data.evidenceError} {data.evidence?`Showing the measurement from ${new Date(data.evidence.asOf).toLocaleTimeString()}.`:''}</p>}
      {data.evidence?.priceError&&<p className="command-center-meta">{data.evidence.priceError}</p>}
      <p className="center-cost-notice">API-reference dollars estimate the value of model usage. Cash savings require reconciled charges and comparable accepted work.</p>
      <div className="center-cost-columns">
        <div>
          <h3>Top model cost drivers <small>7 days · API reference</small></h3>
          {data.evidence?.leaders.length?<ul className="center-cost-leaders">{data.evidence.leaders.map((leader,i)=><li key={i}>
            <div><strong>{leader.member}</strong> <small>{leader.pack}</small><span>{money(leader.apiReferenceUsd)}</span></div>
            <div className="center-cost-bar" aria-hidden="true"><i style={{width:percent(leader.apiReferenceUsd,current?.apiReferenceUsd??0)}}/></div>
          </li>)}</ul>:<p className="command-center-empty">No measured model costs yet.</p>}
          {cohort&&cohort.current&&<div className="center-cost-cohort"><strong>{cohort.member} · {cohort.model}</strong><small>{cohort.surface} · {cohort.tier} · {Number(cohort.current.calls)} calls · {percent(Number(cohort.current.measured),Number(cohort.current.calls))} measured</small><small>Reference per priced call {perCall(cohort.current)}{cohort.previous&&` · prior ${perCall(cohort.previous)}`}</small><small>p50 {ms(cohort.current.p50Ms)} · p90 {ms(cohort.current.p90Ms)} · {String(cohort.current.failed??0)} failed</small>{cohort.previous&&<small>Prior window p50 {ms(cohort.previous.p50Ms)} · p90 {ms(cohort.previous.p90Ms)} · {String(cohort.previous.calls)} calls · {String(cohort.previous.failed??0)} failed</small>}</div>}
        </div>
        <div>
          <h3><TrendingDown size={17} aria-hidden="true"/> Efficiency recommendations</h3>
          {data.meter?.recommendation?.changes.length?<ul className="center-cost-recommendations">{data.meter.recommendation.changes.slice(0,3).map((change,i)=><li key={i}><strong>{change.title}</strong><small>{change.detail}</small></li>)}</ul>:<p className="command-center-empty">{data.meter?"Meter is collecting comparable evidence for its next recommendation.":"Meter is unavailable in this Workshop."}</p>}
          <div className="center-cost-evaluation">
            <h3>Matched evaluation</h3>
            {evaluation?<><strong>{evaluation.subject} · {evaluation.verdict==='accepted'?'Accepted':evaluation.verdict==='acceptance_failed'?'Acceptance failed':'Acceptance pending'}</strong>
              <div>{evaluation.provenance==='owner_transcribed'?'Owner-transcribed from Gauge report':'Gauge-recorded evaluation'}</div>
              <div>{evaluation.baseline.model} · {evaluation.baseline.accepted}/{evaluation.cases} accepted ({evaluation.baseline.attempted} read) · {ms(evaluation.baseline.p50Ms)} / {ms(evaluation.baseline.p90Ms)}</div>
              <div>{evaluation.candidate.model} · {evaluation.candidate.accepted}/{evaluation.cases} accepted ({evaluation.candidate.attempted} read) · {ms(evaluation.candidate.p50Ms)} / {ms(evaluation.candidate.p90Ms)}</div>
              <div>Reference cost {preciseUsd(evaluation.baseline.referenceUsd)} ({evaluation.baseline.referencePricedCases??0}/{evaluation.cases} priced) → {preciseUsd(evaluation.candidate.referenceUsd)} ({evaluation.candidate.referencePricedCases??0}/{evaluation.cases} priced)</div>
              <div>{evaluation.finding}</div>
              <button type="button" className="center-cost-link" onClick={()=>openChat(evaluation.target)}>Open Gauge’s evidence <ArrowUpRight size={14}/></button>
            </>:<p className="center-cost-notice">Acceptance pending · no matched evaluation recorded.</p>}
            {evaluation?.referenceReduction!=null&&<div>Accepted matched reference reduction {preciseUsd(evaluation.referenceReduction)}</div>}
            <strong>Cash savings unverified</strong>
          </div>
          {data.meter?.recommendation&&<button type="button" className="center-cost-link" onClick={()=>openChat(data.meter!.recommendation!.target)}>Open Meter’s latest brief <ArrowUpRight size={14}/></button>}
          {data.evaluations.length>1&&<details className="center-cost-evaluation"><summary>All matched evaluations ({data.evaluations.length})</summary>
            <ul>{data.evaluations.map(row=><li key={`${row.target.thread}:${row.key}:${row.updated}`}>
              <strong>{row.candidate.model} · {row.subject}</strong>
              <div>{row.candidate.accepted}/{row.cases} accepted · {ms(row.candidate.p50Ms)} / {ms(row.candidate.p90Ms)} vs {row.baseline.model} · {ms(row.baseline.p50Ms)} / {ms(row.baseline.p90Ms)}</div>
              <button type="button" className="center-cost-link" onClick={()=>openChat(row.target)}>Evidence <ArrowUpRight size={14}/></button>
            </li>)}</ul>
          </details>}
          {!!data.placements?.length&&<div className="center-cost-evaluation">
            <h3>Recent model placement</h3>
            <ul>{data.placements.map(row=><li key={`${row.pack}:${row.task}`}><strong>{row.packName} · {row.memberName}</strong>
              <div>{row.fallback?.model??(row.decision==='rollback'||row.decision==='baseline'?row.primary.model:row.candidate?.model??row.primary.model)} · {row.decision} · {row.taskClass.replaceAll('-',' ')}</div>
              <small>{row.reason.replaceAll('-',' ')}{row.evaluation&&` · ${row.evaluation}`}</small>
            </li>)}</ul>
          </div>}
        </div>
      </div>
      <button type="button" className="center-cost-link" aria-expanded={details} onClick={()=>setDetails(!details)}>{details?'Hide cost details':'Show cost details'}</button>
      {details&&<div className="center-cost-details">
        <p>Attributed to Wolfpack {money(data.attributed.runRateMonthly)} / mo · allocation unknown {money(data.unallocated.runRateMonthly)} / mo</p>
        <ul>{data.vendors.map(v=><li key={v.vendor}>{v.vendor}<span>{money(v.runRateMonthly)} / mo{v.prepaid30>0&&` · ${money(v.prepaid30)} prepaid`}</span></li>)}</ul>
        {!!data.missing.length&&<><h3>Missing cost evidence</h3><ul>{data.missing.map((label,i)=><li key={i}>{label}</li>)}</ul></>}
      </div>}
      <small className="command-center-meta">Updated {new Date(data.asOf).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})} · model measurements refreshed every five minutes</small>
    </>}
  </section>
}
