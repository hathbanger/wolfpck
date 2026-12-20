import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { z } from 'zod'

const date = z.number().int().positive().max(8_640_000_000_000_000)
const label = z.string().trim().min(1).max(160)
const amount = z.number().finite().max(10_000_000).min(-10_000_000)
const category = z.enum(['subscription', 'model_usage', 'infrastructure', 'prepaid', 'hardware', 'electricity', 'other'])
const scope = z.enum(['wolfpack', 'shared', 'outside'])
const common = {
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/),
  vendor: label, label, category, scope,
  provider: z.string().trim().min(1).max(64).optional(),
  // The account may also serve other applications. Unknown allocation is not zero cost.
  share: z.number().finite().min(0).max(1).optional(),
  packShares: z.record(z.uuid(), z.number().finite().min(0).max(1)).optional(),
  source: z.strictObject({ type: z.enum(['receipt', 'invoice', 'provider_rate', 'measurement', 'owner_estimate']), reference: z.string().trim().min(1).max(400), checkedAt: date }),
}
const money = { amount, currency: z.string().regex(/^[A-Z]{3}$/), usdRate: z.number().finite().positive().max(10_000).optional() }
const line = z.discriminatedUnion('kind', [
  z.strictObject({ ...common, ...money, kind: z.literal('recurring'), cadence: z.enum(['monthly', 'annual']), startsAt: date, endsAt: date.optional() }),
  z.strictObject({ ...common, ...money, kind: z.literal('cash'), paidAt: date, receiptId: z.string().trim().min(1).max(160), invoiceId: z.string().trim().min(1).max(160).optional(), recurringId: common.id.optional() }),
  z.strictObject({ ...common, ...money, kind: z.literal('invoice'), issuedAt: date, invoiceId: z.string().trim().min(1).max(160), recurringId: common.id.optional() }),
  z.strictObject({ ...common, ...money, kind: z.literal('estimate'), cadence: z.enum(['monthly', 'annual']), startsAt: date, endsAt: date.optional() }),
  z.strictObject({ ...common, kind: z.literal('pending') }),
]).superRefine((entry, ctx) => {
  if (entry.scope !== 'shared' && entry.share !== undefined) ctx.addIssue({ code: 'custom', message: 'A share is only valid for a shared account.' })
  if (entry.packShares && (entry.scope === 'outside' || Object.values(entry.packShares).reduce((a,b) => a+b, 0) > 1+1e-9))
    ctx.addIssue({ code: 'custom', message: 'Pack allocations must total at most 100% of the Wolfpack share.' })
  if (entry.kind === 'pending') return
  if (entry.currency === 'USD' && entry.usdRate !== undefined && entry.usdRate !== 1)
    ctx.addIssue({ code: 'custom', message: 'USD conversion must be 1.' })
  if ((entry.kind==='recurring'||entry.kind==='estimate') && (entry.amount < 0 || entry.endsAt !== undefined && entry.endsAt <= entry.startsAt))
    ctx.addIssue({ code: 'custom', message: 'Recurring costs need a nonnegative amount and valid dates.' })
  if (entry.kind === 'cash' && entry.source.type !== 'receipt')
    ctx.addIssue({ code: 'custom', message: 'Cash entries require a receipt; use an invoice, recurring commitment or estimate for other amounts.' })
  if(entry.kind==='invoice'&&entry.source.type!=='invoice')
    ctx.addIssue({code:'custom',message:'An invoice entry requires invoice evidence.'})
})
export const costFileSchema = z.strictObject({ entries: z.array(line).max(4000) }).superRefine(({entries}, ctx) => {
  const ids = new Set<string>(), receipts = new Set<string>(), invoices = new Set<string>()
  const commitments = new Map(entries.filter(e=>e.kind==='recurring').map(e=>[e.id,e]))
  for (const [index, e] of entries.entries()) {
    if ((e.kind==='cash'||e.kind==='invoice') && e.recurringId && commitments.get(e.recurringId)?.vendor.toLowerCase() !== e.vendor.toLowerCase())
      ctx.addIssue({code:'custom',path:['entries',index,'recurringId'],message:'Recurring reference must identify a commitment from the same vendor.'})
    if (ids.has(e.id)) ctx.addIssue({ code: 'custom', path: ['entries', index, 'id'], message: 'Duplicate entry ID.' })
    ids.add(e.id)
    if (e.kind === 'cash') {
      const key = e.vendor.toLowerCase() + '\0' + e.receiptId
      if (receipts.has(key)) ctx.addIssue({ code: 'custom', path: ['entries', index, 'receiptId'], message: 'Duplicate cash receipt.' })
      receipts.add(key)
    }
    if(e.kind==='invoice'){
      const key=e.vendor.toLowerCase()+'\0'+e.invoiceId
      if(invoices.has(key)) ctx.addIssue({code:'custom',path:['entries',index,'invoiceId'],message:'Duplicate invoice.'})
      invoices.add(key)
    }
  }
})
export type CostFile = z.infer<typeof costFileSchema>
export type CostEntry = CostFile['entries'][number]
const costPath = (root: string) => join(root, 'server', 'costs.json')
export const costRevision = (file:CostFile) => createHash('sha256').update(JSON.stringify(file)).digest('hex')
export function readCostFile(root: string): { file: CostFile; error?: string } {
  const path = costPath(root)
  if (!existsSync(path)) return { file: { entries: [] } }
  try { return { file: costFileSchema.parse(JSON.parse(readFileSync(path, 'utf8'))) } }
  catch { return { file: { entries: [] }, error: 'The cost ledger is invalid. No ledger charges were counted.' } }
}
export function writeCostFile(root: string, raw: unknown) {
  const file = costFileSchema.parse(raw)
  const path = costPath(root), temp = path + '.' + process.pid + '.tmp'
  mkdirSync(join(root, 'server'), { recursive: true, mode: 0o700 })
  writeFileSync(temp, JSON.stringify(file, null, 2) + '\n', { mode: 0o600 })
  renameSync(temp, path)
  return file
}

const day = 86_400_000
const zero = () => ({ fixedMonthly: 0, variable30: 0, estimateMonthly: 0, cash24h: 0, cash7d: 0, cash30: 0, invoiced30:0, cashVariable30:0, prepaid30: 0 })
type Totals = ReturnType<typeof zero>
const merge = (a:Totals, b:Totals, share=1) => { for (const k of Object.keys(a) as (keyof Totals)[]) a[k] += b[k]*share }
const fraction = (e:CostEntry) => e.scope === 'wolfpack' ? 1 : e.scope === 'shared' ? e.share ?? null : 0
const eligible = (e:CostEntry, now:number) => (e.kind==='recurring'||e.kind==='estimate') && e.startsAt<=now && (e.endsAt===undefined||e.endsAt>now)
const toUsd = (e:Exclude<CostEntry,{kind:'pending'}>) => e.currency === 'USD' ? e.amount : e.usdRate === undefined ? null : e.amount*e.usdRate
const summarize = (v:Totals) => ({...Object.fromEntries(Object.entries(v).map(([k,n])=>[k,Math.round(n*100)/100])) as Totals,
  runRateMonthly:Math.round((v.fixedMonthly+v.variable30)*100)/100,
  runRateWeekly:Math.round((v.fixedMonthly+v.variable30)*7/30*100)/100,
  runRateDaily:Math.round((v.fixedMonthly+v.variable30)/30*100)/100,
  cashFundingMonthly:Math.round((v.fixedMonthly+v.cashVariable30+v.prepaid30)*100)/100,
})

// A commitment is a forward rate; a cash receipt is a dated payment. The same
// subscription belongs in both views without counting twice in either. Prepaid
// deposits are cash outflow, never presumed consumed tokens. Hardware payments
// are not recurring costs; an explicit depreciation estimate is shown separately.
export function costReport(file: CostFile, now=Date.now()) {
  const pool=zero(), attributed=zero(), outside=zero(), unallocated=zero(), unassignedPackAllocation=zero()
  const packs=new Map<string,Totals>(), vendors=new Map<string,Totals>()
  const pending:string[]=[], unconverted:{vendor:string;label:string;currency:string}[]=[]
  const unallocatedLabels=new Set<string>()
  const invoiceByKey=new Map(file.entries.filter(e=>e.kind==='invoice').filter(e=>e.issuedAt<=now).map(e=>[e.vendor.toLowerCase()+'\0'+e.invoiceId,e]))
  const variableCategory = (e:CostEntry) => e.category==='model_usage'||e.category==='infrastructure'||e.category==='electricity'||e.category==='other'
  for (const e of file.entries) {
    if (e.kind==='pending') { if(e.scope!=='outside') pending.push(e.label); continue }
    if (e.kind==='cash' ? e.paidAt>now || e.paidAt<now-30*day : e.kind==='invoice' ? e.issuedAt>now||e.issuedAt<now-30*day : !eligible(e,now)) continue
    const usd=toUsd(e)
    if (usd===null) { unconverted.push({vendor:e.vendor,label:e.label,currency:e.currency}); continue }
    const value=zero()
    if (e.kind==='recurring') value.fixedMonthly=usd/(e.cadence==='annual'?12:1)
    else if (e.kind==='estimate') value.estimateMonthly=usd/(e.cadence==='annual'?12:1)
    else if(e.kind==='invoice') {
      value.invoiced30=usd
      if(variableCategory(e)&&!e.recurringId) value.variable30=usd
    } else {
      value.cash30=usd
      if(e.paidAt>=now-7*day) value.cash7d=usd
      if(e.paidAt>=now-day) value.cash24h=usd
      if(e.category==='prepaid') value.prepaid30=usd
      const linkedInvoice=e.invoiceId?invoiceByKey.get(e.vendor.toLowerCase()+'\0'+e.invoiceId):undefined
      const recurringId=e.recurringId??linkedInvoice?.recurringId
      if(variableCategory(e)&&!recurringId) {
        value.cashVariable30=usd
        if(!linkedInvoice||toUsd(linkedInvoice)===null) value.variable30=usd
      }
    }
    if (e.scope==='outside') { merge(outside,value); continue }
    merge(pool,value)
    const vendor=vendors.get(e.vendor)??zero(); merge(vendor,value); vendors.set(e.vendor,vendor)
    const share=fraction(e)
    if(share===null) { merge(unallocated,value); unallocatedLabels.add(e.label); continue }
    merge(attributed,value,share)
    const packFraction=Object.values(e.packShares??{}).reduce((sum,portion)=>sum+portion,0)
    merge(unassignedPackAllocation,value,share*Math.max(0,1-packFraction))
    for (const [pack, portion] of Object.entries(e.packShares??{})) {
      const total=packs.get(pack)??zero(); merge(total,value,share*portion); packs.set(pack,total)
    }
  }
  return { asOf:now, pool:summarize(pool), attributed:summarize(attributed), outside:summarize(outside), unallocated:summarize(unallocated), unassignedPackAllocation:summarize(unassignedPackAllocation),
    vendors:[...vendors].map(([vendor,total])=>({vendor,...summarize(total)})).sort((a,b)=>b.runRateMonthly-a.runRateMonthly),
    packs:[...packs].map(([pack,total])=>({pack,...summarize(total)})), pending, unconverted, unallocatedLabels:[...unallocatedLabels], entryCount:file.entries.length,
    basis:'Forward run rate is recurring commitments plus trailing 30-day variable invoices or receipts without a USD-converted linked invoice. Bills linked to recurring commitments are already covered by the fixed rate. Shared account pool includes full charges; attributed totals require allocation. Cash funding pace uses fixed commitments plus variable cash and prepaid deposits; it excludes one-time hardware purchases. Prepaid deposits are not assumed consumed. Actual payment windows and monthly estimates are separate. Unconverted and missing costs are unknown. Provider-reported usage charges and API price estimates are shown separately until reconciled with ledger invoices.' }
}

export function readCostReport(root:string, now=Date.now()) {
  const {file,error}=readCostFile(root)
  return {...costReport(file,now),...(error?{error}:{})}
}
