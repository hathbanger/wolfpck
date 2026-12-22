import { useState } from 'react'
import {CloudUsageNote,CloudUsageRows} from '../../ui/CloudUsage.tsx'
import type {CloudUsage} from '../../runtime/cloud-usage.ts'
import { api } from '../api.ts'
import { Button, Panel, Table, Tile } from '../charts.tsx'
import { usePoll } from '../live.ts'
import type { Money } from './spend.tsx'
import type { CostFile, costReport } from '../../runtime/cost-ledger.ts'

type Report = ReturnType<typeof costReport>
type View = { file:CostFile; revision:string; report:Report; error?:string; cloudUsage?:CloudUsage }
const dollars = new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:2})
const money = (value:number) => dollars.format(value)

export function CostLedgerPanel({modelSpend}:{modelSpend:Money}) {
  const [revision,setRevision]=useState(0)
  const {data,error}=usePoll<View>('/v1/console/costs',15000,[revision])
  const [draft,setDraft]=useState<string|null>(null)
  const [draftRevision,setDraftRevision]=useState('')
  const [problem,setProblem]=useState('')
  const [busy,setBusy]=useState(false)
  async function save() {
    if(draft===null) return
    setBusy(true);setProblem('')
    try {
      await api<View>('/v1/console/costs',{file:JSON.parse(draft),revision:draftRevision})
      setDraft(null);setRevision(n=>n+1)
    } catch (e) {setProblem(String(e))}
    finally {setBusy(false)}
  }
  if(error) return <Panel title="Operating costs">{String(error)}</Panel>
  if(!data) return <Panel title="Operating costs">Loading…</Panel>
  const {report}=data
  const {pool,attributed,unallocated,outside}=report
  return <Panel title="Operating costs">
    {data.cloudUsage && <>
      <div className="grid gap-3 md:grid-cols-3 [&_small]:block [&_small]:text-[var(--muted)] [&_strong]:text-xl [&_strong]:tabular-nums">
        <CloudUsageRows usage={data.cloudUsage}/>
      </div>
      <p className="my-3 text-[var(--muted)]"><CloudUsageNote usage={data.cloudUsage}/></p>
    </>}
    {data.error && <div role="alert" className="text-[var(--warning)] mb-3">{data.error}</div>}
    {report.entryCount===0 ? <p className="text-[var(--muted)] mb-3">Add verified subscriptions and receipts to calculate your run rate.</p> : <>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8 mb-3">
        <Tile label="Shared cost pool / month" value={money(pool.runRateMonthly)} sub={`${money(pool.fixedMonthly)} recurring + ${money(pool.variable30)} variable`} />
        <Tile label="Run rate / day" value={money(pool.runRateDaily)} sub="30-day normalization" />
        <Tile label="Run rate / week" value={money(pool.runRateWeekly)} />
        <Tile label="Allocated to Wolfpack" value={money(attributed.runRateMonthly)} sub={`${money(unallocated.runRateMonthly)} allocation unknown`} />
        <Tile label="Cash funding / month" value={money(pool.cashFundingMonthly)} sub="Commitments + variable payments + credits" />
        <Tile label="Cash paid · 30 days" value={money(pool.cash30)} sub={`${money(pool.prepaid30)} prepaid · ${money(pool.invoiced30)} invoiced`} />
        <Tile label="Monthly estimates" value={money(pool.estimateMonthly)} sub="Hardware, energy and other estimates" />
        <Tile label="Other project costs" value={money(outside.runRateMonthly)} sub={`${money(outside.estimateMonthly)} monthly estimates outside pool`} />
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 mb-3">
        <Tile label="Provider-reported model charges · 30d" value={modelSpend.reportedCostCalls ? money(modelSpend.reportedUsd ?? 0) : '—'} sub={modelSpend.reportedCostCalls ? `${modelSpend.reportedCostCalls} calls · reconcile against invoices` : 'No per-call charge receipts received'} />
        <Tile label="Estimated metered model costs · 30d" value={money(modelSpend.estimatedMeteredUsd ?? 0)} sub="Estimated using token prices" />
        <Tile label="Wolfpack share unassigned to Packs" value={money(report.unassignedPackAllocation.runRateMonthly)} />
      </div>
      <div className="text-[var(--muted)] text-xs mb-3">{report.basis}</div>
      <Table rows={report.vendors.map(v=>({...v,key:v.vendor}))} columns={[
        {key:'vendor',label:'Vendor',value:r=>r.vendor},
        {key:'fixed',label:'Recurring / mo',align:'right',value:r=>r.fixedMonthly,render:r=>money(r.fixedMonthly)},
        {key:'variable',label:'Variable · 30d',align:'right',value:r=>r.variable30,render:r=>money(r.variable30)},
        {key:'cash',label:'Cash · 30d',align:'right',value:r=>r.cash30,render:r=>money(r.cash30)},
        {key:'run',label:'Run rate / mo',align:'right',value:r=>r.runRateMonthly,render:r=>money(r.runRateMonthly)},
      ]} empty="No recorded spending" dense />
      {!!(report.pending.length||report.unconverted.length)&&<div className="mt-3 text-[var(--warning)] text-xs">
        Missing cost evidence: {[...report.pending,...report.unconverted.map(u=>`${u.label} (${u.currency} conversion)`)].join(', ')}
      </div>}
    </>}
    <div className="flex gap-2 mt-3">
      {draft===null ? <Button onClick={()=>{setDraft(JSON.stringify(data.file,null,2));setDraftRevision(data.revision);setProblem('')}}>Edit cost ledger</Button> : <>
        <Button tone="primary" disabled={busy} onClick={save}>Save costs</Button>
        <Button disabled={busy} onClick={()=>{setDraft(null);setProblem('')}}>Cancel</Button>
      </>}
    </div>
    {draft!==null&&<div className="mt-3">
      <p className="text-xs text-[var(--muted)] mb-2">Recurring commitments, dated invoices and payment receipts are separate records. Link matching invoices and cash receipts using invoiceId. Link renewal invoices and payments to a recurring commitment with recurringId. Use a pending entry when an amount is unknown. A shared account can specify its Wolfpack share and per-Pack allocation fractions.</p>
      <textarea aria-label="Cost ledger JSON" className="mono w-full min-h-64 rounded border border-[var(--line)] bg-[var(--sunken)] p-3 text-xs" spellCheck={false} value={draft} onChange={e=>setDraft(e.target.value)} />
      {problem&&<div role="alert" className="text-[var(--critical)] text-xs mt-2">{problem}</div>}
    </div>}
  </Panel>
}
